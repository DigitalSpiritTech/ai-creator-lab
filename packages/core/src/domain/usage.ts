/**
 * Where an asset is used, and the pure plans for archiving and deleting it everywhere.
 * @packageDocumentation
 */
import { z } from "zod";
import { type Asset, markAssetDeleted } from "./asset";
import { IdSchema, nextRevision } from "./common";
import { type ContentPiece, type ExportRecord, type Slot, SlotKindSchema, settleReframe } from "./content";
import { fail } from "./failure";
import type { LibraryItem, ProjectLink } from "./library";
import type { PluginPiece } from "./piece";

export const AssetUsageSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("character_reference"), itemId: IdSchema, slot: z.enum(["face", "body", "wardrobe", "voice"]) }),
  z.object({ kind: z.literal("library_image"), itemId: IdSchema }),
  z.object({ kind: z.literal("reference_sheet"), projectId: IdSchema, itemId: IdSchema }),
  z.object({ kind: z.literal("shot_candidate"), contentId: IdSchema, beatIndex: z.number().int(), slot: SlotKindSchema }),
  z.object({ kind: z.literal("shot_approval"), contentId: IdSchema, beatIndex: z.number().int(), slot: SlotKindSchema }),
  /** A candidate or the approved choice in a plugin content piece's slot. */
  z.object({ kind: z.literal("piece_candidate"), contentId: IdSchema, slot: z.string() }),
  z.object({ kind: z.literal("piece_approval"), contentId: IdSchema, slot: z.string() }),
  /** A candidate or the approved take of an Ad (take-then-cutaways). */
  z.object({ kind: z.literal("take_candidate"), contentId: IdSchema }),
  z.object({ kind: z.literal("take_approval"), contentId: IdSchema }),
  /** A candidate or the approved read of a content piece (every line in one voice, A40). */
  z.object({ kind: z.literal("read_candidate"), contentId: IdSchema }),
  z.object({ kind: z.literal("read_approval"), contentId: IdSchema }),
  /** The Ad's edit decision list names it: its take, or the transcript it was drafted from. */
  z.object({ kind: z.literal("edl_source"), contentId: IdSchema }),
  z.object({ kind: z.literal("export_source"), exportId: IdSchema }),
  z.object({ kind: z.literal("export_output"), exportId: IdSchema }),
  z.object({ kind: z.literal("asset_input"), assetId: IdSchema }),
]);
export type AssetUsage = z.infer<typeof AssetUsageSchema>;

/** Everything that can point at an asset. */
export interface AssetGraph {
  libraryItems: LibraryItem[];
  links: ProjectLink[];
  contents: ContentPiece[];
  exports: ExportRecord[];
  assets: Asset[];
  /** Plugin content pieces; absent means none. */
  pieces?: PluginPiece[];
}

export function findAssetUsage(graph: AssetGraph, assetId: string): AssetUsage[] {
  const usage: AssetUsage[] = [];
  for (const item of graph.libraryItems) {
    if (item.kind === "character") {
      const references = item.bible.references;
      if (references.faceAssetId === assetId) usage.push({ kind: "character_reference", itemId: item.id, slot: "face" });
      if (references.bodyAssetId === assetId) usage.push({ kind: "character_reference", itemId: item.id, slot: "body" });
      if (references.voiceAssetId === assetId) usage.push({ kind: "character_reference", itemId: item.id, slot: "voice" });
      if (references.wardrobeAssetIds.includes(assetId)) {
        usage.push({ kind: "character_reference", itemId: item.id, slot: "wardrobe" });
      }
    } else if (item.imageAssetIds.includes(assetId)) {
      usage.push({ kind: "library_image", itemId: item.id });
    }
  }
  for (const link of graph.links) {
    if (link.kind === "character" && link.sheetAssetId === assetId) {
      usage.push({ kind: "reference_sheet", projectId: link.projectId, itemId: link.itemId });
    }
  }
  for (const content of graph.contents) {
    for (const shot of content.shots) {
      for (const slot of ["still", "clip", "voice"] as const) {
        const state = shot[slot];
        if (state.state === "approved" && state.assetId === assetId) {
          usage.push({ kind: "shot_approval", contentId: content.id, beatIndex: shot.beatIndex, slot });
        } else if (state.state !== "empty" && state.candidateIds.includes(assetId)) {
          usage.push({ kind: "shot_candidate", contentId: content.id, beatIndex: shot.beatIndex, slot });
        }
      }
    }
    if (content.take.state === "approved" && content.take.assetId === assetId) usage.push({ kind: "take_approval", contentId: content.id });
    else if (content.take.state !== "empty" && content.take.candidateIds.includes(assetId)) usage.push({ kind: "take_candidate", contentId: content.id });
    if (content.read.state === "approved" && content.read.assetId === assetId) usage.push({ kind: "read_approval", contentId: content.id });
    else if (content.read.state !== "empty" && content.read.candidateIds.includes(assetId)) usage.push({ kind: "read_candidate", contentId: content.id });
    if (content.edl && (content.edl.take.assetId === assetId || content.edl.transcriptAssetId === assetId)) usage.push({ kind: "edl_source", contentId: content.id });
  }
  for (const piece of graph.pieces ?? []) {
    for (const [slot, state] of Object.entries(piece.slots)) {
      if (state.state === "approved" && state.assetId === assetId) usage.push({ kind: "piece_approval", contentId: piece.id, slot });
      else if (state.state !== "empty" && state.candidateIds.includes(assetId)) usage.push({ kind: "piece_candidate", contentId: piece.id, slot });
    }
  }
  for (const record of graph.exports) {
    if (exportUses(record, assetId)) usage.push({ kind: "export_source", exportId: record.id });
    if (record.status === "completed" && record.assetId === assetId) usage.push({ kind: "export_output", exportId: record.id });
  }
  for (const asset of graph.assets) {
    if (asset.provenance.source === "generated" && asset.provenance.inputs.some((input) => input.assetId === assetId)) {
      usage.push({ kind: "asset_input", assetId: asset.id });
    } else if (asset.provenance.source === "derived" && asset.provenance.fromAssetId === assetId) {
      usage.push({ kind: "asset_input", assetId: asset.id });
    }
  }
  return usage;
}

