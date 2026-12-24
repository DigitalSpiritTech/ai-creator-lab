/**
 * Project tools: read the whole project state, save the brief. Also the functions behind the
 * project routes: start a project (in an installed App, under an optional parent, optionally seeded
 * from an inbound context) and move it under another parent.
 * @packageDocumentation
 */
import { z } from "zod";
import { AssetSchema } from "@creator-lab/core/domain/asset";
import { IdSchema, RevisionSchema } from "@creator-lab/core/domain/common";
import { type ContentPiece, ContentPieceSchema, ContentPieceTypeSchema, EpisodeRefSchema, MAX_EPISODE_SECONDS, ShortPathSchema } from "@creator-lab/core/domain/content";
import { namesCast, resolveBeatCast } from "@creator-lab/core/domain/cast";
import { ContentFormatSchema } from "@creator-lab/core/domain/format";
import type { Store } from "@/server/store";
import { JobSchema } from "@creator-lab/core/domain/job";
import { ChainViewSchema } from "@creator-lab/executors/chain";
import { chainView } from "@/server/generation/chain";
import { fail } from "@creator-lab/core/domain/failure";
import { InboundContextSchema, resolveLibraryRefs, seedLink } from "@creator-lab/core/domain/inbound";
import {
  type CharacterItem,
  CharacterItemSchema,
  type CharacterLink,
  CharacterLinkSchema,
  type ProductItem,
  ProductItemSchema,
  type ProjectLink,
  ProjectLinkSchema,
  ProviderVoiceSchema,
  type SetItem,
  SetItemSchema,
  linkToProject,
} from "@creator-lab/core/domain/library";
import { PluginPieceSchema } from "@creator-lab/core/domain/piece";
import { ProjectPreferencesSchema } from "@creator-lab/core/domain/preferences";
import {
  BriefSchema,
  CreateProjectSchema,
  type Project,
  ProjectSchema,
  checkParent,
  createProject,
  saveBrief,
  setProjectParent,
} from "@creator-lab/core/domain/project";
import { type Script, ScriptSchema } from "@creator-lab/core/domain/script";
import { briefContent } from "@creator-lab/core/domain/document";
import type { PluginRegistry } from "@creator-lab/core/registry";
import { serverPlugins } from "@/plugins/server";
import { recordDocument } from "@/server/tools/documents";
import { RecordingViewSchema, recordingView } from "@/server/tools/read";
import { castMembers, libraryLookup, linkedCharacters } from "@/server/tools/cast";
import { projectPieceType } from "@/server/tools/script";
import { OutlineEpisodeViewSchema, ScriptEpisodeViewSchema, outlineViews } from "@/server/tools/outline";
import { BeatVoiceViewSchema, VoiceOverViewSchema, type WouldRead, beatVoiceViews, episodeLength, episodeOutOfDate, voiceOverViews } from "@/server/tools/beat-read";
import { wouldReadIn } from "@/server/tools/voice";
import { type ToolContext, defineTool, ownerOf } from "@/server/tools/registry";
import { checkRevision } from "@/server/tools/shared";

