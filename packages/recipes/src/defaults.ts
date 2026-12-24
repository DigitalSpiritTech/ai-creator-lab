/**
 * Starter recipes and per-capability defaults, as decided by the October 26 spike (docs/VERIFICATION.md):
 * Z-Image Turbo for text_to_image, Qwen Image Edit 2511 for image_edit with Nano Banana 2.1 hosted,
 * LTX 2.5 on Cloud for image_to_video, LTX 2.5 first-and-last-frame on Cloud for first_last_to_video. Anything not run on a real account carries `verified: null`.
 * @packageDocumentation
 */
import { defaultWorkflowsDir } from "./workflows-dir";
import {
  type BackendRouting,
  MockRecipeSchema,
  type Placement,
  RouterRecipeSchema,
  type Capability,
  type MockRecipe,
  type Recipe,
  type RecipeTag,
  type RouterRecipe,
  placeRecipe,
  placeRecipes,
} from "@creator-lab/core/catalog";
import { loadWorkflowRecipes, type WorkflowMeta } from "./workflows";
import { GEMINI_RATIOS, OPENAI_CUSTOM_SIZES, OPENAI_MAX_IMAGES, geminiImageFieldMap, openaiImageFieldMap } from "./router-fieldmaps";
import { FISH_TRANSCRIBE_ID } from "./transcription";
import { HOSTED_VOICE_RECIPES } from "./voices";

