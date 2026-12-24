/**
 * Image prompts for OpenAI's GPT Image family (through Comfy Router), rendered from a shot spec.
 * OpenAI's prompting guidance for GPT Image: state the intended use, write in labeled segments
 * (scene, subject, details, constraints) rather than one run-on line, reference each input image by
 * index with what it is ("Image 1: ..."), say exactly what an edit changes and repeat what must stay
 * the same, and put hard exclusions in an explicit constraints line, which the model follows. For a
 * candid look, ask for a real phone photo rather than studio or cinematic polish.
 *
 * Same content rules as the house prompts: identity only from the bible, the product only by its
 * appearance line (its name is removed), no text in the image.
 * @packageDocumentation
 */
import type { BodySpec, FaceSpec, ProductPhotoSpec, RefineSpec, SheetSpec, StillSpec } from "@creator-lab/core/domain/shot-spec";
import {
  ATHLETICWEAR,
  BACKDROPS,
  NO_PRODUCT_TEXT,
  PHOTO_MATCH,
  backdropFor,
  castCore,
  clause,
  inline,
  onlyDescribedObjects,
  productAppearance,
  sentence,
  withoutProductName,
} from "./prompts";
import { SIDES, castShape, onCameraSpeaker, otherOf, singleToCamera } from "./cast-roles";

const NO_TEXT = "no text, captions, logos, or watermarks";
const CONTRAST = "the outfit contrasts clearly with the background so the silhouette reads";

function lines(...entries: (string | false | undefined)[]): string {
  return entries.filter((entry): entry is string => !!entry).join("\n");
}

function images(entries: [number, string][]): string | undefined {
  if (!entries.length) return undefined;
  return ["Reference images:", ...entries.sort((a, b) => a[0] - b[0]).map(([index, what]) => `- Image ${index}: ${what}`)].join("\n");
}

export function gptFacePrompt(spec: FaceSpec): string {
  return lines(
    "Intended use: a face reference that locks a character's identity for a series of UGC ad photos.",
    `Subject: ${sentence(spec.visualCore)}`,
    `Framing: photorealistic head-and-shoulders portrait, wearing ${inline(spec.garment)}; head turned about thirty degrees to the left so the far cheek narrows and the near ear shows; eyes toward the camera; neutral expression with a hint of a smile.`,
    `Light and background: soft natural window light; ${BACKDROPS[backdropFor(spec.garment)]}.`,
    "Style: an 85mm portrait photograph with natural skin texture and sharp focus on the eyes.",
    `Constraints: no accessories beyond those described; ${CONTRAST}; ${NO_TEXT}.`,
  );
}

export function gptBodyPrompt(spec: BodySpec): string {
  return lines(
    "Intended use: a full-body character reference for a series of UGC ad photos.",
    images([[spec.face, "the person's face, the identity reference"]]),
    `Subject: the same person as Image ${spec.face}, with an identical face and hair. ${spec.photographed ? `${PHOTO_MATCH} ` : ""}Build: ${sentence(spec.build)}`,
    "Pose: three-quarter view, full body standing, turned about thirty degrees from the camera, relaxed, arms at sides, head to toe inside the frame.",
    `Wardrobe: fitted ${ATHLETICWEAR[spec.backdrop]} athleticwear (plain fitted tee and leggings or shorts) and simple trainers.`,
    `Light and background: even soft light; ${BACKDROPS[spec.backdrop]}.`,
    "Style: photorealistic photograph.",
    `Constraints: keep the face and hair exactly as in Image ${spec.face}; ${CONTRAST}; ${NO_TEXT}.`,
  );
}

export function gptSheetPrompt(spec: SheetSpec): string {
  return lines(
    "Intended use: a character reference sheet that every photo of this person in the project is made from.",
    images([
      [spec.face, "the person's face (face, hair, skin, eyes)"],
      [spec.body, "the person's full body (build)"],
    ]),
    `Subject: ${sentence(spec.visualCore)} The same person in every panel, wearing ${inline(spec.wardrobe)}.${spec.photographed ? ` ${PHOTO_MATCH}` : ""}`,
    "Layout: three vertical columns read left to right. Column 1, largest, about a third of the width: a chest-up portrait turned slightly off frontal, sharp focus on the eyes, iris color clearly visible, soft catchlights, natural skin texture. Column 2: full-body front view, relaxed standing pose, arms slightly away from the body, head to toe with even margins. Column 3: full-body back view in the same pose, showing hair fall, posture, and garment fit.",
    `Light and background: soft even studio light with a large diffused key and gentle fill, neutral white balance; ${BACKDROPS[backdropFor(spec.wardrobe)].replace("seamless background", "seamless studio background")}.`,
    "Style: photorealistic, true-to-life skin, an 85mm look, tack-sharp detail.",
    `Constraints: identical identity, lighting, and color grading in every panel; ${CONTRAST}; no labels; ${NO_TEXT}; no colored rim light; no 3D render look.`,
  );
}

