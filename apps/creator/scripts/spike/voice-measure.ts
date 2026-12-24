/**
 * Pure audio measures for the voice consistency spike (`./voice`, TASKS B40): median pitch by YIN,
 * a short-time loudness envelope, the quiet runs between spoken lines, where to cut a read into
 * lines, and the pass rules. No I/O; `./voice-media` decodes the files and runs ffmpeg's ebur128.
 *
 * Pitch: YIN (de Cheveigné and Kawahara, 2002) on mono 16 kHz samples, 32 ms integration windows
 * every 10 ms, 75 to 400 Hz, threshold 0.15, frames more than 30 dB under the loudest frame (or under
 * -50 dBFS) counted as unvoiced. The figure reported is the median over voiced frames.
 * @packageDocumentation
 */

export interface PitchOptions {
  minHz?: number;
  maxHz?: number;
  /** YIN's absolute threshold on the cumulative mean normalized difference. */
  threshold?: number;
  windowSeconds?: number;
  hopSeconds?: number;
  /** A frame this far under the loudest frame is unvoiced. */
  relativeGateDb?: number;
  /** A frame under this level is unvoiced. */
  absoluteGateDb?: number;
}

const PITCH_DEFAULTS: Required<PitchOptions> = { minHz: 75, maxHz: 400, threshold: 0.15, windowSeconds: 0.032, hopSeconds: 0.01, relativeGateDb: 30, absoluteGateDb: -50 };

const toDb = (rms: number) => (rms > 0 ? 20 * Math.log10(rms) : -Infinity);

function rmsOf(samples: Float32Array, start: number, length: number): number {
  let sum = 0;
  const end = Math.min(samples.length, start + length);
  for (let index = start; index < end; index++) sum += samples[index] * samples[index];
  return end > start ? Math.sqrt(sum / (end - start)) : 0;
}

/** Fundamental frequency per frame in Hz, NaN where a frame is unvoiced or too quiet. */
export function yinPitchTrack(samples: Float32Array, sampleRate: number, options: PitchOptions = {}): number[] {
  const o = { ...PITCH_DEFAULTS, ...options };
  const window = Math.round(o.windowSeconds * sampleRate);
  const hop = Math.round(o.hopSeconds * sampleRate);
  const minLag = Math.max(2, Math.floor(sampleRate / o.maxHz));
  const maxLag = Math.ceil(sampleRate / o.minHz);
  const span = window + maxLag + 1;
  const starts: number[] = [];
  for (let start = 0; start + span <= samples.length; start += hop) starts.push(start);
  const levels = starts.map((start) => toDb(rmsOf(samples, start, window)));
  const loudest = Math.max(-Infinity, ...levels);
  const difference = new Float64Array(maxLag + 1);
  return starts.map((start, frame) => {
    if (!(levels[frame] > o.absoluteGateDb) || levels[frame] < loudest - o.relativeGateDb) return Number.NaN;
    for (let lag = 1; lag <= maxLag; lag++) {
      let sum = 0;
      for (let index = 0; index < window; index++) {
        const delta = samples[start + index] - samples[start + index + lag];
        sum += delta * delta;
      }
      difference[lag] = sum;
    }
    // Cumulative mean normalized difference, then the first dip under the threshold and its minimum.
    let running = 0;
    const normalized = new Float64Array(maxLag + 1);
    normalized[0] = 1;
    for (let lag = 1; lag <= maxLag; lag++) {
      running += difference[lag];
      normalized[lag] = running > 0 ? (difference[lag] * lag) / running : 1;
    }
    let chosen = -1;
    for (let lag = minLag; lag <= maxLag; lag++) {
      if (normalized[lag] < o.threshold) {
        while (lag + 1 <= maxLag && normalized[lag + 1] < normalized[lag]) lag++;
        chosen = lag;
        break;
      }
    }
    if (chosen < 0) return Number.NaN;
    // Parabolic interpolation around the chosen lag.
    const before = normalized[chosen - 1] ?? normalized[chosen];
    const after = chosen + 1 <= maxLag ? normalized[chosen + 1] : normalized[chosen];
    const curve = before - 2 * normalized[chosen] + after;
    const shift = curve !== 0 ? (0.5 * (before - after)) / curve : 0;
    return sampleRate / (chosen + Math.max(-1, Math.min(1, shift)));
  });
}

