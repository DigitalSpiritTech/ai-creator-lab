/**
 * Content pieces (the Ad, the Video, and Shorts cut from a Video), their shots, the cut, and export
 * records. A shot is one beat's production: still candidates and approval, then clip candidates and
 * approval. An Ad assembled take-then-cutaways also has a take (one continuous talking clip of the
 * whole script, with candidates and an approval like a shot's slot) and its edit decision list, and
 * can have a read (every line read once in one voice, A40) that the take is made from (A41).
 * @packageDocumentation
 */
import { z } from "zod";
import type { Asset } from "./asset";
import { type ContentFormat, ContentFormatSchema } from "./format";
import {
  IdSchema,
  RevisionSchema,
  Sha256Schema,
  TimestampSchema,
  nextRevision,
  text,
} from "./common";
import { type Edl, EdlCueSchema, EdlSchema, MAX_TAKE_SECONDS, TAKE_ROUNDING_SECONDS, syncEdlToScript } from "./edl";
import { fail } from "./failure";
import type { BeatPurpose, Script, ScriptChange } from "./script";

/** `voice` holds the beat's voice-over audio; it stays empty on beats without a line. */
export const SlotKindSchema = z.enum(["still", "clip", "voice"]);
export type SlotKind = z.infer<typeof SlotKindSchema>;

const candidateIds = z.array(IdSchema).min(1).max(64);

export const SlotSchema = z
  .discriminatedUnion("state", [
    z.object({ state: z.literal("empty") }).strict(),
    z.object({ state: z.literal("open"), candidateIds, selectedId: IdSchema.nullable() }).strict(),
    z.object({ state: z.literal("approved"), candidateIds, assetId: IdSchema, approvedAt: TimestampSchema }).strict(),
  ])
  .refine((slot) => {
    if (slot.state === "open") return slot.selectedId === null || slot.candidateIds.includes(slot.selectedId);
    if (slot.state === "approved") return slot.candidateIds.includes(slot.assetId);
    return true;
  }, "Selections and approvals must be one of the slot's candidates.");
export type Slot = z.infer<typeof SlotSchema>;

/**
 * The kinds of content piece: the vertical Ad (UGC Creator), the horizontal Video (Video Studio, up
 * to about ten minutes), the vertical Short cut from a Video in the same project, and the vertical
 * episode of a Microdrama series (one project is one series).
 */
export const ContentPieceTypeSchema = z.enum(["ad", "video", "short", "episode"]);
export type ContentPieceType = z.infer<typeof ContentPieceTypeSchema>;

/** The most beats (and so shots) each kind of piece holds. */
export const MAX_BEATS = { ad: 8, video: 64, short: 12, episode: 32 } as const satisfies Record<ContentPieceType, number>;
/** A Video's longest total length in seconds (about ten minutes). */
export const MAX_VIDEO_SECONDS = 600;
/** A Short's longest total length in seconds. */
export const MAX_SHORT_SECONDS = 60;
/** An episode's longest total length in seconds (three minutes). */
export const MAX_EPISODE_SECONDS = 180;
/** The highest episode number in a series. */
export const MAX_EPISODES = 99;
/** The longest total length per kind of piece; an Ad is bounded by its eight beats of up to 15 s. */
export const MAX_SECONDS: Record<ContentPieceType, number | null> = { ad: null, video: MAX_VIDEO_SECONDS, short: MAX_SHORT_SECONDS, episode: MAX_EPISODE_SECONDS };

/** What each kind of piece is called in messages. */
export const PIECE_LABELS: Record<ContentPieceType, string> = { ad: "Ad", video: "Video", short: "Short", episode: "Episode" };

/** "An Ad", "A Video", "An Episode". */
/** "An Ad", "A Video", "A Short", "An episode": the product names keep their capital, an episode does not. */
function withArticle(type: ContentPieceType): string {
  const label = type === "episode" ? "episode" : PIECE_LABELS[type];
  return `${/^[AEIOU]/i.test(label) ? "An" : "A"} ${label}`;
}

/**
 * The beat purposes each kind of piece accepts. An Ad, a Video, and a Short accept the eight they
 * accepted before episodes existed; an episode accepts the dramatic ones.
 */
export const PURPOSES: Record<ContentPieceType, readonly BeatPurpose[]> = {
  ad: ["hook", "problem", "reveal", "proof", "cta", "intro", "point", "outro"],
  video: ["hook", "problem", "reveal", "proof", "cta", "intro", "point", "outro"],
  short: ["hook", "problem", "reveal", "proof", "cta", "intro", "point", "outro"],
  episode: ["hook", "setup", "conflict", "reveal", "twist", "cliffhanger"],
};

/** The format a kind of piece is made in: a Video is horizontal, an Ad, a Short, and an episode vertical. */
export function formatFor(type: ContentPieceType): ContentFormat {
  return type === "video" ? "16:9" : "9:16";
}

/**
 * Refuses a script that does not fit a kind of piece: more beats than it holds, or (a Video, a
 * Short, an episode) a longer total than it allows, or a beat purpose the kind does not take (an
 * episode's cliffhanger in an Ad, an Ad's call to action in an episode). Messages name the limit
 * and the script's count, or the beat and the purposes it may use.
 */
export function checkScriptFits(type: ContentPieceType, beats: readonly { durationSeconds: number; purpose?: BeatPurpose }[]): void {
  const limit = MAX_BEATS[type];
  if (beats.length > limit) {
    fail("invalid", `${withArticle(type)} holds at most ${limit} beats; this script has ${beats.length}.${type === "ad" ? " Cut it to eight beats, or make a Video in Video Studio for a longer piece." : ""}`);
  }
  const seconds = MAX_SECONDS[type];
  const total = totalSeconds(beats);
  if (seconds !== null && total > seconds + 1e-9) {
    fail("invalid", `${withArticle(type)} runs at most ${seconds} s; these beats add up to ${round(total)} s. Shorten or remove beats.`);
  }
  const accepted = PURPOSES[type];
  const wrong = beats.findIndex((beat) => beat.purpose !== undefined && !accepted.includes(beat.purpose));
  if (wrong >= 0) {
    fail("invalid", `Beat ${wrong + 1}'s purpose "${beats[wrong].purpose}" does not belong in ${withArticle(type).replace(/^A/, "a")}. Its beats use ${accepted.join(", ")}.`);
  }
}