/** One content piece at a glance: what it is, its shape, how long it runs, and (a Short) where it came from. */
export const PieceSummarySchema = z.object({
  contentId: IdSchema,
  type: ContentPieceTypeSchema,
  format: ContentFormatSchema,
  title: z.string(),
  /** Beats in its script version. */
  beatCount: z.number().int().nonnegative(),
  /** The beats' lengths added up, in seconds. */
  totalSeconds: z.number().nonnegative(),
  /** A Short's source Video, else null. */
  source: z.object({ contentId: IdSchema, title: z.string().nullable(), scriptVersion: z.number().int().positive() }).nullable(),
  /** A Short's picks in its order: its beat, the Video's beat, and the path; empty on other pieces. */
  picks: z.array(z.object({ beatIndex: z.number().int().positive(), sourceBeatIndex: z.number().int().positive(), path: ShortPathSchema.nullable() })),
  /**
   * An Ad's read and talking recording (A41, for the recording panel): the read's slot and state,
   * whether it still matches the script, the voice it was read in, whether the approved recording
   * was made from a read, and the character's voice. Null on Videos and Shorts.
   */
  recording: RecordingViewSchema.nullable().default(null),
  /** An episode's number in its series; absent on every other piece. */
  episode: EpisodeRefSchema.optional(),
  /**
   * An episode's talking beats in their speakers' voices (A48), in beat order: each beat's speaker,
   * the voice a read would be made in, the read's state, and whether the approved clip was made from
   * the read (and in whose voice). Set by get_project_state on episodes only.
   */
  beatVoices: z.array(BeatVoiceViewSchema).optional(),
  /**
   * An episode's b-roll and text-card beats with a line (A55), in beat order: each beat's reader (its
   * speaker, or the project's first character when it names none), its voice-over's state, the voice
   * it was made in, and whether it still matches. Set by get_project_state on episodes only.
   */
  voiceOvers: z.array(VoiceOverViewSchema).optional(),
});
export type PieceSummary = z.infer<typeof PieceSummarySchema>;

/** The summary line of each content piece, newest first like `contents`. */
export function pieceSummaries(store: Store, contents: ContentPiece[]): PieceSummary[] {
  return contents.map((content) => {
    const script = store.scripts.get(content.scriptId, content.scriptVersion);
    const beats = script?.beats ?? [];
    const derived = content.derivedFrom;
    return {
      contentId: content.id,
      type: content.type,
      format: content.format,
      title: content.title,
      beatCount: beats.length,
      totalSeconds: Math.round(beats.reduce((sum, beat) => sum + beat.durationSeconds, 0) * 100) / 100,
      source: derived ? { contentId: derived.contentId, title: store.content.get(derived.contentId)?.title ?? null, scriptVersion: derived.scriptVersion } : null,
      picks: derived ? derived.beats.map((sourceBeatIndex, index) => ({ beatIndex: index + 1, sourceBeatIndex, path: derived.paths[index] ?? null })) : [],
      recording: content.type === "ad" ? recordingView(store, content, script) : null,
      ...(content.episode ? { episode: content.episode } : {}),
    };
  });
}

/** An episode's summary with its talking beats' voices (A48); every other summary as it is. */
async function withBeatVoices(context: ToolContext, contents: ContentPiece[], summaries: PieceSummary[]): Promise<PieceSummary[]> {
  const { store } = context;
  return Promise.all(
    summaries.map(async (summary, index) => {
      const content = contents[index];
      if (content.type !== "episode") return summary;
      const script = store.scripts.get(content.scriptId, content.scriptVersion);
      const voices = new Map<string, WouldRead>();
      const beatVoices = await beatVoiceViews(store, content, script, async (character) => {
        const known = voices.get(character.id) ?? (await wouldReadIn(context, content.projectId, character));
        voices.set(character.id, known);
        return known;
      });
      return { ...summary, beatVoices, voiceOvers: voiceOverViews(store, content, script) };
    }),
  );
}

/** A character by id and name, as a beat's cast names it. */
const CastRefSchema = z.object({ characterId: IdSchema, name: z.string() });

/**
 * One linked character as the cast: its name, whether it is archived, this project's wardrobe and
 * reference sheet (`approved`, `none` with a wardrobe chosen, `no_wardrobe` before one is), its
 * locked face and body, and its voice (the hosted voice and the voice sample).
 */
export const CastViewSchema = z.object({
  characterId: IdSchema,
  name: z.string(),
  archived: z.boolean(),
  wardrobe: z.string().nullable(),
  sheet: z.object({ state: z.enum(["approved", "none", "no_wardrobe"]), assetId: IdSchema.nullable() }),
  faceAssetId: IdSchema.nullable(),
  bodyAssetId: IdSchema.nullable(),
  voice: z.object({ hosted: ProviderVoiceSchema.nullable(), sampleAssetId: IdSchema.nullable() }),
});
export type CastView = z.infer<typeof CastViewSchema>;

