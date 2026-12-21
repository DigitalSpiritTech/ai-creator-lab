/**
 * What the Fish voice consistency spike (`./voice`, `npm run spike:voice`, TASKS B40) runs, what each
 * call may cost, and the guards around it: the 172-credit cap measured by the account balance, at
 * most 16 generation jobs, the order (the reads, then one audio-to-video clip alone and a look at it
 * before anything else), the ledger that makes a run resumable without paying twice, and the
 * spike-only LTX 2.5 audio-to-video graph with its check against Comfy Cloud's `object_info`. No
 * I/O, so `tests/spike-voice-plan.test.ts` covers it offline.
 *
 * Approved by the maintainer on December 21, 2026, nothing else: one stock Fish Audio voice (Sarah)
 * through Router `fishaudio/s3-pro`; LTX 2.5 audio-to-video and the existing Wan 2.2 S2V recipe on
 * two lines from one still; a four-line read driving a four-segment LTX chain; Fish transcriptions
 * of the results. No voice is created and no other model is called.
 * @packageDocumentation
 */
import { z } from "zod";
import { type ApiGraph, ttsBody } from "./compare-audio";
import { VOICES, VOICE_CREATION_MARKERS, fishTtsCeiling, usdToCeilingCredits } from "./compare-plan";

/** The maintainer's cap for this spike, in credits, measured by the balance (start minus now). */
export const SPIKE_CAP_CREDITS = 172;
/** Generation jobs in all, every call that may reach a provider counted (reads, clips, segments, transcriptions). */
export const MAX_JOBS = 16;
/**
 * The month before this spike, by the balance: 2,251 credits of the 4,200-credit operator ceiling
 * (docs/VERIFICATION.md, the December 20 and 21 paragraph). The 50 percent notice was given there.
 */
export const MONTH_SPENT_BEFORE_CREDITS = 2251;

/** The stock Fish voice (`compare-plan` VOICES, from the ComfyUI partner node's presets). */
export const VOICE = VOICES.find((voice) => voice.provider === "fish" && voice.gender === "female")!;

/**
 * The four lines. The repository does not record the spoken lines of `examples/ridgeline-three-things`
 * (its example file and docs name the beats, not the words), so these are the lines the maintainer's
 * brief gives for that case.
 */
export const LINES = ["Three things I love about this Ridgeline bottle.", "One, my ice is still here tonight.", "Two, it fits my car cup holder.", "Three, it goes straight in the dishwasher."] as const;
/** The four lines as one read, one call. */
export const ALL_LINES = LINES.join(" ");

/** The first frame (586x1024, committed), fitted to each model's canvas like the app's `fitImages`. */
export const STILL = "examples/ridgeline-three-things/still-beat-1.jpg";
/** The December 21 chained recording whose drift this spike answers; the pitch method is checked on it first. */
export const DRIFT_RECORDING = "examples/ridgeline-three-things/recording.mp4";

/** Where the mouth is in the still, as fractions of the frame (the mouth sheets crop this box). */
export const MOUTH_BOX = { left: 0.39, top: 0.2, width: 0.3, height: 0.13 } as const;

export const LTX = { width: 576, height: 1024, fps: 24, k: 8, c: 1 } as const;
export const WAN = { width: 720, height: 1280, fps: 16, k: 4, c: 1, maxFrames: 77 } as const;
export const LTX_SEED = 42;
export const WAN_SEED = 20;

// ---------------------------------------------------------------------------------------------
// Reservations (ceilings, in credits).

/** An audio-to-video clip: 0.10 USD each, as approved (LTX 2.5 i2v measured about 10, Wan S2V 11 to 12). */
export const CLIP_RESERVE_CREDITS = usdToCeilingCredits(0.1);
/** A Fish transcription: the recipe's 0.006 USD a started minute, rounded up to whole credits. */
export const STT_RESERVE_CREDITS = usdToCeilingCredits(0.006);

export type CallKind = "tts" | "ltx" | "wan" | "chain" | "stt";

