/**
 * Where a recording made from one read is cut (A41). The read is every line in one voice; a speech
 * to video model makes at most its per-run length, so a longer read is made in segments, each lip-
 * synced to its slice of the read and started from the last frame of the one before. Cutting in the
 * middle of the read's pauses (between lines, or between sentences) hides each join in silence.
 *
 * The plan, in frames at the recipe's rate: the fewest cuts the per-run limit allows that fall in
 * pauses, then the fewest segments, then the longest pauses. Where no pause lies between a
 * segment's shortest useful length and the limit, the segment is cut at the limit and the plan says
 * so. Segments are never shorter than {@link MIN_READ_SEGMENT_SECONDS} (a one-second run buys a
 * join and almost no picture); a read within the limit is one run. Pure.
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
  segments: ReadSegment[];
  /** The cuts between segments, in order (one fewer than the segments). */
  cuts: ReadCut[];
}

export type ReadCutResult = { ok: true; plan: ReadCutPlan } | { ok: false; reason: string };

const round3 = (value: number) => Math.round(value * 1000) / 1000;

/** The cost of a path: cuts at the limit, segments, then minus the pause length cut in (all lower is better). */
type Cost = [number, number, number];

const better = (a: Cost, b: Cost) => a[0] !== b[0] ? a[0] < b[0] : a[1] !== b[1] ? a[1] < b[1] : a[2] < b[2] - 1e-9;

/** Plans where a recording made from a read is cut; see the module comment for the rule. */
export function planReadCuts(options: ReadCutOptions): ReadCutResult {
  const { readSeconds, fps } = options;
  if (!(readSeconds > 0) || !(fps > 0) || !(options.maxSeconds > 0)) return { ok: false, reason: "The read has no length, or the recipe no frame rate or run length." };
  const total = Math.max(1, Math.ceil(readSeconds * fps - 1e-6));
  const maxFrames = Math.floor(options.maxSeconds * fps + 1e-6);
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
  const best: (Cost | undefined)[] = Array.from({ length: total + 1 }, () => undefined);
  const from: { previous: number; cut: ReadCut | null }[] = Array.from({ length: total + 1 }, () => ({ previous: -1, cut: null }));
  best[0] = [0, 0, 0];
  for (let position = 0; position < total; position++) {
    const here = best[position];
    if (!here) continue;
    const relax = (next: number, cost: Cost, cut: ReadCut | null) => {
      const known = best[next];
      if (!known || better(cost, known)) {
        best[next] = cost;
        from[next] = { previous: position, cut };
      }
    };
    // The rest of the read in one run: any length when it is the whole read, else at least the minimum.
    if (total - position <= maxFrames && (position === 0 || total - position >= minFrames)) relax(total, [here[0], here[1] + 1, here[2]], null);
    let pauseInReach = false;
    for (let next = position + minFrames; next <= Math.min(position + maxFrames, total - minFrames); next++) {
      const pause = pauseAt.get(next);
      if (!pause) continue;
      pauseInReach = true;
      relax(next, [here[0], here[1] + 1, here[2] - (pause.end - pause.start)], { seconds: round3(next / fps), frame: next, kind: "pause", pause });
    }
    // No pause within the limit and the read runs past it: cut at the limit (leaving the last segment its minimum).
    if (!pauseInReach && total - position > maxFrames) {
      const next = Math.min(position + maxFrames, total - minFrames);
      if (next >= position + minFrames) relax(next, [here[0] + 1, here[1] + 1, here[2]], { seconds: round3(next / fps), frame: next, kind: "limit", pause: null });
    }
  }
  if (!best[total]) return { ok: false, reason: "The read cannot be cut into runs this recipe makes." };
  const bounds: number[] = [];
  const cuts: ReadCut[] = [];
  for (let position = total; position > 0; position = from[position].previous) {
    bounds.unshift(position);
    const cut = from[position].cut;
    if (cut) cuts.unshift(cut);
  }
  bounds.unshift(0);
  const segments: ReadSegment[] = bounds.slice(1).map((end, position) => {
    const start = bounds[position];
    return { index: position + 1, startFrame: start, frames: end - start, startSeconds: round3(start / fps), durationSeconds: round3((end - start) / fps) };
  });
  if (segments.length > maxSegments) {
    return { ok: false, reason: `The read lasts ${readSeconds.toFixed(1)} s, which needs ${segments.length} runs of at most ${options.maxSeconds} s; a recording is at most ${maxSegments} runs.` };
  }
  return { ok: true, plan: { fps, totalFrames: total, totalSeconds: round3(total / fps), segments, cuts } };
}

/** The cuts in words for a proposal card: where each falls, and the ones forced by the limit. */
export function describeReadCuts(plan: ReadCutPlan, maxSeconds: number): string {
  if (plan.segments.length === 1) return `One run of ${plan.totalSeconds.toFixed(2)} s, within the model's ${maxSeconds} s, so nothing is cut.`;
  const times = plan.cuts.map((cut) => `${cut.seconds.toFixed(2)} s`).join(", ");
  const forced = plan.cuts.filter((cut) => cut.kind === "limit");
  const atPauses = forced.length ? `cut at ${times}` : `cut in the read's pauses at ${times}`;
  const note = forced.length
    ? ` No pause falls within ${maxSeconds} s of ${forced.length === 1 ? "the cut" : "the cuts"} at ${forced.map((cut) => `${cut.seconds.toFixed(2)} s`).join(", ")}, so ${forced.length === 1 ? "it is" : "they are"} made at the model's limit, mid-sound.`
    : "";
  return `${plan.segments.length} segments, ${atPauses}.${note}`;
}
