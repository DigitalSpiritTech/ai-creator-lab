import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { addCandidates, approveCandidate, planShots, syncShotsToScript } from "@creator-lab/core/domain/content";
import { type BeatInput, BeatInputSchema, beatInputOf, checkScriptSaveMode, createScript, mergeScriptBeats, reviseScript } from "@creator-lab/core/domain/script";
import { ridgelineBeats } from "./support/domain-fixtures";

const NOW = 1_760_000_000_000;

describe("beats", () => {
  test("talking beats need a line that fits the beat, and on-screen text stays small", () => {
    assert.ok(BeatInputSchema.safeParse(ridgelineBeats()[0]).success);
    assert.equal(BeatInputSchema.safeParse({ ...ridgelineBeats()[0], spokenLine: "" }).success, false);
    assert.equal(BeatInputSchema.safeParse({ ...ridgelineBeats()[0], spokenLine: "word ".repeat(16) }).success, false);
    assert.ok(BeatInputSchema.safeParse({ ...ridgelineBeats()[0], spokenLine: "word ".repeat(16), durationSeconds: 6 }).success);
    const tooFast = BeatInputSchema.safeParse({ ...ridgelineBeats()[1], spokenLine: "word ".repeat(10), durationSeconds: 3 });
    assert.equal(tooFast.success, false);
    assert.match(tooFast.error?.issues[0]?.message ?? "", /10-word line needs about 4 s .* this beat is 3 s/);
    assert.ok(BeatInputSchema.safeParse({ ...ridgelineBeats()[1], spokenLine: "Still cold at six.", durationSeconds: 3 }).success);
    assert.equal(BeatInputSchema.safeParse({ ...ridgelineBeats()[1], onScreenText: "one two three four five six seven" }).success, false);
    assert.equal(BeatInputSchema.safeParse({ ...ridgelineBeats()[1], onScreenText: "a\nb\nc" }).success, false);
    assert.ok(BeatInputSchema.safeParse({ ...ridgelineBeats()[1], onScreenText: "Warm by noon.\nEvery day." }).success);
  });

  test("beats are numbered from 1 and default to five seconds", () => {
    const script = createScript(randomUUID(), randomUUID(), "Cup holder", ridgelineBeats(), NOW);
    assert.deepEqual(script.beats.map((beat) => beat.index), [1, 2, 3, 4]);
    assert.ok(script.beats.every((beat) => beat.durationSeconds === 5));
    assert.equal(script.version, 1);
  });
});

