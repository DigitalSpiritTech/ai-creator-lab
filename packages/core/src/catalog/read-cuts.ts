/**
 * Where a recording made from one read is cut (A41). The read is every line in one voice; a speech
 * to video model makes at most its per-run length, so a longer read is made in segments, each lip-
 * synced to its slice of the read and started from the last frame of the one before. Cutting in the
 * read's pauses (between lines, or between sentences) hides each join in silence.
 *
 * The plan, in frames at the recipe's rate, among the plans within the run cap
 * ({@link MAX_CHAIN_SEGMENTS}; the cap is part of the search, so a plan within it is found whenever
 * one exists, A44): the fewest cuts inside speech, then the fewest segments, then the longest pauses,
 * then each pause cut nearest its middle and each cut inside speech nearest the model's limit. A cut
 * may fall at any frame a run allows (A46): inside a pause it is a pause cut, wherever in the pause
 * it falls; outside every pause it is a cut inside speech. Segments are never shorter than
 * {@link MIN_READ_SEGMENT_SECONDS} (a one-second run buys a join and almost no picture) when there
 * is more than one; a read within the recipe's frame limit is one run. The card says of each cut
 * inside speech what is true of it. Pure.
 * @packageDocumentation
 */
import { MAX_CHAIN_SEGMENTS } from "./length";

/** A stretch of silence in the read, in seconds from its start. */
export interface ReadPause {
  start: number;
  end: number;
}

/** The shortest segment worth a join, in seconds. */
export const MIN_READ_SEGMENT_SECONDS = 1;

export interface ReadCutOptions {
  /** The read's length in seconds (its decoded sound). */
  readSeconds: number;
  /** Silences inside the read; ones touching its start or end are ignored. */
  pauses: readonly ReadPause[];
  /** The frame rate segments are made and cut at. */
  fps: number;
  /** The longest one run makes, in seconds. */
  maxSeconds: number;
  /** The most frames one run makes, when the recipe says (LTX 2.5 audio to video: 121, a little over 5.04 s); default the whole frames in `maxSeconds`. */
  maxFrames?: number;
  minSeconds?: number;
  maxSegments?: number;
}

/**
 * Why a cut inside speech is there, as the card says it: `no_pause`, no pause falls within the run
 * that ends at it; `too_short`, a pause is within that run but cutting there would leave a run
 * shorter than a second; `plan`, a pause was usable there, but using it gives no plan with fewer
 * cuts inside speech or fewer runs within the cap.
 */
export type SpeechCutReason = "no_pause" | "too_short" | "plan";

export interface ReadCut {
  /** Where the cut falls in the recording, in seconds (a whole frame). */
  seconds: number;
  frame: number;
  /** `pause`: inside a silence; `speech`: outside every pause, mid-sound. */
  kind: "pause" | "speech";
  /** The silence it falls in, for a cut in a pause. */
  pause: ReadPause | null;
  /** Whether the run before the cut is as long as the model makes. */
  atLimit: boolean;
  /** For a cut inside speech, why; null for a pause cut. */
  reason: SpeechCutReason | null;
}

export interface ReadSegment {
  /** 1-based. */
  index: number;
  startFrame: number;
  frames: number;
  startSeconds: number;
  durationSeconds: number;
}

export interface ReadCutPlan {
  fps: number;
  /** Frames the recording runs: enough to cover the read. */
  totalFrames: number;
  totalSeconds: number;
  /** The most runs a recording may take. */
  maxSegments: number;
  /** The most frames one run makes. */
  maxFrames: number;
  segments: ReadSegment[];
  /** The cuts between segments, in order (one fewer than the segments). */
  cuts: ReadCut[];
}

export type ReadCutResult = { ok: true; plan: ReadCutPlan } | { ok: false; reason: string };

const round3 = (value: number) => Math.round(value * 1000) / 1000;

/** The cost of a path with a given number of segments: cuts inside speech, minus the pause length cut in, then how far cuts sit from where they are best (all lower is better). */
type Cost = [number, number, number];