export interface PlannedCall {
  id: string;
  /** The brief's step (1 to 4), or "words" for the transcriptions. */
  step: 1 | 2 | 3 | 4 | "words";
  kind: CallKind;
  target: "router" | "cloud";
  label: string;
  reserveCredits: number;
  /** Calls whose outputs this one needs. */
  needs: string[];
  /** The line index (0-based) a read or a clip says, or "all" for the four-line read. */
  line?: number | "all";
  /** 1-based chain segment. */
  segment?: number;
  /** For a transcription: the call whose output it hears. */
  hears?: string;
  /** Only sent when named in ONLY: a corrected resubmission of the first clip. */
  onRequest?: boolean;
}

/** Every call the spike may make, in run order. */
export function planCalls(): PlannedCall[] {
  const tts = (id: string, line: number | "all", step: 1 | 4, label: string): PlannedCall => ({
    id,
    step,
    kind: "tts",
    target: "router",
    label,
    reserveCredits: fishTtsCeiling(line === "all" ? ALL_LINES : LINES[line]),
    needs: [],
    line,
  });
  const clip = (kind: "ltx" | "wan", line: number, extra: Partial<PlannedCall> = {}): PlannedCall => ({
    id: `${kind}-line${line + 1}`,
    step: kind === "ltx" ? 2 : 3,
    kind,
    target: "cloud",
    label: `${kind === "ltx" ? "LTX 2.5 audio to video (spike graph)" : "Wan 2.2 S2V (recipe wan-2.2-s2v)"}, line ${line + 1}`,
    reserveCredits: CLIP_RESERVE_CREDITS,
    needs: [line === 0 ? "tts-line1" : "tts-line2"],
    line,
    ...extra,
  });
  const segments: PlannedCall[] = [1, 2, 3, 4].map((segment) => ({
    id: `chain-${segment}`,
    step: 4,
    kind: "chain",
    target: "cloud",
    label: `LTX 2.5 audio to video, chain segment ${segment} of 4 (line ${segment} of the four-line read)`,
    reserveCredits: CLIP_RESERVE_CREDITS,
    needs: segment === 1 ? ["tts-all"] : ["tts-all", `chain-${segment - 1}`],
    line: segment - 1,
    segment,
  }));
  const stt = (id: string, hears: string, label: string): PlannedCall => ({ id, step: "words", kind: "stt", target: "cloud", label, reserveCredits: STT_RESERVE_CREDITS, needs: [hears], hears });
  return [
    tts("tts-line1", 0, 1, "Fish read, line 1"),
    tts("tts-line2", 1, 1, "Fish read, line 2"),
    tts("tts-line1-again", 0, 1, "Fish read, line 1 again"),
    clip("ltx", 0),
    clip("ltx", 0, { id: "ltx-line1-fix1", label: "LTX 2.5 audio to video, line 1, corrected resubmission 1", onRequest: true }),
    clip("ltx", 0, { id: "ltx-line1-fix2", label: "LTX 2.5 audio to video, line 1, corrected resubmission 2", onRequest: true }),
    clip("ltx", 1),
    clip("wan", 0),
    clip("wan", 1),
    tts("tts-all", "all", 4, "Fish read, all four lines in one call"),
    ...segments,
    stt("stt-chain", "chain-4", "Fish transcribe-2-pro on the chained recording"),
    stt("stt-ltx-line1", "ltx-line1", "Fish transcribe-2-pro on the LTX clip of line 1"),
    stt("stt-wan-line1", "wan-line1", "Fish transcribe-2-pro on the Wan clip of line 1"),
  ];
}

/** The plan as a Markdown table with the cap, as the dry run prints it. */
export function planTable(calls: readonly PlannedCall[]): string {
  const rows = calls.map((call) => `| ${call.id} | ${call.step} | ${call.target} | ${call.label}${call.onRequest ? " (only when named in ONLY)" : ""} | ${call.reserveCredits} | ${call.needs.join(", ") || "-"} |`);
  const regular = calls.filter((call) => !call.onRequest);
  const total = regular.reduce((sum, call) => sum + call.reserveCredits, 0);
  return [
    "| Call | Step | Target | What | Reserved (credits) | Needs |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows,
    `| all but the resubmissions | | | ${regular.length} jobs | ${total} | |`,
    `| cap | | | at most ${MAX_JOBS} jobs | ${SPIKE_CAP_CREDITS}, by the balance | |`,
  ].join("\n");
}

