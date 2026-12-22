/**
 * Image prompts for the Nano Banana family (Gemini image on Vertex AI, through Comfy Router),
 * rendered from a shot spec. Google's guidance for Gemini image generation: describe the scene in a
 * narrative paragraph rather than a keyword list, use photographic terms for photorealism, refer to
 * input images by their order ("the first image"), say what to keep in an edit ("change only ...,
 * keep everything else exactly the same"), and phrase exclusions positively (a "plain, unmarked
 * surface" rather than "no logo"). The aspect ratio travels in the request config, not the prompt.
 *
 * Same content rules as the house prompts: identity only from the bible, the product only by its
 * appearance line (its name is removed), no text in the image.
 * @packageDocumentation
 */
import type { BodySpec, FaceSpec, ProductPhotoSpec, RefineSpec, SheetSpec, StillSpec } from "@creator-lab/core/domain/shot-spec";
import { ATHLETICWEAR, BACKDROPS, PHOTO_MATCH, backdropFor, castCore, inline, productAppearance, sentence, withoutProductName } from "./prompts";
import { SIDES, castShape, onCameraSpeaker, otherOf, singleToCamera } from "./cast-roles";

const ORDINALS = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth", "sixteenth"];

/** "the first image" for reference image 1. */
export function nthImage(position: number): string {
  return `the ${ORDINALS[position - 1] ?? `number ${position}`} image`;
}

const CLEAN = "A clean image without added text, captions, logos, or watermarks.";
const SILHOUETTE = "The outfit stands out clearly against the background so the silhouette reads.";

export function geminiFacePrompt(spec: FaceSpec): string {
  return [
    sentence(spec.visualCore),
    `A photorealistic head-and-shoulders portrait of this person wearing ${inline(spec.garment)}.`,
    "The head is turned about thirty degrees to the left, so the far cheek narrows and the near ear shows, while the eyes look back toward the camera with a neutral expression and a hint of a smile.",
    `Soft natural window light falls across the face, in front of ${BACKDROPS[backdropFor(spec.garment)]}.`,
    "It looks like an 85mm portrait photograph, with natural skin texture, sharp focus on the eyes, and only the accessories described.",
    SILHOUETTE,
    CLEAN,
  ].join(" ");
}

export function geminiBodyPrompt(spec: BodySpec): string {
  return [
    `Using the person in ${nthImage(spec.face)} as the identity reference, create a photorealistic full-body photo of the same person with an identical face and hair.`,
    spec.photographed ? PHOTO_MATCH : "",
    `Build: ${sentence(spec.build)}`,
    `They stand in a relaxed three-quarter pose, body turned about thirty degrees from the camera, arms at their sides, in fitted ${ATHLETICWEAR[spec.backdrop]} athleticwear (a plain fitted tee with leggings or shorts) and simple trainers, the whole body from head to toe inside the frame.`,
    `The background is ${BACKDROPS[spec.backdrop]}, lit with even, soft light.`,
    SILHOUETTE,
    CLEAN,
  ]
    .filter(Boolean)
    .join(" ");
}

export function geminiSheetPrompt(spec: SheetSpec): string {
  return [
    `Create a character reference sheet of one consistent person on ${BACKDROPS[backdropFor(spec.wardrobe)].replace("seamless background", "seamless studio background")}, laid out as three vertical columns read left to right, with the same identity, lighting, and color grading in every panel.`,
    "The first and largest column, about a third of the width, is a chest-up portrait turned slightly off frontal, with sharp focus on the eyes, the iris color clearly visible, soft catchlights, and natural skin texture with subtle imperfections.",
    "The second column is a full-body front view in a relaxed standing pose, arms slightly away from the body, head to toe inside the frame with even margins.",
    "The third column is a full-body back view in the same pose, showing how the hair falls, the posture, and how the clothes fit.",
    `The person is the one in ${nthImage(spec.face)} (face, hair, skin, and eyes) with the build of the person in ${nthImage(spec.body)}. ${sentence(spec.visualCore)}`,
    `In every panel they wear ${inline(spec.wardrobe)}. ${SILHOUETTE}${spec.photographed ? ` ${PHOTO_MATCH}` : ""}`,
    "Soft, even studio light from a large diffused key with gentle fill, neutral white balance, true-to-life skin, an 85mm look, and tack-sharp detail, like a real photograph rather than a 3D render. The sheet carries no labels, text, or logos.",
  ].join(" ");
}