/**
 * One beat's cast: who is in frame and who speaks, by id and name, as the tools will use them;
 * `named` is false when the beat leaves its cast to the default (the project's first character).
 * `problem` is the refusal the tools would give (a named character archived or no longer linked).
 */
export const BeatCastViewSchema = z.object({
  beatIndex: z.number().int().positive(),
  inFrame: z.array(CastRefSchema),
  speaker: CastRefSchema.nullable(),
  named: z.boolean(),
  problem: z.string().nullable(),
});

/** Each script's current version with its beats' casts, and the piece planned from it, if any. */
export const ScriptCastViewSchema = z.object({
  scriptId: IdSchema,
  version: z.number().int().positive(),
  title: z.string(),
  contentId: IdSchema.nullable(),
  beats: z.array(BeatCastViewSchema),
});

/** One episode of a series, in episode order: where it stands. */
export const EpisodeViewSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  contentId: IdSchema,
  scriptId: IdSchema,
  scriptVersion: z.number().int().positive(),
  beatCount: z.number().int().nonnegative(),
  /** The planned length: the script's beats added up, in seconds (the same as `plannedSeconds`). */
  totalSeconds: z.number().nonnegative(),
  /** The planned length in seconds (A51). */
  plannedSeconds: z.number().nonnegative(),
  /**
   * The length as made (A51): per beat, the approved clip's length as the export cuts it, else the
   * approved read's when it still matches the beat (its clip runs as long), else the planned seconds.
   */
  madeSeconds: z.number().nonnegative(),
  /** How many beats each source decided in `madeSeconds`. */
  madeFrom: z.object({ clip: z.number().int().nonnegative(), read: z.number().int().nonnegative(), planned: z.number().int().nonnegative() }),
  /** The episode limit, 180 s. */
  limitSeconds: z.number().positive(),
  /** `madeSeconds` past the limit. The export is not refused for it: it runs as long as its clips. */
  overLimit: z.boolean(),
  stillsApproved: z.number().int().nonnegative(),
  clipsApproved: z.number().int().nonnegative(),
  /**
   * Of `clipsApproved`, the talking beats' clips that are out of date (A58): driven by audio that is
   * not the beat's approved, matching read (`beatVoices[].clip.problem` set). The export is refused
   * while this is above 0.
   */
  clipsOutOfDate: z.number().int().nonnegative(),
  /**
   * The b-roll and text-card beats' approved voice-overs that are out of date (A58): their line,
   * reader, or reader's voice changed, or the audio is not a read of the line (`voiceOvers[].problem`
   * set while approved). The export is refused while this is above 0.
   */
  voiceOversOutOfDate: z.number().int().nonnegative(),
  /** The newest completed export's asset, or null. */
  exportAssetId: IdSchema.nullable(),
});

/** The cast: every linked character, in link order. */
export function castView(store: Store, projectId: string): CastView[] {
  return castMembers(store, projectId).map(({ item, link }) => ({
    characterId: item.id,
    name: item.bible.name,
    archived: item.archived,
    wardrobe: link.wardrobe,
    sheet: { state: link.sheetAssetId ? "approved" : link.wardrobe ? "none" : "no_wardrobe", assetId: link.sheetAssetId },
    faceAssetId: item.bible.references.faceAssetId,
    bodyAssetId: item.bible.references.bodyAssetId,
    voice: { hosted: item.bible.references.providerVoice, sampleAssetId: item.bible.references.voiceAssetId ?? null },
  }));
}