export const WORKFLOW_META: Record<string, WorkflowMeta> = {
  "z-image-turbo-t2i": {
    title: "Z-Image Turbo on Comfy Cloud",
    verified: "2026-10-26",
    // VERIFICATION: 1:1 from the October 26 spike face and product (1024x1024); 4:5 from the 16:35 live-check face lock (896x1120);
    // 9:16 from the December 23 13:01 Microdrama run through the app (TASKS B42), an episode's b-roll still at 576x1024.
    verifiedAspectRatios: ["1:1", "4:5", "9:16"],
    costHint: "About 2 to 3 credits per 1024x1024 still.",
    ceilingUsd: 0.03,
    defaults: { width: 1024, height: 1024 },
  },
  "qwen-image-edit-2511-1ref": {
    title: "Qwen Image Edit 2511, one reference, on Comfy Cloud",
    verified: "2026-10-27",
    // VERIFICATION: the October 27 11:30 spike body, 768x1344. The December 23 13:01 Microdrama run
    // (TASKS B42) measured 4 to 5 credits for a single still from a reference sheet, and the same for
    // one text-guided edit (refine_still), by whole-credit balance readings.
    verifiedAspectRatios: ["9:16"],
    costHint: "About 4 to 5 credits a still or one text-guided edit (December 23, 2026); about 6 at 768x1344 on October 27.",
    ceilingUsd: 0.05,
    defaults: { width: 768, height: 1344 },
  },
  "qwen-image-edit-2511-2ref": {
    title: "Qwen Image Edit 2511, two references, on Comfy Cloud",
    verified: "2026-10-26",
    // VERIFICATION: 9:16 from the October 26 spike composite (768x1344); 16:9 from the December 10
    // F14 still (1344x768, the sheet and the product). The December 23 13:01 Microdrama run (TASKS
    // B42) made two people in one still from their two reference sheets, about 5.5 credits a
    // candidate at 768x1344, and two reference sheets at about 6 each.
    verifiedAspectRatios: ["9:16", "16:9"],
    costHint: "About 5.5 credits a still at 768x1344 and about 6 a reference sheet (December 23, 2026).",
    ceilingUsd: 0.05,
    defaults: { width: 768, height: 1344 },
  },
  "qwen-image-edit-2511-3ref": {
    title: "Qwen Image Edit 2511, three references, on Comfy Cloud",
    verified: "2026-10-27",
    // VERIFICATION: the October 27 11:32 spike composite and the December 10 F14 recompose, 768x1344.
    // 16:9 has not been run on this graph.
    verifiedAspectRatios: ["9:16"],
    costHint: "About 6 credits at 768x1344.",
    ceilingUsd: 0.05,
    defaults: { width: 768, height: 1344 },
  },
  "flux-2-dev-t2i": {
    title: "FLUX.2 dev text to image on Comfy Cloud",
    verified: "2026-10-27",
    // VERIFICATION: the October 27 13:02 face, 864x1536.
    verifiedAspectRatios: ["9:16"],
    costHint: "About 12 credits at 864x1536 (20 steps).",
    ceilingUsd: 0.09,
    defaults: { width: 864, height: 1536 },
  },
  "flux-2-dev-edit-1ref": {
    title: "FLUX.2 dev edit, one reference, on Comfy Cloud",
    verified: "2026-10-27",
    // VERIFICATION: the October 27 13:07 body, 864x1536.
    verifiedAspectRatios: ["9:16"],
    costHint: "About 16 credits at 864x1536.",
    ceilingUsd: 0.12,
    defaults: { width: 864, height: 1536 },
  },
  "flux-2-dev-edit-2ref": {
    title: "FLUX.2 dev edit, two references, on Comfy Cloud",
    verified: null,
    costHint: "Expected about 17 credits at 864x1536 (one and three references measured).",
    ceilingUsd: 0.12,
    defaults: { width: 864, height: 1536 },
  },
  "flux-2-dev-edit-3ref": {
    title: "FLUX.2 dev edit, three references, on Comfy Cloud",
    verified: "2026-10-27",
    // VERIFICATION: the October 27 13:10 composite, 864x1536.
    verifiedAspectRatios: ["9:16"],
    costHint: "About 17 credits at 864x1536.",
    ceilingUsd: 0.12,
    defaults: { width: 864, height: 1536 },
  },
  "krea-2-turbo-t2i": {
    title: "Krea 2 Turbo text to image on Comfy Cloud",
    verified: "2026-10-27",
    // VERIFICATION: the October 27 13:01 face, 768x1344.
    verifiedAspectRatios: ["9:16"],
    costHint: "About 3 credits at 768x1344 (8 steps).",
    ceilingUsd: 0.03,
    defaults: { width: 768, height: 1344 },
  },
  "krea-2-turbo-style-reference": {
    title: "Krea 2 Turbo style reference on Comfy Cloud",
    verified: "2026-10-27",
    // VERIFICATION: the October 27 13:12 still, 768x1344.
    verifiedAspectRatios: ["9:16"],
    costHint: "About 4 credits at 768x1344 (8 steps).",
    ceilingUsd: 0.03,
    defaults: { width: 768, height: 1344 },
  },
  "qwen-image-2512-t2i": {
    title: "Qwen-Image 2512 text to image on Comfy Cloud",
    verified: "2026-10-27",
    // VERIFICATION: the October 27 12:58 face, 992x1760.
    verifiedAspectRatios: ["9:16"],
    costHint: "About 3 credits at 992x1760 (Lightning 4 steps).",
    ceilingUsd: 0.03,
    defaults: { width: 992, height: 1760 },
  },
  "minimax-h3-t2i": {
    title: "MiniMax H3 text to image on Comfy Cloud",
    verified: "2026-10-27",
    // VERIFICATION: the October 27 13:04 face, 768x1344.
    verifiedAspectRatios: ["9:16"],
    costHint: "About 6 credits at 768x1344 (30 steps).",
    ceilingUsd: 0.05,
    defaults: { width: 768, height: 1344 },
  },
  "wan-2.2-t2v": {
    title: "Wan 2.2 14B text to video on Comfy Cloud",
    verified: "2026-10-27",
    // VERIFICATION: the October 27 13:50 clip, 720x1280.
    verifiedAspectRatios: ["9:16"],
    costHint: "About 20 credits for 81 frames at 720x1280 (about 2.5 min).",
    ceilingUsd: 0.16,
    defaults: { width: 720, height: 1280, length: 81 },
  },
  "wan-2.2-i2v": {
    title: "Wan 2.2 14B image to video on Comfy Cloud",
    verified: "2026-10-27",
    // VERIFICATION: the October 27 13:26 clip, 720x1280.
    verifiedAspectRatios: ["9:16"],
    costHint: "About 22 credits for 81 frames at 720x1280 (about 100 s).",
    ceilingUsd: 0.16,
    fitImages: true,
    defaults: { width: 720, height: 1280, length: 81 },
  },
  "wan-2.2-flf2v": {
    title: "Wan 2.2 14B first and last frame to video on Comfy Cloud",
    verified: "2026-10-27",
    // VERIFICATION: the October 27 13:38 clip, 720x1280.
    verifiedAspectRatios: ["9:16"],
    costHint: "About 23 credits for 81 frames at 720x1280 (about 2 min).",
    ceilingUsd: 0.16,
    fitImages: true,
    defaults: { width: 720, height: 1280, length: 81 },
  },
  "minimax-h3-t2v": {
    title: "MiniMax H3 text to video on Comfy Cloud",
    verified: "2026-10-27",
    // VERIFICATION: the October 27 13:55 clip, 736x1312.
    verifiedAspectRatios: ["9:16"],
    costHint: "About 20 credits for 124 frames at 736x1312 with sound.",
    ceilingUsd: 0.16,
    defaults: { width: 736, height: 1312, length: 124 },
  },
  "minimax-h3-i2v": {
    title: "MiniMax H3 image to video on Comfy Cloud",
    verified: "2026-10-27",
    // VERIFICATION: the October 27 13:30 clip and the November 4 spike, 736x1312.
    verifiedAspectRatios: ["9:16"],
    costHint: "About 21 credits for 124 frames at 736x1312 with sound (about 90 s).",
    ceilingUsd: 0.16,
    fitImages: true,
    defaults: { width: 736, height: 1312, length: 124 },
  },
  "minimax-h3-flf2v": {
    title: "MiniMax H3 first and last frame to video on Comfy Cloud",
    verified: "2026-10-27",
    // VERIFICATION: the October 27 13:42 clip, 736x1312.
    verifiedAspectRatios: ["9:16"],
    costHint: "About 23 credits for 124 frames at 736x1312 with sound (about 100 s).",
    ceilingUsd: 0.16,
    fitImages: true,
    defaults: { width: 736, height: 1312, length: 124 },
    length: { native: "h3_last_frame" },
  },
  "minimax-h3-multiframe": {
    title: "MiniMax H3 multi-frame, three keyframes, on Comfy Cloud",
    verified: null,
    costHint: "Expected about 50 to 60 credits for 124 frames at 736x1312 with sound (20 steps, no Lightning LoRA, three references); not yet measured.",
    ceilingUsd: 0.4,
    fitImages: true,
    defaults: { width: 736, height: 1312, length: 124 },
    // One generation with timestamped cuts; 8 s is the length the v0.2 spike (B25) runs, unmeasured.
    length: { native: "h3_multiframe", nativeMaxSeconds: 8, longer: "none" },
    notes:
      "Reference to video with Add Guide keyframes. image1 is the identity and the opening frame (<Picture 1>); image2 and image3 are pinned at the frames in image2Frame and image3Frame (round(seconds x 24)) and are also <Picture 2> and <Picture 3>. 24 fps, 17n+5 frames.",
  },
  "wan-2.2-s2v": {
    title: "Wan 2.2 S2V speech to video on Comfy Cloud",
    verified: "2026-10-28",
    // VERIFICATION: the October 28 14:40 and 14:52 clips, 720x1280 (9:16 picks it; 480x832 is 2.6 percent off).
    verifiedAspectRatios: ["9:16"],
    costHint: "About 12 credits for 49 to 65 frames at 720x1280 (one chunk, 4.8 s at most).",
    ceilingUsd: 0.1,
    fitImages: true,
    defaults: { width: 480, height: 832, length: 77 },
    notes: "The still is the reference frame and the approved voice recording drives the mouth; the length follows the recording, 4.8 s per run (longer ones are chained).",
  },
  // B41: the B40 spike graph as a recipe. VERIFICATION: the December 22 13:01 run through the app
  // (TASKS B41), a recording from a read in three chained segments at 576x1024 (9:16), 24 fps, of 121,
  // 73, and 81 frames (121, 68, and 75 kept), each job passing on its first try in 67, 35, and 26 s.
  //
  // One run makes at most 121 frames, the length ltx-2.5-i2v is verified at on the same model, canvas,
  // and sampler; the December 22 run made one of 121. The frames cover the recording (8n+1, rounded up;
  // the sidecar's `cover`), so the speech never runs past the last frame: one run takes at most 5.04 s
  // (120.96 frames, so 121; 121 / 24 = 5.042 would round up to 129), with no half-second slack, and
  // anything longer is chained, driven by the audio.
  //
  // Ceiling: set before the run from the dearest spike run per frame, 7.49 credits for 73 frames (0.103
  // a frame; the others 4.64 for 65, and 1.89 to 4.62 for 65-frame chain segments). Scaled to 121
  // frames that is 12.4 credits (ltx-2.5-i2v measured about 10 at 121); 1.5 times is 18.6 credits,
  // 0.089 USD at 210 credits per USD, rounded up to 0.09 USD (18.9 credits) per run. The December 22
  // run cost about 13 credits by the balance (whole credits) for its 275 frames, about 0.047 a frame,
  // so about 5.7 for 121: under half the spike's dearest rate, from one recording whose per-job cost
  // was not read. Cloud bills GPU time and the first segment took twice as long as the others, so the
  // ceiling stays at 0.09 USD until more runs show the spike's rate was the outlier.
  //
  // The December 23 13:01 Microdrama run through the app (TASKS B42) made a beat's clip from its
  // read four times at 576x1024: clips of 71, 76, and 61 frames in one run each, and one 7.55 s read
  // in two runs (61 and 121 frames) cut in its pause. By whole-credit balance readings: 8 credits for
  // the 71-frame clip (about 0.11 a frame, so about 13.6 for 121 frames, still under the 18.9-credit
  // ceiling) and 10 for episode 2's three runs of 61, 61, and 121 frames. The 76-frame clip was read
  // together with a b-roll clip by ltx-2.5-i2v (14 for the two), so it has no figure of its own. The
  // ceiling stays.
  "ltx-2.5-a2v": {
    title: "LTX 2.5 audio to video on Comfy Cloud",
    // The first logged run's date, as every recipe here keeps; later runs are noted above.
    verified: "2026-12-22",
    // VERIFICATION: the December 22 13:01 recording from a read and the December 23 13:01 beat clips
    // from their reads (one run, and two), 576x1024.
    verifiedAspectRatios: ["9:16"],
    costHint: "About 8 credits for a 71-frame clip and 10 for three runs of 61, 61, and 121 frames at 576x1024 (December 23, 2026); 13 for three on December 22. Reserves up to 0.09 USD (18.9 credits) a run.",
    ceilingUsd: 0.09,
    fitImages: true,
    defaults: { width: 576, height: 1024, length: 121 },
    // Tagged `offered` so the selector listed it before its logged run; the default for a recording made from a read (A41).
    tags: ["offered", "read_recording"],
    length: { nativeMaxSeconds: 5.04 },
    notes:
      "The still is the first frame and the supplied speech drives the mouth: the recording is frozen into the generation and its own waveform is the clip's sound. 9:16 at 576x1024 only. The length covers the recording (8n+1 at 24 fps), at most 5.04 s (121 frames) per run; longer recordings are chained, each segment following its slice of the recording.",
  },
  "chatterbox-turbo-tts": {
    title: "Chatterbox Turbo voice clone on Comfy Cloud",
    verified: "2026-10-28",
    costHint: "About 4 credits per line (about 40 s).",
    ceilingUsd: 0.03,
    // resemble-ai/chatterbox tts_turbo.py asserts `len(wav) / sr > 5.0`; FL_ChatterboxTurboTTS
    // catches that and returns one silent sample as a success, so it must be checked before a run.
    voiceSampleOverSeconds: 5,
    notes: "Zero-shot clone from the character's voice sample, which must be longer than 5 seconds. Inline tags such as [laugh] are read as expression.",
  },
  "qwen3-tts-voice-clone": {
    title: "Qwen3-TTS voice clone on Comfy Cloud",
    verified: "2026-10-28",
    costHint: "About 2 credits per line (about 40 s).",
    ceilingUsd: 0.02,
    // The graph sets x_vector_only false (ICL mode), where the model refuses an empty ref_text:
    // "ref_text is required when x_vector_only_mode=False (ICL mode)". x_vector_only has no logged run.
    voiceSampleNeedsTranscript: true,
    notes: "1.7B model; needs the words spoken in the sample (a talking clip's line), passed as refText from the sample itself. An uploaded recording has no transcript, so it cannot use this recipe.",
  },
  // Transcription (B32). VERIFICATION: the December 20 13:35 run through transcribe_take, 16.99 s of
  // mono FLAC for 0.08 credits by the balance (3177.70 to 3177.62), about 0.28 credits a minute, in
  // line with Fish's listed rate of about 0.30 a minute until January 1, 2027. The listed rate after
  // that is 0.8 credits a minute, so the ceiling is 1.5 times 0.8 = 1.2 credits (0.00571 USD), rounded
  // up to 0.006 USD (1.26 credits) per started minute, scaled by the recording's started minutes at
  // estimate time; it stays above the cost on either side of the price change. No chained recording,
  // recording past one minute, speech under music, or language but English has been run.
  [FISH_TRANSCRIBE_ID]: {
    title: "Fish Audio transcribe-2-pro (partner node) on Comfy Cloud",
    verified: "2026-12-20",
    costHint: "0.08 credits for 17 s on Dec 20 (0.28 a minute). Reserves 1.26 credits (0.006 USD) a started minute: 1.5 x the 0.8 a minute Fish lists from Jan 1, 2027, rounded up.",
    ceilingUsd: 0.006,
    tags: ["offered"],
    notes:
      "Word timestamps for a recording with cutaways. A partner node, so it needs a Comfy Cloud plan with API access and runs on Comfy Cloud only, never on a self-hosted ComfyUI or a deployment; the Comfy key goes with the submission. Fish lists 0.8 credits a minute (about 0.30 until January 1, 2027). Words come back without punctuation; the plain text keeps it.",
  },
  "ltx-2.5-i2v": {
    title: "LTX 2.5 image to video on Comfy Cloud",
    verified: "2026-10-26",
    // VERIFICATION: 9:16 from the October 26 spike and every later LTX row (576x1024); 16:9 from the
    // December 10 F14 clip (1024x576). The December 23 B42 b-roll clip (73 frames at 576x1024) was
    // read together with a 76-frame ltx-2.5-a2v clip, 14 credits for the two, so its hint is unchanged.
    verifiedAspectRatios: ["9:16", "16:9"],
    costHint: "About 10 credits for 121 frames at 576x1024 with audio.",
    ceilingUsd: 0.08,
    fitImages: true,
    defaults: { width: 576, height: 1024, length: 121 },
    notes: "Input images are center-cropped and scaled to the output size before upload; the graph needs an exact match.",
  },
  "ltx-2.5-flf2v": {
    title: "LTX 2.5 first and last frame to video on Comfy Cloud",
    verified: "2026-10-26",
    // VERIFICATION: the October 26 19:17 live-flf clip, 576x1024.
    verifiedAspectRatios: ["9:16"],
    costHint: "About 10 credits for 121 frames at 576x1024 with audio.",
    ceilingUsd: 0.08,
    fitImages: true,
    defaults: { width: 576, height: 1024, length: 121 },
    notes: "Both frames are center-cropped and scaled to the same output canvas before upload. Pair it with an ending still composed for the same shot; unrelated endpoints dissolve in the last second.",
  },
};

