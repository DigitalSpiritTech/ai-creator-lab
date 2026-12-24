/**
 * Builds the ffmpeg filter graph and encoder arguments that join normalized segments into one
 * 24 fps H.264 MP4 at the export size (1080 x 1920 by default, 1920 x 1080 for a Video). A long
 * export is planned as groups of at most eight segments, each rendered with the same graph and
 * encoder settings, then joined with the concat demuxer. Pure: no files, no processes.
 * @packageDocumentation
 */
import { join } from "node:path";
import { EXPORT_FPS, EXPORT_HEIGHT, EXPORT_WIDTH } from "@creator-lab/core/domain/content";
import { captionFilters } from "@/server/assembly/captions";
import { reframeBox, reframeFilter } from "@/server/assembly/reframe";

/** The export frame a plan renders to. */
export interface ExportFrame {
  width: number;
  height: number;
}

/** The vertical frame every plan used before formats, and still the default. */
export const VERTICAL_FRAME: ExportFrame = { width: EXPORT_WIDTH, height: EXPORT_HEIGHT };

/** The most segments one ffmpeg run joins; a longer export renders groups and joins them. */
export const MAX_GROUP_SEGMENTS = 8;

export const EXPORT_CRF = 19;
export const AUDIO_RATE = 48_000;
export const AUDIO_BITRATE = "160k";

/** A voice-over mixed over a segment: the clip's own sound is ducked under it. */
export interface VoiceOver {
  path: string;
  durationSeconds: number;
}

/** One input file prepared for the join. */
export interface Segment {
  /** A video clip, or a still image looped for the segment's length. */
  source: "video" | "still";
  path: string;
  hasAudio: boolean;
  frames: number;
  /** Caption text burned in for this segment; empty draws nothing. */
  caption: string;
  /** Source pixel size, when known; decides fill-and-crop against fit-and-pad. */
  width?: number;
  height?: number;
  /** The clip's own sound is speech (a talking beat): leveled like the voice-overs. */
  speech?: boolean;
  voice?: VoiceOver;
  /** A Short's reframed beat: the horizontal source is cropped to 9:16 around `focusX` first. */
  reframe?: { focusX: number };
  /** Speech already leveled to the voice level (an episode's clip made from its read, A48): kept as it is. */
  leveled?: boolean;
}

/** The clip's own sound under a voice-over, as a gain (about -9 dB). */
export const DUCK_GAIN = 0.35;
/** The voice-over starts this far into its segment. */
export const VOICE_LEAD_SECONDS = 0.15;
/** A take that runs past its segment is sped up by at most this much before it is trimmed. */
export const VOICE_MAX_TEMPO = 1.2;
/** Takes are leveled to this integrated loudness (LUFS) so every voice-over sits where the talking clips do. */
export const VOICE_LOUDNESS = -20;
const VOICE_FADE_SECONDS = 0.1;

/**
 * How a voice-over fits its segment: the tempo (1 when it fits as it is, up to VOICE_MAX_TEMPO)
 * and whether it is trimmed anyway. The lead and a short fade count against the segment.
 */
export function voiceFit(voice: VoiceOver, segmentSeconds: number): { tempo: number; trimmed: boolean } {
  const room = segmentSeconds - VOICE_LEAD_SECONDS - VOICE_FADE_SECONDS;
  if (room <= 0) return { tempo: VOICE_MAX_TEMPO, trimmed: true };
  const needed = voice.durationSeconds / room;
  if (needed <= 1) return { tempo: 1, trimmed: false };
  const tempo = Math.min(VOICE_MAX_TEMPO, Math.ceil(needed * 100) / 100);
  return { tempo, trimmed: needed > VOICE_MAX_TEMPO };
}

/** Aspect ratios this close to 9:16 are filled and center-cropped; anything further off is letterboxed. */
export const FILL_TOLERANCE = 0.03;

/**
 * Whether a source fills the canvas (losing a sliver at the edges) or fits inside it with black bars.
 * Every clip the app makes is composed at its piece's format, so a provider's near miss (Kling
 * returns 1088x1904) fills; a genuinely different shape, or an unknown size, keeps all of its picture.
 */
