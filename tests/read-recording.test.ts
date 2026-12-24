/**
 * A41: a recording made from one read. The cut plan (pure): fewest segments within the per-run
 * limit, every cut in the middle of a pause when one is in reach, a cut at the limit said plainly,
 * no useless short segment, one run when the read fits. The media (real ffmpeg on fixture audio of
 * speech-like bursts and silences): the pauses found, the read leveled to the export's voice level
 * with one gain (a limiter only for the peaks), AAC, and the join with hard cuts. End to end with
 * the mock voice and the mock speech to video model: the proposal, the chain, the finished
 * recording (every cut in a silence of the read, AAC sound matching the read, at the target level),
 * the project view, and the old path without a read. A42: an image to video model chosen for the
 * run makes the recording without the read (the read stays approved), and on a recording made from a
 * read a black segment is retried once and the whole recording is reserved before segment 1. No
 * provider is called.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { MAX_VOICE_ID_LENGTH, type ReadCutPlan, type ReadPause, VoiceIdSchema, coveringLength, describeReadCuts, planReadCuts, recipeMaxFrames } from "@creator-lab/core/catalog";
import type { ContentPiece } from "@creator-lab/core/domain/content";
import type { GenerationProposal } from "@creator-lab/core/domain/job";
import { type ProviderVoice, ProviderVoiceIdSchema } from "@creator-lab/core/domain/library";
import type { BeatInput } from "@creator-lab/core/domain/script";
import type { Recipe } from "@creator-lab/core/catalog";
import type { Executor, ExecutorSet } from "@creator-lab/executors";
import { MockExecutor } from "@creator-lab/executors";
import { failJob, jobError } from "@creator-lab/executors/jobs";
import { EMPTY_OUTPUT_CODE, EMPTY_OUTPUT_MESSAGE, EMPTY_OUTPUT_NOTICE, ffmpegPath } from "@creator-lab/executors/media";
import { currentSpendPolicy } from "@creator-lab/executors/spend";
import { MOCK_RECIPES, defaultRecipes } from "@creator-lab/recipes/defaults";
import { retryRequestId } from "@/server/generation/run";
import { resolveMediaPath } from "@/server/media/paths";
import { writeSecrets } from "@/server/secrets";
import { READ_LOUDNESS, READ_TRUE_PEAK, audioCodecOf, joinCuts, levelRead, measureLoudness, readPauses } from "@/server/media/read";
import { type ToolContext, callTool, createGenerationContext } from "@/server/tools";
import { OWN_VOICE_LEAD } from "@/server/tools/cutaways";
import { runDeps } from "@/server/tools/proposals";
import { readLimitNote } from "@/server/tools/voice";
import type { PieceSummary } from "@/server/tools/project";
import { averyBible, clock, generateAssets, seedProject, tempStore } from "./support/domain-fixtures";

const run = promisify(execFile);
const workflowsDir = fileURLToPath(new URL("../packages/recipes/workflows", import.meta.url));
const SARAH: ProviderVoice = { provider: "fishaudio", id: "933563129e564b19a115bedd57b7406a", label: "Sarah" };
const ADRIAN: ProviderVoice = { provider: "fishaudio", id: "bf322df2096a46f18c579d0baa36f41d", label: "Adrian" };

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function scratch(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "acl-read-recording-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

/**
 * Speech-like audio: bursts of a few harmonics with a syllable-rate wobble, separated by silences,
 * at `amplitude`, encoded by the file's extension. Returns the file and where the silences are.
 */
async function speechFixture(path: string, bursts: number[], gaps: number[], amplitude = 0.25, extra: string[] = [], spiky = false): Promise<{ path: string; pauses: ReadPause[]; seconds: number }> {
  const spans: string[] = [];
  const pauses: ReadPause[] = [];
  let at = 0;
  bursts.forEach((burst, index) => {
    spans.push(`between(t,${at.toFixed(3)},${(at + burst).toFixed(3)})`);
    at += burst;
    if (index < gaps.length) {
      pauses.push({ start: at, end: at + gaps[index] });
      at += gaps[index];
    }
  });
  const envelope = `(${spans.join("+")})`;
  const voice = `(sin(2*PI*180*t)+0.5*sin(2*PI*360*t)+0.3*sin(2*PI*720*t)+0.2*sin(2*PI*1440*t))*(0.6+0.4*sin(2*PI*4*t))`;
  // Spiky: a sharp transient four times a second, so the peaks sit far above the loudness (as a real read's do).
  const spikes = spiky ? "*(1+5*lt(mod(t,0.25),0.004))" : "";
  const source = `aevalsrc='${amplitude}*${envelope}*${voice}${spikes}':s=44100:d=${at.toFixed(3)}`;
  await run(ffmpegPath(), ["-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", source, "-ac", "1", ...extra, path]);
  return { path, pauses, seconds: at };
}

/** A file's sound as mono 48 kHz float samples. */
async function pcm(path: string): Promise<Float32Array> {
  const { stdout } = await run(ffmpegPath(), ["-nostdin", "-v", "error", "-i", path, "-vn", "-ac", "1", "-ar", "48000", "-f", "f32le", "-"], { encoding: "buffer", maxBuffer: 64_000_000 });
  const bytes = stdout as unknown as Buffer;
  return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
}

/** Pearson correlation of two signals at the best lag within ±`maxLag` samples, the lag, and the gain that maps `a` onto `b` there. */
function bestMatch(a: Float32Array, b: Float32Array, maxLag = 2400): { correlation: number; lag: number; gainDb: number } {
  let best = { correlation: -1, lag: 0, gainDb: 0 };
  for (let lag = -maxLag; lag <= maxLag; lag += 1) {
    let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0, n = 0;
    for (let index = Math.max(0, -lag); index < a.length && index + lag < b.length; index += 4) {
      const x = a[index];
      const y = b[index + lag];
      sa += x; sb += y; saa += x * x; sbb += y * y; sab += x * y; n++;
    }
    if (!n) continue;
    const cov = sab / n - (sa / n) * (sb / n);
    const correlation = cov / Math.sqrt((saa / n - (sa / n) ** 2) * (sbb / n - (sb / n) ** 2));
    if (correlation > best.correlation) best = { correlation, lag, gainDb: 10 * Math.log10(sbb / saa) };
  }
  return best;
}

