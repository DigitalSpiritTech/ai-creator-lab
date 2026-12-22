/**
 * Versioned UGC ad scripts made of beats, following the ugc-script skill.
 * @packageDocumentation
 */
import { z } from "zod";
import { IdSchema, TimestampSchema, optionalText, text, wordCount } from "./common";
import { fail } from "./failure";

export const BeatTypeSchema = z.enum(["talking", "broll", "textcard"]);
export type BeatType = z.infer<typeof BeatTypeSchema>;

/**
 * The Ad's purposes, then the long-form ones a Video adds (`intro`, `point`, `outro`), then the
 * dramatic ones a Microdrama episode adds (`setup`, `conflict`, `twist`, `cliffhanger`). Which of
 * them a script accepts depends on the piece it is for (`PURPOSES` in `./content`): an Ad, a Video,
 * and a Short take the first eight, as before; an episode takes hook, setup, conflict, reveal,
 * twist, and cliffhanger.
 */
export const BeatPurposeSchema = z.enum(["hook", "problem", "reveal", "proof", "cta", "intro", "point", "outro", "setup", "conflict", "twist", "cliffhanger"]);
export type BeatPurpose = z.infer<typeof BeatPurposeSchema>;

/** The most characters one beat shows in frame (shot and reverse shot, or both in one frame). */
export const MAX_IN_FRAME = 2;

/**
 * The most beats any script holds (a Video's). Each content type has its own, lower limit
 * (`MAX_BEATS` in `./content`), which `save_script` applies from the project's content type.
 */
export const MAX_SCRIPT_BEATS = 64;

/** Speech at a natural pace; a line fits its beat when `words / WORDS_PER_SECOND` is within the beat's seconds. */
export const WORDS_PER_SECOND = 2.5;

/** The most words a beat's line can hold: a brisk three words per second. */
export function maxWords(durationSeconds: number): number {
  return Math.ceil(durationSeconds * 3);
}

const beatFields = {
  type: BeatTypeSchema,
  purpose: BeatPurposeSchema,
  /**
   * What the creator says during the beat: on camera on a talking beat (the video model generates
   * the speech), as a voice-over on b-roll and text cards (generated separately and mixed in at
   * export). Empty means a silent beat.
   */
  spokenLine: optionalText(300),
  onScreenText: optionalText(80),
  visual: text(400),
  setting: optionalText(200),
  productVisible: z.boolean().default(false),
  /** Seconds, 1 to 15; each video recipe states what it accepts (LTX any length, Kling whole seconds 3 to 15, Wan 5). */
  durationSeconds: z.number().positive().max(15).default(5),
  notes: optionalText(500),
  /**
   * A chapter title that starts a new chapter at this beat (a Video's YouTube chapters). Empty
   * continues the chapter before. Editing it keeps every approval.
   */
  section: optionalText(80),
  /**
   * The Library characters in frame (their ids; each must be linked to the project), at most two.
   * Left out means what it meant before casts existed: the project's first character, on a talking
   * beat. Left out of storage while unset, so a beat without a cast is saved as before.
   */
  inFrame: z
    .array(IdSchema)
    .min(1, "Name at least one character in frame, or leave inFrame out for the project's first character.")
    .max(MAX_IN_FRAME, `A beat shows at most ${MAX_IN_FRAME} characters in frame.`)
    .optional()
    .describe("Ids of the linked Library characters in frame, at most two. Leave out for the project's first character."),
  /**
   * The one linked character who speaks the beat's line (on camera on a talking beat, as the
   * voice-over otherwise). Left out means the project's first character, as before.
   */
  speakerId: IdSchema.optional().describe("Id of the one linked character who speaks the line. Leave out for the project's first character; an episode's talking beats must name it, in frame."),
};

type BeatShape = { type: BeatType; spokenLine: string; onScreenText: string; durationSeconds: number; inFrame?: string[] };