function totalSeconds(beats: readonly { durationSeconds: number }[]): number {
  return beats.reduce((sum, beat) => sum + beat.durationSeconds, 0);
}

function round(seconds: number): number {
  return Math.round(seconds * 100) / 100;
}

/** Who set a reframed shot's focus: the attention crop on the source still, or a person. */
export const ReframeSourceSchema = z.enum(["attention", "person"]);
export type ReframeSource = z.infer<typeof ReframeSourceSchema>;

/**
 * A Short's shot that plays the source Video's approved horizontal clip as it is, cropped to 9:16
 * at export around `focusX` (0 is the left edge of the clip, 1 the right).
 */
export const ReframeSchema = z.object({ focusX: z.number().min(0).max(1), source: ReframeSourceSchema }).strict();
export type Reframe = z.infer<typeof ReframeSchema>;

export const ShotSchema = z
  .object({
    id: IdSchema,
    beatIndex: z.number().int().positive(),
    still: SlotSchema,
    clip: SlotSchema,
    voice: SlotSchema.default({ state: "empty" }),
    brokenAssetIds: z.array(IdSchema).default([]),
    /** Set only on a Short's shot whose clip is the source Video's approved clip, used as is. */
    reframe: ReframeSchema.nullable().default(null),
  })
  .strict();
export type Shot = z.infer<typeof ShotSchema>;

/**
 * How a Short makes one beat: `reframe` crops the source clip to 9:16 at export (free); `upscale`
 * crops it now and sends the crop through a `video_upscale` recipe (credits); `regenerate` composes
 * a new vertical still from the source still and makes a new clip (credits).
 */
export const ShortPathSchema = z.enum(["reframe", "upscale", "regenerate"]);
export type ShortPath = z.infer<typeof ShortPathSchema>;

/** Where a Short came from: its source Video, that Video's script version, and the source beats in the Short's order. */
export const DerivedFromSchema = z
  .object({
    contentId: IdSchema,
    scriptVersion: z.number().int().positive(),
    beats: z.array(z.number().int().positive()).min(1).max(MAX_BEATS.short),
    /** The path each beat took, in the same order as `beats`. */
    paths: z.array(ShortPathSchema).max(MAX_BEATS.short).default([]),
  })
  .strict()
  .refine((derived) => derived.paths.length === 0 || derived.paths.length === derived.beats.length, "A Short names one path per beat.");
export type DerivedFrom = z.infer<typeof DerivedFromSchema>;

/** Why a Short's script keeps its beat count: each beat is one of its Video's, named in `derivedFrom.beats`. */
export const SHORT_BEATS_FIXED = "A Short's beats come from its Video; derive a new Short to change which beats it has.";

/** Refuses a script for a Short (`content.derivedFrom`) with a different number of beats than the Short has. */
export function checkShortBeatCount(content: { derivedFrom: DerivedFrom | null }, beatCount: number): void {
  if (content.derivedFrom && beatCount !== content.derivedFrom.beats.length) fail("invalid", SHORT_BEATS_FIXED);
}

/**
 * Clears a shot's reframe once its still or clip is no longer the approved source pair. A later
 * `approveCandidate` given the Short's source puts it back when the pair is approved again.
 */
export function settleReframe(shot: Shot): Shot {
  if (!shot.reframe) return shot;
  return shot.still.state === "approved" && shot.clip.state === "approved" ? shot : { ...shot, reframe: null };
}

export const CutSchema = z
  .object({
    order: z.array(IdSchema),
    mute: z.boolean(),
    captions: z.boolean(),
  })
  .strict();
export type Cut = z.infer<typeof CutSchema>;

/**
 * How an Ad is made: `full` is the whole UGC Creator flow (character, face lock, body, sheet,
 * product, script, shots, voice-overs); `quick` is the Quick Ad (F11): a two-line brief, one
 * composed frame, one talking clip, and the export. Both use the same shots, cut, and assembly.
 */
export const AdModeSchema = z.enum(["full", "quick"]);
export type AdMode = z.infer<typeof AdModeSchema>;

/**
 * An episode's place in its series: its number, unique among the project's episodes (the order
 * they are listed and watched in). Its title is the piece's `title`.
 */
export const EpisodeRefSchema = z.object({ number: z.number().int().min(1).max(MAX_EPISODES) }).strict();
export type EpisodeRef = z.infer<typeof EpisodeRefSchema>;