/** `ONLY=<ids>`; an unknown id is refused. Calls marked onRequest run only when named. */
export function selectCalls(calls: readonly PlannedCall[], only: string | undefined): PlannedCall[] {
  const ids = (only ?? "").split(",").map((id) => id.trim()).filter(Boolean);
  const unknown = ids.filter((id) => !calls.some((call) => call.id === id));
  if (unknown.length) throw new Error(`ONLY names calls that are not in the plan: ${unknown.join(", ")}.`);
  if (!ids.length) return calls.filter((call) => !call.onRequest);
  return calls.filter((call) => ids.includes(call.id));
}

// ---------------------------------------------------------------------------------------------
// Refusals.

/** Why a paid run cannot start, or null. Checked before anything is read from the network. */
export function environmentRefusal(env: { allowanceUsd: number; apiKeyPresent: boolean }): string | null {
  if (!(env.allowanceUsd > 0)) return "GENERATION_ALLOWANCE_USD is not above zero, so paid runs are off. Only the maintainer sets it. Nothing was sent.";
  if (!env.apiKeyPresent) return "COMFY_API_KEY is not set. Nothing was sent.";
  return null;
}

/** The cap, by the balance: refuses a submission when what is spent plus its reservation would pass 172. */
export function capDecision(spentCredits: number, reserveCredits: number, cap = SPIKE_CAP_CREDITS): { ok: true } | { ok: false; reason: string } {
  const total = Math.round((spentCredits + reserveCredits) * 100) / 100;
  if (total <= cap) return { ok: true };
  return { ok: false, reason: `Spent ${spentCredits.toFixed(2)} credits by the balance; with this call's ${reserveCredits} reserved that is ${total}, over the cap of ${cap}. Nothing more is sent.` };
}

/** At most 16 jobs: refuses the next one when as many may already have reached a provider. */
export function jobsDecision(admitted: number, max = MAX_JOBS): { ok: true } | { ok: false; reason: string } {
  return admitted < max ? { ok: true } : { ok: false, reason: `${admitted} jobs have already been sent, the most this spike may send (${max}). Nothing more is sent.` };
}

/**
 * The order the maintainer set: the reads first; then the first LTX clip alone; nothing else until
 * that clip (or a corrected resubmission) is done and has been looked at (`FIRST_CLIP_OK=1`, given
 * by the person or agent who checked it). A corrected resubmission needs the one before it to have
 * finished, so two never run at once, and there are at most two.
 */
export function orderDecision(call: PlannedCall, ledger: Ledger, firstClipOk: boolean): { ok: true } | { ok: false; reason: string } {
  if (call.step === 1 || call.id === "ltx-line1") return { ok: true };
  if (call.id === "ltx-line1-fix1" || call.id === "ltx-line1-fix2") {
    const before = call.id === "ltx-line1-fix1" ? "ltx-line1" : "ltx-line1-fix1";
    const record = ledger.calls[before];
    if (!record || (record.status !== "done" && record.status !== "failed")) return { ok: false, reason: `${call.id} is a corrected resubmission of ${before}, which has not finished.` };
    if (firstClipOk) return { ok: false, reason: `The first clip was already accepted (FIRST_CLIP_OK=1); ${call.id} is not needed.` };
    return { ok: true };
  }
  const first = ["ltx-line1", "ltx-line1-fix1", "ltx-line1-fix2"].some((id) => ledger.calls[id]?.status === "done");
  if (!first) return { ok: false, reason: "The first LTX clip has not come back yet; nothing else runs until it has been looked at." };
  if (!firstClipOk) return { ok: false, reason: "The first LTX clip has not been accepted yet. Look at it (MEASURE=1 makes its sheet), then run again with FIRST_CLIP_OK=1." };
  return { ok: true };
}