/** Kling 3.0 Omni: reference images as first (and optionally last) frame, 720p std or 1080p pro, native sound. */
function klingOmniFieldMap(references: { min: number; max: number }) {
  return {
    template: { mode: "pro", sound: "on" },
    prompt: { path: "prompt" },
    images: {
      path: "image_list",
      mode: "append",
      encoding: "base64",
      item: { image_url: "{data}", type: "{role}" },
      roles: ["first_frame", "end_frame"],
      min: references.min,
      max: references.max,
    },
    aspectRatio: { path: "aspect_ratio" },
    duration: { path: "duration", values: Object.fromEntries(Array.from({ length: 13 }, (_, i) => [String(i + 3), String(i + 3)])) },
    output: "kling",
  };
}

/**
 * Premium hosted image models the maintainer asked for (December 17, 2026): Nano Banana Pro 3, GPT
 * Image 2.6 Flare and Sunburst (from text and edit), and GPT Image 2 edit (B31). All seven passed
 * their first real runs on December 17, 2026 at 9:16 (docs/VERIFICATION.md, spike compare: GPT at
 * 864x1536 and medium quality, Pro 3 at 756x1344 and 1K, the edits with two references) and are
 * verified. None of them is a starter default: they come after every other Router recipe, text to
 * image names Nano Banana Pro from text as its hosted fallback (`DEFAULT_RECIPE_IDS`), and image
 * edit keeps Nano Banana 2.1, so outside the Quick Ad every pick is what it was before they existed.
 * The Quick Ad's mode names GPT Image 2.6 Sunburst as its defaults (`QUICK_AD_RECIPES` in the UGC
 * Ad plugin), a choice made there, not here. Ceilings (kept as first set) and their sources:
 * - Nano Banana Pro 3: the partner pricing page (https://docs.comfy.org/tutorials/partner-nodes/pricing,
 *   read December 17, 2026) has no row for it; the nearest, "Gemini Nano Banana 3", is 10.14 to 13.87
 *   credits an image at 1K before references. The ceiling is Nano Banana Pro's (0.25 USD), whose
 *   three-reference still measured about 36 credits.
 * - GPT Image 2.6 Flare and Sunburst: 13.12 credits an image at 1024x1024, medium quality, plus 2.47
 *   to 3.71 credits a reference. At about 1.3 megapixels that is about 15 credits from text (ceiling
 *   0.11 USD, 1.5 times) and at most 15 + 16 x 3.71 = 75 credits with 16 references (0.40 USD).
 * - GPT Image 2 edit: token rates only (2,025.6 credits per million input tokens, 7,600 per million
 *   output image tokens); about 12 credits of output plus about 3 a reference, at most about 62 with
 *   16 references (0.40 USD).
 * The partner page prices nodes; Router may differ, and a live Router quote replaces the ceiling
 * when the model offers one.
 */