describe("where a read is cut (pure)", () => {
  const ltx = { fps: 24, maxSeconds: 5.04 };

  test("a read within one run is one segment, uncut", () => {
    const result = planReadCuts({ readSeconds: 4.9, pauses: [{ start: 2, end: 2.5 }], ...ltx });
    assert.ok(result.ok);
    assert.deepEqual(result.plan.segments, [{ index: 1, startFrame: 0, frames: 118, startSeconds: 0, durationSeconds: 4.917 }]);
    assert.deepEqual(result.plan.cuts, []);
    assert.match(describeReadCuts(result.plan, 5.04), /^One run of 4\.92 s, within the model's 5\.04 s, so nothing is cut\.$/);
  });

  test("every cut falls in the middle of a pause, the fewest segments, each within the limit and at least a second", () => {
    const pauses = [
      { start: 0.5, end: 0.7 },
      { start: 3.1, end: 3.5 },
      { start: 4.2, end: 4.4 },
      { start: 7.0, end: 7.6 },
      { start: 9.1, end: 9.4 },
      { start: 11.9, end: 12.3 },
    ];
    const result = planReadCuts({ readSeconds: 14.2, pauses, ...ltx });
    assert.ok(result.ok);
    const { plan } = result;
    // 14.2 s needs at least three runs of 5.04 s; it gets three, never more.
    assert.equal(plan.segments.length, 3);
    for (const segment of plan.segments) {
      assert.ok(segment.frames <= 120, `segment ${segment.index} within 120 frames`);
      assert.ok(segment.frames >= 24, `segment ${segment.index} at least a second`);
    }
    assert.equal(plan.segments.reduce((sum, segment) => sum + segment.frames, 0), plan.totalFrames);
    assert.equal(plan.totalFrames, Math.ceil(14.2 * 24));
    for (const cut of plan.cuts) {
      assert.equal(cut.kind, "pause");
      assert.ok(cut.pause && cut.seconds > cut.pause.start && cut.seconds < cut.pause.end, `cut at ${cut.seconds} s inside its pause`);
      assert.ok(Math.abs(cut.seconds - (cut.pause.start + cut.pause.end) / 2) <= 1 / 24, "in the middle of it");
    }
    // The early 0.5 s pause would leave a useless half-second segment, so it is never cut.
    assert.ok(!plan.cuts.some((cut) => cut.seconds < 1));
    assert.match(describeReadCuts(plan, 5.04), /^3 segments, cut in the read's pauses at /);
  });

  test("with a choice, the longer pause is cut", () => {
    const result = planReadCuts({ readSeconds: 8, pauses: [{ start: 3.0, end: 3.2 }, { start: 3.6, end: 4.4 }], ...ltx });
    assert.ok(result.ok);
    assert.equal(result.plan.cuts.length, 1);
    assert.deepEqual(result.plan.cuts[0].pause, { start: 3.6, end: 4.4 });
  });

  test("where no pause is within the limit, the cut is at the limit and said so", () => {
    const result = planReadCuts({ readSeconds: 12, pauses: [{ start: 7.2, end: 7.6 }], ...ltx });
    assert.ok(result.ok);
    const { plan } = result;
    assert.deepEqual(plan.cuts.map((cut) => [cut.kind, cut.frame]), [["speech", 120], ["pause", Math.round(7.4 * 24)]]);
    assert.equal(plan.cuts[0].atLimit, true);
    assert.match(describeReadCuts(plan, 5.04), /^3 segments, cut at 5\.00 s, 7\.42 s\. The cut at 5\.00 s is mid-sound: no pause falls within the run of up to 5\.04 s that ends there\.$/);
    // Where the rest fits one run, a pause within reach is not cut: fewer segments come first.
    const rest = planReadCuts({ readSeconds: 9, pauses: [{ start: 7.2, end: 7.6 }], ...ltx });
    assert.ok(rest.ok);
    assert.deepEqual(rest.plan.cuts.map((cut) => cut.kind), ["speech"]);
    // A cut at the limit leaves the last segment its second.
    const tail = planReadCuts({ readSeconds: 5.5, pauses: [], ...ltx });
    assert.ok(tail.ok);
    assert.deepEqual(tail.plan.segments.map((segment) => segment.frames), [108, 24]);
  });

  test("more than 13 runs is refused in plain words; silence at the edges is no pause", () => {
    const long = planReadCuts({ readSeconds: 59, pauses: [], fps: 24, maxSeconds: 4 });
    assert.equal(long.ok, false);
    assert.match(!long.ok ? long.reason : "", /The read lasts 59\.0 s, which needs 15 runs of at most 4 s; a recording is at most 13 runs\./);
    const edges = planReadCuts({ readSeconds: 7, pauses: [{ start: 0, end: 0.4 }, { start: 6.6, end: 7 }], ...ltx });
    assert.ok(edges.ok && edges.plan.cuts.every((cut) => cut.kind === "speech"));
  });
});

describe("the read's media", () => {
  test("the pauses of a read are found where the silences are", async () => {
    const directory = await scratch();
    const fixture = await speechFixture(join(directory, "read.mp3"), [1.6, 2.2, 1.9, 2.4], [0.45, 0.6, 0.5], 0.25, ["-c:a", "libmp3lame", "-b:a", "192k"]);
    const found = await readPauses(fixture.path);
    assert.ok(Math.abs(found.readSeconds - fixture.seconds) < 0.06, `${found.readSeconds} s`);
    assert.equal(found.pauses.length, fixture.pauses.length);
    found.pauses.forEach((pause, index) => {
      assert.ok(Math.abs(pause.start - fixture.pauses[index].start) < 0.05, `pause ${index} starts near ${fixture.pauses[index].start}`);
      assert.ok(Math.abs(pause.end - fixture.pauses[index].end) < 0.05, `pause ${index} ends near ${fixture.pauses[index].end}`);
    });
  });

  for (const [name, amplitude, limited] of [
    ["a read with headroom is raised by one gain alone", 0.05, false],
    // About -24 LUFS with peaks near -5 dBFS, as Fish answered: +4 dB would put the true peak past -1.5 dBTP.
    ["a read whose peaks would pass the ceiling is held by the limiter on its peaks only", 0.12, true],
  ] as const) {
    test(name, async () => {
      const directory = await scratch();
      const fixture = await speechFixture(join(directory, "read.wav"), [1.4, 2.0, 1.8], [0.5, 0.6], amplitude, [], limited);
      const out = join(directory, "read.m4a");
      const level = await levelRead(fixture.path, out);
      assert.equal(level.limited, limited);
      assert.equal(await audioCodecOf(out), "aac");
      const after = await measureLoudness(out);
      assert.ok(Math.abs(after.integrated - READ_LOUDNESS) <= 1, `${after.integrated} LUFS`);
      assert.ok(after.truePeak <= READ_TRUE_PEAK + 0.05, `${after.truePeak} dBTP`);
      const match = bestMatch(await pcm(fixture.path), await pcm(out));
      assert.ok(match.correlation >= 0.99, `correlation ${match.correlation}`);
      assert.ok(Math.abs(match.lag) <= 48, `in time (${match.lag} samples)`);
      if (!limited) assert.ok(Math.abs(match.gainDb - level.gainDb) < 0.5, `one gain of ${level.gainDb} dB (measured ${match.gainDb.toFixed(2)})`);
    });
  }

  test("segments are trimmed to their slices and joined with hard cuts under the read, copied as AAC", async () => {
    const directory = await scratch();
    const segments = [];
    for (const [index, seconds] of [2.5, 2.0].entries()) {
      const path = join(directory, `segment-${index}.mp4`);
      await run(ffmpegPath(), ["-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", `testsrc=size=180x320:rate=24:duration=${seconds}`, "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path]);
      segments.push(path);
    }
    const read = await speechFixture(join(directory, "read.wav"), [1.5, 1.6], [0.4], 0.1);
    await levelRead(read.path, join(directory, "read.m4a"));
    // The second segment came back shorter than its slice: its last frame is held.
    const joined = await joinCuts({ segments: [{ path: segments[0], frames: 46 }, { path: segments[1], frames: 60 }], sound: join(directory, "read.m4a"), width: 180, height: 320, fps: 24, out: join(directory, "out.mp4") });
    assert.equal(joined.info.frames, 106);
    assert.deepEqual(joined.cuts, [1.917]);
    assert.equal(joined.audioCodec, "aac");
  });
});

/** A project with a character, a three-line Ad, and an approved still on beat 1; mocks only, no key. */
async function studio(lines: BeatInput[], options: { voice?: boolean } = {}) {
  const { store, cleanup } = tempStore();
  cleanups.push(cleanup);
  const now = clock();
  const tools: ToolContext = { store, now, newId: randomUUID, generation: { ...createGenerationContext(store, { workflowsDir }), allowanceUsd: () => 5, sleep: async () => undefined } };
  const project = seedProject(store, now);
  async function ok<T = GenerationProposal>(name: string, input: unknown): Promise<T> {
    const result = await callTool(tools, name, input);
    if (!result.ok) assert.fail(`${name} failed: ${result.failure.code} ${result.failure.message}`);
    return result.output as T;
  }
  const { character } = await ok<{ character: { id: string } }>("save_character_bible", { projectId: project.id, bible: averyBible() });
  // A hosted voice, so the mock voice reads in it with no voice sample.
  if (options.voice !== false) await ok("set_character_voice", { characterId: character.id, voice: SARAH });
  const { script } = await ok<{ script: { id: string } }>("save_script", { projectId: project.id, title: "Cold all day", beats: lines });
  const contentId = (await ok<{ id: string }>("plan_shots", { projectId: project.id, scriptId: script.id })).id;
  const still = await generateAssets(store, now, { projectId: project.id, target: { kind: "shot", contentId, beatIndex: 1, slot: "still" } });
  await ok("approve", { kind: "still", contentId, beatIndex: 1, assetId: still.assetIds[0] });
  const submit = async (proposal: GenerationProposal) => {
    const results = (await ok<{ results: { outcome: string; assetIds: string[]; message: string | null }[] }>("submit_proposal", { proposal, wait: true, confirmUnquoted: true })).results;
    for (const entry of results) assert.equal(entry.outcome, "completed", JSON.stringify(entry));
    return results.flatMap((entry) => entry.assetIds);
  };
  const summary = async () => (await ok<{ summaries: PieceSummary[] }>("get_project_state", { projectId: project.id })).summaries.find((entry) => entry.contentId === contentId)!;
  return { store, tools, project, character, contentId, ok, submit, summary, now };
}

const THREE: BeatInput[] = [
  { type: "talking", purpose: "hook", spokenLine: "It was still cold at five in the morning.", visual: "Avery holds the bottle up.", setting: "a kitchen", durationSeconds: 4 },
  { type: "broll", purpose: "proof", spokenLine: "And it fits the cup holder in my car.", visual: "The bottle in a cup holder.", setting: "a car", durationSeconds: 4 },
  { type: "talking", purpose: "cta", spokenLine: "Grab one before the weekend sale ends tonight.", visual: "Avery smiles at the camera.", setting: "a kitchen", durationSeconds: 4 },
];

describe("generate_take from an approved read", () => {
  test("a speech to video recording cut at the read's pauses, the read as its AAC sound at the export's level", async () => {
    const s = await studio(THREE);
    // Before a read is approved, the recording says it carries the video model's own voice.
    const without = await s.ok("generate_take", { contentId: s.contentId, recipeId: "mock-image-to-video" });
    assert.equal(without.capability, "image_to_video");
    assert.match(without.estimate.note, /This recording will carry the video model's own voice, not Sarah, Avery Lane's voice\. For one voice from the first line to the last, make the read first/);
    const [readId] = await s.submit(await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, read: true, recipeId: "mock-text-to-speech" }));
    assert.match((await s.ok("generate_take", { contentId: s.contentId, recipeId: "mock-image-to-video" })).estimate.note, /approve one of the reads/);
    await s.ok("approve", { kind: "read", contentId: s.contentId, assetId: readId });
    const read = s.store.assets.getRequired(readId);
    const readPath = resolveMediaPath(s.store.dataDir, read.relativePath);
    const { readSeconds, pauses } = await readPauses(readPath);
    // Three lines, 9, 9, and 8 words at the mock's 2.5 words a second, with half a second between: about 11.4 s.
    assert.equal(pauses.length, 2);
    assert.ok(readSeconds > 10 && readSeconds < 12, `${readSeconds} s`);

    const proposal = await s.ok("generate_take", { contentId: s.contentId });
    assert.equal(proposal.capability, "speech_to_video");
    assert.equal(proposal.recipeId, "mock-speech-to-video", "without a Comfy key LTX and Wan cannot run, so the mock is the capability default here");
    assert.deepEqual(proposal.references, [{ role: "image1", assetId: (s.store.content.getRequired(s.contentId).shots[0].still as { assetId: string }).assetId }, { role: "voice", assetId: readId }]);
    assert.equal(proposal.durationSeconds, Math.round(readSeconds * 1000) / 1000);
    assert.match(proposal.estimate.note, /^Recording from the approved read: 3 segments, cut in the read's pauses at [\d.]+ s, [\d.]+ s\. Each segment starts from the last frame of the one before, and they are joined with hard cuts\. The read is the sound, encoded once to AAC/);
    assert.equal((proposal.prompt.match(/\[Segment \d of 3/g) ?? []).length, 3);
    assert.doesNotMatch(proposal.prompt, /cold at five/, "the speech prompt never quotes the words; the model follows the sound");

    const [takeId] = await s.submit(proposal);
    const chain = s.store.chains.listByProject(s.project.id).find((entry) => entry.outputAssetId === takeId)!;
    assert.equal(chain.join, "cut");
    assert.equal(chain.overlapSeconds, 0);
    assert.equal(chain.spine?.assetId, readId);
    assert.equal(chain.segments.length, 3);
    for (const segment of chain.segments.slice(1)) assert.ok(segment.startFrame, `segment ${segment.index} starts from the frame before`);
    for (const segment of chain.segments) assert.ok(segment.durationSeconds <= 5 + 1e-9, "each within the mock's 5 s");
    // Every cut falls in a silence of the read.
    let elapsed = 0;
    for (const segment of chain.segments.slice(0, -1)) {
      elapsed += segment.durationSeconds;
      assert.ok(pauses.some((pause) => elapsed > pause.start && elapsed < pause.end), `the cut at ${elapsed.toFixed(3)} s is in a pause`);
    }
    const take = s.store.assets.getRequired(takeId);
    const takePath = resolveMediaPath(s.store.dataDir, take.relativePath);
    assert.equal(await audioCodecOf(takePath), "aac");
    assert.equal(take.video?.frameCount, Math.ceil(readSeconds * 24 - 1e-6));
    const loudness = await measureLoudness(takePath);
    assert.ok(Math.abs(loudness.integrated - READ_LOUDNESS) <= 1, `${loudness.integrated} LUFS`);
    assert.ok(loudness.truePeak <= READ_TRUE_PEAK + 0.05, `${loudness.truePeak} dBTP`);
    const match = bestMatch(await pcm(readPath), await pcm(takePath));
    assert.ok(match.correlation >= 0.99, `the recording's sound is the read (correlation ${match.correlation})`);
    assert.ok(Math.abs(match.lag) <= 48, `in time with the picture (${match.lag} samples)`);
    assert.match(take.provenance.source === "generated" ? take.provenance.prompt : "", /Recording from the approved read: 3 segments, cut at [\d.]+ s, [\d.]+ s and joined with hard cuts\. Its sound is the read, encoded once to AAC: one gain of [+-][\d.]+ dB for the whole read/);
    assert.ok(!chain.seams.some((seam) => seam.issues.includes("audio_gap")), "a pause at a cut is not reported as a gap");

    // The project view carries what the recording panel needs.
    await s.ok("approve", { kind: "take", contentId: s.contentId, assetId: takeId });
    const view = (await s.summary()).recording!;
    assert.deepEqual(view.read, { state: "approved", assetId: readId, candidateIds: [readId], staleBeats: [], voice: SARAH });
    assert.deepEqual(view.take, { state: "approved", assetId: takeId, fromRead: true, readAssetId: readId, readVoice: SARAH });
    assert.deepEqual(view.voice, SARAH);
  });

  test("a read within one run is one segment; a read with no pause in reach is cut at the limit, and the card says so", async () => {
    const short = await studio([{ type: "talking", purpose: "hook", spokenLine: "Cold at five, still.", visual: "Avery holds the bottle.", setting: "a kitchen", durationSeconds: 3 }]);
    const [readId] = await short.submit(await short.ok("generate_voice_over", { projectId: short.project.id, contentId: short.contentId, read: true, recipeId: "mock-text-to-speech" }));
    await short.ok("approve", { kind: "read", contentId: short.contentId, assetId: readId });
    const one = await short.ok("generate_take", { contentId: short.contentId });
    assert.match(one.estimate.note, /^Recording from the approved read: One run of [\d.]+ s, within the model's 5 s, so nothing is cut\. The read is the sound/);
    const [takeId] = await short.submit(one);
    const chain = short.store.chains.listByProject(short.project.id).find((entry) => entry.outputAssetId === takeId)!;
    assert.equal(chain.segments.length, 1);
    assert.equal(await audioCodecOf(resolveMediaPath(short.store.dataDir, short.store.assets.getRequired(takeId).relativePath)), "aac");

    const long = await studio([{ type: "talking", purpose: "hook", spokenLine: "It was still cold at five in the morning and it stayed cold all day long", visual: "Avery holds the bottle.", setting: "a kitchen", durationSeconds: 6 }]);
    const [longRead] = await long.submit(await long.ok("generate_voice_over", { projectId: long.project.id, contentId: long.contentId, read: true, recipeId: "mock-text-to-speech" }));
    await long.ok("approve", { kind: "read", contentId: long.contentId, assetId: longRead });
    const forced = await long.ok("generate_take", { contentId: long.contentId });
    assert.match(forced.estimate.note, /Recording from the approved read: 2 segments, cut at [\d.]+ s\. The cut at [\d.]+ s is mid-sound: no pause falls within the run of up to 5 s that ends there\./);
  });

  test("without an approved read the recording is made as before, and with no hosted voice nothing is said about one", async () => {
    const s = await studio(THREE, { voice: false });
    const proposal = await s.ok("generate_take", { contentId: s.contentId, recipeId: "mock-image-to-video" });
    assert.equal(proposal.capability, "image_to_video");
    assert.deepEqual(proposal.references.map((reference) => reference.role), ["image1"]);
    assert.equal(proposal.durationSeconds, 12);
    assert.match(proposal.estimate.note, /^Chained recording: 3 segments/);
    assert.doesNotMatch(proposal.estimate.note, /video model's own voice/);
    const [takeId] = await s.submit(proposal);
    const chain = s.store.chains.listByProject(s.project.id).find((entry) => entry.outputAssetId === takeId)!;
    assert.equal(chain.join, undefined, "the crossfade path, stored as before");
    const stored = s.store.database.prepare("SELECT data FROM chains WHERE id = ?").get(chain.id) as { data: string };
    assert.equal(JSON.parse(stored.data).join, undefined);
    await s.ok("approve", { kind: "take", contentId: s.contentId, assetId: takeId });
    const view = (await s.summary()).recording!;
    assert.deepEqual(view.take, { state: "approved", assetId: takeId, fromRead: false, readAssetId: null, readVoice: null });
    assert.equal(view.read.state, "empty");
    assert.equal(view.voice, null);
  });

  test("a recording card made before a line changed is refused at submit, with nothing spent", async () => {
    const s = await studio(THREE);
    const [readId] = await s.submit(await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, read: true, recipeId: "mock-text-to-speech" }));
    await s.ok("approve", { kind: "read", contentId: s.contentId, assetId: readId });
    const card = await s.ok("generate_take", { contentId: s.contentId });
    const script = s.store.scripts.getRequired(s.store.content.getRequired(s.contentId).scriptId);
    await s.ok("save_script", { projectId: s.project.id, scriptId: script.id, baseVersion: script.version, title: script.title, beats: THREE.map((beat, index) => (index === 1 ? { ...beat, spokenLine: "And it fits every cup holder I own." } : beat)) });
    const jobs = s.store.jobs.listByProject(s.project.id).length;
    const result = await callTool(s.tools, "submit_proposal", { proposal: card, wait: true });
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.failure.message, /before beat 2 changed, so it no longer matches the script/);
    assert.equal(s.store.jobs.listByProject(s.project.id).length, jobs);
    assert.equal(s.store.chains.listByProject(s.project.id).length, 0);
  });

  test("the read recording's purpose default is LTX 2.5 audio to video, after a recipe named and the project's preference", async () => {
    const s = await studio(THREE);
    const [readId] = await s.submit(await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, read: true, recipeId: "mock-text-to-speech" }));
    await s.ok("approve", { kind: "read", contentId: s.contentId, assetId: readId });
    // Without a Comfy key LTX is passed over; naming it says why.
    const named = await callTool(s.tools, "generate_take", { contentId: s.contentId, recipeId: "ltx-2.5-a2v" });
    assert.equal(named.ok, false);
    assert.match(named.ok ? "" : named.failure.message, /LTX 2\.5 audio to video/);
    // With a Comfy key it is the default, before Wan S2V (the capability default); verified December 22, 2026 (B41), so the card no longer says it is untried.
    writeSecrets(s.store.dataDir, { comfyApiKey: "comfy-placeholder-key-not-real" });
    const keyed: ToolContext = { ...s.tools, generation: { ...createGenerationContext(s.store, { workflowsDir }), allowanceUsd: () => 5 } };
    const result = await callTool(keyed, "generate_take", { contentId: s.contentId });
    assert.ok(result.ok, result.ok ? "" : result.failure.message);
    const ltx = result.output as GenerationProposal;
    assert.equal(ltx.recipeId, "ltx-2.5-a2v");
    assert.doesNotMatch(ltx.estimate.note, /Not verified on a real account yet\./);
    assert.match(ltx.estimate.note, /^Recording from the approved read: /);
    assert.match(ltx.estimate.note, /Recording from the approved read: 3 segments, cut in the read's pauses/);
    // A segment of LTX is at most 5.04 s (121 frames at 24 fps).
    assert.ok((ltx.prompt.match(/\[Segment \d of 3, [\d.]+ to [\d.]+ s\]/g) ?? []).length === 3);
    await s.ok("set_recipe_preference", { projectId: s.project.id, capability: "speech_to_video", recipeId: "mock-speech-to-video" });
    assert.equal((await s.ok("generate_take", { contentId: s.contentId })).recipeId, "mock-speech-to-video");
    const preferred = await callTool(keyed, "generate_take", { contentId: s.contentId });
    assert.equal(preferred.ok && (preferred.output as GenerationProposal).recipeId, "mock-speech-to-video", "the project's preference comes first");
    const piece = s.store.content.getRequired(s.contentId) as ContentPiece;
    assert.equal(piece.read.state, "approved");
  });
});

describe("a recording in the video model's own voice while a read is approved (A42)", () => {
  async function withRead() {
    const s = await studio(THREE);
    const [readId] = await s.submit(await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, read: true, recipeId: "mock-text-to-speech" }));
    await s.ok("approve", { kind: "read", contentId: s.contentId, assetId: readId });
    return { ...s, readId };
  }

  test("an image to video model chosen for the run makes the recording as before, says it does not use the read, and the read stays approved", async () => {
    const s = await withRead();
    const proposal = await s.ok("generate_take", { contentId: s.contentId, recipeId: "mock-image-to-video" });
    assert.equal(proposal.capability, "image_to_video");
    assert.equal(proposal.recipeId, "mock-image-to-video");
    assert.deepEqual(proposal.references.map((reference) => reference.role), ["image1"], "the read is not a reference");
    assert.equal(proposal.durationSeconds, 12, "as long as the beats, not the read");
    assert.equal(
      OWN_VOICE_LEAD,
      "This recording will carry the video model's own voice and will not use the approved read. The read stays approved: to make the recording from it, propose the recording again without choosing a model.",
    );
    assert.ok(proposal.estimate.note.startsWith(OWN_VOICE_LEAD), proposal.estimate.note);
    assert.match(proposal.estimate.note, /Chained recording: 3 segments/);
    assert.doesNotMatch(proposal.estimate.note, /Recording from the approved read|make the read first|approve one of the reads/);

    const [takeId] = await s.submit(proposal);
    const chain = s.store.chains.listByProject(s.project.id).find((entry) => entry.outputAssetId === takeId)!;
    assert.equal(chain.join, undefined, "the crossfade path, as before reads");
    assert.equal(chain.spine, null);
    await s.ok("approve", { kind: "take", contentId: s.contentId, assetId: takeId });
    const view = (await s.summary()).recording!;
    assert.deepEqual(view.take, { state: "approved", assetId: takeId, fromRead: false, readAssetId: null, readVoice: null });
    assert.equal(view.read.state, "approved");
    assert.equal(view.read.assetId, s.readId, "the read stays approved");
    assert.equal(s.store.content.getRequired(s.contentId).read.state, "approved");
    assert.equal(s.store.assets.getRequired(s.readId).state.state, "active");

    // Leaving the model out makes the recording from the read again, exactly as in A41.
    const again = await s.ok("generate_take", { contentId: s.contentId });
    assert.equal(again.capability, "speech_to_video");
    assert.deepEqual(again.references.map((reference) => reference.role), ["image1", "voice"]);
    assert.ok(!again.estimate.note.includes(OWN_VOICE_LEAD));
  });

  test("only the per-run choice does it: a project preference or Settings default for image to video does not, nor a speech to video model", async () => {
    const s = await withRead();
    await s.ok("set_recipe_preference", { projectId: s.project.id, capability: "image_to_video", recipeId: "mock-image-to-video" });
    s.store.workspace.update({ defaultRecipes: { image_to_video: "mock-image-to-video" } }, s.now());
    const preferred = await s.ok("generate_take", { contentId: s.contentId });
    assert.equal(preferred.capability, "speech_to_video");
    assert.deepEqual(preferred.references.map((reference) => reference.role), ["image1", "voice"]);
    assert.match(preferred.estimate.note, /^Recording from the approved read:/);
    assert.ok(!preferred.estimate.note.includes(OWN_VOICE_LEAD));
    const named = await s.ok("generate_take", { contentId: s.contentId, recipeId: "mock-speech-to-video" });
    assert.equal(named.capability, "speech_to_video");
    assert.ok(!named.estimate.note.includes(OWN_VOICE_LEAD));
  });
});