export function geminiProductPhotoPrompt(spec: ProductPhotoSpec): string {
  const setting = spec.setting ?? "a light wooden kitchen counter by a window";
  return [
    `A clean product photograph of ${productAppearance(spec.product)}, standing upright on ${inline(setting)} in soft morning light against a plain, uncluttered background.`,
    "The product is true to its shape, color, and materials, with a plain, unmarked surface, and it is the only object in the frame.",
    CLEAN,
  ].join(" ");
}

type Format = StillSpec["format"];

const OPENINGS: Record<Format, Record<StillSpec["beat"]["type"], string>> = {
  "9:16": {
    talking: "A candid vertical phone photo for a UGC video ad, the start frame of a talking moment.",
    broll: "A candid vertical close-up phone photo for a UGC video ad, a detail shot framed on hands and objects.",
    textcard: "A calm, uncluttered vertical phone photo for a UGC video ad, with open, empty space in the upper third where a caption will be added later.",
  },
  "16:9": {
    talking: "A candid horizontal 16:9 frame from a creator's video, the start frame of a talking moment.",
    broll: "A candid horizontal 16:9 close-up frame from a creator's video, a detail shot framed on hands and objects.",
    textcard: "A calm, uncluttered horizontal 16:9 frame from a creator's video, with open, empty space across the lower third where a caption will be added later.",
  },
};

/** How the talking creator faces the camera, and what the photo looks like, per format. */
const LOOK: Record<Format, { talking: string; real: string; whole: string }> = {
  "9:16": {
    talking: "They are mid-sentence, talking to a phone camera held at arm's length, with a relaxed, natural expression and lips slightly parted as if speaking.",
    real: "like an unedited photo taken on a phone",
    whole: "with no camera app interface or phone border",
  },
  "16:9": {
    talking: "They are mid-sentence, talking to a camera at eye level, framed from the chest up near the center of the frame, with a relaxed, natural expression and lips slightly parted as if speaking.",
    real: "like an unedited frame from a creator's video",
    whole: "with no camera app or video player interface and no screen border",
  },
};

/** The spec's format; a spec built without one is the vertical default. */
function formatOf(spec: Pick<StillSpec, "format">): Format {
  return spec.format === "16:9" ? "16:9" : "9:16";
}

type CastMember = NonNullable<StillSpec["cast"]>[number];

/** What each of a cast member's images is, by its order in the request ("the first image is ..."). */
function castImageClauses(member: CastMember): string[] {
  const reference = member.character;
  if (!reference) return [];
  if (reference.mode === "sheet") return [`${nthImage(reference.image)} is ${member.name}'s character reference sheet`];
  return [`${nthImage(reference.face)} shows ${member.name}'s face`, ...(reference.body ? [`${nthImage(reference.body)} shows ${member.name}'s full body`] : [])];
}

/** "Avery Lane, a woman ..., wearing ...": a cast member's identity and wardrobe. */
function castWho(member: CastMember): string {
  return `${castCore(member)}${member.wardrobe ? `, wearing ${inline(member.wardrobe)}` : ""}`;
}

/** Two people on a beat outside an episode, in the piece's own look (the pair's opening line). */
const PAIR_OPENINGS: Record<Format, string> = {
  "9:16": "A candid vertical phone photo for a UGC video ad of two people together in one moment.",
  "16:9": "A candid horizontal 16:9 frame from a creator's video of two people together in one moment.",
};

/**
 * The start frame of a beat whose named cast shapes it (`./cast-roles`), as one narrative
 * paragraph: which image is which person, each person in place (left to right in cast order) in
 * their own wardrobe, who speaks and how the other reacts, the beat, one continuous photograph, and
 * each identity kept apart. In an episode (`drama`, the default) a live-action scene: the speaker
 * talks to the listener, a single talks to someone just off camera, or a silent reaction. Outside
 * one, two people in the piece's own look: the speaker talks to the camera, the other beside them.
 * Exclusions are phrased positively.
 */
