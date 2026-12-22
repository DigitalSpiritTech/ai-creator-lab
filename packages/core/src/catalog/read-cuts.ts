/**
 * Where a recording made from one read is cut (A41). The read is every line in one voice; a speech
 * to video model makes at most its per-run length, so a longer read is made in segments, each lip-
 * synced to its slice of the read and started from the last frame of the one before. Cutting in the
 * middle of the read's pauses (between lines, or between sentences) hides each join in silence.
 *
 * The plan, in frames at the recipe's rate, among the plans within the run cap
 * ({@link MAX_CHAIN_SEGMENTS}; the cap is part of the search, so a plan within it is found whenever
 * one exists): the fewest cuts at the limit, then the fewest segments, then the longest pauses. A
 * cut at the limit is made where no pause lies between a segment's shortest useful length and the
 * limit, or where pauses come so often that cutting only in them would take more runs than the cap;
 * the card names every one and why. Segments are never shorter than {@link MIN_READ_SEGMENT_SECONDS} (a one-second run buys a
 * join and almost no picture); a read within the recipe's frame limit is one run. Pure.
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

export interface ReadCut {
  /** Where the cut falls in the recording, in seconds (a whole frame). */
  seconds: number;
  frame: number;
  /** `pause`: in the middle of a silence; `limit`: no pause within the limit, cut at it. */
  kind: "pause" | "limit";
  /** The silence it falls in, for a cut in a pause. */
  pause: ReadPause | null;
  /** Whether a pause was within reach: a cut at the limit despite one keeps the recording within the run cap. */
  pauseInReach: boolean;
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
  segments: ReadSegment[];
  /** The cuts between segments, in order (one fewer than the segments). */
  cuts: ReadCut[];
}

export type ReadCutResult = { ok: true; plan: ReadCutPlan } | { ok: false; reason: string };

const round3 = (value: number) => Math.round(value * 1000) / 1000;

/** The cost of a path with a given number of segments: cuts at the limit, then minus the pause length cut in (lower is better). */
type Cost = [number, number];

const better = (a: Cost, b: Cost) => (a[0] !== b[0] ? a[0] < b[0] : a[1] < b[1] - 1e-9);

