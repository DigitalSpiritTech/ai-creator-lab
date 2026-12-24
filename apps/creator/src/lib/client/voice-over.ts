/**
 * An episode's off-screen voice-overs (D28, after A55): a b-roll or text-card beat with a line is
 * read off screen in its reader's voice, the beat's speaker or, when it names none, the project's
 * first character. The project view carries each one (`summaries[].voiceOvers`); everything here only
 * reads it and says it. A voice-over is out of date when its line, its reader, or its reader's voice
 * changed; the server refuses it at approval, and the export refuses the episode while an approved
 * one is out of date. The beat keeps its own voice-over controls (no step flow of its own).
 * @packageDocumentation
 */
import type { ProjectState } from "@/lib/client/types";
import { plain } from "@/lib/client/plain";

/** One b-roll or text-card beat of an episode with a line, as the project view carries it (A55). */
export type VoiceOver = NonNullable<ProjectState["summaries"][number]["voiceOvers"]>[number];

/** The episode's voice-overs, in beat order (empty for any other piece or a view without them). */
export function voiceOversOf(view: Pick<ProjectState, "summaries">, contentId: string): VoiceOver[] {
  return view.summaries.find((entry) => entry.contentId === contentId)?.voiceOvers ?? [];
}

/** The beat's voice-over entry, or null (not an episode's b-roll or text-card beat with a line). */
export function voiceOverOf(view: Pick<ProjectState, "summaries">, contentId: string, beatIndex: number): VoiceOver | null {
  return voiceOversOf(view, contentId).find((entry) => entry.beatIndex === beatIndex) ?? null;
}

/** Why a voice-over candidate is no longer the beat's, in the UI's words; null when it still matches or is not listed. */
export function voiceOverCandidateOutOfDate(entry: VoiceOver, assetId: string): string | null {
  const candidate = entry.candidates.find((item) => item.assetId === assetId);
  return candidate && !candidate.matches ? plain(candidate.problem ?? `This voice-over is not of beat ${entry.beatIndex}'s line as it is now.`) : null;
}

/** The server's sentence for an approved voice-over that is out of date (it blocks the export); null otherwise. */
export function approvedVoiceOverProblem(entry: VoiceOver): string | null {
  return entry.assetId ? voiceOverCandidateOutOfDate(entry, entry.assetId) : null;
}

/** The beats whose approved voice-over is out of date, in beat order. */
export function outOfDateVoiceOvers(entries: readonly VoiceOver[] | undefined): VoiceOver[] {
  return (entries ?? []).filter((entry) => approvedVoiceOverProblem(entry) !== null);
}

/** The words on an episode's voice-over beat. */
export const VOICE_OVER_COPY = {
  make: "Voice-over",
  another: "Another voice-over",
  again: "Make the voice-over again",
  outOfDate: "Voice-over out of date",
  noReader: (n: number) => `No character of the project can read beat ${n}'s voice-over now. Link a character on the Assets tab, then make the voice-over.`,
  openAssets: "Link a character on the Assets tab",
} as const;

/**
 * Who reads the beat's voice-over and in which voice: "Read off screen by Avery Lane (the beat's
 * speaker). The voice-over shown is in Sarah." or "… by Jonah Pike, the project's first character
 * (the beat names no speaker)."; the no-reader sentence when nobody can read it.
 */
export function voiceOverLine(entry: VoiceOver): string {
  if (!entry.reader) return VOICE_OVER_COPY.noReader(entry.beatIndex);
  const who = entry.readerNamed ? `${entry.reader.name} (the beat's speaker)` : `${entry.reader.name}, the project's first character (the beat names no speaker)`;
  // A clone made in place of a hosted voice says which (A58's `standsInFor`).
  const made = entry.voiceMadeIn;
  const label = made?.kind === "sample" && made.standsInFor ? `a clone of ${entry.reader.name}'s voice sample in place of ${made.standsInFor.label}` : entry.voiceLabel;
  const shown = label ? ` The ${entry.state === "approved" || (entry.state === "stale" && entry.assetId) ? "approved" : "newest"} voice-over is in ${label}.` : "";
  return `Read off screen by ${who}.${shown}`;
}

/** The voice-over button's label for the beat: make, another, or again when the one shown is out of date. */
export function voiceOverAction(entry: VoiceOver): string {
  if (entry.state === "stale") return VOICE_OVER_COPY.again;
  return entry.state === "none" ? VOICE_OVER_COPY.make : VOICE_OVER_COPY.another;
}

/** The beat's status in its row: an approved voice-over out of date is not done. */
export function voiceOverStatus(entry: VoiceOver, fallback: string): string {
  return approvedVoiceOverProblem(entry) ? VOICE_OVER_COPY.outOfDate : fallback;
}

/** "1 approved voice-over is out of date", or null. */
export function voiceOversOutOfDateText(entries: readonly VoiceOver[] | undefined): string | null {
  return voiceOversOutOfDateCount(outOfDateVoiceOvers(entries).length);
}

/** The same words from a count (the server's `episodes[].voiceOversOutOfDate`, A58). */
export function voiceOversOutOfDateCount(count: number): string | null {
  return count ? `${count} approved voice-over${count === 1 ? " is" : "s are"} out of date` : null;
}