const EPSILON = 1e-9;

function compare(a: Cost, b: Cost): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (Math.abs(a[1] - b[1]) > EPSILON) return a[1] - b[1];
  if (Math.abs(a[2] - b[2]) > EPSILON) return a[2] - b[2];
  return 0;
}

/** Plans where a recording made from a read is cut; see the module comment for the rule. */
export function planReadCuts(options: ReadCutOptions): ReadCutResult {
  const { readSeconds, fps } = options;
  if (!(readSeconds > 0) || !(fps > 0) || !(options.maxSeconds > 0)) return { ok: false, reason: "The read has no length, or the recipe no frame rate or run length." };
  const total = Math.max(1, Math.ceil(readSeconds * fps - 1e-6));
  const maxFrames = Math.max(1, Math.floor(options.maxFrames ?? options.maxSeconds * fps + 1e-6));
  const minFrames = Math.min(maxFrames, Math.max(1, Math.ceil((options.minSeconds ?? MIN_READ_SEGMENT_SECONDS) * fps - 1e-6)));
  const maxSegments = options.maxSegments ?? MAX_CHAIN_SEGMENTS;
  // The pause each frame boundary falls inside (strictly), the longest where two overlap; pauses
  // touching the read's start or end are not pauses between words.
  const pauseAt: (ReadPause | undefined)[] = Array.from({ length: total + 1 }, () => undefined);
  for (const pause of options.pauses) {
    if (!(pause.end > pause.start) || pause.start <= 0 || pause.end >= readSeconds) continue;
    for (let frame = Math.max(1, Math.floor(pause.start * fps)); frame < total && frame / fps < pause.end; frame++) {
      if (!(frame / fps > pause.start)) continue;
      const held = pauseAt[frame];
      if (!held || held.end - held.start < pause.end - pause.start) pauseAt[frame] = pause;
    }
  }
  // best[k][position]: the best way to reach `position` in exactly k segments.
  const best: (Cost | undefined)[][] = Array.from({ length: maxSegments + 1 }, () => Array.from({ length: total + 1 }, () => undefined));
  const from: number[][] = Array.from({ length: maxSegments + 1 }, () => Array.from({ length: total + 1 }, () => -1));
  best[0][0] = [0, 0, 0];
  for (let k = 0; k < maxSegments; k++) {
    for (let position = 0; position < total; position++) {
      const here = best[k][position];
      if (!here) continue;
      const relax = (next: number, cost: Cost) => {
        const known = best[k + 1][next];
        if (!known || compare(cost, known) < 0) {
          best[k + 1][next] = cost;
          from[k + 1][next] = position;
        }
      };
      // The rest of the read in one run: any length when it is the whole read, else at least the minimum.
      if (total - position <= maxFrames && (position === 0 || total - position >= minFrames)) relax(total, here);
      const low = position + minFrames;
      const high = Math.min(position + maxFrames, total - minFrames);
      for (let next = low; next <= high; next++) {
        const pause = pauseAt[next];
        if (pause) {
          const middle = ((pause.start + pause.end) / 2) * fps;
          relax(next, [here[0], here[1] - (pause.end - pause.start), here[2] + Math.abs(next - middle) / fps]);
        } else {
          relax(next, [here[0] + 1, here[1], here[2] + (high - next) / fps]);
        }
      }
    }
  }
  // Among the plans within the cap: the fewest cuts inside speech, then the fewest segments, then the rest.
  let chosen: number | undefined;
  for (let k = 1; k <= maxSegments; k++) {
    const cost = best[k][total];
    if (!cost) continue;
    // k rises, so a tie on cuts inside speech keeps the fewer segments.
    if (chosen === undefined || cost[0] < best[chosen][total]![0]) chosen = k;
  }
  if (chosen === undefined) {
    const needs = Math.ceil(total / maxFrames);
    if (needs > maxSegments) {
      return { ok: false, reason: `The read lasts ${readSeconds.toFixed(1)} s, which needs ${needs} runs of at most ${round3(maxFrames / fps)} s; a recording is at most ${maxSegments} runs.` };
    }
    return { ok: false, reason: "The read cannot be cut into runs this recipe makes." };
  }
  const bounds: number[] = [total];
  for (let k = chosen, position = total; k > 1; k--) {
    position = from[k][position];
    bounds.unshift(position);
  }
  bounds.unshift(0);
  const segments: ReadSegment[] = bounds.slice(1).map((end, position) => {
    const start = bounds[position];
    return { index: position + 1, startFrame: start, frames: end - start, startSeconds: round3(start / fps), durationSeconds: round3((end - start) / fps) };
  });
  const cuts: ReadCut[] = bounds.slice(1, -1).map((frame, position) => {
    const start = bounds[position];
    const pause = pauseAt[frame] ?? null;
    const atLimit = frame - start === maxFrames;
    if (pause) return { seconds: round3(frame / fps), frame, kind: "pause", pause, atLimit, reason: null };
    // What is true of a cut inside speech: was any pause within the run that ends here, and could it be cut?
    const reach = Math.min(start + maxFrames, total - 1);
    let inRun = false;
    let usable = false;
    for (let at = start + 1; at <= reach; at++) {
      if (!pauseAt[at]) continue;
      inRun = true;
      if (at - start >= minFrames && total - at >= minFrames) usable = true;
    }
    const reason: SpeechCutReason = !inRun ? "no_pause" : usable ? "plan" : "too_short";
    return { seconds: round3(frame / fps), frame, kind: "speech", pause: null, atLimit, reason };
  });
  return { ok: true, plan: { fps, totalFrames: total, totalSeconds: round3(total / fps), maxSegments, maxFrames, segments, cuts } };
}

