/**
 * What a voice recipe needs of its sample. A cloning model can need a sample strictly longer than
 * some length (Chatterbox Turbo asserts over 5.0 s) or the words spoken in it (Qwen3-TTS without
 * x_vector_only), and a node may report neither usefully: so the app decides before any spend.
 * Pure: the sample's decoded length and its transcript come in.
 * @packageDocumentation
 */
import type { Recipe } from "./recipes";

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
