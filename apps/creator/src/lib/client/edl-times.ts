/**
 * Times in the edit decision list editor: shown and read back to the millisecond, the precision the
 * list stores (`timeOnRecording` in `@creator-lab/core/domain/edl`), so a drafted time fits the
 * field, saving an unchanged list changes nothing, and the latest time offered is the recording's
 * last millisecond (`recordingEnd`), never its unrounded length. Pure and tested.
 * @packageDocumentation
 */
import { type Edl, recordingEnd, timeOnRecording } from "@creator-lab/core/domain/edl";

/** The field step: one millisecond, so every stored time is a valid value. */
export const EDL_TIME_STEP = 0.001;

/**
 * A stored time as the editor shows it: to the millisecond, trailing zeros trimmed down to two
 * decimals ("2.215", "7.92", "3.00"). A time finer than a millisecond is rounded down, so a
 * recording's raw length shows as its last millisecond, never a time past it.
 */
export function formatEdlTime(seconds: number): string {
  const text = recordingEnd(seconds).toFixed(3);
  return text.endsWith("0") ? text.slice(0, -1) : text;
}

/** The latest time a person can type, as shown: "15.416" for a 15.416667 s recording. */
export function recordingEndLabel(durationSeconds: number): string {
  return formatEdlTime(recordingEnd(durationSeconds));
}

export type ParsedTime = { ok: true; seconds: number } | { ok: false; message: string };

/**
 * Reads a typed time. An empty or non-numeric field, a negative time, or a time past the recording
 * (after the list's own rule places it: a time naming the end to the millisecond is the end) is
 * refused with a plain message naming the field.
 */
export function parseEdlTime(label: string, value: string, durationSeconds: number): ParsedTime {
  const text = value.trim();
  if (!text) return { ok: false, message: `${label} is empty. Enter a time in seconds.` };
  const seconds = Number(text);
  if (!Number.isFinite(seconds)) return { ok: false, message: `${label} is not a time in seconds.` };
  if (seconds < 0) return { ok: false, message: `${label} is before the recording starts.` };
  const end = recordingEnd(durationSeconds);
  if (timeOnRecording(seconds, durationSeconds) > end) {
    return { ok: false, message: `${label} is past the end of the recording: the latest time is ${recordingEndLabel(durationSeconds)} s.` };
  }
  return { ok: true, seconds };
}

type Row = { start: string; end: string };
export type EdlWindowRow = Row & { beatIndex: number };
export type EdlCaptionRow = Row & { text: string };

/** The editor's rows for a stored list. */
export function edlRows(edl: Pick<Edl, "windows" | "captions">): { windows: EdlWindowRow[]; captions: EdlCaptionRow[] } {
  return {
    windows: edl.windows.map((window) => ({ beatIndex: window.beatIndex, start: formatEdlTime(window.start), end: formatEdlTime(window.end) })),
    captions: edl.captions.map((cue) => ({ text: cue.text, start: formatEdlTime(cue.start), end: formatEdlTime(cue.end) })),
  };
}

export type EdlPayload = {
  windows: { beatIndex: number; start: number; end: number }[];
  captions: { text: string; start: number; end: number }[];
};

/**
 * The `save_edl` input for the editor's rows, or the first field that cannot be read (with its
 * label and message), so the form never sends an empty field as 0 or relies on the browser to refuse it.
 */
export function edlPayload(
  rows: { windows: readonly EdlWindowRow[]; captions: readonly EdlCaptionRow[] },
  durationSeconds: number,
): { ok: true; payload: EdlPayload } | { ok: false; field: string; message: string } {
  const read = (label: string, value: string) => {
    const parsed = parseEdlTime(label, value, durationSeconds);
    if (!parsed.ok) throw Object.assign(new Error(parsed.message), { field: label });
    return parsed.seconds;
  };
  try {
    return {
      ok: true,
      payload: {
        windows: rows.windows.map((row, index) => ({ beatIndex: row.beatIndex, start: read(`Window ${index + 1} start`, row.start), end: read(`Window ${index + 1} end`, row.end) })),
        captions: rows.captions.map((row, index) => ({ text: row.text.trim(), start: read(`Caption ${index + 1} start`, row.start), end: read(`Caption ${index + 1} end`, row.end) })),
      },
    };
  } catch (cause) {
    const error = cause as Error & { field?: string };
    if (!error.field) throw cause;
    return { ok: false, field: error.field, message: error.message };
  }
}
