/**
 * A beat's named cast as the prompt renderers read it (Microdrama, C21): who is in frame, where each
 * stands, and who speaks on camera. Shared by the house, Gemini, GPT Image, and MiniMax H3 renderers.
 *
 * When the cast shapes a prompt:
 * - two people in frame: a scene between them. The cast's order is the order their reference images
 *   are sent and their place in the frame, left to right (`inFrame` order). On a talking beat the
 *   speaker talks to the other person, who listens with a closed mouth.
 * - one person in frame on a b-roll or text card beat: a silent reaction (the line, if any, is a
 *   voice-over read off screen).
 * - one person in frame on a talking beat (a shot or reverse shot of the speaker): the prompt is the
 *   single-person prompt every renderer already writes, from the spec's single-character fields,
 *   which hold that person; the supplied-speech wording pinned by C19 stays word for word.
 * A spec without a cast never reaches these helpers, so it renders byte for byte as before.
 *
 * Pure, and free of the template modules, so each of them can import it.
 * @packageDocumentation
 */
import type { BeatType } from "@creator-lab/core/domain/script";

/** What the renderers need of a cast member to place it: its name and whether it speaks the line. */
export interface CastRole {
  name: string;
  speaks?: boolean;
}

/** Where each person in a two-shot stands, in cast order. */
export const SIDES = ["on the left", "on the right"] as const;

/** Whether a beat's cast changes the prompt (see the module notes); false means the single-person prompt. */
export function castShapesPrompt(cast: readonly CastRole[] | undefined, type: BeatType): cast is readonly CastRole[] {
  if (!cast?.length) return false;
  return cast.length > 1 || type !== "talking";
}

/** The cast member who speaks on camera: the speaker in frame on a talking beat; -1 when no one does. */
export function onCameraSpeaker(cast: readonly CastRole[], type: BeatType): number {
  return type === "talking" ? cast.findIndex((member) => member.speaks) : -1;
}

/** The other person in a two-shot. */
export function otherOf(index: number): number {
  return index === 0 ? 1 : 0;
}