function premiumImageRecipes(): RouterRecipe[] {
  const openaiRatios = Object.keys(OPENAI_CUSTOM_SIZES);
  const gemini = (capability: "text_to_image" | "image_edit") =>
    RouterRecipeSchema.parse({
      id: capability === "image_edit" ? "router-nano-banana-pro-3-edit" : "router-nano-banana-pro-3-t2i",
      kind: "router",
      title: capability === "image_edit" ? "Nano Banana Pro 3 on Comfy Router" : "Nano Banana Pro 3 from text on Comfy Router",
      capability,
      openWeights: false,
      verified: "2026-12-17",
      // VERIFICATION: spike compare, December 17, 2026, 756x1344 (9:16 at 1K).
      verifiedAspectRatios: ["9:16"],
      costHint:
        capability === "image_edit"
          ? "About 9 credits (0.04 USD) for a two-reference edit at 1K (measured December 17, 2026). Router's estimate reserves about 1.23 USD until it settles."
          : "About 8 credits (0.04 USD) an image at 1K (measured December 17, 2026). Router's estimate reserves about 1.23 USD until it settles.",
      ceilingUsd: 0.25,
      limits: { aspectRatios: [...GEMINI_RATIOS], sizeTiers: ["1K", "2K", "4K"], maxReferences: capability === "image_edit" ? 14 : 0 },
      defaults: { aspectRatio: capability === "image_edit" ? "9:16" : "4:5", sizeTier: "1K" },
      notes: "Google's Nano Banana Pro 3 (vertexai/gemini-nano-banana-pro-3), beside Nano Banana Pro. Takes up to 14 references. Verified at 9:16 and 1K, the edit with two references.",
      provider: "vertexai",
      model: "vertexai/gemini-nano-banana-pro-3",
      fieldMap: capability === "image_edit" ? geminiImageFieldMap({ min: 1, max: 14 }) : geminiImageFieldMap(),
    });
  const gpt = (model: string, name: string, slug: string, capability: "text_to_image" | "image_edit", ceilingUsd: number, costHint: string, verified: string) =>
    RouterRecipeSchema.parse({
      id: `router-${slug}-${capability === "image_edit" ? "edit" : "t2i"}`,
      kind: "router",
      title: capability === "image_edit" ? `${name} edit on Comfy Router` : `${name} from text on Comfy Router`,
      capability,
      openWeights: false,
      verified,
      // VERIFICATION: spike compare, December 17, 2026, 864x1536 (9:16).
      verifiedAspectRatios: ["9:16"],
      costHint,
      ceilingUsd,
      limits: { aspectRatios: openaiRatios, maxReferences: capability === "image_edit" ? OPENAI_MAX_IMAGES : 0 },
      defaults: { aspectRatio: capability === "image_edit" ? "9:16" : "4:5" },
      notes:
        capability === "image_edit"
          ? `OpenAI ${name} (${model}) editing from one to ${OPENAI_MAX_IMAGES} images; sending images is what selects the edit. Custom sizes, so 9:16, 16:9 and 4:5 come back exact. Verified at 9:16 with two references.`
          : `OpenAI ${name} (${model}) from a prompt alone. Custom sizes, so 9:16, 16:9 and 4:5 come back exact. Verified at 9:16.`,
      provider: "openai",
      model,
      fieldMap: capability === "image_edit" ? openaiImageFieldMap(model, { min: 1, max: OPENAI_MAX_IMAGES }) : openaiImageFieldMap(model),
    });
  const flare = "openai/gpt-image-2.6-flare";
  const sunburst = "openai/gpt-image-2.6-sunburst";
  // Measured by Router's credits header (docs/VERIFICATION.md, December 17, 2026), 864x1536, medium.
  const t2iHint = "About 6 credits (0.03 USD) an image at 864x1536, medium quality (measured December 17, 2026).";
  const editHint = "About 9 credits (0.04 USD) for a two-reference edit at 864x1536, medium quality (measured December 17, 2026).";
  const verified = "2026-12-17";
  return [
    gemini("text_to_image"),
    gemini("image_edit"),
    gpt(flare, "GPT Image 2.6 Flare", "gpt-image-2.6-flare", "text_to_image", 0.11, t2iHint, verified),
    gpt(flare, "GPT Image 2.6 Flare", "gpt-image-2.6-flare", "image_edit", 0.4, editHint, verified),
    gpt(sunburst, "GPT Image 2.6 Sunburst", "gpt-image-2.6-sunburst", "text_to_image", 0.11, t2iHint, verified),
    gpt(sunburst, "GPT Image 2.6 Sunburst", "gpt-image-2.6-sunburst", "image_edit", 0.4, editHint, verified),
    gpt("openai/gpt-image-2", "GPT Image 2", "gpt-image-2", "image_edit", 0.4, "About 12 credits (0.06 USD) for a two-reference edit at 864x1536, medium quality (measured December 17, 2026).", verified),
  ];
}