describe("a recording made from a read on a model that takes a seed (A42)", () => {
  /**
   * The studio with a Comfy key, so LTX 2.5 audio to video (a workflow with a seed slot, the read
   * recording's default) is picked, run by a mock that makes real MP4 segments. `black` fails the
   * first retrieve with the black-output error the real executors raise; `priceUsd` quotes each
   * segment; `hold` keeps segment 1 running. Nothing reaches a provider.
   */
  async function seeded(options: { black?: boolean; priceUsd?: number; allowanceUsd?: number; hold?: boolean } = {}) {
    const s = await studio(THREE);
    const [readId] = await s.submit(await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, read: true, recipeId: "mock-text-to-speech" }));
    await s.ok("approve", { kind: "read", contentId: s.contentId, assetId: readId });
    writeSecrets(s.store.dataDir, { comfyApiKey: "comfy-placeholder-key-not-real" });
    const keyed = createGenerationContext(s.store, { workflowsDir });
    const mockRecipe = MOCK_RECIPES.find((recipe) => recipe.id === "mock-speech-to-video") as Recipe;
    const inner = new MockExecutor({ jobs: s.store.jobs, video: "mp4", now: s.now });
    const retrieved: string[] = [];
    const held = new Set<string>();
    const ltx: Executor = {
      kind: "workflow",
      estimate: async () =>
        options.priceUsd ? { kind: "quoted", usd: options.priceUsd, credits: Math.round(options.priceUsd * 210), source: "live", note: "Simulated price." } : { kind: "free", note: "Simulated, free." },
      submit: (job) => inner.submit({ ...job, request: { ...job.request, recipe: mockRecipe } }),
      poll: async (jobId) => {
        const job = s.store.jobs.getRequired(jobId);
        if (options.hold && held.has(job.requestId)) return { kind: "pending", job, retryAfterMs: 1000, queuePosition: null };
        return inner.poll(jobId);
      },
      retrieve: async (jobId, destination) => {
        const job = s.store.jobs.getRequired(jobId);
        retrieved.push(job.requestId);
        if (options.black && retrieved.length === 1 && job.status === "retrieving") {
          const error = jobError("provider", EMPTY_OUTPUT_MESSAGE, true, EMPTY_OUTPUT_CODE);
          return { kind: "failed", job: failJob(s.store.jobs, job, error, s.now(), EMPTY_OUTPUT_NOTICE), error };
        }
        return inner.retrieve(jobId, destination);
      },
      cancel: (jobId) => inner.cancel(jobId),
    };
    const executors: ExecutorSet = { ...keyed.executors, forRecipe: (recipe) => ((recipe as { id?: string }).id === "ltx-2.5-a2v" ? ltx : keyed.executors.forRecipe(recipe)) };
    // A loop asleep when the test ends stops with it, as when the app stops.
    const sleepers: (() => void)[] = [];
    cleanups.push(() => sleepers.splice(0).forEach((stop) => stop()));
    const sleep = options.hold ? () => new Promise<void>((_, reject) => sleepers.push(() => reject(new Error("The process stopped.")))) : async () => undefined;
    const tools: ToolContext = { ...s.tools, generation: { ...keyed, executors, allowanceUsd: () => options.allowanceUsd ?? 5, sleep } };
    const proposal = (await callTool(tools, "generate_take", { contentId: s.contentId })) as { ok: true; output: GenerationProposal };
    assert.ok(proposal.ok);
    assert.equal(proposal.output.recipeId, "ltx-2.5-a2v");
    assert.equal(proposal.output.capability, "speech_to_video");
    return { ...s, tools, readId, proposal: proposal.output, retrieved, held };
  }

  test("a black segment is retried once with a new seed on the same slice of the read, and the chain goes on from the retry", async () => {
    const s = await seeded({ black: true });
    const submitted = await callTool(s.tools, "submit_proposal", { proposal: s.proposal, wait: true, confirmUnquoted: true });
    assert.ok(submitted.ok, submitted.ok ? "" : submitted.failure.message);
    const [result] = (submitted.output as { results: { outcome: string; assetIds: string[]; message: string | null }[] }).results;
    assert.equal(result.outcome, "completed", result.message ?? "");
    const chain = s.store.chains.listByProject(s.project.id).find((entry) => entry.outputAssetId === result.assetIds[0])!;
    assert.equal(chain.status, "completed");
    assert.equal(chain.join, "cut");
    assert.equal(chain.segments.length, 3);
    const first = chain.segments[0];
    const black = s.store.jobs.getByRequest(first.requestId)!;
    assert.equal(black.status, "failed");
    assert.equal(black.status === "failed" && black.error.providerCode, EMPTY_OUTPUT_CODE);
    const retry = s.store.jobs.getRequired(first.jobId!);
    assert.notEqual(retry.id, black.id);
    assert.equal(retry.requestId, retryRequestId(first.requestId), "segment 1 now points at the one automatic retry");
    assert.equal(retry.status, "completed");
    assert.match(retry.notice ?? "", new RegExp(`Automatic retry with a new seed after job ${black.id} returned a black or empty output\\.`));
    assert.notEqual(retry.request.input.seed, black.request.input.seed, "a new seed");
    assert.equal(retry.request.input.audio, black.request.input.audio, "the same slice of the read");
    assert.equal(retry.request.input.durationSeconds, black.request.input.durationSeconds);
    assert.equal(first.assetId, retry.outputs[0]);
    assert.ok(chain.segments[1].startFrame, "segment 2 starts from the retry's kept frame");
    // Exactly one retry: one black retrieve, then one per segment.
    assert.equal(s.retrieved.length, 4);
    assert.equal(s.store.jobs.listByProject(s.project.id).filter((job) => job.capability === "speech_to_video").length, 4);
    // The recording is still the read's: AAC, and the project view says it was made from it.
    const take = s.store.assets.getRequired(result.assetIds[0]);
    assert.equal(await audioCodecOf(resolveMediaPath(s.store.dataDir, take.relativePath)), "aac");
    await s.ok("approve", { kind: "take", contentId: s.contentId, assetId: take.id });
    assert.deepEqual((await s.summary()).recording!.take, { state: "approved", assetId: take.id, fromRead: true, readAssetId: s.readId, readVoice: SARAH });
  });

  test("the whole recording is reserved before segment 1: one that does not fit starts nothing", async () => {
    const s = await seeded({ priceUsd: 1, allowanceUsd: 2.5 });
    assert.equal(s.proposal.estimate.usd, 3, "three segments at $1 each, priced as a whole");
    assert.match(s.proposal.estimate.note, /The whole recording is reserved before segment 1 starts\./);
    const submitted = await callTool(s.tools, "submit_proposal", { proposal: s.proposal, wait: true, confirmUnquoted: true });
    assert.ok(submitted.ok, submitted.ok ? "" : submitted.failure.message);
    const [result] = (submitted.output as { results: { outcome: string; message: string | null; budget: unknown }[] }).results;
    assert.equal(result.outcome, "blocked");
    assert.match(result.message ?? "", /The whole recording is reserved before segment 1 runs\./);
    assert.ok(result.budget, "the extend dialog gets the crossing");
    assert.equal(s.store.chains.listByProject(s.project.id).length, 0);
    assert.equal(s.store.jobs.listByProject(s.project.id).filter((job) => job.capability === "speech_to_video").length, 0, "segment 1 never ran");
    assert.deepEqual(s.retrieved, []);
  });

  test("the whole recording is reserved before segment 1: while segment 1 runs, the segments not admitted yet are held", async () => {
    const s = await seeded({ priceUsd: 1, allowanceUsd: 10, hold: true });
    const firstSegment = () => s.store.chains.listByProject(s.project.id)[0]?.segments[0].requestId;
    s.held.has = (requestId: string) => requestId === firstSegment();
    const started = await callTool(s.tools, "submit_proposal", { proposal: s.proposal, confirmUnquoted: true });
    assert.ok(started.ok, started.ok ? "" : started.failure.message);
    const [result] = (started.output as { results: { outcome: string; reserveUsd: number | null }[] }).results;
    assert.equal(result.outcome, "started");
    assert.equal(result.reserveUsd, 3);
    const chain = s.store.chains.listByProject(s.project.id)[0];
    assert.equal(chain.join, "cut");
    assert.deepEqual(chain.segments.map((segment) => segment.reserveUsd), [1, 1, 1]);
    assert.ok(chain.segments[0].jobId && !chain.segments[1].jobId && !chain.segments[2].jobId, "only segment 1 is running");
    assert.equal(currentSpendPolicy(runDeps(s.tools)).reservedUsd, 3, "segment 1's job reserves $1 and segments 2 and 3 hold $2");
  });
});

