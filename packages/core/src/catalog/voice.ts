/**
 * What a voice recipe needs. A recipe reads in a voice it is given either as a sample it clones
 * (the open-weights workflows) or as a hosted voice's id (Fish Audio on Router, B35); see
 * `recipeVoiceInput`. A cloning model can need a sample strictly longer than some length
 * (Chatterbox Turbo asserts over 5.0 s) or the words spoken in it (Qwen3-TTS without
 * x_vector_only), and a node may report neither usefully: so the app decides before any spend.
 * Pure: the sample's decoded length and its transcript come in.
 * @packageDocumentation
 */
import { z } from "zod";
import type { Recipe } from "./recipes";
import { audioSlotNames } from "./slots";

/** The generation input slot (`GenerationInput.slots`) that carries a hosted voice's id. */
export const VOICE_ID_SLOT = "voiceId";

/** The longest hosted voice id accepted anywhere (Fish Audio's are 32 hex characters). */
export const MAX_VOICE_ID_LENGTH = 64;

/**
 * A hosted voice's id as a provider writes it: 1 to {@link MAX_VOICE_ID_LENGTH} letters, digits,
 * underscores, and hyphens, trimmed. The one rule for a voice id (A44): the character's voice
 * (`ProviderVoiceIdSchema`), the Router request body, and the recipe options route and tool all use it.
 */
export const VoiceIdSchema = z
  .string()
  .trim()
  .regex(
    new RegExp(`^[A-Za-z0-9_-]{1,${MAX_VOICE_ID_LENGTH}}$`),
    `A voice id is 1 to ${MAX_VOICE_ID_LENGTH} letters, digits, underscores, or hyphens, with no spaces (a Fish Audio id looks like 933563129e564b19a115bedd57b7406a).`,
  );

/** How a recipe takes the voice it reads in: a hosted voice's id, a sample it clones, or no voice. */
export type RecipeVoiceInput = "id" | "sample" | null;

/**
 * What kind of voice a recipe takes. `"id"`: a Router recipe with `fieldMap.voiceId`; it reads in
 * the voice named by `slots.voiceId` and takes no sample. `"sample"`: a text to speech workflow with
 * an audio slot, which clones the voice sample (`GenerationInput.audio`), and the mock text to
 * speech, which stands in for those and is given the sample as they are. `null`: everything else,
 * including a speech to video or transcription workflow, whose audio slot is a recording, not a voice.
 */
export function recipeVoiceInput(recipe: Recipe): RecipeVoiceInput {
  if (recipe.kind === "router") return recipe.fieldMap.voiceId ? "id" : null;
  if (recipe.capability !== "text_to_speech") return null;
  if (recipe.kind === "mock") return "sample";
  return audioSlotNames(recipe.sidecar).length > 0 ? "sample" : null;
}

/** The voice id a generation input carries in `slots.voiceId`, trimmed, or undefined when it has none. */
export function inputVoiceId(slots: Readonly<Record<string, string | number | boolean>> | undefined): string | undefined {
  const value = slots?.[VOICE_ID_SLOT];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** A voice sample as the recipes see it. */
export interface VoiceSample {
  /** The decoded length. */
  seconds: number;
  /** The words spoken in it: given for the run, else the sample asset's own. */
  transcript?: string;
}

export type VoiceSampleGap = { kind: "short"; overSeconds: number } | { kind: "transcript" };

/** Why this recipe cannot use this sample, or undefined when it can (or there is no sample to check). */
export function voiceSampleGap(recipe: Pick<Recipe, "limits">, sample: VoiceSample | undefined): VoiceSampleGap | undefined {
  if (!sample) return undefined;
  const { voiceSampleOverSeconds: over, voiceSampleNeedsTranscript } = recipe.limits;
  if (over !== undefined && sample.seconds <= over) return { kind: "short", overSeconds: over };
  if (voiceSampleNeedsTranscript && !sample.transcript) return { kind: "transcript" };
  return undefined;
}

/** A sample's length for a message, rounded down, so 4.999 s never reads as 5.00 s. */
export function sampleLength(seconds: number): string {
  return `${(Math.floor(seconds * 100 + 1e-6) / 100).toFixed(2)} s`;
}