/** The premium image recipes, in the order the selector lists them; see `premiumImageRecipes`. */
export const PREMIUM_IMAGE_RECIPES: RouterRecipe[] = premiumImageRecipes();

export const ROUTER_RECIPES: RouterRecipe[] = [
  RouterRecipeSchema.parse({
    id: "router-nano-banana-2.1-edit",
    kind: "router",
    title: "Nano Banana 2.1 on Comfy Router",
    capability: "image_edit",
    openWeights: false,
    verified: "2026-10-26",
    // VERIFICATION: the October 26 spike composite, 768x1376 (no ratio stated; that is Gemini's 1K 9:16 size).
    verifiedAspectRatios: ["9:16"],
    costHint: "About 13 credits for a two-reference still at 1K.",
    ceilingUsd: 0.15,
    limits: { aspectRatios: [...GEMINI_RATIOS], sizeTiers: ["1K", "2K", "4K"], maxReferences: 14 },
    defaults: { aspectRatio: "9:16", sizeTier: "1K" },
    provider: "vertexai",
    model: "vertexai/gemini-nano-banana-2.1",
    fieldMap: geminiImageFieldMap({ min: 1, max: 14 }),
  }),
  RouterRecipeSchema.parse({
    id: "router-nano-banana-pro-edit",
    kind: "router",
    title: "Nano Banana Pro on Comfy Router",
    capability: "image_edit",
    openWeights: false,
    verified: "2026-10-27",
    // VERIFICATION: the October 27 09:24 live-premium still, 9:16 at 1K (768x1376).
    verifiedAspectRatios: ["9:16"],
    costHint: "About 36 credits (0.17 USD) for a three-reference still at 1K.",
    ceilingUsd: 0.25,
    limits: { aspectRatios: [...GEMINI_RATIOS], sizeTiers: ["1K", "2K", "4K"], maxReferences: 14 },
    defaults: { aspectRatio: "9:16", sizeTier: "1K" },
    notes: "Google's Gemini 3 Pro Image (Nano Banana Pro). Takes up to 14 references, so a sheet, a product and a set fit in one still.",
    provider: "vertexai",
    model: "vertexai/gemini-3-pro-image",
    fieldMap: geminiImageFieldMap({ min: 1, max: 14 }),
  }),
  RouterRecipeSchema.parse({
    id: "router-nano-banana-pro-t2i",
    kind: "router",
    title: "Nano Banana Pro from text on Comfy Router",
    capability: "text_to_image",
    openWeights: false,
    verified: null,
    costHint: "Expected near the edit price, about 36 credits (0.17 USD) at 1K; not yet measured.",
    ceilingUsd: 0.25,
    limits: { aspectRatios: [...GEMINI_RATIOS], sizeTiers: ["1K", "2K", "4K"], maxReferences: 0 },
    defaults: { aspectRatio: "4:5", sizeTier: "1K" },
    notes: "Google's Gemini 3 Pro Image (Nano Banana Pro) with no references: faces, products and places from a prompt alone.",
    provider: "vertexai",
    model: "vertexai/gemini-3-pro-image",
    fieldMap: geminiImageFieldMap(),
  }),
  RouterRecipeSchema.parse({
    id: "router-kling-3-omni-i2v",
    kind: "router",
    title: "Kling 3.0 Omni image to video on Comfy Router",
    capability: "image_to_video",
    openWeights: false,
    verified: "2026-10-27",
    // VERIFICATION: the October 27 09:28 live-premium clip, 9:16 (1088x1904).
    verifiedAspectRatios: ["9:16"],
    costHint: "About 148 credits (0.70 USD) for 5 s in pro mode with sound; the reservation scales with the beat's length.",
    ceilingUsd: 0.8,
    limits: { aspectRatios: ["9:16", "16:9", "1:1"], durations: Array.from({ length: 13 }, (_, i) => i + 3), maxReferences: 1 },
    defaults: { aspectRatio: "9:16", durationSeconds: 5 },
    notes: "1080p pro mode with native sound. The approved still is the first frame. Output is 1088x1904 for 9:16; the export scales it to 1080x1920.",
    length: { native: "kling_first_last" },
    provider: "kling",
    model: "kling/kling-v3-omni",
    fieldMap: klingOmniFieldMap({ min: 1, max: 1 }),
  }),
  RouterRecipeSchema.parse({
    id: "router-kling-3-omni-flf2v",
    kind: "router",
    title: "Kling 3.0 Omni first and last frame on Comfy Router",
    capability: "first_last_to_video",
    openWeights: false,
    verified: null,
    costHint: "Expected near the image-to-video price, about 148 credits (0.70 USD) for 5 s in pro mode; not yet measured.",
    ceilingUsd: 0.8,
    limits: { aspectRatios: ["9:16", "16:9", "1:1"], durations: Array.from({ length: 13 }, (_, i) => i + 3), maxReferences: 2 },
    defaults: { aspectRatio: "9:16", durationSeconds: 5 },
    notes: "1080p pro mode with native sound. The first still is the first frame, the second the last frame.",
    length: { native: "kling_first_last" },
    provider: "kling",
    model: "kling/kling-v3-omni",
    fieldMap: klingOmniFieldMap({ min: 2, max: 2 }),
  }),
  RouterRecipeSchema.parse({
    id: "router-ltx-2.5-fast",
    kind: "router",
    title: "LTX 2.5 Fast on Comfy Router",
    capability: "text_to_video",
    openWeights: false,
    verified: null,
    costHint: "Priced by Router per second; not yet measured here.",
    ceilingUsd: 1,
    limits: { aspectRatios: ["9:16", "16:9"], durations: [2, 3, 4, 5, 6, 8, 10] },
    defaults: { aspectRatio: "9:16", durationSeconds: 5 },
    notes: "Router's schema for this model takes a prompt only, so it cannot animate a start frame.",
    provider: "ltx",
    model: "ltx/ltx-2-5-fast",
    fieldMap: {
      template: { generate_audio: true, fps: 24 },
      prompt: { path: "prompt" },
      aspectRatio: { path: "resolution", values: { "9:16": "1080x1920", "16:9": "1920x1080" } },
      duration: { path: "duration" },
      output: "ltx",
    },
  }),
  RouterRecipeSchema.parse({
    id: "router-wan-3-i2v",
    kind: "router",
    title: "Wan 3 image to video on Comfy Router",
    capability: "image_to_video",
    openWeights: false,
    verified: null,
    costHint: "Priced by Router; not yet measured here.",
    ceilingUsd: 1,
    limits: { aspectRatios: ["9:16", "16:9", "1:1"], durations: [5], maxReferences: 1 },
    defaults: { aspectRatio: "9:16", durationSeconds: 5 },
    provider: "wan",
    model: "wan/wan3.0-video",
    fieldMap: {
      template: { input: {}, parameters: { resolution: "720P", prompt_extend: false, audio: true, watermark: false } },
      prompt: { path: "input.prompt" },
      images: {
        path: "input.media",
        mode: "append",
        encoding: "data_url",
        item: { type: "{role}", url: "{data}" },
        roles: ["first_frame"],
        min: 1,
        max: 1,
      },
      aspectRatio: { path: "parameters.ratio" },
      duration: { path: "parameters.duration" },
      seed: { path: "parameters.seed" },
      output: "wan",
    },
  }),
  RouterRecipeSchema.parse({
    id: "router-wan-3-flf2v",
    kind: "router",
    title: "Wan 3 first and last frame on Comfy Router",
    capability: "first_last_to_video",
    openWeights: false,
    verified: null,
    costHint: "Priced by Router; not yet measured here.",
    ceilingUsd: 1,
    limits: { aspectRatios: ["9:16", "16:9", "1:1"], durations: [5], maxReferences: 2 },
    defaults: { aspectRatio: "9:16", durationSeconds: 5 },
    provider: "wan",
    model: "wan/wan3.0-video",
    fieldMap: {
      template: { input: {}, parameters: { resolution: "720P", prompt_extend: false, audio: true, watermark: false } },
      prompt: { path: "input.prompt" },
      images: {
        path: "input.media",
        mode: "append",
        encoding: "data_url",
        item: { type: "{role}", url: "{data}" },
        roles: ["first_frame", "last_frame"],
        min: 2,
        max: 2,
      },
      aspectRatio: { path: "parameters.ratio" },
      duration: { path: "parameters.duration" },
      seed: { path: "parameters.seed" },
      output: "wan",
    },
  }),
  // The Shorts upscale path (F14). Request and result, from the schema Router validates against,
  // https://docs.comfy.org/router-schemas/pruna/p-video-upscale.json: the body is `{ input: { video,
  // target, fps?, turbo? } }`; `video` is a publicly readable http(s) URL (required when `fps` is
  // omitted, at most 512 MiB), uploaded first (`./router-upload` in the executors); `target` sets the
  // pixel area and keeps the clip's shape, so a 9:16 crop at "1080p" comes back 1080x1920; the result
  // is `{ status: "succeeded", generation_url }`, an H.264 MP4 with the source's sound copied
  // (https://docs.pruna.ai/en/stable/docs_pruna_endpoints/performance_models/p-video-upscale.html).
  // Queued-only: https://docs.comfy.org/development/comfy-router/models/pruna/p-video-upscale/code.
  // Price: 6.03 credits per second of returned video at 1080p up to 30 fps, rounded up to a whole
  // second, and no pre-flight estimate (https://docs.comfy.org/tutorials/partner-nodes/pricing, Pruna,
  // "Video: P-Video Upscale", read December 10, 2026). Measured on the December 10 run: 25.32 credits
  // for a 5.04 s clip, about 5.0 a second. The ceiling is 1.5 times that for 15 s (0.54 USD), scaled by
  // the clip's length in whole seconds, and it covers the documented price too.
  RouterRecipeSchema.parse({
    id: "router-pruna-p-video-upscale",
    kind: "router",
    title: "Pruna P-Video Upscale on Comfy Router",
    capability: "video_upscale",
    openWeights: false,
    verified: "2026-12-10",
    // VERIFICATION: the December 10 upscale, 324x576 to 1080x1920.
    verifiedAspectRatios: ["9:16"],
    costHint: "About 5 credits a second at 1080p (25 measured for a 5 s clip); the price list says about 6. No price before the run, so the ceiling for the clip's length is reserved.",
    ceilingUsd: 0.54,
    limits: { aspectRatios: ["9:16"], sizes: [[1080, 1920]] },
    defaults: { aspectRatio: "9:16", durationSeconds: 15 },
    notes:
      "Takes a Short's 9:16 crop of a horizontal clip and returns about 1080x1920 at the crop's own length and frame rate, with its sound. Verified on the 324x576 crop of an LTX clip. At most 1,200 frames at 1080p (50 s at 24 fps).",
    provider: "pruna",
    model: "pruna/p-video-upscale",
    delivery: "queued",
    fieldMap: {
      template: { input: { target: "1080p" } },
      video: { path: "input.video", encoding: "url" },
      output: "pruna",
    },
  }),
  // Hosted voices (B35, listed by A40): a voice-over or a read in a character's hosted voice. The
  // tools layer passes over them for a run without a voice id, so a character with none is read by
  // the cloning recipes as before.
  ...HOSTED_VOICE_RECIPES,
  ...PREMIUM_IMAGE_RECIPES,
];

