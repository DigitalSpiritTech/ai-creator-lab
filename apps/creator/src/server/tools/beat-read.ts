/**
 * An episode's talking beat in its speaker's voice (A48), in the tools layer. A talking beat's read
 * is the beat's `voice` slot: its line read once in its speaker's voice (`generate_voice_over` with
 * the beat), approved on its own, and the beat's clip is then made from it with speech to video, cut
 * in its pauses by the same planner as a recording's read (A41) and joined under the read, leveled
 * once. This module says what a read says (its line and speaker, from the job that made it), whether
 * it still matches the beat, whether a card made for the beat as it was can still be submitted, and
 * what the project view shows per beat.
 * @packageDocumentation
 */
import { z } from "zod";
import type { Asset } from "@creator-lab/core/domain/asset";
import { IdSchema } from "@creator-lab/core/domain/common";
import type { ContentPiece } from "@creator-lab/core/domain/content";
import { fail } from "@creator-lab/core/domain/failure";
import type { GenerationProposal } from "@creator-lab/core/domain/job";
import { type CharacterItem, type ProviderVoice, ProviderVoiceSchema, libraryItemName } from "@creator-lab/core/domain/library";
import { type BeatNow, type BeatRead, beatReadProblem, staleBeatCardMessage } from "@creator-lab/core/domain/read";
import type { Beat, Script } from "@creator-lab/core/domain/script";
import type { Store } from "@/server/store";
import { beatCastIn, castMembers } from "@/server/tools/cast";
import { pieceScript, readVoiceIdOf, recordingReadId, voiceById } from "@/server/tools/read";

/** Whether a beat is an episode's talking beat, the one whose clip follows its read. */
export function isEpisodeTalking(content: Pick<ContentPiece, "type">, beat: Pick<Beat, "type"> | undefined): boolean {
  return content.type === "episode" && beat?.type === "talking";
}

/** What a beat's read says: the line and speaker its job was made for; undefined for audio that is not a generated read of a beat. */
export function beatReadOf(store: Store, asset: Asset): BeatRead | undefined {
  if (asset.provenance.source !== "generated") return undefined;
  const request = store.jobs.get(asset.provenance.jobId)?.request;
  const spec = request?.spec;
  const target = request?.target;
  if (spec?.kind !== "speech" || target?.kind !== "shot" || target.slot !== "voice") return undefined;
  return { beatIndex: target.beatIndex, line: spec.line, ...(spec.speakerId ? { speakerId: spec.speakerId } : {}) };
}

/** A character's name by id, for the sentences (the id itself when it is gone). */
export function characterName(store: Store): (id: string) => string {
  return (id) => {
    const item = store.library.get(id);
    return item ? libraryItemName(item) : id;
  };
}

/** The beat as a read is compared with it: its number, its line, and its speaker as the tools resolve it. */
export function beatNow(store: Store, projectId: string, beat: Beat): BeatNow {
  const { speaker } = beatCastIn(store, projectId, beat);
  return { index: beat.index, spokenLine: beat.spokenLine, speaker };
}

/**
 * Refuses audio that is not a read of this beat's line in its speaker's voice as it is now, in plain
 * words with the fix (`beatReadProblem`).
 */
export function assertBeatReadMatches(store: Store, content: ContentPiece, beat: Beat, asset: Asset): BeatRead {
  const again = `Make one with generate_voice_over and beatIndex ${beat.index}.`;
  const read = beatReadOf(store, asset) ?? fail("invalid", `This audio is not a read of beat ${beat.index}'s line. ${again}`);
  if (read.beatIndex !== beat.index) fail("invalid", `This audio is beat ${read.beatIndex}'s read, not beat ${beat.index}'s. ${again}`);
  const problem = beatReadProblem(read, beatNow(store, content.projectId, beat), characterName(store));
  if (problem) fail("conflict", problem);
  return read;
}

/** A beat's approved read when it is still an active audio asset, or null. */
export function approvedBeatRead(store: Store, content: ContentPiece, beatIndex: number): Asset | null {
  const shot = content.shots.find((entry) => entry.beatIndex === beatIndex);
  if (!shot || shot.voice.state !== "approved") return null;
  const asset = store.assets.get(shot.voice.assetId);
  return asset && asset.kind === "audio" && asset.audio && asset.state.state === "active" ? asset : null;
}