/** Whether an export was made from the asset: a clip, a voice-over, or a take-then-cutaways take. */
function exportUses(record: ExportRecord, assetId: string): boolean {
  return record.sources.some((source) => source.assetId === assetId || source.voice?.assetId === assetId) || record.take?.assetId === assetId;
}

/** Usage that makes archiving unsafe: the asset is an approved, load-bearing choice. */
export function blockingArchiveUsage(usage: AssetUsage[]): AssetUsage[] {
  return usage.filter(
    (entry) =>
      entry.kind === "character_reference" ||
      entry.kind === "reference_sheet" ||
      entry.kind === "shot_approval" ||
      entry.kind === "piece_approval" ||
      entry.kind === "take_approval" ||
      entry.kind === "read_approval",
  );
}

export function assertArchivable(usage: AssetUsage[]): void {
  if (blockingArchiveUsage(usage).length > 0) {
    fail("conflict", "This asset is an approved reference or shot. Replace it before archiving.");
  }
}

function addBroken(list: string[], assetId: string): string[] {
  return list.includes(assetId) ? list : [...list, assetId];
}

/** A shot's slots: its still, its clip, and its voice. */
function shotSlots(shot: ContentPiece["shots"][number]): Slot[] {
  return [shot.still, shot.clip, shot.voice];
}

/** Whether a slot holds an asset, as a candidate or as its approved choice. */
function holds(slot: Slot, assetId: string): boolean {
  return slot.state !== "empty" && (slot.candidateIds.includes(assetId) || (slot.state === "approved" && slot.assetId === assetId));
}

function dropFromSlot(slot: Slot, assetId: string): Slot {
  if (slot.state === "empty") return slot;
  const approved = slot.state === "approved" && slot.assetId === assetId;
  if (!approved && !slot.candidateIds.includes(assetId)) return slot;
  const candidateIds = slot.candidateIds.filter((id) => id !== assetId);
  if (candidateIds.length === 0) return { state: "empty" };
  if (slot.state === "approved" && slot.assetId === assetId) return { state: "open", candidateIds, selectedId: null };
  if (slot.state === "open" && slot.selectedId === assetId) return { state: "open", candidateIds, selectedId: null };
  return { ...slot, candidateIds };
}

export interface DeletePlan {
  asset: Asset;
  usage: AssetUsage[];
  libraryItems: LibraryItem[];
  links: ProjectLink[];
  contents: ContentPiece[];
  exports: ExportRecord[];
  pieces: PluginPiece[];
}

/**
 * Plans "delete everywhere": the asset becomes a tombstone, every reference to it is removed,
 * and each dependent records the asset id in `brokenAssetIds`. Refuses when an export depends on
 * the asset unless `force` is set. Provenance of other assets is history and is left untouched.
 */
