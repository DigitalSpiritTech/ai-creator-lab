/**
 * The server half of the Microdrama plugin: its two tools and the series body schema. The app
 * registers `microdramaServerPlugin` on the server in place of the data-only `microdramaPlugin`
 * (same manifest, plus these).
 *
 * Tools, named with the plugin prefix so the core roster names stay untouched:
 * - `microdrama_save_series`: create the series document or save a new version of it (logline,
 *   premise, the cast's roles by character id, the episode outline).
 * - `microdrama_add_episode`: add one episode (title, hook, cliffhanger) to the outline, as a new
 *   version of the series document.
 * - `microdrama_link_script`: tie a saved script to its outlined episode before its shots are planned
 *   (or untie it), as a new version of the series document; `plan_shots` then numbers and titles the
 *   episode from the outline. The app checks every link against the project's scripts and planned
 *   episodes on every save and restore, and keeps each planned episode's title the outline's.
 * A refused input answers in plain sentences naming the field (`./explain`), with each field's path.
 * Everything else is the core roster: an episode's script is `save_script`, its piece is made by
 * `plan_shots` with `episodeNumber`, and its stills, clips, voices, approvals, and export are the
 * Ad's tools, each following the beat's cast.
 *
 * The assistant (task C21, `./assistant`) is in `MICRODRAMA_ASSISTANTS`: its stage reads the project,
 * the series document (`view.documents`), and the episodes with their scripts (`view.contents`).
 * @packageDocumentation
 */
import { z } from "zod";
import { IdSchema, RevisionSchema, optionalText, text } from "@creator-lab/core/domain/common";
import { MAX_EPISODES } from "@creator-lab/core/domain/content";
import { fail } from "@creator-lab/core/domain/failure";
import { type PluginPiece, PluginPieceSchema, createPiece, revisePiece } from "@creator-lab/core/domain/piece";
import { type ContentAssistantDefinition, type LinkedCharacter, type PluginToolPort, definePlugin, definePluginTool } from "@creator-lab/core/registry";
import { READ_THEN_CLIP, microdramaAssistant } from "./assistant";
import { MICRODRAMA_APP, MICRODRAMA_CONTENT_TYPE, MICRODRAMA_TOOLS, SERIES_PIECE_TYPE, microdramaPlugin } from "./index";
import { explainEpisodeInput, explainSeriesInput } from "./explain";
import { type LinkFacts, type Series, SeriesEpisodeSchema, nextEpisodeNumber, SeriesInputSchema, SeriesSchema, addEpisode, castIds, keepScriptLinks, linkScript, normalizeSeries, seriesOutline } from "./series";

/** The series document of a piece this plugin saved. */
export function seriesOf(piece: PluginPiece): Series {
  return SeriesSchema.parse(piece.body);
}

function requireSeriesProject(port: PluginToolPort, projectId: string) {
  const project = port.project(projectId);
  if (project.appId !== MICRODRAMA_APP.id) fail("invalid", `This project was made in another App; a series lives in a ${MICRODRAMA_APP.label} project.`);
  return project;
}

/** The project's series document, or undefined before the first save. */
function seriesPiece(port: PluginToolPort, projectId: string): PluginPiece | undefined {
  return port.pieces(projectId, SERIES_PIECE_TYPE)[0];
}

/** What these tools read from `get_project_state`: the linked characters and the planned episodes. */
const ProjectViewSchema = z.object({
  characters: z.array(z.object({ item: z.object({ id: IdSchema, archived: z.boolean(), bible: z.object({ name: z.string() }) }) })),
  episodes: z.array(z.object({ number: z.number().int() })).default([]),
  scripts: z.array(z.object({ id: IdSchema, title: z.string() })).default([]),
});

/** The link rules' facts from the project view: script titles and planned episode numbers (A53). */
function linkFacts(view: z.infer<typeof ProjectViewSchema>): LinkFacts {
  return { titleOf: (scriptId) => view.scripts.find((script) => script.id === scriptId)?.title, planned: view.episodes.map((episode) => episode.number) };
}

async function projectView(port: PluginToolPort, projectId: string) {
  return ProjectViewSchema.parse(await port.callTool("get_project_state", { projectId }));
}

/**
 * Refuses a cast that names a character the project cannot use: not linked to it, or archived. The
 * sentence names the character (by id when it is not linked) and what to do.
 */