/**
 * Refuses, at submit and before anything is reserved or sent, a read card or a clip card made for an
 * episode's beat as it was (A48, the beat-level A44 check): a line or a speaker that changed since. A
 * clip card made from a read also refuses a read that no longer matches. Every other card passes.
 */
export function assertBeatCardMatches(store: Store, proposal: Pick<GenerationProposal, "target" | "spec" | "references">): void {
  const { target, spec } = proposal;
  if (target?.kind !== "shot" || !spec) return;
  const content = store.content.get(target.contentId);
  if (!content || content.type !== "episode") return;
  const script = pieceScript(store, content);
  const beat = script.beats[target.beatIndex - 1];
  if (!beat || beat.type !== "talking") return;
  const now = beatNow(store, content.projectId, beat);
  const nameOf = characterName(store);
  if (spec.kind === "speech" && target.slot === "voice") {
    const stale = staleBeatCardMessage("read", { line: spec.line, ...(spec.speakerId ? { speakerId: spec.speakerId } : {}) }, now, nameOf);
    if (stale) fail("conflict", stale);
    return;
  }
  if (spec.kind === "clip" && target.slot === "clip") {
    const stale = staleBeatCardMessage("clip", { line: spec.beat.spokenLine, ...(spec.beat.speakerId ? { speakerId: spec.beat.speakerId } : {}) }, now, nameOf);
    if (stale) fail("conflict", stale);
    const voice = proposal.references.find((reference) => reference.role === "voice");
    const read = voice ? store.assets.get(voice.assetId) : undefined;
    if (read && read.kind === "audio") assertBeatReadMatches(store, content, beat, read);
  }
}

/** A character's own voice: the hosted voice and the active voice sample, and whether it has either. */
export function ownVoice(store: Store, character: CharacterItem): { hosted: ProviderVoice | null; sample: Asset | null; has: boolean } {
  const hosted = character.bible.references.providerVoice;
  const id = character.bible.references.voiceAssetId;
  const asset = id ? store.assets.get(id) : undefined;
  const sample = asset && asset.kind === "audio" && asset.state.state === "active" ? asset : null;
  return { hosted, sample, has: hosted !== null || sample !== null };
}

/** The voice a character has, in words: "Sarah, Avery Lane's hosted voice" or "Avery Lane's cloned voice". */
export function voiceWords(character: CharacterItem, voice: { hosted: ProviderVoice | null }): string {
  const name = character.bible.name;
  return voice.hosted ? `${voice.hosted.label}, ${name}'s hosted voice` : `${name}'s cloned voice (from ${name}'s voice sample)`;
}

const CastRefSchema = z.object({ characterId: IdSchema, name: z.string() });

/**
 * One talking beat of an episode as the project view shows it (A48), at
 * `get_project_state.summaries[].beatVoices[]` (episodes only, talking beats only, in beat order).
 */
export const BeatVoiceViewSchema = z.object({
  beatIndex: z.number().int().positive(),
  /** The beat's speaker, or null when the project has no character. */
  speaker: CastRefSchema.nullable(),
  /**
   * The voice a read of this beat would be made in now, without a recipe named: `hosted` (the
   * speaker's hosted voice, on a recipe that can read it here), `sample` (a clone of the speaker's
   * voice sample), `unavailable` (a hosted voice nothing here can read, and no sample to clone), or
   * `none` (the speaker has neither, so the clip carries the video model's voice). `note` says why a
   * hosted voice is passed over for the sample, what is missing, or how to give the speaker a voice.
   */
  voice: z.object({
    source: z.enum(["hosted", "sample", "unavailable", "none"]),
    hosted: ProviderVoiceSchema.nullable(),
    sampleAssetId: IdSchema.nullable(),
    note: z.string().nullable(),
  }),
  /**
   * The beat's read (its `voice` slot): `none`, `candidates` (made, none approved), `approved`, or
   * `stale` (the approved read, or with none approved the newest one, says another line or another
   * speaker than the beat now has; `problem` says which and the fix). `voice` is the hosted voice it
   * was read in (null for a cloned read), `speaker` who it was read for.
   */
  read: z.object({
    state: z.enum(["none", "candidates", "approved", "stale"]),
    assetId: IdSchema.nullable(),
    candidateIds: z.array(IdSchema),
    problem: z.string().nullable(),
    voice: ProviderVoiceSchema.nullable(),
    speaker: CastRefSchema.nullable(),
  }),
  /**
   * The beat's clip: its slot state and, when approved, whether it was made from a read (the read is
   * its sound), from which read, the hosted voice that read was made in (null for a cloned read),
   * and whose read it was. A clip not made from a read carries the video model's own voice.
   */
  clip: z.object({
    state: z.enum(["empty", "open", "approved"]),
    assetId: IdSchema.nullable(),
    fromRead: z.boolean(),
    readAssetId: IdSchema.nullable(),
    readVoice: ProviderVoiceSchema.nullable(),
    readSpeaker: CastRefSchema.nullable(),
  }),
});
export type BeatVoiceView = z.infer<typeof BeatVoiceViewSchema>;

