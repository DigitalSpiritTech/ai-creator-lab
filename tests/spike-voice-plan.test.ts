/**
 * The Fish voice consistency spike (`npm run spike:voice`, TASKS B40) offline: the plan and its
 * reservations, the cap by the balance, the 16-job limit, the order (the first clip alone, then a
 * look), resuming without paying twice, the Fish body against Router's saved schema, no voice
 * creation, the spike-only LTX 2.5 audio-to-video graph against Comfy Cloud's saved object_info, and
 * the pitch, pause, slice, and waveform measures on synthetic sound.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkAgainstSchema, requestBodySchema } from "@creator-lab/core/catalog";
import type { ApiGraph } from "../apps/creator/scripts/spike/compare-audio";
import { framesCovering, levelEnvelope, linePauses, lineSlices, loudnessSpread, medianPitch, pitchSpread, quietRuns, speechSpan, waveformMatch, yinPitchTrack } from "../apps/creator/scripts/spike/voice-measure";
import {
  A2V_NODES,
  ALL_LINES,
  CLIP_RESERVE_CREDITS,
  type CallRecord,
  LINES,
  type Ledger,
  MAX_JOBS,
  SPIKE_CAP_CREDITS,
  VOICE,
  admittedJobs,
  capDecision,
  creationMarkers,
  emptyLedger,
  environmentRefusal,
  jobsDecision,
  ltxA2vGraph,
  monthNotes,
  nextAction,
  objectInfoCheck,
  orderDecision,
  planCalls,
  readBody,
  readingsTable,
  selectCalls,
  spentByBalance,
} from "../apps/creator/scripts/spike/voice-plan";

const objectInfo = (JSON.parse(readFileSync("tests/fixtures/spike/object-info-voice.json", "utf8")) as { nodes: Record<string, unknown> }).nodes;
const workflow = (name: string) => JSON.parse(readFileSync(`packages/recipes/workflows/${name}.api.json`, "utf8")) as ApiGraph;

function record(id: string, patch: Partial<CallRecord> = {}): CallRecord {
  return { id, status: "done", idempotencyKey: `voice-test-${id}`, providerRef: null, creditsHeader: null, startedAt: 1, finishedAt: 2, outputs: [], message: null, sent: true, request: {}, ...patch };
}

function ledgerWith(records: CallRecord[], extra: Partial<Ledger> = {}): Ledger {
  return { ...emptyLedger("test"), calls: Object.fromEntries(records.map((entry) => [entry.id, entry])), ...extra };
}

const callOf = (id: string) => planCalls().find((call) => call.id === id)!;

test("the plan: three reads, two clips per lip path, a four-line read, four chain segments, three transcriptions", () => {
  const regular = selectCalls(planCalls(), undefined);
  assert.deepEqual(
    regular.map((call) => call.id),
    ["tts-line1", "tts-line2", "tts-line1-again", "ltx-line1", "ltx-line2", "wan-line1", "wan-line2", "tts-all", "chain-1", "chain-2", "chain-3", "chain-4", "stt-chain", "stt-ltx-line1", "stt-wan-line1"],
  );
  assert.ok(regular.length < MAX_JOBS, "one job is left for a corrected resubmission");
  for (const call of regular.filter((entry) => ["ltx", "wan", "chain"].includes(entry.kind))) assert.equal(call.reserveCredits, 21);
  assert.equal(CLIP_RESERVE_CREDITS, 21);
  for (const id of ["tts-line1", "tts-line2", "tts-line1-again"]) assert.equal(callOf(id).reserveCredits, 1);
  assert.deepEqual(callOf("chain-3").needs, ["tts-all", "chain-2"]);
  assert.deepEqual(callOf("wan-line2").needs, ["tts-line2"]);
  // The corrected resubmissions run only when named.
  assert.ok(!regular.some((call) => call.onRequest));
  assert.deepEqual(selectCalls(planCalls(), "ltx-line1-fix1").map((call) => call.id), ["ltx-line1-fix1"]);
  assert.throws(() => selectCalls(planCalls(), "ltx-line9"), /not in the plan: ltx-line9/);
});

test("the cap is measured by the balance and counts the next call's reservation", () => {
  assert.equal(SPIKE_CAP_CREDITS, 172);
  assert.deepEqual(capDecision(151, 21), { ok: true });
  const refused = capDecision(151.01, 21);
  assert.equal(refused.ok, false);
  assert.match(!refused.ok ? refused.reason : "", /over the cap of 172/);
  const ledger = ledgerWith([], { startBalance: 2800, readings: [{ at: 1, label: "invocation start", credits: 2800 }, { at: 2, label: "after tts-line1", credits: 2799.8 }, { at: 3, label: "after ltx-line1", credits: null }] });
  assert.equal(spentByBalance(ledger), 0.2, "the last reading that was read counts");
  assert.equal(spentByBalance(emptyLedger("x")), null);
  assert.match(readingsTable(ledger), /\| after tts-line1 \| 2799.80 \| 0.20 \|/);
});

test("at most 16 jobs, counting only calls that may have reached a provider", () => {
  assert.deepEqual(jobsDecision(15), { ok: true });
  assert.equal(jobsDecision(16).ok, false);
  const ledger = ledgerWith([record("tts-line1"), record("ltx-line1", { status: "failed", sent: false }), record("tts-line2", { status: "submitting" })]);
  assert.equal(admittedJobs(ledger), 2);
});

test("the order: the reads, then the first clip alone, and nothing else until it is accepted", () => {
  const empty = ledgerWith([]);
  assert.deepEqual(orderDecision(callOf("tts-line2"), empty, false), { ok: true });
  assert.deepEqual(orderDecision(callOf("ltx-line1"), empty, false), { ok: true });
  assert.match((orderDecision(callOf("ltx-line2"), empty, true) as { reason: string }).reason, /has not come back/);
  const back = ledgerWith([record("ltx-line1")]);
  assert.match((orderDecision(callOf("wan-line1"), back, false) as { reason: string }).reason, /FIRST_CLIP_OK=1/);
  assert.deepEqual(orderDecision(callOf("wan-line1"), back, true), { ok: true });
  assert.deepEqual(orderDecision(callOf("chain-1"), back, true), { ok: true });
  // A corrected resubmission waits for the one before it, and is refused once the clip is accepted.
  const fix1 = callOf("ltx-line1-fix1");
  const fix2 = callOf("ltx-line1-fix2");
  assert.equal(orderDecision(fix1, empty, false).ok, false);
  assert.deepEqual(orderDecision(fix1, ledgerWith([record("ltx-line1", { status: "failed" })]), false), { ok: true });
  assert.equal(orderDecision(fix1, back, true).ok, false);
  assert.equal(orderDecision(fix2, ledgerWith([record("ltx-line1", { status: "failed" })]), false).ok, false);
  assert.deepEqual(orderDecision(fix2, ledgerWith([record("ltx-line1", { status: "failed" }), record("ltx-line1-fix1", { status: "failed" })]), false), { ok: true });
  // A fix that came back opens the rest, after the look.
  assert.deepEqual(orderDecision(callOf("ltx-line2"), ledgerWith([record("ltx-line1", { status: "failed" }), record("ltx-line1-fix1")]), true), { ok: true });
});

test("resuming never pays twice: finished and failed calls are skipped, a Cloud job with an id is collected, anything else is uncertain", () => {
  assert.deepEqual(nextAction(callOf("ltx-line1"), undefined), { kind: "submit" });
  assert.equal(nextAction(callOf("ltx-line1"), record("ltx-line1")).kind, "skip");
  assert.equal(nextAction(callOf("ltx-line1"), record("ltx-line1", { status: "failed" })).kind, "skip");
  assert.equal(nextAction(callOf("ltx-line1"), record("ltx-line1", { status: "failed", sent: false, message: "refused at submit (no job): invalid prompt" })).kind, "skip", "a graph Cloud refused needs a corrected resubmission");
  assert.equal(nextAction(callOf("ltx-line1"), record("ltx-line1", { status: "failed", sent: false, message: "not sent: the graph fails the object_info check" })).kind, "submit", "a local refusal cost nothing");
  assert.equal(nextAction(callOf("ltx-line1"), record("ltx-line1", { status: "submitted", providerRef: "job-1" })).kind, "collect");
  assert.equal(nextAction(callOf("ltx-line1"), record("ltx-line1", { status: "submitting" })).kind, "uncertain");
  assert.equal(nextAction(callOf("tts-line1"), record("tts-line1", { status: "submitting", providerRef: "req-1" })).kind, "uncertain", "a Router read is never resent");
});

test("paid runs need an allowance above zero and a key", () => {
  assert.match(environmentRefusal({ allowanceUsd: 0, apiKeyPresent: true }) ?? "", /GENERATION_ALLOWANCE_USD is not above zero/);
  assert.match(environmentRefusal({ allowanceUsd: 5, apiKeyPresent: false }) ?? "", /COMFY_API_KEY/);
  assert.equal(environmentRefusal({ allowanceUsd: 5, apiKeyPresent: true }), null);
});

test("the month: 2,251 before the spike plus the whole cap stays under 80 percent of 4,200", () => {
  const full = monthNotes(SPIKE_CAP_CREDITS, 4200);
  assert.equal(full.percent, 57.7);
  assert.equal(full.notes.length, 1, "only the 50 percent notice, already given");
  assert.match(monthNotes(1200, 4200).notes[0], /80 percent/);
});

test("the Fish read: the stock voice, mp3 at 44.1 kHz, valid against Router's saved schema, no voice created", () => {
  assert.equal(VOICE.voiceId, "933563129e564b19a115bedd57b7406a");
  const document = (JSON.parse(readFileSync("tests/fixtures/router/schema-fishaudio__s3-pro.json", "utf8")) as { document: unknown }).document;
  const schema = requestBodySchema(document)!;
  for (const text of [...LINES, ALL_LINES]) {
    const { model, body } = readBody(text);
    assert.equal(model, "fishaudio/s3-pro");
    assert.equal(body.reference_id, VOICE.voiceId);
    assert.equal(body.format, "mp3");
    assert.equal(body.sample_rate, 44100);
    assert.equal(body.text, text);
    assert.deepEqual(checkAgainstSchema(body, schema, document), []);
  }
  assert.equal(ALL_LINES, LINES.join(" "));
  const graphs = [ltxA2vGraph({ prompt: "p", frames: 73, seed: 42, prefix: "x" }), workflow("wan-2.2-s2v"), workflow("fish-audio-transcribe-2-pro")];
  assert.deepEqual(creationMarkers([...graphs, ...LINES.map((line) => readBody(line))]), []);
  assert.deepEqual(creationMarkers([{ class_type: "FishAudioInstantVoiceClone" }]), ["FishAudioInstantVoiceClone"]);
});

test("the LTX audio-to-video graph: the i2v graph's models and settings, the read encoded and frozen, the original waveform in the video", () => {
  const graph = ltxA2vGraph({ prompt: "Talk.", frames: 73, seed: 7, prefix: "ai-creator-lab/spike" });
  const i2v = workflow("ltx-2.5-i2v");
  const node = (id: string) => graph[id];
  for (const id of ["1", "2", "3", "4", "7", "13", "14", "15", "18", "23", "24"]) assert.deepEqual(node(id), i2v[id], `node ${id} is the i2v graph's`);
  assert.equal(node(A2V_NODES.latent).inputs.length, 73);
  assert.equal(node(A2V_NODES.seed).inputs.noise_seed, 7);
  assert.equal(node(A2V_NODES.prompt).inputs.text, "Talk.");
  assert.ok(!Object.values(graph).some((entry) => entry.class_type === "LTXVEmptyLatentAudio"), "no generated audio");
  // The audio latent the sampler sees is the read, encoded and masked with zeros.
  const [maskedId] = node("11").inputs.audio_latent as [string, number];
  assert.equal(node(maskedId).class_type, "SetLatentNoiseMask");
  const [encodedId] = node(maskedId).inputs.samples as [string, number];
  const [maskId] = node(maskedId).inputs.mask as [string, number];
  assert.equal(node(encodedId).class_type, "LTXVAudioVAEEncode");
  assert.deepEqual(node(encodedId).inputs.audio, [A2V_NODES.audio, 0]);
  assert.deepEqual(node(maskId), { class_type: "SolidMask", inputs: { value: 0, width: 1024, height: 1024 } });
  // Only the video is decoded; the video's sound is LoadAudio's waveform, not a decoded latent.
  assert.deepEqual(node("21").inputs.audio, [A2V_NODES.audio, 0]);
  assert.ok(!Object.values(graph).some((entry) => entry.class_type === "LTXVAudioVAEDecode"));
  assert.equal(node(A2V_NODES.audio).class_type, "LoadAudio");
  assert.equal(node(A2V_NODES.image).class_type, "LoadImage");
});

test("Comfy Cloud's saved object_info: the spike graph and the three recipe graphs pass, broken graphs do not", () => {
  const graph = ltxA2vGraph({ prompt: "p", frames: 73, seed: 42, prefix: "x" });
  for (const [name, entry] of [["ltx a2v", graph], ["ltx-2.5-i2v", workflow("ltx-2.5-i2v")], ["wan-2.2-s2v", workflow("wan-2.2-s2v")], ["fish", workflow("fish-audio-transcribe-2-pro")]] as const) {
    assert.deepEqual(objectInfoCheck(entry, objectInfo).errors, [], name);
  }
  const broken = structuredClone(graph);
  broken["11"].inputs.audio_latent = [A2V_NODES.audio, 0];
  broken["4"].inputs.vae_name = "ltx-9-audio-vae.safetensors";
  delete broken["31"].inputs.audio_vae;
  broken["32"].inputs.value = 2;
  broken["14"].inputs.extra = 1;
  broken["40"] = { class_type: "NoSuchNode", inputs: {} };
  const { errors, warnings } = objectInfoCheck(broken, objectInfo);
  assert.ok(errors.some((error) => /node 11.audio_latent: takes LATENT, gets AUDIO from LoadAudio/.test(error)), errors.join("\n"));
  assert.ok(errors.some((error) => /ltx-9-audio-vae.safetensors" is not available/.test(error)));
  assert.ok(errors.some((error) => /node 31 \(LTXVAudioVAEEncode\): missing required audio_vae/.test(error)));
  assert.ok(errors.some((error) => /node 32 \(SolidMask\).value: 2 is over 1/.test(error)));
  assert.ok(errors.some((error) => /NoSuchNode is not on this backend/.test(error)));
  assert.deepEqual(warnings, ["node 14 (KSamplerSelect): no input named extra, so ComfyUI ignores it"]);
});

// ---------------------------------------------------------------------------------------------
// Measures on synthetic sound.

const RATE = 16_000;

/** A voiced tone with harmonics (like a vowel) at `hz`, then silence, repeated per segment. */
function voiced(segments: { hz: number; seconds: number; amplitude?: number }[]): Float32Array {
  const total = segments.reduce((sum, segment) => sum + segment.seconds, 0);
  const samples = new Float32Array(Math.round(total * RATE));
  let offset = 0;
  for (const segment of segments) {
    const count = Math.round(segment.seconds * RATE);
    for (let index = 0; index < count; index++) {
      if (segment.hz <= 0) continue;
      const t = index / RATE;
      samples[offset + index] = (segment.amplitude ?? 0.3) * (Math.sin(2 * Math.PI * segment.hz * t) + 0.5 * Math.sin(4 * Math.PI * segment.hz * t) + 0.25 * Math.sin(6 * Math.PI * segment.hz * t));
    }
    offset += count;
  }
  return samples;
}

