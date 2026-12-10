/** The F14 spike's guards: one admission per planned run, the output check, and one step per command. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { EXPECTED, SESSION_CAP_CREDITS, STEPS_CAP_CREDITS, UPSCALE_RESERVE_CREDITS, oneAdmission, outputProblems, parseStep } from "../apps/creator/scripts/spike/f14-plan";

test("the paid cap closes once the planned request has a job, however often it was read before", () => {
  let admitted = false;
  const allowance = oneAdmission(0.4, () => admitted);
  assert.deepEqual([allowance(), allowance()], [0.4, 0.4], "the whole-proposal check and the admission both read it");
  admitted = true;
  assert.equal(allowance(), 0, "an automatic retry is refused");
  assert.equal(STEPS_CAP_CREDITS + UPSCALE_RESERVE_CREDITS, SESSION_CAP_CREDITS);
});

test("an output passes only at the expected size, and a clip only at its length with sound", () => {
  assert.deepEqual(outputProblems(EXPECTED.still, { width: 1344, height: 768 }), []);
  assert.deepEqual(outputProblems(EXPECTED.recompose, { width: 1344, height: 768 }), ["1344x768 instead of 768x1344"]);
  assert.deepEqual(outputProblems(EXPECTED.clip, { width: 1024, height: 576, durationSeconds: 5.0417, hasAudio: true }), []);
  assert.deepEqual(outputProblems(EXPECTED.clip, { width: 1024, height: 576, durationSeconds: 3, hasAudio: false }), ["3 s instead of about 5.04 s", "no sound"]);
});

test("a paid command names exactly one step", () => {
  assert.equal(parseStep(" clip "), "clip");
  assert.throws(() => parseStep(undefined), /Set STEP to one of still, clip, recompose/);
  assert.throws(() => parseStep("still,clip"), /Set STEP/);
});
