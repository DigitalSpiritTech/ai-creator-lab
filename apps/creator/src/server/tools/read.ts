/**
 * The recording's read in the tools layer (A40, A41): which lines a read asset says (from the job
 * that made it), the approved read of a content piece and whether it still matches the script, the
 * hosted voice it was read in, and what the project view shows about a piece's read and recording.
 * @packageDocumentation
 */
import { z } from "zod";
import { inputVoiceId } from "@creator-lab/core/catalog";
import type { Asset } from "@creator-lab/core/domain/asset";
import { IdSchema } from "@creator-lab/core/domain/common";
import type { ContentPiece } from "@creator-lab/core/domain/content";
import { fail } from "@creator-lab/core/domain/failure";
import type { GenerationProposal } from "@creator-lab/core/domain/job";
import { type CharacterItem, type ProviderVoice, ProviderVoiceSchema } from "@creator-lab/core/domain/library";
import { readMismatch, scriptReadLines, staleCardMessage, staleReadMessage, staleRecordingMessage } from "@creator-lab/core/domain/read";
import type { Script } from "@creator-lab/core/domain/script";
import type { SpokenLine } from "@creator-lab/core/domain/shot-spec";
import { FISH_STOCK_VOICES } from "@creator-lab/recipes/voices";
import type { Store } from "@/server/store";

/** The lines a read asset says, from the job that made it; undefined for an asset that is not a generated read. */
export function readLinesOf(store: Store, asset: Asset): SpokenLine[] | undefined {
  if (asset.provenance.source !== "generated") return undefined;
  const spec = store.jobs.get(asset.provenance.jobId)?.request.spec;
  return spec?.kind === "read" ? spec.lines : undefined;
}

/** The hosted voice id a read was made in (its job's `slots.voiceId`), or undefined for a cloned read. */
export function readVoiceIdOf(store: Store, asset: Asset): string | undefined {
  if (asset.provenance.source !== "generated") return undefined;
  return inputVoiceId(store.jobs.get(asset.provenance.jobId)?.request.input.slots);
}

/** A hosted voice by its id: the character's own when it matches, else a stock voice, else the id itself. */
export function voiceById(id: string, character?: CharacterItem | null): ProviderVoice {
  const own = character?.bible.references.providerVoice;
  if (own && own.id === id) return own;
  const stock = FISH_STOCK_VOICES.find((voice) => voice.id === id);
  return stock ? { provider: stock.provider, id: stock.id, label: stock.label } : { provider: "fishaudio", id, label: `Fish Audio voice ${id.slice(0, 8)}` };
}

/** The script version a content piece is on. */
export function pieceScript(store: Store, content: ContentPiece): Script {
  return store.scripts.get(content.scriptId, content.scriptVersion) ?? fail("storage", "This content piece's script version is missing.");
}

/**
 * Refuses a read that does not say the script's lines as they are now, in plain words with the fix
 * (`staleReadMessage`), or whose lines were never recorded.
 */
export function assertReadMatches(store: Store, asset: Asset, script: Script): SpokenLine[] {
  const lines = readLinesOf(store, asset) ?? fail("invalid", "This audio is not a read of the script's lines. Make one with generate_voice_over and read true.");
  const stale = staleReadMessage(lines, scriptReadLines(script));
  if (stale) fail("conflict", stale);
  return lines;
}

/**
 * Refuses, at submit and before anything is reserved or sent, a read or recording card whose lines
 * no longer match its piece's script (A44). A recording card made from a read says what the read
 * says (`assertReadMatches`, the words `readTake` uses); any other says the card is stale.
 */
export function assertCardMatchesScript(store: Store, proposal: Pick<GenerationProposal, "target" | "spec" | "references">): void {
  const { target, spec } = proposal;
  if (target?.kind !== "take" || !spec || (spec.kind !== "read" && spec.kind !== "take")) return;
  const content = store.content.get(target.contentId);
  if (!content) return;
  const script = pieceScript(store, content);
  if (spec.kind === "take") {
    const voice = proposal.references.find((reference) => reference.role === "voice");
    const read = voice ? store.assets.get(voice.assetId) : undefined;
    if (read && read.kind === "audio" && readLinesOf(store, read)) assertReadMatches(store, read, script);
  }
  const stale = staleCardMessage(spec.kind, spec.lines, scriptReadLines(script));
  if (stale) fail("conflict", stale);
}

/**
 * The lines a talking recording was made for: its chain's spec (a chained recording, with or without
 * a read) or its job's; undefined for an upload or a recording made before its lines were recorded.
 */
export function recordingLinesOf(store: Store, asset: Asset): SpokenLine[] | undefined {
  if (asset.provenance.source !== "generated") return undefined;
  const job = store.jobs.get(asset.provenance.jobId);
  if (!job) return undefined;
  const spec = store.chains.forJob(job)?.chain.spec ?? job.request.spec;
  return spec?.kind === "take" ? spec.lines : undefined;
}

/**
 * Refuses approving a talking recording made for lines that changed since (A45), in the read's
 * words, whether or not it was made from a read. A recording whose lines are not known is approved
 * as before.
 */
