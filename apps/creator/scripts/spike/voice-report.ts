/**
 * The free, local half of the voice consistency spike (`MEASURE=1 RUN=<run> npm run spike:voice`,
 * TASKS B40): the pitch method checked on the December 21 recording first, then the same-voice
 * measures, the sound of every clip against the read it was made from, the transcripts against the
 * script, the contact sheets, and `results.json` with every number and every balance reading.
 * @packageDocumentation
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseTranscript } from "@creator-lab/core/domain/transcript";
import { wordErrors } from "./compare-plan";
import { type PcmComparison, type SheetTile, contactSheet, decodeMono, ebur128, frameAt, joinWithAudio, meanVolume, pcmCompare, remux, streamFacts, writeJson } from "./voice-media";
import { LOUDNESS_TOLERANCE_LU, PITCH_TOLERANCE, type Spread, levelEnvelope, linePauses, loudnessSpread, medianPitch, pitchSpread, quietRuns, speechSpan, waveformMatch } from "./voice-measure";
import { ALL_LINES, DRIFT_RECORDING, LINES, LTX, type Ledger, LedgerSchema, MAX_JOBS, MOUTH_BOX, SPIKE_CAP_CREDITS, STILL, VOICE, admittedJobs, readingsTable, spentByBalance } from "./voice-plan";

const RATE = 16_000;
/** The December 21 row's median pitch per segment (docs/VERIFICATION.md, 2026-12-21 10:14). */
export const DECEMBER_21_PITCH_HZ = [229, 216, 232, 195];

/** The chained recording: the segments cut to their slices, joined with hard cuts, the read's own bytes as the sound. */
export async function joinChain(dir: string, ledger: Ledger): Promise<string | null> {
  const chain = ledger.chain;
  const records = [1, 2, 3, 4].map((segment) => ledger.calls[`chain-${segment}`]);
  const read = ledger.calls["tts-all"]?.outputs[0];
  if (!chain || !read || records.some((record) => record?.status !== "done")) return null;
  const out = join(dir, "chain", "chain.mp4");
  if (!existsSync(out)) {
    const { summary } = await joinWithAudio(records.map((record, index) => ({ path: join(dir, record!.outputs[0]), frames: chain.slices[index].frames })), join(dir, read), LTX.fps, out);
    writeFileSync(join(dir, "chain", "chain.txt"), `${summary}\n`);
  }
  return out;
}

const round = (value: number, places = 2) => (Number.isFinite(value) ? Math.round(value * 10 ** places) / 10 ** places : value);

interface LineSpan {
  start: number;
  end: number;
}

/** A read's lines: speech start to the first pause, pause to pause, the last pause to the speech end. */
async function linesOf(path: string, count: number): Promise<LineSpan[] | null> {
  const samples = await decodeMono(path, RATE);
  const levels = levelEnvelope(samples, RATE, 0.01);
  const span = speechSpan(levels, 0.01);
  const pauses = linePauses(quietRuns(levels, 0.01, { belowPeakDb: 35, minSeconds: 0.12 }), count - 1) ?? linePauses(quietRuns(levels, 0.01, { belowPeakDb: 30, minSeconds: 0.06 }), count - 1);
  if (!span || !pauses) return null;
  const bounds = [span.start, ...pauses.flatMap((pause) => [pause.start, pause.end]), span.end];
  return Array.from({ length: count }, (_, index) => ({ start: bounds[2 * index], end: bounds[2 * index + 1] }));
}

async function voiceOf(path: string, span?: LineSpan): Promise<{ pitchHz: number; voicedFrames: number; lufs: number; meanDb: number; seconds: number }> {
  const range = span ? { start: span.start, duration: span.end - span.start } : {};
  const samples = await decodeMono(path, RATE, range);
  const pitch = medianPitch(samples, RATE);
  const { integratedLufs } = await ebur128(path, range);
  return { pitchHz: round(pitch.hz, 1), voicedFrames: pitch.voicedFrames, lufs: integratedLufs, meanDb: await meanVolume(path, range), seconds: round(samples.length / RATE, 3) };
}

/** The clip's sound against its read: sample for sample without resampling, then as waveforms at 16 kHz mono. */
async function identityOf(reference: string, candidate: string): Promise<{ pcm: PcmComparison; waveform: { lagMs: number; snrDb: number; correlation: number }; method: string }> {
  const pcm = await pcmCompare(reference, candidate);
  const a = await decodeMono(reference, RATE);
  const b = await decodeMono(candidate, RATE);
  const match = waveformMatch(a, b, Math.round(0.05 * RATE));
  return {
    pcm,
    waveform: { lagMs: round((match.lagSamples / RATE) * 1000, 1), snrDb: round(match.snrDb, 1), correlation: round(match.correlation, 5) },
    method:
      "pcm: both decoded by the bundled ffmpeg to signed 16-bit at their own sample rate and channel count, no resample; MD5 of the whole stream and of the candidate's first N samples (N = the read's). waveform: both resampled to 16 kHz mono, the candidate shifted up to 50 ms either way for the best correlation, signal to difference ratio over the read's length.",
  };
}