export function fillsCanvas(segment: Pick<Segment, "width" | "height">, frame: ExportFrame = VERTICAL_FRAME): boolean {
  if (!segment.width || !segment.height) return false;
  return Math.abs((segment.width / segment.height) / (frame.width / frame.height) - 1) <= FILL_TOLERANCE;
}

export interface AssemblyPlan {
  /** Arguments for one ffmpeg invocation, output path last. */
  args: string[];
  filterGraph: string;
  totalFrames: number;
  durationSeconds: number;
  summary: string;
}

function seconds(frames: number): string {
  return (frames / EXPORT_FPS).toFixed(6);
}

function inputArgs(segment: Segment): string[] {
  const main =
    segment.source === "still"
      ? ["-loop", "1", "-framerate", String(EXPORT_FPS), "-t", seconds(segment.frames), "-i", segment.path]
      : ["-noautorotate", "-i", segment.path];
  return segment.voice ? [...main, "-i", segment.voice.path] : main;
}

/**
 * One source onto the 24 fps canvas (1080 x 1920 unless `frame` says otherwise), held on its last
 * frame and cut to `frames`: fill-and-crop or fit-and-pad (see `fillsCanvas`), square pixels. A
 * reframed source is first cropped to 9:16 around its focus (`reframeFilter`), then filled like any
 * vertical clip. Also used by the cutaway plan.
 */
export function canvasFilters(segment: Pick<Segment, "width" | "height" | "frames" | "reframe">, frame: ExportFrame = VERTICAL_FRAME): string[] {
  const { width: W, height: H } = frame;
  const box = segment.reframe && segment.width && segment.height ? reframeBox(segment.width, segment.height, segment.reframe.focusX) : undefined;
  const shape = segment.reframe ? { width: box?.width ?? 9, height: box?.height ?? 16 } : segment;
  return [
    "setpts=PTS-STARTPTS",
    ...(segment.reframe ? [reframeFilter(segment.reframe.focusX, segment)] : []),
    ...(fillsCanvas(shape, frame)
      ? [`scale=${W}:${H}:force_original_aspect_ratio=increase:force_divisible_by=2:flags=lanczos`, `crop=${W}:${H}`]
      : [
          `scale=${W}:${H}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos`,
          `pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black`,
        ]),
    "setsar=1",
    `fps=${EXPORT_FPS}`,
    "tpad=stop_mode=clone:stop_duration=1",
    `trim=end_frame=${segment.frames}`,
    "setpts=PTS-STARTPTS",
  ];
}

function videoChain(index: number, input: number, segment: Segment, fontPath: string | undefined, frame: ExportFrame): string {
  const filters = canvasFilters(segment, frame);
  const caption = fontPath ? captionFilters(segment.caption, fontPath, undefined, frame) : "";
  if (caption) filters.push(caption);
  filters.push("format=yuv420p");
  return `[${input}:v:0]${filters.join(",")}[v${index}]`;
}

/**
 * The segment's own sound, resampled and held to its length (silence when the clip has none),
 * then, under a voice-over, ducked and mixed with the take: the take starts after a short lead,
 * is sped up a little when it would run past the segment, and fades out at the segment's end.
 */
function audioChain(index: number, input: number, segment: Segment): string {
  const length = `atrim=duration=${seconds(segment.frames)},asetpts=PTS-STARTPTS`;
  const label = segment.voice ? `[bed${index}]` : `[a${index}]`;
  const bed = !segment.hasAudio
    ? `anullsrc=r=${AUDIO_RATE}:cl=stereo,${length}${segment.voice ? `,volume=${DUCK_GAIN}` : ""}${label}`
    : [
        `[${input}:a:0]asetpts=PTS-STARTPTS`,
        ...(segment.speech && !segment.voice && !segment.leveled ? [`loudnorm=I=${VOICE_LOUDNESS}:TP=-1.5:LRA=11`] : []),
        `aresample=${AUDIO_RATE}`,
        "aformat=sample_fmts=fltp:channel_layouts=stereo",
        "apad",
        length,
        ...(segment.voice ? [`volume=${DUCK_GAIN}`] : []),
      ].join(",") + label;
  if (!segment.voice) return bed;
  const segmentSeconds = segment.frames / EXPORT_FPS;
  const { tempo } = voiceFit(segment.voice, segmentSeconds);
  const fadeStart = Math.max(0, segmentSeconds - VOICE_FADE_SECONDS).toFixed(3);
  const take = [
    `[${input + 1}:a:0]asetpts=PTS-STARTPTS`,
    `loudnorm=I=${VOICE_LOUDNESS}:TP=-1.5:LRA=11`,
    `aresample=${AUDIO_RATE}`,
    "aformat=sample_fmts=fltp:channel_layouts=stereo",
    ...(tempo > 1 ? [`atempo=${tempo.toFixed(2)}`] : []),
    `adelay=${Math.round(VOICE_LEAD_SECONDS * 1000)}:all=1`,
    // After loudnorm and aresample, adelay's lead-in frames carry no timestamps (FFmpeg 9), so
    // the asetpts below would shift the take back to zero. Count timestamps from the samples.
    "asetpts=N/SR/TB",
    "apad",
    length,
    `afade=t=out:st=${fadeStart}:d=${VOICE_FADE_SECONDS}[take${index}]`,
  ].join(",");
  return `${bed};${take};[bed${index}][take${index}]amix=inputs=2:duration=first:normalize=0[a${index}]`;
}

