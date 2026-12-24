/**
 * The assistant for a content type whose plugin brings its own assistant: its
 * system prompt, and a project state block built from the generic project (brief, Library links,
 * running jobs) plus the plugin's own lines and next step. The Ad keeps the creative director. A
 * content type made of core content pieces (the Microdrama episode) also gets the project facts its
 * view does not carry (`cast-state.ts`: the Library characters not linked, the saved scripts, the
 * exports); every other plugin's state block is as it was.
 * @packageDocumentation
 */
import { ContentPieceTypeSchema, MAX_EPISODE_SECONDS, type MadeLength } from "@creator-lab/core/domain/content";
import { isTerminal } from "@creator-lab/core/domain/job";
import { type CharacterItem, libraryItemName } from "@creator-lab/core/domain/library";
import type { AssistantBeatVoice, AssistantEpisodeLength, AssistantView, ContentAssistantDefinition, PluginRegistry, ResolvedContentType } from "@creator-lab/core/registry";
import { serverPlugins } from "@/plugins/server";
import type { Store } from "@/server/store";
import { coreContentLines } from "@/server/agent/cast-state";
import type { ToolContext } from "@/server/tools";
import { type WouldRead, beatVoiceViews, episodeLength, voiceOverViews } from "@/server/tools/beat-read";
import { assistantCast, castMembers } from "@/server/tools/cast";
import { wouldReadIn } from "@/server/tools/voice";

/** A project's content type and, when its plugin registered one, that content type's assistant. */
export interface ProjectAssistant {
  contentType: ResolvedContentType;
  assistant: ContentAssistantDefinition;
}

/** The plugin assistant for a project, or undefined when the built-in creative director applies. */
export function projectAssistant(
  store: Store,
  projectId: string,
  registry: Pick<PluginRegistry, "contentTypeForApp" | "assistant"> = serverPlugins,
): ProjectAssistant | undefined {
  const project = store.projects.get(projectId);
  const contentType = project ? registry.contentTypeForApp(project.appId) : undefined;
  const assistant = contentType ? registry.assistant(contentType.id) : undefined;
  return contentType && assistant ? { contentType, assistant } : undefined;
}

/**
 * The view a plugin's stage reads. For a content type made of core content pieces it also carries
 * the pieces with their scripts and the cast; for a series (piece type `episode`) each episode's
 * talking beats' voices (`beatVoices`, the same entries as `get_project_state.summaries[].beatVoices`),
 * each cast member's `voice.wouldRead`, and each episode's length (`episodeLengths`), A51. Async: the
 * voice a read would use is `generate_voice_over`'s own choice, judged once per character.
 */
export async function pluginView(context: ToolContext, projectId: string, contentType: ResolvedContentType): Promise<AssistantView> {
  const { store } = context;
  const project = store.projects.getRequired(projectId);
  const pieces = store.pieces.listByProject(projectId, contentType.pieceType);
  const linked = store.library.listLinks(projectId).flatMap((link) => {
    const item = store.library.get(link.itemId);
    return item && !item.archived ? [{ kind: item.kind, id: item.id, name: libraryItemName(item) }] : [];
  });
  // A content type that keeps document pieces (the Microdrama series) or makes core pieces (its
  // episodes) hands them to its stage too; every other content type's view is as it was.
  const documentTypes = contentType.documentPieceTypes ?? [];
  const documents = documentTypes.flatMap((type) => store.pieces.listByProject(projectId, type));
  const contents = store.content
    .listByProject(projectId)
    .filter((content) => content.type === contentType.pieceType)
    .map((content) => ({ content, script: store.scripts.get(content.scriptId, content.scriptVersion) }));
  const core = ContentPieceTypeSchema.safeParse(contentType.pieceType).success;
  const view: AssistantView = { project, pieces, linked, ...(documentTypes.length ? { documents } : {}), ...(contents.length ? { contents } : {}) };
  if (!core) return view;
  const cast = assistantCast(store, projectId);
  if (contentType.pieceType !== "episode") return { ...view, cast };
  // A series: the voice each character's read would be made in, judged once and shared by the cast
  // and every beat, so the two always agree.
  const voices = new Map<string, WouldRead>();
  const wouldRead = async (character: CharacterItem): Promise<WouldRead> => {
    const known = voices.get(character.id) ?? (await wouldReadIn(context, projectId, character));
    voices.set(character.id, known);
    return known;
  };
  for (const { item } of castMembers(store, projectId)) await wouldRead(item);
  const beatVoices: Record<string, AssistantBeatVoice[]> = {};
  for (const { content, script } of contents) beatVoices[content.id] = await beatVoiceViews(store, content, script, wouldRead);
  return {
    ...view,
    cast: cast.map((member) => {
      const judged = voices.get(member.characterId);
      return judged ? { ...member, voice: { ...member.voice, wouldRead: judged } } : member;
    }),
    beatVoices,
    // An episode's off-screen voice-overs (A55): the same entries as get_project_state's `voiceOvers`.
    voiceOvers: Object.fromEntries(contents.map(({ content, script }) => [content.id, voiceOverViews(store, content, script)])),
    episodeLengths: Object.fromEntries(contents.map(({ content, script }) => [content.id, assistantLength(episodeLength(store, content, script))])),
  };
}

/** An episode's length as the view carries it (the episode limit always set). */
function assistantLength(length: MadeLength): AssistantEpisodeLength {
  return { plannedSeconds: length.plannedSeconds, madeSeconds: length.madeSeconds, limitSeconds: length.limitSeconds ?? MAX_EPISODE_SECONDS, overLimit: length.overLimit, beats: length.beats };
}

/** The project state and the next step, as the plugin's assistant sees them. */
export async function pluginState(context: ToolContext, projectId: string, { contentType, assistant }: ProjectAssistant): Promise<{ lines: string[]; heading: string; guidance: string }> {
  const { store } = context;
  const view = await pluginView(context, projectId, contentType);
  const { project, linked } = view;
  const stage = assistant.stage(view);
  const step = contentType.steps.find((candidate) => candidate.id === stage.stepId);
  const brief = project.brief;
  const running = store.jobs.listByProject(projectId).filter((job) => !isTerminal(job));
  const lines = [
    `Project "${project.name}" (projectId ${project.id}), ${/^[aeiou]/i.test(contentType.label) ? "an" : "a"} ${contentType.label} in ${contentType.app.label}.`,
    brief
      ? `Brief: ${brief.productSummary}. Audience: ${brief.audience}. Platforms: ${brief.platforms.join(", ")}. Tone: ${brief.tone}.`
      : "Brief: none yet.",
    linked.length ? `Linked Library items: ${linked.map((item) => `${item.kind} ${item.name} (${item.id})`).join("; ")}.` : "Linked Library items: none.",
    ...(running.length ? [`Generations running: ${running.length} (${running.map((job) => JSON.stringify(job.request.target)).join(", ")}).`] : []),
    // A content type made of core content pieces (the Microdrama episode) also gets what its view
    // does not carry: the Library characters not linked, the saved scripts, and the exports.
    ...(ContentPieceTypeSchema.safeParse(contentType.pieceType).success ? coreContentLines(store, projectId, contentType.pieceType) : []),
    ...stage.state,
  ];
  return { lines, heading: step ? `${step.number}. ${step.title}` : stage.stepId, guidance: stage.guidance };
}