function checkBeat(beat: BeatShape, context: z.RefinementCtx): void {
  if (beat.inFrame && new Set(beat.inFrame).size !== beat.inFrame.length) {
    context.addIssue({ code: "custom", message: "Name each character in frame once.", path: ["inFrame"] });
  }
  if (beat.type === "talking" && beat.spokenLine.length === 0) {
    context.addIssue({ code: "custom", message: "A talking beat needs a spoken line.", path: ["spokenLine"] });
  }
  const words = wordCount(beat.spokenLine);
  if (words > maxWords(beat.durationSeconds)) {
    const needed = Math.ceil(words / WORDS_PER_SECOND);
    context.addIssue({
      code: "custom",
      message: `A ${words}-word line needs about ${needed} s at a natural pace; this beat is ${beat.durationSeconds} s. Shorten the line or lengthen the beat (up to 15 s).`,
      path: ["spokenLine"],
    });
  }
  const lines = beat.onScreenText.split("\n").filter((line) => line.trim().length > 0);
  if (lines.length > 2 || lines.some((line) => wordCount(line) > 6)) {
    context.addIssue({
      code: "custom",
      message: "On-screen text is at most two lines of six words.",
      path: ["onScreenText"],
    });
  }
}

/** A beat as written by the assistant or the user; its index comes from its position. */
export const BeatInputSchema = z.object(beatFields).strict().superRefine(checkBeat);
export type BeatInput = z.input<typeof BeatInputSchema>;

export const BeatSchema = z
  .object({ index: z.number().int().positive(), ...beatFields })
  .strict()
  .superRefine(checkBeat);
export type Beat = z.infer<typeof BeatSchema>;

export const ScriptSchema = z
  .object({
    id: IdSchema,
    projectId: IdSchema,
    title: text(120),
    version: z.number().int().positive(),
    beats: z.array(BeatSchema).min(1).max(MAX_SCRIPT_BEATS),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
  })
  .strict()
  .refine(
    (script) => script.beats.every((beat, position) => beat.index === position + 1),
    "Beats are numbered from 1 in order.",
  );
export type Script = z.infer<typeof ScriptSchema>;

/** Which beats lose approvals after a revision. Beat numbers are 1-based. */
export const ScriptChangeSchema = z
  .object({
    stillInvalidated: z.array(z.number().int().positive()),
    clipInvalidated: z.array(z.number().int().positive()),
    voiceInvalidated: z.array(z.number().int().positive()),
    added: z.array(z.number().int().positive()),
    removed: z.array(z.number().int().positive()),
  })
  .strict();
export type ScriptChange = z.infer<typeof ScriptChangeSchema>;

function numberBeats(beats: BeatInput[]): Beat[] {
  return beats.map((beat, position) => BeatSchema.parse({ ...beat, index: position + 1 }));
}

export function createScript(id: string, projectId: string, title: string, beats: BeatInput[], now: number): Script {
  return ScriptSchema.parse({
    id,
    projectId,
    title,
    version: 1,
    beats: numberBeats(beats),
    createdAt: now,
    updatedAt: now,
  });
}

/**
 * What a still is composed from, including who is in frame when the beat names it. A change here
 * invalidates the beat's still and clip. A beat without a cast signs exactly as before.
 */
export function visualSignature(beat: Beat): string {
  const base = [beat.type, beat.visual, beat.setting, beat.productVisible];
  return JSON.stringify(beat.inFrame ? [...base, beat.inFrame] : base);
}

/**
 * What a clip adds on top of its still: its length, and on a talking beat the line the video model
 * speaks and (when the beat names one) who speaks it. A b-roll or text card clip never carries its
 * line (that is the voice-over), so editing the line or the speaker there keeps the clip.
 */
export function clipSignature(beat: Beat): string {
  const talking = beat.type === "talking";
  const base = [talking ? beat.spokenLine : "", beat.durationSeconds];
  return JSON.stringify(talking && beat.speakerId ? [...base, beat.speakerId] : base);
}

/** What a voice-over is made from: the line, and the speaker when the beat names one. A change here invalidates the beat's voice-over. */
export function voiceSignature(beat: Beat): string {
  return JSON.stringify(beat.speakerId ? [beat.spokenLine, beat.speakerId] : [beat.spokenLine]);
}

