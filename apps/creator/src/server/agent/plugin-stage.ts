/**
 * The assistant for a content type whose plugin brings its own assistant: its
 * system prompt, and a project state block built from the generic project (brief, Library links,
 * running jobs) plus the plugin's own lines and next step. The Ad keeps the creative director. A
 * content type made of core content pieces (the Microdrama episode) also gets the project facts its
 * stage cannot read (`cast-state.ts`); every other plugin's state block is as it was.
 * @packageDocumentation
 */
import { ContentPieceTypeSchema } from "@creator-lab/core/domain/content";
import { isTerminal } from "@creator-lab/core/domain/job";
import { libraryItemName } from "@creator-lab/core/domain/library";
import type { AssistantView, ContentAssistantDefinition, PluginRegistry, ResolvedContentType } from "@creator-lab/core/registry";
import type { EpisodeBeatVoice } from "@creator-lab/content-microdrama/assistant";
import { serverPlugins } from "@/plugins/server";
import type { Store } from "@/server/store";
import { coreContentLines, episodeBeatVoices } from "@/server/agent/cast-state";
import type { ToolContext } from "@/server/tools";
import { assistantCast } from "@/server/tools/cast";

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
 * What the app adds to a plugin stage's view for a content type made of core content pieces: each
 * episode's talking beats' voices (A48's `beatVoices`, from `episodeBeatVoices`), which the
 * Microdrama stage reads. Every other content type's view is as it was.
 */
export interface PluginViewExtras {
  beatVoices?: Record<string, EpisodeBeatVoice[]>;
}

/** The view extras for a project's plugin assistant (async: the voice a read would use is the tools' own choice). */
export async function pluginViewExtras(context: ToolContext, projectId: string, { contentType }: ProjectAssistant): Promise<PluginViewExtras> {
  if (!ContentPieceTypeSchema.safeParse(contentType.pieceType).success) return {};
  return { beatVoices: await episodeBeatVoices(context, projectId, contentType.pieceType) };
}

/** The project state and the next step, as the plugin's assistant sees them. */
export function pluginState(store: Store, projectId: string, { contentType, assistant }: ProjectAssistant, extras: PluginViewExtras = {}): { lines: string[]; heading: string; guidance: string } {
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
  // A content type made of core content pieces (the Microdrama episode) also hands its stage the cast's state.
  const core = ContentPieceTypeSchema.safeParse(contentType.pieceType).success;
  const view: AssistantView = { project, pieces, linked, ...(documentTypes.length ? { documents } : {}), ...(contents.length ? { contents } : {}), ...(core ? { cast: assistantCast(store, projectId) } : {}) };
  const stage = assistant.stage(extras.beatVoices ? Object.assign(view, { beatVoices: extras.beatVoices }) : view);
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
    // A content type made of core content pieces (the Microdrama episode) also gets what its stage
    // cannot read from its view: the cast, the Library characters not linked, scripts, and exports.
    ...(ContentPieceTypeSchema.safeParse(contentType.pieceType).success ? coreContentLines(store, projectId, contentType.pieceType) : []),
    ...stage.state,
  ];
  return { lines, heading: step ? `${step.number}. ${step.title}` : stage.stepId, guidance: stage.guidance };
}