/** Level in dBFS around a moment (40 ms either side). */
function levelAt(samples: Float32Array, seconds: number): number {
  const from = Math.max(0, Math.round((seconds - 0.04) * RATE));
  const to = Math.min(samples.length, Math.round((seconds + 0.04) * RATE));
  let sum = 0;
  for (let index = from; index < to; index++) sum += samples[index] * samples[index];
  return to > from && sum > 0 ? 10 * Math.log10(sum / (to - from)) : -Infinity;
}

interface Word {
  text: string;
  start: number;
  end: number;
}

function readWords(dir: string, sttId: string): Word[] | null {
  const path = join(dir, "words", `${sttId}.transcript.json`);
  if (!existsSync(path)) return null;
  return parseTranscript(JSON.parse(readFileSync(path, "utf8"))).words.map((word) => ({ text: word.text, start: word.start, end: word.end }));
}

/** Two contact sheets of 16 evenly spaced frames: the whole picture and the mouth, each labelled with the sound at that moment. */
async function sheetsFor(dir: string, id: string, clip: string, words: Word[] | null, lineOf?: (seconds: number) => number): Promise<{ sheets: string[]; frames: { seconds: number; levelDb: number; sound: string }[] }> {
  const facts = await streamFacts(clip);
  const seconds = facts.video?.durationSeconds ?? facts.durationSeconds;
  const samples = await decodeMono(clip, RATE);
  const peak = Math.max(...Array.from({ length: Math.ceil(seconds * 25) }, (_, index) => levelAt(samples, index / 25)));
  const frames: { seconds: number; levelDb: number; sound: string }[] = [];
  const tiles: SheetTile[] = [];
  for (let index = 0; index < 16; index++) {
    const at = ((index + 0.5) * seconds) / 16;
    const level = levelAt(samples, at);
    const word = words?.find((entry) => at >= entry.start - 0.04 && at <= entry.end + 0.04);
    const sound = word ? `"${word.text}"` : level > peak - 30 ? "speech" : "quiet";
    frames.push({ seconds: round(at, 2), levelDb: round(level, 1), sound });
    tiles.push({ png: await frameAt(clip, at), label: [`${at.toFixed(2)} s  ${Number.isFinite(level) ? level.toFixed(0) : "-inf"} dB`, `${lineOf ? `line ${lineOf(at)}: ` : ""}${sound}`] });
  }
  const width = facts.video?.width ?? LTX.width;
  const height = facts.video?.height ?? LTX.height;
  const crop = { left: Math.round(MOUTH_BOX.left * width), top: Math.round(MOUTH_BOX.top * height), width: Math.round(MOUTH_BOX.width * width), height: Math.round(MOUTH_BOX.height * height) };
  const full = join(dir, "sheets", `${id}.jpg`);
  const mouth = join(dir, "sheets", `${id}-mouth.jpg`);
  const title = `${id}: 16 frames over ${seconds.toFixed(2)} s; label = time, sound level, ${words ? "the word heard (Fish transcript)" : "speech or quiet (30 dB under the peak)"}`;
  await contactSheet(tiles, full, { title, tileWidth: 180 });
  await contactSheet(tiles, mouth, { title: `${title}; mouth crop`, tileWidth: 240, crop });
  return { sheets: [full, mouth], frames };
}

function spreadLine(entry: { pitch: Spread; loudness: Spread }): string {
  const { pitch, loudness } = entry;
  return `pitch ${pitch.pass ? "PASS" : "FAIL"} (largest distance from the first ${round(pitch.deviation * 100, 1)} percent; max over min ${round(pitch.range * 100, 1)} percent); loudness ${loudness.pass ? "PASS" : "FAIL"} (spread ${round(loudness.deviation, 1)} LU)`;
}