test("YIN finds a voice's pitch and calls silence unvoiced", () => {
  for (const hz of [110, 196, 232, 300]) {
    const { hz: found, voicedFrames } = medianPitch(voiced([{ hz, seconds: 1 }]), RATE);
    assert.ok(Math.abs(found - hz) / hz < 0.01, `${hz} Hz read as ${found}`);
    assert.ok(voicedFrames > 80);
  }
  const silence = yinPitchTrack(new Float32Array(RATE), RATE);
  assert.ok(silence.every((value) => Number.isNaN(value)));
  // A quiet tail 40 dB down is gated out.
  const mixed = medianPitch(voiced([{ hz: 200, seconds: 0.6 }, { hz: 400, seconds: 0.6, amplitude: 0.003 }]), RATE);
  assert.ok(Math.abs(mixed.hz - 200) < 3);
});

test("a read is cut into its lines in the pauses, on frame boundaries", () => {
  const read = voiced([{ hz: 0, seconds: 0.2 }, { hz: 220, seconds: 1.5 }, { hz: 0, seconds: 0.4 }, { hz: 210, seconds: 1.2 }, { hz: 0, seconds: 0.08 }, { hz: 215, seconds: 0.6 }, { hz: 0, seconds: 0.5 }, { hz: 225, seconds: 1.4 }, { hz: 0, seconds: 0.3 }]);
  const levels = levelEnvelope(read, RATE, 0.01);
  const runs = quietRuns(levels, 0.01, { belowPeakDb: 35, minSeconds: 0.12 });
  assert.equal(runs.length, 2, "the 80 ms dip is not a pause at 120 ms");
  assert.equal(linePauses(runs, 3), null);
  const looser = quietRuns(levels, 0.01, { belowPeakDb: 35, minSeconds: 0.06 });
  const pauses = linePauses(looser, 3)!;
  assert.equal(pauses.length, 3);
  assert.ok(Math.abs(pauses[0].start - 1.7) < 0.02 && Math.abs(pauses[0].end - 2.1) < 0.02);
  const span = speechSpan(levels, 0.01)!;
  assert.ok(Math.abs(span.start - 0.2) < 0.02 && Math.abs(span.end - 5.88) < 0.02);
  const total = read.length / RATE;
  const slices = lineSlices(pauses, total, 24);
  assert.equal(slices.length, 4);
  assert.equal(slices[0].start, 0);
  assert.equal(slices.reduce((sum, slice) => sum + slice.frames, 0), Math.floor(total * 24 + 1e-6));
  for (const slice of slices) assert.ok(Math.abs(slice.start * 24 - Math.round(slice.start * 24)) < 1e-9, "each cut is on a frame boundary");
  assert.ok(slices[1].start > pauses[0].start && slices[1].start < pauses[0].end, "the cut is inside the first pause");
});