/** Each script's current beats with their casts resolved (a beat the tools would refuse carries the reason). */
export function scriptCasts(store: Store, projectId: string, scripts: Script[], contents: ContentPiece[]): z.infer<typeof ScriptCastViewSchema>[] {
  const linked = linkedCharacters(store, projectId);
  const lookup = libraryLookup(store);
  const nameOf = (id: string) => linked.find((character) => character.id === id)?.name ?? lookup(id)?.name ?? id;
  return scripts.map((script) => ({
    scriptId: script.id,
    version: script.version,
    title: script.title,
    contentId: contents.find((content) => content.scriptId === script.id && content.type !== "short")?.id ?? null,
    beats: script.beats.map((beat) => {
      try {
        const cast = resolveBeatCast(beat, linked, lookup);
        const ref = (entry: { id: string; name: string }) => ({ characterId: entry.id, name: entry.name });
        return { beatIndex: beat.index, inFrame: cast.inFrame.map(ref), speaker: cast.speaker ? ref(cast.speaker) : null, named: cast.named, problem: null };
      } catch (error) {
        const ref = (id: string) => ({ characterId: id, name: nameOf(id) });
        return {
          beatIndex: beat.index,
          inFrame: (beat.inFrame ?? []).map(ref),
          speaker: beat.speakerId ? ref(beat.speakerId) : null,
          named: true,
          problem: error instanceof Error ? error.message : String(error),
        };
      }
    }),
  }));
}

/** A series' episodes in episode order. */
export function episodeViews(store: Store, contents: ContentPiece[]): z.infer<typeof EpisodeViewSchema>[] {
  return contents
    .filter((content) => content.type === "episode" && content.episode)
    .sort((a, b) => a.episode!.number - b.episode!.number)
    .map((content) => {
      const script = store.scripts.get(content.scriptId, content.scriptVersion);
      const beats = script?.beats ?? [];
      const exported = store.content.listExports(content.id).find((record) => record.status === "completed");
      const length = episodeLength(store, content, script);
      return {
        number: content.episode!.number,
        title: content.title,
        contentId: content.id,
        scriptId: content.scriptId,
        scriptVersion: content.scriptVersion,
        beatCount: beats.length,
        totalSeconds: Math.round(beats.reduce((sum, beat) => sum + beat.durationSeconds, 0) * 100) / 100,
        plannedSeconds: length.plannedSeconds,
        madeSeconds: length.madeSeconds,
        madeFrom: length.beats,
        limitSeconds: length.limitSeconds ?? MAX_EPISODE_SECONDS,
        overLimit: length.overLimit,
        stillsApproved: content.shots.filter((shot) => shot.still.state === "approved").length,
        clipsApproved: content.shots.filter((shot) => shot.clip.state === "approved").length,
        ...episodeOutOfDate(store, content, script),
        exportAssetId: exported?.status === "completed" ? exported.assetId : null,
      };
    });
}

export const ProjectStateSchema = z.object({
  project: ProjectSchema,
  characters: z.array(z.object({ item: CharacterItemSchema, link: CharacterLinkSchema })),
  products: z.array(ProductItemSchema),
  sets: z.array(SetItemSchema),
  scripts: z.array(ScriptSchema),
  contents: z.array(ContentPieceSchema),
  /** One summary per entry of `contents`, in the same order (type, format, beats, length, a Short's source and picks). */
  summaries: z.array(PieceSummarySchema).default([]),
  /** Content pieces of plugin content types, newest first. */
  pieces: z.array(PluginPieceSchema),
  assets: z.array(AssetSchema),
  activeJobs: z.array(JobSchema),
  /**
   * Chained recordings, newest first (at most 20): where each stands (segment X of N), why one paused
   * or failed, and the seam check's finding on a finished one (outputAssetId is the clip).
   */
  chains: z.array(ChainViewSchema).default([]),
  /** This project's recipe preference per capability (set_recipe_preference). */
  preferences: ProjectPreferencesSchema,
  /**
   * The cast (each linked character with its sheet and voice), present in a Microdrama series and
   * in any project where a beat names who is in frame or speaks; absent otherwise.
   */
  cast: z.array(CastViewSchema).optional(),
  /** Each script's current beats with who is in frame and who speaks; present when `cast` is. */
  beatCasts: z.array(ScriptCastViewSchema).optional(),
  /** A Microdrama series' episodes in episode order; present only in a series. */
  episodes: z.array(EpisodeViewSchema).optional(),
  /**
   * A series' outlined episodes in order (A49), each with its title (the outline's, which its planned
   * episode carries too), its script and that script's version, and its planned piece; present only
   * in a series (empty before the series document has an outline).
   */
  outline: z.array(OutlineEpisodeViewSchema).optional(),
  /** Every script of a series with the episode it is linked to or planned as, and its piece; present only in a series. */
  scriptEpisodes: z.array(ScriptEpisodeViewSchema).optional(),
});

