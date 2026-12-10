/**
 * PRD F14 in the domain: Video and Short pieces, per-type limits, beat sections and YouTube
 * chapters, Short derivation (reframe, upscale, regenerate), the reframe focus, and how approvals,
 * script edits, archive, and delete everywhere treat a reframed beat. Pure: no store, no files.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { type Asset, AssetSchema, archiveAsset } from "@creator-lab/core/domain/asset";
import {
  type ContentPiece,
  ContentPieceSchema,
  MAX_BEATS,
  addCandidates,
  approveCandidate,
  assertFitsRecording,
  beginExport,
  chapterTimestamp,
  checkScriptFits,
  planShots,
  syncShotsToScript,
  youtubeChapters,
} from "@creator-lab/core/domain/content";
import { toFailure } from "@creator-lab/core/domain/failure";
import { type BeatInput, type Script, createScript, reviseScript } from "@creator-lab/core/domain/script";
import { type ResolvedPick, deriveShort, setReframe } from "@creator-lab/core/domain/short";
import { blockingArchiveUsage, findAssetUsage, planDeleteEverywhere } from "@creator-lab/core/domain/usage";
import { ridgelineBeats } from "./support/domain-fixtures";

const NOW = 1_760_000_000_000;
const PROJECT = randomUUID();

function asset(overrides: Partial<Asset> = {}): Asset {
  const id = overrides.id ?? randomUUID();
  return AssetSchema.parse({
    id,
    projectId: PROJECT,
    kind: "image",
    mime: "image/png",
    relativePath: `media/${id}.png`,
    width: 1920,
    height: 1080,
    sha256: "a".repeat(64),
    provenance: { source: "generated", recipeId: "mock-still", jobId: randomUUID(), prompt: "p", inputs: [], mock: true },
    state: { state: "active" },
    revision: 0,
    createdAt: NOW,
    ...overrides,
  });
}

function clipAsset(seconds = 5): Asset {
  const id = randomUUID();
  return asset({ id, kind: "video", mime: "video/mp4", relativePath: `media/${id}.mp4`, video: { durationSeconds: seconds, frameRate: 24, frameCount: seconds * 24, hasAudio: true } });
}

function message(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return toFailure(error).message;
  }
  return "";
}

/** `count` beats of `seconds` each; `sections` names the chapter a beat starts (by 1-based beat). */
function longBeats(count: number, seconds = 5, sections: Record<number, string> = {}): (BeatInput & { durationSeconds: number })[] {
  const base = ridgelineBeats();
  return Array.from({ length: count }, (_, index) => ({ ...base[index % base.length], durationSeconds: seconds, section: sections[index + 1] ?? "" }));
}

/** A Video whose every beat has an approved still and clip; `assets` holds them for lookups. */
function approvedVideo(beats: BeatInput[]): { video: ContentPiece; script: Script; assets: Map<string, Asset> } {
  const script = createScript(randomUUID(), PROJECT, "Carry-on for a week", beats, NOW);
  let video = planShots(randomUUID(), script, script.title, NOW, randomUUID, "full", "video");
  const assets = new Map<string, Asset>();
  for (const beat of script.beats) {
    const still = asset();
    const clip = clipAsset(beat.durationSeconds);
    assets.set(still.id, still).set(clip.id, clip);
    video = addCandidates(video, beat.index, "still", [still.id], NOW);
    video = approveCandidate(video, beat.index, "still", still.id, NOW).content;
    video = addCandidates(video, beat.index, "clip", [clip.id], NOW);
    video = approveCandidate(video, beat.index, "clip", clip.id, NOW).content;
  }
  return { video, script, assets };
}

function derive(source: { video: ContentPiece; script: Script; assets: Map<string, Asset> }, picks: ResolvedPick[]) {
  return deriveShort({ id: randomUUID(), scriptId: randomUUID(), source: source.video, sourceScript: source.script, picks, title: "Zip test", now: NOW + 1, newId: randomUUID, findAsset: (id) => source.assets.get(id) });
}