/** Month share of the 4,200-credit operator ceiling, counting this spike's spend, and the notices it crosses. */
export function monthNotes(spikeCredits: number, ceilingCredits: number): { percent: number; notes: string[] } {
  const percent = ceilingCredits > 0 ? Math.round(((MONTH_SPENT_BEFORE_CREDITS + spikeCredits) / ceilingCredits) * 1000) / 10 : 100;
  const notes = [80, 50].filter((mark) => percent >= mark).map((mark) => (mark === 50 ? "the 50 percent notice was already given (docs/VERIFICATION.md, December 20 and 21)" : "NOTICE: past 80 percent of this month's operator ceiling"));
  return { percent, notes };
}

/** No planned request may create a voice (B33 is not approved). */
export function creationMarkers(requests: readonly unknown[]): string[] {
  const text = JSON.stringify(requests);
  return VOICE_CREATION_MARKERS.filter((marker) => text.includes(marker));
}

/** The Router body for one read: the comparison's Fish body (`ttsBody`) with the sample rate stated, mp3 at 44.1 kHz. */
export function readBody(text: string): { model: string; body: Record<string, unknown> } {
  const { model, body } = ttsBody(VOICE, text);
  return { model, body: { ...body, sample_rate: 44100 } };
}

// ---------------------------------------------------------------------------------------------
// The ledger: intent before each submit, the provider's reference right after, the result last.

export const CallRecordSchema = z.object({
  id: z.string(),
  status: z.enum(["submitting", "submitted", "done", "failed"]),
  idempotencyKey: z.string(),
  providerRef: z.string().nullable().default(null),
  /** Router's credits header, when it sent one. */
  creditsHeader: z.number().nullable().default(null),
  startedAt: z.number(),
  finishedAt: z.number().nullable().default(null),
  outputs: z.array(z.string()).default([]),
  message: z.string().nullable().default(null),
  /** False when the call ended before anything left the process; it is not a job. */
  sent: z.boolean().default(true),
  /** What was sent besides files: frames, seed, prompt, sizes. */
  request: z.record(z.string(), z.unknown()).default({}),
});
export type CallRecord = z.infer<typeof CallRecordSchema>;

export const ReadingSchema = z.object({ at: z.number(), label: z.string(), credits: z.number().nullable() });
export type Reading = z.infer<typeof ReadingSchema>;

export const ChainPlanSchema = z.object({
  readSeconds: z.number(),
  slices: z.array(z.object({ start: z.number(), end: z.number(), frames: z.number().int(), generateFrames: z.number().int(), file: z.string() })),
});
export type ChainPlan = z.infer<typeof ChainPlanSchema>;

export const LedgerSchema = z.object({
  run: z.string(),
  /** The first balance read before the first paid call of this spike; never overwritten. */
  startBalance: z.number().nullable().default(null),
  readings: z.array(ReadingSchema).default([]),
  calls: z.record(z.string(), CallRecordSchema).default({}),
  chain: ChainPlanSchema.nullable().default(null),
});
export type Ledger = z.infer<typeof LedgerSchema>;

export function emptyLedger(run: string): Ledger {
  return { run, startBalance: null, readings: [], calls: {}, chain: null };
}

/** Records that may have reached a provider: these are the jobs counted against the 16. */
export function admittedJobs(ledger: Ledger): number {
  return Object.values(ledger.calls).filter((record) => record.sent).length;
}

/** Credits spent by the balance so far (start minus the latest reading), or null before the first reading. */
export function spentByBalance(ledger: Ledger): number | null {
  const latest = [...ledger.readings].reverse().find((reading) => reading.credits !== null);
  if (ledger.startBalance === null || !latest || latest.credits === null) return null;
  return Math.round((ledger.startBalance - latest.credits) * 100) / 100;
}

export type NextAction = { kind: "submit" } | { kind: "collect" } | { kind: "skip"; reason: string } | { kind: "uncertain"; reason: string };

/**
 * What to do with a call given its record. Nothing finished or failed is sent again (no paid
 * retry), except a call a local check stopped before it left the process. A Cloud job with a saved id is collected, which is free; anything else that may have left
 * the process is uncertain and stops the run: it is never resent by this script.
 */
