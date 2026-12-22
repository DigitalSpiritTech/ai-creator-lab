/**
 * Project tools: read the whole project state, save the brief. Also the functions behind the
 * project routes: start a project (in an installed App, under an optional parent, optionally seeded
 * from an inbound context) and move it under another parent.
 * @packageDocumentation
 */
import { z } from "zod";
import { AssetSchema } from "@creator-lab/core/domain/asset";
import { IdSchema, RevisionSchema } from "@creator-lab/core/domain/common";
import { type ContentPiece, ContentPieceSchema, ContentPieceTypeSchema, ShortPathSchema } from "@creator-lab/core/domain/content";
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
import { ScriptSchema } from "@creator-lab/core/domain/script";
import { briefContent } from "@creator-lab/core/domain/document";
import type { PluginRegistry } from "@creator-lab/core/registry";
import { serverPlugins } from "@/plugins/server";
import { recordDocument } from "@/server/tools/documents";
import { RecordingViewSchema, recordingView } from "@/server/tools/read";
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
});

export const getProjectState = defineTool({
  name: "get_project_state",
  description:
    "Read everything about one project: the brief, linked Library characters (with this project's wardrobe and reference sheet), products, sets, scripts, content pieces with shots (contents: Ads, Videos, and Shorts, each summarized in summaries with its type, format, beat count, length, and a Short's source and picks) or named slots (pieces, of a plugin content type), active assets (newest 200), unfinished jobs, chained recordings (segment X of N, notices, seam findings), and this project's recipe preferences. Call this before deciding the next step.",
  input: z.object({ projectId: IdSchema }).strict(),
  output: ProjectStateSchema,
  run: ({ store }, { projectId }) => {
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
    return {
      project,
      characters,
      products,
      sets,
      scripts: store.scripts.listByProject(projectId),
      contents,
      summaries: pieceSummaries(store, contents),
      pieces: store.pieces.listByProject(projectId),
      assets: store.assets.list({ projectId, state: "active", limit: 200 }),
      activeJobs: store.jobs.listByProject(projectId).filter((job) => job.status !== "completed" && job.status !== "failed"),
      chains: store.chains.listByProject(projectId).reverse().slice(0, 20).map(chainView),
      preferences: store.preferences.get(projectId),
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