describe("A44: the run cap is part of the cut search, and a read within the recipe's frames is one run (pure)", () => {
  const ltx = { fps: 24, maxSeconds: 5.04 };
  /** A 0.3 s pause centred every `step` seconds, short of the read's last half second. */
  const every = (seconds: number, step: number): ReadPause[] => {
    const pauses: ReadPause[] = [];
    for (let at = step; at < seconds - 0.5; at += step) pauses.push({ start: at - 0.15, end: at + 0.15 });
    return pauses;
  };

  for (const maxFrames of [undefined, 121]) {
    test(`a 59.9 s read with a pause every 2 s fits in 13 runs, in pauses where it can (${maxFrames ?? 120} frames a run)`, () => {
      const result = planReadCuts({ readSeconds: 59.9, pauses: every(59.9, 2), ...ltx, maxFrames });
      assert.ok(result.ok, result.ok ? "" : result.reason);
      const { plan } = result;
      assert.equal(plan.segments.length, 13, "within the cap, never refused while a plan fits");
      for (const segment of plan.segments) assert.ok(segment.frames <= (maxFrames ?? 120) && segment.frames >= 24, `segment ${segment.index}: ${segment.frames} frames`);
      assert.equal(plan.segments.reduce((sum, segment) => sum + segment.frames, 0), plan.totalFrames);
      // Cutting only in pauses (every 4 s) would take 15 runs; four cuts inside speech is the fewest that fits.
      const limits = plan.cuts.filter((cut) => cut.kind === "speech");
      assert.equal(limits.length, 4);
      assert.ok(limits.every((cut) => cut.reason === "plan"));
      for (const cut of plan.cuts.filter((entry) => entry.kind === "pause")) assert.ok(cut.pause && cut.seconds > cut.pause.start && cut.seconds < cut.pause.end);
      const card = describeReadCuts(plan, 5.04);
      assert.match(card, /^13 segments, cut at /);
      const times = limits.map((cut) => `${cut.seconds.toFixed(2)} s`);
      const list = `${times.slice(0, -1).join(", ")}, and ${times[times.length - 1]}`.replaceAll(".", "\\.");
      assert.match(card, new RegExp(`The cuts at ${list} are mid-sound: a pause was within reach, but no plan through it has fewer cuts inside speech, or fewer runs, within the 13-run limit\\.$`));
    });
  }

  test("a 40 s read with a pause every 3 s fits, every cut in a pause", () => {
    const result = planReadCuts({ readSeconds: 40, pauses: every(40, 3), ...ltx, maxFrames: 121 });
    assert.ok(result.ok, result.ok ? "" : result.reason);
    assert.ok(result.plan.segments.length <= 13);
    assert.ok(result.plan.cuts.every((cut) => cut.kind === "pause"));
    assert.match(describeReadCuts(result.plan, 5.04), /^13 segments, cut in the read's pauses at /);
  });

  test("among plans that fit, cuts in pauses come first, then the fewest segments", () => {
    // 14 s with a pause every 2 s: three runs would need cuts at the limit; four runs cut only in pauses.
    const result = planReadCuts({ readSeconds: 14, pauses: every(14, 2), ...ltx, maxFrames: 121 });
    assert.ok(result.ok);
    assert.deepEqual(result.plan.cuts.map((cut) => cut.kind), ["pause", "pause", "pause"]);
    assert.equal(result.plan.segments.length, 4);
    // A read no plan within the cap can cover is still refused, naming the runs it needs.
    const long = planReadCuts({ readSeconds: 59, pauses: every(59, 2), fps: 24, maxSeconds: 4 });
    assert.equal(long.ok, false);
    assert.match(!long.ok ? long.reason : "", /needs 15 runs of at most 4 s; a recording is at most 13 runs\./);
  });

  test("a read within the recipe's frames is one run at the boundary: 5.00 s, 5.04 s, and 10.08 s on 121 frames", async () => {
    const ltxRecipe = (await defaultRecipes(workflowsDir)).find((recipe) => recipe.id === "ltx-2.5-a2v")!;
    assert.equal(recipeMaxFrames(ltxRecipe), 121, "LTX 2.5 audio to video makes 121 frames a run");
    const frames = (readSeconds: number) => {
      const result = planReadCuts({ readSeconds, pauses: [], ...ltx, maxFrames: recipeMaxFrames(ltxRecipe) });
      assert.ok(result.ok);
      return result.plan.segments.map((segment) => segment.frames);
    };
    assert.deepEqual(frames(5), [120]);
    assert.deepEqual(frames(5.04), [121]);
    assert.deepEqual(frames(10.08), [121, 121]);
    // A 121-frame segment's length in milliseconds (5.042 s) still asks the workflow for 121 frames, not 129.
    assert.equal(coveringLength(Math.round((121 / 24) * 1000) / 1000, 24, "8n+1"), 121);
    assert.equal(coveringLength(Math.round((65 / 24) * 1000) / 1000, 24, "8n+1"), 65);
    assert.equal(coveringLength(5.05, 24, "8n+1"), 129, "past the frames is still past");
  });
});

describe("A44: cards made before a line changed, the voice of a recording's read, the read's limit, one voice id rule", () => {
  async function changeLine(s: Awaited<ReturnType<typeof studio>>) {
    const script = s.store.scripts.getRequired(s.store.content.getRequired(s.contentId).scriptId);
    await s.ok("save_script", { projectId: s.project.id, scriptId: script.id, baseVersion: script.version, title: script.title, beats: THREE.map((beat, index) => (index === 1 ? { ...beat, spokenLine: "And it fits every cup holder I own." } : beat)) });
  }

  test("a read card made before a line changed is refused at submit, before anything is reserved or sent", async () => {
    const s = await studio(THREE);
    const card = await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, read: true, recipeId: "mock-text-to-speech" });
    await changeLine(s);
    const jobs = s.store.jobs.listByProject(s.project.id).length;
    const result = await callTool(s.tools, "submit_proposal", { proposal: card, wait: true });
    assert.equal(result.ok, false);
    assert.equal(result.ok ? "" : result.failure.code, "conflict");
    assert.equal(
      result.ok ? "" : result.failure.message,
      "This read card was made for the lines as they were before beat 2 changed, so it no longer matches the script. Propose the read again (generate_voice_over with read true); nothing was spent on this card.",
    );
    assert.equal(s.store.jobs.listByProject(s.project.id).length, jobs, "no job, so nothing reserved or sent");
    assert.equal(currentSpendPolicy(runDeps(s.tools)).reservedUsd, 0);
    // A card made after the change submits.
    assert.equal((await s.submit(await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, read: true, recipeId: "mock-text-to-speech" }))).length, 1);
  });

  test("a recording card made without a read before a line changed is refused at submit too", async () => {
    const s = await studio(THREE, { voice: false });
    const card = await s.ok("generate_take", { contentId: s.contentId, recipeId: "mock-image-to-video" });
    await changeLine(s);
    // The line change withdrew beat 2's approvals, not beat 1's still the recording starts from.
    const jobs = s.store.jobs.listByProject(s.project.id).length;
    const result = await callTool(s.tools, "submit_proposal", { proposal: card, wait: true });
    assert.equal(result.ok, false);
    assert.equal(
      result.ok ? "" : result.failure.message,
      "This recording card was made for the lines as they were before beat 2 changed, so it no longer matches the script. Propose the recording again (generate_take); nothing was spent on this card.",
    );
    assert.equal(s.store.jobs.listByProject(s.project.id).length, jobs);
    assert.equal(s.store.chains.listByProject(s.project.id).length, 0);
  });

  test("the project view names the voice of the read an approved recording was made from, after a later read in another voice is approved", async () => {
    const s = await studio(THREE);
    const [readA] = await s.submit(await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, read: true, recipeId: "mock-text-to-speech" }));
    await s.ok("approve", { kind: "read", contentId: s.contentId, assetId: readA });
    const [takeId] = await s.submit(await s.ok("generate_take", { contentId: s.contentId }));
    await s.ok("approve", { kind: "take", contentId: s.contentId, assetId: takeId });
    await s.ok("set_character_voice", { characterId: s.character.id, voice: ADRIAN });
    const [readB] = await s.submit(await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, read: true, recipeId: "mock-text-to-speech" }));
    await s.ok("approve", { kind: "read", contentId: s.contentId, assetId: readB });
    const view = (await s.summary()).recording!;
    assert.deepEqual(view.take, { state: "approved", assetId: takeId, fromRead: true, readAssetId: readA, readVoice: SARAH });
    assert.equal(view.read.assetId, readB);
    assert.deepEqual(view.read.voice, ADRIAN);
    assert.deepEqual(view.voice, ADRIAN);
  });

  test("the read's card says the recording's limit with the script's planned length", async () => {
    const s = await studio(THREE);
    assert.equal(readLimitNote(12), "A recording made from a read is at most 60 s; this script is planned at 12 s, and the read can run longer with its pauses between lines.");
    const hosted = await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, read: true, recipeId: "mock-text-to-speech" });
    assert.ok(hosted.estimate.note.includes(readLimitNote(12)), hosted.estimate.note);
    // A single line's card says nothing about it.
    const line = await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, beatIndex: 2, recipeId: "mock-text-to-speech" });
    assert.ok(!line.estimate.note.includes("at most 60 s"));
  });

  test("one rule for a voice id's length: the character's voice, the Router body, and the recipe options use the same schema", async () => {
    assert.equal(ProviderVoiceIdSchema, VoiceIdSchema);
    assert.equal(MAX_VOICE_ID_LENGTH, 64);
    assert.ok(VoiceIdSchema.safeParse("a".repeat(64)).success);
    assert.ok(!VoiceIdSchema.safeParse("a".repeat(65)).success);
    assert.equal(VoiceIdSchema.parse("  933563129e564b19a115bedd57b7406a "), SARAH.id);
    const s = await studio(THREE, { voice: false });
    const long = "a".repeat(65);
    assert.equal((await callTool(s.tools, "set_character_voice", { characterId: s.character.id, voice: { ...SARAH, id: long } })).ok, false);
    assert.equal((await callTool(s.tools, "recipe_options", { projectId: s.project.id, capability: "text_to_speech", voiceId: long })).ok, false);
    assert.ok((await callTool(s.tools, "recipe_options", { projectId: s.project.id, capability: "text_to_speech", voiceId: "a".repeat(64) })).ok);
  });
});