describe("content pieces by type", () => {
  test("a piece saved before F14 parses as a vertical Ad with no source and no reframes", () => {
    const script = createScript(randomUUID(), PROJECT, "Cup holder", ridgelineBeats(), NOW);
    const ad = planShots(randomUUID(), script, "Cup holder", NOW, randomUUID);
    const legacy = JSON.parse(JSON.stringify(ad)) as Record<string, unknown>;
    delete legacy.format;
    delete legacy.derivedFrom;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    legacy.shots = (legacy.shots as Record<string, unknown>[]).map(({ reframe: _reframe, ...shot }) => shot);
    const parsed = ContentPieceSchema.parse(legacy);
    assert.equal(parsed.type, "ad");
    assert.equal(parsed.format, "9:16");
    assert.equal(parsed.derivedFrom, null);
    assert.ok(parsed.shots.every((shot) => shot.reframe === null));
  });

  test("a Video is horizontal and holds up to 64 beats; an Ad keeps eight; the format follows the type", () => {
    const video = approvedVideo(longBeats(64, 5)).video;
    assert.equal(video.type, "video");
    assert.equal(video.format, "16:9");
    assert.equal(video.shots.length, 64);
    const nine = createScript(randomUUID(), PROJECT, "Too long", longBeats(9), NOW);
    assert.match(message(() => planShots(randomUUID(), nine, "Too long", NOW, randomUUID)), /^An Ad holds at most 8 beats; this script has 9\./);
    assert.equal(planShots(randomUUID(), nine, "Fine", NOW, randomUUID, "full", "video").shots.length, 9);
    assert.throws(() => ContentPieceSchema.parse({ ...video, format: "9:16" }), /A Video is horizontal/);
    assert.equal(MAX_BEATS.short, 12);
  });

  test("script limits per type: a Video runs at most 600 s, a Short 12 beats and 60 s", () => {
    assert.doesNotThrow(() => checkScriptFits("video", longBeats(40, 15)));
    assert.match(message(() => checkScriptFits("video", longBeats(41, 15))), /A Video runs at most 600 s; these beats add up to 615 s/);
    assert.match(message(() => checkScriptFits("short", longBeats(13, 1))), /A Short holds at most 12 beats; this script has 13/);
    assert.match(message(() => checkScriptFits("short", longBeats(5, 13))), /A Short runs at most 60 s/);
    assert.doesNotThrow(() => checkScriptFits("ad", longBeats(8, 15)));
  });

  test("a recording with cutaways fits a Video only up to 60 s and 8 beats; an Ad always", () => {
    const short = approvedVideo(longBeats(8, 7));
    assert.doesNotThrow(() => assertFitsRecording(short.video, short.script));
    const long = approvedVideo(longBeats(9, 5));
    assert.match(message(() => assertFitsRecording(long.video, long.script)), /covers at most 60 s and 8 beats; this Video has 9 beats and 45 s\. Export it with the component export/);
  });
});