describe("script revision", () => {
  const original = createScript(randomUUID(), randomUUID(), "Cup holder", ridgelineBeats(), NOW);

  test("a visual change invalidates still and clip; a spoken-line change only the clip; text edits nothing", () => {
    const beats = ridgelineBeats();
    beats[0] = { ...beats[0], visual: "Avery in the passenger seat holding the Ridgeline bottle." };
    beats[2] = { ...beats[2], spokenLine: "A full day later it was still cold." };
    beats[3] = { ...beats[3], onScreenText: "Goes in the dishwasher.", notes: "Close-up" };
    const { script, change } = reviseScript(original, "Cup holder v2", beats, NOW + 1);
    assert.equal(script.version, 2);
    assert.deepEqual(change, { stillInvalidated: [1], clipInvalidated: [1, 3], voiceInvalidated: [3], added: [], removed: [] });
  });

  test("a voice-over change on a b-roll beat keeps its clip and withdraws only its voice-over", () => {
    const beats = ridgelineBeats();
    beats[1] = { ...beats[1], spokenLine: "By noon it was warm, every single day." };
    const { change } = reviseScript(original, "v2", beats, NOW + 1);
    assert.deepEqual(change, { stillInvalidated: [], clipInvalidated: [], voiceInvalidated: [2], added: [], removed: [] });
  });

  test("setting and product visibility count as visual changes", () => {
    const beats = ridgelineBeats();
    beats[1] = { ...beats[1], setting: "a gym bench" };
    beats[3] = { ...beats[3], productVisible: false };
    assert.deepEqual(reviseScript(original, "v2", beats, NOW).change.stillInvalidated, [2, 4]);
  });

  test("added and removed beats are reported", () => {
    assert.deepEqual(reviseScript(original, "short", ridgelineBeats().slice(0, 3), NOW).change.removed, [4]);
    const longer = [...ridgelineBeats(), { type: "textcard" as const, purpose: "cta" as const, onScreenText: "Link in bio.", visual: "Last frame of beat four." }];
    assert.deepEqual(reviseScript(original, "long", longer, NOW).change.added, [5]);
  });

  test("syncing shots withdraws approvals only on changed beats and keeps candidates and cut order", () => {
    let content = planShots(randomUUID(), original, "Cup holder ad", NOW, randomUUID);
    const stillOne = randomUUID();
    const stillTwo = randomUUID();
    const clipTwo = randomUUID();
    content = addCandidates(content, 1, "still", [stillOne], NOW);
    content = approveCandidate(content, 1, "still", stillOne, NOW).content;
    content = addCandidates(content, 2, "still", [stillTwo], NOW);
    content = approveCandidate(content, 2, "still", stillTwo, NOW).content;
    content = addCandidates(content, 2, "clip", [clipTwo], NOW);
    content = approveCandidate(content, 2, "clip", clipTwo, NOW).content;
    const beats = ridgelineBeats().slice(0, 3);
    beats[0] = { ...beats[0], visual: "Avery leaning on the car door with the bottle." };
    const revised = reviseScript(original, "v2", beats, NOW + 1);
    const synced = syncShotsToScript(content, revised.script, revised.change, NOW + 2, randomUUID);
    assert.equal(synced.scriptVersion, 2);
    assert.equal(synced.shots.length, 3);
    assert.deepEqual(synced.shots[0].still, { state: "open", candidateIds: [stillOne], selectedId: null });
    assert.equal(synced.shots[1].still.state, "approved");
    assert.equal(synced.shots[1].clip.state, "approved");
    assert.deepEqual(synced.cut.order, content.cut.order.slice(0, 3));
    assert.equal(synced.shots[0].id, content.shots[0].id);
  });
});

describe("partial saves", () => {
  const original = createScript(randomUUID(), randomUUID(), "Cup holder", ridgelineBeats(), NOW);
  const card = { type: "textcard" as const, purpose: "cta" as const, onScreenText: "Link in bio.", visual: "Last frame of beat four." };
  const texts = (beats: BeatInput[]) => beats.map((beat) => beat.onScreenText);

  test("append adds after the current beats; replace_from keeps the beats before fromBeat; replace is the list given", () => {
    const current = original.beats.map(beatInputOf);
    assert.deepEqual(mergeScriptBeats(original, "append", [card]), [...current, card]);
    assert.deepEqual(texts(mergeScriptBeats(original, "replace_from", [card], 2)), ["Fits the cup holder.", "Link in bio."]);
    assert.deepEqual(mergeScriptBeats(original, "replace_from", [], 3), current.slice(0, 2));
    assert.deepEqual(mergeScriptBeats(original, "replace_from", [card], 5), [...current, card]);
    assert.deepEqual(mergeScriptBeats(original, "replace", [card]), [card]);
    // The merged list revises like a whole-script save.
    assert.deepEqual(reviseScript(original, "v2", mergeScriptBeats(original, "append", [card]), NOW).change, { stillInvalidated: [], clipInvalidated: [], voiceInvalidated: [], added: [5], removed: [] });
  });

  test("refuses fromBeat out of range or with another mode, and an empty append", () => {
    assert.throws(() => mergeScriptBeats(original, "replace_from", [card], 6), /fromBeat 6 is out of range: this script has 4 beats, so fromBeat is 1 to 5\./);
    assert.throws(() => mergeScriptBeats(original, "replace_from", [card], 0), /out of range/);
    assert.throws(() => mergeScriptBeats(original, "replace_from", [card]), /needs fromBeat/);
    assert.throws(() => mergeScriptBeats(original, "append", [card], 2), /fromBeat goes with mode "replace_from" only/);
    assert.throws(() => checkScriptSaveMode("replace", 1), /fromBeat goes with mode "replace_from" only/);
    assert.throws(() => mergeScriptBeats(original, "append", []), /needs at least one beat to add/);
  });
});