describe("A46: a cut inside speech falls wherever a shorter run allows, and the card says what is true (pure)", () => {
  const ltx = { fps: 24, maxSeconds: 5.04, maxFrames: 121 };

  /** The reviewer's invariants for any plan. */
  function holds(plan: ReadCutPlan, pauses: readonly ReadPause[], maxFrames: number, label: string): void {
    assert.equal(plan.segments.reduce((sum, segment) => sum + segment.frames, 0), plan.totalFrames, `${label}: frames sum to the total`);
    assert.ok(plan.segments.length <= 13, `${label}: within 13 runs`);
    for (const segment of plan.segments) {
      assert.ok(segment.frames <= maxFrames, `${label}: run ${segment.index} is ${segment.frames} frames, over ${maxFrames}`);
      if (plan.segments.length > 1) assert.ok(segment.frames >= plan.fps, `${label}: run ${segment.index} is ${segment.frames} frames, under a second`);
    }
    assert.equal(plan.cuts.length, plan.segments.length - 1);
    for (const cut of plan.cuts) {
      const inside = pauses.find((pause) => cut.seconds > pause.start && cut.seconds < pause.end && pause.start > 0);
      if (cut.kind === "pause") assert.ok(cut.pause && cut.frame / plan.fps > cut.pause.start && cut.frame / plan.fps < cut.pause.end, `${label}: the pause cut at ${cut.seconds} s is inside its pause`);
      else assert.equal(inside, undefined, `${label}: the cut at ${cut.seconds} s is inside a pause, so it is not mid-sound`);
    }
  }

  test("(a) 265 frames with one pause: one cut inside speech, not two", () => {
    const pauses = [{ start: 5.85, end: 6.15 }];
    const result = planReadCuts({ readSeconds: 265 / 24, pauses, ...ltx });
    assert.ok(result.ok);
    holds(result.plan, pauses, 121, "265 frames");
    assert.deepEqual(result.plan.segments.map((segment) => segment.frames), [120, 24, 121]);
    assert.deepEqual(result.plan.cuts.map((cut) => [cut.kind, cut.frame, cut.reason]), [["speech", 120, "no_pause"], ["pause", 144, null]]);
    assert.equal(describeReadCuts(result.plan, 5.04), "3 segments, cut at 5.00 s, 6.00 s. The cut at 5.00 s is mid-sound: no pause falls within the run of up to 5.04 s that ends there.");
  });

  test("(b) a cut at the limit inside a pause is a pause cut, and the card does not call it mid-sound", () => {
    const pauses = [{ start: 5.0, end: 5.3 }];
    const result = planReadCuts({ readSeconds: 6.5, pauses, ...ltx });
    assert.ok(result.ok);
    holds(result.plan, pauses, 121, "6.5 s");
    assert.deepEqual(result.plan.segments.map((segment) => segment.frames), [121, 35]);
    assert.deepEqual(result.plan.cuts.map((cut) => [cut.kind, cut.frame]), [["pause", 121]]);
    assert.equal(describeReadCuts(result.plan, 5.04), "2 segments, cut in the read's pauses at 5.04 s.");
  });

  test("a pause within the run that only a run under a second could use is said so", () => {
    // 5.4 s, one pause at 4.5 to 4.6 s: a cut there would leave under a second after it.
    const pauses = [{ start: 4.5, end: 4.6 }];
    const result = planReadCuts({ readSeconds: 5.4, pauses, ...ltx });
    assert.ok(result.ok);
    holds(result.plan, pauses, 121, "5.4 s");
    assert.deepEqual(result.plan.cuts.map((cut) => [cut.kind, cut.reason]), [["speech", "too_short"]]);
    assert.match(describeReadCuts(result.plan, 5.04), /The cut at [\d.]+ s is mid-sound: the only pause within the run that ends there would leave a run shorter than a second\.$/);
  });

  test("the invariants hold over many reads, pauses, and frame limits", () => {
    let seed = 7;
    const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let round = 0; round < 150; round++) {
      const readSeconds = 1 + random() * 58;
      const pauses: ReadPause[] = [];
      for (let at = 0.3 + random() * 2; at < readSeconds; at += 0.4 + random() * 4) pauses.push({ start: at, end: Math.min(readSeconds, at + 0.08 + random() * 0.6) });
      for (const [fps, maxSeconds, maxFrames] of [[24, 5.04, 121], [24, 5, undefined], [16, 4.8125, 77]] as const) {
        const result = planReadCuts({ readSeconds, pauses, fps, maxSeconds, maxFrames });
        const limit = maxFrames ?? Math.floor(maxSeconds * fps + 1e-6);
        if (!result.ok) {
          assert.ok(Math.ceil(Math.ceil(readSeconds * fps - 1e-6) / limit) > 13, `round ${round}: refused only past 13 runs (${result.reason})`);
          continue;
        }
        holds(result.plan, pauses, limit, `round ${round} at ${fps} fps`);
      }
    }
  });
});

