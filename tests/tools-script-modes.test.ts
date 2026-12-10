/**
 * save_script's partial saves (A23): `append` and `replace_from` build the full beat list from the
 * current version, which then goes through the same revision path as a whole-script save (the
 * content type's limits, the Short's fixed count, the stale-version conflict, and approvals kept
 * except for the beats `diffScripts` names).
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, describe, test } from "node:test";
import type { Asset } from "@creator-lab/core/domain/asset";
import { type ContentPiece, SHORT_BEATS_FIXED, addCandidates, approveCandidate, planShots } from "@creator-lab/core/domain/content";
import { createProject } from "@creator-lab/core/domain/project";
import { type BeatInput, type Script, type ScriptChange, beatInputOf, createScript, diffScripts } from "@creator-lab/core/domain/script";
import { deriveShort } from "@creator-lab/core/domain/short";
import type { ToolContext } from "@/server/tools";
import { callTool } from "@/server/tools";
import type { Store } from "@/server/store";
import { type Harness, agentHarness } from "./support/agent-harness";
import { beatsWith } from "./support/assembly-fixtures";

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function studio(appId: "video-studio" | "ugc-creator"): Harness {
  const harness = agentHarness();
  cleanups.push(harness.cleanup);
  const project = harness.store.projects.create(createProject({ name: "Script modes", appId }, randomUUID(), harness.now()));
  return { ...harness, project };
}

type Saved = { script: Script; change: ScriptChange | null; updatedContentIds: string[] };

async function ok<T = Saved>(tools: ToolContext, name: string, input: unknown): Promise<T> {
  const result = await callTool(tools, name, input);
  if (!result.ok) assert.fail(`${name} failed: ${result.failure.code} ${result.failure.message}`);
  return result.output as T;
}

async function refused(tools: ToolContext, name: string, input: unknown): Promise<string> {
  const result = await callTool(tools, name, input);
  assert.equal(result.ok, false, `${name} should be refused`);
  return result.ok ? "" : result.failure.message;
}

const numbered = (count: number, from = 1, seconds = 5): BeatInput[] =>
  beatsWith(Array.from({ length: count }, (_, index) => `Beat ${from + index}`), Array.from({ length: count }, () => seconds));

/** Saves a new script (version 1) through the tool. */
async function saved(harness: Harness, beats: BeatInput[], title = "Carry-on") {
  const first = await ok(harness.tools, "save_script", { projectId: harness.project.id, title, beats });
  return first.script;
}

const against = (harness: Harness, script: Script) => ({ projectId: harness.project.id, scriptId: script.id, baseVersion: script.version, title: script.title });

/** Approves a still and a clip on every shot of a content piece, one store write per step. */
function approveEveryBeat(store: Store, contentId: string): ContentPiece {
  const step = (change: (content: ContentPiece) => ContentPiece) => store.content.update(change(store.content.getRequired(contentId)));
  for (const shot of store.content.getRequired(contentId).shots) {
    for (const slot of ["still", "clip"] as const) {
      const assetId = randomUUID();
      step((content) => addCandidates(content, shot.beatIndex, slot, [assetId], content.updatedAt));
      step((content) => approveCandidate(content, shot.beatIndex, slot, assetId, content.updatedAt).content);
    }
  }
  return store.content.getRequired(contentId);
}

const states = (content: ContentPiece) => content.shots.map((shot) => `${shot.beatIndex}:${shot.still.state}/${shot.clip.state}`);

describe("save_script append", () => {
  test("an Ad takes appended beats up to 8 and refuses the 9th, writing nothing", async () => {
    const harness = studio("ugc-creator");
    let script = await saved(harness, numbered(3));
    for (const count of [3, 2]) {
      const before = script.beats.length;
      const next = await ok(harness.tools, "save_script", { ...against(harness, script), mode: "append", beats: numbered(count, before + 1) });
      assert.equal(next.script.version, script.version + 1);
      assert.deepEqual(next.script.beats.map((beat) => beat.onScreenText), Array.from({ length: before + count }, (_, index) => `Beat ${index + 1}`));
      assert.deepEqual(next.change?.added, Array.from({ length: count }, (_, index) => before + index + 1));
      script = next.script;
    }
    assert.equal(script.beats.length, 8);
    assert.match(await refused(harness.tools, "save_script", { ...against(harness, script), mode: "append", beats: numbered(1, 9) }), /^An Ad holds at most 8 beats; this script has 9\./);
    assert.equal(harness.store.scripts.getRequired(script.id).version, script.version, "no version was written");
  });

  test("a Video takes appended chapters up to 64 beats and 600 s", async () => {
    const harness = studio("video-studio");
    let script = await saved(harness, numbered(16));
    for (let chapter = 1; chapter < 4; chapter++) {
      script = (await ok(harness.tools, "save_script", { ...against(harness, script), mode: "append", beats: numbered(16, script.beats.length + 1) })).script;
    }
    assert.deepEqual([script.beats.length, script.version, script.beats[63].index, script.beats[63].onScreenText], [64, 4, 64, "Beat 64"]);
    assert.match(await refused(harness.tools, "save_script", { ...against(harness, script), mode: "append", beats: numbered(1, 65) }), /^A Video holds at most 64 beats; this script has 65\./);

    let long = await saved(harness, numbered(20, 1, 15), "Long");
    long = (await ok(harness.tools, "save_script", { ...against(harness, long), mode: "append", beats: numbered(20, 21, 15) })).script;
    assert.equal(long.beats.reduce((total, beat) => total + beat.durationSeconds, 0), 600);
    assert.match(await refused(harness.tools, "save_script", { ...against(harness, long), mode: "append", beats: numbered(1, 41, 5) }), /A Video runs at most 600 s; these beats add up to 605 s/);
    assert.equal(harness.store.scripts.getRequired(long.id).version, long.version);
  });
});

