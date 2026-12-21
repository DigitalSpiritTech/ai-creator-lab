/**
 * Take-then-cutaways domain (v0.2 F5): transcripts and their parsing, aligning beats to word
 * times, drafting and editing the EDL, the take slot, and the cutaway export record. Pure.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { type Asset, AssetSchema } from "@creator-lab/core/domain/asset";
import {
  type ContentPiece,
  ContentPieceSchema,
  ExportRecordSchema,
  addCandidates,
  addTakeCandidates,
  approveCandidate,
  approveTake,
  beginCutawayExport,
  planShots,
  setEdl,
  syncShotsToScript,
} from "@creator-lab/core/domain/content";
import { DocumentVersionSchema, versionSummary } from "@creator-lab/core/domain/document";
import { type Edl, EdlSchema, EdlWindowSchema, draftEdl, recordingEnd, reviseEdl, shiftWindow, syncEdlToScript, timeOnRecording } from "@creator-lab/core/domain/edl";
import { ServiceError } from "@creator-lab/core/domain/failure";
import { type Script, createScript, reviseScript } from "@creator-lab/core/domain/script";
import { alignBeats, lineWords, parseTranscript, wordSimilarity } from "@creator-lab/core/domain/transcript";
import { assertArchivable, findAssetUsage, planDeleteEverywhere } from "@creator-lab/core/domain/usage";
import { CUTAWAY_BEATS, TAKE_SECONDS, takeTranscriptFixture } from "./support/cutaway-fixtures";

const NOW = 1_760_000_000_000;
const SHA = (char: string) => char.repeat(64);

function script(): Script {
  return createScript(randomUUID(), randomUUID(), "Cup holder", CUTAWAY_BEATS, NOW);
}

function video(overrides: Partial<Asset> = {}): Asset {
  return AssetSchema.parse({
    id: randomUUID(),
    projectId: randomUUID(),
    kind: "video",
    mime: "video/mp4",
    relativePath: `media/${randomUUID()}.mp4`,
    width: 720,
    height: 1280,
    sha256: SHA("a"),
    provenance: { source: "upload", name: "clip.mp4", originalSha256: SHA("a") },
    state: { state: "active" },
    video: { durationSeconds: TAKE_SECONDS, frameRate: 24, frameCount: TAKE_SECONDS * 24, hasAudio: true },
    revision: 0,
    createdAt: NOW,
    ...overrides,
  });
}

function rejects(run: () => unknown, code: string, pattern: RegExp): void {
  assert.throws(run, (error: unknown) => error instanceof ServiceError && error.code === code && pattern.test(error.message));
}

const transcript = () => parseTranscript(takeTranscriptFixture());

function drafted(take = video()): { edl: Edl; unplaced: number[]; take: Asset } {
  return { ...draftEdl({ script: script(), take: { assetId: take.id, sha256: take.sha256, durationSeconds: TAKE_SECONDS }, transcript: transcript(), transcriptAssetId: randomUUID() }), take };
}

describe("transcripts", () => {
  test("Whisper's segments with word timestamps, OpenAI's verbose_json, and the app's own shape all parse to one transcript", () => {
    const fromSegments = transcript();
    assert.equal(fromSegments.words.length, 17);
    assert.deepEqual(fromSegments.words[0], { text: "This", start: 0.3, end: 0.5, probability: 0.98 });
    assert.equal(fromSegments.durationSeconds, 8);
    assert.equal(fromSegments.language, "en");
    const openai = parseTranscript({ task: "transcribe", language: "english", duration: 2.5, text: "Link below.", words: [{ word: "Link", start: 0.4, end: 0.7 }, { word: "below.", start: 0.75, end: 1.2 }] });
    assert.deepEqual(openai.words.map((word) => word.text), ["Link", "below."]);
    assert.equal(openai.language, "english");
    assert.deepEqual(parseTranscript(fromSegments), fromSegments, "the app's own shape round-trips");
  });

  test("a result without word timestamps, or not a transcript at all, is refused", () => {
    assert.throws(() => parseTranscript({ text: "Link below." }), /no word timestamps/);
    assert.throws(() => parseTranscript("nope"), /not a Whisper transcript/);
  });

  test("words compare without case or punctuation; hyphens split; near misses on longer words still count", () => {
    assert.deepEqual(lineWords("Twenty-four hours, I checked!"), ["twenty", "four", "hours", "i", "checked"]);
    assert.equal(wordSimilarity("holder", "holder"), 2);
    assert.equal(wordSimilarity("bottles", "bottle"), 1);
    assert.equal(wordSimilarity("cup", "cap"), 0, "short words must match exactly");
  });
});

describe("aligning beats to the take", () => {
  test("each beat's line spans its first to last heard word", () => {
    const { spans, unplaced } = alignBeats(script().beats, transcript());
    assert.deepEqual(unplaced, []);
    assert.deepEqual(
      spans.map(({ beatIndex, start, end, estimated }) => ({ beatIndex, start, end, estimated })),
      [
        { beatIndex: 1, start: 0.3, end: 1.7, estimated: false },
        { beatIndex: 2, start: 2.2, end: 3.8, estimated: false },
        { beatIndex: 3, start: 4.3, end: 5.8, estimated: false },
        { beatIndex: 4, start: 6.4, end: 7.2, estimated: false },
      ],
    );
    assert.ok(spans.every((span) => span.matchedWords === span.totalWords));
  });

  test("misheard, dropped, and extra words never shift a beat", () => {
    const heard = transcript();
    const words = heard.words
      .map((word) => (word.text === "holder." ? { ...word, text: "holders." } : word))
      .filter((word) => word.text !== "every")
      .flatMap((word) => (word.text === "Still" ? [{ text: "um,", start: 4.0, end: 4.2 }, word] : [word]));
    const { spans } = alignBeats(script().beats, { ...heard, words });
    assert.equal(spans[0].end, 1.7, "holders still matches holder");
    assert.equal(spans[1].matchedWords, 4, "beat 2 lost one word");
    assert.equal(spans[2].start, 4.3, "the filler word before beat 3 is not part of it");
  });

  test("beats none of whose words were heard share the gap their neighbours leave, by word count", () => {
    const heard = transcript();
    const words = heard.words.filter((word) => word.start < 2 || word.start > 6);
    const { spans } = alignBeats(script().beats, { ...heard, words });
    const estimated = spans.filter((span) => span.estimated);
    assert.deepEqual(estimated.map((span) => span.beatIndex), [2, 3]);
    assert.equal(estimated[0].start, 1.7);
    assert.equal(estimated[1].end, 6.4);
    assert.ok(Math.abs(estimated[0].end - estimated[1].start) < 0.001, "the two estimates abut");
  });
});

describe("the edit decision list", () => {
  test("the draft puts each b-roll line in a window up to the next line, and each beat's on-screen text in a caption", () => {
    const { edl, unplaced } = drafted();
    assert.deepEqual(unplaced, []);
    assert.deepEqual(edl.windows, [
      { beatIndex: 2, start: 2.2, end: 4.3 },
      { beatIndex: 4, start: 6.4, end: 8 },
    ]);
    assert.deepEqual(edl.captions, [
      { start: 0.3, end: 2.2, text: "Fits the cup holder." },
      { start: 2.2, end: 4.3, text: "Warm by noon." },
      { start: 4.3, end: 6.4, text: "Cold 24 hours: I checked." },
    ]);
    assert.equal(edl.beats.length, 4);
    assert.match(versionSummary(DocumentVersionSchema.parse({ kind: "edl", subjectId: randomUUID(), version: 1, author: "user", restoredFrom: null, createdAt: NOW, content: edl })), /beat 2 2\.2-4\.3 s/);
  });

  test("a b-roll beat with no line has no time on the take, so the draft names it unplaced", () => {
    const beats = CUTAWAY_BEATS.map((beat, index) => (index === 3 ? { ...beat, spokenLine: "" } : beat));
    const silent = createScript(randomUUID(), randomUUID(), "Cup holder", beats, NOW);
    const take = video();
    const { edl, unplaced } = draftEdl({ script: silent, take: { assetId: take.id, sha256: take.sha256, durationSeconds: 8 }, transcript: transcript(), transcriptAssetId: randomUUID() });
    assert.deepEqual(unplaced, [4]);
    assert.deepEqual(edl.windows.map((window) => window.beatIndex), [2]);
  });

  test("moving a window by two seconds keeps its length; leaving the take or overlapping another is refused", () => {
    const { edl } = drafted();
    const moved = shiftWindow(edl, 2, 2);
    assert.deepEqual(moved.windows[0], { beatIndex: 2, start: 4.2, end: 6.3 });
    assert.deepEqual(moved.windows[1], edl.windows[1], "the other window stays");
    assert.deepEqual(moved.captions, edl.captions, "captions follow the take's words, not the window");
    rejects(() => shiftWindow(edl, 2, 2.5), "invalid", /overlap/);
    rejects(() => shiftWindow(edl, 4, 1), "invalid", /leave the recording/);
    rejects(() => shiftWindow(edl, 3, 1), "not_found", /No window shows beat 3/);
  });

  test("edits are sorted and rounded, and refused when they break a rule", () => {
    const { edl } = drafted();
    const beats = script();
    const revised = reviseEdl(edl, { windows: [{ beatIndex: 4, start: 6.40001, end: 7.5 }, { beatIndex: 2, start: 1, end: 2 }] }, beats);
    assert.deepEqual(revised.windows, [{ beatIndex: 2, start: 1, end: 2 }, { beatIndex: 4, start: 6.4, end: 7.5 }]);
    rejects(() => reviseEdl(edl, { windows: [{ beatIndex: 2, start: 1, end: 3 }, { beatIndex: 4, start: 2.5, end: 4 }] }, beats), "invalid", /do not overlap/);
    rejects(() => reviseEdl(edl, { windows: [{ beatIndex: 2, start: 7, end: 9 }] }, beats), "invalid", /inside the recording/);
    rejects(() => reviseEdl(edl, { windows: [{ beatIndex: 2, start: 1, end: 1.2 }] }, beats), "invalid", /at least 0\.5 s/);
    rejects(() => reviseEdl(edl, { windows: [{ beatIndex: 1, start: 1, end: 2 }] }, beats), "invalid", /talking beat/);
    rejects(() => reviseEdl(edl, { windows: [{ beatIndex: 9, start: 1, end: 2 }] }, beats), "invalid", /not in the script/);
    rejects(() => reviseEdl(edl, { captions: [{ start: 1, end: 3, text: "One" }, { start: 2, end: 4, text: "Two" }] }, beats), "invalid", /Captions are in time order/);
    const recaptioned = reviseEdl(edl, { captions: [{ start: 5, end: 6, text: "Cold 24 hours." }] }, beats);
    assert.deepEqual(recaptioned.windows, edl.windows, "a caption edit keeps the windows");
  });

  test("after a script revision, windows of removed beats and of beats that became talking are dropped", () => {
    const { edl } = drafted();
    const talking = CUTAWAY_BEATS.map((beat, index) => (index === 3 ? { ...beat, type: "talking" as const } : beat));
    assert.deepEqual(syncEdlToScript(edl, createScript(randomUUID(), randomUUID(), "t", talking, NOW)).windows.map((window) => window.beatIndex), [2]);
    assert.deepEqual(syncEdlToScript(edl, createScript(randomUUID(), randomUUID(), "t", CUTAWAY_BEATS.slice(0, 3), NOW)).windows.map((window) => window.beatIndex), [2]);
    assert.equal(syncEdlToScript(edl, script()), edl, "unchanged when every window still fits");
  });

  test("an on-screen text edit reaches the caption that still holds the old text; a caption the person rewrote keeps their words", () => {
    const beats = script();
    const { edl } = drafted();
    const rewritten = reviseEdl(edl, { captions: edl.captions.map((cue) => (cue.text === "Warm by noon." ? { ...cue, text: "Hot car, warm water." } : cue)) }, beats);
    const edits = CUTAWAY_BEATS.map((beat, index) => (index === 0 ? { ...beat, onScreenText: "Cup holder sized." } : index === 1 ? { ...beat, onScreenText: "Warm by lunch." } : index === 2 ? { ...beat, onScreenText: "" } : beat));
    const revised = reviseScript(beats, beats.title, edits, NOW);
    const synced = syncEdlToScript(rewritten, revised.script, beats, revised.change);
    assert.deepEqual(synced.captions.map((cue) => cue.text), ["Cup holder sized.", "Hot car, warm water."], "beat 1 follows the script, beat 2 keeps the rewrite, beat 3's caption is dropped with its text");
    assert.equal(synced.scriptVersion, 2, "no line changed, so the recording still says the script and the list moves to version 2");
    const lineEdit = reviseScript(beats, beats.title, CUTAWAY_BEATS.map((beat, index) => (index === 1 ? { ...beat, spokenLine: "Warm by lunch." } : beat)), NOW);
    assert.equal(syncEdlToScript(edl, lineEdit.script, beats, lineEdit.change).scriptVersion, 1, "a changed line keeps the list on the old version");
    assert.equal(syncEdlToScript(edl, revised.script).scriptVersion, 1, "without the previous version nothing is reconciled");
  });

  test("a transcript with no words is refused rather than drafted from guesses", () => {
    assert.throws(() => parseTranscript({ text: "", language: "en", duration: 8, segments: [] }), /found no words/);
    assert.throws(() => parseTranscript({ language: null, durationSeconds: 8, text: "", words: [] }), /found no words/);
  });
});

describe("the take slot and the cutaway export", () => {
  function approvedAd(): { content: ContentPiece; script: Script; take: Asset; clips: Asset[]; edl: Edl } {
    const beats = script();
    let content = planShots(randomUUID(), beats, "Ad", NOW, randomUUID);
    const clips = beats.beats.map(() => video({ sha256: SHA("c") }));
    for (const beat of beats.beats) {
      content = addCandidates(content, beat.index, "still", [clips[beat.index - 1].id], NOW);
      content = approveCandidate(content, beat.index, "still", clips[beat.index - 1].id, NOW).content;
      content = addCandidates(content, beat.index, "clip", [clips[beat.index - 1].id], NOW);
      content = approveCandidate(content, beat.index, "clip", clips[beat.index - 1].id, NOW).content;
    }
    const take = video({ sha256: SHA("b") });
    const other = video({ sha256: SHA("d") });
    content = addTakeCandidates(content, [take.id, other.id], NOW);
    const approved = approveTake(content, take.id, NOW);
    assert.deepEqual(approved.siblingIds, [other.id]);
    const { edl } = draftEdl({ script: beats, take: { assetId: take.id, sha256: take.sha256, durationSeconds: TAKE_SECONDS }, transcript: transcript(), transcriptAssetId: randomUUID() });
    return { content: setEdl(approved.content, edl, NOW), script: beats, take, clips, edl };
  }

  test("an Ad saved before takes existed parses with an empty take and no EDL", () => {
    const content = planShots(randomUUID(), script(), "Ad", NOW, randomUUID);
    const { take, edl, ...old } = content;
    assert.deepEqual([take, edl], [{ state: "empty" }, null]);
    const parsed = ContentPieceSchema.parse(old);
    assert.deepEqual(parsed.take, { state: "empty" });
    assert.equal(parsed.edl, null);
  });

  test("approving a take that is not a candidate is refused", () => {
    const content = planShots(randomUUID(), script(), "Ad", NOW, randomUUID);
    rejects(() => approveTake(content, randomUUID(), NOW), "invalid", /talking recordings/);
  });

  test("a changed line withdraws the take's approval; an on-screen text edit keeps it", () => {
    const { content, script: beats } = approvedAd();
    const textOnly = reviseScript(beats, beats.title, CUTAWAY_BEATS.map((beat, index) => (index === 0 ? { ...beat, onScreenText: "Cup holder sized." } : beat)), NOW);
    assert.equal(syncShotsToScript(content, textOnly.script, textOnly.change, NOW, randomUUID).take.state, "approved");
    const lineEdit = reviseScript(beats, beats.title, CUTAWAY_BEATS.map((beat, index) => (index === 1 ? { ...beat, spokenLine: "Warm by lunch." } : beat)), NOW);
    const synced = syncShotsToScript(content, lineEdit.script, lineEdit.change, NOW, randomUUID);
    assert.equal(synced.take.state, "open", "the take says the old line");
    assert.ok(synced.edl, "the EDL is kept for the next take");
    assert.equal(synced.edl?.scriptVersion, 1, "without the previous version the list stays on the old script");
  });

  test("an EDL older than the Ad's script refuses the export until it is drafted again", () => {
    const { content, script: beats, take, clips } = approvedAd();
    const assets = new Map([take, ...clips].map((asset) => [asset.id, asset]));
    const textOnly = reviseScript(beats, beats.title, CUTAWAY_BEATS.map((beat, index) => (index === 0 ? { ...beat, onScreenText: "Cup holder sized." } : beat)), NOW);
    const synced = syncShotsToScript(content, textOnly.script, textOnly.change, NOW, randomUUID, beats);
    const record = beginCutawayExport(randomUUID(), synced, textOnly.script, 2, (id) => assets.get(id), NOW);
    assert.equal(record.captionCues?.[0].text, "Cup holder sized.", "the export burns in the new on-screen text");
    const stale = syncShotsToScript(content, textOnly.script, textOnly.change, NOW, randomUUID);
    rejects(() => beginCutawayExport(randomUUID(), stale, textOnly.script, 2, (id) => assets.get(id), NOW), "conflict", /script changed after the edit decision list was drafted/);
  });

  test("the cutaway export freezes the take, each window's approved clip, and the captions", () => {
    const { content, script: beats, take, clips, edl } = approvedAd();
    const assets = new Map([take, ...clips].map((asset) => [asset.id, asset]));
    const record = beginCutawayExport(randomUUID(), content, beats, 3, (id) => assets.get(id), NOW);
    assert.equal(record.strategy, "take_cutaways");
    assert.deepEqual(record.take, { assetId: take.id, sha256: take.sha256, durationSeconds: TAKE_SECONDS });
    assert.equal(record.edlVersion, 3);
    assert.deepEqual(record.sources.map((source) => [source.beatIndex, source.assetId, source.window]), [
      [2, clips[1].id, { start: 2.2, end: 4.3 }],
      [4, clips[3].id, { start: 6.4, end: 8 }],
    ]);
    assert.equal(record.sources[0].durationSeconds, (103 - 53) / 24, "whole frames between the window's edges");
    assert.deepEqual(record.captionCues, edl.captions);
    assert.equal(ExportRecordSchema.safeParse({ ...record, take: undefined }).success, false, "a cutaway export names its take");
  });

  test("the cutaway export refuses, naming the fix, without a take, an EDL, the same take, or a window's clip", () => {
    const { content, script: beats, take, clips } = approvedAd();
    const assets = new Map([take, ...clips].map((asset) => [asset.id, asset]));
    const find = (id: string) => assets.get(id);
    rejects(() => beginCutawayExport(randomUUID(), { ...content, take: { state: "empty" } }, beats, 1, find, NOW), "invalid", /Approve a talking recording/);
    rejects(() => beginCutawayExport(randomUUID(), { ...content, edl: null }, beats, 1, find, NOW), "invalid", /save_edl/);
    const other = video({ sha256: SHA("e") });
    assets.set(other.id, other);
    const swapped = approveTake(addTakeCandidates(content, [other.id], NOW), other.id, NOW).content;
    rejects(() => beginCutawayExport(randomUUID(), swapped, beats, 1, find, NOW), "conflict", /another recording/);
    rejects(() => beginCutawayExport(randomUUID(), content, beats, 0, find, NOW), "invalid", /Save the edit decision list first/);
    assets.set(take.id, { ...take, video: { ...take.video!, durationSeconds: TAKE_SECONDS + 1 } });
    rejects(() => beginCutawayExport(randomUUID(), content, beats, 1, find, NOW), "conflict", /expects a 8\.00 s recording; the approved one is 9\.00 s/);
    assets.set(take.id, { ...take, video: { ...take.video!, hasAudio: false } });
    rejects(() => beginCutawayExport(randomUUID(), content, beats, 1, find, NOW), "invalid", /no sound/);
    assets.set(take.id, take);
    const noClip = { ...content, shots: content.shots.map((shot) => (shot.beatIndex === 4 ? { ...shot, clip: { state: "empty" as const } } : shot)) };
    rejects(() => beginCutawayExport(randomUUID(), noClip, beats, 1, find, NOW), "invalid", /Beat 4 fills a window but has no approved clip/);
  });

  test("the approved take blocks archiving; deleting it everywhere clears the take and its EDL, a transcript only unlinks", () => {
    const { content, take, edl } = approvedAd();
    const graph = { libraryItems: [], links: [], contents: [content], exports: [], assets: [take] };
    const usage = findAssetUsage(graph, take.id);
    assert.deepEqual(usage.map((entry) => entry.kind).sort(), ["edl_source", "take_approval"]);
    assert.throws(() => assertArchivable(usage), /approved/);
    const plan = planDeleteEverywhere(graph, take, { force: false, now: NOW });
    assert.equal(plan.contents[0].take.state, "open");
    assert.equal(plan.contents[0].edl, null);
    const transcriptAsset = AssetSchema.parse({
      id: edl.transcriptAssetId!,
      projectId: take.projectId,
      kind: "transcript",
      mime: "application/json",
      relativePath: `media/${edl.transcriptAssetId}.json`,
      width: 0,
      height: 0,
      sha256: SHA("f"),
      provenance: { source: "generated", recipeId: "mock-speech-to-text", jobId: randomUUID(), prompt: "This fits", inputs: [{ assetId: take.id, sha256: take.sha256 }], mock: true },
      state: { state: "active" },
      transcription: { durationSeconds: 8, wordCount: 17, language: "en" },
      revision: 0,
      createdAt: NOW,
    });
    const unlinked = planDeleteEverywhere({ ...graph, assets: [take, transcriptAsset] }, transcriptAsset, { force: false, now: NOW });
    assert.equal(unlinked.contents[0].edl?.transcriptAssetId, null);
    assert.deepEqual(unlinked.contents[0].edl?.windows, edl.windows, "the windows still cut");
    assert.equal(AssetSchema.safeParse({ ...transcriptAsset, transcription: undefined }).success, false, "a transcript carries its word count");
  });

  test("an export cut from a take depends on it", () => {
    const { content, script: beats, take, clips } = approvedAd();
    const assets = new Map([take, ...clips].map((asset) => [asset.id, asset]));
    const record = beginCutawayExport(randomUUID(), content, beats, 1, (id) => assets.get(id), NOW);
    const usage = findAssetUsage({ libraryItems: [], links: [], contents: [], exports: [record], assets: [] }, take.id);
    assert.deepEqual(usage, [{ kind: "export_source", exportId: record.id }]);
    assert.throws(() => planDeleteEverywhere({ libraryItems: [], links: [], contents: [], exports: [record], assets: [] }, take, { force: false, now: NOW }), /An export depends/);
  });
});

/**
 * A35: a recording is a whole number of frames, so its length is rarely a whole number of
 * milliseconds. The live run's chained recording was 370 frames at 24 fps (15.416667 s); a single
 * 97-frame run is 4.041667 s. A list drafted or edited on either ends at the recording's end.
 */