describe("A45: a recording made for lines that changed is refused at approval", () => {
  async function changeLine(s: Awaited<ReturnType<typeof studio>>, line = "And it fits every cup holder I own.") {
    const script = s.store.scripts.getRequired(s.store.content.getRequired(s.contentId).scriptId);
    await s.ok("save_script", { projectId: s.project.id, scriptId: script.id, baseVersion: script.version, title: script.title, beats: THREE.map((beat, index) => (index === 1 ? { ...beat, spokenLine: line } : beat)) });
  }
  const STALE = "The recording says the lines as they were before beat 2 changed, so it no longer matches the script. Make a new recording (generate_take) and approve it.";

  test("a recording made without a read", async () => {
    const s = await studio(THREE, { voice: false });
    const [takeId] = await s.submit(await s.ok("generate_take", { contentId: s.contentId, recipeId: "mock-image-to-video" }));
    await s.ok("approve", { kind: "take", contentId: s.contentId, assetId: takeId });
    // A new visual keeps the lines, so the recording stays approvable.
    const script = s.store.scripts.getRequired(s.store.content.getRequired(s.contentId).scriptId);
    await s.ok("save_script", { projectId: s.project.id, scriptId: script.id, baseVersion: script.version, title: script.title, beats: THREE.map((beat, index) => (index === 1 ? { ...beat, visual: "The bottle on a desk." } : beat)) });
    await s.ok("approve", { kind: "take", contentId: s.contentId, assetId: takeId, archiveSiblings: false });
    await changeLine(s);
    assert.equal(s.store.content.getRequired(s.contentId).take.state, "open", "the line change withdrew the approval");
    const refused = await callTool(s.tools, "approve", { kind: "take", contentId: s.contentId, assetId: takeId });
    assert.equal(refused.ok, false);
    assert.equal(refused.ok ? "" : refused.failure.code, "conflict");
    assert.equal(refused.ok ? "" : refused.failure.message, STALE);
    assert.equal(s.store.content.getRequired(s.contentId).take.state, "open");
    // Changing the line back makes it the script's again.
    await changeLine(s, THREE[1].spokenLine);
    await s.ok("approve", { kind: "take", contentId: s.contentId, assetId: takeId });
  });

  test("a recording made from a read", async () => {
    const s = await studio(THREE);
    const [readId] = await s.submit(await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, read: true, recipeId: "mock-text-to-speech" }));
    await s.ok("approve", { kind: "read", contentId: s.contentId, assetId: readId });
    const [takeId] = await s.submit(await s.ok("generate_take", { contentId: s.contentId }));
    await changeLine(s);
    const refused = await callTool(s.tools, "approve", { kind: "take", contentId: s.contentId, assetId: takeId });
    assert.equal(refused.ok ? "" : refused.failure.message, STALE);
  });
});
