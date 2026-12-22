/**
 * Prompt templates for every generation step, following the character-bible, ugc-script, and
 * ltx-prompting skills. Pure functions of the bible, product, set, beat, and wardrobe; each result
 * stays under {@link PROMPT_LIMIT} characters for the Z-Image, Qwen Image Edit, Nano Banana, and
 * LTX recipes.
 *
 * Image and video prompts describe the product by appearance only. Its name stays in the brief and
 * script: a model that reads a brand name prints it on the product.
 * @packageDocumentation
 */
import type { ContentFormat, Recompose } from "@creator-lab/core/domain/format";
import type { CharacterBible } from "@creator-lab/core/domain/library";
import type { Beat } from "@creator-lab/core/domain/script";
import { SIDES, castShape, onCameraSpeaker, otherOf, singleToCamera } from "./cast-roles";

/** The longest prompt any template may produce. */
export const PROMPT_LIMIT = 2000;

export const NO_TEXT = "No text, captions, logos, or watermarks in the image.";

/** How a face lock is proposed: four text-to-image candidates, square. */
export const FACE_LOCK = { capability: "text_to_image", aspectRatio: "1:1", count: 4 } as const;

/** How a body reference is proposed: an edit of the locked face, vertical. */
export const BODY_REFERENCE = { capability: "image_edit", aspectRatio: "9:16", count: 2 } as const;