export const getProjectState = defineTool({
  name: "get_project_state",
  description:
    "Read everything about one project: the brief, linked Library characters (with this project's wardrobe and reference sheet), products, sets, scripts, content pieces with shots (contents: Ads, Videos, and Shorts, each summarized in summaries with its type, format, beat count, length, and a Short's source and picks) or named slots (pieces, of a plugin content type), active assets (newest 200), unfinished jobs, chained recordings (segment X of N, notices, seam findings), and this project's recipe preferences. In a Microdrama series (and wherever a beat names who is in frame or speaks) also the cast (each linked character with its sheet and voice) and each script's beats with who is in frame and who speaks, by id and name; in a series, the episodes in order. Call this before deciding the next step.",
  input: z.object({ projectId: IdSchema }).strict(),
  output: ProjectStateSchema,
  run: async (context, { projectId }) => {
    const { store } = context;
    const project = store.projects.getRequired(projectId);
    const characters: { item: CharacterItem; link: CharacterLink }[] = [];
    const products: ProductItem[] = [];
    const sets: SetItem[] = [];
    for (const link of store.library.listLinks(projectId)) {
      const item = store.library.getRequired(link.itemId);
      if (item.kind === "character" && link.kind === "character") characters.push({ item, link });
      if (item.kind === "product") products.push(item);
      if (item.kind === "set") sets.push(item);
    }
    const contents = store.content.listByProject(projectId);
    const scripts = store.scripts.listByProject(projectId);
    const series = projectPieceType(store, projectId) === "episode";
    const named = series || scripts.some((script) => script.beats.some(namesCast));
    return {
      project,
      characters,
      products,
      sets,
      scripts,
      contents,
      summaries: await withBeatVoices(context, contents, pieceSummaries(store, contents)),
      pieces: store.pieces.listByProject(projectId),
      assets: store.assets.list({ projectId, state: "active", limit: 200 }),
      activeJobs: store.jobs.listByProject(projectId).filter((job) => job.status !== "completed" && job.status !== "failed"),
      chains: store.chains.listByProject(projectId).reverse().slice(0, 20).map(chainView),
      preferences: store.preferences.get(projectId),
      ...(named ? { cast: castView(store, projectId), beatCasts: scriptCasts(store, projectId, scripts, contents) } : {}),
      ...(series ? { episodes: episodeViews(store, contents), ...outlineViews(store, projectId) } : {}),
    };
  },
});

export const saveBriefTool = defineTool({
  name: "save_brief",
  description:
    "Save the project brief: what is being sold (productSummary), who buys it (audience), where the ad runs (platforms, e.g. TikTok, Instagram Reels), and the tone. Replaces the previous brief; the previous one stays in the brief's version history.",
  input: z
    .object({
      projectId: IdSchema,
      brief: BriefSchema,
      revision: RevisionSchema.optional().describe("The project revision you read; omit to overwrite."),
    })
    .strict(),
  output: ProjectSchema,
  run: (context, { projectId, brief, revision }) =>
    context.store.transaction(() => {
      const project = context.store.projects.getRequired(projectId);
      checkRevision(project.revision, revision, "project");
      const saved = context.store.projects.update(saveBrief(project, brief, context.now()));
      recordDocument(context, "brief", saved.id, briefContent(saved.brief!));
      return saved;
    }),
});

