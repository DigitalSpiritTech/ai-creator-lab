/**
 * A beat's named cast as the prompt renderers read it (Microdrama, C21 and C22): who is in frame,
 * where each stands, and who speaks on camera. Shared by the house, Gemini, GPT Image, and MiniMax H3
 * renderers.
 *
 * What the renderers key on: a spec's `cast`, which the tools set only when the beat names its cast
 * (`inFrame` or `speakerId`). Every talking beat of an episode names its speaker, and no Ad, Video,
 * or Short beat names a cast unless someone sets `inFrame` or `speakerId` on it through the tools
 * (only the Microdrama workspace and the drama director do). A spec without a cast never reaches
 * these helpers, so it renders byte for byte as before.
 *
 * When the cast shapes a prompt (a drama shot, never the creator talking into a phone):
 * - two people in frame: a scene between them. The cast's order is the order their reference images
 *   are sent and their place in the frame, left to right (`inFrame` order). On a talking beat the
 *   speaker talks to the other person, who listens with a closed mouth.
 * - one person in frame on a talking beat (a single, the shot or reverse shot of the speaker): the
 *   speaker looks just off camera at the person they are talking to, never into the lens; or, when
 *   the beat's visual asks for it (a confession to camera: "speaks straight into the camera", "looks
 *   into the lens", "to camera"), straight into the lens, in the same drama look.
 * - one person in frame on a b-roll or text card beat: a silent reaction (the line, if any, is a
 *   voice-over read off screen).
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

/** What the renderers need of the beat to decide the shot. */
export interface CastBeat {
  type: BeatType;
  visual: string;
}

/** Where each person in a two-shot stands, in cast order. */
export const SIDES = ["on the left", "on the right"] as const;

/**
 * A visual that asks for a look into the camera: "into the camera", "at the lens", "to camera",
 * "straight to the camera", or "addresses the viewer". Holding something up "to the camera" is not one.
 */
const TO_CAMERA = /\b(?:into|at)\s+(?:the\s+)?(?:camera|lens)\b|\b(?:straight|directly|right)\s+(?:in)?to\s+(?:the\s+)?(?:camera|lens)\b|\b(?:speaks?|speaking|talks?|talking|says?|confess(?:es|ing)?)\s+(?:straight\s+)?to[- ](?:the\s+)?camera\b|\bto[- ]camera\b|\b(?:address(?:es|ing)?)\s+the\s+(?:viewer|camera|audience)\b/i;

/** Whether a beat's visual asks for the person to look into the camera (a confession to camera). */
export function looksToCamera(visual: string): boolean {
  return TO_CAMERA.test(visual);
}

/** Whether a beat's cast changes the prompt: it names one (see the module notes); false means the single-person prompt. */
export function castShapesPrompt(cast: readonly CastRole[] | undefined): cast is readonly CastRole[] {
  return !!cast?.length;
}

/** Whether a single (one person talking) looks straight into the lens: its visual asks for it. */
export function singleToCamera(cast: readonly CastRole[], beat: CastBeat): boolean {
  return cast.length === 1 && onCameraSpeaker(cast, beat.type) === 0 && looksToCamera(beat.visual);
}

/** The cast member who speaks on camera: the speaker in frame on a talking beat; -1 when no one does. */
export function onCameraSpeaker(cast: readonly CastRole[], type: BeatType): number {
  return type === "talking" ? cast.findIndex((member) => member.speaks) : -1;
}

/** The other person in a two-shot. */
export function otherOf(index: number): number {
  return index === 0 ? 1 : 0;
}