const MOCK_CAPABILITIES: Capability[] = ["text_to_image", "image_edit", "image_to_video", "first_last_to_video", "text_to_video", "speech_to_video", "text_to_speech", "speech_to_text", "video_upscale"];

export const MOCK_RECIPES: MockRecipe[] = MOCK_CAPABILITIES.map((capability) =>
  MockRecipeSchema.parse({
    id: `mock-${capability.replaceAll("_", "-")}`,
    kind: "mock",
    title: `Mock ${capability.replaceAll("_", " ")} (no AI, free)`,
    capability,
    openWeights: false,
    verified: null,
    costHint: "Free. A labeled placeholder, not a generation.",
    ceilingUsd: 0,
    limits: { maxReferences: 16 },
    defaults: { aspectRatio: "9:16" },
  }),
);

/**
 * The default recipe per MVP capability, its siblings (the same family at other reference counts,
 * tried next), the hosted alternative, and the mock, by recipe id.
 */
export const DEFAULT_RECIPE_IDS: Partial<Record<Capability, { primary: string; siblings?: string[]; hosted?: string; mock: string }>> = {
  // `hosted` names the pick text to image already fell back to when no open-weights workflow could
  // run (the first hosted recipe in catalog order), so verifying a later hosted recipe changes nothing.
  text_to_image: { primary: "z-image-turbo-t2i", hosted: "router-nano-banana-pro-t2i", mock: "mock-text-to-image" },
  image_edit: { primary: "qwen-image-edit-2511-2ref", siblings: ["qwen-image-edit-2511-1ref", "qwen-image-edit-2511-3ref"], hosted: "router-nano-banana-2.1-edit", mock: "mock-image-edit" },
  image_to_video: { primary: "ltx-2.5-i2v", hosted: "router-kling-3-omni-i2v", mock: "mock-image-to-video" },
  first_last_to_video: { primary: "ltx-2.5-flf2v", hosted: "router-kling-3-omni-flf2v", mock: "mock-first-last-to-video" },
  text_to_video: { primary: "wan-2.2-t2v", hosted: "router-ltx-2.5-fast", mock: "mock-text-to-video" },
  speech_to_video: { primary: "wan-2.2-s2v", mock: "mock-speech-to-video" },
  text_to_speech: { primary: "chatterbox-turbo-tts", siblings: ["qwen3-tts-voice-clone"], mock: "mock-text-to-speech" },
  // Fish Audio on Comfy Cloud (the December 17 choice); open-weights Whisper is planned (`./transcription`).
  speech_to_text: { primary: FISH_TRANSCRIBE_ID, mock: "mock-speech-to-text" },
};

