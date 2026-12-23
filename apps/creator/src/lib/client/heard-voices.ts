/**
 * Which voices each character is heard in across an episode's approved sound (D30, after A58). The
 * server keeps one character to one voice by judging every read against the voice they have now, but
 * leaves one corner open on purpose: a read cloned from the voice sample as a stand-in for the hosted
 * voice, and a read in that hosted voice, both match. The export runs either way; the Export tab says
 * so before the button. Everything here reads the project view (`beatVoices[].read.voiceMadeIn`,
 * `beatVoices[].clip.fromRead`, `voiceOvers[].voiceMadeIn`) and decides nothing for the server.
 * @packageDocumentation
 */
import type { BeatVoice } from "@/lib/client/beat-voice";
import type { VoiceOver } from "@/lib/client/voice-over";

type MadeIn = NonNullable<BeatVoice["read"]["voiceMadeIn"]>;

/** One voice a character is heard in, and the beats it is heard on (in order). */
export interface HeardVoice {
  key: string;
  label: string;
  beats: number[];
}

/** One character heard in more than one voice. */
export interface MixedVoices {
  characterId: string;
  name: string;
  voices: HeardVoice[];
}

const OWN_VOICE = "own";

/**
 * The sound a voice is: a hosted voice by provider and id, a clone by its sample (D31). Clones of one
 * sample are one sound whether or not they stood in for a hosted voice, as the assistant groups them.
 */
function voiceKey(voice: MadeIn): string {
  return voice.kind === "hosted" ? `hosted:${voice.provider}:${voice.id}` : `sample:${voice.assetId}`;
}

/** What a clone stood in for, as a key ("" for a plain clone); a hosted voice has none. */
function standsInKey(voice: MadeIn): string {
  return voice.kind === "sample" && voice.standsInFor ? `${voice.standsInFor.provider}:${voice.standsInFor.id}` : "";
}

/**
 * A group's label: the hosted voice's name, or "a clone of Avery Lane's voice sample", with "in place
 * of Sarah" only when every clone in the group stood in for that same hosted voice.
 */
function groupLabel(voices: readonly MadeIn[], name: string): string {
  const first = voices[0];
  if (first.kind === "hosted") return first.label;
  const standsIn = new Set(voices.map(standsInKey));
  const one = standsIn.size === 1 && first.standsInFor ? first.standsInFor : null;
  return one ? `a clone of ${name}'s voice sample in place of ${one.label}` : `a clone of ${name}'s voice sample`;
}

/**
 * The characters heard in more than one voice in the episode's approved, matching sound: a talking
 * beat's approved read (or, when its approved clip was made on purpose in the video model's own
 * voice, that voice: the view says so with `clip.fromRead` false for a speaker who has a voice), and
 * an off-screen beat's approved voice-over. Out-of-date items are left out: they block the export
 * and are named on their own.
 */
export function mixedVoices(beats: readonly BeatVoice[] | undefined, voiceOvers: readonly VoiceOver[] | undefined): MixedVoices[] {
  type Group = HeardVoice & { made: MadeIn[] };
  const people = new Map<string, { name: string; voices: Map<string, Group> }>();
  const hear = (characterId: string, name: string, key: string, made: MadeIn | null, beatIndex: number) => {
    const person = people.get(characterId) ?? { name, voices: new Map<string, Group>() };
    people.set(characterId, person);
    const voice = person.voices.get(key) ?? { key, label: "", beats: [], made: [] };
    person.voices.set(key, voice);
    voice.beats.push(beatIndex);
    if (made) voice.made.push(made);
  };
  for (const beat of beats ?? []) {
    const speaker = beat.read.speaker ?? beat.speaker;
    if (!speaker?.characterId) continue;
    const ownOnPurpose = beat.clip.state === "approved" && !beat.clip.fromRead && !beat.clip.problem && beat.voice.source !== "none";
    if (ownOnPurpose) {
      hear(speaker.characterId, speaker.name, OWN_VOICE, null, beat.beatIndex);
      continue;
    }
    if (beat.read.state !== "approved" || !beat.read.voiceMadeIn) continue;
    hear(speaker.characterId, speaker.name, voiceKey(beat.read.voiceMadeIn), beat.read.voiceMadeIn, beat.beatIndex);
  }
  for (const entry of voiceOvers ?? []) {
    if (entry.state !== "approved" || !entry.voiceMadeIn) continue;
    const made = entry.candidates.find((candidate) => candidate.assetId === entry.assetId);
    const reader = made?.reader ?? (entry.reader ? { characterId: entry.reader.characterId, name: entry.reader.name } : null);
    if (!reader?.characterId) continue;
    hear(reader.characterId, reader.name, voiceKey(entry.voiceMadeIn), entry.voiceMadeIn, entry.beatIndex);
  }
  const mixed: MixedVoices[] = [];
  for (const [characterId, person] of people) {
    if (person.voices.size < 2) continue;
    const voices = [...person.voices.values()]
      .map(({ made, ...voice }) => ({ ...voice, label: voice.key === OWN_VOICE ? "the video model's own voice" : groupLabel(made, person.name), beats: [...voice.beats].sort((a, b) => a - b) }))
      .sort((a, b) => a.beats[0] - b.beats[0]);
    mixed.push({ characterId, name: person.name, voices });
  }
  return mixed.sort((a, b) => a.voices[0].beats[0] - b.voices[0].beats[0]);
}

const COUNT_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];

function beatList(beats: readonly number[]): string {
  const names = beats.map(String);
  const joined = names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
  return `${beats.length === 1 ? "beat" : "beats"} ${joined}`;
}

/**
 * The warning before the Export button, one sentence per character: "Avery Lane is heard in two
 * voices in this episode (Sarah on beat 1; a clone of Avery Lane's voice sample in place of Sarah on
 * beat 3), and the export will still run."
 */
export function mixedVoiceSentence(entry: MixedVoices): string {
  const count = COUNT_WORDS[entry.voices.length] ?? String(entry.voices.length);
  const parts = entry.voices.map((voice) => `${voice.label} on ${beatList(voice.beats)}`).join("; ");
  return `${entry.name} is heard in ${count} voices in this episode (${parts}), and the export will still run.`;
}
