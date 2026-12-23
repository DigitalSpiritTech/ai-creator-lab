/**
 * What an episode's slots take (A60): a list, not a list of refusals. Each slot of an episode's shot
 * takes only what the app's own tools make for it; every other card or candidate is refused. The
 * list is written from the tools: `compose_still` and `refine_still` (a still from text or images),
 * `generate_clip` (a clip from the still, from the still and an ending frame, or on a talking beat
 * from its approved read, chained or not), `generate_voice_over` (a read or an off-screen voice-over
 * from text, in a hosted voice or cloned from one voice sample), `regenerate_with` and the card's
 * recipe selector on each of those, and the free `propose_candidates` cards an episode may take (a
 * still from text or images; a clip from images with no audio, on any beat). A video is never an
 * input to an episode's slot: nothing the app makes for an episode takes one.
 * @packageDocumentation
 */
import type { Capability } from "./capability";

/** Which slot of an episode's shot: its still, a talking beat's clip, a b-roll or text-card beat's clip, or its voice (a read or a voice-over). */
export type EpisodeSlot = "still" | "talking_clip" | "off_screen_clip" | "voice";

/** What an input of a card or a job is: an image (a still, a sheet), audio, a video, or anything else. */
export type InputKind = "image" | "audio" | "video" | "other";

/**
 * How a card or a job makes its result: its capability, its shot spec's kind, the kinds of its
 * inputs, and (A61) whether it names a hosted voice by id (`slots.voiceId`).
 */
export interface MadeWith {
  capability: Capability;
  specKind: string | undefined;
  inputs: readonly InputKind[];
  hostedVoice?: boolean;
}

/** One accepted way into a slot: a capability, the spec kinds it needs (any when absent), and how many inputs of each kind. */
export interface EpisodeSlotRule {
  slot: EpisodeSlot;
  capability: Capability;
  specKinds?: readonly string[];
  /** How many images, and how many audio inputs, as [least, most]; video and other inputs are never taken. */
  images: readonly [number, number];
  audio: readonly [number, number];
  /** Whether it reads in a hosted voice named by id (true), clones a sample (false), or either (absent). */
  hostedVoice?: boolean;
  /** The tools that make it, for the docs. */
  madeBy: string;
}

const ANY = 16;

/** The list (A60). */
export const EPISODE_SLOT_RULES: readonly EpisodeSlotRule[] = [
  { slot: "still", capability: "text_to_image", images: [0, ANY], audio: [0, 0], madeBy: "compose_still with no references, or a free still card" },
  { slot: "still", capability: "image_edit", images: [0, ANY], audio: [0, 0], madeBy: "compose_still from references, refine_still, or a free still card" },
  { slot: "talking_clip", capability: "image_to_video", images: [0, ANY], audio: [0, 0], madeBy: "generate_clip from the still (the video model's own voice), or a free clip card from images" },
  { slot: "talking_clip", capability: "first_last_to_video", images: [0, ANY], audio: [0, 0], madeBy: "generate_clip with mode first_last, or a free clip card from images" },
  { slot: "talking_clip", capability: "speech_to_video", specKinds: ["clip"], images: [0, ANY], audio: [1, 1], madeBy: "generate_clip from the beat's approved read (chained or not); the read is judged on its own" },
  { slot: "off_screen_clip", capability: "image_to_video", images: [0, ANY], audio: [0, 0], madeBy: "generate_clip from the still, or a free clip card from images" },
  { slot: "off_screen_clip", capability: "first_last_to_video", images: [0, ANY], audio: [0, 0], madeBy: "generate_clip with mode first_last, or a free clip card from images" },
  { slot: "voice", capability: "text_to_speech", specKinds: ["speech"], images: [0, 0], audio: [0, 0], hostedVoice: true, madeBy: "generate_voice_over in the speaker's hosted voice (its id, no audio)" },
  { slot: "voice", capability: "text_to_speech", specKinds: ["speech"], images: [0, 0], audio: [1, 1], hostedVoice: false, madeBy: "generate_voice_over cloned from the speaker's voice sample (exactly one audio; that it is the speaker's current sample is the voice rule's check)" },
];

/** Whether something made this way may go into this slot of an episode's shot. */
export function episodeSlotAccepts(slot: EpisodeSlot, made: MadeWith): boolean {
  const count = (kind: InputKind) => made.inputs.filter((input) => input === kind).length;
  if (count("video") > 0 || count("other") > 0) return false;
  return EPISODE_SLOT_RULES.some(
    (rule) =>
      rule.slot === slot &&
      rule.capability === made.capability &&
      (!rule.specKinds || (made.specKind !== undefined && rule.specKinds.includes(made.specKind))) &&
      count("image") >= rule.images[0] &&
      count("image") <= rule.images[1] &&
      count("audio") >= rule.audio[0] &&
      count("audio") <= rule.audio[1] &&
      (rule.hostedVoice === undefined || rule.hostedVoice === (made.hostedVoice === true)),
  );
}

