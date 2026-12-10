/**
 * What the F14 verification spike (`./f14`, TASKS B29) runs, and its two guards: the admission gate
 * and the output check. No I/O, so the tests cover it offline.
 * @packageDocumentation
 */
import type { BeatInput } from "@creator-lab/core/domain/script";

export const STEP_IDS = ["still", "clip", "recompose"] as const;
export type StepId = (typeof STEP_IDS)[number];

/** The session cap on ceilings, in credits, for these steps and the Pruna upscale together. */
export const SESSION_CAP_CREDITS = 150;
/** Kept free for `npm run spike:upscale`: a 5.04 s crop reserved 0.26 USD at the ceiling before the run. */
export const UPSCALE_RESERVE_CREDITS = 55;
export const STEPS_CAP_CREDITS = SESSION_CAP_CREDITS - UPSCALE_RESERVE_CREDITS;

export interface ExpectedRun {
  recipeId: string;
  width: number;
  height: number;
  references: number;
  /** Set for a clip: its length in seconds. A clip must also have sound. */
  seconds?: number;
}

export const EXPECTED: Record<StepId, ExpectedRun> = {
  still: { recipeId: "qwen-image-edit-2511-2ref", width: 1344, height: 768, references: 2 },
  clip: { recipeId: "ltx-2.5-i2v", width: 1024, height: 576, references: 1, seconds: 5.04 },
  recompose: { recipeId: "qwen-image-edit-2511-3ref", width: 768, height: 1344, references: 3 },
};

export const PRODUCT_APPEARANCE = "a matte dark green insulated steel bottle with a brushed steel cap";
export const WARDROBE = "Olive utility jacket over a white tee";

export const BEAT: BeatInput = {
  type: "talking",
  purpose: "hook",
  spokenLine: "Honestly, it was still cold when I got home.",
  visual: "Avery Lane at a bright kitchen counter holding the Ridgeline bottle, talking to the camera",
  setting: "a bright kitchen with a light wooden counter by a window",
  productVisible: true,
  durationSeconds: 5,
};

export function parseStep(value: string | undefined): StepId {
  const step = STEP_IDS.find((id) => id === value?.trim());
  if (!step) throw new Error(`Set STEP to one of ${STEP_IDS.join(", ")}: one paid run per command, so its output is looked at before the next one spends.`);
  return step;
}

/**
 * The paid cap the run path sees: open only until the one planned request has a job. However often
 * the policy is read, the automatic black-output retry finds no budget, and so does a resumed run.
 */
export function oneAdmission(capUsd: number, admitted: () => boolean): () => number {
  return () => (admitted() ? 0 : capUsd);
}

export interface RunOutput {
  width: number;
  height: number;
  durationSeconds?: number;
  hasAudio?: boolean;
}

/** What is wrong with an output, empty when it is what the step expects. */
export function outputProblems(expected: ExpectedRun, output: RunOutput): string[] {
  const problems: string[] = [];
  if (output.width !== expected.width || output.height !== expected.height) problems.push(`${output.width}x${output.height} instead of ${expected.width}x${expected.height}`);
  if (expected.seconds !== undefined) {
    if (Math.abs((output.durationSeconds ?? 0) - expected.seconds) > 0.25) problems.push(`${output.durationSeconds ?? 0} s instead of about ${expected.seconds} s`);
    if (!output.hasAudio) problems.push("no sound");
  }
  return problems;
}