/** What `POST /api/projects` accepts: a name, the App, an optional parent, and an optional inbound context. */
export const StartProjectSchema = CreateProjectSchema.extend({ inbound: InboundContextSchema.optional() }).strict();
export type StartProject = z.input<typeof StartProjectSchema>;

export const StartedProjectSchema = z.object({ project: ProjectSchema, links: z.array(ProjectLinkSchema) });
export type StartedProject = z.infer<typeof StartedProjectSchema>;

/** The Apps a project can be made in, from the plugin registry, for the unknown-App message. */
function installedApps(registry: Pick<PluginRegistry, "contentTypes">): string {
  const apps = new Map(registry.contentTypes().map((type) => [type.app.id, type.app.label]));
  return [...apps].map(([id, label]) => `${label} (${id})`).join(", ") || "none";
}

/**
 * Creates a project in an installed App for the context's owner. With `parentProjectId`, the parent
 * must exist, have the same owner, and not be inside this project. With `inbound`, the project is
 * seeded in the same transaction: the brief is saved as its first document version and each Library
 * item named is linked (each must exist, match its kind, and not be archived), with a character
 * ref's wardrobe recorded on its link (`seedLink`, through `chooseWardrobe`), and the origin is
 * recorded on the project. The gallery's "start from example" calls this with an example's context.
 */
export function startProject(
  context: ToolContext,
  input: StartProject,
  registry: Pick<PluginRegistry, "contentTypes" | "contentTypeForApp"> = serverPlugins,
): StartedProject {
  const data = StartProjectSchema.parse(input);
  if (!registry.contentTypeForApp(data.appId)) {
    fail("invalid", `There is no installed App "${data.appId}". Installed Apps: ${installedApps(registry)}.`);
  }
  const { store } = context;
  const ownerId = ownerOf(context);
  return store.transaction(() => {
    const id = context.newId();
    checkParent(id, data.parentProjectId, ownerId, (projectId) => store.projects.get(projectId));
    const time = context.now();
    let project = store.projects.create(
      createProject({ name: data.name, appId: data.appId, parentProjectId: data.parentProjectId }, id, time, { ownerId, origin: data.inbound?.source ?? null }),
    );
    const links: ProjectLink[] = [];
    if (data.inbound) {
      if (data.inbound.brief) {
        project = store.projects.update(saveBrief(project, data.inbound.brief, time));
        recordDocument(context, "brief", project.id, briefContent(project.brief!));
      }
      const refs = data.inbound.libraryRefs;
      for (const [index, item] of resolveLibraryRefs(refs, ownerId, (itemId) => store.library.get(itemId)).entries()) {
        // The project is new, so each link is too; a character ref's wardrobe is recorded on it here.
        const linked = store.library.link(linkToProject(project.id, item, time));
        const seeded = seedLink(linked, refs[index], time);
        links.push(seeded === linked ? linked : store.library.updateLink(seeded));
      }
    }
    return { project, links };
  });
}

/** Moves a project under another parent (or to the top with null): same owner, no cycles. */
export function moveProject(context: ToolContext, projectId: string, parentProjectId: string | null, revision?: number): Project {
  const { store } = context;
  return store.transaction(() => {
    const project = store.projects.getRequired(projectId);
    if (project.ownerId !== ownerOf(context)) fail("not_found", "This project could not be found.");
    checkRevision(project.revision, revision, "project");
    const moved = setProjectParent(project, parentProjectId, (id) => store.projects.get(id), context.now());
    return moved === project ? project : store.projects.update(moved);
  });
}
