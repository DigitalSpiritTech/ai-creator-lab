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
import { type ContentPiece, type MadeLength, madeLength } from "@creator-lab/core/domain/content";
import { fail } from "@creator-lab/core/domain/failure";
import type { GenerationProposal, JobRequest } from "@creator-lab/core/domain/job";
import { type CharacterItem, type ProviderVoice, ProviderVoiceSchema, libraryItemName } from "@creator-lab/core/domain/library";
import { type BeatNow, type BeatRead, type ReadVoice, type SpeakerVoice, beatReadProblem, staleBeatCardMessage } from "@creator-lab/core/domain/read";
import type { Beat, Script } from "@creator-lab/core/domain/script";
import { ReadVoiceSchema } from "@creator-lab/core/domain/shot-spec";
import type { Capability } from "@creator-lab/core/domain/capability";
import { type InputKind, type MadeWith, episodeSlotApprovedProblem, episodeSlotCandidateProblem, episodeSlotCardProblem, episodeSlotOf } from "@creator-lab/core/domain/episode-slots";
import { inputVoiceId } from "@creator-lab/core/catalog/voice";
import type { Store } from "@/server/store";
import { beatCastIn, castMembers } from "@/server/tools/cast";
import { pieceScript, readVoiceIdOf, voiceById } from "@/server/tools/read";

/** Whether a beat is an episode's talking beat, the one whose clip follows its read. */
export function isEpisodeTalking(content: Pick<ContentPiece, "type">, beat: Pick<Beat, "type"> | undefined): boolean {
  return content.type === "episode" && beat?.type === "talking";
}

/**
 * Whether a beat is an episode's b-roll or text-card beat with a line (A55): its `voice` slot holds an
 * off-screen voice-over read in its reader's voice (the beat's speaker, or the project's first
 * character when it names none), judged like a talking beat's read.
 */
export function isEpisodeVoiceOver(content: Pick<ContentPiece, "type">, beat: Pick<Beat, "type" | "spokenLine"> | undefined): boolean {
  return content.type === "episode" && !!beat && beat.type !== "talking" && beat.spokenLine.trim().length > 0;
}

const CastRefSchema = z.object({ characterId: IdSchema, name: z.string() });

/** What a beat's read says: the line and speaker its job was made for; undefined for audio that is not a generated read of a beat. */
export function beatReadOf(store: Store, asset: Asset): BeatRead | undefined {
  if (asset.provenance.source !== "generated") return undefined;
  const request = store.jobs.get(asset.provenance.jobId)?.request;
  const spec = request?.spec;
  const target = request?.target;
  if (spec?.kind !== "speech" || target?.kind !== "shot" || target.slot !== "voice") return undefined;
  // The voice is what ran (A58): the job's own voice id or sample when it disagrees with its spec.
  const ran = spec.speakerId ? requestedVoice(store, request!, spec.speakerId) : undefined;
  const voice = ran && !sameVoice(ran, spec.voice) ? ran : (spec.voice ?? ran);
  return { beatIndex: target.beatIndex, line: spec.line, ...(spec.speakerId ? { speakerId: spec.speakerId } : {}), ...(voice ? { voice } : {}) };
}

/**
 * The voice a read made before A53 was asked for, from its job: the hosted voice id in its slots, or
 * the voice sample it cloned (its `voice` input). Undefined when the job names neither.
 */
function requestedVoice(store: Store, request: JobRequest, speakerId: string): ReadVoice | undefined {
  const hostedId = inputVoiceId(request.input.slots);
  if (hostedId) {
    const speaker = store.library.get(speakerId);
    const voice = voiceById(hostedId, speaker?.kind === "character" ? speaker : null);
    return { kind: "hosted", provider: voice.provider, id: voice.id, label: voice.label };
  }
  // The sample is its one audio input, whatever its role (A61).
  const sample = request.inputs.find((input) => input.role === "voice" || store.assets.get(input.assetId)?.kind === "audio");
  return sample ? { kind: "sample", assetId: sample.assetId } : undefined;
}

/** Whether two read voices are the same voice (provider and id, or the same sample). */
function sameVoice(a: ReadVoice, b: ReadVoice | undefined): boolean {
  if (!b || a.kind !== b.kind) return false;
  return a.kind === "hosted" ? b.kind === "hosted" && a.provider === b.provider && a.id === b.id : b.kind === "sample" && a.assetId === b.assetId;
}

/**
 * The audio an episode clip's sound was driven by (A58), from what its job ran: a chained recording's
 * voice recording (a read cut in its pauses, or an audio-driven chain), else the job's one audio
 * input, whatever its role. Null for a clip driven by no audio (the video model's own voice), an
 * upload, or a clip whose job is gone.
 */
export function clipSoundId(store: Store, clip: Asset): string | null {
  if (clip.provenance.source !== "generated") return null;
  const job = store.jobs.get(clip.provenance.jobId);
  if (!job) return null;
  const chain = store.chains.forJob(job)?.chain;
  if (chain?.spine) return chain.spine.assetId;
  const inputs = chain ? chain.inputs : job.request.inputs;
  const audio = inputs.find((input) => input.role === "voice" || store.assets.get(input.assetId)?.kind === "audio");
  return audio?.assetId ?? null;
}

