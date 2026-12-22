/**
 * Hosted voices (B35): Fish Audio S3 Pro on Comfy Router as a `text_to_speech` recipe that reads a
 * line in a voice chosen by its id, and the stock voices on offer. It takes no voice sample and
 * clones nothing; the id travels in the generation input's `slots.voiceId` (`VOICE_ID_SLOT`) and
 * goes to Fish's `reference_id` (`fieldMap.voiceId`). A run without an id is refused before any
 * request. It is no default for text to speech anywhere: a character with no voice id is read by
 * the cloning recipes as before, and choosing this recipe for a character's voice is A40's.
 *
 * Not in the starter catalog (`ROUTER_RECIPES`, `defaultRecipes`) yet, so nothing lists, picks, or
 * submits it through the app. The tools layer's recipe pick falls through to any runnable recipe of
 * a capability: listed now, this recipe would be picked for a voice-over whose sample neither
 * cloning recipe can use, and named as the fix in their refusals, though no character can carry a
 * voice id before A39. A40 lists `HOSTED_VOICE_RECIPES` together with a pick that passes over a
 * recipe whose `recipeVoiceInput` is `"id"` when the run has no voice id.
 *
 * The body is the one the B40 spike sent (docs/VERIFICATION.md, 2026-12-21 12:41, and
 * `apps/creator/scripts/spike/voice-plan.ts` `readBody`): MP3 at 192 kbps and 44.1 kHz, text
 * normalized, normal latency. `temperature` and `top_p` are accepted by Router and ignored by this
 * model; they stay so the body is the verified one. The schema is the live one read December 21
 * (`tests/fixtures/router/schema-fishaudio__s3-pro.json`). The answer is the MP3's bytes, not a
 * document (the `binary` output family).
 *
 * Price, from Router's credit headers on B40 (they matched the balance): 0.11 to 0.15 credits for an
 * 8 to 12 word line and 0.50 for a four-line read of 10 s (29 words); the December 17 comparison
 * read about 13 s of script for 0.6. The ceiling covers a whole 60 s Ad read in one run (about 2.6
 * credits at the four-line rate, about 2.5 at the comparison's) at 1.5 times: 3.9 credits, rounded
 * up to 0.02 USD (4.2 credits at 210 per USD). It does not scale with the beat's length.
 * @packageDocumentation
 */
import { type RouterRecipe, RouterRecipeSchema } from "@creator-lab/core/catalog";

export const FISH_S3_PRO_ID = "router-fish-s3-pro";

/** A provider's stock voice: what a character's voice can be set to without cloning. */
export interface StockVoice {
  provider: "fishaudio";
  /** The provider's voice id, sent as `slots.voiceId`. */
  id: string;
  label: string;
}

/**
 * Fish Audio's stock voices this repository has run (the December 17 comparison and B40), by their
 * Fish ids. Only these two: other presets are not listed until their ids are read from Fish.
 */
export const FISH_STOCK_VOICES: readonly StockVoice[] = Object.freeze([
  Object.freeze({ provider: "fishaudio", id: "933563129e564b19a115bedd57b7406a", label: "Sarah" }),
  Object.freeze({ provider: "fishaudio", id: "bf322df2096a46f18c579d0baa36f41d", label: "Adrian" }),
]);

export const FISH_S3_PRO_RECIPE: RouterRecipe = RouterRecipeSchema.parse({
  id: FISH_S3_PRO_ID,
  kind: "router",
  title: "Fish Audio S3 Pro voice on Comfy Router",
  capability: "text_to_speech",
  openWeights: false,
  // Unverified until one logged run through the app (B35); the B40 spike called the model directly.
  verified: null,
  costHint: "About 0.15 credits a line and 0.5 for a four-line read (measured December 21, 2026). Reserves 0.02 USD (4.2 credits), 1.5 times a 60 s read.",
  ceilingUsd: 0.02,
  limits: {},
  defaults: {},
  notes:
    "Reads the line in a Fish Audio voice chosen by its id (a stock voice such as Sarah or Adrian); takes no voice sample and clones nothing. MP3 at 44.1 kHz. A run without a voice id is refused before anything is sent.",
  provider: "fishaudio",
  model: "fishaudio/s3-pro",
  fieldMap: {
    template: { format: "mp3", mp3_bitrate: 192, sample_rate: 44100, normalize: true, latency: "normal", temperature: 0.7, top_p: 0.7, prosody: { speed: 1, volume: 0 } },
    prompt: { path: "text" },
    voiceId: { path: "reference_id" },
    output: "binary",
  },
});

/** Recipes that read in a hosted voice by its id; for the catalog once the pick knows voice ids (A40). */
export const HOSTED_VOICE_RECIPES: readonly RouterRecipe[] = [FISH_S3_PRO_RECIPE];
