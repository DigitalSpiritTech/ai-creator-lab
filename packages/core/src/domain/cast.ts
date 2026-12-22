/**
 * A beat's cast (Microdrama, A47): who is in frame (`inFrame`, up to two linked Library characters)
 * and who speaks its line (`speakerId`). Both are optional on every beat; left out, a beat means what
 * it meant before casts existed: the project's first linked, unarchived character, in frame on a
 * talking beat and speaking every line.
 *
 * Where each rule lives:
 * - The beat schema (`./script`): at most two characters in frame, each named once.
 * - `checkScriptCast` (called by `save_script` and every script revision, with the project's links):
 *   every named character is a character linked to the project and not archived; in an episode, a
 *   talking beat names its speaker and that speaker is in frame (a b-roll or text card speaker reads
 *   the voice-over off screen).
 * - `resolveBeatCast` (called by the generation tools when they read a beat): the same linked and
 *   archived rules again, since a character can be archived or unlinked after the script was saved.
 *
 * Pure: the tools layer passes the project's linked characters and a Library lookup.
 * @packageDocumentation
 */
import type { ContentPieceType } from "./content";
import { fail } from "./failure";
import type { BeatType } from "./script";

/** A character linked to the project, in link order. */
export interface LinkedCharacter {
  id: string;
  name: string;
  archived: boolean;
}

/** What the Library says about an id a beat names that is not linked to the project. */
export type LibraryLookup = (id: string) => { name: string; kind: "character" | "product" | "set"; archived: boolean } | undefined;

/** The cast fields of a beat, with its number. */
export interface BeatCastFields {
  index: number;
  type: BeatType;
  inFrame?: readonly string[];
  speakerId?: string;
}

/** A character a beat resolves to: its id and name. */
export interface CastEntry {
  id: string;
  name: string;
}

/** A beat's cast as the tools read it: who is in frame, who speaks, and whether the beat named them. */
export interface BeatCast {
  inFrame: CastEntry[];
  speaker: CastEntry | null;
  /** True when the beat names its cast (inFrame or speakerId); false when it uses the default. */
  named: boolean;
}

/** Whether a beat names any of its cast. */
export function namesCast(beat: Pick<BeatCastFields, "inFrame" | "speakerId">): boolean {
  return beat.inFrame !== undefined || beat.speakerId !== undefined;
}

/** The project's first character: the first linked one that is not archived (what an unset beat means). */
export function firstCharacter(linked: readonly LinkedCharacter[]): LinkedCharacter | undefined {
  return linked.find((character) => !character.archived);
}

/** The ids a beat names, each once, in frame order then the speaker. */
export function namedIds(beat: Pick<BeatCastFields, "inFrame" | "speakerId">): string[] {
  return [...new Set([...(beat.inFrame ?? []), ...(beat.speakerId ? [beat.speakerId] : [])])];
}

function nameList(linked: readonly LinkedCharacter[]): string {
  const names = linked.filter((character) => !character.archived).map((character) => character.name);
  return names.length ? names.join(", ") : "none yet; link a character to this project first";
}

/**
 * The refusal for one id a beat names, or undefined when it is a linked, unarchived character. The
 * sentence names the beat and the character, and says what to do.
 */
export function castProblem(beatIndex: number, id: string, linked: readonly LinkedCharacter[], lookup?: LibraryLookup): string | undefined {
  const own = linked.find((character) => character.id === id);
  if (own) {
    return own.archived
      ? `Beat ${beatIndex} names ${own.name}, who is archived in the Library. Restore ${own.name} (archive_library_item with restore true), or take ${own.name} out of beat ${beatIndex}.`
      : undefined;
  }
  const item = lookup?.(id);
  if (!item) return `Beat ${beatIndex} names a character (${id}) that is not in the Library. Use a character linked to this project: ${nameList(linked)}.`;
  if (item.kind !== "character") return `Beat ${beatIndex} names ${item.name}, which is a ${item.kind}, not a character. Only characters go in inFrame and speakerId.`;
  return `Beat ${beatIndex} names ${item.name}, who is not linked to this project. Link ${item.name} first (link_library_item), or take ${item.name} out of beat ${beatIndex}.`;
}

/**
 * Checks a script's casts for the kind of piece it is for, refusing the first problem in beat order:
 * a named character that is not a linked, unarchived character of the project (every kind of
 * piece); and, in an episode, a talking beat without a speaker, or a talking beat whose speaker is
 * not in frame (in frame is `inFrame`, or the project's first character when the beat leaves it out). A script
 * whose beats name no cast is never refused here, so every script saved before casts passes.
 */
export function checkScriptCast(type: ContentPieceType, beats: readonly BeatCastFields[], linked: readonly LinkedCharacter[], lookup?: LibraryLookup): void {
  const first = firstCharacter(linked);
  for (const beat of beats) {
    for (const id of namedIds(beat)) {
      const problem = castProblem(beat.index, id, linked, lookup);
      if (problem) fail("invalid", problem);
    }
    if (type !== "episode") continue;
    if (beat.type === "talking" && !beat.speakerId) {
      fail("invalid", `Beat ${beat.index} is a talking beat with no speaker. In an episode every talking beat names who speaks: set its speakerId to one of the linked characters (${nameList(linked)}).`);
    }
    // A b-roll or text card line is a voice-over, read off screen, so only a talking beat's speaker
    // must be in frame.
    if (beat.type === "talking" && beat.speakerId) {
      const inFrame = beat.inFrame ?? (first ? [first.id] : []);
      if (!inFrame.includes(beat.speakerId)) {
        const speaker = linked.find((character) => character.id === beat.speakerId)!.name;
        const frame = beat.inFrame ? "" : ` (with no inFrame, the frame holds ${first?.name ?? "no one"} only)`;
        fail("invalid", `Beat ${beat.index}'s speaker, ${speaker}, is not in frame${frame}. Add ${speaker} to beat ${beat.index}'s inFrame, or make a character in frame the speaker.`);
      }
    }
  }
}

/**
 * A beat's cast as the generation tools use it, refusing (as `castProblem` words it) a named
 * character that is no longer a linked, unarchived character of the project. Each field the beat
 * leaves out means what it meant before casts existed: without `inFrame`, the frame holds the
 * project's first character on a talking beat (no one on b-roll or a text card); without
 * `speakerId`, the first character speaks. With `inFrame`, those characters are in frame on any
 * kind of beat.
 */
export function resolveBeatCast(beat: BeatCastFields, linked: readonly LinkedCharacter[], lookup?: LibraryLookup): BeatCast {
  for (const id of namedIds(beat)) {
    const problem = castProblem(beat.index, id, linked, lookup);
    if (problem) fail("invalid", problem);
  }
  const first = firstCharacter(linked);
  const entry = (id: string): CastEntry => ({ id, name: linked.find((character) => character.id === id)!.name });
  const defaultEntry = first ? { id: first.id, name: first.name } : null;
  const inFrame = beat.inFrame ? beat.inFrame.map(entry) : beat.type === "talking" && defaultEntry ? [defaultEntry] : [];
  const speaker = beat.speakerId ? entry(beat.speakerId) : defaultEntry;
  return { inFrame, speaker, named: namesCast(beat) };
}