function checkCast(series: Series, characters: z.infer<typeof ProjectViewSchema>["characters"]): void {
  const problem = castLinkProblem(
    series,
    characters.map(({ item }) => ({ id: item.id, name: item.bible.name, archived: item.archived })),
  );
  if (problem) fail("invalid", problem);
}

/**
 * Why a series cast cannot be used with these linked characters, in the words used at save, or null:
 * a role whose character is not linked, or is archived. Shared by the save and a restore from history.
 */
export function castLinkProblem(series: Pick<Series, "cast">, linked: readonly LinkedCharacter[]): string | null {
  for (const id of castIds(series)) {
    const character = linked.find((entry) => entry.id === id);
    if (!character) return `The series cast names a character (${id}) that is not linked to this project. Link the character first (link_library_item), or take that role out of the cast.`;
    const name = character.name;
    if (character.archived) return `${name} is archived in the Library. Restore ${name} (archive_library_item with restore true), or take ${name}'s role out of the cast.`;
  }
  return null;
}

function checkRevisionOf(piece: PluginPiece, revision: number | undefined): void {
  if (revision !== undefined && revision !== piece.revision) fail("conflict", "The series changed since you last read it. Read it again before saving.");
}

const SeriesOutputSchema = z.object({
  /** The series document's piece; its body is the series (`SeriesSchema`). */
  series: PluginPieceSchema,
  created: z.boolean(),
});

export const saveSeries = definePluginTool({
  name: MICRODRAMA_TOOLS.saveSeries,
  contentType: MICRODRAMA_CONTENT_TYPE,
  description:
    "Save the series document of a Microdrama project: the logline (one sentence), the premise, the cast (each linked Library character's role, by characterId), and the outline (each episode's number, title, hook, cliffhanger, an optional synopsis, and optionally its script's scriptId). The first save creates it; each later save replaces the whole document and is a new version in its history (list_document_versions kind piece with the series' id); an episode saved without scriptId keeps the script it was linked to. Renaming an outlined episode renames its planned episode too. Every character in the cast must be linked to the project and not archived. Saving generates nothing.",
  input: z
    .object({
      projectId: IdSchema,
      series: SeriesInputSchema,
      revision: RevisionSchema.optional().describe("The series revision you read; omit to overwrite."),
    })
    .strict(),
  output: SeriesOutputSchema,
  run: async (port, input) => {
    const project = requireSeriesProject(port, input.projectId);
    const saved = normalizeSeries(input.series);
    const view = await projectView(port, input.projectId);
    checkCast(saved, view.characters);
    return port.transaction(() => {
      const existing = seriesPiece(port, input.projectId);
      const series = keepScriptLinks(saved, existing ? seriesOf(existing) : undefined, linkFacts(view));
      if (existing) {
        checkRevisionOf(existing, input.revision);
        return { series: port.savePiece(revisePiece(existing, { body: series }, port.now())), created: false };
      }
      const created = port.createPiece(
        createPiece({ id: port.newId(), projectId: input.projectId, ownerId: port.ownerId, type: SERIES_PIECE_TYPE, title: project.name, slots: [], body: series }, port.now()),
      );
      return { series: created, created: true };
    });
  },
  explainInvalid: explainSeriesInput,
});

export const addEpisodeTool = definePluginTool({
  name: MICRODRAMA_TOOLS.addEpisode,
  contentType: MICRODRAMA_CONTENT_TYPE,
  description:
    "Add one episode to the series outline: its title, its hook (what grabs the viewer in the first three seconds), its cliffhanger (how it ends on an open question), an optional synopsis, and optionally the scriptId of a script already written for it. It takes the next number unless number is given; a number already in the outline is refused. Saved as a new version of the series document; nothing is generated. Then write the episode's script (save_script), link it (microdrama_link_script), and plan its shots (plan_shots).",
  input: z
    .object({
      projectId: IdSchema,
      title: text(120),
      hook: text(300),
      cliffhanger: text(300),
      synopsis: optionalText(1000),
      scriptId: IdSchema.optional().describe("A script of this project written for this episode."),
      number: z.number().int().min(1).max(MAX_EPISODES).optional().describe("Default: one more than the highest episode outlined or planned."),
      revision: RevisionSchema.optional().describe("The series revision you read; omit to add regardless."),
    })
    .strict(),
  output: SeriesOutputSchema.omit({ created: true }).extend({ episode: SeriesEpisodeSchema }),
  run: async (port, input) => {
    requireSeriesProject(port, input.projectId);
    const planned = (await projectView(port, input.projectId)).episodes.map((episode) => episode.number);
    return port.transaction(() => {
      const existing = seriesPiece(port, input.projectId) ?? fail("invalid", "This series has no document yet. Save it first with microdrama_save_series (a logline and a premise), then add episodes.");
      checkRevisionOf(existing, input.revision);
      const { series, episode } = addEpisode(
        seriesOf(existing),
        { title: input.title, hook: input.hook, cliffhanger: input.cliffhanger, synopsis: input.synopsis, number: input.number, ...(input.scriptId ? { scriptId: input.scriptId } : {}) },
        planned,
      );
      return { series: port.savePiece(revisePiece(existing, { body: series }, port.now())), episode };
    });
  },
  explainInvalid: explainAddEpisodeInput,
});

