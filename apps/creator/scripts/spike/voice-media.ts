/**
 * Local media work for the voice consistency spike (`./voice`, TASKS B40), all with the bundled
 * ffmpeg and ffprobe run under `childEnv()` (no keys): decoding to samples, the PCM checksums the
 * December 21 export check used, ebur128 loudness, volumedetect, frame grabs, contact sheets, the
 * line slices of a read, and the join of a chain whose sound is the read itself. Free; nothing here
 * reaches the network.
 * @packageDocumentation
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { promisify } from "node:util";
import sharp, { type OverlayOptions } from "sharp";
import { ffmpegPath, ffprobePath } from "@creator-lab/executors/media";
import { childEnv } from "@creator-lab/executors/process";

const execute = promisify(execFile);

async function ffmpegBuffer(args: string[]): Promise<Buffer> {
  const { stdout } = await execute(ffmpegPath(), ["-nostdin", "-hide_banner", "-nostats", "-v", "error", ...args], { env: childEnv(), timeout: 300_000, maxBuffer: 512_000_000, encoding: "buffer" });
  return stdout;
}

async function ffmpegStderr(args: string[]): Promise<string> {
  const { stderr } = await execute(ffmpegPath(), ["-nostdin", "-hide_banner", "-nostats", ...args], { env: childEnv(), timeout: 300_000, maxBuffer: 64_000_000 });
  return stderr;
}

const range = (start?: number, duration?: number) => [...(start !== undefined ? ["-ss", start.toFixed(4)] : []), ...(duration !== undefined ? ["-t", duration.toFixed(4)] : [])];

/** The first audio stream as mono float samples at `rate` (resampled by ffmpeg), optionally one span of it. */
export async function decodeMono(path: string, rate: number, span: { start?: number; duration?: number } = {}): Promise<Float32Array> {
  const bytes = await ffmpegBuffer([...range(span.start, span.duration), "-i", path, "-map", "0:a:0", "-ac", "1", "-ar", String(rate), "-f", "f32le", "-c:a", "pcm_f32le", "-"]);
  return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

export interface StreamFacts {
  container: string;
  durationSeconds: number;
  video: { codec: string; width: number; height: number; fps: number; frames: number | null; durationSeconds: number | null } | null;
  audio: { codec: string; sampleRate: number; channels: number; durationSeconds: number | null; bitRate: number | null } | null;
}

/** What ffprobe says about a file (frames counted for video). */
export async function streamFacts(path: string): Promise<StreamFacts> {
  const { stdout } = await execute(ffprobePath(), ["-v", "error", "-count_frames", "-show_streams", "-show_format", "-of", "json", path], { env: childEnv(), timeout: 120_000, maxBuffer: 8_000_000 });
  const probe = JSON.parse(stdout) as { streams: Record<string, string | number | undefined>[]; format: Record<string, string | undefined> };
  const video = probe.streams.find((stream) => stream.codec_type === "video");
  const audio = probe.streams.find((stream) => stream.codec_type === "audio");
  const number = (value: unknown) => (value === undefined || value === "N/A" ? null : Number(value));
  const [numerator, denominator] = String(video?.avg_frame_rate ?? "0/1").split("/").map(Number);
  return {
    container: probe.format.format_name ?? "",
    durationSeconds: Number(probe.format.duration ?? 0),
    video: video
      ? { codec: String(video.codec_name), width: Number(video.width), height: Number(video.height), fps: denominator ? numerator / denominator : 0, frames: number(video.nb_read_frames ?? video.nb_frames), durationSeconds: number(video.duration) }
      : null,
    audio: audio ? { codec: String(audio.codec_name), sampleRate: Number(audio.sample_rate), channels: Number(audio.channels), durationSeconds: number(audio.duration), bitRate: number(audio.bit_rate) } : null,
  };
}

export interface PcmComparison {
  /** Both decoded at their own rate and channel count, as signed 16-bit. */
  reference: { sampleRate: number; channels: number; samples: number; md5: string };
  candidate: { sampleRate: number; channels: number; samples: number; md5: string };
  /** The whole decoded streams are the same bytes. */
  identical: boolean;
  /** The candidate's first `reference.samples` samples are the reference's, byte for byte (an MP4 adds the MP3 encoder's end padding). */
  prefixIdentical: boolean;
  /** MD5 of the candidate's first `reference.samples` samples. */
  prefixMd5: string | null;
  /** First differing sample (per channel), or null. */
  firstDifference: number | null;
  /** Why the two cannot be compared sample for sample (another rate or channel count), or null. */
  incomparable: string | null;
}

/** Decoded PCM of a candidate (a clip's sound) against a reference (the read it was made from), without resampling. */
export async function pcmCompare(reference: string, candidate: string): Promise<PcmComparison> {
  const decode = async (path: string) => {
    const facts = await streamFacts(path);
    if (!facts.audio) throw new Error(`${path} has no audio stream.`);
    const bytes = await ffmpegBuffer(["-i", path, "-map", "0:a:0", "-f", "s16le", "-c:a", "pcm_s16le", "-"]);
    return { bytes, sampleRate: facts.audio.sampleRate, channels: facts.audio.channels };
  };
  const md5 = (bytes: Buffer) => createHash("md5").update(bytes).digest("hex");
  const a = await decode(reference);
  const b = await decode(candidate);
  const describe = (side: typeof a) => ({ sampleRate: side.sampleRate, channels: side.channels, samples: side.bytes.length / 2 / side.channels, md5: md5(side.bytes) });
  const incomparable = a.sampleRate !== b.sampleRate || a.channels !== b.channels ? `${a.sampleRate} Hz x ${a.channels} against ${b.sampleRate} Hz x ${b.channels}: not the same samples without a resample or remix` : null;
  let firstDifference: number | null = null;
  if (!incomparable) {
    const length = Math.min(a.bytes.length, b.bytes.length);
    for (let index = 0; index < length; index += 2) {
      if (a.bytes[index] !== b.bytes[index] || a.bytes[index + 1] !== b.bytes[index + 1]) {
        firstDifference = index / 2 / a.channels;
        break;
      }
    }
    if (firstDifference === null && a.bytes.length > b.bytes.length) firstDifference = b.bytes.length / 2 / a.channels;
  }
  const prefix = !incomparable && b.bytes.length >= a.bytes.length ? b.bytes.subarray(0, a.bytes.length) : null;
  return {
    reference: describe(a),
    candidate: describe(b),
    identical: !incomparable && a.bytes.equals(b.bytes),
    prefixIdentical: !!prefix && prefix.equals(a.bytes),
    prefixMd5: prefix ? md5(prefix) : null,
    firstDifference,
    incomparable,
  };
}

/** Integrated loudness (LUFS) and loudness range (LU) from ffmpeg's ebur128, for the whole file or one span. */
export async function ebur128(path: string, span: { start?: number; duration?: number } = {}): Promise<{ integratedLufs: number; rangeLu: number }> {
  const stderr = await ffmpegStderr(["-v", "info", ...range(span.start, span.duration), "-i", path, "-map", "0:a:0", "-af", "ebur128", "-f", "null", "-"]);
  const summary = stderr.slice(stderr.lastIndexOf("Summary:"));
  const integrated = /I:\s*(-?[\d.]+|-inf)\s*LUFS/.exec(summary);
  const lra = /LRA:\s*(-?[\d.]+)\s*LU/.exec(summary);
  if (!integrated) throw new Error("ebur128 printed no summary.");
  return { integratedLufs: integrated[1] === "-inf" ? -Infinity : Number(integrated[1]), rangeLu: lra ? Number(lra[1]) : Number.NaN };
}

/** Mean volume in dBFS from volumedetect, for the whole file or one span. */
export async function meanVolume(path: string, span: { start?: number; duration?: number } = {}): Promise<number> {
  const stderr = await ffmpegStderr(["-v", "info", ...range(span.start, span.duration), "-i", path, "-map", "0:a:0", "-af", "volumedetect", "-f", "null", "-"]);
  const match = /mean_volume:\s*(-?[\d.]+|-inf)\s*dB/.exec(stderr);
  if (!match) throw new Error("volumedetect printed nothing.");
  return match[1] === "-inf" ? -Infinity : Number(match[1]);
}

/** One video frame as PNG bytes, at a time in seconds (accurate seek). */
export async function frameAt(path: string, seconds: number): Promise<Buffer> {
  return ffmpegBuffer(["-i", path, "-ss", seconds.toFixed(4), "-map", "0:v:0", "-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "-"]);
}

/** The frame with this index (0-based) as PNG bytes. */
export async function frameByIndex(path: string, index: number): Promise<Buffer> {
  return ffmpegBuffer(["-i", path, "-map", "0:v:0", "-vf", `select=eq(n\\,${index})`, "-fps_mode", "passthrough", "-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "-"]);
}

export interface SheetTile {
  png: Buffer;
  /** One or two short lines under the picture. */
  label: string[];
}

const escapeXml = (text: string) => text.replace(/[<>&"']/g, (char) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[char]!);

/**
 * A grid of tiles (4 across), each picture scaled to `tileWidth` (optionally cropped first to
 * `crop`, in the frame's pixels) with its label lines under it, and a title line on top. JPEG.
 */
export async function contactSheet(tiles: readonly SheetTile[], out: string, options: { title: string; tileWidth: number; crop?: { left: number; top: number; width: number; height: number }; columns?: number }): Promise<void> {
  const columns = options.columns ?? 4;
  const pictures = await Promise.all(
    tiles.map(async (tile) => {
      let image = sharp(tile.png);
      if (options.crop) image = image.extract(options.crop);
      const resized = await image.resize({ width: options.tileWidth }).png().toBuffer({ resolveWithObject: true });
      return resized;
    }),
  );
  const tileHeight = Math.max(...pictures.map((picture) => picture.info.height));
  const labelHeight = 40;
  const titleHeight = 30;
  const rows = Math.ceil(tiles.length / columns);
  const width = columns * options.tileWidth;
  const height = titleHeight + rows * (tileHeight + labelHeight);
  const composites: OverlayOptions[] = [];
  const texts: string[] = [`<text x="6" y="20" font-family="sans-serif" font-size="15" font-weight="700" fill="#111">${escapeXml(options.title)}</text>`];
  pictures.forEach((picture, index) => {
    const left = (index % columns) * options.tileWidth;
    const top = titleHeight + Math.floor(index / columns) * (tileHeight + labelHeight);
    composites.push({ input: picture.data, left, top });
    tiles[index].label.slice(0, 2).forEach((line, row) => {
      texts.push(`<text x="${left + 4}" y="${top + tileHeight + 16 + row * 16}" font-family="sans-serif" font-size="13" fill="#111">${escapeXml(line)}</text>`);
    });
  });
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${texts.join("")}</svg>`);
  mkdirSync(dirname(out), { recursive: true });
  await sharp({ create: { width, height, channels: 3, background: "#f4f1ea" } })
    .composite([...composites, { input: svg, left: 0, top: 0 }])
    .jpeg({ quality: 86 })
    .toFile(out);
}

/** A span of a recording as mono 16-bit WAV at its own sample rate, padded with silence to `padTo` seconds when given. */
export async function writeSlice(source: string, start: number, duration: number, out: string, padTo?: number): Promise<void> {
  mkdirSync(dirname(out), { recursive: true });
  const pad = padTo !== undefined && padTo > duration ? ["-af", `apad=whole_dur=${padTo.toFixed(4)}`] : [];
  const length = padTo !== undefined && padTo > duration ? padTo : duration;
  await ffmpegBuffer(["-y", "-ss", start.toFixed(4), "-t", duration.toFixed(4), "-i", source, ...pad, "-t", length.toFixed(4), "-ac", "1", "-c:a", "pcm_s16le", "-f", "wav", out]);
}

/**
 * Joins video segments with hard cuts, each cut to its first `frames` frames, and puts `audio` in
 * as the sound with its stream copied, not re-encoded: the result's decoded sound is the file's own.
 * Writes H.264 (CRF 18) in MP4 at the segments' size and `fps`.
 */
export async function joinWithAudio(segments: readonly { path: string; frames: number }[], audio: string, fps: number, out: string): Promise<{ summary: string }> {
  mkdirSync(dirname(out), { recursive: true });
  const inputs = segments.flatMap((segment) => ["-i", segment.path]);
  const parts = segments.map((segment, index) => `[${index}:v]trim=start_frame=0:end_frame=${segment.frames},setpts=PTS-STARTPTS,fps=${fps},format=yuv420p[v${index}]`);
  const graph = `${parts.join(";")};${segments.map((_, index) => `[v${index}]`).join("")}concat=n=${segments.length}:v=1:a=0[vout]`;
  await ffmpegBuffer(["-y", ...inputs, "-i", audio, "-filter_complex", graph, "-map", "[vout]", "-map", `${segments.length}:a:0`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-r", String(fps), "-c:a", "copy", "-movflags", "+faststart", out]);
  return { summary: `${segments.length} segments joined with hard cuts (${segments.map((segment) => segment.frames).join(" + ")} frames at ${fps} fps), H.264 CRF 18; the sound is ${audio.split("/").pop()} stream-copied` };
}

/** A clip's picture with another file's sound, stream-copied (how an app would carry the read's own bytes). */
export async function remux(video: string, audio: string, out: string): Promise<void> {
  mkdirSync(dirname(out), { recursive: true });
  await ffmpegBuffer(["-y", "-i", video, "-i", audio, "-map", "0:v:0", "-map", "1:a:0", "-c", "copy", "-movflags", "+faststart", out]);
}

/** Writes a JSON file, making its folder. */
export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}
