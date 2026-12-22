/**
 * The recording's read in the tools layer (A40, A41): which lines a read asset says (from the job
 * that made it), the approved read of a content piece and whether it still matches the script, the
 * hosted voice it was read in, and what the project view shows about a piece's read and recording.
 * @packageDocumentation
 */
import { inputVoiceId } from "@creator-lab/core/catalog";
import type { Asset } from "@creator-lab/core/domain/asset";
import type { ContentPiece } from "@creator-lab/core/domain/content";
import { fail } from "@creator-lab/core/domain/failure";
import type { CharacterItem, ProviderVoice } from "@creator-lab/core/domain/library";
import { scriptReadLines, staleReadMessage } from "@creator-lab/core/domain/read";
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