describe("sections and YouTube chapters", () => {
  test("a section on a beat is kept by the script and editing it keeps every approval", () => {
    const { video, script } = approvedVideo(longBeats(3, 5, { 1: "Why one bag" }));
    assert.equal(script.beats[0].section, "Why one bag");
    assert.equal(script.beats[1].section, "");
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const edited = script.beats.map(({ index, ...beat }, position) => ({ ...beat, section: position === 1 ? "The fold" : beat.section }));
    const revised = reviseScript(script, script.title, edited, NOW + 1);
    assert.deepEqual(revised.change, { stillInvalidated: [], clipInvalidated: [], voiceInvalidated: [], added: [], removed: [] });
    const synced = syncShotsToScript(video, revised.script, revised.change, NOW + 1, randomUUID, script);
    assert.ok(synced.shots.every((shot) => shot.still.state === "approved" && shot.clip.state === "approved"));
  });

  test("chapters start at each section, the first at 0:00, only with three of ten seconds or more", () => {
    const segment = (durationSeconds: number, section = "") => ({ durationSeconds, section });
    assert.deepEqual(youtubeChapters([segment(12, "Why"), segment(10, "Fold"), segment(15, "Order")]), [
      { start: 0, title: "Why" },
      { start: 12, title: "Fold" },
      { start: 22, title: "Order" },
    ]);
    // A short hook before the first section opens that chapter; a long one becomes "Intro".
    assert.deepEqual(youtubeChapters([segment(6), segment(10, "Why"), segment(10, "Fold"), segment(10, "Order")]).map((chapter) => chapter.start), [0, 16, 26]);
    assert.deepEqual(youtubeChapters([segment(12), segment(10, "Why"), segment(10, "Fold")]), [
      { start: 0, title: "Intro" },
      { start: 12, title: "Why" },
      { start: 22, title: "Fold" },
    ]);
    // The same title on consecutive beats is one chapter.
    assert.deepEqual(youtubeChapters([segment(5, "A"), segment(5, "A"), segment(10, "B"), segment(10, "C")]).map((chapter) => chapter.title), ["A", "B", "C"]);
    assert.deepEqual(youtubeChapters([segment(20, "A"), segment(20, "B")]), [], "two chapters are not enough");
    assert.deepEqual(youtubeChapters([segment(12, "A"), segment(9, "B"), segment(12, "C")]), [], "every chapter lasts 10 s");
    assert.deepEqual(youtubeChapters([segment(30), segment(30)]), [], "no sections, no chapters");
    assert.equal(chapterTimestamp(0), "0:00");
    assert.equal(chapterTimestamp(75.5), "1:15");
    assert.equal(chapterTimestamp(3725), "1:02:05");
  });

  test("a Video's export freezes its format and chapters in cut order; an Ad's has none", () => {
    const source = approvedVideo(longBeats(6, 5, { 1: "Why one bag", 3: "The fold", 5: "Packing order" }));
    const record = beginExport(randomUUID(), source.video, source.script, (id) => source.assets.get(id), NOW + 2);
    assert.equal(record.format, "16:9");
    assert.deepEqual(record.chapters, [
      { start: 0, title: "Why one bag" },
      { start: 10, title: "The fold" },
      { start: 20, title: "Packing order" },
    ]);
    const ad = { ...source.video, type: "ad" as const, format: "9:16" as const, shots: source.video.shots.slice(0, 6) };
    assert.deepEqual(beginExport(randomUUID(), ContentPieceSchema.parse(ad), source.script, (id) => source.assets.get(id), NOW + 2).chapters, []);
  });
});