export function median(values: readonly number[]): number {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (!sorted.length) return Number.NaN;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Median pitch in Hz and how many frames were voiced. */
export function medianPitch(samples: Float32Array, sampleRate: number, options: PitchOptions = {}): { hz: number; voicedFrames: number; frames: number } {
  const track = yinPitchTrack(samples, sampleRate, options);
  const voiced = track.filter((value) => Number.isFinite(value));
  return { hz: median(voiced), voicedFrames: voiced.length, frames: track.length };
}

/** Level in dBFS per hop (RMS over one hop), for finding the pauses and labelling contact sheets. */
export function levelEnvelope(samples: Float32Array, sampleRate: number, hopSeconds = 0.01): number[] {
  const hop = Math.max(1, Math.round(hopSeconds * sampleRate));
  const levels: number[] = [];
  for (let start = 0; start < samples.length; start += hop) levels.push(toDb(rmsOf(samples, start, hop)));
  return levels;
}

export interface QuietRun {
  /** Seconds. */
  start: number;
  end: number;
}

/**
 * Runs of at least `minSeconds` where the level stays under `loudest - belowPeakDb`, inside the
 * speech (leading and trailing quiet are not runs between lines).
 */
export function quietRuns(levels: readonly number[], hopSeconds: number, options: { belowPeakDb?: number; minSeconds?: number } = {}): QuietRun[] {
  const below = options.belowPeakDb ?? 35;
  const minimum = Math.max(1, Math.round((options.minSeconds ?? 0.12) / hopSeconds));
  const loudest = Math.max(...levels.filter((level) => Number.isFinite(level)));
  const gate = loudest - below;
  const loud = levels.map((level) => level > gate);
  const first = loud.indexOf(true);
  const last = loud.lastIndexOf(true);
  const runs: QuietRun[] = [];
  if (first < 0) return runs;
  let start = -1;
  for (let index = first; index <= last; index++) {
    if (!loud[index] && start < 0) start = index;
    if (loud[index] && start >= 0) {
      if (index - start >= minimum) runs.push({ start: start * hopSeconds, end: index * hopSeconds });
      start = -1;
    }
  }
  return runs;
}

/** Where speech starts and ends (first and last hop over the gate), in seconds. */
export function speechSpan(levels: readonly number[], hopSeconds: number, belowPeakDb = 35): QuietRun | null {
  const loudest = Math.max(...levels.filter((level) => Number.isFinite(level)));
  const loud = levels.map((level) => level > loudest - belowPeakDb);
  const first = loud.indexOf(true);
  const last = loud.lastIndexOf(true);
  return first < 0 ? null : { start: first * hopSeconds, end: (last + 1) * hopSeconds };
}

/**
 * The `count` longest pauses, in time order: the gaps between lines of a read. Null when the read
 * has fewer pauses than that.
 */
export function linePauses(runs: readonly QuietRun[], count: number): QuietRun[] | null {
  if (runs.length < count) return null;
  return [...runs]
    .sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start)
    .slice(0, count)
    .sort((a, b) => a.start - b.start);
}

/**
 * Cut points between lines, at the middle of each pause, on a frame boundary of `fps` so the
 * picture and the sound can be cut at the same instant. Returns the slice bounds from 0 to the
 * read's end (also on a frame boundary, never past `totalSeconds`).
 */
export function lineSlices(pauses: readonly QuietRun[], totalSeconds: number, fps: number): { start: number; end: number; frames: number }[] {
  const frameOf = (seconds: number) => Math.round(seconds * fps);
  const bounds = [0, ...pauses.map((pause) => frameOf((pause.start + pause.end) / 2)), Math.floor(totalSeconds * fps + 1e-6)];
  const slices: { start: number; end: number; frames: number }[] = [];
  for (let index = 0; index < bounds.length - 1; index++) {
    const frames = bounds[index + 1] - bounds[index];
    if (frames <= 0) throw new Error(`Slice ${index + 1} would be empty; the pauses are out of order.`);
    slices.push({ start: bounds[index] / fps, end: bounds[index + 1] / fps, frames });
  }
  return slices;
}