export function planDeleteEverywhere(
  graph: AssetGraph,
  asset: Asset,
  options: { force: boolean; now: number },
): DeletePlan {
  if (asset.state.state === "deleted") fail("not_found", "This asset was already deleted.");
  const usage = findAssetUsage(graph, asset.id);
  const exportUsage = usage.filter((entry) => entry.kind === "export_source" || entry.kind === "export_output");
  if (exportUsage.length > 0 && !options.force) {
    fail(
      "conflict",
      `An export depends on this asset (${exportUsage.length} reference${exportUsage.length === 1 ? "" : "s"}). Confirm again to delete it anyway.`,
    );
  }
  const { now } = options;
  const id = asset.id;
  const libraryItems: LibraryItem[] = [];
  for (const item of graph.libraryItems) {
    if (!usage.some((entry) => "itemId" in entry && entry.itemId === item.id && entry.kind !== "reference_sheet")) continue;
    if (item.kind === "character") {
      const references = item.bible.references;
      libraryItems.push({
        ...nextRevision(item, now),
        brokenAssetIds: addBroken(item.brokenAssetIds, id),
        bible: {
          ...item.bible,
          version: item.bible.version + 1,
          references: {
            // The provider voice is not an asset, so deleting a file never clears it.
            ...references,
            faceAssetId: references.faceAssetId === id ? null : references.faceAssetId,
            bodyAssetId: references.bodyAssetId === id ? null : references.bodyAssetId,
            wardrobeAssetIds: references.wardrobeAssetIds.filter((entry) => entry !== id),
            voiceAssetId: references.voiceAssetId === id ? null : references.voiceAssetId,
          },
        },
      });
    } else {
      libraryItems.push({
        ...nextRevision(item, now),
        brokenAssetIds: addBroken(item.brokenAssetIds, id),
        imageAssetIds: item.imageAssetIds.filter((entry) => entry !== id),
      });
    }
  }
  const links: ProjectLink[] = [];
  for (const link of graph.links) {
    if (link.kind !== "character" || link.sheetAssetId !== id) continue;
    links.push({
      ...nextRevision(link, now),
      sheetAssetId: null,
      sheetApprovedAt: null,
      brokenAssetIds: addBroken(link.brokenAssetIds, id),
    });
  }
  const contents: ContentPiece[] = [];
  for (const content of graph.contents) {
    const touched =
      content.shots.some((shot) => shotSlots(shot).some((slot) => holds(slot, id))) ||
      holds(content.take, id) ||
      holds(content.read, id) ||
      (content.edl !== null && (content.edl.take.assetId === id || content.edl.transcriptAssetId === id));
    if (!touched) continue;
    // An EDL without its take means nothing (its versions stay in the history); one without its transcript still cuts.
    const edl = !content.edl || content.edl.take.assetId === id ? null : content.edl.transcriptAssetId === id ? { ...content.edl, transcriptAssetId: null } : content.edl;
    contents.push({
      ...nextRevision(content, now),
      take: dropFromSlot(content.take, id),
      read: dropFromSlot(content.read, id),
      edl,
      shots: content.shots.map((shot) => {
        // Every slot a shot has (A58: its voice too, an episode's read or a voice-over).
        const wasApproved = shotSlots(shot).some((slot) => slot.state === "approved" && slot.assetId === id);
        // A Short's reframed beat without its source still or clip has nothing left to crop.
        return settleReframe({
          ...shot,
          still: dropFromSlot(shot.still, id),
          clip: dropFromSlot(shot.clip, id),
          voice: dropFromSlot(shot.voice, id),
          brokenAssetIds: wasApproved ? addBroken(shot.brokenAssetIds, id) : shot.brokenAssetIds,
        });
      }),
    });
  }
  const pieces: PluginPiece[] = [];
  for (const piece of graph.pieces ?? []) {
    const touched = Object.values(piece.slots).some((slot) => holds(slot, id));
    if (!touched) continue;
    const wasApproved = Object.values(piece.slots).some((slot) => slot.state === "approved" && slot.assetId === id);
    pieces.push({
      ...nextRevision(piece, now),
      slots: Object.fromEntries(Object.entries(piece.slots).map(([key, slot]) => [key, dropFromSlot(slot, id)])),
      brokenAssetIds: wasApproved ? addBroken(piece.brokenAssetIds, id) : piece.brokenAssetIds,
    });
  }
  const exports: ExportRecord[] = [];
  for (const record of graph.exports) {
    const depends = exportUses(record, id) || (record.status === "completed" && record.assetId === id);
    if (depends) exports.push({ ...record, brokenAssetIds: addBroken(record.brokenAssetIds, id) });
  }
  return { asset: markAssetDeleted(asset, now), usage, libraryItems, links, contents, exports, pieces };
}