/** Everything measurable in a run folder, written to results.json and printed as tables. */
export async function measure(root: string, dir: string): Promise<void> {
  const ledger = LedgerSchema.parse(JSON.parse(readFileSync(join(dir, "ledger.json"), "utf8")));
  const done = (id: string) => (ledger.calls[id]?.status === "done" ? join(dir, ledger.calls[id].outputs[0]) : null);
  const results: Record<string, unknown> = { run: ledger.run, generatedAt: new Date().toISOString(), voice: VOICE, lines: LINES, still: STILL };

  // 1. The method on the December 21 recording.
  const drift = resolve(root, DRIFT_RECORDING);
  const driftLines = await linesOf(drift, 4);
  const reproduction = driftLines ? await Promise.all(driftLines.map(async (span, index) => ({ line: index + 1, ...span, ...(await voiceOf(drift, span)), december21Hz: DECEMBER_21_PITCH_HZ[index] }))) : null;
  results.reproduction = { file: DRIFT_RECORDING, lines: reproduction };
  console.log("\nThe pitch method on the December 21 recording (per line, cut at its pauses):");
  console.log("| Line | Span (s) | Median pitch (Hz) | December 21 (Hz) | Integrated (LUFS) | Mean volume (dB) |\n| --- | --- | --- | --- | --- | --- |");
  for (const row of reproduction ?? []) console.log(`| ${row.line} | ${row.start.toFixed(2)} to ${row.end.toFixed(2)} | ${row.pitchHz} (${row.voicedFrames} voiced frames) | ${row.december21Hz} | ${row.lufs} | ${row.meanDb} |`);

  // 2. Same voice: the three reads, and each line inside the four-line read.
  const reads = ["tts-line1", "tts-line2", "tts-line1-again"].filter((id) => done(id));
  const readRows = await Promise.all(reads.map(async (id) => ({ id, ...(await voiceOf(done(id)!)), facts: await streamFacts(done(id)!) })));
  const allRead = done("tts-all");
  const allLines = allRead ? await linesOf(allRead, 4) : null;
  const allRows = allRead && allLines ? await Promise.all(allLines.map(async (span, index) => ({ line: index + 1, ...span, ...(await voiceOf(allRead, span)) }))) : [];
  const sameVoice = {
    criteria: `pitch within plus or minus ${PITCH_TOLERANCE * 100} percent of the first, integrated loudness within ${LOUDNESS_TOLERANCE_LU} LU`,
    threeReads: { rows: readRows, pitch: pitchSpread(readRows.map((row) => row.pitchHz)), loudness: loudnessSpread(readRows.map((row) => row.lufs)) },
    fourLineRead: { file: allRead ? ledger.calls["tts-all"].outputs[0] : null, facts: allRead ? await streamFacts(allRead) : null, rows: allRows, pitch: pitchSpread(allRows.map((row) => row.pitchHz)), loudness: loudnessSpread(allRows.map((row) => row.lufs)) },
  };
  results.sameVoice = sameVoice;
  console.log("\nSame voice, the three reads (whole files):\n| Read | Seconds | Median pitch (Hz) | Integrated (LUFS) |\n| --- | --- | --- | --- |");
  for (const row of readRows) console.log(`| ${row.id} | ${row.seconds} | ${row.pitchHz} | ${row.lufs} |`);
  console.log(spreadLine(sameVoice.threeReads));
  console.log("\nSame voice, each line of the four-line read:\n| Line | Span (s) | Median pitch (Hz) | Integrated (LUFS) |\n| --- | --- | --- | --- |");
  for (const row of allRows) console.log(`| ${row.line} | ${row.start.toFixed(2)} to ${row.end.toFixed(2)} | ${row.pitchHz} | ${row.lufs} |`);
  if (allRows.length) console.log(spreadLine(sameVoice.fourLineRead));

  // 3. Track identity, and 5. the sheets, for every clip.
  const clipIds = ["ltx-line1", "ltx-line1-fix1", "ltx-line1-fix2", "ltx-line2", "wan-line1", "wan-line2"].filter((id) => done(id));
  const sttFor: Record<string, string> = { "ltx-line1": "stt-ltx-line1", "wan-line1": "stt-wan-line1" };
  const clips: Record<string, unknown>[] = [];
  for (const id of clipIds) {
    const record = ledger.calls[id];
    const source = join(dir, ledger.calls[id.startsWith("ltx-line1") || id === "wan-line1" ? "tts-line1" : "tts-line2"].outputs[0]);
    const clip = done(id)!;
    const remuxed = join(dir, "clips", `${id}.read-sound.mp4`);
    if (!existsSync(remuxed)) await remux(clip, source, remuxed);
    clips.push({
      id,
      request: record.request,
      facts: await streamFacts(clip),
      identity: await identityOf(source, clip),
      remuxedWithReadSound: { file: remuxed.replace(`${dir}/`, ""), identity: (await pcmCompare(source, remuxed)) },
      lips: await sheetsFor(dir, id, clip, readWords(dir, sttFor[id] ?? "")),
    });
  }
  const chainClip = existsSync(join(dir, "chain", "chain.mp4")) ? join(dir, "chain", "chain.mp4") : await joinChain(dir, ledger);
  let chain: Record<string, unknown> | null = null;
  if (chainClip && allRead && ledger.chain) {
    const slices = ledger.chain.slices;
    const lineOf = (seconds: number) => slices.findIndex((slice) => seconds >= slice.start && seconds < slice.end) + 1 || slices.length;
    const segments = [];
    for (const [index, slice] of slices.entries()) {
      const segment = done(`chain-${index + 1}`);
      if (!segment) continue;
      segments.push({ segment: index + 1, slice, facts: await streamFacts(segment), identity: await identityOf(join(dir, slice.file), segment), lips: await sheetsFor(dir, `chain-${index + 1}`, segment, null) });
    }
    // The chained recording's pitch by segment, as the December 21 one was measured.
    const bySegment = await Promise.all(slices.map(async (slice, index) => ({ segment: index + 1, ...(await voiceOf(chainClip, { start: slice.start, end: slice.end })) })));
    chain = {
      file: "chain/chain.mp4",
      join: existsSync(join(dir, "chain", "chain.txt")) ? readFileSync(join(dir, "chain", "chain.txt"), "utf8").trim() : null,
      facts: await streamFacts(chainClip),
      identity: await identityOf(allRead, chainClip),
      bySegment,
      pitch: pitchSpread(bySegment.map((row) => row.pitchHz)),
      loudness: loudnessSpread(bySegment.map((row) => row.lufs)),
      lips: await sheetsFor(dir, "chain", chainClip, readWords(dir, "stt-chain"), lineOf),
      segments,
    };
  }
  results.clips = clips;
  results.chain = chain;
  console.log("\nTrack identity (each clip's sound against the read it was made from):\n| Clip | Clip audio | Same PCM, whole | Same PCM, the read's length | Waveform at 16 kHz |\n| --- | --- | --- | --- | --- |");
  const identityRow = (id: string, entry: { facts: Awaited<ReturnType<typeof streamFacts>>; identity: Awaited<ReturnType<typeof identityOf>> }) => {
    const { pcm, waveform } = entry.identity;
    const audio = entry.facts.audio ? `${entry.facts.audio.codec} ${entry.facts.audio.sampleRate} Hz x${entry.facts.audio.channels}` : "none";
    console.log(`| ${id} | ${audio} | ${pcm.incomparable ? `no (${pcm.incomparable})` : pcm.identical ? "yes" : "no"} | ${pcm.incomparable ? "-" : pcm.prefixIdentical ? "yes" : `no (first difference at sample ${pcm.firstDifference})`} | lag ${waveform.lagMs} ms, SNR ${waveform.snrDb} dB, r ${waveform.correlation} |`);
  };
  for (const clip of clips) identityRow(String(clip.id), clip as never);
  for (const segment of (chain?.segments as { segment: number }[] | undefined) ?? []) identityRow(`chain-${segment.segment}`, segment as never);
  if (chain) identityRow("chain.mp4", chain as never);

  // 4. Words.
  const references: Record<string, string> = { "stt-chain": ALL_LINES, "stt-ltx-line1": LINES[0], "stt-wan-line1": LINES[0] };
  const words = Object.entries(references)
    .filter(([id]) => ledger.calls[id]?.status === "done")
    .map(([id, reference]) => {
      const text = readFileSync(join(dir, ledger.calls[id].outputs[1]), "utf8").trim();
      return { id, reference, heard: text, errors: wordErrors(reference, text), words: readWords(dir, id) };
    });
  results.words = words;
  if (words.length) console.log("\nWords (Fish transcribe-2-pro against the script):");
  for (const entry of words) console.log(`  ${entry.id}: "${entry.heard}" (${entry.errors.errors} errors of ${entry.errors.referenceWords} words: ${entry.errors.substitutions} substituted, ${entry.errors.deletions} missing, ${entry.errors.insertions} extra)`);

  // The balance and the jobs.
  const spent = spentByBalance(ledger);
  results.balance = { cap: SPIKE_CAP_CREDITS, start: ledger.startBalance, readings: ledger.readings, spent, jobs: admittedJobs(ledger), maxJobs: MAX_JOBS };
  results.calls = ledger.calls;
  results.chainPlan = ledger.chain;
  console.log(`\n${readingsTable(ledger)}\nSpent by the balance: ${spent ?? "?"} of ${SPIKE_CAP_CREDITS}; jobs sent ${admittedJobs(ledger)} of ${MAX_JOBS}.`);
  writeJson(join(dir, "results.json"), results);
  console.log(`\nresults.json and the sheets are in ${dir}`);
}
