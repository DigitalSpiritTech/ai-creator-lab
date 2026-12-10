/**
 * Video upscaling (`video_upscale`, PRD F14 addendum): a Short's "upscale" path crops the source
 * beat's horizontal clip to 9:16 with ffmpeg, then sends the crop through an upscaler to 1080x1920.
 *
 * Every option below is planned: listed with its ceiling and what is pending, never proposed or
 * submitted, until its request (or graph) is written and one real run passes (docs/VERIFICATION.md,
 * TASKS B29). Nothing is guessed: each candidate is a Router model with a published schema, or a node
 * Comfy documents, and the source is cited beside it.
 *
 * The crop is small. A 9:16 crop of a 16:9 clip keeps the clip's height: 324x576 from LTX 2.5
 * (1024x576), 405x720 from Wan 2.2, 414x736 from MiniMax H3, 612x1088 from Kling 3.0 Omni. Reaching
 * 1080x1920 is a 1.8x to 3.3x upscale.
 *
 * Ceilings are for the longest beat a Short takes (15 s at 24 fps, 360 frames, 1080x1920 out), from
 * the partner pricing page (https://docs.comfy.org/tutorials/partner-nodes/pricing, read December 10,
 * 2026) at 210 credits per USD, rounded up by about half for headroom. Nothing here is measured.
 *
 * Two things the executors do not have yet block every Router option: a video input in the Router
 * field map (it sends images only), and the queued `/requests` route some of these models require.
 * The Cloud options need a video slot kind on a `LoadVideo` node (sidecar slots take images and audio
 * today) and a Comfy Cloud plan with API access.
 * @packageDocumentation
 */
import { type PlannedRecipe, PlannedRecipeSchema } from "@creator-lab/core/catalog";

const ROUTER_PENDING =
  "The Router executor sends images only and calls the synchronous route; this model needs a video input and the queued /requests route. To finish: save its input schema under tests/fixtures/router/, give the field map a video input and a parser for its output, then one maintainer run logged in docs/VERIFICATION.md.";

const CLOUD_PENDING =
  "Workflow sidecars take image and audio slots only. To finish: build the graph on Comfy Cloud, add a video slot kind bound to a LoadVideo node, confirm the node classes and model files in Cloud's object_info (the backend probe lists what is missing), then one maintainer run logged in docs/VERIFICATION.md.";

