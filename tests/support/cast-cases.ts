/**
 * Shot specs for a Microdrama beat's named cast ("The Spare Key", Avery Lane and Jonah Pike, both
 * invented in docs/PRODUCT.md), rendered in every style that writes stills or clips, for the
 * snapshot tests in prompts-cast.test.ts (C21, and C22's single and confession to camera), each
 * spec marked as an episode's (`episode: true`, A51) as compose_still and generate_clip write it. And
 * the same people on an Ad's and a Video's beat that names a cast (C23, `pieceCastSpecs`): no marker,
 * so each renders in its piece's own look. The ids are fixed placeholders: prompts never print them.
 * @packageDocumentation
 */
import type { PromptStyle } from "@creator-lab/core/catalog";
import { type Beat, BeatSchema } from "@creator-lab/core/domain/script";
import { type ShotSpec, type ShotSpecInput, ShotSpecSchema } from "@creator-lab/core/domain/shot-spec";
import { renderPrompt } from "@creator-lab/recipes/render";
import { averyBible, jonahBible } from "./domain-fixtures";
import { styleRecipe } from "./render-cases";

export const AVERY_ID = "00000000-0000-4000-8000-00000000000a";
export const JONAH_ID = "00000000-0000-4000-8000-00000000000b";
export const AVERY_WARDROBE = "Oatmeal knit sweater and jeans";
export const JONAH_WARDROBE = "Faded green field jacket over a gray henley";
const HALLWAY = "apartment hallway";

/** A beat of episode 1 ("The key"), with its cast. */
function beat(fields: Partial<Beat> & Pick<Beat, "type" | "purpose" | "visual">): Beat {
  return BeatSchema.parse({ index: 1, spokenLine: "", onScreenText: "", setting: HALLWAY, productVisible: false, durationSeconds: 4, ...fields });
}

export const BEATS = {
  twoShot: beat({ index: 3, type: "talking", purpose: "conflict", spokenLine: "Then whose door does it open?", visual: "Both in the hallway between their two doors, the brass key held up between them.", inFrame: [AVERY_ID, JONAH_ID], speakerId: AVERY_ID }),
  twoShotJonahSpeaks: beat({ index: 5, type: "talking", purpose: "twist", spokenLine: "I have one just like it.", visual: "Both by Jonah's door, Jonah turning a matching key in his fingers.", inFrame: [AVERY_ID, JONAH_ID], speakerId: JONAH_ID }),
  reverseShot: beat({ index: 2, type: "talking", purpose: "setup", spokenLine: "Not mine either.", visual: "Jonah leaning in his doorway across the hall.", inFrame: [JONAH_ID], speakerId: JONAH_ID }),
  reaction: beat({ index: 4, type: "broll", purpose: "reveal", spokenLine: "Maybe it opens something of ours.", visual: "Jonah looks down at the key in Avery's hand, saying nothing.", inFrame: [JONAH_ID], speakerId: AVERY_ID }),
  silentTwoShot: beat({ index: 6, type: "broll", purpose: "cliffhanger", visual: "Both stare at an unmarked door at the end of the hall.", inFrame: [AVERY_ID, JONAH_ID] }),
  confession: beat({ index: 8, type: "talking", purpose: "reveal", spokenLine: "I lied about the key.", visual: "Avery alone at her kitchen table at night, speaking straight into the camera.", setting: "small kitchen", inFrame: [AVERY_ID], speakerId: AVERY_ID }),
  textcardReaction: beat({ index: 7, type: "textcard", purpose: "cliffhanger", onScreenText: "Whose door?", visual: "Avery alone in the hallway, the key in her open palm.", inFrame: [AVERY_ID] }),
};

const avery = averyBible();
const jonah = jonahBible();
const averyStill = { name: avery.name, visualCore: avery.visualCore, wardrobe: AVERY_WARDROBE };
const jonahStill = { name: jonah.name, visualCore: jonah.visualCore, wardrobe: JONAH_WARDROBE };
const averyClip = { ...averyStill, voice: "a natural voice, unhurried with natural pauses" };
const jonahClip = { ...jonahStill, voice: "a natural voice, slow, with long pauses" };