export function nextAction(call: Pick<PlannedCall, "target">, record: CallRecord | undefined): NextAction {
  if (!record) return { kind: "submit" };
  if (record.status === "done") return { kind: "skip", reason: "done in an earlier invocation" };
  // Stopped by a local check before anything left the process: nothing was spent, so it may be sent after a fix.
  if (record.status === "failed" && !record.sent && record.message?.startsWith("not sent:")) return { kind: "submit" };
  if (record.status === "failed") return { kind: "skip", reason: `failed earlier (${record.message ?? "no reason"}); not retried` };
  if (call.target === "cloud" && record.providerRef) return { kind: "collect" };
  return {
    kind: "uncertain",
    reason:
      call.target === "router"
        ? "sent without a confirmed answer; check the Comfy usage page. This script never sends it again."
        : "sent without a saved job id; check the Comfy Cloud job list. This script never sends it again.",
  };
}

/** The readings as a Markdown table: each reading, the spend since the start, and the step that came before it. */
export function readingsTable(ledger: Ledger): string {
  const rows = ledger.readings.map((reading) => {
    const spent = ledger.startBalance !== null && reading.credits !== null ? (ledger.startBalance - reading.credits).toFixed(2) : "-";
    const when = new Date(reading.at).toLocaleString("sv-SE", { timeZone: "America/Chicago", hour12: false }).slice(0, 19);
    return `| ${when} | ${reading.label} | ${reading.credits?.toFixed(2) ?? "not read"} | ${spent} |`;
  });
  return ["| When (America/Chicago) | Reading | Balance (credits) | Spent since start |", "| --- | --- | --- | --- |", ...rows].join("\n");
}

// ---------------------------------------------------------------------------------------------
// The spike-only LTX 2.5 audio-to-video graph.

/** Node ids the runner binds and reads. */
export const A2V_NODES = { prompt: "5", latent: "8", save: "9", seed: "12", image: "22", audio: "30" } as const;

export interface A2vParams {
  prompt: string;
  frames: number;
  seed: number;
  prefix: string;
}

/**
 * LTX 2.5 audio to video, one stage at 576x1024: our `ltx-2.5-i2v` graph (same transformer, Gemma
 * encoder, VAEs, sigmas, sampler, start-image settings) with `LTXVEmptyLatentAudio` replaced by the
 * supplied audio, as Lightricks' `LTX-2.5_A2V_Two_Stage_Distilled.json` does it: the audio is encoded
 * with the LTX audio VAE (`LTXVAudioVAEEncode`), frozen with a zero noise mask (`SolidMask` value 0
 * into `SetLatentNoiseMask`), concatenated with the video latent, and only the video is decoded; the
 * original waveform from `LoadAudio` goes straight into `CreateVideo`. Not a catalog recipe.
 */