/**
 * Plans the join: each segment is scaled to fit, padded to exactly 1080 x 1920, set to square
 * pixels and 24 fps, held or trimmed to its frame count, and optionally captioned. Audio is
 * resampled to 48 kHz stereo with silence where a clip has none, or dropped when muted. The
 * concat filter (not the demuxer) joins them so mixed sources line up.
 */
export function planAssembly(
  segments: Segment[],
  options: { mute: boolean; fontPath?: string; output: string; frame?: ExportFrame },
): AssemblyPlan {
  if (segments.length === 0) throw new Error("Nothing to assemble.");
  const frame = options.frame ?? VERTICAL_FRAME;
  const chains: string[] = [];
  const labels: string[] = [];
  let input = 0;
  segments.forEach((segment, index) => {
    chains.push(videoChain(index, input, segment, options.fontPath, frame));
    labels.push(`[v${index}]`);
    if (!options.mute) {
      chains.push(audioChain(index, input, segment));
      labels.push(`[a${index}]`);
    }
    input += segment.voice ? 2 : 1;
  });
  const audio = options.mute ? 0 : 1;
  chains.push(`${labels.join("")}concat=n=${segments.length}:v=1:a=${audio}[video]${audio ? "[audio]" : ""}`);
  const filterGraph = chains.join(";");
  const totalFrames = segments.reduce((sum, segment) => sum + segment.frames, 0);
  const audioArgs = options.mute
    ? ["-an"]
    : ["-map", "[audio]", "-c:a", "aac", "-b:a", AUDIO_BITRATE, "-ar", String(AUDIO_RATE), "-ac", "2"];
  const args = [
    "-nostdin",
    "-v",
    "error",
    "-y",
    ...segments.flatMap(inputArgs),
    "-filter_complex",
    filterGraph,
    "-map",
    "[video]",
    ...audioArgs,
    "-c:v",
    "libx264",
    "-preset",
    "fast",
    "-crf",
    String(EXPORT_CRF),
    "-pix_fmt",
    "yuv420p",
    "-r",
    String(EXPORT_FPS),
    "-map_metadata",
    "-1",
    "-movflags",
    "+faststart",
    "-t",
    seconds(totalFrames),
    options.output,
  ];
  const captioned = !!options.fontPath && segments.some((segment) => segment.caption.trim().length > 0);
  const voiced = options.mute ? 0 : segments.filter((segment) => segment.voice).length;
  const spoken = options.mute ? 0 : segments.filter((segment) => segment.speech && segment.hasAudio && !segment.voice && !segment.leveled).length;
  const reads = options.mute ? 0 : segments.filter((segment) => segment.leveled && segment.hasAudio).length;
  const summary = [
    `${segments.length} segment${segments.length === 1 ? "" : "s"} (${segments.map((segment) => `${segment.source} ${segment.frames}f${segment.voice ? " +voice" : ""}${segment.reframe ? ` reframed at ${segment.reframe.focusX.toFixed(2)}` : ""}`).join(", ")})`,
    `video: scale to fit, pad ${frame.width}x${frame.height}, setsar=1, fps=${EXPORT_FPS}${captioned ? ", drawtext captions" : ""}`,
    options.mute ? "audio: none (muted)" : `audio: aresample ${AUDIO_RATE} Hz stereo, anullsrc for silent clips${spoken ? `, ${spoken} talking clip${spoken === 1 ? "" : "s"} leveled to ${VOICE_LOUDNESS} LUFS` : ""}${reads ? `, ${reads} clip${reads === 1 ? "" : "s"} made from a read kept at the read's ${VOICE_LOUDNESS} LUFS` : ""}${voiced ? `, ${voiced} voice-over${voiced === 1 ? "" : "s"} leveled to ${VOICE_LOUDNESS} LUFS and mixed over the clip at ${DUCK_GAIN} gain` : ""}`,
    `join: concat filter n=${segments.length}:v=1:a=${audio}`,
    `encode: libx264 crf ${EXPORT_CRF} yuv420p +faststart${options.mute ? "" : `, aac ${AUDIO_BITRATE}`}`,
  ].join("; ");
  return { args, filterGraph, totalFrames, durationSeconds: totalFrames / EXPORT_FPS, summary };
}