/**
 * A still spec as compose_still writes it for a named cast: the first in frame also in the
 * single-person fields, and the episode marker (pass `episode: undefined` in `extra` for another piece).
 */
function still(source: Beat, cast: NonNullable<Extract<ShotSpecInput, { kind: "still" }>["cast"]>, extra: Partial<Extract<ShotSpecInput, { kind: "still" }>> = {}): ShotSpecInput {
  const [first] = cast;
  return { kind: "still", beat: source, visualCore: first.visualCore, wardrobe: first.wardrobe ?? null, ...(first.character ? { character: first.character } : {}), cast, episode: true, ...extra };
}

/** A clip spec as generate_clip writes it: the speaker (or the first in frame on b-roll) as the character, and the episode marker. */
function clip(source: Beat, cast: NonNullable<Extract<ShotSpecInput, { kind: "clip" }>["cast"]>, extra: Partial<Extract<ShotSpecInput, { kind: "clip" }>> = {}): ShotSpecInput {
  const shown = (source.type === "talking" ? cast.find((member) => member.speaks) : undefined) ?? cast[0];
  const { speaks: _speaks, ...character } = shown;
  void _speaks;
  return { kind: "clip", beat: source, durationSeconds: source.durationSeconds, character, cast, episode: true, ...extra };
}

/** Drops the keys `extra` set to undefined, so a spec for another piece has no `episode` key at all. */
function parse(spec: ShotSpecInput): ShotSpec {
  return ShotSpecSchema.parse(Object.fromEntries(Object.entries(spec).filter(([, value]) => value !== undefined)));
}

export function castSpecs(): Record<string, ShotSpec> {
  const sheets = [
    { ...averyStill, character: { mode: "sheet" as const, image: 1 }, speaks: true },
    { ...jonahStill, character: { mode: "sheet" as const, image: 2 }, speaks: false },
  ];
  const specs: Record<string, ShotSpecInput> = {
    stillTwoShotSheets: still(BEATS.twoShot, sheets),
    stillTwoShotRightSpeaks: still(BEATS.twoShotJonahSpeaks, [
      { ...averyStill, character: { mode: "sheet", image: 1 }, speaks: false },
      { ...jonahStill, character: { mode: "sheet", image: 2 }, speaks: true },
    ]),
    // Avery's sheet, Jonah's face and body (no sheet yet), and a set photo after them.
    stillTwoShotFaceBodySet: still(
      BEATS.twoShot,
      [
        { ...averyStill, character: { mode: "sheet", image: 1 }, speaks: true },
        { ...jonahStill, character: { mode: "face", face: 2, body: 3 }, speaks: false },
      ],
      { set: { name: "Apartment hallway", image: 4, photo: false } },
    ),
    // Jonah has a bible and no locked face yet: described in words only.
    stillTwoShotOneDescribed: still(BEATS.twoShot, [{ ...averyStill, character: { mode: "sheet", image: 1 }, speaks: true }, { ...jonahStill, speaks: false }]),
    stillTwoShotSilent: still(BEATS.silentTwoShot, sheets.map((member) => ({ ...member, speaks: false }))),
    stillReaction: still(BEATS.reaction, [{ ...jonahStill, character: { mode: "sheet", image: 1 }, speaks: false }]),
    stillTextcardReaction: still(BEATS.textcardReaction, [{ ...averyStill, character: { mode: "sheet", image: 1 }, speaks: false }]),
    stillReverseShot: still(BEATS.reverseShot, [{ ...jonahStill, character: { mode: "sheet", image: 1 }, speaks: true }]),
    stillTwoShotHorizontal: still(BEATS.twoShot, sheets, { format: "16:9" }),
    // Jonah's single with his face and body (no sheet yet), and a horizontal single.
    stillReverseShotFaceBody: still(BEATS.reverseShot, [{ ...jonahStill, character: { mode: "face", face: 1, body: 2 }, speaks: true }]),
    stillReverseShotHorizontal: still(BEATS.reverseShot, [{ ...jonahStill, character: { mode: "sheet", image: 1 }, speaks: true }], { format: "16:9" }),
    stillConfession: still(BEATS.confession, [{ ...averyStill, character: { mode: "sheet", image: 1 }, speaks: true }]),
    clipTwoShot: clip(BEATS.twoShot, [
      { ...averyClip, speaks: true },
      { ...jonahClip, speaks: false },
    ]),
    clipTwoShotRightSpeaks: clip(BEATS.twoShotJonahSpeaks, [
      { ...averyClip, speaks: false },
      { ...jonahClip, speaks: true },
    ]),
    clipTwoShotSpeech: clip(BEATS.twoShot, [{ ...averyClip, speaks: true }, { ...jonahClip, speaks: false }], { mode: "speech" }),
    clipTwoShotHorizontal: clip(BEATS.twoShot, [{ ...averyClip, speaks: true }, { ...jonahClip, speaks: false }], { format: "16:9" }),
    clipReverseShot: clip(BEATS.reverseShot, [{ ...jonahClip, speaks: true }]),
    clipReverseShotSpeech: clip(BEATS.reverseShot, [{ ...jonahClip, speaks: true }], { mode: "speech" }),
    clipReverseShotHorizontal: clip(BEATS.reverseShot, [{ ...jonahClip, speaks: true }], { format: "16:9" }),
    clipConfession: clip(BEATS.confession, [{ ...averyClip, speaks: true }]),
    clipConfessionSpeech: clip(BEATS.confession, [{ ...averyClip, speaks: true }], { mode: "speech" }),
    clipReaction: clip(BEATS.reaction, [{ ...jonahClip, speaks: false }]),
    clipSilentTwoShot: clip(BEATS.silentTwoShot, [{ ...averyClip, speaks: false }, { ...jonahClip, speaks: false }]),
    clipTextcardReaction: clip(BEATS.textcardReaction, [{ ...averyClip, speaks: false }]),
  };
  return Object.fromEntries(Object.entries(specs).map(([name, spec]) => [name, parse(spec)]));
}