describe("deriving a Short", () => {
  test("reframe, upscale, and regenerate picks become a vertical Short with its own renumbered script", () => {
    const source = approvedVideo(longBeats(12, 6, { 1: "Why", 5: "Fold", 9: "Order" }));
    const crop = clipAsset(6);
    const { script, content } = derive(source, [
      { beatIndex: 11, path: "regenerate" },
      { beatIndex: 6, path: "reframe" },
      { beatIndex: 1, path: "upscale", focusX: 0.4, cropAssetId: crop.id },
    ]);
    assert.equal(content.type, "short");
    assert.equal(content.format, "9:16");
    assert.deepEqual(content.derivedFrom, { contentId: source.video.id, scriptVersion: 1, beats: [11, 6, 1], paths: ["regenerate", "reframe", "upscale"] });
    assert.equal(script.version, 1);
    assert.deepEqual(script.beats.map((beat) => [beat.index, beat.visual, beat.section]), [
      [1, source.script.beats[10].visual, ""],
      [2, source.script.beats[5].visual, ""],
      [3, source.script.beats[0].visual, ""],
    ]);
    const [regenerated, reframed, upscaled] = content.shots;
    assert.deepEqual([regenerated.still.state, regenerated.clip.state, regenerated.reframe], ["empty", "empty", null]);
    const sourceShot = source.video.shots[5];
    assert.deepEqual(reframed.still.state === "approved" && reframed.still.assetId, sourceShot.still.state === "approved" && sourceShot.still.assetId, "the same still id");
    assert.deepEqual(reframed.clip.state === "approved" && reframed.clip.assetId, sourceShot.clip.state === "approved" && sourceShot.clip.assetId, "the same clip id, nothing copied");
    assert.deepEqual(reframed.reframe, { focusX: 0.5, source: "attention" });
    assert.equal(upscaled.still.state, "approved");
    assert.deepEqual(upscaled.clip, { state: "open", candidateIds: [crop.id], selectedId: null }, "the crop waits to be approved as is");
    assert.equal(upscaled.reframe, null);
  });

  test("a voice-over approved on the source beat comes along", () => {
    const source = approvedVideo(longBeats(3, 5));
    const voice = asset({ kind: "audio", mime: "audio/wav", width: 0, height: 0, relativePath: `media/${randomUUID()}.wav`, audio: { durationSeconds: 2, codec: "pcm_s16le" } });
    source.assets.set(voice.id, voice);
    source.video = approveCandidate(addCandidates(source.video, 2, "voice", [voice.id], NOW), 2, "voice", voice.id, NOW).content;
    const { content } = derive(source, [{ beatIndex: 2, path: "reframe", focusX: 0.3 }]);
    assert.equal(content.shots[0].voice.state === "approved" && content.shots[0].voice.assetId, voice.id);
    assert.deepEqual(content.shots[0].reframe, { focusX: 0.3, source: "person" });
  });

  test("refuses, naming the beat, an unapproved or archived source, a repeat, too long, or a source that is not a Video", () => {
    const source = approvedVideo(longBeats(13, 5));
    const archivedClip = source.video.shots[2].clip;
    if (archivedClip.state !== "approved") assert.fail("approved clip");
    source.assets.set(archivedClip.assetId, archiveAsset(source.assets.get(archivedClip.assetId)!, "test", NOW));
    assert.match(message(() => derive(source, [{ beatIndex: 3, path: "reframe" }])), /^The approved clip for beat 3 is archived or missing/);
    assert.doesNotThrow(() => derive(source, [{ beatIndex: 3, path: "regenerate" }]), "regenerate needs only the still");
    const bare = { ...source, video: ContentPieceSchema.parse({ ...source.video, shots: source.video.shots.map((shot, index) => (index === 4 ? { ...shot, still: { state: "empty" }, clip: { state: "empty" } } : shot)) }) };
    assert.match(message(() => derive(bare, [{ beatIndex: 5, path: "regenerate" }])), /^Beat 5 has no approved still in the Video/);
    const noClip = { ...source, video: ContentPieceSchema.parse({ ...source.video, shots: source.video.shots.map((shot, index) => (index === 5 ? { ...shot, clip: { state: "open", candidateIds: [randomUUID()], selectedId: null } } : shot)) }) };
    assert.match(message(() => derive(noClip, [{ beatIndex: 6, path: "upscale" }])), /^Beat 6 has no approved clip in the Video, so it cannot be upscaled/);
    assert.match(message(() => derive(source, [{ beatIndex: 1, path: "reframe" }, { beatIndex: 1, path: "regenerate" }])), /Beat 1 is picked twice/);
    assert.match(message(() => derive(source, Array.from({ length: 13 }, (_, index) => ({ beatIndex: index + 1, path: "regenerate" as const })))), /Pick 1 to 12 beats/);
    const long = approvedVideo(longBeats(5, 15));
    assert.match(message(() => derive(long, [1, 2, 3, 4, 5].map((beatIndex) => ({ beatIndex, path: "regenerate" as const })))), /A Short runs at most 60 s; these beats add up to 75 s/);
    const ad = { ...source, video: ContentPieceSchema.parse({ ...source.video, type: "ad", format: "9:16", shots: source.video.shots.slice(0, 8), cut: { ...source.video.cut, order: source.video.cut.order.slice(0, 8) } }) };
    assert.match(message(() => derive(ad, [{ beatIndex: 1, path: "regenerate" }])), /A Short is cut from a Video/);
  });
});