/** A long export: groups rendered with `planAssembly` into intermediates, then joined by stream copy. */
export interface GroupedAssemblyPlan {
  groups: AssemblyPlan[];
  /** The concat demuxer's list file: its path and contents. */
  list: { path: string; body: string };
  /** The join: the concat demuxer over the intermediates, stream copied. */
  joinArgs: string[];
  totalFrames: number;
  durationSeconds: number;
  summary: string;
}

/** A path as a concat demuxer list line: single-quoted, a quote written as `'\''`. */
function listLine(path: string): string {
  return `file '${path.replaceAll("'", "'\\''")}'`;
}

/**
 * Plans an export of more than eight segments: groups of up to eight, each rendered by its own
 * `planAssembly` run into `<work>/group-<n>.mp4` with the same filters (captions burned in, the same
 * leveling for every talking clip and voice-over) and the same encoder settings, then joined with
 * the concat demuxer and `-c copy`, so nothing is encoded twice.
 */
export function planGroupedAssembly(
  segments: Segment[],
  options: { mute: boolean; fontPath?: string; output: string; frame?: ExportFrame; work: string; groupSize?: number },
): GroupedAssemblyPlan {
  if (segments.length === 0) throw new Error("Nothing to assemble.");
  const size = Math.max(1, options.groupSize ?? MAX_GROUP_SEGMENTS);
  const groups: AssemblyPlan[] = [];
  for (let start = 0; start < segments.length; start += size) {
    const output = join(options.work, `group-${groups.length + 1}.mp4`);
    groups.push(planAssembly(segments.slice(start, start + size), { mute: options.mute, fontPath: options.fontPath, output, frame: options.frame }));
  }
  const listPath = join(options.work, "groups.txt");
  const body = groups.map((group) => listLine(group.args.at(-1)!)).join("\n") + "\n";
  const joinArgs = ["-nostdin", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", listPath, "-c", "copy", "-map_metadata", "-1", "-movflags", "+faststart", options.output];
  const totalFrames = groups.reduce((sum, group) => sum + group.totalFrames, 0);
  const frame = options.frame ?? VERTICAL_FRAME;
  const summary = [
    `${segments.length} segments in ${groups.length} groups of up to ${size} (${groups.map((group) => `${group.totalFrames}f`).join(", ")})`,
    `video: scale to fit, pad ${frame.width}x${frame.height}, setsar=1, fps=${EXPORT_FPS}${options.fontPath && segments.some((segment) => segment.caption.trim()) ? ", drawtext captions per group" : ""}`,
    options.mute ? "audio: none (muted)" : `audio: aresample ${AUDIO_RATE} Hz stereo, the same leveling in every group`,
    `join: concat filter within a group, concat demuxer with stream copy across groups`,
    `encode: libx264 crf ${EXPORT_CRF} yuv420p +faststart${options.mute ? "" : `, aac ${AUDIO_BITRATE}`}, one setting for every group`,
  ].join("; ");
  return { groups, list: { path: listPath, body }, joinArgs, totalFrames, durationSeconds: totalFrames / EXPORT_FPS, summary };
}