/**
 * The same people on a beat of another piece that names a cast (C23): an Ad's (vertical) and a
 * Video's (horizontal) beat, with no episode marker. Two in frame, two silent, and one named
 * character talking.
 */
export function pieceCastSpecs(): Record<string, ShotSpec> {
  const other = { episode: undefined };
  const sheets = [
    { ...averyStill, character: { mode: "sheet" as const, image: 1 }, speaks: true },
    { ...jonahStill, character: { mode: "sheet" as const, image: 2 }, speaks: false },
  ];
  const averySingle = [{ ...averyStill, character: { mode: "sheet" as const, image: 1 }, speaks: true }];
  const specs: Record<string, ShotSpecInput> = {
    adStillTwo: still(BEATS.twoShot, sheets, other),
    adStillTwoSilent: still(BEATS.silentTwoShot, sheets.map((member) => ({ ...member, speaks: false })), other),
    adStillOne: still(BEATS.confession, averySingle, other),
    videoStillTwo: still(BEATS.twoShot, sheets, { ...other, format: "16:9" }),
    videoStillOne: still(BEATS.reverseShot, [{ ...jonahStill, character: { mode: "sheet", image: 1 }, speaks: true }], { ...other, format: "16:9" }),
    adClipTwo: clip(BEATS.twoShot, [{ ...averyClip, speaks: true }, { ...jonahClip, speaks: false }], other),
    adClipTwoSpeech: clip(BEATS.twoShot, [{ ...averyClip, speaks: true }, { ...jonahClip, speaks: false }], { ...other, mode: "speech" }),
    adClipTwoSilent: clip(BEATS.silentTwoShot, [{ ...averyClip, speaks: false }, { ...jonahClip, speaks: false }], other),
    adClipOne: clip(BEATS.reverseShot, [{ ...jonahClip, speaks: true }], other),
    adClipOneSpeech: clip(BEATS.reverseShot, [{ ...jonahClip, speaks: true }], { ...other, mode: "speech" }),
    videoClipTwo: clip(BEATS.twoShot, [{ ...averyClip, speaks: true }, { ...jonahClip, speaks: false }], { ...other, format: "16:9" }),
  };
  return Object.fromEntries(Object.entries(specs).map(([name, spec]) => [name, parse(spec)]));
}

