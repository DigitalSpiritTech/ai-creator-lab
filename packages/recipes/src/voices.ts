/**
 * Hosted voices (B35): Fish Audio S3 Pro on Comfy Router as a `text_to_speech` recipe that reads a
 * line in a voice chosen by its id, and the stock voices on offer. It takes no voice sample and
 * clones nothing; the id travels in the generation input's `slots.voiceId` (`VOICE_ID_SLOT`) and
 * goes to Fish's `reference_id` (`fieldMap.voiceId`). A run without an id is refused before any
 * request. It is no starter default for text to speech: a character with no voice id is read by
 * the cloning recipes as before.
 *
 * Listed in the starter catalog (`ROUTER_RECIPES`) since A40, together with a recipe pick in the
 * tools layer that passes over a recipe whose `recipeVoiceInput` is `"id"` when the run has no voice
 * id (and refuses one named for such a run), so it is never picked for, or named as the fix to, a
 * voice-over cloned from a sample. `generate_voice_over` prefers it for a character whose hosted
 * voice it can read (after a per-run choice and the project's preference).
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
 *
 * Verified December 22, 2026 (docs/VERIFICATION.md, 13:01; TASKS B35): two reads through the app in
 * the stock voice Sarah, MP3 mono at 44.1 kHz, 11.00 s and 11.55 s for four lines sent as four
 * paragraphs, with a pause of 0.53 to 0.71 s at every paragraph break; 0.47 credits each as Router
 * reported, equal to the live quote. At that rate a 60 s read is about 2.6 credits, so the ceiling
 * stands.
 *
 * Run again through the app on December 23, 2026 (docs/VERIFICATION.md, 13:01; TASKS B42), in a
 * second stock voice: five one-line reads for a Microdrama's beats, three in Sarah and two in Adrian,
 * MP3 mono at 44.1 kHz, 1.85 to 7.55 s, under 1 credit together by the balance (live quotes of 0.09
 * to 0.36 each, 0.84 in all). The verified date stays the first run's.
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
 * Fish Audio's stock voices this repository has run (the December 17 comparison and B40; both
 * through the app on December 23, 2026, B42), by their Fish ids. Only these two: other presets are not listed until their ids are read from Fish.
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
  // VERIFICATION: the December 22 13:01 run through the app (two reads in Sarah; B35), and the
  // December 23 13:01 Microdrama run (reads in Sarah and Adrian; B42).
  verified: "2026-12-22",
  costHint: "0.47 credits for an 11 s four-line read through the app (December 22, 2026), as Router reported; about 0.15 a line. Reserves 0.02 USD (4.2 credits), 1.5 times a 60 s read.",
  ceilingUsd: 0.02,
  limits: {},
  defaults: {},
  // Tagged so the card's selector listed it before its logged run (A40); verified, it is listed anyway.
  tags: ["offered"],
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

/** Recipes that read in a hosted voice by its id; listed in `ROUTER_RECIPES` (A40). */
export const HOSTED_VOICE_RECIPES: readonly RouterRecipe[] = [FISH_S3_PRO_RECIPE];