describe("the reframe focus", () => {
  function shortWithReframe() {
    const source = approvedVideo(longBeats(4, 5));
    return { source, short: derive(source, [{ beatIndex: 2, path: "reframe" }, { beatIndex: 3, path: "regenerate" }]).content };
  }

  test("set_reframe moves the focus as a person's choice and is refused on a beat without one", () => {
    const { short } = shortWithReframe();
    const moved = setReframe(short, 1, 0.25, NOW + 5);
    assert.deepEqual(moved.shots[0].reframe, { focusX: 0.25, source: "person" });
    assert.equal(moved.revision, short.revision + 1);
    assert.equal(setReframe(moved, 1, 0.25, NOW + 6), moved, "the same focus changes nothing");
    assert.match(message(() => setReframe(short, 2, 0.5, NOW)), /^Beat 2 is not reframed/);
  });

  test("approving another still or clip on a reframed beat clears the reframe; a voice-over keeps it", () => {
    const { short } = shortWithReframe();
    const other = randomUUID();
    const withCandidate = addCandidates(short, 1, "clip", [other], NOW);
    assert.notEqual(withCandidate.shots[0].reframe, null, "a new candidate alone keeps it");
    assert.equal(approveCandidate(withCandidate, 1, "clip", other, NOW).content.shots[0].reframe, null);
    const stillCandidate = addCandidates(short, 1, "still", [other], NOW);
    assert.equal(approveCandidate(stillCandidate, 1, "still", other, NOW).content.shots[0].reframe, null);
    const voiced = addCandidates(short, 1, "voice", [other], NOW);
    assert.notEqual(approveCandidate(voiced, 1, "voice", other, NOW).content.shots[0].reframe, null);
  });

  test("a script edit that withdraws the reframed beat's clip clears its reframe", () => {
    const source = approvedVideo(longBeats(4, 5));
    const { script, content } = derive(source, [{ beatIndex: 2, path: "reframe" }]);
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const beats = script.beats.map(({ index, ...beat }) => ({ ...beat, durationSeconds: 4 }));
    const revised = reviseScript(script, script.title, beats, NOW + 1);
    assert.deepEqual(revised.change.clipInvalidated, [1]);
    const synced = syncShotsToScript(content, revised.script, revised.change, NOW + 1, randomUUID, script);
    assert.equal(synced.shots[0].reframe, null);
  });

  test("a reframed beat's clip is in use by the Short: archive is blocked and delete everywhere clears the reframe", () => {
    const { source, short } = shortWithReframe();
    const clipId = short.shots[0].clip.state === "approved" ? short.shots[0].clip.assetId : "";
    // Only the Short holds it (as if the Video's beat had moved on): still in use.
    const video = ContentPieceSchema.parse({ ...source.video, shots: source.video.shots.map((shot) => (shot.beatIndex === 2 ? { ...shot, clip: { state: "empty" } } : shot)) });
    const graph = { libraryItems: [], links: [], contents: [video, short], exports: [], assets: [...source.assets.values()] };
    const usage = findAssetUsage(graph, clipId);
    assert.deepEqual(usage, [{ kind: "shot_approval", contentId: short.id, beatIndex: 1, slot: "clip" }]);
    assert.equal(blockingArchiveUsage(usage).length, 1);
    const plan = planDeleteEverywhere(graph, source.assets.get(clipId)!, { force: false, now: NOW + 9 });
    const after = plan.contents.find((content) => content.id === short.id)!;
    assert.equal(after.shots[0].clip.state, "empty");
    assert.equal(after.shots[0].reframe, null);
    assert.deepEqual(after.shots[0].brokenAssetIds, [clipId]);
    assert.doesNotThrow(() => ContentPieceSchema.parse(after));
  });

  test("a Short's export crops each reframed beat at its focus", () => {
    const { source, short } = shortWithReframe();
    const clip = clipAsset(5);
    source.assets.set(clip.id, clip);
    const still = asset({ width: 1080, height: 1920 });
    source.assets.set(still.id, still);
    let ready = approveCandidate(addCandidates(short, 2, "still", [still.id], NOW), 2, "still", still.id, NOW).content;
    ready = approveCandidate(addCandidates(ready, 2, "clip", [clip.id], NOW), 2, "clip", clip.id, NOW).content;
    ready = setReframe(ready, 1, 0.7, NOW);
    const shortScript = createScript(ready.scriptId, PROJECT, "Zip test", [ridgelineBeats()[0], ridgelineBeats()[1]].map((beat) => ({ ...beat, durationSeconds: 5 })), NOW);
    const record = beginExport(randomUUID(), ready, shortScript, (id) => source.assets.get(id), NOW + 3);
    assert.equal(record.format, "9:16");
    assert.deepEqual(record.sources.map((entry) => entry.reframe ?? null), [{ focusX: 0.7 }, null]);
    assert.deepEqual(record.chapters, []);
  });

  test("after a visual edit, re-approving the Video's still and clip puts the reframe back at the given focus", () => {
    const source = approvedVideo(longBeats(4, 5));
    const { script, content } = derive(source, [{ beatIndex: 2, path: "reframe", focusX: 0.3 }]);
    const [stillId, clipId] = [content.shots[0].still, content.shots[0].clip].map((slot) => (slot.state === "approved" ? slot.assetId : ""));
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const beats = script.beats.map(({ index, ...beat }) => ({ ...beat, visual: `${beat.visual} From a lower angle.` }));
    const revised = reviseScript(script, script.title, beats, NOW + 1);
    assert.deepEqual([revised.change.stillInvalidated, revised.change.clipInvalidated], [[1], [1]]);
    const edited = syncShotsToScript(content, revised.script, revised.change, NOW + 1, randomUUID, script);
    assert.deepEqual([edited.shots[0].still.state, edited.shots[0].clip.state, edited.shots[0].reframe], ["open", "open", null]);

    const short = { video: source.video, focus: { focusX: 0.62, source: "attention" as const } };
    const still = approveCandidate(edited, 1, "still", stillId, NOW + 2, short).content;
    assert.equal(still.shots[0].reframe, null, "no reframe while the clip waits");
    const back = approveCandidate(still, 1, "clip", clipId, NOW + 3, short).content;
    assert.deepEqual(back.shots[0].reframe, { focusX: 0.62, source: "attention" });
    assert.deepEqual(approveCandidate(still, 1, "clip", clipId, NOW + 3, { video: source.video }).content.shots[0].reframe, { focusX: 0.5, source: "attention" }, "the center when no focus was found");
    assert.equal(approveCandidate(still, 1, "clip", clipId, NOW + 3).content.shots[0].reframe, null, "without the source nothing is restored");

    // Approving another clip on the restored beat still clears it; a source that is not this Short's Video restores nothing.
    const other = randomUUID();
    assert.equal(approveCandidate(addCandidates(back, 1, "clip", [other], NOW), 1, "clip", other, NOW + 4, short).content.shots[0].reframe, null);
    const elsewhere = approvedVideo(longBeats(2, 5)).video;
    assert.equal(approveCandidate(still, 1, "clip", clipId, NOW + 3, { video: elsewhere }).content.shots[0].reframe, null);
  });

  test("set_reframe sets a focus on a Short's beat whose approved clip is horizontal and has none, never on a vertical clip", () => {
    const { source, short } = shortWithReframe();
    const findAsset = (id: string) => source.assets.get(id);
    // As if the reframe had been cleared while the horizontal source clip stayed approved.
    const cleared = ContentPieceSchema.parse({ ...short, shots: short.shots.map((shot) => (shot.beatIndex === 1 ? { ...shot, reframe: null } : shot)) });
    assert.match(message(() => setReframe(cleared, 1, 0.4, NOW + 5)), /^Beat 1 is not reframed/, "the clip's shape is needed");
    const set = setReframe(cleared, 1, 0.4, NOW + 5, findAsset);
    assert.deepEqual(set.shots[0].reframe, { focusX: 0.4, source: "person" });
    assert.equal(set.revision, cleared.revision + 1);

    const vertical = asset({ kind: "video", mime: "video/mp4", width: 1080, height: 1920, video: { durationSeconds: 5, frameRate: 24, frameCount: 120, hasAudio: true } });
    const still = asset({ width: 1080, height: 1920 });
    source.assets.set(vertical.id, vertical).set(still.id, still);
    let regenerated = approveCandidate(addCandidates(short, 2, "still", [still.id], NOW), 2, "still", still.id, NOW).content;
    regenerated = approveCandidate(addCandidates(regenerated, 2, "clip", [vertical.id], NOW), 2, "clip", vertical.id, NOW).content;
    assert.match(message(() => setReframe(regenerated, 2, 0.4, NOW + 5, findAsset)), /^Beat 2 is not reframed/);
    assert.match(message(() => setReframe(source.video, 1, 0.4, NOW + 5, findAsset)), /^Beat 1 is not reframed/, "a Video's beat is never reframed");
  });

  test("a Short's script cannot gain or lose a beat: syncing such a version is refused with a clear message", () => {
    const source = approvedVideo(longBeats(4, 5));
    const { script, content } = derive(source, [{ beatIndex: 2, path: "reframe" }, { beatIndex: 3, path: "regenerate" }]);
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const beats = script.beats.map(({ index, ...beat }) => beat);
    for (const next of [[...beats, beats[0]], beats.slice(0, 1)]) {
      const revised = reviseScript(script, script.title, next, NOW + 1);
      const error = message(() => syncShotsToScript(content, revised.script, revised.change, NOW + 1, randomUUID, script));
      assert.equal(error, "A Short's beats come from its Video; derive a new Short to change which beats it has.");
    }
  });
});
