/**
 * Shorts tools (PRD F14): `derive_short` cuts a vertical Short from a horizontal Video in the same
 * project, and `set_reframe` moves a reframed beat's focus. Neither spends: a reframe is a crop at
 * export, an upscale pick's crop is made locally here and its upscale comes back as a proposal for
 * the gate, and a regenerate pick is composed later with compose_still and generate_clip.
 * @packageDocumentation
 */
import { z } from "zod";
import { type Asset } from "@creator-lab/core/domain/asset";
import { IdSchema, text } from "@creator-lab/core/domain/common";
import { ContentPieceSchema, ReframeSourceSchema, ShortPathSchema } from "@creator-lab/core/domain/content";
import { ServiceError, fail } from "@creator-lab/core/domain/failure";
import { type GenerationProposal, GenerationProposalSchema } from "@creator-lab/core/domain/job";
import { ScriptSchema } from "@creator-lab/core/domain/script";
import { type ResolvedPick, ShortPicksSchema, deriveShort, pickSources, setReframe } from "@creator-lab/core/domain/short";
import { attentionFocus, commitCrop } from "@/server/media/crop";
import { buildProposal } from "@/server/tools/proposals";
import { type ToolContext, defineTool } from "@/server/tools/registry";

/** What an upscaler is asked: the crop enlarged, nothing else changed. Upscale models take no creative prompt. */
export const UPSCALE_PROMPT = "Upscale to 1080 x 1920; keep every frame as it is.";

const FocusSchema = z.object({
  /** The beat's number in the Short. */
  beatIndex: z.number().int().positive(),
  /** The beat's number in the source Video. */
  sourceBeatIndex: z.number().int().positive(),
  path: ShortPathSchema,
  /** The crop's center across the clip (reframe and upscale picks), else null. */
  focusX: z.number().min(0).max(1).nullable(),
  focusSource: ReframeSourceSchema.nullable(),
  /** The subject could not be found in the still, so the crop is centered (0.5). */
  fellBack: z.boolean(),
  /** An upscale pick's local 9:16 crop: the clip slot's first candidate ("use the crop as is" approves it). */
  cropAssetId: IdSchema.nullable(),
});

const UpscaleStatusSchema = z.object({
  /** Whether a video_upscale recipe can run here; when false the crops wait in the clip slots. */
  available: z.boolean(),
  /** Why not, in words for the person, when it is not available. */
  note: z.string().nullable(),
});

/** An upscale proposal could not be built: the reason, when it is that no upscaler can run. */
function noUpscaler(error: unknown): string | null {
  if (!(error instanceof ServiceError) || error.code !== "invalid") return null;
  return /No configured recipe can do video upscale|Generation is not configured/.test(error.message) ? error.message : null;
}

const NO_UPSCALER_NOTE =
  "No video upscaler can run here (Pruna P-Video Upscale needs a Comfy API key in Settings), so nothing was proposed. Each upscale beat's 9:16 crop is waiting in its clip slot: approve it to use the crop as is (like a reframe), or wait for an upscaler.";

/**
 * Builds the upscale proposal for one cropped beat through the normal proposal path, or reports
 * that no upscaler can run. Other failures propagate.
 */
async function upscaleProposal(context: ToolContext, projectId: string, contentId: string, beatIndex: number, crop: Asset): Promise<GenerationProposal | { unavailable: string }> {
  try {
    return await buildProposal(context, {
      projectId,
      capability: "video_upscale",
      shot: { kind: "free", prompt: UPSCALE_PROMPT },
      references: [{ role: "video", assetId: crop.id }],
      count: 1,
      target: { kind: "shot", contentId, beatIndex, slot: "clip" },
      aspectRatio: "9:16",
      ...(crop.video ? { durationSeconds: Math.min(60, Math.round(crop.video.durationSeconds * 100) / 100) } : {}),
    });
  } catch (error) {
    const reason = noUpscaler(error);
    if (reason === null) throw error;
    return { unavailable: reason };
  }
}

