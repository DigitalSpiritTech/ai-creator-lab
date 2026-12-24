/**
 * Output verification and atomic commits: temp file, decode check, rename, SHA-256.
 * ffprobe and ffmpeg come from FFPROBE_PATH or FFMPEG_PATH, else the binaries bundled with the
 * install (`ffmpeg-static` and `@derhuerst/ffprobe-static`), else Homebrew's ffmpeg-full, else PATH.
 * `ffmpeg-static` is pinned to 5.2.0 (FFmpeg 6.0, release b6.0): its builds have drawtext on every
 * platform, where 5.3.0's Linux build (FFmpeg 7.0.2 without libharfbuzz) has none. The packages
 * download their binaries by release tag with no checksum, so a bundled binary runs only after its
 * SHA-256 matches `BUNDLED_CHECKSUMS` for this platform (checked once per file).
 * @packageDocumentation
 */
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { mkdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { promisify } from "node:util";
import bundledFfprobe from "@derhuerst/ffprobe-static";
import bundledFfmpeg from "ffmpeg-static";
import sharp from "sharp";
import { z } from "zod";
import { jobError, ExecutorFailure } from "./jobs";
import type { RetrieveDestination, RetrievedFile } from "./types";
import { childEnv } from "./process";
import { BUNDLED_CHECKSUMS, type BundledChecksum, checksumKey } from "./media-checksums";

const execute = promisify(execFile);

/**
 * Homebrew ships a lean `ffmpeg` on PATH and a keg-only `ffmpeg-full` (with drawtext for
 * captions) beside it. When nothing is configured or bundled and the full build is installed, it wins.
 */
const HOMEBREW_FULL = ["/opt/homebrew/opt/ffmpeg-full/bin", "/usr/local/opt/ffmpeg-full/bin"];

/** Where the ffmpeg and ffprobe in use came from, for the Settings report. */
export type MediaToolSource = "environment" | "bundled" | "homebrew-full" | "path";

/**
 * The binary `npm ci` downloaded for this platform (macOS arm64 and x64, Linux x64, arm64, arm,
 * and ia32, Windows x64). Null when the platform has none or the install scripts were skipped.
 */
function bundled(tool: "ffmpeg" | "ffprobe"): string | null {
  const path = tool === "ffmpeg" ? bundledFfmpeg : bundledFfprobe;
  return path && existsSync(path) ? path : null;
}

export type BundledCheck = { ok: true } | { ok: false; reason: string };

/** SHA-256 of a file read in chunks, without holding it in memory. */
function fileSha256(path: string): string {
  const hash = createHash("sha256");
  const buffer = Buffer.alloc(4 * 1024 * 1024);
  const descriptor = openSync(path, "r");
  try {
    for (let read = readSync(descriptor, buffer); read > 0; read = readSync(descriptor, buffer)) hash.update(buffer.subarray(0, read));
  } finally {
    closeSync(descriptor);
  }
  return hash.digest("hex");
}

const checked = new Map<string, BundledCheck>();

/**
 * Whether a bundled binary is the one recorded for this platform: same size and SHA-256. Each file
 * (by path, size, and modification time) is hashed once per process. A platform with no recorded
 * checksum is refused too, since nothing vouches for what was downloaded there.
 */
export function checkBundledBinary(
  tool: "ffmpeg" | "ffprobe",
  path: string,
  options: { platform?: string; arch?: string; table?: Readonly<Record<string, BundledChecksum>> } = {},
): BundledCheck {
  const key = checksumKey(tool, options.platform, options.arch);
  const expected = (options.table ?? BUNDLED_CHECKSUMS)[key];
  const advice = `Run npm ci again to download it afresh, or set ${tool === "ffmpeg" ? "FFMPEG_PATH" : "FFPROBE_PATH"} in .env.local to an ${tool} you trust.`;
  if (!expected) return { ok: false, reason: `No checksum is recorded for the bundled ${tool} on ${key.slice(tool.length + 1)}, so it was not run. Set ${tool === "ffmpeg" ? "FFMPEG_PATH" : "FFPROBE_PATH"} in .env.local to an ${tool} you trust.` };
  let stats;
  try {
    stats = statSync(path);
  } catch {
    return { ok: false, reason: `The bundled ${tool} could not be read. ${advice}` };
  }
  const memo = `${path}\n${stats.size}\n${stats.mtimeMs}\n${expected.sha256}`;
  const known = checked.get(memo);
  if (known) return known;
  const matches = stats.size === expected.size && fileSha256(path) === expected.sha256;
  const result: BundledCheck = matches
    ? { ok: true }
    : { ok: false, reason: `The bundled ${tool} does not match the SHA-256 recorded for release ${expected.release} on ${key.slice(tool.length + 1)}, so it was not run. ${advice}` };
  checked.set(memo, result);
  return result;
}

const warned = new Set<string>();

/**
 * One tool's path and where it came from: FFMPEG_PATH or FFPROBE_PATH, the bundled binary when its
 * checksum matches, Homebrew's ffmpeg-full, or PATH. A bundled binary that fails its check is never
 * run; `warning` says why (also logged once), and the next candidate is used.
 */
export function resolveMediaTool(
  tool: "ffmpeg" | "ffprobe",
  options: { bundledPath?: string | null; platform?: string; arch?: string; table?: Readonly<Record<string, BundledChecksum>> } = {},
): { path: string; source: MediaToolSource; warning?: string } {
  const configured = process.env[tool === "ffmpeg" ? "FFMPEG_PATH" : "FFPROBE_PATH"]?.trim();
  if (configured) return { path: configured, source: "environment" };
  let warning: string | undefined;
  const shipped = options.bundledPath !== undefined ? options.bundledPath : bundled(tool);
  if (shipped) {
    const check = checkBundledBinary(tool, shipped, options);
    if (check.ok) return { path: shipped, source: "bundled" };
    warning = check.reason;
    if (!warned.has(warning)) {
      warned.add(warning);
      console.warn(`[media] ${warning}`);
    }
  }
  for (const directory of HOMEBREW_FULL) {
    const candidate = `${directory}/${tool}`;
    if (existsSync(candidate)) return { path: candidate, source: "homebrew-full", ...(warning ? { warning } : {}) };
  }
  return { path: tool, source: "path", ...(warning ? { warning } : {}) };
}

export function ffprobePath(): string {
  return resolveMediaTool("ffprobe").path;
}

export function ffmpegPath(): string {
  return resolveMediaTool("ffmpeg").path;
}

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Absolute and relative paths for one output, refusing folders that escape the root. */
export function outputLocation(destination: RetrieveDestination, name: string): { absolute: string; relative: string } {
  if (!/^[\w-]+(\/[\w-]+)*$/.test(destination.folder)) throw new ExecutorFailure(jobError("invalid", "The output folder must be a plain relative path."));
  const root = resolve(destination.root);
  const absolute = resolve(root, destination.folder, name);
  if (!absolute.startsWith(root + sep)) throw new ExecutorFailure(jobError("invalid", "The output folder must stay inside the data directory."));
  return { absolute, relative: `${destination.folder}/${name}` };
}

/** A temp path beside the final location so the rename stays on one filesystem. */
export async function tempBeside(absolute: string): Promise<string> {
  await mkdir(dirname(absolute), { recursive: true });
  return `${absolute}.${randomUUID()}.tmp`;
}

export interface ImageInfo {
  mime: "image/png" | "image/jpeg" | "image/webp";
  width: number;
  height: number;
}

/** Decodes an image fully and reports its format and size. */
export async function probeImage(path: string): Promise<ImageInfo> {
  const image = sharp(path, { failOn: "warning", limitInputPixels: 40_000_000 });
  const info = await image.metadata();
  await image.stats();
  const mime = info.format === "png" ? "image/png" : info.format === "jpeg" ? "image/jpeg" : info.format === "webp" ? "image/webp" : undefined;
  if (!mime || !info.width || !info.height || (info.pages ?? 1) !== 1) throw new Error("Unsupported image output.");
  return { mime, width: info.width, height: info.height };
}

const ProbeSchema = z.object({
  streams: z.array(
    z.object({
      codec_type: z.string(),
      codec_name: z.string().optional(),
      width: z.number().optional(),
      height: z.number().optional(),
      avg_frame_rate: z.string().optional(),
      nb_read_frames: z.string().optional(),
      nb_frames: z.string().optional(),
      duration: z.string().optional(),
    }),
  ),
  format: z.object({ duration: z.string().optional(), format_name: z.string().optional() }),
});

export interface VideoInfo {
  codec: string;
  width: number;
  height: number;
  frames: number;
  fps: number;
  durationSeconds: number;
  hasAudio: boolean;
}

/** Probes an MP4 (counting decoded frames) and decodes it once end to end. */
export async function probeVideo(path: string): Promise<VideoInfo> {
  const { stdout } = await execute(ffprobePath(), ["-v", "error", "-count_frames", "-show_streams", "-show_format", "-of", "json", path], {
    env: childEnv(),
    timeout: 60_000,
    maxBuffer: 1_000_000,
  });
  const probe = ProbeSchema.parse(JSON.parse(stdout));
  const video = probe.streams.find((stream) => stream.codec_type === "video");
  const audio = probe.streams.find((stream) => stream.codec_type === "audio");
  if (!video?.width || !video.height || !video.codec_name) throw new Error("No video stream.");
  const [numerator, denominator] = (video.avg_frame_rate ?? "0/0").split("/").map(Number);
  const fps = denominator ? numerator / denominator : 0;
  const frames = Number(video.nb_read_frames ?? video.nb_frames);
  const durationSeconds = Number(video.duration ?? probe.format.duration);
  if (!Number.isInteger(frames) || frames <= 0 || !(fps > 0) || !(durationSeconds > 0)) throw new Error("Unreadable video timing.");
  await execute(ffmpegPath(), ["-nostdin", "-v", "error", "-xerror", "-i", path, "-f", "null", "-"], { env: childEnv(), timeout: 120_000, maxBuffer: 1_000_000 });
  return { codec: video.codec_name, width: video.width, height: video.height, frames, fps, durationSeconds, hasAudio: !!audio };
}

export const EMPTY_OUTPUT_CODE = "empty_output";
export const EMPTY_OUTPUT_MESSAGE = "The model returned a black or empty output";
export const EMPTY_OUTPUT_NOTICE =
  "The model returned a black or empty output; the credits for it were spent. One automatic retry with a new seed follows when the recipe takes a seed and the allowance permits.";

/** Mean luma below this (full range, 0 to 255) counts as black. */
const BLACK_LUMA = 4;
/** A frame whose luma spans no more than this is flat. */
const FLAT_RANGE = 4;

export interface LumaSample {
  avg: number;
  min: number;
  max: number;
}

/**
 * Luma statistics (full range) from ffmpeg `signalstats`: five frames spread across a video, or the
 * single frame of an image.
 */
export async function sampleLuma(path: string, frames?: number): Promise<LumaSample[]> {
  const step = frames && frames > 1 ? Math.max(1, Math.ceil(frames / 5)) : 1;
  const filters = [...(frames && frames > 1 ? [`select=not(mod(n\\,${step}))`] : []), "scale=out_range=full", "format=yuvj444p", "signalstats", "metadata=print"];
  const { stderr } = await execute(ffmpegPath(), ["-nostdin", "-hide_banner", "-nostats", "-v", "info", "-i", path, "-vf", filters.join(","), "-an", "-f", "null", "-"], {
    env: childEnv(),
    timeout: 120_000,
    maxBuffer: 8_000_000,
  });
  const samples: LumaSample[] = [];
  let current: Partial<LumaSample> = {};
  for (const match of stderr.matchAll(/lavfi\.signalstats\.(YMIN|YAVG|YMAX)=([\d.]+)/g)) {
    const key = match[1] === "YMIN" ? "min" : match[1] === "YAVG" ? "avg" : "max";
    current[key] = Number(match[2]);
    if (current.min !== undefined && current.avg !== undefined && current.max !== undefined) {
      samples.push(current as LumaSample);
      current = {};
    }
  }
  if (!samples.length) throw new Error("No luma statistics.");
  return samples.slice(0, 5);
}

/** Black (mean luma under 4) or blank (every sample flat and identical). */
export function looksEmpty(samples: LumaSample[]): boolean {
  const mean = samples.reduce((sum, sample) => sum + sample.avg, 0) / samples.length;
  if (mean < BLACK_LUMA) return true;
  const flat = samples.every((sample) => sample.max - sample.min <= FLAT_RANGE);
  const averages = samples.map((sample) => sample.avg);
  return flat && Math.max(...averages) - Math.min(...averages) <= 1;
}

/** Fails a black or blank output as a provider failure; the run may retry it once with a new seed. */
export async function assertNotEmpty(path: string, frames?: number): Promise<void> {
  const samples = await sampleLuma(path, frames).catch(() => {
    throw new ExecutorFailure(jobError("provider", "The output's pixels could not be read. Check that ffmpeg is installed.", true));
  });
  if (looksEmpty(samples)) throw new ExecutorFailure(jobError("provider", EMPTY_OUTPUT_MESSAGE, true, EMPTY_OUTPUT_CODE));
}

/** Whether a failure is the black-or-empty verdict, which is final for the job even though it is retryable. */
export function isEmptyOutput(error: { providerCode?: string }): boolean {
  return error.providerCode === EMPTY_OUTPUT_CODE;
}

/** Audio too short to be speech: a node that failed without saying so, so never retried. */
export const NO_SPEECH_CODE = "no_speech";
export const NO_SPEECH_MESSAGE =
  "The model returned no speech: its audio is too short to be a word, which is how a voice node fails without reporting an error. The credits for it were spent. It was not retried, since a new seed would fail the same way; try another recipe or voice sample.";
/** Audio of a speech's length with nothing in it: may be a bad seed, so one retry follows. */
export const SILENT_OUTPUT_CODE = "silent_output";
export const SILENT_OUTPUT_MESSAGE = "The model returned no speech, only silence; the credits for it were spent.";
/** Shorter than any spoken word. */
const MIN_SPEECH_SECONDS = 0.1;

/**
 * Whether one automatic run with a new seed may fix a failure: a black or empty picture, or silent
 * audio. Never audio too short to be speech.
 */
export function retriesWithNewSeed(error: { providerCode?: string }): boolean {
  return isEmptyOutput(error) || error.providerCode === SILENT_OUTPUT_CODE;
}

/** What a finished output must look like; unset fields are not checked. */
export interface AudioInfo {
  mime: "audio/flac" | "audio/mpeg" | "audio/wav";
  codec: string;
  durationSeconds: number;
}

/** Reads an audio file's codec and length with ffprobe and checks ffmpeg can decode it. */
export async function probeAudio(path: string): Promise<AudioInfo> {
  const { stdout } = await execute(ffprobePath(), ["-v", "error", "-show_streams", "-show_format", "-of", "json", path], { env: childEnv(), timeout: 60_000, maxBuffer: 1_000_000 });
  const probe = ProbeSchema.parse(JSON.parse(stdout));
  const audio = probe.streams.find((stream) => stream.codec_type === "audio");
  if (!audio?.codec_name || probe.streams.some((stream) => stream.codec_type === "video")) throw new Error("Not an audio file.");
  const durationSeconds = Number(audio.duration ?? probe.format.duration);
  if (!(durationSeconds > 0)) throw new Error("Unreadable audio length.");
  const container = probe.format.format_name ?? "";
  const mime = container.includes("flac") ? "audio/flac" : container.includes("mp3") ? "audio/mpeg" : container.includes("wav") ? "audio/wav" : undefined;
  if (!mime) throw new Error(`Unsupported audio container ${container}.`);
  await execute(ffmpegPath(), ["-nostdin", "-v", "error", "-xerror", "-i", path, "-f", "null", "-"], { env: childEnv(), timeout: 120_000, maxBuffer: 1_000_000 });
  return { mime, codec: audio.codec_name, durationSeconds };
}

const DECODE_RATE = 24_000;

/**
 * An audio file's decoded length in seconds. An MP3's container counts the encoder's padding (a
 * 4.99 s recording probes as 5.04 s), so a check against a minimum must count decoded samples.
 */
export async function decodedAudioSeconds(path: string): Promise<number> {
  const { stdout } = await execute(ffmpegPath(), ["-nostdin", "-v", "error", "-i", path, "-vn", "-ac", "1", "-ar", String(DECODE_RATE), "-f", "s16le", "-"], {
    env: childEnv(),
    timeout: 120_000,
    maxBuffer: 32_000_000,
    encoding: "buffer",
  });
  return stdout.length / 2 / DECODE_RATE;
}

/**
 * The sound of a recording (a take's MP4 with AAC, or an audio file) as mono 44.1 kHz FLAC, the form
 * the December 17 transcription runs sent through LoadAudio. Throws when there is no sound to take.
 */
export async function extractAudioFlac(source: string, target: string): Promise<void> {
  await execute(ffmpegPath(), ["-nostdin", "-v", "error", "-y", "-i", source, "-vn", "-ac", "1", "-ar", "44100", "-c:a", "flac", target], {
    env: childEnv(),
    timeout: 120_000,
    maxBuffer: 1_000_000,
  });
}

const SILENT_DB = -50;

/** Mean loudness in dBFS, from ffmpeg's volumedetect. */
export async function meanVolumeDb(path: string): Promise<number> {
  const { stderr } = await execute(ffmpegPath(), ["-nostdin", "-hide_banner", "-nostats", "-v", "info", "-i", path, "-af", "volumedetect", "-vn", "-f", "null", "-"], {
    env: childEnv(),
    timeout: 120_000,
    maxBuffer: 4_000_000,
  });
  const match = /mean_volume:\s*(-?[\d.]+|-inf)\s*dB/.exec(stderr);
  if (!match) throw new Error("No volume statistics.");
  return match[1] === "-inf" ? -Infinity : Number(match[1]);
}

export async function assertNotSilent(path: string): Promise<void> {
  const mean = await meanVolumeDb(path).catch(() => {
    throw new ExecutorFailure(jobError("provider", "The output's audio could not be read. Check that ffmpeg is installed.", true));
  });
  // Not retryable as a retrieval (the same file would come back); the run may retry with a new seed.
  if (mean < SILENT_DB) throw new ExecutorFailure(jobError("provider", SILENT_OUTPUT_MESSAGE, false, SILENT_OUTPUT_CODE));
}

export interface OutputExpectation {
  media: "image" | "video" | "audio";
  width?: number;
  height?: number;
  /** Aspect ratio (width / height) within 3 percent, for providers that pick their own pixel size. */
  ratio?: number;
  frames?: number;
  fps?: number;
  /** Video length in seconds, within half a second or 5 percent, whichever is larger (an upscale keeps its clip's length). */
  durationSeconds?: number;
  /** The video must carry a sound track (an upscale of a clip that had one). */
  requireAudio?: boolean;
}

/** How far a video's length may drift from the expected length and still count as the same length. */
export function durationTolerance(seconds: number): number {
  return Math.max(0.5, seconds * 0.05);
}

/**
 * Verifies a temp file against the expectation, then renames it into place.
 * The temp file is always removed; a failed check never leaves a partial output behind.
 */
export async function commitOutput(temporary: string, absolute: string, relative: string, expected: OutputExpectation): Promise<RetrievedFile> {
  try {
    let output: RetrievedFile;
    const bytes = await readFile(temporary);
    if (expected.media === "image") {
      const info = await probeImage(temporary).catch(() => {
        throw new ExecutorFailure(jobError("provider", "The image output could not be decoded.", true));
      });
      assertSize(info.width, info.height, expected);
      await assertNotEmpty(temporary);
      output = { relativePath: relative, mime: info.mime, width: info.width, height: info.height, sha256: sha256(bytes) };
    } else if (expected.media === "audio") {
      const info = await probeAudio(temporary).catch(() => {
        throw new ExecutorFailure(jobError("provider", "The audio output could not be decoded. Check that ffmpeg and ffprobe are installed.", true));
      });
      if (info.durationSeconds < MIN_SPEECH_SECONDS) throw new ExecutorFailure(jobError("provider", NO_SPEECH_MESSAGE, false, NO_SPEECH_CODE));
      await assertNotSilent(temporary);
      output = { relativePath: relative, mime: info.mime, width: 0, height: 0, sha256: sha256(bytes), audio: { durationSeconds: info.durationSeconds, codec: info.codec } };
    } else {
      const info = await probeVideo(temporary).catch(() => {
        throw new ExecutorFailure(jobError("provider", "The video output could not be decoded. Check that ffmpeg and ffprobe are installed.", true));
      });
      assertSize(info.width, info.height, expected);
      if (info.codec !== "h264") throw new ExecutorFailure(jobError("provider", `The video output uses ${info.codec}, not H.264.`, false));
      if (expected.frames !== undefined && Math.abs(info.frames - expected.frames) > 1) {
        throw new ExecutorFailure(jobError("provider", `The video has ${info.frames} frames; ${expected.frames} were requested.`, false));
      }
      if (expected.fps !== undefined && Math.abs(info.fps - expected.fps) > 0.05) {
        throw new ExecutorFailure(jobError("provider", `The video plays at ${info.fps.toFixed(2)} fps; ${expected.fps} was requested.`, false));
      }
      if (expected.durationSeconds !== undefined && Math.abs(info.durationSeconds - expected.durationSeconds) > durationTolerance(expected.durationSeconds)) {
        throw new ExecutorFailure(jobError("provider", `The video is ${info.durationSeconds.toFixed(2)} s long; the clip sent was ${expected.durationSeconds.toFixed(2)} s.`, false));
      }
      if (expected.requireAudio && !info.hasAudio) {
        throw new ExecutorFailure(jobError("provider", "The video came back without its sound; the clip sent had sound.", false));
      }
      await assertNotEmpty(temporary, info.frames);
      output = {
        relativePath: relative,
        mime: "video/mp4",
        width: info.width,
        height: info.height,
        sha256: sha256(bytes),
        video: { frames: info.frames, fps: info.fps, durationSeconds: info.durationSeconds, hasAudio: info.hasAudio },
      };
    }
    await rename(temporary, absolute);
    return output;
  } finally {
    await rm(temporary, { force: true });
  }
}

function assertSize(width: number, height: number, expected: OutputExpectation): void {
  if (expected.width !== undefined && expected.height !== undefined && (width !== expected.width || height !== expected.height)) {
    throw new ExecutorFailure(jobError("provider", `The output is ${width}x${height}; ${expected.width}x${expected.height} was requested.`, false));
  }
  if (expected.ratio !== undefined && Math.abs(width / height - expected.ratio) > expected.ratio * 0.03) {
    throw new ExecutorFailure(jobError("provider", `The output is ${width}x${height}, which does not match the requested aspect ratio.`, false));
  }
}

/** File extension for a verified output mime type. */
export function extensionFor(mime: string): string {
  if (mime === "video/mp4") return "mp4";
  if (mime === "image/jpeg") return "jpg";
  if (mime === "image/webp") return "webp";
  if (mime === "image/svg+xml") return "svg";
  if (mime === "audio/flac") return "flac";
  if (mime === "audio/mpeg") return "mp3";
  if (mime === "audio/wav") return "wav";
  return "png";
}
