/**
 * Times in the edit decision list editor: shown and read back to the millisecond, the precision the
 * list stores (`timeOnRecording` in `@creator-lab/core/domain/edl`), so a drafted time fits the
 * field, saving an unchanged list changes nothing, and the latest time offered is the recording's
 * last millisecond (`recordingEnd`), never its unrounded length. Pure and tested.
 * @packageDocumentation
 */
import { EDL_MIN_WINDOW_SECONDS, type Edl, EdlCueSchema, EdlPatchSchema, recordingEnd, timeOnRecording } from "@creator-lab/core/domain/edl";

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

export type EdlRefusal = { ok: false; field: string; message: string };

const CAPTION_MAX_CHARACTERS = EdlCueSchema.shape.text.maxLength ?? 80;

/**
 * The first rule of the list a row breaks, checked on the times as the list will store them
 * (`timeOnRecording`), so the editor names the field instead of passing the server's schema text on.
 * The rules are the domain's (`EdlWindowSchema`, `EdlCueSchema`, `EdlSchema`): a window lasts at
 * least `EDL_MIN_WINDOW_SECONDS` and shows a beat once, a caption has text (trimmed, at most 80
 * characters, two lines) and ends after it starts, and neither windows nor captions overlap.
 */
function ruleBroken(payload: EdlPayload, durationSeconds: number): EdlRefusal | null {
  const at = (seconds: number) => timeOnRecording(seconds, durationSeconds);
  const show = (seconds: number) => formatEdlTime(at(seconds));
  const refuse = (field: string, message: string): EdlRefusal => ({ ok: false, field, message });
  for (const [index, window] of payload.windows.entries()) {
    const name = `Window ${index + 1}`;
    const length = Math.round((at(window.end) - at(window.start)) * 1000) / 1000;
    if (length <= 0) return refuse(`${name} end`, `${name} ends at ${show(window.end)} s, not after its start at ${show(window.start)} s.`);
    if (length < EDL_MIN_WINDOW_SECONDS - 1e-6) return refuse(`${name} end`, `${name} lasts ${formatEdlTime(length)} s; a window lasts at least ${EDL_MIN_WINDOW_SECONDS} s.`);
    const earlier = payload.windows.findIndex((other) => other.beatIndex === window.beatIndex);
    if (earlier < index) return refuse(`${name} beat`, `${name} shows beat ${window.beatIndex}, as window ${earlier + 1} does; each beat fills at most one window.`);
  }
  for (const [index, cue] of payload.captions.entries()) {
    const name = `Caption ${index + 1}`;
    const text = cue.text.trim();
    if (!text) return refuse(`${name} text`, `${name} has no text.`);
    if (text.length > CAPTION_MAX_CHARACTERS) return refuse(`${name} text`, `${name} is ${text.length} characters; a caption is at most ${CAPTION_MAX_CHARACTERS}.`);
    if (text.split("\n").filter((line) => line.trim()).length > 2) return refuse(`${name} text`, `${name} has more than two lines.`);
    if (at(cue.end) <= at(cue.start)) return refuse(`${name} end`, `${name} ends at ${show(cue.end)} s, not after its start at ${show(cue.start)} s.`);
  }
  const overlap = (kind: "Window" | "Caption", entries: readonly { start: number; end: number }[]): EdlRefusal | null => {
    const order = entries.map((entry, index) => ({ index, start: at(entry.start), end: at(entry.end) })).sort((a, b) => a.start - b.start);
    for (let position = 1; position < order.length; position += 1) {
      const [before, after] = [order[position - 1], order[position]];
      if (after.start < before.end - 1e-6) {
        const plural = kind === "Window" ? "windows" : "captions";
        return refuse(
          `${kind} ${after.index + 1} start`,
          `${kind} ${after.index + 1} (${formatEdlTime(after.start)} to ${formatEdlTime(after.end)} s) overlaps ${kind.toLowerCase()} ${before.index + 1} (${formatEdlTime(before.start)} to ${formatEdlTime(before.end)} s); ${plural} do not overlap.`,
        );
      }
    }
    return null;
  };
  return overlap("Window", payload.windows) ?? overlap("Caption", payload.captions);
}

