/**
 * The local media steps of a recording made from one read (A41): the read's pauses (where it may be
 * cut), its level (raised once, with one gain for the whole read), and the join (the segments trimmed
 * to their slices and joined with hard cuts, the leveled read as the one sound track).
 *
 * The level follows the convention the export already has for voices (`VOICE_LOUDNESS`, -20 LUFS
 * integrated, true peak at or under -1.5 dBTP, as `loudnorm` sets them in the component export).
 * The gain is one number for the whole read, so no line moves against another; where that gain
 * would push the true peak over the ceiling, a look-ahead limiter at four times the sample rate
 * takes the peaks down and nothing else. The read is decoded once and encoded once, to AAC (an
 * MP3 stream in an MP4 plays silently on Apple players, B40), and the join copies that stream.
 *
 * ffmpeg runs with `childEnv()`, so it never sees the app's keys.
 * @packageDocumentation
 */
import { execFile } from "node:child_process";
import { rename, rm } from "node:fs/promises";
import { promisify } from "node:util";
import type { ReadPause } from "@creator-lab/core/catalog";
import { decodedAudioSeconds, ffmpegPath, ffprobePath, probeVideo, tempBeside, type VideoInfo } from "@creator-lab/executors/media";
import { childEnv } from "@creator-lab/executors/process";
import { VOICE_LOUDNESS } from "@/server/assembly/graph";

const execute = promisify(execFile);

async function ffmpeg(args: string[], timeout = 300_000): Promise<{ stdout: string; stderr: string }> {
  return execute(ffmpegPath(), ["-nostdin", "-hide_banner", "-nostats", ...args], { env: childEnv(), timeout, maxBuffer: 32_000_000 });
}

/** The read's level target: the export's voice loudness. */
export const READ_LOUDNESS = VOICE_LOUDNESS;
/** The highest true peak the leveled read may reach, as the export's `loudnorm` allows. */
export const READ_TRUE_PEAK = -1.5;
/** A pause is quieter than the read's loudest moment by this much, for at least {@link MIN_PAUSE_SECONDS}. */
export const PAUSE_BELOW_PEAK_DB = 35;
export const MIN_PAUSE_SECONDS = 0.12;
/** The sample rate the leveled read is encoded at (the export's). */
const READ_RATE = 48_000;

/** The read's decoded length and its silences, the places it may be cut. */
export async function readPauses(path: string): Promise<{ readSeconds: number; pauses: ReadPause[] }> {
  const readSeconds = await decodedAudioSeconds(path);
  const volume = await ffmpeg(["-v", "info", "-i", path, "-vn", "-af", "volumedetect", "-f", "null", "-"], 120_000);
  const peak = /max_volume:\s*(-?[\d.]+)\s*dB/.exec(volume.stderr);
  if (!peak) return { readSeconds, pauses: [] };
  const threshold = Math.max(-80, Number(peak[1]) - PAUSE_BELOW_PEAK_DB);
  const detected = await ffmpeg(["-v", "info", "-i", path, "-vn", "-af", `silencedetect=n=${threshold.toFixed(1)}dB:d=${MIN_PAUSE_SECONDS}`, "-f", "null", "-"], 120_000);
  const pauses: ReadPause[] = [];
  let open: number | undefined;
  for (const line of detected.stderr.split("\n")) {
    const start = /silence_start:\s*(-?[\d.]+)/.exec(line);
    if (start) open = Math.max(0, Number(start[1]));
    const end = /silence_end:\s*([\d.]+)/.exec(line);
    if (end && open !== undefined) {
      pauses.push({ start: open, end: Math.min(readSeconds, Number(end[1])) });
      open = undefined;
    }
  }
  // Silence at the very start or end is not between words, so it is no place to cut.
  return { readSeconds, pauses: pauses.filter((pause) => pause.start > 0.01 && pause.end < readSeconds - 0.01 && pause.end > pause.start) };
}

export interface Loudness {
  /** Integrated loudness, LUFS. */
  integrated: number;
  /** True peak, dBTP. */
  truePeak: number;
}

/** Integrated loudness and true peak with ffmpeg's EBU R128 meter. */
export async function measureLoudness(path: string): Promise<Loudness> {
  const { stderr } = await ffmpeg(["-v", "info", "-i", path, "-vn", "-af", "ebur128=peak=true:framelog=quiet", "-f", "null", "-"], 120_000);
  const summary = stderr.slice(stderr.lastIndexOf("Summary:"));
  const integrated = /I:\s*(-?[\d.]+|-inf)\s*LUFS/.exec(summary);
  const peak = /Peak:\s*(-?[\d.]+|-inf)\s*dBFS/.exec(summary.slice(summary.indexOf("True peak")));
  if (!integrated || !peak) throw new Error("The read's loudness could not be measured.");
  const value = (text: string) => (text === "-inf" ? -Infinity : Number(text));
  return { integrated: value(integrated[1]), truePeak: value(peak[1]) };
}

export interface LeveledRead {
  /** The one gain applied to the whole read, dB. */
  gainDb: number;
  /** Whether a limiter held the peaks (the gain alone would have passed the ceiling). */
  limited: boolean;
  before: Loudness;
  after: Loudness;
}