/**
 * An added episode's refusals in plain sentences, naming the number it would get when none is
 * given (A53: the next after every episode outlined or planned). Without the project, as before.
 */
async function explainAddEpisodeInput(issues: Parameters<typeof explainEpisodeInput>[0], input: unknown, port?: PluginToolPort) {
  const projectId = (input as { projectId?: unknown } | null)?.projectId;
  if (!port || typeof projectId !== "string" || !IdSchema.safeParse(projectId).success) return explainEpisodeInput(issues, input);
  const existing = seriesPiece(port, projectId);
  const planned = (await projectView(port, projectId)).episodes.map((episode) => episode.number);
  return explainEpisodeInput(issues, input, existing ? nextEpisodeNumber(seriesOf(existing), planned) : Math.max(0, ...planned) + 1);
}

export const linkScriptTool = definePluginTool({
  name: MICRODRAMA_TOOLS.linkScript,
  contentType: MICRODRAMA_CONTENT_TYPE,
  description:
    "Tie a saved script to its episode in the series outline, before (or after) its shots are planned: episodeNumber is the outline's number and scriptId the script (save_script's). scriptId null unties it. One script per episode and one episode per script; a script already planned as another episode, or an episode planned from another script, is refused. Then plan_shots with that scriptId numbers and titles the episode from the outline. Saved as a new version of the series document; nothing is generated.",
  input: z
    .object({
      projectId: IdSchema,
      episodeNumber: z.number().int().min(1).max(MAX_EPISODES),
      scriptId: IdSchema.nullable(),
      revision: RevisionSchema.optional().describe("The series revision you read; omit to link regardless."),
    })
    .strict(),
  output: SeriesOutputSchema.omit({ created: true }).extend({ episode: SeriesEpisodeSchema }),
  run: async (port, input) => {
    requireSeriesProject(port, input.projectId);
    const view = await projectView(port, input.projectId);
    return port.transaction(() => {
      const existing = seriesPiece(port, input.projectId) ?? fail("invalid", "This series has no document yet. Save it first with microdrama_save_series (a logline and a premise), then add episodes.");
      checkRevisionOf(existing, input.revision);
      const series = linkScript(seriesOf(existing), input.episodeNumber, input.scriptId, linkFacts(view));
      const saved = port.savePiece(revisePiece(existing, { body: series }, port.now()));
      return { series: saved, episode: seriesOf(saved).episodes.find((entry) => entry.number === input.episodeNumber)! };
    });
  },
  explainInvalid: (issues, input) => explainEpisodeInput(issues, input),
});

export const MICRODRAMA_TOOL_DEFINITIONS = [saveSeries, addEpisodeTool, linkScriptTool];

/**
 * The Microdrama assistant (C21, `./assistant`): the drama director's system prompt and its stage. A
 * Microdrama project's chat uses it, with the tools `agentToolsFor("episode")` offers.
 */
export const MICRODRAMA_ASSISTANTS: ContentAssistantDefinition[] = [microdramaAssistant];

export const microdramaServerPlugin = definePlugin({
  ...microdramaPlugin,
  tools: MICRODRAMA_TOOL_DEFINITIONS,
  pieces: [
    {
      pieceType: SERIES_PIECE_TYPE,
      body: SeriesSchema,
      checkLinks: (body, linked) => castLinkProblem(SeriesSchema.parse(body), linked),
      outline: (body) => seriesOutline(SeriesSchema.parse(body)),
    },
  ],
  assistants: MICRODRAMA_ASSISTANTS,
  // The read-then-clip path in a series' terms, for an MCP client (A51): the server appends it to
  // generate_voice_over's and generate_clip's descriptions under the lead.
  toolGuidance: [{ contentType: MICRODRAMA_CONTENT_TYPE, lead: "In a Microdrama series:", tools: READ_THEN_CLIP.tools }],
});