describe("save_script replace_from", () => {
  test("replaces the beats from the middle on, or drops the tail with an empty list", async () => {
    const harness = studio("video-studio");
    const script = await saved(harness, numbered(6));
    const middle = await ok(harness.tools, "save_script", { ...against(harness, script), mode: "replace_from", fromBeat: 3, beats: beatsWith(["New 3", "New 4"]) });
    assert.deepEqual(middle.script.beats.map((beat) => beat.onScreenText), ["Beat 1", "Beat 2", "New 3", "New 4"]);
    assert.deepEqual(middle.change?.removed, [5, 6]);

    const dropped = await ok(harness.tools, "save_script", { ...against(harness, middle.script), mode: "replace_from", fromBeat: 2, beats: [] });
    assert.deepEqual(dropped.script.beats.map((beat) => beat.onScreenText), ["Beat 1"]);
    assert.deepEqual(dropped.change?.removed, [2, 3, 4]);

    // fromBeat one past the end is an append.
    const after = await ok(harness.tools, "save_script", { ...against(harness, dropped.script), mode: "replace_from", fromBeat: 2, beats: beatsWith(["Again 2"]) });
    assert.deepEqual(after.script.beats.map((beat) => beat.onScreenText), ["Beat 1", "Again 2"]);
  });

  test("withdraws approvals only for the beats diffScripts names, and moves the Ad to the new version", async () => {
    const harness = studio("ugc-creator");
    const { store, tools, project } = harness;
    const script = await saved(harness, numbered(4));
    const ad = await ok<ContentPiece>(tools, "plan_shots", { projectId: project.id, scriptId: script.id });
    approveEveryBeat(store, ad.id);

    // Beat 3 resent as it was, beat 4 with a new visual.
    const tail = [beatInputOf(script.beats[2]), { ...beatInputOf(script.beats[3]), visual: "The bottle on a gym bench, morning light." }];
    const revised = await ok(tools, "save_script", { ...against(harness, script), mode: "replace_from", fromBeat: 3, beats: tail });
    assert.deepEqual(revised.change, diffScripts(script, revised.script));
    assert.deepEqual([revised.change?.stillInvalidated, revised.change?.clipInvalidated], [[4], [4]]);
    assert.deepEqual(revised.updatedContentIds, [ad.id]);
    let content = store.content.getRequired(ad.id);
    assert.equal(content.scriptVersion, revised.script.version);
    assert.deepEqual(states(content), ["1:approved/approved", "2:approved/approved", "3:approved/approved", "4:open/open"]);

    // An appended beat gets an empty shot; every approval stays.
    const appended = await ok(tools, "save_script", { ...against(harness, revised.script), mode: "append", beats: numbered(1, 5) });
    assert.deepEqual(appended.change, diffScripts(revised.script, appended.script));
    content = store.content.getRequired(ad.id);
    assert.deepEqual(states(content), ["1:approved/approved", "2:approved/approved", "3:approved/approved", "4:open/open", "5:empty/empty"]);

    // A talking line changed from beat 1 on: only that beat's clip goes.
    const rest = appended.script.beats.map(beatInputOf);
    rest[0] = { ...rest[0], spokenLine: "This fit my cup holder, so I stopped buying water." };
    const line = await ok(tools, "save_script", { ...against(harness, appended.script), mode: "replace_from", fromBeat: 1, beats: rest });
    assert.deepEqual(line.change, diffScripts(appended.script, line.script));
    assert.deepEqual(states(store.content.getRequired(ad.id)), ["1:approved/open", "2:approved/approved", "3:approved/approved", "4:open/open", "5:empty/empty"]);
  });
});