export function gptProductPhotoPrompt(spec: ProductPhotoSpec): string {
  const setting = spec.setting ?? "a light wooden kitchen counter by a window";
  return lines(
    "Intended use: a product photo for a product card in a UGC ad project.",
    `Scene: ${inline(setting)}, soft morning light, a plain uncluttered background.`,
    `Subject: ${productAppearance(spec.product)}, standing upright, true to its shape, color, and materials.`,
    "Style: photorealistic product photograph with real-world textures.",
    `Constraints: only the product, with no other bottles, phones, or props; ${NO_PRODUCT_TEXT}; ${NO_TEXT}.`,
  );
}

type Format = StillSpec["format"];

/** The spec's format; a spec built without one is the vertical default. */
function formatOf(spec: Pick<StillSpec, "format">): Format {
  return spec.format === "16:9" ? "16:9" : "9:16";
}

const ACTIONS: Record<Format, Record<StillSpec["beat"]["type"], string>> = {
  "9:16": {
    talking: "mid-sentence, talking to a phone camera held at arm's length, relaxed natural expression, mouth slightly open as if speaking",
    broll: "a close detail shot",
    textcard: "a simple, uncluttered composition with calm empty space in the upper third for a caption added later",
  },
  "16:9": {
    talking: "mid-sentence, talking to a camera at eye level, framed from the chest up near the center of the frame, relaxed natural expression, mouth slightly open as if speaking",
    broll: "a close detail shot",
    textcard: "a simple, uncluttered composition with calm empty space across the lower third for a caption added later",
  },
};

/** What the frame is for, how it looks, and the interface it must not show, per format. */
const FRAME: Record<Format, { use: string; style: string; chrome: string }> = {
  "9:16": {
    use: "Intended use: the start frame of one beat in a vertical 9:16 UGC video ad, a candid phone photo rather than a studio shot.",
    style: "Style: photorealistic phone photo, natural light, real-world textures, candid UGC look, the photo itself filling the frame.",
    chrome: "no camera app interface, buttons, icons, or phone frame",
  },
  "16:9": {
    use: "Intended use: the start frame of one beat in a horizontal 16:9 creator video, a candid frame rather than a studio shot.",
    style: "Style: photorealistic horizontal video frame, natural light, real-world textures, candid creator look, the photo itself filling the frame.",
    chrome: "no camera app or video player interface, buttons, icons, or screen frame",
  },
};

function identityRefs(spec: StillSpec): [number, string][] {
  const { beat, character, product, set } = spec;
  const refs: [number, string][] = [];
  if (spec.visualCore && character) {
    if (character.mode === "sheet") refs.push([character.image, "character reference sheet of the person (face, hair, build, outfit)"]);
    else {
      refs.push([character.face, "the person's face (identity)"]);
      if (character.body) refs.push([character.body, "the person's full body (build)"]);
    }
  }
  if (product?.image) refs.push([product.image, beat.productVisible ? "product photo; reproduce this exact product" : "product photo, for reference only; the product is not in this shot"]);
  if (set?.image) refs.push([set.image, set.photo ? `photo of the real place (${inline(set.name)}); match its layout, furniture, and lighting` : `the location, ${inline(set.name)}`]);
  return refs;
}

function who(character: NonNullable<StillSpec["character"]>): string {
  return character.mode === "sheet" ? `the person in Image ${character.image}` : `the person in Image ${character.face}${character.body ? ` with the build of Image ${character.body}` : ""}`;
}

function keepIdentity(spec: StillSpec): string {
  const { character } = spec;
  if (!spec.visualCore || !character) return "";
  const photographed = character.photographed ? ", matching the real person exactly as photographed" : "";
  return character.mode === "sheet"
    ? `keep the person's face, hair, build, and outfit exactly as in Image ${character.image}${photographed}; `
    : `keep the person's face and hair exactly as in Image ${character.face}${photographed}; `;
}

function productLine({ beat, product }: StillSpec): string | undefined {
  return product && beat.productVisible ? `Product: ${productAppearance(product)}${product.image ? `, the product from Image ${product.image}` : ""}, clearly visible, true to its shape, color, and materials.` : undefined;
}

type CastMember = NonNullable<StillSpec["cast"]>[number];