/**
 * Compares two versions of a script: a beat whose visual (or who is in frame) changed loses its
 * still and clip; a talking beat whose line, length, or speaker changed loses only its clip; a line
 * or speaker change on any beat loses its voice-over; text-only edits (on-screen text, purpose,
 * notes) keep everything.
 */
export function diffScripts(before: Script, after: Script): ScriptChange {
  const change: ScriptChange = { stillInvalidated: [], clipInvalidated: [], voiceInvalidated: [], added: [], removed: [] };
  for (const beat of after.beats) {
    const previous = before.beats[beat.index - 1];
    if (!previous) {
      change.added.push(beat.index);
      continue;
    }
    if (visualSignature(previous) !== visualSignature(beat)) {
      change.stillInvalidated.push(beat.index);
      change.clipInvalidated.push(beat.index);
    } else if (clipSignature(previous) !== clipSignature(beat)) {
      change.clipInvalidated.push(beat.index);
    }
    if (voiceSignature(previous) !== voiceSignature(beat)) change.voiceInvalidated.push(beat.index);
  }
  for (const beat of before.beats) {
    if (beat.index > after.beats.length) change.removed.push(beat.index);
  }
  return change;
}

/** Saves a new script version and reports which beats lose approvals (see `diffScripts`). */
export function reviseScript(
  script: Script,
  title: string,
  beats: BeatInput[],
  now: number,
): { script: Script; change: ScriptChange } {
  const next = ScriptSchema.parse({
    ...script,
    title,
    version: script.version + 1,
    beats: numberBeats(beats),
    updatedAt: now,
  });
  return { script: next, change: diffScripts(script, next) };
}

/**
 * How `save_script` reads its beats: `replace` (the whole script), `append` (added after the
 * current beats), or `replace_from` (the beats from `fromBeat` onward replaced, possibly by none).
 */
export const ScriptSaveModeSchema = z.enum(["replace", "append", "replace_from"]);
export type ScriptSaveMode = z.infer<typeof ScriptSaveModeSchema>;

/** A saved beat as input again: the same fields, renumbered by position on the next save. */
export function beatInputOf(beat: Beat): BeatInput {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { index, ...input } = beat;
  return input;
}

/** Refuses `fromBeat` with any mode but `replace_from`, before anything is read. */
export function checkScriptSaveMode(mode: ScriptSaveMode, fromBeat: number | undefined): void {
  if (fromBeat !== undefined && mode !== "replace_from") fail("invalid", `fromBeat goes with mode "replace_from" only; mode "${mode}" does not take it.`);
}

/**
 * The full beat list a save makes from the current script: `beats` itself for `replace`, the
 * current beats then `beats` for `append`, and the beats before `fromBeat` then `beats` for
 * `replace_from` (`fromBeat` from 1 to the current count plus 1; `beats` may be empty to drop the
 * tail). The result still goes through `reviseScript` and the content type's limits; this only
 * builds it.
 */
export function mergeScriptBeats(current: Script, mode: ScriptSaveMode, beats: readonly BeatInput[], fromBeat?: number): BeatInput[] {
  checkScriptSaveMode(mode, fromBeat);
  if (mode === "replace") return [...beats];
  if (mode === "append") {
    if (beats.length === 0) fail("invalid", 'Mode "append" needs at least one beat to add.');
    return [...current.beats.map(beatInputOf), ...beats];
  }
  const count = current.beats.length;
  if (fromBeat === undefined) fail("invalid", `Mode "replace_from" needs fromBeat, the first beat to replace: 1 to ${count + 1}.`);
  if (!Number.isInteger(fromBeat) || fromBeat < 1 || fromBeat > count + 1) {
    fail("invalid", `fromBeat ${fromBeat} is out of range: this script has ${count} beats, so fromBeat is 1 to ${count + 1}.`);
  }
  return [...current.beats.slice(0, fromBeat - 1).map(beatInputOf), ...beats];
}
