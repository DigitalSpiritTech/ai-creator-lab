/**
 * Pure helpers for the Video and its Shorts (PRD F14) in the browser: the limits per kind of piece,
 * running totals, section groups for long pieces, chapter lines to copy, the reframe crop box and
 * stretch factor, which Short paths a source beat allows, and a Short's progress.
 * @packageDocumentation
 */
import {
  type Chapter,
  type ContentPiece,
  type ContentPieceType,
  MAX_BEATS,
  MAX_SECONDS,
  PIECE_LABELS,
  type Shot,
  type ShortPath,
  chapterTimestamp,
} from "@creator-lab/core/domain/content";
import type { ContentFormat } from "@creator-lab/core/domain/format";

/** Above this, a reframed beat looks soft: the crop is enlarged more than 1.5 times to fill 1080 x 1920. */
export const REFRAME_STRETCH_WARNING = 1.5;
/** A piece with more beats than this shows its shots in collapsible section groups. */
export const GROUP_SHOTS_ABOVE = 8;

/** The vertical export frame a Short is cut to. */
const SHORT_WIDTH = 1080;
const SHORT_HEIGHT = 1920;

export interface Totals {
  seconds: number;
  beats: number;
  maxBeats: number;
  /** Null for an Ad, which is bounded by its beat count only. */
  maxSeconds: number | null;
  overBeats: boolean;
  overSeconds: boolean;
  /** "93 s of 600 s · 12 of 64 beats". */
  text: string;
}