export function assertRecordingMatches(store: Store, asset: Asset, script: Script): void {
  const lines = recordingLinesOf(store, asset);
  if (!lines) return;
  const stale = staleRecordingMessage(lines, scriptReadLines(script));
  if (stale) fail("conflict", stale);
}

/** The piece's approved read when it is still an active audio asset, with the lines it says. */
export function approvedRead(store: Store, content: ContentPiece): { asset: Asset; lines: SpokenLine[] | undefined } | null {
  if (content.read.state !== "approved") return null;
  const asset = store.assets.get(content.read.assetId);
  if (!asset || asset.state.state !== "active" || asset.kind !== "audio" || !asset.audio) return null;
  return { asset, lines: readLinesOf(store, asset) };
}

/** The project's first linked, active character, or null. */
export function projectCharacter(store: Store, projectId: string): CharacterItem | null {
  for (const link of store.library.listLinks(projectId)) {
    if (link.kind !== "character") continue;
    const item = store.library.get(link.itemId);
    if (item && item.kind === "character" && !item.archived) return item;
  }
  return null;
}

/** What the project view says about a piece's read and talking recording (D22). */
export const RecordingViewSchema = z.object({
  /** The read: every line in one voice (`content.read`), with what the UI needs to show its card. */
  read: z.object({
    state: z.enum(["empty", "open", "approved"]),
    /** The approved read, or null. */
    assetId: IdSchema.nullable(),
    candidateIds: z.array(IdSchema),
    /**
     * Beats whose line changed since the approved read (or, with none approved, the newest one) was
     * made; empty when it says the script's lines as they are.
     */
    staleBeats: z.array(z.number().int().positive()),
    /** The hosted voice the approved (or newest) read was made in; null for a cloned read or no read. */
    voice: ProviderVoiceSchema.nullable(),
  }),
  /** The talking recording (`content.take`) and whether it was made from a read. */
  take: z.object({
    state: z.enum(["empty", "open", "approved"]),
    assetId: IdSchema.nullable(),
    /** The approved recording's sound is a read (A41), not the video model's own voice. */
    fromRead: z.boolean(),
    /** The read it was made from, when it was. */
    readAssetId: IdSchema.nullable(),
    /**
     * The hosted voice of the read the approved recording was made from (A44), which may differ from
     * the approved read's and the character's once a later read is approved; null when the recording
     * was not made from a read, or that read was cloned or cannot be found.
     */
    readVoice: ProviderVoiceSchema.nullable(),
  }),
  /** The project character's hosted voice (set_character_voice), or null. */
  voice: ProviderVoiceSchema.nullable(),
});
export type RecordingView = z.infer<typeof RecordingViewSchema>;

/** The read a recording asset was made from (a chain driven by a read, A41), or null. */
export function recordingReadId(store: Store, asset: Asset): string | null {
  if (asset.provenance.source !== "generated") return null;
  const job = store.jobs.get(asset.provenance.jobId);
  const chain = job ? store.chains.forJob(job)?.chain : undefined;
  return chain && chain.join === "cut" && chain.spine ? chain.spine.assetId : null;
}

/** Whether an asset is a clip made from a read (a chain cut in a read's pauses, the read as its sound). */
export function readMadeClip(store: Store, assetId: string): boolean {
  const asset = store.assets.get(assetId);
  return !!asset && asset.kind === "video" && recordingReadId(store, asset) !== null;
}

/** A piece's read and recording as the project view carries them. */
export function recordingView(store: Store, content: ContentPiece, script: Script | undefined): RecordingView {
  const character = projectCharacter(store, content.projectId);
  const read = content.read;
  const shownId = read.state === "approved" ? read.assetId : read.state === "open" ? read.candidateIds[read.candidateIds.length - 1] : undefined;
  const shown = shownId ? store.assets.get(shownId) : undefined;
  const lines = shown ? readLinesOf(store, shown) : undefined;
  const voiceId = shown ? readVoiceIdOf(store, shown) : undefined;
  const take = content.take;
  const takeAsset = take.state === "approved" ? store.assets.get(take.assetId) : undefined;
  const readAssetId = takeAsset ? recordingReadId(store, takeAsset) : null;
  const madeFrom = readAssetId ? store.assets.get(readAssetId) : undefined;
  const madeFromVoiceId = madeFrom ? readVoiceIdOf(store, madeFrom) : undefined;
  return {
    read: {
      state: read.state,
      assetId: read.state === "approved" ? read.assetId : null,
      candidateIds: read.state === "empty" ? [] : read.candidateIds,
      staleBeats: lines && script ? readMismatch(lines, scriptReadLines(script)) : [],
      voice: voiceId ? voiceById(voiceId, character) : null,
    },
    take: {
      state: take.state,
      assetId: take.state === "approved" ? take.assetId : null,
      fromRead: readAssetId !== null,
      readAssetId,
      readVoice: madeFromVoiceId ? voiceById(madeFromVoiceId, character) : null,
    },
    voice: character?.bible.references.providerVoice ?? null,
  };
}
