/**
 * The recording's read (A40): every line of a content piece, in beat order, read once in one voice,
 * so a recording made from it (A41) carries one voice from its first word to its last. The lines are
 * the ones a talking recording says (every beat with a spoken line, b-roll and text cards included:
 * their picture is cut over the recording later). Pure: which lines, the text a voice model reads,
 * and which beats changed since a read was made.
 * @packageDocumentation
 */
import type { Script } from "./script";
import type { SpokenLine } from "./shot-spec";

/** Every beat's spoken line in beat order, trimmed; beats without a line are left out. */
export function scriptReadLines(script: Pick<Script, "beats">): SpokenLine[] {
  return script.beats.filter((beat) => beat.spokenLine.trim()).map((beat) => ({ beatIndex: beat.index, text: beat.spokenLine.trim() }));
}

/** A line as one sentence: whitespace collapsed, and a period added when it ends without one. */
export function asSentence(line: string): string {
  const words = line.replace(/\s+/g, " ").trim();
  return /[.!?…]["')\]]*$/.test(words) ? words : `${words}.`;
}

/**
 * The text a voice model reads for the lines: each line its own sentence and its own paragraph, so
 * the voice pauses between lines and a recording can be cut in those pauses.
 */
export function readText(lines: readonly Pick<SpokenLine, "text">[]): string {
  return lines.map((line) => asSentence(line.text)).join("\n\n");
}

const normalized = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * The beats whose line differs between a read and the script now: a changed line, a line added, or
 * a line removed, by beat number, ascending. Empty when the read says exactly the script's lines.
 */
export function readMismatch(read: readonly SpokenLine[], script: readonly SpokenLine[]): number[] {
  const before = new Map(read.map((line) => [line.beatIndex, normalized(line.text)]));
  const now = new Map(script.map((line) => [line.beatIndex, normalized(line.text)]));
  const beats = new Set([...before.keys(), ...now.keys()]);
  return [...beats].filter((beat) => before.get(beat) !== now.get(beat)).sort((a, b) => a - b);
}

/** Beat numbers in words: "beat 2", "beats 2 and 4", "beats 1, 3, and 5". */
export function beatList(beats: readonly number[]): string {
  if (beats.length === 1) return `beat ${beats[0]}`;
  if (beats.length === 2) return `beats ${beats[0]} and ${beats[1]}`;
  return `beats ${beats.slice(0, -1).join(", ")}, and ${beats[beats.length - 1]}`;
}

/** Why a read cannot be used for the script now, in words a person can act on; null when it matches. */
export function staleReadMessage(read: readonly SpokenLine[], script: readonly SpokenLine[]): string | null {
  const changed = readMismatch(read, script);
  if (!changed.length) return null;
  return `The read says the lines as they were before ${beatList(changed)} changed, so it no longer matches the script. Make a new read (generate_voice_over with read true) and approve it.`;
}

/**
 * Why a talking recording cannot be approved for the script now, in the read's words (A45); null when
 * it says the script's lines as they are.
 */
export function staleRecordingMessage(recording: readonly SpokenLine[], script: readonly SpokenLine[]): string | null {
  const changed = readMismatch(recording, script);
  if (!changed.length) return null;
  return `The recording says the lines as they were before ${beatList(changed)} changed, so it no longer matches the script. Make a new recording (generate_take) and approve it.`;
}

/**
 * Why a read or recording card made for the lines as they were cannot be submitted now, in words a
 * person can act on; null when its lines still match the script (A44). Checked at submit, before
 * anything is reserved or sent.
 */
export function staleCardMessage(kind: "read" | "take", card: readonly SpokenLine[], script: readonly SpokenLine[]): string | null {
  const changed = readMismatch(card, script);
  if (!changed.length) return null;
  const what = kind === "read" ? "read" : "recording";
  const again = kind === "read" ? "Propose the read again (generate_voice_over with read true)" : "Propose the recording again (generate_take)";
  return `This ${what} card was made for the lines as they were before ${beatList(changed)} changed, so it no longer matches the script. ${again}; nothing was spent on this card.`;
}

/**
 * A talking beat's read in an episode (A48): the beat's line read once in its speaker's voice, which
 * the beat's clip then follows. What a read says (its line and, in an episode, its speaker) and the
 * beat as it is now decide whether the read can still be used.
 */
export interface BeatRead {
  beatIndex: number;
  line: string;
  /** The speaker it was read for; absent on a read made outside an episode. */
  speakerId?: string;
  /** The voice it was read in (A53); absent when not known, and then the voice is not judged. */
  voice?: ReadVoice;
}

/**
 * The voice a read was made in (A53): the speaker's hosted voice by provider and id (with its label,
 * for the sentences), or a clone of a voice sample by the sample's asset id.
 */
export type ReadVoice = { kind: "hosted"; provider: string; id: string; label: string } | { kind: "sample"; assetId: string; standsInFor?: HostedVoiceRef };

/** A hosted voice by provider and id, with its label for the sentences. */
export interface HostedVoiceRef {
  provider: string;
  id: string;
  label: string;
}

/** A speaker's own voice now: the hosted voice and the voice sample, either or both null. */
export interface SpeakerVoice {
  hosted: { provider: string; id: string; label: string } | null;
  sampleAssetId: string | null;
}

/**
 * The beat a read is compared with: its number, its line, and its speaker (resolved, by id and name,
 * with the speaker's voice when known). For an episode's b-roll or text-card beat with a line (A55),
 * `voiceOver` is set: the read is that beat's off-screen voice-over, its speaker is who reads it
 * (`speakerNamed` false when the beat names none and the project's first character reads it, or
 * null when the project has no character to read it), and the sentences say "voice-over".
 */
export interface BeatNow {
  index: number;
  spokenLine: string;
  speaker: { id: string; name: string; voice?: SpeakerVoice } | null;
  voiceOver?: { speakerNamed: boolean };
}

/**
 * Why a read made in `voice` is not in its speaker's voice now (A53, A58), as the middle of a sentence
 * ("Beat 1's read <what>, so ..."); null while it is. One character's sound is in one voice: the
 * hosted voice when the speaker has one, else the voice sample. A hosted read matches while the
 * speaker's hosted voice is the same provider and id, whether or not it can run here today. A clone
 * of the sample matches while the sample is the same asset and either the speaker has no hosted
 * voice, or the clone was made in place of the hosted voice the speaker has now (`standsInFor`: the
 * hosted voice could not run here, or a cloning recipe was picked). A clone made before a hosted
 * voice was set, or in place of another hosted voice, no longer matches.
 */
function voiceChange(voice: ReadVoice, name: string, now: SpeakerVoice): string | null {
  if (voice.kind === "hosted") {
    if (now.hosted && sameHosted(now.hosted, voice)) return null;
    return now.hosted ? `is in ${voice.label}, and ${name}'s voice is now ${now.hosted.label}` : `is in ${voice.label}, and ${name} no longer has a hosted voice`;
  }
  if (now.hosted && !(voice.standsInFor && sameHosted(now.hosted, voice.standsInFor))) {
    const inPlaceOf = voice.standsInFor ? ` in place of ${voice.standsInFor.label}` : "";
    return `was cloned from ${name}'s voice sample${inPlaceOf}, and ${name}'s voice is now ${now.hosted.label}`;
  }
  if (now.sampleAssetId === voice.assetId) return null;
  return now.sampleAssetId ? `was cloned from an earlier voice sample of ${name}'s, and ${name}'s voice sample has changed since` : `was cloned from a voice sample ${name} no longer has`;
}

function sameHosted(a: { provider: string; id: string }, b: { provider: string; id: string }): boolean {
  return a.provider === b.provider && a.id === b.id;
}

/** A read's voice in a few words, for a card's refusal: "Sarah", "a clone of Avery Lane's voice sample", or "Avery Lane's earlier voice sample". */
function voiceLabel(voice: ReadVoice, name: string, now: SpeakerVoice): string {
  if (voice.kind === "hosted") return voice.label;
  const clone = now.sampleAssetId === voice.assetId ? `a clone of ${name}'s voice sample` : `${name}'s earlier voice sample`;
  return voice.standsInFor ? `${clone} in place of ${voice.standsInFor.label}` : clone;
}

/** The speaker's voice now in a few words, for a card's refusal. */
function voiceNowLabel(now: SpeakerVoice, name: string): string {
  return now.hosted ? now.hosted.label : now.sampleAssetId ? `a clone of ${name}'s current voice sample` : "no voice";
}

/**
 * Why a beat's read cannot be used for the beat now, in words a person can act on; null when it says
 * the beat's line in its speaker's voice. `nameOf` names the speaker it was read for.
 */
export function beatReadProblem(read: BeatRead, beat: BeatNow, nameOf: (id: string) => string): string | null {
  const n = beat.index;
  const what = beat.voiceOver ? "voice-over" : "read";
  const again = beat.voiceOver ? `Make the voice-over again (generate_voice_over with beatIndex ${n}) and approve it.` : `Make a new read of beat ${n} (generate_voice_over with beatIndex ${n}) and approve it.`;
  if (normalized(read.line) !== normalized(beat.spokenLine)) {
    return `Beat ${n}'s ${what} says "${normalized(read.line)}", and its line is now "${normalized(beat.spokenLine)}", so the ${what} no longer matches the script. ${again}`;
  }
  // A voice-over whose reader is gone (the project links no character now, A55).
  if (beat.voiceOver && read.speakerId && !beat.speaker) {
    return `Beat ${n}'s voice-over is in ${nameOf(read.speakerId)}'s voice, and no character of the project reads beat ${n} now. Link a character (link_library_item), then make the voice-over again (generate_voice_over with beatIndex ${n}) and approve it.`;
  }
  if (read.speakerId && beat.speaker && read.speakerId !== beat.speaker.id) {
    if (beat.voiceOver && !beat.voiceOver.speakerNamed) {
      return `Beat ${n}'s voice-over is in ${nameOf(read.speakerId)}'s voice, and beat ${n} names no speaker, so it is now read by ${beat.speaker.name}, the project's first character. ${again}`;
    }
    return `Beat ${n}'s ${what} is in ${nameOf(read.speakerId)}'s voice, and beat ${n} is now spoken by ${beat.speaker.name}. ${again}`;
  }
  const changed = read.voice && beat.speaker?.voice ? voiceChange(read.voice, beat.speaker.name, beat.speaker.voice) : null;
  if (changed) return `Beat ${n}'s ${what} ${changed}, so the ${what} no longer matches ${beat.speaker!.name}'s voice. ${again}`;
  return null;
}

/**
 * Why a read card or clip card made for a beat as it was cannot be submitted now (A48, the beat-level
 * twin of `staleCardMessage`); null when the card's line and speaker are the beat's. Checked at
 * submit, before anything is reserved or sent.
 */
export function staleBeatCardMessage(kind: "read" | "clip" | "voice-over", card: { line: string; speakerId?: string; voice?: ReadVoice }, beat: BeatNow, nameOf: (id: string) => string): string | null {
  const what = kind;
  const again = kind === "clip" ? `Propose the clip again (generate_clip with beatIndex ${beat.index})` : `Propose the ${what} again (generate_voice_over with beatIndex ${beat.index})`;
  if (normalized(card.line) !== normalized(beat.spokenLine)) {
    return `This ${what} card for beat ${beat.index} was made for the line as it was before it changed, so it no longer matches the script. ${again}; nothing was spent on this card.`;
  }
  if (card.speakerId && beat.speaker && card.speakerId !== beat.speaker.id) {
    const now = beat.voiceOver && !beat.voiceOver.speakerNamed ? `names no speaker, so it is now read by ${beat.speaker.name}, the project's first character` : `is now spoken by ${beat.speaker.name}`;
    return `This ${what} card for beat ${beat.index} was made for ${nameOf(card.speakerId)}, and beat ${beat.index} ${now}. ${again}; nothing was spent on this card.`;
  }
  // A read card made in a voice the speaker no longer has (A53).
  if (card.voice && beat.speaker?.voice && voiceChange(card.voice, beat.speaker.name, beat.speaker.voice)) {
    const name = beat.speaker.name;
    return `This ${what} card for beat ${beat.index} was made in ${voiceLabel(card.voice, name, beat.speaker.voice)}, and ${name}'s voice is now ${voiceNowLabel(beat.speaker.voice, name)}. ${again}; nothing was spent on this card.`;
  }
  return null;
}