export const ContentPieceSchema = z
  .object({
    id: IdSchema,
    projectId: IdSchema,
    type: ContentPieceTypeSchema,
    /** Saved before modes existed means `full`. */
    mode: AdModeSchema.default("full"),
    /** Saved before formats existed means vertical. A Video is 16:9; an Ad and a Short are 9:16. */
    format: ContentFormatSchema.default("9:16"),
    /** A Short's source Video; null on every other piece. */
    derivedFrom: DerivedFromSchema.nullable().default(null),
    /**
     * An episode's number in its series; absent on every other piece (and so absent from their
     * records and tool results, which stay as they were).
     */
    episode: EpisodeRefSchema.optional(),
    title: text(120),
    scriptId: IdSchema,
    scriptVersion: z.number().int().positive(),
    shots: z.array(ShotSchema).max(MAX_BEATS.video),
    cut: CutSchema,
    /** The full talking take for a take-then-cutaways export: every line of the script in one clip. */
    take: SlotSchema.default({ state: "empty" }),
    /** The take's edit decision list (a document, kind `edl`); null until one is drafted. */
    edl: EdlSchema.nullable().default(null),
    /**
     * The recording's read (A40): every line in beat order read once in one voice, an audio asset
     * with candidates and an approval like the take's. A take made from the approved read follows
     * it (A41). Saved before reads existed means empty; the store leaves it out while it is empty.
     */
    read: SlotSchema.default({ state: "empty" }),
    revision: RevisionSchema,
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
  })
  .strict()
  .refine(
    (content) => content.shots.every((shot, position) => shot.beatIndex === position + 1),
    "Shots follow the script's beats in order.",
  )
  .refine((content) => {
    const ids = content.shots.map((shot) => shot.id);
    return content.cut.order.length === ids.length && content.cut.order.every((id) => ids.includes(id));
  }, "The cut orders every shot exactly once.")
  .refine((content) => content.format === formatFor(content.type), "A Video is horizontal (16:9); an Ad and a Short are vertical (9:16).")
  .refine((content) => (content.type === "short") === (content.derivedFrom !== null), "A Short names the Video it was derived from; no other piece does.")
  .refine((content) => (content.type === "episode") === (content.episode !== undefined), "An episode carries its number in the series; no other piece does.")
  .refine((content) => content.shots.length <= MAX_BEATS[content.type], {
    message: "This piece has more beats than its kind holds (an Ad 8, a Video 64, a Short 12, an episode 32).",
  })
  .refine((content) => content.type === "short" || content.shots.every((shot) => shot.reframe === null), "Only a Short's shots are reframed.")
  .refine((content) => !content.derivedFrom || content.derivedFrom.beats.length === content.shots.length, "A Short names one source beat per shot.");
export type ContentPiece = z.infer<typeof ContentPieceSchema>;

export const ExportSourceSchema = z
  .object({
    shotId: IdSchema,
    beatIndex: z.number().int().positive(),
    assetId: IdSchema,
    sha256: Sha256Schema,
    /** Segment length in the export: the clip's length (or the beat's, for a still) rounded to whole frames. */
    durationSeconds: z.number().positive().max(60),
    onScreenText: z.string().max(80),
    /** A talking beat: the clip's own sound is speech and is leveled with the voice-overs. */
    speech: z.boolean().default(false),
    /** The approved voice-over take mixed over this segment, when the beat has one. */
    voice: z.object({ assetId: IdSchema, sha256: Sha256Schema, durationSeconds: z.number().positive() }).strict().optional(),
    /** Take-then-cutaways: where on the take this clip replaces the picture, in seconds. */
    window: z.object({ start: z.number().nonnegative(), end: z.number().positive() }).strict().optional(),
    /** A Short's reframed beat: the horizontal clip is cropped to 9:16 around `focusX` before scaling. */
    reframe: z.object({ focusX: z.number().min(0).max(1) }).strict().optional(),
    /**
     * An episode's talking clip made from its read (A48): its sound is the read, already leveled to the
     * export's voice level and encoded once, so the export keeps it as it is (no second leveling).
     * Absent on every other source.
     */
    leveled: z.literal(true).optional(),
  })
  .strict();
export type ExportSource = z.infer<typeof ExportSourceSchema>;

/** One YouTube chapter line: where it starts in the export, in seconds, and its title. */
export const ChapterSchema = z.object({ start: z.number().nonnegative(), title: text(80) }).strict();
export type Chapter = z.infer<typeof ChapterSchema>;

/** YouTube lists chapters only when there are at least three, each at least ten seconds long. */
export const MIN_CHAPTERS = 3;
export const MIN_CHAPTER_SECONDS = 10;
/** The first chapter's title when the piece opens with more than ten seconds before its first section. */
export const INTRO_CHAPTER = "Intro";

/**
 * YouTube chapter lines for an export: each run of beats under one `section` title is a chapter
 * starting where its first beat starts in the cut. The first chapter starts at 0:00. When the
 * first section starts later, what comes before it becomes an "Intro" chapter if it lasts ten
 * seconds or more, and otherwise opens the first section's chapter (a short hook). Consecutive
 * beats with the same title stay one chapter. Empty unless YouTube's rules hold: at least three
 * chapters, each at least ten seconds.
 */
export function youtubeChapters(segments: readonly { durationSeconds: number; section: string }[]): Chapter[] {
  const marks: Chapter[] = [];
  let start = 0;
  for (const segment of segments) {
    const title = segment.section.trim();
    if (title && marks.at(-1)?.title !== title) marks.push({ start, title });
    start += segment.durationSeconds;
  }
  const total = start;
  if (marks.length === 0) return [];
  const lead = marks[0].start;
  const chapters = lead === 0 ? marks : lead >= MIN_CHAPTER_SECONDS ? [{ start: 0, title: INTRO_CHAPTER }, ...marks] : [{ ...marks[0], start: 0 }, ...marks.slice(1)];
  if (chapters.length < MIN_CHAPTERS) return [];
  const lasting = chapters.every((chapter, index) => (chapters[index + 1]?.start ?? total) - chapter.start >= MIN_CHAPTER_SECONDS - 1e-9);
  return lasting ? chapters.map((chapter) => ({ start: Math.round(chapter.start * 1000) / 1000, title: chapter.title })) : [];
}