/**
 * The default recipe per purpose, used before the capability's starter primary (after a recipe the
 * user requested or set as the workspace default). A purpose default only counts while its recipe
 * is in the catalog, verified, and tagged with the purpose; otherwise the capability default runs.
 *
 * `character_start` is the face lock's text-to-image recipe. It stays unset until the v0.2 Krea 2
 * spike (TASKS B24) passes its three measured runs. The flip is two edits in this file: add
 * `character_start: "krea-2-turbo-t2i",` here and `tags: ["character_start"],` to Krea's
 * WORKFLOW_META entry, with its ceilingUsd set to about 1.5 times the measured cost.
 *
 * `read_recording` is the talking recording made from an approved read (A41): LTX 2.5 audio to video,
 * chosen by the B40 spike for following a long read in segments, verified through the app on
 * December 22, 2026 (B41). The same recipe made a Microdrama beat's clip from its read on December
 * 23, 2026 (B42), in one run and in two.
 */
export const DEFAULT_PURPOSE_RECIPE_IDS: Partial<Record<RecipeTag, string>> = { read_recording: "ltx-2.5-a2v" };

/** The purpose default among loaded recipes, when it is configured, verified, and tagged. */
export function purposeRecipe(recipes: readonly Recipe[], purpose: RecipeTag, ids: Partial<Record<RecipeTag, string>> = DEFAULT_PURPOSE_RECIPE_IDS): Recipe | undefined {
  const id = ids[purpose];
  const recipe = id ? recipes.find((entry) => entry.id === id) : undefined;
  return recipe?.verified && recipe.tags?.includes(purpose) ? recipe : undefined;
}