/** Plans where a recording made from a read is cut; see the module comment for the rule. */
export function planReadCuts(options: ReadCutOptions): ReadCutResult {
  const { readSeconds, fps } = options;
  if (!(readSeconds > 0) || !(fps > 0) || !(options.maxSeconds > 0)) return { ok: false, reason: "The read has no length, or the recipe no frame rate or run length." };
  const total = Math.max(1, Math.ceil(readSeconds * fps - 1e-6));
  const maxFrames = Math.max(1, Math.floor(options.maxFrames ?? options.maxSeconds * fps + 1e-6));
  const minFrames = Math.min(maxFrames, Math.max(1, Math.ceil((options.minSeconds ?? MIN_READ_SEGMENT_SECONDS) * fps - 1e-6)));
  const maxSegments = options.maxSegments ?? MAX_CHAIN_SEGMENTS;
  // A pause's middle, as a frame; the longest pause wins a frame two pauses share.
  const pauseAt = new Map<number, ReadPause>();
  for (const pause of options.pauses) {
    if (!(pause.end > pause.start) || pause.start <= 0 || pause.end >= readSeconds) continue;
    const frame = Math.round(((pause.start + pause.end) / 2) * fps);
    if (frame <= 0 || frame >= total) continue;
    const held = pauseAt.get(frame);
    if (!held || held.end - held.start < pause.end - pause.start) pauseAt.set(frame, pause);
  }
  const pauseFrames = [...pauseAt.keys()].sort((x, y) => x - y);
  // best[k][position]: the best way to reach `position` in exactly k segments, so the run cap is part
  // of the search: a plan within it is found whenever one exists.
  const best: (Cost | undefined)[][] = Array.from({ length: maxSegments + 1 }, () => Array.from({ length: total + 1 }, () => undefined));
  const from: { previous: number; cut: ReadCut | null }[][] = Array.from({ length: maxSegments + 1 }, () => Array.from({ length: total + 1 }, () => ({ previous: -1, cut: null })));
  best[0][0] = [0, 0];
  for (let k = 0; k < maxSegments; k++) {
    for (let position = 0; position < total; position++) {
      const here = best[k][position];
      if (!here) continue;
      const relax = (next: number, cost: Cost, cut: ReadCut | null) => {
        const known = best[k + 1][next];
        if (!known || better(cost, known)) {
          best[k + 1][next] = cost;
          from[k + 1][next] = { previous: position, cut };
        }
      };
      // The rest of the read in one run: any length when it is the whole read, else at least the minimum.
      if (total - position <= maxFrames && (position === 0 || total - position >= minFrames)) relax(total, here, null);
      const low = position + minFrames;
      const high = Math.min(position + maxFrames, total - minFrames);
      let pauseInReach = false;
      for (const next of pauseFrames) {
        if (next < low) continue;
        if (next > high) break;
        const pause = pauseAt.get(next)!;
        pauseInReach = true;
        relax(next, [here[0], here[1] - (pause.end - pause.start)], { seconds: round3(next / fps), frame: next, kind: "pause", pause, pauseInReach: true });
      }
      // A cut at the limit (leaving the last segment its minimum) when the read runs past it: the only
      // way on when no pause is in reach, and a way to stay within the run cap when pauses come too often.
      if (total - position > maxFrames) {
        const next = Math.min(position + maxFrames, total - minFrames);
        if (next >= low) relax(next, [here[0] + 1, here[1]], { seconds: round3(next / fps), frame: next, kind: "limit", pause: null, pauseInReach });
      }
    }
  }
  // Among the plans within the cap: the fewest cuts at the limit, then the fewest segments, then the longest pauses.
  let chosen: number | undefined;
  for (let k = 1; k <= maxSegments; k++) {
    const cost = best[k][total];
    if (!cost) continue;
    // k rises, so a tie on cuts at the limit keeps the fewer segments.
    if (chosen === undefined || cost[0] < best[chosen][total]![0]) chosen = k;
  }
  if (chosen === undefined) {
    const needs = Math.ceil(total / maxFrames);
    if (needs > maxSegments) {
      return { ok: false, reason: `The read lasts ${readSeconds.toFixed(1)} s, which needs ${needs} runs of at most ${round3(maxFrames / fps)} s; a recording is at most ${maxSegments} runs.` };
    }
    return { ok: false, reason: "The read cannot be cut into runs this recipe makes." };
  }
  const bounds: number[] = [];
  const cuts: ReadCut[] = [];
  for (let k = chosen, position = total; k > 0; k--) {
    bounds.unshift(position);
    const step = from[k][position];
    if (step.cut) cuts.unshift(step.cut);
    position = step.previous;
  }
  bounds.unshift(0);
  const segments: ReadSegment[] = bounds.slice(1).map((end, position) => {
    const start = bounds[position];
    return { index: position + 1, startFrame: start, frames: end - start, startSeconds: round3(start / fps), durationSeconds: round3((end - start) / fps) };
  });
  return { ok: true, plan: { fps, totalFrames: total, totalSeconds: round3(total / fps), maxSegments, segments, cuts } };
}

/** The cuts in words for a proposal card: where each falls, and the ones made at the limit and why. */
export function describeReadCuts(plan: ReadCutPlan, maxSeconds: number): string {
  if (plan.segments.length === 1) return `One run of ${plan.totalSeconds.toFixed(2)} s, within the model's ${maxSeconds} s, so nothing is cut.`;
  const times = plan.cuts.map((cut) => `${cut.seconds.toFixed(2)} s`).join(", ");
  const at = (cuts: ReadCut[]) => cuts.map((cut) => `${cut.seconds.toFixed(2)} s`).join(", ");
  const forced = plan.cuts.filter((cut) => cut.kind === "limit" && !cut.pauseInReach);
  const capped = plan.cuts.filter((cut) => cut.kind === "limit" && cut.pauseInReach);
  const atPauses = forced.length || capped.length ? `cut at ${times}` : `cut in the read's pauses at ${times}`;
  const noPause = forced.length
    ? ` No pause falls within ${maxSeconds} s of ${forced.length === 1 ? "the cut" : "the cuts"} at ${at(forced)}, so ${forced.length === 1 ? "it is" : "they are"} made at the model's limit, mid-sound.`
    : "";
  const cap = capped.length
    ? ` ${capped.length === 1 ? "The cut" : "The cuts"} at ${at(capped)} ${capped.length === 1 ? "is" : "are"} made at the model's limit, mid-sound, because cutting only in pauses would take more than ${plan.maxSegments} runs.`
    : "";
  return `${plan.segments.length} segments, ${atPauses}.${noPause}${cap}`;
}