export function ltxA2vGraph(params: A2vParams): ApiGraph {
  return {
    "1": { class_type: "UNETLoader", inputs: { unet_name: "ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors", weight_dtype: "default" } },
    "2": { class_type: "CLIPLoader", inputs: { clip_name: "gemma4-12b-with-proj-ltx-2.5-bf16.safetensors", type: "ltxv", device: "default" } },
    "3": { class_type: "VAELoader", inputs: { vae_name: "ltx-2.5-video-vae-bf16.safetensors" } },
    "4": { class_type: "VAELoader", inputs: { vae_name: "ltx-2.5-audio-vae-bf16.safetensors" } },
    [A2V_NODES.prompt]: { class_type: "CLIPTextEncode", inputs: { text: params.prompt, clip: ["2", 0] } },
    "6": { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["2", 0] } },
    "7": { class_type: "LTXVConditioning", inputs: { positive: ["5", 0], negative: ["6", 0], frame_rate: LTX.fps } },
    [A2V_NODES.latent]: { class_type: "EmptyLTXVLatentVideo", inputs: { width: LTX.width, height: LTX.height, length: params.frames, batch_size: 1 } },
    [A2V_NODES.save]: { class_type: "SaveVideo", inputs: { video: ["21", 0], filename_prefix: params.prefix, format: "mp4", "format.codec": "h264" } },
    "11": { class_type: "LTXVConcatAVLatent", inputs: { video_latent: ["24", 0], audio_latent: ["33", 0] } },
    [A2V_NODES.seed]: { class_type: "RandomNoise", inputs: { noise_seed: params.seed } },
    "13": { class_type: "CFGGuider", inputs: { model: ["1", 0], positive: ["7", 0], negative: ["7", 1], cfg: 1 } },
    "14": { class_type: "KSamplerSelect", inputs: { sampler_name: "euler_ancestral" } },
    "15": { class_type: "ManualSigmas", inputs: { sigmas: "1.0, 0.99375, 0.9875, 0.98125, 0.975, 0.909375, 0.725, 0.421875, 0.0" } },
    "16": { class_type: "SamplerCustomAdvanced", inputs: { noise: ["12", 0], guider: ["13", 0], sampler: ["14", 0], sigmas: ["15", 0], latent_image: ["11", 0] } },
    "17": { class_type: "LTXVSeparateAVLatent", inputs: { av_latent: ["16", 0] } },
    "18": { class_type: "VAEDecodeTiled", inputs: { samples: ["17", 0], vae: ["3", 0], tile_size: 1024, overlap: 256, temporal_size: 128, temporal_overlap: 48 } },
    "21": { class_type: "CreateVideo", inputs: { images: ["18", 0], audio: [A2V_NODES.audio, 0], fps: LTX.fps, bit_depth: 8, color_space: "sRGB" } },
    [A2V_NODES.image]: { class_type: "LoadImage", inputs: { image: "input.png" } },
    "23": { class_type: "LTXVPreprocess", inputs: { image: ["22", 0], img_compression: 0 } },
    "24": { class_type: "LTXVImgToVideoInplace", inputs: { vae: ["3", 0], image: ["23", 0], latent: ["8", 0], strength: 0.85, bypass: false } },
    [A2V_NODES.audio]: { class_type: "LoadAudio", inputs: { audio: "voice.mp3" } },
    "31": { class_type: "LTXVAudioVAEEncode", inputs: { audio: [A2V_NODES.audio, 0], audio_vae: ["4", 0] } },
    "32": { class_type: "SolidMask", inputs: { value: 0, width: 1024, height: 1024 } },
    "33": { class_type: "SetLatentNoiseMask", inputs: { samples: ["31", 0], mask: ["32", 0] } },
  };
}

// ---------------------------------------------------------------------------------------------
// A graph against Comfy Cloud's object_info.

type InputSpec = [unknown, Record<string, unknown>?];
interface NodeInfo {
  input?: { required?: Record<string, InputSpec>; optional?: Record<string, InputSpec>; hidden?: Record<string, unknown> };
  output?: string[];
}

function typeOf(spec: InputSpec | undefined): string | undefined {
  if (!spec) return undefined;
  return Array.isArray(spec[0]) ? "COMBO" : typeof spec[0] === "string" ? spec[0] : undefined;
}

/** The options of a dynamic combo (`format` on SaveVideo): its keys and the inputs each key adds. */
function dynamicOptions(spec: InputSpec | undefined): { key: string; inputs: Record<string, InputSpec> }[] {
  const options = (spec?.[1] as { options?: unknown } | undefined)?.options;
  if (!Array.isArray(options)) return [];
  return options
    .filter((option): option is { key: string; inputs?: { required?: Record<string, InputSpec>; optional?: Record<string, InputSpec> } } => typeof option === "object" && option !== null && "key" in option)
    .map((option) => ({ key: option.key, inputs: { ...(option.inputs?.required ?? {}), ...(option.inputs?.optional ?? {}) } }));
}

/**
 * What Comfy Cloud's `object_info` says about a graph. Errors: an unknown node class, a missing
 * required input, a link to a missing node or output, a link whose type does not fit the input, a
 * combo value (a model file, a sampler) that is not among the options, or a number outside its
 * range; any of these fails Cloud's validation, which runs before billing. Warnings: an input the
 * class does not declare, which ComfyUI ignores. Upload combos (LoadImage, LoadAudio) list only the
 * account's own uploads and are not checked.
 */