export function geminiCastStillPrompt(spec: StillSpec, cast: readonly CastMember[], drama = true): string {
  const { beat, product } = spec;
  const format = formatOf(spec);
  const two = cast.length > 1;
  const shape = format === "16:9" ? "horizontal 16:9" : "vertical";
  const single = !two && onCameraSpeaker(cast, beat.type) === 0;
  const lens = singleToCamera(cast, beat);
  const lines: string[] = [
    !drama
      ? PAIR_OPENINGS[format]
      : two
        ? `A candid live-action ${shape} photo of two people talking in one scene.`
        : single
          ? `A candid live-action ${shape} medium close-up of one person ${lens ? "speaking straight into the camera" : "talking to someone just off camera"} in a scene.`
          : `A candid live-action ${shape} close-up reaction shot of one person in a scene.`,
  ];
  const images = cast.flatMap(castImageClauses);
  if (images.length) lines.push(`${capitalize(images.join(", and "))}.`);
  if (two) cast.forEach((member, index) => lines.push(`${capitalize(SIDES[index])} is ${castWho(member)}.`));
  else lines.push(`The only person in the frame is ${castWho(cast[0])}.`);
  const speaker = onCameraSpeaker(cast, beat.type);
  if (single) lines.push(`${cast[0].name} is speaking, lips slightly parted mid-sentence, ${lens ? "eyes straight on the lens" : "eyes on someone just to one side of the camera rather than on the lens"}.`);
  else if (!two) lines.push(`${cast[0].name} is quiet, lips closed, with a small natural reaction, eyes away from the camera.`);
  else if (speaker < 0) lines.push(drama ? "Both are quiet, lips closed, with natural expressions, their eyes away from the camera." : "Both are quiet, lips closed, with natural expressions.");
  else if (!drama) {
    const talker = cast[speaker].name;
    const listener = cast[otherOf(speaker)].name;
    lines.push(LOOK[format].talking.replace(/^They are /, `${talker} is `), `${listener} is beside ${talker}, lips closed, eyes on ${talker}, with a small natural reaction.`);
  } else {
    const talker = cast[speaker].name;
    const listener = cast[otherOf(speaker)].name;
    lines.push(
      `${talker} is speaking to ${listener}, turned toward ${listener}, lips slightly parted mid-sentence.`,
      `${listener} listens with lips closed and eyes on ${talker}, with a small natural reaction; they look at each other rather than at the camera.`,
    );
  }
  lines.push(sentence(product ? withoutProductName(beat.visual, product) : beat.visual));
  lines.push(...geminiSettingAndProduct(spec));
  lines.push(drama ? "The frame holds only the objects described here, in natural light with real-world textures." : `The frame holds only the objects described here, in natural light with real-world textures, ${LOOK[format].real}.`);
  if (two) lines.push("It is one single photograph of one moment, both people sharing the same space.");
  lines.push(`The photo ${drama ? "" : "itself "}fills the whole frame, ${LOOK[format].whole}.`, CLEAN);
  const seen = cast.filter((member) => member.character);
  if (two && seen.length) {
    lines.push("Keep each person's face, hair, build, and outfit exactly as in their own image, the two clearly distinct.");
    if (seen.some((member) => member.character?.photographed)) lines.push(PHOTO_MATCH);
  } else if (!two && cast[0].character) {
    lines.push(...geminiKeep(cast[0].character));
  }
  return lines.join(" ");
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export function geminiStillPrompt(spec: StillSpec): string {
  if (spec.recompose) return geminiRecomposePrompt(spec);
  const shape = castShape(spec);
  if (shape !== "plain") return geminiCastStillPrompt(spec, spec.cast!, shape === "drama");
  const { beat, character, product } = spec;
  const look = LOOK[formatOf(spec)];
  const lines: string[] = [OPENINGS[formatOf(spec)][beat.type]];
  const identity = geminiIdentity(spec) ?? geminiDescribedPerson(spec);
  if (identity) {
    lines.push(identity);
    if (beat.type === "talking") lines.push(look.talking);
  }
  lines.push(sentence(product ? withoutProductName(beat.visual, product) : beat.visual));
  lines.push(...geminiSettingAndProduct(spec));
  lines.push(`The frame holds only the objects described here, in natural light with real-world textures, ${look.real}.`);
  lines.push(`The photo itself fills the whole frame, ${look.whole}.`, CLEAN);
  if (spec.visualCore && character) lines.push(...geminiKeep(character));
  return lines.join(" ");
}

/**
 * A Short's still from the source video's horizontal still (the first image): the same moment
 * recomposed as a vertical frame, the scene extended rather than stretched.
 */
export function geminiRecomposePrompt(spec: StillSpec): string {
  const { beat, character, product } = spec;
  const lines: string[] = [
    "Using the first image as the moment to keep, recompose it as a candid vertical 9:16 phone photo for a short video.",
    "Keep the same person, product, set, light, and moment as the first image, reframed with the subject centered and nothing cut off at the head.",
    "Extend the scene above and below to fill the taller frame, keeping every proportion true rather than stretching it.",
  ];
  const identity = geminiIdentity(spec);
  if (identity) lines.push(identity);
  lines.push(`The moment: ${sentence(product ? withoutProductName(beat.visual, product) : beat.visual)}`);
  lines.push(...geminiSettingAndProduct(spec));
  lines.push(`The photo itself fills the whole frame, ${LOOK["9:16"].whole}.`, CLEAN);
  if (spec.visualCore && character) lines.push(...geminiKeep(character));
  return lines.join(" ");
}

function geminiIdentity(spec: StillSpec): string | undefined {
  const { character } = spec;
  if (!spec.visualCore || !character) return undefined;
  const wearing = spec.wardrobe ? `, wearing ${inline(spec.wardrobe)}` : "";
  if (character.mode === "sheet") return `The person is the one in ${nthImage(character.image)}, the character reference sheet${wearing}. ${sentence(spec.visualCore)}`;
  const body = character.body ? `, with the build of the person in ${nthImage(character.body)}` : "";
  return `The person is the one in ${nthImage(character.face)}${body}${wearing}. ${sentence(spec.visualCore)}`;
}

/**
 * The person in words when the visual core puts them in the frame and no image of them exists yet
 * (a bible and no locked face): the visual core, then the wardrobe.
 */
function geminiDescribedPerson(spec: StillSpec): string | undefined {
  if (!spec.visualCore || spec.character) return undefined;
  const wearing = spec.wardrobe ? `, wearing ${inline(spec.wardrobe)}` : "";
  return `${sentence(spec.visualCore)} They are the only person in the frame${wearing}.`;
}

function geminiSettingAndProduct({ beat, product, set }: StillSpec): string[] {
  const lines: string[] = [];
  if (set?.image && set.photo) lines.push(`The setting is the place in ${nthImage(set.image)} (${inline(set.name)}), with the same layout, furniture, and light.`);
  else if (set?.image) lines.push(`The setting is the location in ${nthImage(set.image)}, ${inline(set.name)}.`);
  else if (set) lines.push(`The setting is ${inline(set.name)}.`);
  else if (beat.setting) lines.push(`The setting is ${inline(beat.setting)}.`);
  if (product && beat.productVisible) {
    const source = product.image ? ` from ${nthImage(product.image)}` : "";
    lines.push(`The product${source}, ${productAppearance(product)}, is clearly visible and true to its shape, color, and materials, with a plain, unmarked surface.`);
  } else if (product?.image) {
    lines.push(`The product from ${nthImage(product.image)} stays out of this shot.`);
  }
  return lines;
}

function geminiKeep(character: NonNullable<StillSpec["character"]>): string[] {
  const keep =
    character.mode === "sheet"
      ? `Keep the person's face, hair, build, and outfit exactly as in ${nthImage(character.image)}.`
      : `Keep the person's face and hair exactly as in ${nthImage(character.face)}.`;
  return character.photographed ? [keep, PHOTO_MATCH] : [keep];
}

export function geminiRefinePrompt(spec: RefineSpec): string {
  const keep =
    spec.subject === "sheet"
      ? "the three-panel layout, the same person in every panel, the outfit, and the clean seamless background"
      : "the person, the product, the composition, the lighting, and the background";
  return `Using the provided image, ${inline(spec.instruction)}. Change only that, and keep everything else exactly the same: ${keep}. ${CLEAN}`;
}