/** The cast's reference images by index, then the product's and the set's, as `identityRefs` lists them. */
function castRefs(spec: StillSpec, cast: readonly CastMember[]): [number, string][] {
  const { beat, product, set } = spec;
  const refs: [number, string][] = [];
  for (const member of cast) {
    const reference = member.character;
    if (!reference) continue;
    if (reference.mode === "sheet") refs.push([reference.image, `${member.name}'s character reference sheet`]);
    else {
      refs.push([reference.face, `${member.name}'s face`]);
      if (reference.body) refs.push([reference.body, `${member.name}'s full body (build)`]);
    }
  }
  if (product?.image) refs.push([product.image, beat.productVisible ? "product photo; reproduce this exact product" : "product photo, for reference only; the product is not in this shot"]);
  if (set?.image) refs.push([set.image, set.photo ? `photo of the real place (${inline(set.name)}); match its layout, furniture, and lighting` : `the location, ${inline(set.name)}`]);
  return refs;
}

/** "Avery Lane, a woman ..., wearing ... (Image 1)": a cast member by identity, wardrobe, and image. */
function castPerson(member: CastMember): string {
  const reference = member.character;
  const image = !reference ? " (no image; described in words only)" : reference.mode === "sheet" ? ` (Image ${reference.image})` : ` (Image ${reference.face}${reference.body ? `, build from Image ${reference.body}` : ""})`;
  return `${castCore(member)}${member.wardrobe ? `, wearing ${inline(member.wardrobe)}` : ""}${image}`;
}

/**
 * The start frame of a beat whose named cast shapes it (`./cast-roles`). In an episode (`drama`, the
 * default): two people in one frame (left to right in cast order, each from their own image, the
 * speaker talking to the listener), one person talking to someone just off camera (a single), or one
 * person reacting in silence, in a live-action look. Outside one: two people in the piece's own look,
 * the speaker talking to the camera and the other beside them. Labeled segments as in
 * {@link gptStillPrompt}, kept short enough for two full visual cores.
 */
export function gptCastStillPrompt(spec: StillSpec, cast: readonly CastMember[], drama = true): string {
  const { beat, product, set } = spec;
  const format = formatOf(spec);
  const two = cast.length > 1;
  const visual = product ? withoutProductName(beat.visual, product) : beat.visual;
  const scene = set?.image ? `the place in Image ${set.image}` : set ? clause(set.name) : beat.setting ? clause(beat.setting) : undefined;
  const speaker = onCameraSpeaker(cast, beat.type);
  let action: string;
  const single = !two && speaker === 0;
  const lens = singleToCamera(cast, beat);
  if (single) action = lens ? `${cast[0].name} is speaking straight into the camera, mouth slightly open mid-sentence.` : `${cast[0].name} is speaking to someone just off camera, mouth slightly open mid-sentence.`;
  else if (!two) action = `${cast[0].name} is not speaking, mouth closed, a small natural reaction on the face.`;
  else if (speaker < 0) action = "Neither is speaking; both have their mouths closed and natural expressions.";
  else if (!drama) {
    const talker = cast[speaker].name;
    const listener = cast[otherOf(speaker)].name;
    action = `${talker} is ${ACTIONS[format].talking}; ${listener} is beside ${talker}, not speaking, mouth closed, eyes on ${talker}, with a small natural reaction.`;
  } else {
    const talker = cast[speaker].name;
    const listener = cast[otherOf(speaker)].name;
    action = `${talker} is speaking to ${listener}, turned toward ${listener}, mouth slightly open mid-sentence; ${listener} listens, mouth closed, eyes on ${talker}, with a small natural reaction.`;
  }
  const subjects = two
    ? `Subjects: ${cast.map((member, index) => `${SIDES[index]}, ${castPerson(member)}`).join("; ")}.`
    : `Subject: ${castPerson(cast[0])}, the only person in the frame.`;
  const keep = two
    ? "keep each person's face, hair, build, and outfit as in their own image, never blending or swapping the two; "
    : cast[0].character
      ? keepIdentity({ ...spec, visualCore: cast[0].visualCore, character: cast[0].character })
      : "";
  const photographed = two && cast.some((member) => member.character?.photographed) ? "match each real person exactly as photographed; " : "";
  const shape = format === "16:9" ? "horizontal 16:9" : "vertical 9:16";
  return lines(
    !drama
      ? FRAME[format].use
      : two
        ? `Intended use: the start frame of a two-person dialogue beat in a ${shape} video.`
        : single
          ? `Intended use: a single in a dialogue scene, the start frame of one person's line in a ${shape} video.`
          : `Intended use: a reaction shot, the start frame of one beat in a ${shape} video.`,
    images(castRefs(spec, cast)),
    scene ? `Scene: ${scene}.` : undefined,
    subjects,
    single
      ? `Framing: a medium close-up; ${cast[0].name} ${lens ? "looks straight into the lens, speaking to the viewer" : "looks just off camera at the person they are talking to, never into the lens"}.`
      : drama
        ? `Framing: ${two ? "a medium two-shot" : "a close-up reaction shot"}; nobody looks at the camera.`
        : "Framing: a medium two-shot.",
    `Action: ${action} ${sentence(visual)}`,
    productLine(spec),
    drama ? "Style: photorealistic, candid live-action look, natural light, real-world textures." : FRAME[format].style,
    `Constraints: ${two ? "one photograph of one moment, not a split screen, collage, or side-by-side panels; " : ""}${keep}${photographed}${inline(onlyDescribedObjects(visual))}; ${product && beat.productVisible ? `${NO_PRODUCT_TEXT}; ` : ""}${NO_TEXT}; ${FRAME[format].chrome}.`,
  );
}