export function objectInfoCheck(graph: ApiGraph, info: Record<string, unknown>): { errors: string[]; warnings: string[] } {
  const problems: string[] = [];
  const warnings: string[] = [];
  for (const [id, node] of Object.entries(graph)) {
    const entry = info[node.class_type] as NodeInfo | undefined;
    if (!entry) {
      problems.push(`node ${id}: ${node.class_type} is not on this backend`);
      continue;
    }
    const required = entry.input?.required ?? {};
    const optional = entry.input?.optional ?? {};
    const known: Record<string, InputSpec> = { ...required, ...optional };
    // A dynamic combo's chosen key adds its own inputs as "<name>.<input>".
    for (const [name, spec] of Object.entries(known)) {
      if (typeOf(spec) !== "COMFY_DYNAMICCOMBO_V3") continue;
      const chosen = dynamicOptions(spec).find((option) => option.key === node.inputs[name]);
      if (!chosen) {
        if (name in node.inputs) problems.push(`node ${id} (${node.class_type}).${name}: ${JSON.stringify(node.inputs[name])} is not one of ${dynamicOptions(spec).map((option) => option.key).join(", ")}`);
        continue;
      }
      for (const [sub, subSpec] of Object.entries(chosen.inputs)) known[`${name}.${sub}`] = subSpec;
    }
    for (const name of Object.keys(required)) if (!(name in node.inputs)) problems.push(`node ${id} (${node.class_type}): missing required ${name}`);
    for (const [name, value] of Object.entries(node.inputs)) {
      const spec = known[name];
      if (!spec) {
        warnings.push(`node ${id} (${node.class_type}): no input named ${name}, so ComfyUI ignores it`);
        continue;
      }
      const wanted = typeOf(spec);
      if (Array.isArray(value)) {
        const [from, slot] = value as [unknown, unknown];
        const source = typeof from === "string" ? graph[from] : undefined;
        const outputs = source ? (info[source.class_type] as NodeInfo | undefined)?.output : undefined;
        if (!source) problems.push(`node ${id}.${name}: links to missing node ${String(from)}`);
        else if (!outputs || typeof slot !== "number" || slot < 0 || slot >= outputs.length) problems.push(`node ${id}.${name}: ${source.class_type} has no output ${String(slot)}`);
        else if (wanted && wanted !== "*" && outputs[slot] !== "*" && !wanted.split(",").includes(outputs[slot])) problems.push(`node ${id}.${name}: takes ${wanted}, gets ${outputs[slot]} from ${source.class_type}`);
        continue;
      }
      const limits = spec[1] as { min?: number; max?: number; image_upload?: boolean; audio_upload?: boolean } | undefined;
      // Combos list strings (model files) and sometimes numbers (CreateVideo's bit_depth: "auto", 8, 10).
      const raw = wanted === "COMBO" ? (Array.isArray(spec[0]) ? spec[0] : (limits as { options?: unknown } | undefined)?.options) : undefined;
      const options = Array.isArray(raw) ? raw : undefined;
      const upload = !!limits?.image_upload || !!limits?.audio_upload;
      if (options && options.length && !upload && !options.includes(value)) problems.push(`node ${id} (${node.class_type}).${name}: ${JSON.stringify(value)} is not available`);
      if (typeof value === "number" && limits) {
        if (limits.min !== undefined && value < limits.min) problems.push(`node ${id} (${node.class_type}).${name}: ${value} is under ${limits.min}`);
        if (limits.max !== undefined && value > limits.max) problems.push(`node ${id} (${node.class_type}).${name}: ${value} is over ${limits.max}`);
      }
    }
  }
  return { errors: problems, warnings };
}

/** The object_info entries a set of graphs needs, for the offline fixture. */
export function objectInfoSubset(graphs: readonly ApiGraph[], info: Record<string, unknown>): Record<string, unknown> {
  const classes = new Set(graphs.flatMap((graph) => Object.values(graph).map((node) => node.class_type)));
  return Object.fromEntries([...classes].sort().filter((name) => name in info).map((name) => [name, info[name]]));
}