describe("recordings whose length is not a whole millisecond (A35)", () => {
  const CHAINED = 370 / 24;
  const SINGLE = 97 / 24;
  const beat = (type: "talking" | "broll", purpose: "hook" | "problem" | "proof" | "cta", spokenLine: string, onScreenText: string) => ({
    type,
    purpose,
    spokenLine,
    onScreenText,
    visual: "Avery holding the Ridgeline bottle at a kitchen counter.",
    setting: "a bright kitchen counter by a window",
    durationSeconds: 4,
  });
  const LINES = [
    { line: "This fits my cup holder.", words: [0.2, 0.5, 0.8, 1.2, 1.7], end: 2.4 },
    { line: "Warm by noon, every day.", words: [4.1, 4.6, 5, 5.6, 6.1], end: 6.8 },
    { line: "Still cold a day later.", words: [8.1, 8.6, 9.1, 9.4, 9.9], end: 10.6 },
    { line: "Link below.", words: [12.2, 12.8], end: 14.9 },
  ];
  function heard(length: number) {
    const words = LINES.flatMap(({ line, words: starts, end }) =>
      line.split(" ").map((text, index) => ({ text, start: starts[index], end: index + 1 < starts.length ? starts[index + 1] - 0.05 : end })),
    );
    return parseTranscript({ language: "en", durationSeconds: length, text: LINES.map((entry) => entry.line).join(" "), words });
  }
  function draftOn(types: ("talking" | "broll")[], length: number) {
    const purposes = ["hook", "problem", "proof", "cta"] as const;
    const texts = ["Fits the cup holder.", "Warm by noon.", "Cold 24 hours.", "Link below."];
    const beats = createScript(randomUUID(), randomUUID(), "Cup holder", types.map((type, index) => beat(type, purposes[index], LINES[index].line, texts[index])), NOW);
    const take = video({ video: { durationSeconds: length, frameRate: 24, frameCount: Math.round(length * 24), hasAudio: true } });
    const drafted = draftEdl({ script: beats, take: { assetId: take.id, sha256: take.sha256, durationSeconds: length }, transcript: heard(length), transcriptAssetId: randomUUID() });
    return { ...drafted, script: beats };
  }

  test("a draft on a 370-frame chained recording whose last beat is talking with on-screen text ends its caption at the recording's last millisecond", () => {
    const { edl, unplaced } = draftOn(["talking", "broll", "broll", "talking"], CHAINED);
    assert.deepEqual(unplaced, []);
    assert.deepEqual(edl.windows, [
      { beatIndex: 2, start: 4.1, end: 8.1 },
      { beatIndex: 3, start: 8.1, end: 12.2 },
    ]);
    assert.deepEqual(edl.captions.at(-1), { start: 12.2, end: 15.416, text: "Link below." });
    assert.equal(edl.take.durationSeconds, CHAINED, "the recording's own length is kept as measured");
    assert.ok(edl.beats.every((span) => span.end <= CHAINED && Math.round(span.end * 1000) / 1000 === span.end), "the heard spans are milliseconds inside the recording");
    assert.deepEqual(EdlSchema.parse(JSON.parse(JSON.stringify(edl))), edl, "the saved list parses again as stored");
  });

  test("a draft whose last beat is b-roll ends its window and caption at the recording's last millisecond", () => {
    const { edl } = draftOn(["talking", "broll", "talking", "broll"], CHAINED);
    assert.deepEqual(edl.windows, [
      { beatIndex: 2, start: 4.1, end: 8.1 },
      { beatIndex: 4, start: 12.2, end: 15.416 },
    ]);
    assert.deepEqual(edl.captions.at(-1), { start: 12.2, end: 15.416, text: "Link below." });
  });

  test("an edit whose last caption ends at 15.417 or 15.416 is accepted and saved at 15.416; 15.418 is outside the recording", () => {
    const { edl, script: beats } = draftOn(["talking", "broll", "broll", "talking"], CHAINED);
    const ending = (end: number) => edl.captions.map((cue, index) => (index === edl.captions.length - 1 ? { ...cue, end } : cue));
    assert.equal(reviseEdl(edl, { captions: ending(15.417) }, beats).captions.at(-1)?.end, 15.416);
    assert.equal(reviseEdl(edl, { captions: ending(15.416) }, beats).captions.at(-1)?.end, 15.416);
    assert.equal(reviseEdl(edl, { captions: ending(CHAINED) }, beats).captions.at(-1)?.end, 15.416, "the measured length itself");
    rejects(() => reviseEdl(edl, { captions: ending(15.418) }, beats), "invalid", /ends inside the recording, at 15\.416 s at the latest/);
    const windowed = reviseEdl(edl, { windows: [{ beatIndex: 3, start: 13, end: 15.417 }] }, beats);
    assert.deepEqual(windowed.windows, [{ beatIndex: 3, start: 13, end: 15.416 }]);
  });

  test("a window that only reaches 0.5 s past the recording's last millisecond is refused as too short, the same as it would be saved", () => {
    const { edl, script: beats } = draftOn(["talking", "broll", "broll", "talking"], CHAINED);
    rejects(() => reviseEdl(edl, { windows: [{ beatIndex: 3, start: 14.917, end: 15.417 }] }, beats), "invalid", /at least 0\.5 s/);
    assert.deepEqual(reviseEdl(edl, { windows: [{ beatIndex: 3, start: 14.916, end: 15.417 }] }, beats).windows, [{ beatIndex: 3, start: 14.916, end: 15.416 }]);
    assert.equal(EdlWindowSchema.safeParse({ beatIndex: 3, start: 1.0004, end: 1.5003 }).success, true, "measured at the millisecond the list keeps");
  });

  test("moving a window onto the recording's end keeps its length; a window already there stays; past it is refused", () => {
    const { edl } = draftOn(["talking", "broll", "talking", "broll"], CHAINED);
    const last = shiftWindow(edl, 4, 0.001);
    assert.deepEqual(last.windows[1], { beatIndex: 4, start: 12.2, end: 15.416 });
    rejects(() => shiftWindow(edl, 4, 0.002), "invalid", /leave the recording/);
    const earlier = shiftWindow(edl, 4, -1);
    assert.deepEqual(shiftWindow(earlier, 4, 1.001).windows[1], { beatIndex: 4, start: 12.2, end: 15.416 });
  });

  test("a 97-frame single run (4.041667 s) drafts its one talking beat's caption to the end", () => {
    const beats = createScript(randomUUID(), randomUUID(), "Quick", [beat("talking", "hook", "This fits my cup holder.", "Fits the cup holder.")], NOW);
    const words = LINES[0].line.split(" ").map((text, index) => ({ text, start: LINES[0].words[index], end: LINES[0].words[index] + 0.25 }));
    const transcribed = parseTranscript({ language: "en", durationSeconds: SINGLE, text: LINES[0].line, words });
    const take = video();
    const { edl } = draftEdl({ script: beats, take: { assetId: take.id, sha256: take.sha256, durationSeconds: SINGLE }, transcript: transcribed, transcriptAssetId: randomUUID() });
    assert.deepEqual(edl.captions, [{ start: 0.2, end: 4.041, text: "Fits the cup holder." }]);
  });

  test("the recording's last millisecond is the same 24 fps frame as its length, for every recording up to 60 s", () => {
    for (let frames = 1; frames <= 60 * 24; frames++) {
      const length = frames / 24;
      assert.equal(Math.round(recordingEnd(length) * 24), frames, `${frames} frames`);
      assert.ok(recordingEnd(length) <= length && length - recordingEnd(length) < 0.001);
      assert.equal(timeOnRecording(Math.round(length * 1000) / 1000, length), recordingEnd(length));
    }
  });
});