export function gptStillPrompt(spec: StillSpec): string {
  if (spec.recompose) return gptRecomposePrompt(spec);
  const shape = castShape(spec);
  if (shape !== "plain") return gptCastStillPrompt(spec, spec.cast!, shape === "drama");
  const { beat, character, product, set } = spec;
  const format = formatOf(spec);
  // The visual core puts the person in the frame; with no image of them (a bible and no locked
  // face), the subject is described in words alone.
  const inFrame = !!spec.visualCore;
  const visual = product ? withoutProductName(beat.visual, product) : beat.visual;
  const scene = set?.image ? `the place in Image ${set.image}` : set ? clause(set.name) : beat.setting ? clause(beat.setting) : undefined;
  const wearing = spec.wardrobe ? `, wearing ${inline(spec.wardrobe)}` : "";
  let subject: string | undefined;
  if (spec.visualCore) {
    const person = character ? `This is ${who(character)}` : "The only person in the frame";
    subject = `Subject: ${sentence(spec.visualCore)} ${person}${wearing}; ${ACTIONS[format][beat.type]}.`;
  }
  return lines(
    FRAME[format].use,
    images(identityRefs(spec)),
    scene ? `Scene: ${scene}.` : undefined,
    subject,
    `Action: ${inFrame ? "" : `${ACTIONS[format][beat.type]}. `}${sentence(visual)}`,
    productLine(spec),
    FRAME[format].style,
    `Constraints: ${keepIdentity(spec)}${inline(onlyDescribedObjects(visual))}${inFrame || beat.type === "talking" ? "" : "; no faces in frame"}; ${NO_PRODUCT_TEXT}; ${NO_TEXT}; ${FRAME[format].chrome}.`,
  );
}

/**
 * A Short's still from the source video's horizontal still (Image 1): an edit that recomposes the
 * same moment as a vertical frame, extending the scene rather than stretching it.
 */
export function gptRecomposePrompt(spec: StillSpec): string {
  const { beat, character, product } = spec;
  const visual = product ? withoutProductName(beat.visual, product) : beat.visual;
  const subject =
    spec.visualCore && character ? `Subject: ${sentence(spec.visualCore)} This is ${who(character)}${spec.wardrobe ? `, wearing ${inline(spec.wardrobe)}` : ""}.` : undefined;
  return lines(
    "Intended use: a vertical 9:16 version of one moment of a creator's horizontal video, for a Short: the same frame recomposed, not a new scene.",
    images([[1, "the source frame (horizontal); keep this moment, person, product, set, and light"], ...identityRefs(spec)]),
    "Edit: recompose Image 1 as a vertical 9:16 photo with the same person, product, set, light, and moment, reframed with the subject centered and nothing cut off at the head. Extend the scene above and below to fill the taller frame.",
    subject,
    `Moment: ${sentence(visual)}`,
    productLine(spec),
    FRAME["9:16"].style,
    `Constraints: ${keepIdentity(spec)}do not stretch or squash the scene or the person${character || beat.type === "talking" ? "" : "; no faces in frame"}; ${NO_PRODUCT_TEXT}; ${NO_TEXT}; ${FRAME["9:16"].chrome}.`,
  );
}

export function gptRefinePrompt(spec: RefineSpec): string {
  const keep =
    spec.subject === "sheet"
      ? "the three-panel layout, the same person in every panel, the outfit, and the clean seamless background"
      : "the person, the product, the composition, the lighting, and the background";
  return lines(`Edit Image 1: ${sentence(spec.instruction)}`, "Change only this.", `Keep everything else the same: ${keep}.`, `Constraints: ${NO_TEXT}.`);
}