export const deriveShortTool = defineTool({
  name: "derive_short",
  description:
    "Cut a vertical 9:16 Short from a horizontal Video in the same project: picks name the Video's beats in the Short's order (1 to 12, at most 60 s in all), each with a path. reframe plays the Video's approved clip cropped to 9:16 at export (free; focusX 0 to 1, found from the subject in the approved still when omitted). upscale crops that clip to 9:16 now and proposes a video upscale to 1080 x 1920 for the gate (credits); the crop also waits in the clip slot to be approved as it is. regenerate starts empty: compose_still recomposes the Video's approved still as a vertical frame, then generate_clip. Saves the Short and its own script (the picked beats renumbered, sections cleared); nothing is generated here.",
  input: z
    .object({
      projectId: IdSchema,
      sourceContentId: IdSchema.describe("The Video to cut the Short from."),
      title: text(120),
      picks: ShortPicksSchema,
    })
    .strict(),
  output: z.object({
    content: ContentPieceSchema,
    script: ScriptSchema,
    picks: z.array(FocusSchema),
    /** Source beats whose focus fell back to the center because the subject could not be found. */
    fellBack: z.array(z.number().int().positive()),
    /** One proposal per upscale pick, for the gate; empty when there are none or no upscaler can run. */
    upscaleProposals: z.array(GenerationProposalSchema),
    upscale: UpscaleStatusSchema,
  }),
  run: async (context, input) => {
    const { store } = context;
    store.projects.getRequired(input.projectId);
    const source = store.content.getRequired(input.sourceContentId);
    if (source.projectId !== input.projectId) fail("invalid", "This Video belongs to another project. A Short is cut from a Video in its own project.");
    if (source.type !== "video") fail("invalid", "A Short is cut from a Video. Choose a Video in this project as the source.");
    const findAsset = (assetId: string) => store.assets.get(assetId);
    // Every pick is checked before anything is cropped, so a refusal leaves nothing behind.
    const sources = input.picks.map((pick) => pickSources(source, pick, findAsset));
    const resolved: ResolvedPick[] = [];
    const fellBack: number[] = [];
    for (const [index, pick] of input.picks.entries()) {
      if (pick.path === "regenerate") {
        resolved.push({ ...pick });
        continue;
      }
      let focusX = pick.focusX;
      let focusSource: ResolvedPick["focusSource"] = focusX === undefined ? "attention" : "person";
      if (focusX === undefined) {
        const found = await attentionFocus(store, store.assets.getRequired(sources[index].stillId));
        if (found === null) fellBack.push(pick.beatIndex);
        focusX = found ?? 0.5;
        focusSource = "attention";
      }
      const entry: ResolvedPick = { ...pick, focusX, focusSource };
      if (pick.path === "upscale") {
        const crop = await commitCrop(store, store.assets.getRequired(sources[index].clipId!), focusX, { now: context.now(), newId: context.newId });
        entry.cropAssetId = crop.id;
      }
      resolved.push(entry);
    }
    const { script, content } = store.transaction(() => {
      const current = store.content.getRequired(input.sourceContentId);
      const sourceScript = store.scripts.get(current.scriptId, current.scriptVersion) ?? fail("storage", "The Video's script version is missing.");
      const derived = deriveShort({
        id: context.newId(),
        scriptId: context.newId(),
        source: current,
        sourceScript,
        picks: resolved,
        title: input.title,
        now: context.now(),
        newId: context.newId,
        findAsset,
      });
      return { script: store.scripts.create(derived.script), content: store.content.create(derived.content) };
    });
    const upscaleProposals: GenerationProposal[] = [];
    let unavailable: string | null = null;
    for (const [index, pick] of resolved.entries()) {
      if (pick.path !== "upscale" || !pick.cropAssetId || unavailable) continue;
      const built = await upscaleProposal(context, input.projectId, content.id, index + 1, store.assets.getRequired(pick.cropAssetId));
      if ("unavailable" in built) unavailable = built.unavailable;
      else upscaleProposals.push(built);
    }
    if (unavailable) upscaleProposals.length = 0;
    const hasUpscale = resolved.some((pick) => pick.path === "upscale");
    return {
      content,
      script,
      picks: resolved.map((pick, index) => ({
        beatIndex: index + 1,
        sourceBeatIndex: pick.beatIndex,
        path: pick.path,
        focusX: pick.path === "regenerate" ? null : (pick.focusX ?? null),
        focusSource: pick.path === "regenerate" ? null : (pick.focusSource ?? null),
        fellBack: fellBack.includes(pick.beatIndex),
        cropAssetId: pick.cropAssetId ?? null,
      })),
      fellBack,
      upscaleProposals,
      upscale: { available: hasUpscale ? unavailable === null : false, note: unavailable === null ? null : NO_UPSCALER_NOTE },
    };
  },
});

export const setReframeTool = defineTool({
  name: "set_reframe",
  description:
    "Move a Short's reframed beat's crop: focusX 0 (the clip's left edge) to 1 (its right edge) is where the 9:16 crop is centered at export. Only a beat that plays the Video's clip as is (path reframe) has a focus; a Short's beat whose approved clip is horizontal but has no focus gets one here. Nothing is generated; export again to see it.",
  input: z.object({ contentId: IdSchema, beatIndex: z.number().int().positive(), focusX: z.number().min(0).max(1) }).strict(),
  output: ContentPieceSchema,
  run: ({ store, now }, input) =>
    store.transaction(() => {
      const content = store.content.getRequired(input.contentId);
      const next = setReframe(content, input.beatIndex, input.focusX, now(), (assetId) => store.assets.get(assetId));
      return next === content ? content : store.content.update(next);
    }),
});