test("clip lengths cover the read: 8n+1 at 24 fps for LTX, 4n+1 at 16 fps up to 77 for Wan", () => {
  assert.equal(framesCovering(2.5, 24, 8, 1), 65);
  assert.equal(framesCovering(5, 24, 8, 1), 121);
  assert.equal(framesCovering(2.6, 16, 4, 1, 77), 45);
  for (const seconds of [0.9, 2.01, 3.33, 4.04]) {
    const frames = framesCovering(seconds, 24, 8, 1);
    assert.equal((frames - 1) % 8, 0);
    assert.ok(frames / 24 >= seconds - 1e-9 && (frames - 8) / 24 < seconds);
  }
  assert.throws(() => framesCovering(5, 16, 4, 1, 77), /over this model's 77/);
});

test("the pass rules: pitch within 5 percent of the first, loudness within 1.5 LU", () => {
  assert.equal(pitchSpread([200, 209, 191]).pass, true);
  assert.equal(pitchSpread([229, 216, 232, 195]).pass, false, "December 21 fails");
  assert.equal(pitchSpread([200, Number.NaN]).pass, false, "an unmeasured read fails");
  assert.equal(loudnessSpread([-16, -17.4]).pass, true);
  assert.equal(loudnessSpread([-16.7, -24]).pass, false);
});

test("the waveform match finds an encoder's delay and calls identical sound identical", () => {
  const reference = voiced([{ hz: 180, seconds: 0.3 }, { hz: 0, seconds: 0.1 }, { hz: 240, seconds: 0.2 }]);
  assert.equal(waveformMatch(reference, reference, 50).snrDb, Infinity);
  const delayed = new Float32Array(reference.length + 32);
  delayed.set(reference, 32);
  const match = waveformMatch(reference, delayed, 50);
  assert.equal(match.lagSamples, 32);
  assert.equal(match.snrDb, Infinity);
  const noisy = Float32Array.from(reference, (value, index) => value + 0.01 * Math.sin(index * 1.7));
  assert.ok(waveformMatch(reference, noisy, 50).snrDb > 20);
});