const SPEECH_CUT_TEXT: Record<SpeechCutReason, (maxSeconds: number, maxSegments: number) => string> = {
  no_pause: (maxSeconds) => `no pause falls within the run of up to ${maxSeconds} s that ends there`,
  too_short: () => "the only pause within the run that ends there would leave a run shorter than a second",
  plan: (_maxSeconds, maxSegments) => `a pause was within reach, but no plan through it has fewer cuts inside speech, or fewer runs, within the ${maxSegments}-run limit`,
};

/** Times in words: "5.04 s", "5.04 s and 10.08 s", "5.04 s, 10.08 s, and 15.13 s". */
function timeList(cuts: readonly ReadCut[]): string {
  const times = cuts.map((cut) => `${cut.seconds.toFixed(2)} s`);
  if (times.length <= 2) return times.join(" and ");
  return `${times.slice(0, -1).join(", ")}, and ${times[times.length - 1]}`;
}

/** The cuts in words for a proposal card: where each falls, and for the cuts inside speech what is true of each. */
export function describeReadCuts(plan: ReadCutPlan, maxSeconds: number): string {
  if (plan.segments.length === 1) return `One run of ${plan.totalSeconds.toFixed(2)} s, within the model's ${maxSeconds} s, so nothing is cut.`;
  const times = plan.cuts.map((cut) => `${cut.seconds.toFixed(2)} s`).join(", ");
  const speech = plan.cuts.filter((cut) => cut.kind === "speech");
  const where = speech.length ? `cut at ${times}` : `cut in the read's pauses at ${times}`;
  const why = (["no_pause", "too_short", "plan"] as const)
    .map((reason) => {
      const these = speech.filter((cut) => (cut.reason ?? "no_pause") === reason);
      if (!these.length) return "";
      return ` ${these.length === 1 ? "The cut" : "The cuts"} at ${timeList(these)} ${these.length === 1 ? "is" : "are"} mid-sound: ${SPEECH_CUT_TEXT[reason](maxSeconds, plan.maxSegments)}.`;
    })
    .join("");
  return `${plan.segments.length} segments, ${where}.${why}`;
}