/** How a read of a beat would be voiced now (from `generate_voice_over`'s own choice). */
export type WouldRead = BeatVoiceView["voice"];

/**
 * Each talking beat of an episode with its speaker, the voice that would read it, its read, and its
 * clip. `wouldRead` is the voice choice `generate_voice_over` makes, passed in to keep one rule.
 */
export async function beatVoiceViews(store: Store, content: ContentPiece, script: Script | undefined, wouldRead: (character: CharacterItem) => Promise<WouldRead>): Promise<BeatVoiceView[]> {
  if (content.type !== "episode" || !script) return [];
  const members = castMembers(store, content.projectId);
  const nameOf = characterName(store);
  const ref = (id: string | undefined) => (id ? { characterId: id, name: nameOf(id) } : null);
  const views: BeatVoiceView[] = [];
  for (const beat of script.beats) {
    if (beat.type !== "talking") continue;
    const shot = content.shots.find((entry) => entry.beatIndex === beat.index);
    if (!shot) continue;
    let now: BeatNow | null = null;
    let castProblem: string | null = null;
    try {
      now = beatNow(store, content.projectId, beat);
    } catch (error) {
      castProblem = error instanceof Error ? error.message : String(error);
    }
    const speakerId = now?.speaker?.id ?? beat.speakerId;
    const character = speakerId ? members.find(({ item }) => item.id === speakerId)?.item : undefined;
    const voice: WouldRead = character ? await wouldRead(character) : { source: "none", hosted: null, sampleAssetId: null, note: castProblem };
    const slot = shot.voice;
    const shownId = slot.state === "approved" ? slot.assetId : slot.state === "open" ? slot.candidateIds[slot.candidateIds.length - 1] : undefined;
    const shown = shownId ? store.assets.get(shownId) : undefined;
    const said = shown ? beatReadOf(store, shown) : undefined;
    const problem = castProblem ?? (said && now ? beatReadProblem(said, now, nameOf) : shown && !said ? `This audio is not a read of beat ${beat.index}'s line.` : null);
    const state = slot.state === "empty" ? "none" : problem ? "stale" : slot.state === "approved" ? "approved" : "candidates";
    const readHosted = shown ? readVoiceIdOf(store, shown) : undefined;
    const clipAsset = shot.clip.state === "approved" ? store.assets.get(shot.clip.assetId) : undefined;
    const madeFrom = clipAsset ? recordingReadId(store, clipAsset) : null;
    const madeFromAsset = madeFrom ? store.assets.get(madeFrom) : undefined;
    const madeFromRead = madeFromAsset ? beatReadOf(store, madeFromAsset) : undefined;
    const madeFromVoice = madeFromAsset ? readVoiceIdOf(store, madeFromAsset) : undefined;
    const speakerOf = (id: string | undefined) => (id ? members.find(({ item }) => item.id === id)?.item : undefined);
    views.push({
      beatIndex: beat.index,
      speaker: ref(speakerId),
      voice,
      read: {
        state,
        assetId: slot.state === "approved" ? slot.assetId : null,
        candidateIds: slot.state === "empty" ? [] : slot.candidateIds,
        problem: slot.state === "empty" ? null : problem,
        voice: readHosted ? voiceById(readHosted, speakerOf(said?.speakerId) ?? character ?? null) : null,
        speaker: ref(said?.speakerId),
      },
      clip: {
        state: shot.clip.state,
        assetId: shot.clip.state === "approved" ? shot.clip.assetId : null,
        fromRead: madeFrom !== null,
        readAssetId: madeFrom,
        readVoice: madeFromVoice ? voiceById(madeFromVoice, speakerOf(madeFromRead?.speakerId) ?? null) : null,
        readSpeaker: ref(madeFromRead?.speakerId),
      },
    });
  }
  return views;
}