/** A character's voice as a read is judged against it (A53): its hosted voice and its active voice sample. */
export function speakerVoice(store: Store, character: CharacterItem): SpeakerVoice {
  const { hosted, sample } = ownVoice(store, character);
  return { hosted: hosted ? { provider: hosted.provider, id: hosted.id, label: hosted.label } : null, sampleAssetId: sample?.id ?? null };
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
  const item = speaker ? store.library.get(speaker.id) : undefined;
  return {
    index: beat.index,
    spokenLine: beat.spokenLine,
    speaker: speaker ? { ...speaker, ...(item?.kind === "character" ? { voice: speakerVoice(store, item) } : {}) } : null,
    // A b-roll or text-card beat's read is its off-screen voice-over (A55).
    ...(beat.type !== "talking" ? { voiceOver: { speakerNamed: beat.speakerId !== undefined } } : {}),
  };
}

/**
 * Why an episode's voice-over cannot stand for its beat now (A55): its line, its reader, or its
 * reader's voice changed since it was made, or (A58) it is not a generated read of the beat's line at
 * all; null while it matches. A beat whose cast the tools refuse says why.
 */
export function voiceOverProblem(store: Store, content: ContentPiece, beat: Beat, asset: Asset): string | null {
  const made = beatReadOf(store, asset);
  // A voice slot takes only a generated read of the beat's line (A58): no path puts an upload there.
  if (!made) return `This audio is not a read of beat ${beat.index}'s line. Make one with generate_voice_over and beatIndex ${beat.index}.`;
  if (made.beatIndex !== beat.index) return `This audio is beat ${made.beatIndex}'s voice-over, not beat ${beat.index}'s. Make one with generate_voice_over and beatIndex ${beat.index}.`;
  try {
    return beatReadProblem(made, beatNow(store, content.projectId, beat), characterName(store));
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * Why an episode's talking clip driven by audio cannot stand for its beat now (A53, A58), in words a
 * person can act on; null when it was made from the beat's approved read and that read still
 * matches the beat's line, speaker, and voice, and null for a clip driven by no audio (the video
 * model's own voice, on purpose or for a speaker with no voice: `fromRead` false in the view).
 * Whichever tool made the card, a clip whose job ran on audio is judged: audio that is no read of
 * the beat, or another beat's read, is a problem. When the approved read was deleted everywhere,
 * the clip is judged by that read's job record and stands while it matches.
 */
export function clipReadProblem(store: Store, content: ContentPiece, beat: Beat, clip: Asset): string | null {
  const readId = clipSoundId(store, clip);
  if (!readId) return null;
  const n = beat.index;
  const read = store.assets.get(readId);
  const made = read ? beatReadOf(store, read) : undefined;
  // Audio that is no read of this beat's line (A58: a card made outside generate_clip).
  const remake = `Make the clip again from the approved read (generate_clip with beatIndex ${n}).`;
  if (!made) return `Beat ${n}'s clip was made from audio (${readId}) that is not a read of beat ${n}'s line, so its sound is not beat ${n}'s approved read. ${remake}`;
  if (made.beatIndex !== n) return `Beat ${n}'s clip was made from beat ${made.beatIndex}'s read (${readId}), not from a read of beat ${n}'s line, so its sound is not beat ${n}'s approved read. ${remake}`;
  // A read that no longer matches the beat says why first (its line, speaker, or voice changed).
  let problem: string | null;
  try {
    problem = beatReadProblem(made, beatNow(store, content.projectId, beat), characterName(store));
  } catch (error) {
    problem = error instanceof Error ? error.message : String(error);
  }
  if (problem) return `Beat ${n}'s clip was made from a read that no longer matches the beat. ${problem} Then make the clip again from the new read (generate_clip with beatIndex ${n}).`;
  const shot = content.shots.find((entry) => entry.beatIndex === n);
  const approvedId = shot?.voice.state === "approved" ? shot.voice.assetId : null;
  if (readId === approvedId) return null;
  // The approved read deleted everywhere (A58): its job still says it matched, so the clip stands
  // until another read is approved.
  if (!approvedId && shot && deletedRead(store, shot, readId)) return null;
  return approvedId
    ? `Beat ${n}'s clip was made from another read (${readId}), not from beat ${n}'s approved read (${approvedId}), so its sound is not the approved read. Make the clip again from the approved read (generate_clip with beatIndex ${n}), or approve that other read again (restore it first if it was archived).`
    : `Beat ${n}'s clip was made from a read (${readId}) that is not approved for beat ${n} now, so its sound is not an approved read. Approve that read again (restore it first if it was archived), or make and approve a new read (generate_voice_over with beatIndex ${n}), then make the clip again from it (generate_clip with beatIndex ${n}).`;
}

/** Whether an asset was this shot's read and was deleted everywhere while approved (the shot names it broken). */
function deletedRead(store: Store, shot: ContentPiece["shots"][number], assetId: string): boolean {
  const asset = store.assets.get(assetId);
  return shot.brokenAssetIds.includes(assetId) && asset?.state.state === "deleted" && asset.kind === "audio";
}

/** The read deleted everywhere while it was this beat's approved read, when no read is approved now; null otherwise. */
function deletedReadId(store: Store, shot: ContentPiece["shots"][number]): string | null {
  if (shot.voice.state === "approved") return null;
  return shot.brokenAssetIds.find((id) => deletedRead(store, shot, id) && beatReadOf(store, store.assets.get(id)!)?.beatIndex === shot.beatIndex) ?? null;
}

/**
 * Refuses an episode's export while a talking beat's approved clip was made from a read that is not
 * the beat's approved, matching read (A53), or while a b-roll or text-card beat's approved voice-over
 * no longer matches its line, its reader, or its reader's voice (A55), naming the beat and the way
 * out. A clip driven by no audio (the video model's own voice) passes. Every other piece passes.
 */
export function assertEpisodeClipsFollowReads(store: Store, content: ContentPiece, script: Script): void {
  if (content.type !== "episode") return;
  for (const shot of content.shots) {
    const beat = script.beats[shot.beatIndex - 1];
    if (isEpisodeVoiceOver(content, beat) && shot.voice.state === "approved") {
      const voiceOver = store.assets.get(shot.voice.assetId);
      const problem = voiceOver ? voiceOverProblem(store, content, beat, voiceOver) : null;
      if (problem) fail("conflict", `The episode cannot be exported yet. ${problem}`);
      continue;
    }
    if (beat && !isEpisodeTalking(content, beat) && shot.clip.state === "approved") {
      const offScreen = store.assets.get(shot.clip.assetId);
      const problem = offScreen ? offScreenClipProblem(store, content, beat, offScreen) : null;
      if (problem) fail("conflict", `The episode cannot be exported yet. ${problem}`);
    }
    if (!isEpisodeTalking(content, beat) || shot.clip.state !== "approved") continue;
    const clip = store.assets.get(shot.clip.assetId);
    const problem = clip ? clipReadProblem(store, content, beat, clip) : null;
    if (problem) fail("conflict", `The episode cannot be exported yet. ${problem}`);
  }
  // The last step fails closed (A61): every approved still, clip, and voice is run over the list
  // from its job record, whatever wrote the slot, after the sentences above have had their say.
  for (const shot of content.shots) {
    const beat = script.beats[shot.beatIndex - 1];
    if (!beat) continue;
    for (const slot of ["still", "clip", "voice"] as const) {
      const problem = approvedSlotProblem(store, content, shot, beat, slot);
      if (problem) fail("conflict", `The episode cannot be exported yet. ${problem}`);
    }
  }
}

/** The list's problem with one approved slot of an episode's shot (A61), or null. */
function approvedSlotProblem(store: Store, content: ContentPiece, shot: ContentPiece["shots"][number], beat: Beat, slot: "still" | "clip" | "voice"): string | null {
  const state = shot[slot];
  if (state.state !== "approved") return null;
  const asset = store.assets.get(state.assetId);
  return asset ? episodeApprovedSlotProblem(store, content, beat, slot, asset) : null;
}

/**
 * How many of an episode's approved clips and approved voice-overs are out of date now (A58): what
 * the export refuses (`assertEpisodeClipsFollowReads`), counted for the episode list. Since A61 an
 * approved clip or voice-over the list does not take counts too, on any beat; a still is refused at
 * the export only.
 */
export function episodeOutOfDate(store: Store, content: ContentPiece, script: Script | undefined): { clipsOutOfDate: number; voiceOversOutOfDate: number } {
  let clipsOutOfDate = 0;
  let voiceOversOutOfDate = 0;
  if (content.type !== "episode" || !script) return { clipsOutOfDate, voiceOversOutOfDate };
  for (const shot of content.shots) {
    const beat = script.beats[shot.beatIndex - 1];
    if (isEpisodeVoiceOver(content, beat) && shot.voice.state === "approved") {
      const asset = store.assets.get(shot.voice.assetId);
      if (asset && (voiceOverProblem(store, content, beat, asset) ?? approvedSlotProblem(store, content, shot, beat, "voice"))) voiceOversOutOfDate += 1;
    }
    if (beat && shot.clip.state === "approved") {
      const asset = store.assets.get(shot.clip.assetId);
      const judged = asset && isEpisodeTalking(content, beat) ? clipReadProblem(store, content, beat, asset) : asset ? offScreenClipProblem(store, content, beat, asset) : null;
      if (asset && (judged ?? approvedSlotProblem(store, content, shot, beat, "clip"))) clipsOutOfDate += 1;
    }
  }
  return { clipsOutOfDate, voiceOversOutOfDate };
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
export function assertBeatCardMatches(store: Store, proposal: Pick<GenerationProposal, "target" | "spec" | "references" | "capability" | "slots" | "prompt" | "promptEdited">): void {
  const { target, spec } = proposal;
  if (target?.kind !== "shot") return;
  const content = store.content.get(target.contentId);
  if (!content || content.type !== "episode") return;
  const script = pieceScript(store, content);
  const beat = script.beats[target.beatIndex - 1];
  if (!beat) return;
  const referenced = proposal.references.map((reference) => store.assets.get(reference.assetId));
  const audio = referenced.find((asset) => asset?.kind === "audio");
  assertEpisodeSlotDoor(content, beat, { slot: target.slot, capability: proposal.capability, specKind: spec?.kind, inputs: referenced.map((asset) => (asset ? inputKindOf(asset) : "other")), hostedVoice: inputVoiceId(proposal.slots) !== undefined });
  if (!spec) return;
  const n = beat.index;
  // A read card for a beat that has no line now (A60): its result could never be approved.
  if (spec.kind === "speech" && target.slot === "voice" && !beat.spokenLine.trim()) {
    // An off-screen beat's line is read as a voice-over, and its card says so (A61).
    const what = isEpisodeTalking(content, beat) ? "read" : "voice-over";
    fail("conflict", `This ${what} card for beat ${n} was made for a line beat ${n} no longer has. Add a line to beat ${n} in the script, then propose the ${what} again (generate_voice_over with beatIndex ${n}); nothing was spent on this card.`);
  }
  // A clip card made for the beat as it was (A60): another beat type, or a still that is not approved now.
  if (spec.kind === "clip" && target.slot === "clip") {
    if (spec.beat.type !== beat.type) {
      fail("conflict", `This clip card for beat ${n} was made for ${typeWords(spec.beat.type)}, and beat ${n} is now ${typeWords(beat.type)}. Propose the clip again (generate_clip with beatIndex ${n}); nothing was spent on this card.`);
    }
    const shot = content.shots.find((entry) => entry.beatIndex === n);
    const start = proposal.references.find((reference) => reference.role === "image1" || reference.role === "first");
    if (start && (shot?.still.state !== "approved" || shot.still.assetId !== start.assetId)) {
      fail("conflict", `This clip card for beat ${n} was made from a still that is not beat ${n}'s approved still now. Propose the clip again from the approved still (generate_clip with beatIndex ${n}); nothing was spent on this card.`);
    }
  }
  // A read says its beat's line as the script has it (A58): a read card's text edited into other
  // words would be judged as the line while it says something else.
  if (spec.kind === "speech" && target.slot === "voice" && proposal.promptEdited && words(proposal.prompt) !== words(spec.line)) {
    fail("invalid", `A read of beat ${beat.index} says its line as the script has it, so its card's words cannot be edited. Change the line in the script (save_script), then propose the read again (generate_voice_over with beatIndex ${beat.index}); nothing was spent on this card.`);
  }
  // The voice the card will run in: its own voice id or sample, whatever its spec says (A58).
  const voice = spec.kind === "speech" ? cardVoice(store, proposal, spec.voice) : undefined;
  // A voice-over card for a b-roll or text-card beat made for its line, reader, or voice as they were (A55).
  if (isEpisodeVoiceOver(content, beat) && spec.kind === "speech" && target.slot === "voice") {
    const stale = staleBeatCardMessage("voice-over", { line: spec.line, ...(spec.speakerId ? { speakerId: spec.speakerId } : {}), ...(voice ? { voice } : {}) }, beatNow(store, content.projectId, beat), characterName(store));
    if (stale) fail("conflict", stale);
    return;
  }
  if (beat.type !== "talking") return;
  const now = beatNow(store, content.projectId, beat);
  const nameOf = characterName(store);
  if (spec.kind === "speech" && target.slot === "voice") {
    const stale = staleBeatCardMessage("read", { line: spec.line, ...(spec.speakerId ? { speakerId: spec.speakerId } : {}), ...(voice ? { voice } : {}) }, now, nameOf);
    if (stale) fail("conflict", stale);
    return;
  }
  if (spec.kind === "clip" && target.slot === "clip") {
    const stale = staleBeatCardMessage("clip", { line: spec.beat.spokenLine, ...(spec.beat.speakerId ? { speakerId: spec.beat.speakerId } : {}) }, now, nameOf);
    if (stale) fail("conflict", stale);
    // The audio it runs on, whatever its role (A58).
    if (audio) {
      // A clip card made from a read that is no longer the beat's approved read (A53).
      const shot = content.shots.find((entry) => entry.beatIndex === beat.index);
      const approvedId = shot?.voice.state === "approved" ? shot.voice.assetId : null;
      if (beatReadOf(store, audio) && approvedId !== audio.id) {
        fail("conflict", `This clip card for beat ${beat.index} was made from a read (${audio.id}) that is not beat ${beat.index}'s approved read now. Propose the clip again (generate_clip with beatIndex ${beat.index}); nothing was spent on this card.`);
      }
      assertBeatReadMatches(store, content, beat, audio);
    }
  }
}

/**
 * The tools made for an episode's sound are the only way into its slots (A58): a beat's `voice` slot
 * takes only a read card (`generate_voice_over`, spec kind speech), and a talking beat's `clip` slot
 * takes a card driven by audio only from `generate_clip` (spec kind clip). A b-roll or text-card
 * beat's `clip` slot takes no card driven by audio at all (A59): its sound is the clip's own, with a
 * line read as a voice-over mixed in at export, and `generate_clip` never makes one there. A clip in
 * the video model's own voice (no audio) still goes in from any card. Checked when a card is built (every
 * proposal goes through `buildProposal`: propose_candidates, regenerate_with, refine_still, the
 * card's recipe selector, plugin tools) and again at submit (a card built elsewhere, or edited).
 */
export function assertEpisodeSlotDoor(content: Pick<ContentPiece, "type">, beat: Beat, card: { slot: string; capability: Capability; specKind: string | undefined; inputs: readonly InputKind[]; hostedVoice?: boolean }): void {
  if (content.type !== "episode") return;
  const n = beat.index;
  const drivenByAudio = card.inputs.includes("audio");
  if (card.slot === "voice" && card.specKind !== "speech") {
    fail("invalid", `A voice for beat ${n} of an episode is made only from its line in its speaker's voice. Use generate_voice_over with beatIndex ${n} instead.`);
  }
  const audio = card.capability === "speech_to_video" || drivenByAudio;
  if (card.slot === "clip" && beat.type === "talking" && card.specKind !== "clip" && audio) {
    fail("invalid", `A talking clip for beat ${n} of an episode is made only from the beat's approved read. Use generate_clip with beatIndex ${n} instead.`);
  }
  if (card.slot === "clip" && beat.type !== "talking" && audio) {
    fail("invalid", `Beat ${n} of an episode is ${offScreenKind(beat)}, so its clip is made from its still and never driven by audio: its sound is the clip's own, with a line read as a voice-over mixed in at export. Use generate_clip with beatIndex ${n} instead.`);
  }
  // The door turned around (A60): after the sentences above, anything the list does not take.
  if (card.slot !== "still" && card.slot !== "clip" && card.slot !== "voice") return;
  const problem = episodeSlotCardProblem(episodeSlotOf(card.slot, beat.type), beat, { capability: card.capability, specKind: card.specKind, inputs: card.inputs, hostedVoice: card.hostedVoice === true });
  if (problem) fail("invalid", problem);
}

/** What an asset is as an input: an image (a still or a sheet), audio, a video, or anything else. */
export function inputKindOf(asset: Pick<Asset, "kind">): InputKind {
  if (asset.kind === "image" || asset.kind === "sheet") return "image";
  if (asset.kind === "audio" || asset.kind === "video") return asset.kind;
  return "other";
}

/**
 * How a candidate was made, from its job record (A60): a chained recording's capability, spec, and
 * inputs with its voice recording, else its job's. Null for an asset with no job record (an upload,
 * an import, a copy) or whose job is gone.
 */
export function madeWithOf(store: Store, asset: Asset): MadeWith | null {
  if (asset.provenance.source !== "generated") return null;
  const job = store.jobs.get(asset.provenance.jobId);
  if (!job) return null;
  const kind = (id: string): InputKind => {
    const found = store.assets.get(id);
    return found ? inputKindOf(found) : "other";
  };
  const chain = store.chains.forJob(job)?.chain;
  if (chain) {
    const ids = [...new Set([...chain.inputs.map((input) => input.assetId), ...(chain.spine ? [chain.spine.assetId] : [])])];
    return { capability: chain.recipe.capability, specKind: chain.spec.kind, inputs: ids.map(kind) };
  }
  return { capability: job.capability, specKind: job.request.spec?.kind, inputs: job.request.inputs.map((input) => kind(input.assetId)), hostedVoice: inputVoiceId(job.request.input.slots) !== undefined };
}

/** Why a candidate cannot be approved into an episode's slot, judged from its job record (A60); null when the list takes it, and for every other piece. */
export function episodeCandidateProblem(store: Store, content: Pick<ContentPiece, "type">, beat: Beat, slot: "still" | "clip" | "voice", asset: Asset): string | null {
  if (content.type !== "episode") return null;
  return episodeSlotCandidateProblem(episodeSlotOf(slot, beat.type), beat, madeWithOf(store, asset));
}

/**
 * Why an approved slot of an episode cannot stay (A61): the list run over its job record, for a slot
 * already approved (written past `approve`). Used by the export and the view; null when the list
 * takes it, and for every other piece.
 */
export function episodeApprovedSlotProblem(store: Store, content: Pick<ContentPiece, "type">, beat: Beat, slot: "still" | "clip" | "voice", asset: Asset): string | null {
  if (content.type !== "episode") return null;
  return episodeSlotApprovedProblem(episodeSlotOf(slot, beat.type), beat, madeWithOf(store, asset));
}

/** A beat type in words: "a talking beat", "b-roll", "a text card". */
function typeWords(type: string): string {
  if (type === "talking") return "a talking beat";
  return type === "broll" ? "b-roll" : "a text card";
}

/** An off-screen beat's kind in words: "b-roll" or "a text card". */
function offScreenKind(beat: Pick<Beat, "type">): string {
  return beat.type === "broll" ? "b-roll" : "a text card";
}

/**
 * Why an episode's b-roll or text-card clip cannot be approved (A59): its job was driven by audio (a
 * clip made while the beat was a talking beat, or a card from before the door), whose sound would
 * play in the export. Null for a clip driven by no audio and for every other beat and piece.
 */
export function offScreenClipProblem(store: Store, content: Pick<ContentPiece, "type">, beat: Beat, clip: Asset): string | null {
  if (content.type !== "episode" || beat.type === "talking") return null;
  const audioId = clipSoundId(store, clip);
  if (!audioId) return null;
  const n = beat.index;
  return `Beat ${n}'s clip was made from audio (${audioId}), and beat ${n} is ${offScreenKind(beat)}, so it cannot be approved: a b-roll or text-card beat's clip is made from its still, and its line is read as a voice-over mixed in at export. Make the clip again (generate_clip with beatIndex ${n}).`;
}

/** Text compared as words: trimmed, with runs of white space as one space. */
function words(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

/** The voice a read card runs in: the hosted voice its voice id names, or the sample it clones; its spec's voice when they agree. */
function cardVoice(store: Store, proposal: Pick<GenerationProposal, "references" | "slots">, specVoice: ReadVoice | undefined): ReadVoice | undefined {
  const hostedId = inputVoiceId(proposal.slots);
  const sample = proposal.references.find((reference) => reference.role === "voice" || store.assets.get(reference.assetId)?.kind === "audio");
  const ran: ReadVoice | undefined = hostedId
    ? { kind: "hosted", provider: specVoice?.kind === "hosted" && specVoice.id === hostedId ? specVoice.provider : voiceById(hostedId).provider, id: hostedId, label: specVoice?.kind === "hosted" && specVoice.id === hostedId ? specVoice.label : voiceById(hostedId).label }
    : sample
      ? { kind: "sample", assetId: sample.assetId }
      : undefined;
  return ran && !sameVoice(ran, specVoice) ? ran : (specVoice ?? ran);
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

/**
 * One talking beat of an episode as the project view shows it (A48), at
 * `get_project_state.summaries[].beatVoices[]` (episodes only, talking beats only, in beat order).
 */
/**
 * One read made for a beat (A51), at `beatVoices[].read.candidates[]`: every read in the beat's
 * `voice` slot (the approved one too), oldest first. `line` and `speaker` are what its job was made
 * for; `matches` is whether that is still the beat's line and speaker, and `problem` says what
 * changed when it is not.
 */
export const BeatReadCandidateSchema = z.object({
  assetId: IdSchema,
  line: z.string().nullable(),
  speaker: CastRefSchema.nullable(),
  /** The hosted voice it was read in; null for a cloned read. */
  voice: ProviderVoiceSchema.nullable(),
  /** The voice it was made in (A55): `hosted` (provider, id, label) or `sample` (the cloned sample's asset id); null when it cannot be told. */
  voiceMadeIn: ReadVoiceSchema.nullable(),
  /** The read's length in seconds (what a clip made from it runs); null when unknown. */
  seconds: z.number().nonnegative().nullable(),
  matches: z.boolean(),
  problem: z.string().nullable(),
});
export type BeatReadCandidate = z.infer<typeof BeatReadCandidateSchema>;

/**
 * One clip made for a beat (A51), at `beatVoices[].clip.candidates[]`: every clip in the beat's
 * `clip` slot (the approved one too), oldest first. `fromRead` is whether it was driven by audio (a
 * read, or since A58 any audio its job ran on; that audio is its sound), `readAssetId` which audio, and `readMatches` whether that read still
 * matches the beat's line and speaker (null for a clip not made from a read). `problem` says what
 * changed when it does not.
 */
export const BeatClipCandidateSchema = z.object({
  assetId: IdSchema,
  fromRead: z.boolean(),
  readAssetId: IdSchema.nullable(),
  readMatches: z.boolean().nullable(),
  /** The clip's length in seconds; null when unknown. */
  seconds: z.number().nonnegative().nullable(),
  problem: z.string().nullable(),
});
export type BeatClipCandidate = z.infer<typeof BeatClipCandidateSchema>;

export const BeatVoiceViewSchema = z.object({
  beatIndex: z.number().int().positive(),
  /** The beat's planned length in its script version, in seconds (A51). */
  plannedSeconds: z.number().nonnegative(),
  /** The approved read's length in seconds, which the clip made from it runs (A51); null without an approved read. */
  readSeconds: z.number().nonnegative().nullable(),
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
    /**
     * The recipe `generate_voice_over` would read with, with no recipe named (A51): the project's
     * preference, the hosted-voice recipe, the Settings default, or the one that clones the sample;
     * null when it would be refused (`unavailable`) or there is no voice (`none`).
     */
    recipeId: z.string().nullable(),
    recipeTitle: z.string().nullable(),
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
    /** The voice the shown read was made in (A55): `hosted` or `sample`; null when it cannot be told or there is none. */
    voiceMadeIn: ReadVoiceSchema.nullable(),
    speaker: CastRefSchema.nullable(),
    /**
     * The read that was approved for this beat and then deleted everywhere (A58), while no read is
     * approved now; null otherwise. A clip made from it stands while that read's job still matches the
     * beat (its line, speaker, and voice), and is flagged once another read is approved.
     */
    deletedAssetId: IdSchema.nullable(),
    /** Every read in the slot with what it was made for (A51). */
    candidates: z.array(BeatReadCandidateSchema),
  }),
  /**
   * The beat's clip: its slot state and, when approved, whether it was driven by audio (`fromRead`:
   * a read, or any audio its job ran on, A58; that audio is its sound), from which audio
   * (`readAssetId`), the hosted voice that read was made in (null for a cloned read),
   * and whose read it was. A clip not made from a read carries the video model's own voice.
   */
  clip: z.object({
    state: z.enum(["empty", "open", "approved"]),
    assetId: IdSchema.nullable(),
    fromRead: z.boolean(),
    readAssetId: IdSchema.nullable(),
    readVoice: ProviderVoiceSchema.nullable(),
    readSpeaker: CastRefSchema.nullable(),
    /**
     * Why the approved clip made from a read cannot stand for the beat now (A53): it was made from a
     * read that is not the beat's approved read, or from one that no longer matches the beat's line,
     * speaker, or voice, or (A58) from audio that is not a read of the beat's line, whichever tool
     * proposed it. Null when it can, when no clip is approved, and for a clip driven by no audio
     * (`fromRead` false: the video model's own voice). The export refuses the episode while it is set.
     */
    problem: z.string().nullable(),
    /** Every clip in the slot with the read it was made from (A51). */
    candidates: z.array(BeatClipCandidateSchema),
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
    const voice: WouldRead = character ? await wouldRead(character) : { source: "none", hosted: null, sampleAssetId: null, recipeId: null, recipeTitle: null, note: castProblem };
    const slot = shot.voice;
    const shownId = slot.state === "approved" ? slot.assetId : slot.state === "open" ? slot.candidateIds[slot.candidateIds.length - 1] : undefined;
    const shown = shownId ? store.assets.get(shownId) : undefined;
    const said = shown ? beatReadOf(store, shown) : undefined;
    const judged = castProblem ?? (said && now ? beatReadProblem(said, now, nameOf) : shown && !said ? `This audio is not a read of beat ${beat.index}'s line.` : null);
    // The list's problem with an approved read (A61), so one written past `approve` shows as stale.
    const problem = judged ?? approvedSlotProblem(store, content, shot, beat, "voice");
    const state = slot.state === "empty" ? "none" : problem ? "stale" : slot.state === "approved" ? "approved" : "candidates";
    const readHosted = shown ? readVoiceIdOf(store, shown) : undefined;
    const clipAsset = shot.clip.state === "approved" ? store.assets.get(shot.clip.assetId) : undefined;
    const madeFrom = clipAsset ? clipSoundId(store, clipAsset) : null;
    const madeFromAsset = madeFrom ? store.assets.get(madeFrom) : undefined;
    const madeFromRead = madeFromAsset ? beatReadOf(store, madeFromAsset) : undefined;
    const madeFromVoice = madeFromAsset ? readVoiceIdOf(store, madeFromAsset) : undefined;
    const speakerOf = (id: string | undefined) => (id ? members.find(({ item }) => item.id === id)?.item : undefined);
    /** Why a read made for this beat no longer matches it now, or null. */
    const readProblem = (asset: Asset | undefined): string | null => {
      if (castProblem) return castProblem;
      const made = asset ? beatReadOf(store, asset) : undefined;
      if (!made) return `This audio is not a read of beat ${beat.index}'s line.`;
      return now ? beatReadProblem(made, now, nameOf) : null;
    };
    const slotIds = (state: { state: string; candidateIds?: readonly string[]; assetId?: string }) => {
      const ids = [...(state.candidateIds ?? [])];
      if (state.state === "approved" && state.assetId && !ids.includes(state.assetId)) ids.push(state.assetId);
      return ids;
    };
    const readCandidates: BeatReadCandidate[] = slotIds(slot).map((assetId) => {
      const asset = store.assets.get(assetId);
      const made = asset ? beatReadOf(store, asset) : undefined;
      const hostedId = asset ? readVoiceIdOf(store, asset) : undefined;
      const why = readProblem(asset);
      return {
        assetId,
        line: made?.line ?? null,
        speaker: ref(made?.speakerId),
        voice: hostedId ? voiceById(hostedId, speakerOf(made?.speakerId) ?? character ?? null) : null,
        voiceMadeIn: made?.voice ?? null,
        seconds: asset?.audio?.durationSeconds ?? null,
        matches: why === null,
        problem: why,
      };
    });
    const clipCandidates: BeatClipCandidate[] = slotIds(shot.clip).map((assetId) => {
      const asset = store.assets.get(assetId);
      const readId = asset ? clipSoundId(store, asset) : null;
      const why = asset && readId ? (castProblem ?? clipReadProblem(store, content, beat, asset)) : null;
      return {
        assetId,
        fromRead: readId !== null,
        readAssetId: readId,
        readMatches: readId ? why === null : null,
        seconds: asset?.video?.durationSeconds ?? null,
        problem: why,
      };
    });
    const approvedRead = slot.state === "approved" ? store.assets.get(slot.assetId) : undefined;
    views.push({
      beatIndex: beat.index,
      plannedSeconds: beat.durationSeconds,
      readSeconds: approvedRead?.audio?.durationSeconds ?? null,
      speaker: ref(speakerId),
      voice,
      read: {
        state,
        assetId: slot.state === "approved" ? slot.assetId : null,
        candidateIds: slot.state === "empty" ? [] : slot.candidateIds,
        problem: slot.state === "empty" ? null : problem,
        voice: readHosted ? voiceById(readHosted, speakerOf(said?.speakerId) ?? character ?? null) : null,
        voiceMadeIn: said?.voice ?? null,
        speaker: ref(said?.speakerId),
        deletedAssetId: deletedReadId(store, shot),
        candidates: readCandidates,
      },
      clip: {
        state: shot.clip.state,
        assetId: shot.clip.state === "approved" ? shot.clip.assetId : null,
        fromRead: madeFrom !== null,
        readAssetId: madeFrom,
        readVoice: madeFromVoice ? voiceById(madeFromVoice, speakerOf(madeFromRead?.speakerId) ?? null) : null,
        readSpeaker: ref(madeFromRead?.speakerId),
        // The list's problem too (A61), so a clip written past `approve` shows like a stale one.
        problem: clipAsset ? ((madeFrom ? (castProblem ?? clipReadProblem(store, content, beat, clipAsset)) : null) ?? approvedSlotProblem(store, content, shot, beat, "clip")) : null,
        candidates: clipCandidates,
      },
    });
  }
  return views;
}

/**
 * One voice-over made for an episode's b-roll or text-card beat (A55), at `voiceOvers[].candidates[]`:
 * every audio in the beat's `voice` slot (the approved one too), oldest first. `line` and `reader`
 * are what its job was made for, `voiceMadeIn` the voice; `matches` is whether that is still the
 * beat's line, reader, and the reader's voice, and `problem` says what changed when it is not.
 */
export const VoiceOverCandidateSchema = z.object({
  assetId: IdSchema,
  line: z.string().nullable(),
  reader: CastRefSchema.nullable(),
  voiceMadeIn: ReadVoiceSchema.nullable(),
  seconds: z.number().nonnegative().nullable(),
  matches: z.boolean(),
  problem: z.string().nullable(),
});
export type VoiceOverCandidate = z.infer<typeof VoiceOverCandidateSchema>;

/**
 * One b-roll or text-card beat of an episode with a line (A55), at
 * `get_project_state.summaries[].voiceOvers[]` (episodes only, in beat order; talking beats stay in
 * `beatVoices`). Its voice-over is read off screen in `reader`'s voice: the beat's speaker
 * (`readerNamed` true) or, when it names none, the project's first character (`readerNamed` false);
 * null when the project has no character to read it. `state` is the `voice` slot's: `none`,
 * `candidates`, `approved`, or `stale` (the approved voice-over, or with none approved the newest,
 * no longer matches; `problem` says why and the fix). `voiceLabel` and `voiceMadeIn` describe the
 * voice the shown voice-over (the approved one, else the newest) was made in.
 */
export const VoiceOverViewSchema = z.object({
  beatIndex: z.number().int().positive(),
  reader: CastRefSchema.nullable(),
  readerNamed: z.boolean(),
  state: z.enum(["none", "candidates", "approved", "stale"]),
  assetId: IdSchema.nullable(),
  candidateIds: z.array(IdSchema),
  /** The hosted voice's label ("Sarah"), or "Avery Lane's cloned voice" for a clone; null when it cannot be told or there is none. */
  voiceLabel: z.string().nullable(),
  voiceMadeIn: ReadVoiceSchema.nullable(),
  problem: z.string().nullable(),
  candidates: z.array(VoiceOverCandidateSchema),
});
export type VoiceOverView = z.infer<typeof VoiceOverViewSchema>;

/** Each b-roll or text-card beat of an episode with a line, with its reader and its voice-over (A55); empty for every other piece. */
export function voiceOverViews(store: Store, content: ContentPiece, script: Script | undefined): VoiceOverView[] {
  if (content.type !== "episode" || !script) return [];
  const nameOf = characterName(store);
  const ref = (id: string | undefined) => (id ? { characterId: id, name: nameOf(id) } : null);
  const views: VoiceOverView[] = [];
  for (const beat of script.beats) {
    if (!isEpisodeVoiceOver(content, beat)) continue;
    const shot = content.shots.find((entry) => entry.beatIndex === beat.index);
    if (!shot) continue;
    let reader: { id: string; name: string } | null = null;
    try {
      reader = beatNow(store, content.projectId, beat).speaker;
    } catch {
      reader = beat.speakerId ? { id: beat.speakerId, name: nameOf(beat.speakerId) } : null;
    }
    const slot = shot.voice;
    const ids = [...(slot.state === "empty" ? [] : slot.candidateIds)];
    if (slot.state === "approved" && !ids.includes(slot.assetId)) ids.push(slot.assetId);
    const candidates: VoiceOverCandidate[] = ids.map((assetId) => {
      const asset = store.assets.get(assetId);
      const made = asset ? beatReadOf(store, asset) : undefined;
      const listed = slot.state === "approved" && slot.assetId === assetId ? approvedSlotProblem(store, content, shot, beat, "voice") : null;
      const why = asset ? (voiceOverProblem(store, content, beat, asset) ?? listed) : null;
      return { assetId, line: made?.line ?? null, reader: ref(made?.speakerId), voiceMadeIn: made?.voice ?? null, seconds: asset?.audio?.durationSeconds ?? null, matches: why === null, problem: why };
    });
    const shownId = slot.state === "approved" ? slot.assetId : slot.state === "open" ? slot.candidateIds[slot.candidateIds.length - 1] : undefined;
    const shown = candidates.find((entry) => entry.assetId === shownId);
    const label = shown?.voiceMadeIn ? (shown.voiceMadeIn.kind === "hosted" ? shown.voiceMadeIn.label : `${shown.reader?.name ?? "the reader"}'s cloned voice`) : null;
    views.push({
      beatIndex: beat.index,
      reader: reader ? { characterId: reader.id, name: reader.name } : null,
      readerNamed: beat.speakerId !== undefined,
      state: slot.state === "empty" ? "none" : shown?.problem ? "stale" : slot.state === "approved" ? "approved" : "candidates",
      assetId: slot.state === "approved" ? slot.assetId : null,
      candidateIds: slot.state === "empty" ? [] : slot.candidateIds,
      voiceLabel: label,
      voiceMadeIn: shown?.voiceMadeIn ?? null,
      problem: shown?.problem ?? null,
      candidates,
    });
  }
  return views;
}

/**
 * An episode's length as planned and as made (A51, `madeLength`): a beat's approved clip counts its
 * own length, else an approved read that still matches the beat counts the read's (its clip will run
 * as long), else the planned seconds. A read that no longer matches, or a beat whose cast the tools
 * refuse, counts as planned.
 */
export function episodeLength(store: Store, content: ContentPiece, script: Script | undefined): MadeLength {
  if (!script) return madeLength(content, { beats: [] }, () => undefined);
  const nameOf = characterName(store);
  return madeLength(
    content,
    script,
    (assetId) => store.assets.get(assetId),
    (beatIndex) => {
      const beat = script.beats[beatIndex - 1];
      if (!isEpisodeTalking(content, beat)) return undefined;
      const read = approvedBeatRead(store, content, beatIndex);
      const said = read ? beatReadOf(store, read) : undefined;
      if (!read?.audio || !said) return undefined;
      try {
        return beatReadProblem(said, beatNow(store, content.projectId, beat), nameOf) ? undefined : read.audio.durationSeconds;
      } catch {
        return undefined;
      }
    },
  );
}