/** The smallest frame count of the form k*n+c that covers `seconds` at `fps` (never shorter than the sound). */
export function framesCovering(seconds: number, fps: number, k: number, c: number, max?: number): number {
  const wanted = Math.ceil(seconds * fps - 1e-6);
  const frames = Math.max(c, Math.ceil((wanted - c) / k) * k + c);
  if (max !== undefined && frames > max) throw new Error(`${seconds.toFixed(2)} s needs ${frames} frames, over this model's ${max}.`);
  return frames;
}

// ---------------------------------------------------------------------------------------------
// Pass rules (the maintainer's, December 21): pitch within plus or minus 5 percent, loudness within 1.5 LU.

export const PITCH_TOLERANCE = 0.05;
export const LOUDNESS_TOLERANCE_LU = 1.5;

export interface Spread {
  min: number;
  max: number;
  /** Pitch: the largest distance from the first value, as a fraction of it. Loudness: max minus min, in LU. */
  deviation: number;
  /** Pitch only: (max - min) / min, the stricter reading (every value within 5 percent of every other). */
  range: number;
  pass: boolean;
}

/**
 * Pitch passes when every value is within plus or minus 5 percent of the first (the first read, or
 * the first line, is the reference). `range` reports the stricter reading beside it.
 */
export function pitchSpread(values: readonly number[]): Spread {
  const finite = values.filter((value) => Number.isFinite(value));
  const min = Math.min(...finite);
  const max = Math.max(...finite);
  if (finite.length < 2 || finite.length !== values.length) return { min, max, deviation: Number.NaN, range: Number.NaN, pass: false };
  const reference = finite[0];
  const deviation = Math.max(...finite.map((value) => Math.abs(value - reference) / reference));
  return { min, max, deviation, range: (max - min) / min, pass: deviation <= PITCH_TOLERANCE + 1e-9 };
}

/** Integrated loudness values all within 1.5 LU of each other. */
export function loudnessSpread(values: readonly number[]): Spread {
  const finite = values.filter((value) => Number.isFinite(value));
  const min = Math.min(...finite);
  const max = Math.max(...finite);
  if (finite.length < 2 || finite.length !== values.length) return { min, max, deviation: Number.NaN, range: Number.NaN, pass: false };
  return { min, max, deviation: max - min, range: max - min, pass: max - min <= LOUDNESS_TOLERANCE_LU + 1e-9 };
}

/**
 * How closely a clip's sound matches the file it was made from, with the clip shifted by up to
 * `maxLagSamples` either way (an encoder adds a delay): the best lag and the signal to difference
 * ratio in dB over the reference's length. Identical samples give Infinity.
 */
export function waveformMatch(reference: Float32Array, candidate: Float32Array, maxLagSamples: number): { lagSamples: number; snrDb: number; correlation: number } {
  let best = { lagSamples: 0, correlation: -Infinity };
  const energy = (from: Float32Array) => from.reduce((sum, value) => sum + value * value, 0);
  const referenceEnergy = energy(reference);
  for (let lag = -maxLagSamples; lag <= maxLagSamples; lag++) {
    let dot = 0;
    let candidateEnergy = 0;
    for (let index = 0; index < reference.length; index++) {
      const other = candidate[index + lag] ?? 0;
      dot += reference[index] * other;
      candidateEnergy += other * other;
    }
    const correlation = referenceEnergy > 0 && candidateEnergy > 0 ? dot / Math.sqrt(referenceEnergy * candidateEnergy) : 0;
    if (correlation > best.correlation) best = { lagSamples: lag, correlation };
  }
  let noise = 0;
  for (let index = 0; index < reference.length; index++) {
    const delta = reference[index] - (candidate[index + best.lagSamples] ?? 0);
    noise += delta * delta;
  }
  return { lagSamples: best.lagSamples, snrDb: noise > 0 ? 10 * Math.log10(referenceEnergy / noise) : Infinity, correlation: best.correlation };
}
