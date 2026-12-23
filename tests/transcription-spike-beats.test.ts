/**
 * `npm run spike:transcribe`'s script from SCRIPT_LINES (`beatsFor`), offline (B45): each beat is sized
 * by its line's share of the words, not an equal share of the recording, so a long line next to a short
 * one passes `save_script`'s words-per-second check. On December 23 (B42) an equal share refused episode
 * 2's lines of "The Spare Key" twice before anything was paid. Importing the script runs nothing: its
 * `main` runs only as the command. No network, no key, and the real `save_script` on a temporary store.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterEach, describe, test } from "node:test";
import { wordCount } from "@creator-lab/core/domain/common";
import { BeatInputSchema, maxWords } from "@creator-lab/core/domain/script";
import { type ToolContext, callTool, createGenerationContext } from "@/server/tools";
import { beatsFor } from "../apps/creator/scripts/spike/transcribe";
import { clock, seedProject, tempStore } from "./support/domain-fixtures";

const workflowsDir = fileURLToPath(new URL("../packages/recipes/workflows", import.meta.url));
const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

// Episode 2 of "The Spare Key" (docs/VERIFICATION.md, 2026-12-23 13:01): 9 words, then 19, in 10.13 s.
const SHORT_LINE = "It opened a door with no number on it.";
const LONG_LINE = "Nobody has rented that room in years. The landlord stopped listing it, and after a while everyone stopped asking.";
const EPISODE_2_SECONDS = 10.13;

function saveScript(lines: string[], seconds: number) {
  const context = tempStore();
  cleanups.push(context.cleanup);
  const now = clock();
  const tools: ToolContext = { store: context.store, now, newId: randomUUID, generation: createGenerationContext(context.store, { workflowsDir }) };
  const project = seedProject(context.store, now, "transcription spike");
  return callTool(tools, "save_script", { projectId: project.id, title: "Ridgeline ad", beats: beatsFor(lines, seconds) });
}

/** Whether a beat's line passes the script's own check at its length. */
function fits(beat: { spokenLine?: string; durationSeconds?: number }): boolean {
  return wordCount(beat.spokenLine ?? "") <= maxWords(beat.durationSeconds ?? 0);
}

describe("spike:transcribe sizes each beat by its words", () => {
  test("episode 2's lines: an equal share failed the check, the words' share passes save_script", async () => {
    assert.deepEqual([wordCount(SHORT_LINE), wordCount(LONG_LINE)], [9, 19]);
    // What the script did before: 5.1 s each, so the 19-word line was refused.
    const equal = BeatInputSchema.safeParse({ ...beatsFor([LONG_LINE], 5.1)[0], durationSeconds: 5.1 });
    assert.equal(equal.success, false);
    assert.match(equal.error!.issues[0].message, /A 19-word line needs about 8 s/);

    const beats = beatsFor([SHORT_LINE, LONG_LINE], EPISODE_2_SECONDS);
    assert.deepEqual(beats.map((beat) => beat.durationSeconds), [3.3, 6.9], "9 and 19 of 28 words of 10.13 s, rounded up to a tenth");
    assert.deepEqual(beats.map((beat) => [beat.type, beat.purpose]), [["talking", "hook"], ["talking", "cta"]]);
    for (const beat of beats) BeatInputSchema.parse(beat);
    const saved = await saveScript([SHORT_LINE, LONG_LINE], EPISODE_2_SECONDS);
    assert.equal(saved.ok, true, saved.ok ? "" : saved.failure.message);
  });

  test("every line passes the check whenever the recording holds the words at three a second", () => {
    const lines = [
      "Cold.",
      "The Ridgeline bottle keeps it cold all day.",
      "I left it in the car from nine in the morning until the end of a long shift, and the ice was still there.",
      "Link below.",
    ];
    const total = lines.reduce((sum, line) => sum + wordCount(line), 0);
    for (const seconds of [total / 3, total / 3 + 0.01, total / 2.5, 17, 30, 60]) {
      const beats = beatsFor(lines, seconds);
      for (const beat of beats) {
        assert.ok(beat.durationSeconds! >= 1 && beat.durationSeconds! <= 15, `${beat.durationSeconds} s within 1 to 15`);
        assert.ok(fits(beat), `${wordCount(beat.spokenLine!)} words in ${beat.durationSeconds} s of a ${seconds} s recording`);
        assert.equal(Math.round(beat.durationSeconds! * 10), beat.durationSeconds! * 10, "tenths of a second");
        BeatInputSchema.parse(beat);
      }
      // Longer lines get longer beats; the shares add up to the recording, up to a tenth a beat (and the 1 s floor).
      const durations = beats.map((beat) => beat.durationSeconds!);
      assert.ok(durations[2] >= durations[1] && durations[1] >= durations[0]);
      const sum = durations.reduce((a, b) => a + b, 0);
      assert.ok(sum >= seconds - 1e-9 || durations.some((value) => value === 15), `${sum} s covers ${seconds} s`);
    }
  });

  test("the script's bounds hold at both ends, and a recording too short for the words is still refused", async () => {
    assert.deepEqual(beatsFor(["One.", "Two words."], 0.5).map((beat) => beat.durationSeconds), [1, 1], "never under 1 s");
    assert.deepEqual(beatsFor(["One line only, said slowly."], 40).map((beat) => beat.durationSeconds), [15], "never over 15 s");
    assert.deepEqual(beatsFor(["A", "B"], 4).map((beat) => beat.durationSeconds), [2, 2], "equal words, equal shares");
    // 28 words need at least 9.4 s at three a second; at 6 s the long line cannot fit, and save_script says so.
    const refused = await saveScript([SHORT_LINE, LONG_LINE], 6);
    assert.equal(refused.ok, false);
    assert.match(refused.ok ? "" : refused.failure.message, /-word line needs about \d+ s/);
  });
});
