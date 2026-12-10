/**
 * Shorts (PRD F14): a vertical piece cut from a horizontal Video in the same project, marked as
 * derived from it. Each picked beat takes one of three paths:
 *
 * - `reframe` plays the Video's approved clip as it is, cropped to 9:16 around a focus at export
 *   (free). The Short's still and clip slots hold the same asset ids as the Video's, nothing copied.
 * - `upscale` crops that clip to 9:16 now (a local asset) and sends the crop through a
 *   `video_upscale` recipe (credits). The crop is the clip slot's first candidate, so it can also be
 *   approved as it is.
 * - `regenerate` starts with empty slots: a new vertical still is composed with the Video's
 *   approved still as reference image 1, then a new clip is made from it (credits).
 *
 * Pure: no I/O. The tools layer commits crops and builds proposals.
 * @packageDocumentation
 */
import { z } from "zod";
import type { Asset } from "./asset";
import { nextRevision } from "./common";
import {
  type ContentPiece,
  ContentPieceSchema,
  MAX_BEATS,
  type ReframeSource,
  type Shot,
  ShortPathSchema,
  type Slot,
  checkScriptFits,
} from "./content";
import { fail } from "./failure";
import { type BeatInput, type Script, createScript } from "./script";

/** One beat picked for a Short: the source Video's beat number, its path, and (reframe, upscale) the crop's focus. */
export const ShortPickSchema = z
  .object({
    beatIndex: z.number().int().positive().describe("The beat's number in the source Video's script."),
    path: ShortPathSchema.describe("reframe: crop the Video's clip at export (free); upscale: crop now and upscale to 1080 x 1920 (credits); regenerate: a new vertical still and clip (credits)."),
    focusX: z.number().min(0).max(1).optional().describe("Reframe and upscale: the crop's center across the clip, 0 left to 1 right. Omit to find the subject in the approved still."),
  })
  .strict();
export type ShortPick = z.infer<typeof ShortPickSchema>;

export const ShortPicksSchema = z.array(ShortPickSchema).min(1).max(MAX_BEATS.short);

/** What the tools layer adds to a pick before deriving: who chose the focus, and an upscale pick's committed crop. */
export interface ResolvedPick extends ShortPick {
  focusSource?: ReframeSource;
  cropAssetId?: string;
}


export interface DeriveShortInput {
  id: string;
  scriptId: string;
  source: ContentPiece;
  sourceScript: Script;
  picks: readonly ResolvedPick[];
  title: string;
  now: number;
  newId: () => string;
  findAsset: (assetId: string) => Asset | undefined;
}

const approvedSlot = (assetId: string, now: number): Slot => ({ state: "approved", candidateIds: [assetId], assetId, approvedAt: now });

function activeApproval(slot: Slot, findAsset: (assetId: string) => Asset | undefined): string | undefined {
  if (slot.state !== "approved") return undefined;
  return findAsset(slot.assetId)?.state.state === "active" ? slot.assetId : undefined;
}

/**
 * The source Video's approved, active still and (for reframe and upscale) clip for one pick.
 * Refuses, naming the beat, when either is missing, unapproved, or archived.
 */
export function pickSources(source: ContentPiece, pick: ShortPick, findAsset: (assetId: string) => Asset | undefined): { stillId: string; clipId?: string; shot: Shot } {
  const shot = source.shots.find((candidate) => candidate.beatIndex === pick.beatIndex);
  if (!shot) fail("not_found", `Beat ${pick.beatIndex} is not in the Video.`);
  if (shot.still.state !== "approved") fail("invalid", `Beat ${pick.beatIndex} has no approved still in the Video. Approve one before picking the beat for a Short.`);
  const stillId = activeApproval(shot.still, findAsset);
  if (!stillId) fail("invalid", `The approved still for beat ${pick.beatIndex} is archived or missing. Restore it, or approve another, before picking the beat.`);
  if (pick.path === "regenerate") return { stillId, shot };
  if (shot.clip.state !== "approved") {
    fail("invalid", `Beat ${pick.beatIndex} has no approved clip in the Video, so it cannot be ${pick.path === "reframe" ? "reframed" : "upscaled"}. Approve a clip for it, or pick regenerate.`);
  }
  const clipId = activeApproval(shot.clip, findAsset);
  if (!clipId) fail("invalid", `The approved clip for beat ${pick.beatIndex} is archived or missing. Restore it, or approve another, before picking the beat.`);
  return { stillId, clipId, shot };
}

/**
 * Derives a Short from a Video: a new script of the picked beats in pick order, renumbered from 1
 * with their sections cleared, and the Short (`type` short, 9:16, `derivedFrom` the Video). The
 * Video's approved voice-over on a beat comes along, since the line is the same. Refuses an empty
 * or repeated pick, more than 12 beats or 60 s, a source that is not a Video or whose script is not
 * the one given, and any pick whose source slot is not approved or is archived (naming the beat).
 */