/** A chapter start as YouTube reads it in a description: `m:ss`, or `h:mm:ss` from an hour. */
export function chapterTimestamp(seconds: number): string {
  const whole = Math.floor(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = String(whole % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

/**
 * How an export is built: `component` joins one approved clip per beat in cut order;
 * `take_cutaways` keeps one continuous talking take (its sound untouched) and replaces the picture
 * in the EDL's b-roll windows, with captions at the EDL's times.
 */
export const AssemblyStrategySchema = z.enum(["component", "take_cutaways"]);
export type AssemblyStrategy = z.infer<typeof AssemblyStrategySchema>;

/** The approved take a take-then-cutaways export was cut from, pinned by hash. */
export const ExportTakeSchema = z
  .object({ assetId: IdSchema, sha256: Sha256Schema, durationSeconds: z.number().positive().max(MAX_TAKE_SECONDS + TAKE_ROUNDING_SECONDS) })
  .strict();
export type ExportTake = z.infer<typeof ExportTakeSchema>;

const exportBase = {
  id: IdSchema,
  contentId: IdSchema,
  projectId: IdSchema,
  contentRevision: RevisionSchema,
  scriptVersion: z.number().int().positive(),
  options: z.object({ mute: z.boolean(), captions: z.boolean() }).strict(),
  /** The export's frame: 1080 x 1920 for 9:16, 1920 x 1080 for 16:9 (`exportSize`). */
  format: ContentFormatSchema.default("9:16"),
  /** Component: one clip per beat. Take-then-cutaways: the windows' clips (possibly none). */
  sources: z.array(ExportSourceSchema).max(MAX_BEATS.video),
  /** A Video's YouTube chapters, frozen at the start of the export (`youtubeChapters`); empty otherwise. */
  chapters: z.array(ChapterSchema).max(64).default([]),
  strategy: AssemblyStrategySchema.default("component"),
  /** Take-then-cutaways: the take, the EDL version it was cut from, and its captions as frozen. */
  take: ExportTakeSchema.optional(),
  edlVersion: z.number().int().positive().optional(),
  captionCues: z.array(EdlCueSchema).max(64).optional(),
  brokenAssetIds: z.array(IdSchema).default([]),
  createdAt: TimestampSchema,
};

export const ExportRecordSchema = z.discriminatedUnion("status", [
  z.object({ ...exportBase, status: z.literal("rendering") }).strict(),
  z
    .object({
      ...exportBase,
      status: z.literal("completed"),
      assetId: IdSchema,
      sha256: Sha256Schema,
      durationSeconds: z.number().positive(),
      /** The ffmpeg graph and encoder settings, summarized for the source record. */
      filterSummary: z.string().max(2000),
      completedAt: TimestampSchema,
    })
    .strict(),
  z.object({ ...exportBase, status: z.literal("failed"), error: text(500), failedAt: TimestampSchema }).strict(),
]).refine(
  (record) =>
    record.strategy === "take_cutaways"
      ? record.take !== undefined && record.edlVersion !== undefined
      : record.sources.length > 0 && record.take === undefined,
  "A component export has one source per beat; a recording-with-cutaways export names its recording and EDL version.",
);
export type ExportRecord = z.infer<typeof ExportRecordSchema>;

/** Every export runs at this frame rate. */
export const EXPORT_FPS = 24;
/** The vertical (9:16) export size, kept for callers from before formats; new code uses `exportSize(format)`. */
export const EXPORT_WIDTH = 1080;
export const EXPORT_HEIGHT = 1920;

/** Rounds a length to whole frames at the export frame rate. */
export function wholeFrames(seconds: number): number {
  return Math.max(1, Math.round(seconds * EXPORT_FPS));
}

const EMPTY_SLOT: Slot = { state: "empty" };

/** A shot with nothing generated yet. */
export function emptyShot(id: string, beatIndex: number): Shot {
  return { id, beatIndex, still: EMPTY_SLOT, clip: EMPTY_SLOT, voice: EMPTY_SLOT, brokenAssetIds: [], reframe: null };
}

/**
 * Creates an Ad (or, with `type` video, a Video; with `type` episode and its `episode` number, an
 * episode) for a script version with one empty shot per beat, in beat order. The format follows the
 * type. A script with more beats than the type holds is refused.
 */
export function planShots(
  id: string,
  script: Script,
  title: string,
  now: number,
  newId: () => string,
  mode: AdMode = "full",
  type: Exclude<ContentPieceType, "short"> = "ad",
  episode?: EpisodeRef,
): ContentPiece {
  checkScriptFits(type, script.beats);
  if ((type === "episode") !== (episode !== undefined)) fail("invalid", type === "episode" ? "An episode needs its number in the series." : "Only an episode has an episode number.");
  const shots = script.beats.map((beat) => emptyShot(newId(), beat.index));
  return ContentPieceSchema.parse({
    id,
    projectId: script.projectId,
    type,
    mode,
    format: formatFor(type),
    derivedFrom: null,
    ...(episode ? { episode } : {}),
    title,
    scriptId: script.id,
    scriptVersion: script.version,
    shots,
    cut: { order: shots.map((shot) => shot.id), mute: false, captions: true },
    take: EMPTY_SLOT,
    edl: null,
    read: EMPTY_SLOT,
    revision: 0,
    createdAt: now,
    updatedAt: now,
  });
}

function withdrawApproval(slot: Slot): Slot {
  return slot.state === "approved" ? { state: "open", candidateIds: slot.candidateIds, selectedId: null } : slot;
}

/**
 * Moves a content piece to a new script version. Only beats named in `change` lose approvals;
 * candidates are kept so the user can re-approve. Removed beats drop their shots; added beats get
 * empty shots. The cut keeps the user's order for surviving shots and appends new ones. The take
 * and the read speak every line, so a changed line, or an added or removed beat, withdraws their
 * approvals (a read made from the old lines is never used for the new ones); the
 * EDL drops windows of beats that are gone or became talking beats and, given the previous script
 * version (`before`), carries on-screen text edits into its captions (see `syncEdlToScript`).
 */
export function syncShotsToScript(
  content: ContentPiece,
  script: Script,
  change: ScriptChange,
  now: number,
  newId: () => string,
  before?: Script,
): ContentPiece {
  if (script.id !== content.scriptId) fail("invalid", "This script belongs to another content piece.");
  if (script.version === content.scriptVersion) return content;
  checkShortBeatCount(content, script.beats.length);
  const shots: Shot[] = script.beats.map((beat) => {
    const existing = content.shots.find((shot) => shot.beatIndex === beat.index);
    if (!existing) return emptyShot(newId(), beat.index);
    const still = change.stillInvalidated.includes(beat.index) ? withdrawApproval(existing.still) : existing.still;
    const clip = change.clipInvalidated.includes(beat.index) ? withdrawApproval(existing.clip) : existing.clip;
    const voice = change.voiceInvalidated.includes(beat.index) ? withdrawApproval(existing.voice) : existing.voice;
    return settleReframe({ ...existing, still, clip, voice });
  });
  const ids = shots.map((shot) => shot.id);
  const kept = content.cut.order.filter((id) => ids.includes(id));
  const appended = ids.filter((id) => !kept.includes(id));
  const takeStale = change.voiceInvalidated.length > 0 || change.added.length > 0 || change.removed.length > 0;
  return ContentPieceSchema.parse({
    ...nextRevision(content, now),
    scriptVersion: script.version,
    shots,
    cut: { ...content.cut, order: [...kept, ...appended] },
    take: takeStale ? withdrawApproval(content.take) : content.take,
    read: takeStale ? withdrawApproval(content.read) : content.read,
    edl: content.edl ? syncEdlToScript(content.edl, script, before, change) : null,
  });
}

function findShot(content: ContentPiece, beatIndex: number): Shot {
  const shot = content.shots.find((candidate) => candidate.beatIndex === beatIndex);
  if (!shot) fail("not_found", `Beat ${beatIndex} has no shot in this content piece.`);
  return shot;
}

function replaceShot(content: ContentPiece, shot: Shot, now: number): ContentPiece {
  return ContentPieceSchema.parse({
    ...nextRevision(content, now),
    shots: content.shots.map((existing) => (existing.id === shot.id ? shot : existing)),
  });
}

/** Adds generated candidates to a shot's still or clip slot. Existing approvals stay. */
export function addCandidates(
  content: ContentPiece,
  beatIndex: number,
  slot: SlotKind,
  assetIds: string[],
  now: number,
): ContentPiece {
  const shot = findShot(content, beatIndex);
  const current = shot[slot];
  const before = current.state === "empty" ? [] : current.candidateIds;
  const added = assetIds.filter((id) => !before.includes(id));
  if (added.length === 0) return content;
  const candidateIds = [...before, ...added];
  const next: Slot =
    current.state === "approved"
      ? { ...current, candidateIds }
      : { state: "open", candidateIds, selectedId: current.state === "open" ? current.selectedId : null };
  return replaceShot(content, { ...shot, [slot]: next }, now);
}

/** Marks one candidate as the current pick without approving it. */
export function selectCandidate(
  content: ContentPiece,
  beatIndex: number,
  slot: SlotKind,
  assetId: string,
  now: number,
): ContentPiece {
  const shot = findShot(content, beatIndex);
  const current = shot[slot];
  if (current.state === "empty" || !current.candidateIds.includes(assetId)) {
    fail("invalid", "Choose one of this beat's candidates.");
  }
  if (current.state === "approved") {
    fail("conflict", "This beat already has an approved choice. Approve a different candidate to replace it.");
  }
  if (current.selectedId === assetId) return content;
  return replaceShot(content, { ...shot, [slot]: { ...current, selectedId: assetId } }, now);
}

/**
 * A Short's source Video, for `approveCandidate` to tell whether a beat plays the Video's clip as
 * it is, and the focus such a beat gets back when it has none (the subject in its still, found by
 * the caller; the center when omitted).
 */
export interface ShortSource {
  video: ContentPiece;
  focus?: Reframe;
}

/**
 * Whether a Short's shot plays its source Video's clip as it is: the shot's approved clip is one of
 * the Video's clips. A Short's clip slot only holds one when its beat was derived as a reframe.
 */
export function playsSourceClip(content: ContentPiece, shot: Shot, video: ContentPiece): boolean {
  if (!content.derivedFrom || content.derivedFrom.contentId !== video.id || shot.clip.state !== "approved") return false;
  const clipId = shot.clip.assetId;
  return video.shots.some((source) => source.clip.state !== "empty" && source.clip.candidateIds.includes(clipId));
}

/**
 * A Short's shot after a still or clip approval keeps its reframe (or, given the source, gets one
 * back) while its still and clip are approved and the clip is the Video's own, and loses it
 * otherwise, because the slot no longer holds the horizontal source clip.
 */
function reframeAfterApproval(content: ContentPiece, before: Shot, after: Shot, short?: ShortSource): Reframe | null {
  if (!short || after.still.state !== "approved" || !playsSourceClip(content, after, short.video)) return null;
  return before.reframe ?? short.focus ?? { focusX: 0.5, source: "attention" };
}

/**
 * Approves one candidate for a beat and returns the remaining candidates so the caller can
 * archive them. A clip needs an approved still. Approving a different still withdraws the
 * clip approval, because that clip was made from the previous still. On a Short's reframed shot,
 * approving another still or clip clears the reframe: the slot no longer holds the source clip.
 * Given the Short's source (`short`), a beat whose approved still and clip are again the Video's
 * clip used as is keeps its reframe, or gets one back at `short.focus` (after a script edit or
 * reset_shots withdrew the pair), so the export crops it instead of letterboxing it.
 */
export function approveCandidate(
  content: ContentPiece,
  beatIndex: number,
  slot: SlotKind,
  assetId: string,
  now: number,
  short?: ShortSource,
): { content: ContentPiece; siblingIds: string[] } {
  const shot = findShot(content, beatIndex);
  const current = shot[slot];
  if (current.state === "empty" || !current.candidateIds.includes(assetId)) {
    fail("invalid", "Choose one of this beat's candidates.");
  }
  if (slot === "clip" && shot.still.state !== "approved") {
    fail("invalid", "Approve this beat's still before approving a clip.");
  }
  const siblingIds = current.candidateIds.filter((id) => id !== assetId);
  if (current.state === "approved" && current.assetId === assetId) return { content, siblingIds };
  const approved: Slot = { state: "approved", candidateIds: current.candidateIds, assetId, approvedAt: now };
  const next: Shot =
    slot === "still"
      ? { ...shot, still: approved, clip: current.state === "approved" ? withdrawApproval(shot.clip) : shot.clip }
      : { ...shot, [slot]: approved };
  const settled = slot === "voice" ? next : { ...next, reframe: reframeAfterApproval(content, shot, next, short) };
  return { content: replaceShot(content, settled, now), siblingIds };
}

export const CutPatchSchema = z
  .object({
    order: z.array(IdSchema).optional(),
    mute: z.boolean().optional(),
    captions: z.boolean().optional(),
  })
  .strict();
export type CutPatch = z.infer<typeof CutPatchSchema>;

/**
 * A content piece under a new title (an episode follows its outline's title, A49); the same piece
 * when the title is already that.
 */
export function renameContent(content: ContentPiece, title: string, now: number): ContentPiece {
  if (content.title === title) return content;
  return ContentPieceSchema.parse({ ...nextRevision(content, now), title });
}

export function updateCut(content: ContentPiece, patch: CutPatch, now: number): ContentPiece {
  const ids = content.shots.map((shot) => shot.id);
  const order = patch.order ?? content.cut.order;
  if (order.length !== ids.length || new Set(order).size !== ids.length || !order.every((id) => ids.includes(id))) {
    fail("invalid", "Order every shot exactly once.");
  }
  return ContentPieceSchema.parse({
    ...nextRevision(content, now),
    cut: {
      order,
      mute: patch.mute ?? content.cut.mute,
      captions: patch.captions ?? content.cut.captions,
    },
  });
}

/** A content piece's length as planned and as its approved clips and reads make it (A51). */
export interface MadeLength {
  /** The script's beats added up, in seconds. */
  plannedSeconds: number;
  /** Per beat: the approved clip's length as the export cuts it, else the approved read's, else the planned length. */
  madeSeconds: number;
  /** The piece type's limit in seconds (`MAX_SECONDS`), or null without one. */
  limitSeconds: number | null;
  /** `madeSeconds` past the limit; the export is not refused for it, it runs as long as its clips. */
  overLimit: boolean;
  /** How many beats each source decided. */
  beats: { clip: number; read: number; planned: number };
}

/**
 * A piece's length as planned and as made (A51), pure. A beat with an approved, active clip counts
 * that clip's length as `beginExport` cuts it (whole frames at 24 fps); else a beat with an approved
 * read that still matches it (`readSeconds`, the app's judgement) counts the read's, since the clip
 * made from it runs as long; else the beat's planned seconds. Rounded to hundredths.
 */
export function madeLength(
  content: Pick<ContentPiece, "type" | "shots">,
  script: Pick<Script, "beats">,
  findAsset: (assetId: string) => Asset | undefined,
  readSeconds: (beatIndex: number) => number | undefined = () => undefined,
): MadeLength {
  const beats = { clip: 0, read: 0, planned: 0 };
  let planned = 0;
  let made = 0;
  for (const beat of script.beats) {
    planned += beat.durationSeconds;
    const shot = content.shots.find((entry) => entry.beatIndex === beat.index);
    const clip = shot?.clip.state === "approved" ? findAsset(shot.clip.assetId) : undefined;
    if (clip && clip.state.state === "active") {
      made += wholeFrames(clip.video?.durationSeconds ?? beat.durationSeconds) / EXPORT_FPS;
      beats.clip += 1;
      continue;
    }
    const read = readSeconds(beat.index);
    if (read !== undefined) {
      made += read;
      beats.read += 1;
      continue;
    }
    made += beat.durationSeconds;
    beats.planned += 1;
  }
  const round = (value: number) => Math.round(value * 100) / 100;
  const limitSeconds = MAX_SECONDS[content.type];
  const madeSeconds = round(made);
  return { plannedSeconds: round(planned), madeSeconds, limitSeconds, overLimit: limitSeconds !== null && madeSeconds > limitSeconds, beats };
}

/**
 * Freezes the approved clips, in cut order, into a rendering export record.
 * Every shot needs an approved, active clip; the first one without names its beat.
 * A still clip (a storyboard or image) lasts as long as its beat.
 */
export function beginExport(
  id: string,
  content: ContentPiece,
  script: Script,
  findAsset: (assetId: string) => Asset | undefined,
  now: number,
  /** Whether an approved clip's sound is a leveled read (A48, an episode's talking clip made from its read). */
  leveledSound?: (assetId: string) => boolean,
): ExportRecord {
  if (script.id !== content.scriptId || script.version !== content.scriptVersion) {
    fail("conflict", "The script changed. Review the shots before exporting.");
  }
  const sources = content.cut.order.map((shotId) => {
    const shot = content.shots.find((candidate) => candidate.id === shotId)!;
    const beat = script.beats[shot.beatIndex - 1];
    if (shot.clip.state !== "approved") {
      fail("invalid", `Beat ${shot.beatIndex} has no approved clip. Approve a clip for beat ${shot.beatIndex} before exporting.`);
    }
    const asset = findAsset(shot.clip.assetId);
    if (!asset || asset.state.state !== "active") {
      fail("invalid", `The approved clip for beat ${shot.beatIndex} is missing or archived.`);
    }
    const seconds = asset.video?.durationSeconds ?? beat?.durationSeconds ?? 5;
    let voice: ExportSource["voice"];
    // A talking beat's take is the clip's own speech (lip-synced or not), never a second layer.
    if (shot.voice.state === "approved" && beat?.type !== "talking") {
      const take = findAsset(shot.voice.assetId);
      if (!take || take.state.state !== "active" || take.kind !== "audio" || !take.audio) {
        fail("invalid", `The approved voice-over for beat ${shot.beatIndex} is missing or archived. Approve another recording or archive the beat's voice-over.`);
      }
      voice = { assetId: take.id, sha256: take.sha256, durationSeconds: take.audio.durationSeconds };
    }
    return {
      shotId,
      beatIndex: shot.beatIndex,
      assetId: asset.id,
      sha256: asset.sha256,
      durationSeconds: wholeFrames(seconds) / EXPORT_FPS,
      onScreenText: beat?.onScreenText ?? "",
      speech: beat?.type === "talking",
      ...(voice ? { voice } : {}),
      ...(shot.reframe ? { reframe: { focusX: shot.reframe.focusX } } : {}),
      ...(beat?.type === "talking" && leveledSound?.(asset.id) ? { leveled: true as const } : {}),
    };
  });
  const sections = sources.map((source) => ({ durationSeconds: source.durationSeconds, section: script.beats[source.beatIndex - 1]?.section ?? "" }));
  return ExportRecordSchema.parse({
    id,
    contentId: content.id,
    projectId: content.projectId,
    contentRevision: content.revision,
    scriptVersion: content.scriptVersion,
    options: { mute: content.cut.mute, captions: content.cut.captions },
    format: content.format,
    sources,
    chapters: content.type === "video" ? youtubeChapters(sections) : [],
    brokenAssetIds: [],
    createdAt: now,
    status: "rendering",
  });
}

/**
 * Why an episode has no recording with cutaways (and no read of every line): those are one voice
 * for the whole piece, and an episode has a speaker per beat. Two speakers in one clip are left out
 * of Microdrama v1 (docs/PLAN.md, December 22).
 */
export const EPISODE_NO_RECORDING =
  "An episode is made one clip per beat, each in its speaker's voice; a recording with cutaways (and its read of every line) is one voice for the whole piece, so an episode does not take one. Export it with the component export (assemble_ad with strategy component).";

/**
 * Refuses a recording-with-cutaways export (or its recording) for a Video or Short longer than one
 * recording covers: 60 s and eight beats. A longer one is exported one clip per beat. An Ad always
 * fits (its eight beats; the recording is capped at 60 s as before). An episode never takes one
 * (`EPISODE_NO_RECORDING`).
 */
export function assertFitsRecording(content: ContentPiece, script: Script): void {
  if (content.type === "episode") fail("invalid", EPISODE_NO_RECORDING);
  const seconds = totalSeconds(script.beats);
  if (content.type === "ad" || (script.beats.length <= MAX_BEATS.ad && seconds <= MAX_TAKE_SECONDS)) return;
  fail(
    "invalid",
    `A recording with cutaways covers at most ${MAX_TAKE_SECONDS} s and ${MAX_BEATS.ad} beats; this ${PIECE_LABELS[content.type]} has ${script.beats.length} beats and ${round(seconds)} s. Export it with the component export instead (assemble_ad with strategy component): one approved clip per beat, in cut order.`,
  );
}

/** What a finished render adds to its export record. */
export interface ExportOutput {
  assetId: string;
  sha256: string;
  durationSeconds: number;
  filterSummary: string;
}

export function completeExport(record: ExportRecord, output: ExportOutput, now: number): ExportRecord {
  if (record.status !== "rendering") fail("conflict", "This export already finished.");
  return ExportRecordSchema.parse({ ...record, ...output, status: "completed", completedAt: now });
}

export function failExport(record: ExportRecord, error: string, now: number): ExportRecord {
  if (record.status !== "rendering") fail("conflict", "This export already finished.");
  return ExportRecordSchema.parse({ ...record, status: "failed", error, failedAt: now });
}

/** Adds generated takes to the Ad's take slot. An approved take stays approved. */
export function addTakeCandidates(content: ContentPiece, assetIds: string[], now: number): ContentPiece {
  const current = content.take;
  const before = current.state === "empty" ? [] : current.candidateIds;
  const added = assetIds.filter((id) => !before.includes(id));
  if (added.length === 0) return content;
  const candidateIds = [...before, ...added];
  const take: Slot =
    current.state === "approved" ? { ...current, candidateIds } : { state: "open", candidateIds, selectedId: current.state === "open" ? current.selectedId : null };
  return ContentPieceSchema.parse({ ...nextRevision(content, now), take });
}

/**
 * Approves one take and returns the other candidates so the caller can archive them. The EDL is
 * kept: it names the take it was drafted for, and an export from another take is refused until it
 * is drafted again.
 */
export function approveTake(content: ContentPiece, assetId: string, now: number): { content: ContentPiece; siblingIds: string[] } {
  const current = content.take;
  if (current.state === "empty" || !current.candidateIds.includes(assetId)) fail("invalid", "Choose one of this Ad's talking recordings.");
  const siblingIds = current.candidateIds.filter((id) => id !== assetId);
  if (current.state === "approved" && current.assetId === assetId) return { content, siblingIds };
  return {
    content: ContentPieceSchema.parse({ ...nextRevision(content, now), take: { state: "approved", candidateIds: current.candidateIds, assetId, approvedAt: now } }),
    siblingIds,
  };
}

/** Adds generated reads to the piece's read slot. An approved read stays approved. */
export function addReadCandidates(content: ContentPiece, assetIds: string[], now: number): ContentPiece {
  const current = content.read;
  const before = current.state === "empty" ? [] : current.candidateIds;
  const added = assetIds.filter((id) => !before.includes(id));
  if (added.length === 0) return content;
  const candidateIds = [...before, ...added];
  const read: Slot =
    current.state === "approved" ? { ...current, candidateIds } : { state: "open", candidateIds, selectedId: current.state === "open" ? current.selectedId : null };
  return ContentPieceSchema.parse({ ...nextRevision(content, now), read });
}

/**
 * Approves one read and returns the other candidates so the caller can archive them. The caller
 * checks first that the read says the script's lines as they are now (`staleReadMessage`); a take
 * already made from another read keeps its approval: it is its own recording.
 */
export function approveRead(content: ContentPiece, assetId: string, now: number): { content: ContentPiece; siblingIds: string[] } {
  const current = content.read;
  if (current.state === "empty" || !current.candidateIds.includes(assetId)) fail("invalid", "Choose one of this piece's reads.");
  const siblingIds = current.candidateIds.filter((id) => id !== assetId);
  if (current.state === "approved" && current.assetId === assetId) return { content, siblingIds };
  return {
    content: ContentPieceSchema.parse({ ...nextRevision(content, now), read: { state: "approved", candidateIds: current.candidateIds, assetId, approvedAt: now } }),
    siblingIds,
  };
}

/** A content piece as the store writes it: without `read` while it is empty, so a piece with no read is saved as before. */
export function contentForStorage(content: ContentPiece): Record<string, unknown> {
  if (content.read.state !== "empty") return content;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { read, ...rest } = content;
  return rest;
}

/** Saves the Ad's EDL (already checked by the EDL functions). */
export function setEdl(content: ContentPiece, edl: Edl | null, now: number): ContentPiece {
  return ContentPieceSchema.parse({ ...nextRevision(content, now), edl });
}

/**
 * Freezes a take-then-cutaways export: the approved take, and for each EDL window the beat's
 * approved, active clip, pinned by hash, with the captions as they stand. Nothing about the shots'
 * cut order matters here; the take's timeline is the order. Refuses, naming what to fix, when the
 * take is not approved, the EDL is missing or was drafted for another take, or a window's beat has
 * no approved clip. `edlVersion` is the EDL's newest document version (0 when none was saved).
 */
export function beginCutawayExport(
  id: string,
  content: ContentPiece,
  script: Script,
  edlVersion: number,
  findAsset: (assetId: string) => Asset | undefined,
  now: number,
): ExportRecord {
  if (script.id !== content.scriptId || script.version !== content.scriptVersion) {
    fail("conflict", "The script changed. Review the shots before exporting.");
  }
  assertFitsRecording(content, script);
  if (content.take.state !== "approved") fail("invalid", "Approve a talking recording for this Ad before a recording-with-cutaways export (generate_take).");
  const edl = content.edl ?? fail("invalid", "Draft the edit decision list from the recording's transcript first (save_edl).");
  if (edlVersion < 1) fail("invalid", "Save the edit decision list first (save_edl), so the export can name its version.");
  if (edl.take.assetId !== content.take.assetId) fail("conflict", "The edit decision list was drafted for another recording. Transcribe the approved recording and draft it again.");
  if (edl.scriptVersion < content.scriptVersion) {
    fail("conflict", `The script changed after the edit decision list was drafted (version ${edl.scriptVersion}, now ${content.scriptVersion}). Draft it again (save_edl with draft true).`);
  }
  const take = findAsset(content.take.assetId);
  if (!take || take.state.state !== "active" || take.kind !== "video" || !take.video) fail("invalid", "The approved recording is missing, archived, or not a video.");
  if (take.sha256 !== edl.take.sha256) fail("conflict", "The recording changed since the edit decision list was drafted. Draft it again.");
  if (Math.abs(take.video.durationSeconds - edl.take.durationSeconds) > 0.05) {
    fail("conflict", `The edit decision list expects a ${edl.take.durationSeconds.toFixed(2)} s recording; the approved one is ${take.video.durationSeconds.toFixed(2)} s. Draft it again.`);
  }
  if (!take.video.hasAudio) fail("invalid", "The approved recording has no sound; a recording-with-cutaways export keeps the recording's audio.");
  const sources = edl.windows.map((window) => {
    const shot = content.shots.find((candidate) => candidate.beatIndex === window.beatIndex);
    if (!shot) fail("invalid", `Beat ${window.beatIndex} has no shot in this Ad.`);
    if (shot.clip.state !== "approved") {
      fail("invalid", `Beat ${window.beatIndex} fills a window but has no approved clip. Approve a clip for beat ${window.beatIndex}, or remove its window.`);
    }
    const clip = findAsset(shot.clip.assetId);
    if (!clip || clip.state.state !== "active") fail("invalid", `The approved clip for beat ${window.beatIndex} is missing or archived.`);
    const frames = Math.max(1, Math.round(window.end * EXPORT_FPS) - Math.round(window.start * EXPORT_FPS));
    return {
      shotId: shot.id,
      beatIndex: shot.beatIndex,
      assetId: clip.id,
      sha256: clip.sha256,
      durationSeconds: frames / EXPORT_FPS,
      onScreenText: "",
      speech: false,
      window: { start: window.start, end: window.end },
    };
  });
  return ExportRecordSchema.parse({
    id,
    contentId: content.id,
    projectId: content.projectId,
    contentRevision: content.revision,
    scriptVersion: content.scriptVersion,
    options: { mute: content.cut.mute, captions: content.cut.captions },
    format: content.format,
    sources,
    strategy: "take_cutaways",
    take: { assetId: take.id, sha256: take.sha256, durationSeconds: take.video.durationSeconds },
    edlVersion,
    captionCues: edl.captions,
    brokenAssetIds: [],
    createdAt: now,
    status: "rendering",
  });
}