/** Ends a fragment with exactly one period. */
export function sentence(value: string): string {
  const trimmed = value.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/** Drops a trailing period so the fragment can continue with a clause. */
export function clause(value: string): string {
  return value.trim().replace(/[.!]+$/, "");
}

/** A fragment placed mid-sentence: no trailing period, lowercase first letter. */
export function inline(value: string): string {
  const text = clause(value);
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/** Ends every product sentence, so image and video models do not print a name or logo on it. */
export const NO_PRODUCT_TEXT = "no text, lettering, or logo on the product";

/** A product as prompts see it: the card's name (never printed) and, when known, how it looks. */
export interface ProductLook {
  name: string;
  /** What it looks like in plain words, for example "a matte dark green steel bottle with a black cap". */
  appearance?: string;
}

const NOT_BRAND = new Set(["a", "an", "the", "and", "of", "by", "for"]);

/** The leading capitalized words of a product name: "Ridgeline" in "Ridgeline 32 oz insulated bottle". */
function brandWords(name: string): string[] {
  const brand: string[] = [];
  for (const word of name.trim().split(/\s+/)) {
    if (!/^[A-Z]/.test(word)) break;
    brand.push(word);
  }
  return brand;
}

/** The generic part of a product name, without the brand: "32 oz insulated bottle". */
function genericNoun(name: string): string {
  const words = name.trim().split(/\s+/);
  return words.slice(brandWords(name).length).join(" ");
}

function withArticle(noun: string): string {
  if (/^(a|an|the)\s/i.test(noun) || noun.startsWith("<")) return noun;
  return `${/^[aeiou]/i.test(noun) ? "an" : "a"} ${noun}`;
}

/** The product by appearance only: the card's appearance, else its name without the brand, else "the product". */
export function productAppearance(product: ProductLook): string {
  if (product.appearance?.trim()) return withArticle(inline(product.appearance));
  const noun = genericNoun(product.name);
  return noun ? withArticle(noun) : "the product";
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Removes the product's name from free text such as a beat visual: the full name becomes its
 * generic noun ("the Ridgeline 32 oz insulated bottle" reads "the 32 oz insulated bottle"), and brand
 * words are dropped ("the Ridgeline bottle" reads "the bottle"). A name with no generic part is only
 * removed as a whole phrase, so ordinary words are never stripped.
 */
export function withoutProductName(text: string, product: Pick<ProductLook, "name">): string {
  const name = product.name.trim();
  const noun = genericNoun(name) || "product";
  let result = text.replace(new RegExp(`\\b${escapeRegExp(name)}(?:'s)?\\b`, "gi"), noun);
  const brand = brandWords(name);
  if (genericNoun(name)) {
    const phrases = [brand.join(" "), ...brand].filter((phrase) => phrase.length >= 3 && !NOT_BRAND.has(phrase.toLowerCase()));
    for (const phrase of phrases) result = result.replace(new RegExp(`\\b${escapeRegExp(phrase)}(?:'s)?\\b\\s*`, "gi"), "");
  }
  return result.replace(/\s{2,}/g, " ").replace(/\s+([,.;:])/g, "$1").trim();
}

const STRAY_OBJECTS = [
  { word: "bottles", named: /\b(bottles?|tumblers?|flasks?|cans?|cups?|mugs?)\b/i },
  { word: "phones", named: /\b(smart)?phones?\b/i },
  { word: "props", named: /\bprops?\b/i },
] as const;

/**
 * Keeps image models from adding objects. A category the visual names is not forbidden, only capped
 * at what the visual describes, so the line never contradicts the beat.
 */
export function onlyDescribedObjects(visual: string): string {
  const named = STRAY_OBJECTS.filter((entry) => entry.named.test(visual)).map((entry) => entry.word);
  const others = STRAY_OBJECTS.map((entry) => entry.word).filter((word) => !named.includes(word));
  const list = (words: string[]) => (words.length < 3 ? words.join(" or ") : `${words.slice(0, -1).join(", ")}, or ${words.at(-1)}`);
  const parts = [others.length ? `no additional ${list(others)}` : "", named.length ? `no ${list(named)} beyond those described` : ""].filter(Boolean);
  return `Only the objects described; ${parts.join(", and ")}.`;
}

/**
 * A text-to-image product photo from the user's description of how it looks (never its name), for
 * a product card that has no photo yet.
 */
export function productPhotoPrompt(product: ProductLook, setting = "a light wooden kitchen counter by a window"): string {
  return [
    `Product photograph of ${productAppearance(product)}, standing upright on ${inline(setting)}, soft morning light, plain uncluttered background, true to its shape, color, and materials, ${NO_PRODUCT_TEXT}.`,
    "Only the product; no additional bottles, phones, or props.",
    NO_TEXT,
  ].join(" ");
}

/** Background tones for identity references; never white or black. */
export type Backdrop = "gray" | "light";

export const BACKDROPS: Record<Backdrop, string> = {
  gray: "a deep neutral gray (#3a3a3c) seamless background",
  light: "a light warm neutral seamless background (light greige, roughly #d8d2c8)",
};

/** Short names for telling the user which background a proposal uses. */
export const BACKDROP_NAMES: Record<Backdrop, string> = { gray: "deep neutral gray", light: "light warm neutral" };

/** Athleticwear colors that contrast with each background. */
export const ATHLETICWEAR: Record<Backdrop, string> = { gray: "navy", light: "charcoal" };

export const CONTRAST = "The outfit must contrast clearly with the background so the silhouette reads.";

/** Added whenever the person's face reference is an uploaded photo of a real person. */
export const PHOTO_MATCH = "Match the real person's features exactly as photographed.";

/** Whether the identity comes from a real person's uploaded photo rather than a generated face. */
export interface IdentitySource {
  photographed?: boolean;
}

const DARK_GARMENT = /\b(gr[ae]y|charcoal|black|dark)\b/i;

/**
 * The background for a garment: gray, charcoal, black, or dark clothing goes on the light warm
 * background (a gray tee on gray loses the silhouette); everything else on deep neutral gray.
 */
export function backdropFor(garment: string): Backdrop {
  return DARK_GARMENT.test(garment) ? "light" : "gray";
}

/** Which background a reference prompt asked for, for proposal copy; undefined for other prompts. */
export function backdropOf(prompt: string): Backdrop | undefined {
  if (prompt.includes("#d8d2c8")) return "light";
  if (prompt.includes("#3a3a3c")) return "gray";
  return undefined;
}

/** The top the face lock shows at the shoulders; navy reads against the deep gray background. */
export const FACE_GARMENT = "a plain fitted navy crew-neck top";

/**
 * The face lock prompt. Z-Image ignores "three-quarter view" on its own, so the turn is spelled
 * out as a thirty-degree head turn with what it does to the cheek and ear. The background follows
 * the garment at the shoulders.
 */
export function facePrompt(bible: Pick<CharacterBible, "visualCore">, garment: string = FACE_GARMENT): string {
  return [
    sentence(bible.visualCore),
    `Portrait, head and shoulders, wearing ${inline(garment)}, head turned about thirty degrees to the left so the far cheek narrows and the near ear shows, eyes toward the camera, neutral expression with a hint of a smile, soft natural window light, ${BACKDROPS[backdropFor(garment)]}, no accessories beyond those described, photographic, 85mm look.`,
    CONTRAST,
    NO_TEXT,
  ].join(" ");
}

/**
 * The face lock prompt for Krea 2, whose Qwen3-VL text encoder reads natural descriptive sentences
 * rather than comma-separated tags. Same content as {@link facePrompt}: the thirty-degree turn is
 * still spelled out by its effects on the cheek, ear, and nose.
 */
export function kreaFacePrompt(bible: Pick<CharacterBible, "visualCore">, garment: string = FACE_GARMENT): string {
  return [
    sentence(bible.visualCore),
    `This is a photographic head-and-shoulders portrait of the person wearing ${inline(garment)}.`,
    "The head is turned about thirty degrees to the left, so the far cheek narrows, the near ear shows, and the nose sits just off the center of the face, while the eyes look back toward the camera.",
    "The expression is neutral with a hint of a smile.",
    `Soft natural window light falls across the face, and behind the person is ${BACKDROPS[backdropFor(garment)]}.`,
    "There are no accessories beyond those described.",
    "It looks like an 85mm portrait photograph, with natural skin texture and sharp focus on the eyes.",
    CONTRAST,
    NO_TEXT,
  ].join(" ");
}

/** The face lock prompt written for a recipe: Krea 2 graphs get sentences, every other recipe the standard prompt. */
export function faceLockPrompt(bible: Pick<CharacterBible, "visualCore">, recipeId: string | undefined, garment: string = FACE_GARMENT): string {
  return recipeId?.startsWith("krea-2-") ? kreaFacePrompt(bible, garment) : facePrompt(bible, garment);
}

/**
 * The body reference prompt, an edit of the locked face (the only reference image). Navy
 * athleticwear on deep gray by default, or charcoal on the light background.
 */
export function bodyPrompt(bible: Pick<CharacterBible, "build">, backdrop: Backdrop = "gray", source: IdentitySource = {}): string {
  return [
    "Same person as the reference image, identical face and hair.",
    source.photographed ? PHOTO_MATCH : "",
    `Build: ${sentence(bible.build)}`,
    `Three-quarter view full-body standing pose, body turned about thirty degrees from the camera, relaxed, arms at sides, fitted ${ATHLETICWEAR[backdrop]} athleticwear (plain fitted tee and leggings or shorts), simple trainers, head to toe inside the frame, ${BACKDROPS[backdrop]}, even soft light, photographic.`,
    CONTRAST,
    NO_TEXT,
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * The reference sheet prompt from the character-bible skill, with the background chosen from the
 * wardrobe so the outfit contrasts with it.
 */
export function referenceSheetPrompt(bible: Pick<CharacterBible, "visualCore">, wardrobe: string, source: IdentitySource = {}): string {
  return [
    `Character reference sheet of one consistent person, on ${BACKDROPS[backdropFor(wardrobe)].replace("seamless background", "seamless studio background")}, clean editorial layout in three vertical columns read left to right, identical identity, lighting, and color grading in every panel.`,
    "Column 1, largest, about a third of the width: chest-up portrait turned slightly off frontal, sharp focus on the eyes, iris color clearly visible, soft catchlights in both eyes, natural skin texture with subtle imperfections, no mirror symmetry.",
    "Column 2: full-body front view, relaxed standing pose, arms slightly away from the body, head to toe inside the frame with even margins.",
    "Column 3: full-body back view, same pose mirrored, showing hair fall, posture, and garment fit.",
    `The person is the person in reference image 1 (face, hair, skin, eyes) with the build of reference image 2. ${sentence(bible.visualCore)} Wardrobe in every panel: ${clause(wardrobe)}. ${CONTRAST}${source.photographed ? ` ${PHOTO_MATCH}` : ""}`,
    "Soft even studio light, large diffused key with gentle fill, neutral white balance, true-to-life skin, 85mm look, tack-sharp detail. No text, no labels, no logos, no colored rim light, no 3D render look.",
  ].join("\n");
}

export interface StillPromptParts {
  beat: Beat;
  bible?: Pick<CharacterBible, "visualCore">;
  wardrobe?: string | null;
  /**
   * How the character is referenced: one sheet, or a face plus an optional body image.
   * `photographed` marks a real person whose face reference is an uploaded photo.
   */
  character?: ({ mode: "sheet"; image: number } | { mode: "face"; face: number; body?: number }) & IdentitySource;
  product?: ProductLook & { image?: number };
  /** A Library set, referenced by image number when it has one; `photo` marks a real place's photo. */
  set?: { name: string; image?: number; photo?: boolean };
  /** The content piece's shape: a vertical Ad or Short (the default) or a horizontal Video. */
  format?: ContentFormat;
  /** A Short's still remade from the source video's approved horizontal still, which is reference image 1. */
  recompose?: Recompose;
  /**
   * The beat's named cast, in frame order: each person's name, identity, wardrobe, reference images,
   * and whether they speak the line. With `episode`, the prompt is {@link castStillPrompt}'s drama
   * shot; without it, two people are a pair in the piece's own look, and one person is the ordinary
   * prompt from `bible`, `wardrobe`, and `character`, which hold that person (`./cast-roles`).
   */
  cast?: StillCastMember[];
  /** A Microdrama episode's still (the spec's `episode` marker, A51): a cast renders as a drama shot. */
  episode?: boolean;
}

/** One person in frame on a beat that names its cast. */
export interface StillCastMember {
  name: string;
  visualCore: string;
  wardrobe?: string | null;
  character?: StillPromptParts["character"];
  speaks?: boolean;
}

const STILL_FRAMING: Record<ContentFormat, Record<Beat["type"], string>> = {
  "9:16": {
    talking: "Mid-sentence, talking to a phone camera held at arm's length, relaxed natural expression, mouth slightly open as if speaking.",
    broll: "Close detail shot.",
    textcard: "Simple uncluttered composition with calm empty space in the upper third for a caption added later.",
  },
  "16:9": {
    talking: "Mid-sentence, talking to a camera at eye level, framed from the chest up near the center of the frame, relaxed natural expression, mouth slightly open as if speaking.",
    broll: "Close detail shot.",
    textcard: "Simple uncluttered composition with calm empty space across the lower third for a caption added later.",
  },
};

/** The frame's shape and look: the same candid creator look in both formats. */
const STILL_LOOK: Record<ContentFormat, string> = {
  "9:16": "Vertical 9:16 phone photo, natural light, candid UGC look. The photo itself, full frame, not a screenshot: no camera app interface, buttons, icons, or phone frame.",
  "16:9": "Horizontal 16:9 video frame, natural light, candid creator look. The photo itself, full frame, not a screenshot: no camera app or video player interface, buttons, icons, or screen frame.",
};

/**
 * The recompose instruction for a Short's still (PRD F14): the moment in reference image 1, the
 * source video's approved horizontal still, made vertical by extending the scene, never by
 * stretching it or cropping the person.
 */
export const RECOMPOSE = [
  "Recompose reference image 1 as a vertical 9:16 photo of the same moment.",
  "Keep the same person, product, set, light, and moment as image 1, reframed with the subject centered and nothing cut off at the head.",
  "Extend the scene above and below to fill the taller frame; do not stretch or squash it.",
].join(" ");

/**
 * A start-frame prompt for one beat. Reference images are numbered as the tool attaches them: the
 * approved sheet as image 1 (or the face, then the body), then the product, then the set. The
 * framing and the look follow the format (vertical by default); a recompose renders
 * {@link recomposePrompt} instead. A person in the frame with no reference image (a bible and no
 * locked face) is described from the visual core and the wardrobe.
 */
export function stillPrompt(parts: StillPromptParts): string {
  if (parts.recompose) return recomposePrompt(parts);
  const shape = castShape(parts);
  if (shape !== "plain") return castStillPrompt({ ...parts, cast: parts.cast! }, shape === "drama");
  const { beat, bible, character, product } = parts;
  const format = parts.format ?? "9:16";
  const lines: string[] = [...stillIdentity(parts), ...stillDescribedPerson(parts)];
  const visual = product ? withoutProductName(beat.visual, product) : beat.visual;
  lines.push(STILL_FRAMING[format][beat.type], sentence(visual));
  lines.push(...stillSettingAndProduct(parts));
  lines.push(onlyDescribedObjects(visual));
  if (!character && !bible && beat.type !== "talking") lines.push("No faces in frame.");
  lines.push(STILL_LOOK[format], NO_TEXT);
  if (bible && character) lines.push(...stillPreserve(character));
  return lines.join(" ");
}

/**
 * A Short's still regenerated from the source video's approved horizontal still (reference image 1):
 * the same moment recomposed as a vertical frame. The other references (sheet or face and body,
 * product, set) follow it and keep identity and product exact while the scene is extended.
 */
export function recomposePrompt(parts: StillPromptParts): string {
  const { beat, bible, character, product } = parts;
  const visual = product ? withoutProductName(beat.visual, product) : beat.visual;
  const lines: string[] = [RECOMPOSE, ...stillIdentity(parts), `The moment: ${sentence(visual)}`, ...stillSettingAndProduct(parts)];
  if (!character && beat.type !== "talking") lines.push("No faces in frame.");
  lines.push(STILL_LOOK["9:16"], NO_TEXT);
  if (bible && character) lines.push(...stillPreserve(character));
  return lines.join(" ");
}

function stillIdentity({ bible, character, wardrobe }: StillPromptParts): string[] {
  if (!bible || !character) return [];
  const wearing = wardrobe ? `, wearing ${inline(wardrobe)}` : "";
  if (character.mode === "sheet") return [sentence(bible.visualCore), `The person shown in the character reference sheet, reference image ${character.image}${wearing}.`];
  const body = character.body ? ` with the build of reference image ${character.body}` : "";
  return [sentence(bible.visualCore), `The person in reference image ${character.face}${body}${wearing}.`];
}

/**
 * The person in words when the spec puts them in the frame (the bible is passed) but no image of
 * them exists yet, as when a linked character has a bible and no locked face: the visual core and
 * the project wardrobe carry the identity. Nothing when a reference image does.
 */
function stillDescribedPerson({ bible, character, wardrobe }: StillPromptParts): string[] {
  if (!bible || character) return [];
  const wearing = wardrobe ? `, wearing ${inline(wardrobe)}` : "";
  return [sentence(bible.visualCore), `The only person in the frame${wearing}.`];
}

function stillSettingAndProduct({ beat, product, set }: StillPromptParts): string[] {
  const lines: string[] = [];
  if (set?.image && set.photo) lines.push(`Setting: the place in reference image ${set.image} (${inline(set.name)}), matching its layout, furniture, and lighting.`);
  else if (set?.image) lines.push(`Setting: the location in reference image ${set.image}, ${inline(set.name)}.`);
  else if (set) lines.push(`Setting: ${clause(set.name)}.`);
  else if (beat.setting) lines.push(`Setting: ${clause(beat.setting)}.`);
  if (product && beat.productVisible) {
    const subject = product.image ? `The product in reference image ${product.image}` : "The product";
    lines.push(`${subject} is ${productAppearance(product)}, clearly visible, true to its shape, color, and materials, ${NO_PRODUCT_TEXT}.`);
  } else if (product?.image) {
    lines.push(`The product in reference image ${product.image} stays out of this shot.`);
  }
  return lines;
}

function stillPreserve(character: NonNullable<StillPromptParts["character"]>): string[] {
  const keep =
    character.mode === "sheet"
      ? "Preserve the person's identity, face, hair, build, and wardrobe exactly as in the sheet."
      : `Preserve the person's identity, face, and hair exactly as in reference image ${character.face}.`;
  return character.photographed ? [keep, PHOTO_MATCH] : [keep];
}

/** A scene's look: the same candid frame as a creator's, without the creator talking to the lens. */
const SCENE_LOOK: Record<ContentFormat, string> = {
  "9:16": "Vertical 9:16 photo, natural light, a candid live-action look, full frame, with no camera app interface or phone frame.",
  "16:9": "Horizontal 16:9 video frame, natural light, a candid live-action look, full frame, with no video player interface or screen frame.",
};

/** Two people are composed into one picture, never two pictures side by side. */
export const ONE_FRAME = "One photograph of one moment in one place, not a split screen, collage, or side-by-side panels.";

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/** What each reference image of a cast member is, in the order the tool attached them. */
function castReferenceClauses(member: StillCastMember): string[] {
  const reference = member.character;
  if (!reference) return [];
  if (reference.mode === "sheet") return [`reference image ${reference.image} is ${member.name}'s character reference sheet`];
  return [`reference image ${reference.face} is ${member.name}'s face`, ...(reference.body ? [`reference image ${reference.body} is ${member.name}'s full body`] : [])];
}

/** Which reference image is which person, and who has none (described in words only). */
export function castReferenceLine(cast: readonly StillCastMember[]): string {
  const clauses = cast.flatMap(castReferenceClauses);
  const unseen = cast.filter((member) => !member.character).map((member) => `${member.name} has no reference image and is described in words only.`);
  return [clauses.length ? `${capitalize(clauses.join("; "))}.` : "", ...unseen].filter(Boolean).join(" ");
}

/**
 * A cast member's identity in one clause, starting with their name: the visual core as it is when it
 * names them (bibles start it with the name), else the name followed by it.
 */
export function castCore(member: { name: string; visualCore: string }): string {
  const core = clause(member.visualCore);
  const first = member.name.trim().split(/\s+/)[0] ?? "";
  return first && core.toLowerCase().includes(first.toLowerCase()) ? core : `${member.name}, ${inline(core)}`;
}

/** Who speaks and how the listener reacts, or that no one in frame speaks; nobody looks into the lens. */
function castAction(cast: readonly StillCastMember[], speaker: number, toCamera = false): string {
  if (toCamera) return `${cast[0].name} is speaking straight into the lens, eyes on the camera, mouth slightly open mid-sentence, as if confiding in the viewer.`;
  if (cast.length === 1 && speaker === 0) return `${cast[0].name} is speaking to someone just off camera, eyes on them just to one side of the lens, mouth slightly open mid-sentence, never looking into the camera.`;
  if (cast.length === 1) return `${cast[0].name} is not speaking: mouth closed, a small natural reaction on the face, not looking at the camera.`;
  if (speaker < 0) return "Neither is speaking: both have their mouths closed and natural expressions, and neither looks at the camera.";
  const talker = cast[speaker].name;
  const listener = cast[otherOf(speaker)].name;
  return `${talker} is speaking to ${listener}, turned toward ${listener}, mouth slightly open mid-sentence. ${listener} listens, mouth closed, eyes on ${talker}, with a small natural reaction. Neither looks at the camera.`;
}

/** How the speaker of a pair outside an episode talks: to the camera, as the piece's creator does. */
const PAIR_TALK: Record<ContentFormat, string> = {
  "9:16": "mid-sentence, talking to a phone camera held at arm's length, relaxed natural expression, mouth slightly open as if speaking",
  "16:9": "mid-sentence, talking to a camera at eye level, relaxed natural expression, mouth slightly open as if speaking",
};

/** Two people in another piece's look: the speaker talks to the camera, the other is beside them, quiet. */
function pairAction(cast: readonly StillCastMember[], speaker: number, format: ContentFormat): string {
  if (speaker < 0) return "Neither is speaking: both have their mouths closed and natural expressions.";
  const talker = cast[speaker].name;
  const listener = cast[otherOf(speaker)].name;
  return `${talker} is ${PAIR_TALK[format]}. ${listener} is beside ${talker}, not speaking: mouth closed, eyes on ${talker}, with a small natural reaction.`;
}

/**
 * The start frame of a beat whose named cast shapes it (see `./cast-roles`). In an episode (`drama`,
 * the default): two people in one frame, one person talking to someone just off camera (a single),
 * or one person reacting in silence, in a live-action scene's look. Outside one: two people in the
 * piece's own look, the speaker talking to the camera and the other beside them. Which reference
 * image is which person comes first, in the order the references are sent; then each person in frame
 * order, left to right, with their own identity and wardrobe; who speaks and how the other reacts;
 * the beat; one frame, never a split screen; and each identity kept apart.
 */
export function castStillPrompt(parts: StillPromptParts & { cast: StillCastMember[] }, drama = true): string {
  const { beat, product, cast } = parts;
  const format = parts.format ?? "9:16";
  const visual = product ? withoutProductName(beat.visual, product) : beat.visual;
  const two = cast.length > 1;
  const person = (member: StillCastMember) => `${castCore(member)}${member.wardrobe ? `, wearing ${inline(member.wardrobe)}` : ""}`;
  const lines: string[] = [];
  if (two) lines.push(`Two people in one ${format === "16:9" ? "horizontal" : "vertical"} frame.`);
  const references = castReferenceLine(cast);
  if (references) lines.push(references);
  if (two) cast.forEach((member, index) => lines.push(`${capitalize(SIDES[index])}: ${person(member)}.`));
  else lines.push(`${person(cast[0])}, the only person in the frame.`);
  const speaker = onCameraSpeaker(cast, beat.type);
  lines.push(two ? "A medium two-shot." : speaker === 0 ? "A medium close-up." : "A close-up reaction shot.");
  lines.push(drama ? castAction(cast, speaker, singleToCamera(cast, beat)) : pairAction(cast, speaker, format), sentence(visual));
  lines.push(...stillSettingAndProduct(parts));
  lines.push(onlyDescribedObjects(visual));
  if (two) lines.push(ONE_FRAME);
  lines.push(drama ? SCENE_LOOK[format] : STILL_LOOK[format], NO_TEXT);
  const seen = cast.filter((member) => member.character);
  if (two && seen.length) {
    lines.push("Keep each person's face, hair, build, and wardrobe exactly as in their own reference images, never blending or swapping the two.");
    if (seen.some((member) => member.character?.photographed)) lines.push(PHOTO_MATCH);
  } else if (!two && cast[0].character) {
    lines.push(...stillPreserve(cast[0].character));
  }
  return lines.join(" ");
}

export interface ClipPromptParts {
  /** The project's product: its name is removed from the visual, and a visible product is held steady by reference to the still. */
  product?: ProductLook;
  /** The speech comes from a recording (speech to video), so the prompt describes the delivery and never quotes the line. */
  speech?: boolean;
  /** The content piece's shape: a vertical Ad or Short (the default) or a horizontal Video. */
  format?: ContentFormat;
  /**
   * The beat's named cast in frame order: with `episode`, the prompt is {@link castClipPrompt}'s
   * drama shot; without it, two people are a pair in the piece's own look and one person is the
   * ordinary prompt (`./cast-roles`).
   */
  cast?: { name: string; speaks?: boolean }[];
  /** A Microdrama episode's clip (the spec's `episode` marker, A51): a cast renders as a drama shot. */
  episode?: boolean;
}

/**
 * How a talking clip is filmed in each format, in the same candid creator look: a phone at arm's
 * length for a vertical piece, a steady camera at eye level for a horizontal one.
 */
const TALKING_CAMERA: Record<ContentFormat, { lens: string; framing: string }> = {
  "9:16": { lens: "the phone camera", framing: "Handheld phone framing with a subtle natural sway" },
  "16:9": { lens: "the camera", framing: "A steady eye-level camera on a tripod keeps the framing of the start image" },
};

/**
 * Opens every LTX image-to-video prompt. The still carries the person, wardrobe, product, set, and
 * light, so the prompt carries only what changes; re-describing what is visible makes the model
 * render it twice (the official LTX I2V guidance: describe what happens next).
 */
export const START_IMAGE = "Use the provided start image as the first frame.";

/**
 * How a drama shot (a beat whose cast shapes it) is filmed: a camera at eye level that keeps the
 * framing of the start image, never a phone held by the person in frame.
 */
const DRAMA_CAMERA: Record<ContentFormat, string> = {
  "9:16": "A handheld camera at eye level keeps the framing of the start image with a subtle natural sway",
  "16:9": "A steady eye-level camera keeps the framing of the start image",
};

/** LTX's duration predictor adds no pauses or slow motion of its own when told the pace. */
const REAL_TIME = "no cuts, natural real-time speed";

/**
 * An LTX image-to-video prompt for one beat, written as one present-tense paragraph: the start-image
 * anchor, one action, the camera once, the spoken line in quotes after a delivery cue on talking
 * beats, then ambience and music. It names no traits, wardrobe, or product look (the still shows
 * them) and no negatives: the distilled graph samples at CFG 1, where a negative prompt does nothing.
 * The talking camera follows the format; b-roll and text cards read the same in both.
 *
 * Speech mode (the sound is a supplied recording): the paragraph the B40 spike sent unchanged to LTX
 * 2.5 audio to video, where the lips followed the speech in every clip (docs/VERIFICATION.md,
 * 2026-12-21 12:41): delivery, gesture, and framing, no ambience line (the sound is the recording).
 * It never names the words (naming them is untried, TASKS C20).
 */
export function clipPrompt(beat: Beat, parts: ClipPromptParts = {}): string {
  const shape = castShape(parts);
  if (shape !== "plain") return castClipPrompt(beat, { ...parts, cast: parts.cast! }, shape === "drama");
  const ambient = beat.setting ? clause(beat.setting) : "the room";
  const { product } = parts;
  const visual = product ? withoutProductName(beat.visual, product) : beat.visual;
  const hold = product && beat.productVisible ? "The product keeps the shape and proportions it has in the start image, its front toward the camera." : "";
  if (beat.type === "talking") {
    const line = /[.!?]$/.test(beat.spokenLine.trim()) ? beat.spokenLine.trim() : `${beat.spokenLine.trim()}.`;
    const camera = TALKING_CAMERA[parts.format ?? "9:16"];
    return [
      START_IMAGE,
      parts.speech
        ? `The person in the start image looks into ${camera.lens} and talks naturally, mouth and expression following the voice, with small natural head movement.`
        : `The person in the start image looks into ${camera.lens}, smiles easily, and says in a relaxed, natural voice, "${line}" A small nod follows the last word.`,
      hold,
      `${camera.framing}, ${REAL_TIME}.`,
      parts.speech ? "" : `Quiet ambient sound of ${ambient}, no music.`,
    ]
      .filter(Boolean)
      .join(" ");
  }
  if (beat.type === "broll") {
    return [
      START_IMAGE,
      `${sentence(visual)} One simple motion, ${REAL_TIME}.`,
      hold,
      "The camera pushes in slowly and stops on a steady close-up.",
      `Ambient sound of ${ambient}, no dialogue, no music.`,
    ]
      .filter(Boolean)
      .join(" ");
  }
  return [
    START_IMAGE,
    "The scene stays almost still with very subtle natural motion.",
    hold,
    `The camera holds a static shot, ${REAL_TIME}.`,
    `Soft ambient sound of ${ambient}, no dialogue, no music.`,
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * An LTX clip for a beat whose named cast shapes it (see `./cast-roles`), in the clip paragraph's
 * grammar, filmed as a drama shot (a camera at eye level, never the person's phone). One person
 * talking (a single): they look just off camera at the person they are talking to, never into the
 * lens; with supplied speech it is C19's paragraph with that eyeline in place of the lens, and like
 * it never names the words, so every segment of a clip made from a read gets the same paragraph.
 * Two people in frame on a talking beat: the person on the speaker's side of the start
 * image (cast order is left to right) speaks to the other, who listens with a closed mouth; only
 * one person speaks. With supplied speech it is the paragraph C19 pinned, with only what a second
 * person needs: which person talks (by side, to the other instead of the lens) and the listener's
 * sentence. With no on-camera line (b-roll, a text card), everyone in frame stays silent. The
 * people are placed by side only: names and looks are never restated, the start image carries them.
 *
 * Outside an episode (`drama` false, two people in frame): the speaker's side talks into the camera
 * as the piece's creator would, in its talking camera, and the other stays quiet beside them; a
 * silent beat reads as it does in an episode.
 */
export function castClipPrompt(beat: Beat, parts: ClipPromptParts & { cast: { name: string; speaks?: boolean }[] }, drama = true): string {
  const ambient = beat.setting ? clause(beat.setting) : "the room";
  const { product, cast } = parts;
  const visual = product ? withoutProductName(beat.visual, product) : beat.visual;
  const hold = product && beat.productVisible ? "The product keeps the shape and proportions it has in the start image, its front toward the camera." : "";
  const speaker = onCameraSpeaker(cast, beat.type);
  const camera = DRAMA_CAMERA[parts.format ?? "9:16"];
  if (speaker >= 0 && cast.length === 1) {
    const line = /[.!?]$/.test(beat.spokenLine.trim()) ? beat.spokenLine.trim() : `${beat.spokenLine.trim()}.`;
    const lens = singleToCamera(cast, beat);
    return [
      START_IMAGE,
      lens
        ? parts.speech
          ? "The person in the start image looks straight into the lens and talks naturally, mouth and expression following the voice, with small natural head movement."
          : `The person in the start image looks straight into the lens and says in a natural, conversational voice, "${line}" A short pause follows the last word.`
        : parts.speech
          ? "The person in the start image looks just off camera at the person they are talking to and talks naturally, mouth and expression following the voice, with small natural head movement, never looking into the lens."
          : `The person in the start image looks just off camera at the person they are talking to and says in a natural, conversational voice, "${line}" A short pause follows the last word; they never look into the lens.`,
      hold,
      `${camera}, ${REAL_TIME}.`,
      parts.speech ? "" : `Quiet ambient sound of ${ambient}, no music.`,
    ]
      .filter(Boolean)
      .join(" ");
  }
  if (speaker >= 0 && !drama) {
    const talker = SIDES[speaker];
    const listener = SIDES[otherOf(speaker)];
    const line = /[.!?]$/.test(beat.spokenLine.trim()) ? beat.spokenLine.trim() : `${beat.spokenLine.trim()}.`;
    const talking = TALKING_CAMERA[parts.format ?? "9:16"];
    return [
      START_IMAGE,
      parts.speech
        ? `The person ${talker} of the start image looks into ${talking.lens} and talks naturally, mouth and expression following the voice, with small natural head movement.`
        : `The person ${talker} of the start image looks into ${talking.lens}, smiles easily, and says in a relaxed, natural voice, "${line}" A small nod follows the last word.`,
      parts.speech
        ? `The person ${listener} stays quiet beside them with a closed mouth, reacting only with the eyes and a small nod.`
        : `The person ${listener} stays quiet beside them, mouth closed and eyes on the speaker; only the person ${talker} speaks.`,
      hold,
      `${talking.framing}, ${REAL_TIME}.`,
      parts.speech ? "" : `Quiet ambient sound of ${ambient}, no music.`,
    ]
      .filter(Boolean)
      .join(" ");
  }
  if (speaker >= 0) {
    const talker = SIDES[speaker];
    const listener = SIDES[otherOf(speaker)];
    const line = /[.!?]$/.test(beat.spokenLine.trim()) ? beat.spokenLine.trim() : `${beat.spokenLine.trim()}.`;
    return [
      START_IMAGE,
      parts.speech
        ? `The person ${talker} of the start image turns to the person ${listener} and talks naturally, mouth and expression following the voice, with small natural head movement.`
        : `The person ${talker} of the start image turns slightly toward the person ${listener} and says in a natural, conversational voice, "${line}" A short pause follows the last word.`,
      parts.speech
        ? `The person ${listener} listens in silence with a closed mouth, reacting only with the eyes and a small nod.`
        : `The person ${listener} listens without speaking, mouth closed and eyes on the speaker, with a small natural reaction; only the person ${talker} speaks.`,
      hold,
      `${camera}, ${REAL_TIME}.`,
      parts.speech ? "" : `Quiet ambient sound of ${ambient}, no music.`,
    ]
      .filter(Boolean)
      .join(" ");
  }
  const silent =
    cast.length > 1
      ? "Both people stay silent with their mouths closed, reacting only with their faces and eyes."
      : "The person in the start image stays silent with a closed mouth, reacting only with the face and eyes.";
  if (beat.type === "textcard") {
    return [START_IMAGE, "The scene stays almost still with very subtle natural motion.", silent, hold, `The camera holds a static shot, ${REAL_TIME}.`, `Soft ambient sound of ${ambient}, no dialogue, no music.`]
      .filter(Boolean)
      .join(" ");
  }
  return [START_IMAGE, `${sentence(visual)} One simple motion, ${REAL_TIME}.`, silent, hold, "The camera pushes in slowly and stops on a steady close-up.", `Ambient sound of ${ambient}, no dialogue, no music.`]
    .filter(Boolean)
    .join(" ");
}

/**
 * The full talking take of a take-then-cutaways Ad, in the clip paragraph's grammar: the creator
 * says every line of the script, in order, in one continuous shot from the opening still. B-roll is
 * cut over some lines at export, so the take never has to show them.
 */
export function takePrompt(spec: { setting: string; lines: { text: string }[]; product?: ProductLook }): string {
  const ambient = spec.setting ? clause(spec.setting) : "the room";
  const quoted = spec.lines.map(({ text }) => {
    const line = text.trim();
    return `"${/[.!?]$/.test(line) ? line : `${line}.`}"`;
  });
  return [
    START_IMAGE,
    `The person in the start image looks into the phone camera and talks to it in one continuous take, like a friend recommending something, in a relaxed, natural voice: ${quoted.join(" ")}`,
    "A short natural pause between sentences, small head movements and easy hand gestures.",
    spec.product ? "The product keeps the shape and proportions it has in the start image." : "",
    `Handheld phone framing with a subtle natural sway, ${REAL_TIME}.`,
    `Quiet ambient sound of ${ambient}, no music.`,
  ]
    .filter(Boolean)
    .join(" ");
}

/** A refinement edit that changes one thing and keeps the rest; sheets also keep their layout. */
export function refinePrompt(instruction: string, kind: "still" | "sheet" = "still"): string {
  const keep =
    kind === "sheet"
      ? "Keep the three-panel layout, the same person in every panel, the wardrobe, and the clean seamless background otherwise identical."
      : "Keep the person, product, composition, lighting, and background otherwise identical.";
  return `${clause(instruction)}. Change only that. ${keep} ${NO_TEXT}`;
}