const CAPABILITY_WORDS: Record<Capability, string> = {
  text_to_image: "text to image",
  image_edit: "an image edit",
  image_to_video: "image to video",
  first_last_to_video: "first and last frames to video",
  text_to_video: "text to video",
  references_to_video: "references to video",
  speech_to_video: "speech to video",
  text_to_speech: "text to speech",
  speech_to_text: "speech to text",
  text_generation: "text generation",
  video_upscale: "a video upscale",
};

/** How something was made, in words: "a video upscale from a video", "image to video from images and audio". */
export function madeWithWords(made: MadeWith): string {
  const kinds = (["image", "audio", "video", "other"] as const).filter((kind) => made.inputs.includes(kind));
  const names: Record<InputKind, string> = { image: "images", audio: "audio", video: made.inputs.filter((input) => input === "video").length > 1 ? "videos" : "a video", other: "other files" };
  const from = kinds.length ? ` from ${kinds.map((kind) => names[kind]).join(" and ")}` : "";
  return `${CAPABILITY_WORDS[made.capability]}${made.hostedVoice && made.capability === "text_to_speech" ? " in a hosted voice" : ""}${from}`;
}

/** What a slot is called in a sentence, and the way it is made. */
function slotWords(slot: EpisodeSlot, beat: { index: number; type: string }): { noun: string; rule: string; remake: string } {
  const n = beat.index;
  switch (slot) {
    case "still":
      return { noun: "still", rule: "a still is made from text or images (text to image, or an image edit)", remake: `Make the still from the beat (compose_still with beatIndex ${n}).` };
    case "talking_clip":
      return {
        noun: "clip",
        rule: "a talking clip is made from images (image to video, or first and last frames), or from the beat's approved read",
        remake: `Make the clip from the beat's still (generate_clip with beatIndex ${n}).`,
      };
    case "off_screen_clip":
      return {
        noun: "clip",
        rule: `a ${beat.type === "broll" ? "b-roll" : "text-card"} clip is made from images (image to video, or first and last frames)`,
        remake: `Make the clip from the beat's still (generate_clip with beatIndex ${n}).`,
      };
    case "voice": {
      const what = beat.type === "talking" ? "read" : "voice-over";
      return { noun: what, rule: "a voice is a read of the beat's line made from text, in the speaker's hosted voice with no recording, or cloned from exactly one voice sample", remake: `Make the ${what} from the beat's line (generate_voice_over with beatIndex ${n}).` };
    }
  }
}

/** Why a card cannot go into this slot of an episode's shot, or null when the list takes it. Checked when proposed and when submitted. */
export function episodeSlotCardProblem(slot: EpisodeSlot, beat: { index: number; type: string }, made: MadeWith): string | null {
  if (episodeSlotAccepts(slot, made)) return null;
  const words = slotWords(slot, beat);
  return `This card cannot make beat ${beat.index}'s ${words.noun} in an episode: it makes it with ${madeWithWords(made)}, and ${words.rule}. ${words.remake}`;
}

/**
 * Why a candidate cannot be approved into this slot of an episode's shot, judged from its job record
 * (`made`), or null when the list takes it. `made` null: the asset has no job record (an upload, an
 * import, or a copy), and nothing without one goes into an episode's slot.
 */
export function episodeSlotCandidateProblem(slot: EpisodeSlot, beat: { index: number; type: string }, made: MadeWith | null): string | null {
  const words = slotWords(slot, beat);
  if (!made) return `Beat ${beat.index}'s ${words.noun} has no record of how it was made (an upload or a copy), so it cannot be approved for an episode. ${words.remake}`;
  if (episodeSlotAccepts(slot, made)) return null;
  return `Beat ${beat.index}'s ${words.noun} was made with ${madeWithWords(made)}, and ${words.rule}, so it cannot be approved. ${words.remake}`;
}

/**
 * Why an approved slot cannot stay in an episode (A61), judged from its job record at export and in
 * the view: the same list, for a slot that is already approved (a record written past `approve`).
 * Null when the list takes it.
 */
export function episodeSlotApprovedProblem(slot: EpisodeSlot, beat: { index: number; type: string }, made: MadeWith | null): string | null {
  const words = slotWords(slot, beat);
  if (!made) return `Beat ${beat.index}'s ${words.noun} has no record of how it was made (an upload or a copy), so the episode cannot use it. ${words.remake}`;
  if (episodeSlotAccepts(slot, made)) return null;
  return `Beat ${beat.index}'s ${words.noun} was made with ${madeWithWords(made)}, and ${words.rule}, so the episode cannot use it. ${words.remake}`;
}

/** Which slot of an episode a shot slot is, for a beat of this type. */
export function episodeSlotOf(slot: "still" | "clip" | "voice", beatType: string): EpisodeSlot {
  if (slot === "clip") return beatType === "talking" ? "talking_clip" : "off_screen_clip";
  return slot;
}