/**
 * The same check from the curated tables alone, for callers without the loaded catalog (the
 * assistant's stage guidance picks the face prompt variant with it).
 */
export function purposeRecipeId(
  purpose: RecipeTag,
  ids: Partial<Record<RecipeTag, string>> = DEFAULT_PURPOSE_RECIPE_IDS,
  meta: Record<string, WorkflowMeta> = WORKFLOW_META,
  router: readonly RouterRecipe[] = ROUTER_RECIPES,
): string | undefined {
  const id = ids[purpose];
  if (!id) return undefined;
  const hosted = router.find((recipe) => recipe.id === id);
  const verified = meta[id]?.verified ?? hosted?.verified;
  const tags = meta[id]?.tags ?? hosted?.tags;
  return verified && tags?.includes(purpose) ? id : undefined;
}

/**
 * Whether the mock recipes are listed. They exist for tests and the acceptance smoke, not for
 * creators, so a real install hides them unless `MOCK_RECIPES=1` is set.
 */
export function mockRecipesEnabled(): boolean {
  return process.env.MOCK_RECIPES === "1";
}

/**
 * Every starter recipe: the workflow sidecars on disk and the curated Router recipes, plus the
 * mocks when `options.mocks` (default: {@link mockRecipesEnabled}) allows them.
 */
export async function defaultRecipes(workflowsDir: string = defaultWorkflowsDir(), options: { mocks?: boolean } = {}): Promise<Recipe[]> {
  const { recipes } = await loadWorkflowRecipes(workflowsDir, WORKFLOW_META);
  const mocks = options.mocks ?? mockRecipesEnabled();
  return [...recipes, ...ROUTER_RECIPES, ...(mocks ? MOCK_RECIPES : [])];
}

/**
 * Recipes for a capability: verified first, then unverified, mocks last. This is the one place that
 * answers "which recipes are available for this capability". With `routing` (the backend list and
 * key status, `GenerationContext.routing`) it keeps only recipes some backend can run now: the
 * default backend, or Comfy Cloud as the fallback, per `placeRecipe`. Use `recipeAvailability` to
 * keep every recipe with its placement and the reason one cannot run.
 */
export function recipesFor(recipes: Recipe[], capability: Capability, routing?: BackendRouting): Recipe[] {
  const ranked = rankRecipes(recipes.filter((recipe) => recipe.capability === capability));
  return routing ? ranked.filter((recipe) => placeRecipe(recipe, routing).ok) : ranked;
}

function rankRecipes(recipes: Recipe[]): Recipe[] {
  const rank = (recipe: Recipe) => (recipe.kind === "mock" ? 2 : recipe.verified ? 0 : 1);
  return [...recipes].sort((a, b) => rank(a) - rank(b));
}

/** Every recipe for a capability, in `recipesFor` order, with where it would run or why it cannot. */
export function recipeAvailability(recipes: Recipe[], capability: Capability, routing: BackendRouting): { recipe: Recipe; placement: Placement }[] {
  return placeRecipes(rankRecipes(recipes.filter((recipe) => recipe.capability === capability)), routing);
}