/** Rounds to a tenth of a second and drops a trailing ".0". */
export function formatSeconds(seconds: number): string {
  const rounded = Math.round(seconds * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)} s`;
}

/** The total length and beat count of a list of beats, against the limits of a kind of piece. */
export function pieceTotals(type: ContentPieceType, beats: readonly { durationSeconds: number }[]): Totals {
  const seconds = beats.reduce((sum, beat) => sum + (Number.isFinite(beat.durationSeconds) ? beat.durationSeconds : 0), 0);
  const maxBeats = MAX_BEATS[type];
  const maxSeconds = MAX_SECONDS[type];
  const overBeats = beats.length > maxBeats;
  const overSeconds = maxSeconds !== null && seconds > maxSeconds + 1e-9;
  const length = maxSeconds !== null ? `${formatSeconds(seconds)} of ${maxSeconds} s` : formatSeconds(seconds);
  return { seconds, beats: beats.length, maxBeats, maxSeconds, overBeats, overSeconds, text: `${length} · ${beats.length} of ${maxBeats} beats` };
}

/** What a limit message says when a draft goes past it, or null when it fits. */
export function totalsProblem(type: ContentPieceType, totals: Totals): string | null {
  const label = PIECE_LABELS[type];
  // "An episode": the product names keep their capital and their "A", as the messages always had.
  if (type === "episode") {
    if (totals.overBeats) return `An episode holds at most ${totals.maxBeats} beats; remove ${totals.beats - totals.maxBeats}.`;
    if (totals.overSeconds) return `An episode runs at most ${totals.maxSeconds} s; this is ${formatSeconds(totals.seconds)}. Shorten or remove beats.`;
    return null;
  }
  if (totals.overBeats) return `A ${label} holds at most ${totals.maxBeats} beats; remove ${totals.beats - totals.maxBeats}.`;
  if (totals.overSeconds) return `A ${label} runs at most ${totals.maxSeconds} s; this is ${formatSeconds(totals.seconds)}. Shorten or remove beats.`;
  return null;
}

/** The kind of piece a project's content type makes (`pieceType` from the registry); anything unknown is an Ad. */
export function pieceTypeOf(pieceType: string | undefined): ContentPieceType {
  return pieceType === "video" || pieceType === "short" || pieceType === "episode" ? pieceType : "ad";
}

/** Tailwind aspect class for a tile in a piece's format. */
export function aspectClass(format: ContentFormat): string {
  return format === "16:9" ? "aspect-video" : "aspect-[9/16]";
}

export interface SectionGroup<T> {
  /** The chapter title; null for the beats before the first section. */
  title: string | null;
  items: T[];
  /** Beat numbers covered, first and last. */
  first: number;
  last: number;
  seconds: number;
}

/**
 * Groups shots under the section (chapter) that starts at or before each beat: a beat with a
 * section opens a group, the beats after it belong to it until the next section. Beats before the
 * first section form a group with no title. Consecutive beats with the same title stay one group.
 */
export function groupBySection<T extends { beatIndex: number }>(items: readonly T[], beats: readonly { section?: string; durationSeconds: number }[]): SectionGroup<T>[] {
  const groups: SectionGroup<T>[] = [];
  for (const item of items) {
    const beat = beats[item.beatIndex - 1];
    const title = beat?.section?.trim() || null;
    const current = groups.at(-1);
    if (!current || (title !== null && title !== current.title)) {
      groups.push({ title, items: [item], first: item.beatIndex, last: item.beatIndex, seconds: beat?.durationSeconds ?? 0 });
    } else {
      current.items.push(item);
      current.last = item.beatIndex;
      current.seconds += beat?.durationSeconds ?? 0;
    }
  }
  return groups;
}

/** YouTube chapter lines for a description: "0:00 Intro", one per line. */
export function chapterLines(chapters: readonly Chapter[]): string {
  return chapters.map((chapter) => `${chapterTimestamp(chapter.start)} ${chapter.title}`).join("\n");
}

/**
 * How much a reframed beat is enlarged: the largest 9:16 crop of a `width` x `height` clip scaled
 * to fill 1080 x 1920. Below 1 the crop is reduced.
 */
export function stretchFactor(width: number, height: number): number {
  if (width <= 0 || height <= 0) return Number.POSITIVE_INFINITY;
  const cropWidth = Math.min(width, (height * 9) / 16);
  return Math.max(SHORT_WIDTH / cropWidth, SHORT_HEIGHT / ((cropWidth * 16) / 9));
}

/** "1.78x"; "softer" when above the warning level. */
export function describeStretch(width: number, height: number): { factor: number; text: string; soft: boolean } {
  const factor = stretchFactor(width, height);
  const soft = factor > REFRAME_STRETCH_WARNING + 1e-9;
  const text = Number.isFinite(factor) ? `${width} x ${height}, enlarged ${factor.toFixed(2)}x to 1080 x 1920` : "Size unknown";
  return { factor, text, soft };
}

/**
 * The 9:16 crop box on a frame of `width` x `height` centered at `focusX`, as fractions of the frame
 * width, clamped inside it the way the export's crop filter clamps x.
 */
export function cropBox(focusX: number, width: number, height: number): { left: number; width: number } {
  if (width <= 0 || height <= 0) return { left: 0, width: 1 };
  const boxWidth = Math.min(1, (height * 9) / 16 / width);
  const focus = Math.min(1, Math.max(0, Number.isFinite(focusX) ? focusX : 0.5));
  const left = Math.min(1 - boxWidth, Math.max(0, focus - boxWidth / 2));
  return { left, width: boxWidth };
}

/** One beat picked for a Short in the tab, before creation. */
export interface DraftPick {
  beatIndex: number;
  path: ShortPath;
}

/** The running total of picked beats against a Short's 60 s and 12 beats. */
export function shortTotals(picks: readonly DraftPick[], beats: readonly { durationSeconds: number }[]): Totals {
  return pieceTotals(
    "short",
    picks.map((pick) => ({ durationSeconds: beats[pick.beatIndex - 1]?.durationSeconds ?? 0 })),
  );
}

/** Why a path is not open for a source beat, or null when it is. */
export type PathAvailability = Record<ShortPath, string | null>;

/**
 * Reframe and upscale play the Video's approved clip, so they need one; regenerate starts from the
 * approved still.
 */
export function pathAvailability(shot: Pick<Shot, "still" | "clip"> | undefined): PathAvailability {
  const still = shot?.still.state === "approved";
  const clip = shot?.clip.state === "approved";
  const needsClip = clip ? null : "Approve a clip for this beat in the Video first.";
  return { reframe: needsClip, upscale: needsClip, regenerate: still ? null : "Approve a still for this beat in the Video first." };
}

/** The first open path for a beat: reframe when it can, then regenerate. */
export function defaultPath(availability: PathAvailability): ShortPath | null {
  if (!availability.reframe) return "reframe";
  if (!availability.regenerate) return "regenerate";
  return null;
}

export const PATH_HINTS: Record<ShortPath, { label: string; hint: string }> = {
  reframe: { label: "Reframe", hint: "Free. Crops the horizontal clip to vertical at export; softer on small sources." },
  upscale: { label: "Upscale", hint: "Costs credits. Crops now and upscales to 1080 x 1920; keeps the performance." },
  regenerate: { label: "Regenerate", hint: "Costs credits. Makes a new vertical frame and clip from the approved still." },
};

/** A Short's progress: beats with an approved clip out of all, and whether it was exported. */
export function shortProgress(content: Pick<ContentPiece, "id" | "shots">, exports: readonly { contentId: string; status: string }[]): { approved: number; total: number; exported: boolean; text: string } {
  const approved = content.shots.filter((shot) => shot.clip.state === "approved").length;
  const total = content.shots.length;
  const exported = exports.some((record) => record.contentId === content.id && record.status === "completed");
  return { approved, total, exported, text: `${approved} of ${total} beats approved · ${exported ? "exported" : "not exported"}` };
}

/**
 * What to say about upscaling from the `video_upscale` recipe options: nothing until they load or
 * when a verified upscaler can run, otherwise that the crop can be used as is.
 */
export function upscaleStatus(options: readonly { verified: boolean; fits: boolean }[] | null): string | null {
  if (options === null) return null;
  const runnable = options.filter((option) => option.fits);
  if (runnable.some((option) => option.verified)) return null;
  if (runnable.length === 0) return "No upscaler can run here (Pruna needs a Comfy API key in Settings). The 9:16 crop is still made, and you can use it as is.";
  return "The upscalers here are not verified yet. The 9:16 crop is still made, and you can use it as is.";
}

/** The fixed upscale prompt, the same text `derive_short` sends (`UPSCALE_PROMPT` in the server's Shorts tools). */
export const UPSCALE_PROMPT = "Upscale to 1080 x 1920; keep every frame as it is.";

type CropLike = { id: string; provenance: { source: string; method?: string }; video?: { durationSeconds: number } };

function isCrop(asset: CropLike | undefined): boolean {
  return asset?.provenance.source === "derived" && asset.provenance.method === "crop_9x16";
}

/**
 * The crop an upscale beat can still send to an upscaler: its clip slot is not approved and holds
 * only the 9:16 crop (no upscaled candidate yet), and no job is running for it. Otherwise null.
 */
export function cropToUpscale(slot: Shot["clip"], findAsset: (id: string) => CropLike | undefined, running: boolean): CropLike | null {
  if (running || slot.state !== "open") return null;
  const candidates = slot.candidateIds.map(findAsset);
  if (candidates.length === 0 || !candidates.every(isCrop)) return null;
  return candidates[0] ?? null;
}

/** `propose_candidates` input that rebuilds an upscale proposal for a Short beat's crop. */
export function upscaleRequest(projectId: string, contentId: string, beatIndex: number, crop: CropLike) {
  const seconds = crop.video ? Math.min(60, Math.round(crop.video.durationSeconds * 100) / 100) : undefined;
  return {
    projectId,
    capability: "video_upscale",
    prompt: UPSCALE_PROMPT,
    referenceAssetIds: [crop.id],
    count: 1,
    target: { kind: "shot", contentId, beatIndex, slot: "clip" },
    aspectRatio: "9:16",
    ...(seconds ? { durationSeconds: seconds } : {}),
  };
}

/** The note beside a recipe that makes a ratio no logged run has checked: "16:9 not verified yet". */
export function ratioNote(option: { supportsRatio: boolean | null; ratioVerified: boolean | null }, ratio: string | null | undefined): string | null {
  if (!ratio || option.supportsRatio === false || option.ratioVerified !== false) return null;
  return `${ratio} not verified yet`;
}