/** The level filter: one gain, and a 4x oversampled limiter when the gain would push the true peak past the ceiling. */
function levelFilter(gainDb: number, limitDb: number | null): string {
  if (limitDb === null) return `volume=${gainDb.toFixed(2)}dB`;
  const limit = Math.min(1, Math.max(0.0625, 10 ** (limitDb / 20)));
  // level=0 keeps the limiter from raising the result back to full scale; latency=1 keeps the read in time.
  return `aresample=${READ_RATE * 4},volume=${gainDb.toFixed(2)}dB,alimiter=limit=${limit.toFixed(5)}:attack=1:release=60:level=0:latency=1,aresample=${READ_RATE}`;
}

/**
 * Writes the read leveled to {@link READ_LOUDNESS} LUFS with its true peak at or under
 * {@link READ_TRUE_PEAK} dBTP, encoded once to AAC in an M4A. Each pass starts from the original
 * read; a second or third corrects the gain (a limiter lowers the loudness a little) or the limit
 * (AAC can overshoot a peak).
 */
export async function levelRead(source: string, out: string): Promise<LeveledRead> {
  const before = await measureLoudness(source);
  if (!Number.isFinite(before.integrated)) throw new Error("The read is silent, so it cannot be leveled.");
  let gainDb = READ_LOUDNESS - before.integrated;
  let limitDb: number | null = before.truePeak + gainDb > READ_TRUE_PEAK ? READ_TRUE_PEAK - 0.5 : null;
  const temporary = (await tempBeside(out)).replace(/\.tmp$/, ".m4a");
  try {
    for (let pass = 0; pass < 4; pass++) {
      await ffmpeg(["-v", "error", "-y", "-i", source, "-vn", "-af", levelFilter(gainDb, limitDb), "-ar", String(READ_RATE), "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", temporary]);
      const after = await measureLoudness(temporary);
      const loudOff = READ_LOUDNESS - after.integrated;
      const peakOver = after.truePeak - READ_TRUE_PEAK;
      if (Math.abs(loudOff) <= 0.5 && peakOver <= 0) {
        await rename(temporary, out);
        return { gainDb: Math.round(gainDb * 100) / 100, limited: limitDb !== null, before, after };
      }
      if (peakOver > 0) limitDb = (limitDb ?? READ_TRUE_PEAK - 0.5) - peakOver - 0.2;
      if (Math.abs(loudOff) > 0.5) gainDb += loudOff;
      if (limitDb === null && before.truePeak + gainDb > READ_TRUE_PEAK) limitDb = READ_TRUE_PEAK - 0.5;
    }
    throw new Error("The read could not be brought to the export's level within its peak ceiling.");
  } finally {
    await rm(temporary, { force: true });
  }
}

export interface CutJoinRequest {
  /** Each segment and the frames it keeps (its slice of the read). */
  segments: { path: string; frames: number }[];
  /** The leveled read (AAC), the recording's one sound track, copied as it is. */
  sound: string;
  width: number;
  height: number;
  fps: number;
  out: string;
}

/**
 * Trims every segment to its slice (a segment that came back short holds its last frame), joins
 * them with hard cuts, and lays the leveled read under the whole as its sound, stream-copied so it
 * is encoded only once. Returns the result's probe and where each cut falls.
 */
export async function joinCuts(request: CutJoinRequest): Promise<{ info: VideoInfo; cuts: number[]; audioCodec: string }> {
  const { segments, width, height, fps } = request;
  if (!segments.length) throw new Error("A recording joins at least one segment.");
  const parts = segments.map(
    (segment, index) =>
      `[${index}:v]settb=AVTB,setpts=PTS-STARTPTS,fps=${fps},scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p,tpad=stop_mode=clone:stop=${segment.frames},trim=end_frame=${segment.frames},setpts=PTS-STARTPTS[v${index}]`,
  );
  parts.push(`${segments.map((_, index) => `[v${index}]`).join("")}concat=n=${segments.length}:v=1:a=0[vout]`);
  const totalFrames = segments.reduce((sum, segment) => sum + segment.frames, 0);
  const inputs = [...segments.flatMap((segment) => ["-i", segment.path]), "-i", request.sound];
  const temporary = (await tempBeside(request.out)).replace(/\.tmp$/, ".mp4");
  try {
    await ffmpeg([
      "-v", "error", "-y", ...inputs,
      "-filter_complex", parts.join(";"),
      "-map", "[vout]", "-map", `${segments.length}:a:0`,
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-r", String(fps),
      "-c:a", "copy",
      "-frames:v", String(totalFrames), "-movflags", "+faststart", temporary,
    ]);
    const info = await probeVideo(temporary);
    if (!info.hasAudio) throw new Error("The recording has no sound track.");
    const audioCodec = await audioCodecOf(temporary);
    if (audioCodec !== "aac") throw new Error(`The recording's sound is ${audioCodec}, not AAC.`);
    await rename(temporary, request.out);
    const cuts: number[] = [];
    let elapsed = 0;
    for (const segment of segments.slice(0, -1)) {
      elapsed += segment.frames;
      cuts.push(Math.round((elapsed / fps) * 1000) / 1000);
    }
    return { info, cuts, audioCodec };
  } finally {
    await rm(temporary, { force: true });
  }
}

/** The codec of a file's first sound stream. */
export async function audioCodecOf(path: string): Promise<string> {
  const { stdout } = await execute(ffprobePath(), ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_name", "-of", "csv=p=0", path], {
    env: childEnv(),
    timeout: 60_000,
    maxBuffer: 1_000_000,
  });
  return stdout.trim();
}