export const PLANNED_UPSCALE_RECIPES: readonly PlannedRecipe[] = [
  // Schema: https://docs.comfy.org/router-schemas/pruna/p-video-upscale.json (input.video URI,
  // input.target 720p | 1080p | 2k | 4k keeping the aspect ratio, input.fps, input.turbo; output
  // video and audio; queued route only). Pricing: 6.03 credits/s at 1080p, 2.11 with turbo.
  PlannedRecipeSchema.parse({
    id: "router-pruna-p-video-upscale",
    title: "Pruna P-Video Upscale on Comfy Router",
    capability: "video_upscale",
    kind: "router",
    openWeights: false,
    verified: null,
    costHint: "About 6 credits a second at 1080p (about 30 for a 5 s beat), about 2 a second in turbo mode; not yet measured.",
    ceilingUsd: 0.65,
    candidate: "pruna/p-video-upscale (target 1080p: a 9:16 crop comes back at the 1080x1920 area with its sound)",
    pending: `${ROUTER_PENDING} The video must be a URL the provider can read (or send fps with it); the model was published after the Router catalog the repository recorded on 2026-10-26.`,
  }),
  // Schema: https://docs.comfy.org/router-schemas/bfl/video-upscale-v1.json (input_video as a URL or
  // base64 MP4, upscale_factor 1.5 to 3, creativity 0 or 1, optional prompt; at most 20 s, 50 MB and
  // 2560x1440 in). Pricing: 10.07 credits per output megapixel-second (precise), 14.39 (creative).
  PlannedRecipeSchema.parse({
    id: "router-bfl-video-upscale-v1",
    title: "FLUX Video Upscale (BFL) on Comfy Router",
    capability: "video_upscale",
    kind: "router",
    openWeights: false,
    verified: null,
    costHint: "About 10 credits per output megapixel per second in precise mode (about 105 for a 5 s beat at 1080x1920); not yet measured.",
    ceilingUsd: 2.25,
    candidate: "bfl/video-upscale-v1 (creativity 0, upscale_factor from the crop's height to 1920, at most 3)",
    pending: `${ROUTER_PENDING} The factor stops at 3, so the 324x576 LTX crop reaches 972x1728 and the export scales the rest; whether the sound is kept is not documented.`,
  }),
  // Schema: https://docs.comfy.org/router-schemas/ltx/ltx-video-upscale.json (video_uri as an HTTPS
  // URL or base64 data URI, resolution 1080p | 4k | 8k keeping the aspect ratio, short side at least
  // 480 px; queued route only). Pricing: 24.14 credits/s at 1080p.
  PlannedRecipeSchema.parse({
    id: "router-ltx-video-upscale",
    title: "LTX Video Upscale on Comfy Router",
    capability: "video_upscale",
    kind: "router",
    openWeights: false,
    verified: null,
    costHint: "About 24 credits a second at 1080p (about 121 for a 5 s beat); not yet measured.",
    ceilingUsd: 2.6,
    candidate: "ltx/ltx-video-upscale (resolution 1080p)",
    pending: `${ROUTER_PENDING} It refuses a short side under 480 px, which rules out the LTX, Wan and H3 crops (324 to 414 px wide) unless they are pre-scaled; only Kling crops (612 px) qualify. Published after the 2026-10-26 recorded catalog.`,
  }),
  // Schema: https://docs.comfy.org/router-schemas/fal/crystal-video-upscaler.json (video_url, a URL
  // only, scale_factor 1 to 200, output at most 5K; queued route only). Pricing: 30.17 credits per
  // output megapixel-second.
  PlannedRecipeSchema.parse({
    id: "router-fal-crystal-video-upscaler",
    title: "Clarity AI Crystal Video Upscaler on Comfy Router",
    capability: "video_upscale",
    kind: "router",
    openWeights: false,
    verified: null,
    costHint: "About 30 credits per output megapixel per second (about 310 for a 5 s beat at 1080x1920); the most expensive option, not yet measured.",
    ceilingUsd: 6.7,
    candidate: "fal/crystal-video-upscaler (scale_factor from the crop's height to 1920)",
    pending: `${ROUTER_PENDING} The video is passed by URL only.`,
  }),
  // Pricing page, Topaz, Video: the current Topaz video partner node bills per source frame by
  // upscaler_model and upscaler_resolution (Starlight (Astra) Fast at FullHD (1080p): about 0.43
  // credits a frame); "Topaz Video Enhance (Legacy)" is deprecated. The page does not name the
  // current node's class, so it is read from Cloud's object_info before a graph is built.
  PlannedRecipeSchema.parse({
    id: "topaz-video-upscale-cloud",
    title: "Topaz video upscale (partner node) on Comfy Cloud",
    capability: "video_upscale",
    kind: "workflow",
    openWeights: false,
    verified: null,
    costHint: "About 0.43 credits a source frame with Starlight (Astra) Fast at 1080p (about 52 for a 5 s beat at 24 fps), billed to the Comfy account; not yet measured.",
    ceilingUsd: 1.1,
    candidate: "the current Topaz video enhance partner node with upscaler_model Starlight (Astra) Fast and upscaler_resolution FullHD (1080p); class name to be confirmed from Cloud's object_info",
    pending: `${CLOUD_PENDING} A partner node runs on Comfy Cloud only (the availability rule for partner nodes). Whether FullHD on a 9:16 input yields 1080x1920 is to be confirmed on the first run.`,
  }),
  // ComfyUI core ships SeedVR2 pre- and post-processing nodes that take frame sequences
  // (https://docs.comfy.org/built-in-nodes/SeedVR2Preprocess.md, frame counts padded to 4n+1;
  // SeedVR2PostProcessing). The model loader, sampler and model files are not documented there.
  PlannedRecipeSchema.parse({
    id: "seedvr2-video-upscale-cloud",
    title: "SeedVR2 video upscale (open weights) on Comfy Cloud",
    capability: "video_upscale",
    kind: "workflow",
    openWeights: true,
    verified: null,
    costHint: "Cloud bills GPU time; a diffusion upscaler over 120 to 360 frames at 1080x1920 is expected to take minutes. Not measured.",
    ceilingUsd: 0.5,
    candidate: "SeedVR2Preprocess and SeedVR2PostProcessing (ComfyUI core) around the SeedVR2 model; the loader, sampler and model files are to be chosen from Cloud's library",
    pending: `${CLOUD_PENDING} No official template is recorded yet; the model files in Cloud's library are unconfirmed.`,
  }),
  // Per-frame upscale with ComfyUI core nodes: Load Upscale Model
  // (https://docs.comfy.org/built-in-nodes/UpscaleModelLoader.md) and Upscale Image (using Model)
  // (https://docs.comfy.org/built-in-nodes/ImageUpscaleWithModel.md) between Load Video
  // (https://docs.comfy.org/built-in-nodes/LoadVideo.md) and a video save, then a scale to 1080x1920.
  PlannedRecipeSchema.parse({
    id: "esrgan-video-upscale-cloud",
    title: "ESRGAN-family per-frame upscale (open weights) on Comfy Cloud",
    capability: "video_upscale",
    kind: "workflow",
    openWeights: true,
    verified: null,
    costHint: "Cloud bills GPU time; a 4x model over a few hundred small frames is expected to cost a few credits. Not measured.",
    ceilingUsd: 0.2,
    candidate: "UpscaleModelLoader and ImageUpscaleWithModel (ComfyUI core) with a 4x ESRGAN-family model from Cloud's upscale_models library, frame by frame, then scaled to 1080x1920",
    pending: `${CLOUD_PENDING} Which upscale model files Cloud's library holds is unconfirmed; per-frame upscaling has no temporal model, so flicker on faces is the thing to check.`,
  }),
];

/** A planned upscaler by id, for a refusal that says what is pending. */
export function plannedUpscaleRecipe(id: string): PlannedRecipe | undefined {
  return PLANNED_UPSCALE_RECIPES.find((recipe) => recipe.id === id);
}