export function deriveShort(input: DeriveShortInput): { script: Script; content: ContentPiece } {
  const { source, sourceScript, picks, now, newId, findAsset } = input;
  if (source.type !== "video") fail("invalid", "A Short is cut from a Video. Choose a Video in this project as the source.");
  if (sourceScript.id !== source.scriptId || sourceScript.version !== source.scriptVersion) {
    fail("conflict", "The Video's script changed. Bring its shots up to date (plan_shots) before cutting a Short.");
  }
  const checked = ShortPicksSchema.safeParse(picks.map(({ beatIndex, path, focusX }) => ({ beatIndex, path, ...(focusX === undefined ? {} : { focusX }) })));
  if (!checked.success) fail("invalid", `Pick 1 to ${MAX_BEATS.short} beats for a Short.`);
  const seen = new Set<number>();
  for (const pick of picks) {
    if (seen.has(pick.beatIndex)) fail("invalid", `Beat ${pick.beatIndex} is picked twice.`);
    seen.add(pick.beatIndex);
  }
  const sourceBeats = picks.map((pick) => sourceScript.beats[pick.beatIndex - 1] ?? fail("not_found", `Beat ${pick.beatIndex} is not in the Video's script.`));
  checkScriptFits("short", sourceBeats);
  const shots: Shot[] = picks.map((pick, position) => {
    const { stillId, clipId, shot } = pickSources(source, pick, findAsset);
    const voiceId = activeApproval(shot.voice, findAsset);
    const voice: Slot = voiceId ? approvedSlot(voiceId, now) : { state: "empty" };
    const base = { id: newId(), beatIndex: position + 1, voice, brokenAssetIds: [] };
    if (pick.path === "reframe") {
      const focusSource = pick.focusSource ?? (pick.focusX === undefined ? "attention" : "person");
      return { ...base, still: approvedSlot(stillId, now), clip: approvedSlot(clipId!, now), reframe: { focusX: pick.focusX ?? 0.5, source: focusSource } };
    }
    if (pick.path === "upscale") {
      const clip: Slot = pick.cropAssetId ? { state: "open", candidateIds: [pick.cropAssetId], selectedId: null } : { state: "empty" };
      return { ...base, still: approvedSlot(stillId, now), clip, reframe: null };
    }
    return { ...base, still: { state: "empty" }, clip: { state: "empty" }, reframe: null };
  });
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const beats: BeatInput[] = sourceBeats.map(({ index, ...beat }) => ({ ...beat, section: "" }));
  const script = createScript(input.scriptId, source.projectId, input.title, beats, now);
  const content = ContentPieceSchema.parse({
    id: input.id,
    projectId: source.projectId,
    type: "short",
    mode: "full",
    format: "9:16",
    derivedFrom: {
      contentId: source.id,
      scriptVersion: source.scriptVersion,
      beats: picks.map((pick) => pick.beatIndex),
      paths: picks.map((pick) => pick.path),
    },
    title: input.title,
    scriptId: script.id,
    scriptVersion: script.version,
    shots,
    cut: { order: shots.map((shot) => shot.id), mute: source.cut.mute, captions: source.cut.captions },
    take: { state: "empty" },
    edl: null,
    revision: 0,
    createdAt: now,
    updatedAt: now,
  });
  return { script, content };
}

/** Whether a clip is wider than 9:16, so a vertical export letterboxes it unless it is cropped. */
export function isWiderThanVertical(asset: Pick<Asset, "width" | "height">): boolean {
  return asset.width > 0 && asset.height > 0 && asset.width * 16 > asset.height * 9;
}

/**
 * Moves a reframed shot's focus (a person's choice), or sets one on a Short's shot whose approved
 * still and clip are in place and whose clip is wider than 9:16 (given `findAsset`), so it is
 * cropped at export instead of letterboxed. Refused on any other shot: its clip is already vertical
 * or not approved.
 */
export function setReframe(content: ContentPiece, beatIndex: number, focusX: number, now: number, findAsset?: (assetId: string) => Asset | undefined): ContentPiece {
  const shot = content.shots.find((candidate) => candidate.beatIndex === beatIndex);
  if (!shot) fail("not_found", `Beat ${beatIndex} has no shot in this content piece.`);
  if (!shot.reframe) {
    const clip = content.type === "short" && shot.still.state === "approved" && shot.clip.state === "approved" ? findAsset?.(shot.clip.assetId) : undefined;
    if (!clip || !isWiderThanVertical(clip)) {
      fail("invalid", `Beat ${beatIndex} is not reframed: only a Short's beat that plays a horizontal clip as is has a focus to move.`);
    }
  } else if (shot.reframe.focusX === focusX && shot.reframe.source === "person") return content;
  return ContentPieceSchema.parse({
    ...nextRevision(content, now),
    shots: content.shots.map((existing) => (existing.id === shot.id ? { ...shot, reframe: { focusX, source: "person" } } : existing)),
  });
}

/** The source Video beat behind a Short's beat, or undefined on any other piece. */
export function sourceBeatOf(content: ContentPiece, beatIndex: number): number | undefined {
  return content.derivedFrom?.beats[beatIndex - 1];
}