export const PIECE_STILL_CASES = ["adStillTwo", "adStillTwoSilent", "adStillOne", "videoStillTwo", "videoStillOne"];
export const PIECE_CLIP_CASES = ["adClipTwo", "adClipTwoSilent", "adClipOne", "videoClipTwo"];
export const PIECE_SPEECH_CASES = ["adClipTwoSpeech", "adClipOneSpeech"];

/** An Ad's and a Video's beats that name a cast, in every still style, the house and H3 clips, and the house speech clips. */
export function pieceCastRenderCases(): Record<string, string> {
  const specs = pieceCastSpecs();
  const out: Record<string, string> = {};
  const render = (key: string, spec: ShotSpec, style: PromptStyle, capability: string) => {
    const rendered = renderPrompt(spec, styleRecipe(style, capability));
    out[key] = rendered.ok ? rendered.prompt : `ERROR ${rendered.error}`;
  };
  for (const style of ["standard", "gemini-image", "gpt-image"] as PromptStyle[]) {
    for (const name of PIECE_STILL_CASES) render(`${style}:${name}`, specs[name], style, "image_edit");
  }
  for (const style of ["standard", "minimax-h3"] as PromptStyle[]) {
    for (const name of PIECE_CLIP_CASES) render(`${style}:${name}`, specs[name], style, "image_to_video");
  }
  for (const name of PIECE_SPEECH_CASES) render(`standard:${name}`, specs[name], "standard", "speech_to_video");
  return out;
}

export const CAST_STILL_CASES = [
  "stillTwoShotSheets",
  "stillTwoShotRightSpeaks",
  "stillTwoShotFaceBodySet",
  "stillTwoShotOneDescribed",
  "stillTwoShotSilent",
  "stillReaction",
  "stillTextcardReaction",
  "stillReverseShot",
  "stillTwoShotHorizontal",
  "stillReverseShotFaceBody",
  "stillReverseShotHorizontal",
  "stillConfession",
];
export const CAST_CLIP_CASES = [
  "clipTwoShot",
  "clipTwoShotRightSpeaks",
  "clipTwoShotHorizontal",
  "clipReverseShot",
  "clipReverseShotHorizontal",
  "clipReaction",
  "clipSilentTwoShot",
  "clipTextcardReaction",
  "clipConfession",
];
export const CAST_SPEECH_CASES = ["clipTwoShotSpeech", "clipReverseShotSpeech", "clipConfessionSpeech"];

/** Every still style's stills, the house and H3 clips, and the house speech clips. */
export function castRenderCases(): Record<string, string> {
  const specs = castSpecs();
  const out: Record<string, string> = {};
  const render = (key: string, spec: ShotSpec, style: PromptStyle, capability: string) => {
    const rendered = renderPrompt(spec, styleRecipe(style, capability));
    out[key] = rendered.ok ? rendered.prompt : `ERROR ${rendered.error}`;
  };
  for (const style of ["standard", "gemini-image", "gpt-image"] as PromptStyle[]) {
    for (const name of CAST_STILL_CASES) render(`${style}:${name}`, specs[name], style, "image_edit");
  }
  for (const style of ["standard", "minimax-h3"] as PromptStyle[]) {
    for (const name of CAST_CLIP_CASES) render(`${style}:${name}`, specs[name], style, "image_to_video");
  }
  for (const name of CAST_SPEECH_CASES) render(`standard:${name}`, specs[name], "standard", "speech_to_video");
  return out;
}