/**
 * Anything else the tool's input schema would refuse (the domain's own `EdlPatchSchema`, such as
 * more windows or captions than a list holds), named by its row and said without the schema's path.
 */
function schemaBroken(payload: EdlPayload): EdlRefusal | null {
  const result = EdlPatchSchema.safeParse(payload);
  if (result.success) return null;
  const issue = result.error.issues[0];
  const [list, row, key] = issue.path;
  const kind = list === "windows" ? "Window" : "Caption";
  const plural = list === "windows" ? "windows" : "captions";
  if (typeof row !== "number") {
    const most = issue.code === "too_big" ? Number(issue.maximum) : null;
    const count = list === "windows" ? payload.windows.length : payload.captions.length;
    return { ok: false, field: "", message: most !== null ? `A list holds at most ${most} ${plural}; this one has ${count}.` : `The ${plural} are not valid: ${issue.message}` };
  }
  const name = `${kind} ${row + 1}`;
  const field = typeof key === "string" ? `${name} ${key === "beatIndex" ? "beat" : key}` : `${name} end`;
  return { ok: false, field, message: `${name}: ${issue.message}` };
}

/**
 * The `save_edl` input for the editor's rows, or the first field that cannot be read or breaks a
 * rule of the list (with its label and a plain message), so the form never sends an empty field as
 * 0, never relies on the browser to refuse it, and never shows the server's schema text.
 */
export function edlPayload(
  rows: { windows: readonly EdlWindowRow[]; captions: readonly EdlCaptionRow[] },
  durationSeconds: number,
): { ok: true; payload: EdlPayload } | EdlRefusal {
  const read = (label: string, value: string) => {
    const parsed = parseEdlTime(label, value, durationSeconds);
    if (!parsed.ok) throw Object.assign(new Error(parsed.message), { field: label });
    return parsed.seconds;
  };
  let payload: EdlPayload;
  try {
    payload = {
      windows: rows.windows.map((row, index) => ({ beatIndex: row.beatIndex, start: read(`Window ${index + 1} start`, row.start), end: read(`Window ${index + 1} end`, row.end) })),
      captions: rows.captions.map((row, index) => ({ text: row.text.trim(), start: read(`Caption ${index + 1} start`, row.start), end: read(`Caption ${index + 1} end`, row.end) })),
    };
  } catch (cause) {
    const error = cause as Error & { field?: string };
    if (!error.field) throw cause;
    return { ok: false, field: error.field, message: error.message };
  }
  return ruleBroken(payload, durationSeconds) ?? schemaBroken(payload) ?? { ok: true, payload };
}

/**
 * A refusal from the server in plain words: a schema report ("invalid: ✖ A window lasts at least
 * 0.5 s. → at windows[0]", the path on the same line or the next) loses its code, marks, and paths; a sentence from the domain is kept as it is.
 */
export function plainEdlError(message: string): string {
  if (!message.includes("✖")) return message;
  const lines = message
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.includes("✖"))
    .map((line) => line.slice(line.indexOf("✖") + 1).replace(/\s*→ at .*$/, "").trim())
    .filter(Boolean);
  const text = lines.join(" ") || "it is not valid.";
  return /^The edit decision list was not saved/.test(text) ? text : `The edit decision list was not saved: ${text}`;
}

/**
 * The attributes of an editor field: the one a refusal names is marked invalid and points at the
 * message (`aria-describedby`, the message's id), so a screen reader reads the reason with the field.
 */
export function refusedFieldProps(label: string, invalid: string | null, messageId: string): { "aria-invalid"?: true; "aria-describedby"?: string } {
  return invalid === label ? { "aria-invalid": true, "aria-describedby": messageId } : {};
}