describe("save_script mode checks", () => {
  test("a stale baseVersion is a conflict in either mode", async () => {
    const harness = studio("video-studio");
    const script = await saved(harness, numbered(2));
    await ok(harness.tools, "save_script", { ...against(harness, script), mode: "append", beats: numbered(1, 3) });
    for (const partial of [{ mode: "append" }, { mode: "replace_from", fromBeat: 2 }]) {
      const result = await callTool(harness.tools, "save_script", { ...against(harness, script), ...partial, beats: numbered(1, 3) });
      assert.equal(result.ok, false);
      if (!result.ok) {
        assert.equal(result.failure.code, "conflict");
        assert.match(result.failure.message, /The script changed since you last read it/);
      }
    }
    assert.equal(harness.store.scripts.getRequired(script.id).version, 2);
  });

  test("refuses wrong combinations with a clear message and writes nothing", async () => {
    const harness = studio("video-studio");
    const { tools, project, store } = harness;
    const script = await saved(harness, numbered(3));
    const base = against(harness, script);
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ projectId: project.id, title: "New", mode: "append", beats: numbered(1) }, /^Mode "append" changes a saved script: pass its scriptId and baseVersion/],
      [{ ...base, baseVersion: undefined, mode: "append", beats: numbered(1) }, /^Mode "append" changes a saved script/],
      [{ projectId: project.id, title: "New", mode: "replace_from", fromBeat: 1, beats: numbered(1) }, /^Mode "replace_from" changes a saved script/],
      [{ ...base, mode: "replace_from", beats: numbered(1) }, /^Mode "replace_from" needs fromBeat, the first beat to replace: 1 to 4\./],
      [{ ...base, fromBeat: 2, beats: numbered(3) }, /^fromBeat goes with mode "replace_from" only; mode "replace" does not take it\./],
      [{ ...base, mode: "append", fromBeat: 2, beats: numbered(1) }, /^fromBeat goes with mode "replace_from" only; mode "append"/],
      [{ projectId: project.id, title: "New", fromBeat: 1, beats: numbered(1) }, /^fromBeat goes with mode "replace_from" only/],
      [{ ...base, mode: "replace_from", fromBeat: 5, beats: numbered(1) }, /^fromBeat 5 is out of range: this script has 3 beats, so fromBeat is 1 to 4\./],
      [{ ...base, mode: "replace_from", fromBeat: 1, beats: [] }, /^A script needs at least one beat\./],
      [{ ...base, mode: "append", beats: [] }, /^Mode "append" needs at least one beat to add\./],
      [{ ...base, beats: [] }, /^A script needs at least one beat\./],
      [{ projectId: project.id, title: "New", beats: [] }, /^A script needs at least one beat\./],
    ];
    for (const [input, message] of cases) assert.match(await refused(tools, "save_script", input), message, JSON.stringify(input));
    assert.equal((await callTool(tools, "save_script", { ...base, mode: "replace_from", fromBeat: 0, beats: numbered(1) })).ok, false, "fromBeat is positive");
    assert.equal((await callTool(tools, "save_script", { ...base, mode: "insert", beats: numbered(1) })).ok, false, "an unknown mode");
    assert.equal(store.scripts.getRequired(script.id).version, 1);
    assert.equal(store.scripts.listByProject(project.id).length, 1, "no new script");
  });

  test("a Short's script refuses append and replace_from, even at the same count", async () => {
    const harness = studio("video-studio");
    const { store, tools, project, now } = harness;
    const videoScript = store.scripts.create(createScript(randomUUID(), project.id, "Carry-on", numbered(3), now()));
    let video = planShots(randomUUID(), videoScript, videoScript.title, now(), randomUUID, "full", "video");
    for (const beat of videoScript.beats) {
      const stillId = randomUUID();
      video = approveCandidate(addCandidates(video, beat.index, "still", [stillId], now()), beat.index, "still", stillId, now()).content;
    }
    store.content.create(video);
    const findAsset = () => ({ state: { state: "active" } }) as Asset;
    const derived = deriveShort({ id: randomUUID(), scriptId: randomUUID(), source: video, sourceScript: videoScript, picks: [{ beatIndex: 1, path: "regenerate" }, { beatIndex: 2, path: "regenerate" }], title: "Hook", now: now(), newId: randomUUID, findAsset });
    const script = store.scripts.create(derived.script);
    store.content.create(derived.content);

    const base = { projectId: project.id, scriptId: script.id, baseVersion: script.version, title: script.title };
    assert.equal(await refused(tools, "save_script", { ...base, mode: "append", beats: numbered(1) }), SHORT_BEATS_FIXED);
    assert.equal(await refused(tools, "save_script", { ...base, mode: "replace_from", fromBeat: 2, beats: [beatInputOf(script.beats[1])] }), SHORT_BEATS_FIXED, "same count");
    assert.equal(await refused(tools, "save_script", { ...base, mode: "replace_from", fromBeat: 2, beats: [] }), SHORT_BEATS_FIXED, "dropping a beat");
    assert.equal(store.scripts.getRequired(script.id).version, script.version, "no version was written");
    // A whole-script save at the same count still works.
    const kept = await ok(tools, "save_script", { ...base, beats: script.beats.map((beat) => ({ ...beatInputOf(beat), onScreenText: "Pack it once" })) });
    assert.deepEqual(kept.updatedContentIds, [derived.content.id]);
  });
});
