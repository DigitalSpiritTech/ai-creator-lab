/**
 * The shot spec: what the creative step decided a generation should show, independent of the model
 * that will make it. Every generation tool writes one; the recipe's prompt renderer turns it into a
 * native prompt (`src/server/tools/render.ts`). Changing the recipe on a proposal card, or
 * "Regenerate with..." on a rejected candidate, re-renders the same spec for another model, so no
 * step is re-briefed.
 *
 * Content rules carried by the spec itself: identity comes only from the saved bible (`visualCore`,
 * `build`, wardrobe, voice), the product only from its card (name, which renderers remove, and the
 * appearance line), and image references by their position in the proposal's reference list.
 * @packageDocumentation
 */
import { z } from "zod";
import { IdSchema, text } from "./common";
import { ContentFormatSchema, RecomposeSchema } from "./format";
import { BeatSchema, MAX_IN_FRAME } from "./script";

/** A reference image by its 1-based position in the proposal's references. */
const ImageNumberSchema = z.number().int().min(1).max(16);

/** A product as prompts see it: the card's name (never printed) and its appearance line. */
export const SpecProductSchema = z
  .object({
    name: text(120),
    appearance: z.string().trim().max(300).optional(),
  })
  .strict();
export type SpecProduct = z.infer<typeof SpecProductSchema>;

export const BackdropSchema = z.enum(["gray", "light"]);

/** A face lock from text: the bible's visual core and the top shown at the shoulders. */
const FaceSpecSchema = z.object({ kind: z.literal("face"), visualCore: text(600), garment: text(200) }).strict();

/** A full-body reference made from the locked face (reference image `face`). */
const BodySpecSchema = z
  .object({
    kind: z.literal("body"),
    build: text(300),
    backdrop: BackdropSchema,
    face: ImageNumberSchema.default(1),
    photographed: z.boolean().default(false),
  })
  .strict();

/** The project's reference sheet from the locked face and body in the project's wardrobe. */
const SheetSpecSchema = z
  .object({
    kind: z.literal("sheet"),
    visualCore: text(600),
    wardrobe: text(300),
    face: ImageNumberSchema.default(1),
    body: ImageNumberSchema.default(2),
    photographed: z.boolean().default(false),
  })
  .strict();

/** A product photo from the card's appearance line, standing in a setting. */
const ProductPhotoSpecSchema = z
  .object({ kind: z.literal("product_photo"), product: SpecProductSchema, setting: text(200).optional() })
  .strict();

const StillCharacterSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("sheet"), image: ImageNumberSchema, photographed: z.boolean().default(false) }).strict(),
  z.object({ mode: z.literal("face"), face: ImageNumberSchema, body: ImageNumberSchema.optional(), photographed: z.boolean().default(false) }).strict(),
]);

/**
 * One character in frame on a beat that names its cast (Microdrama, A47): its name and identity
 * from its bible, this project's wardrobe, its reference images in the proposal (this project's
 * sheet, or its face and body), and whether it speaks the beat's line.
 */
const StillCastMemberSchema = z
  .object({
    name: text(80),
    visualCore: text(600),
    wardrobe: z.string().trim().max(300).nullable().default(null),
    character: StillCharacterSchema.optional(),
    speaks: z.boolean().default(false),
  })
  .strict();

/** One beat's start frame: the beat, and the character, product, and set references it uses. */
const StillSpecSchema = z
  .object({
    kind: z.literal("still"),
    beat: BeatSchema,
    /** The bible's visual core, present when the character is in the frame. */
    visualCore: text(600).optional(),
    wardrobe: z.string().trim().max(300).nullable().default(null),
    character: StillCharacterSchema.optional(),
    /**
     * Set only when the beat names its cast: every character in frame, in `inFrame` order, with its
     * references. The first is also in `visualCore`, `wardrobe`, and `character`, so a renderer that
     * reads only those still describes the first character in frame.
     */
    cast: z.array(StillCastMemberSchema).min(1).max(MAX_IN_FRAME).optional(),
    product: SpecProductSchema.extend({ image: ImageNumberSchema.optional() }).strict().optional(),
    set: z.object({ name: text(120), image: ImageNumberSchema.optional(), photo: z.boolean().default(false) }).strict().optional(),
    /** The frame's shape: the content piece's format. */
    format: ContentFormatSchema.default("9:16"),
    /** A Short's still remade from the source video's approved still (reference image 1). */
    recompose: RecomposeSchema.optional(),
    /**
     * `true` on a Microdrama episode's still (A51), set by `compose_still` for an episode and for
     * nothing else, so a renderer frames an episode's shot as drama by this and not by a beat
     * happening to name a cast. Absent on every other piece's spec.
     */
    episode: z.literal(true).optional(),
  })
  .strict();

/** A text-guided edit of one image (reference image 1) that keeps everything else. */
const RefineSpecSchema = z
  .object({ kind: z.literal("refine"), instruction: text(1000), subject: z.enum(["still", "sheet"]).default("still") })
  .strict();

/** The character as a video model may need it; base modes anchor to the first frame instead of restating it. */
const ClipCharacterSchema = z
  .object({
    name: text(80),
    visualCore: text(600),
    wardrobe: text(300),
    /** How the voice sounds, from the bible. */
    voice: z.string().trim().max(200).optional(),
  })
  .strict();

/** One character in frame on a clip whose beat names its cast, and whether it speaks the line. */
const ClipCastMemberSchema = ClipCharacterSchema.extend({ speaks: z.boolean().default(false) }).strict();

/** One beat's clip from its approved still (reference 1), with an ending frame or a voice take. */
const ClipSpecSchema = z
  .object({
    kind: z.literal("clip"),
    beat: BeatSchema,
    mode: z.enum(["start", "first_last", "speech"]).default("start"),
    durationSeconds: z.number().positive().max(15),
    /** The character who speaks (the beat's speaker, else the project's first character). */
    character: ClipCharacterSchema.optional(),
    /** Set only when the beat names its cast: every character in frame, in `inFrame` order. */
    cast: z.array(ClipCastMemberSchema).min(1).max(MAX_IN_FRAME).optional(),
    product: SpecProductSchema.optional(),
    /** The clip's shape: the content piece's format (its still already has it). */
    format: ContentFormatSchema.default("9:16"),
    /**
     * `true` on a Microdrama episode's clip (A51), set by `generate_clip` for an episode and for
     * nothing else; carried into each segment of a chain. Absent on every other piece's spec.
     */
    episode: z.literal(true).optional(),
  })
  .strict();

/**
 * A line read in the creator's voice: every speech model reads the words as they are. In an episode
 * (A48) a talking beat's read also names its speaker, so a read or a card made for another speaker
 * is told apart from one for the beat as it is now; left out everywhere else.
 */
/**
 * The voice a beat's read is made in (A53): the hosted voice by provider, id, and label, or a clone
 * of a voice sample by its asset id. Set on an episode's reads only.
 */
export const ReadVoiceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("hosted"), provider: z.string().min(1).max(40), id: z.string().min(1).max(200), label: text(120) }).strict(),
  z
    .object({
      kind: z.literal("sample"),
      assetId: IdSchema,
      /**
       * The hosted voice this clone stands in for (A58): set when the speaker had a hosted voice and
       * the read cloned the voice sample in its place (the hosted voice could not run here, or a
       * cloning recipe was picked). Absent on a clone made while the speaker had no hosted voice.
       */
      standsInFor: z.object({ provider: z.string().min(1).max(40), id: z.string().min(1).max(200), label: text(120) }).strict().optional(),
    })
    .strict(),
]);

const SpeechSpecSchema = z.object({ kind: z.literal("speech"), line: text(300), speakerId: IdSchema.optional(), voice: ReadVoiceSchema.optional() }).strict();

/** One line of a script as a recording speaks it: the beat it belongs to and its words. */
const SpokenLineSchema = z.object({ beatIndex: z.number().int().positive(), text: text(300) }).strict();

/**
 * The recording's read (A40): every line of the content piece, in beat order, read once in one
 * voice, each line its own paragraph so the voice pauses between them. A recording made from an
 * approved read follows it (A41), so the lines are kept to tell a read made from older lines.
 */
const ReadSpecSchema = z.object({ kind: z.literal("read"), lines: z.array(SpokenLineSchema).min(1).max(8) }).strict();

/**
 * The full talking take for a take-then-cutaways Ad: one continuous clip from the opening still
 * (reference 1) in which the creator says every line of the script, in beat order, on camera.
 * B-roll replaces the picture over some lines at export; the sound is always this clip's.
 */
const TakeSpecSchema = z
  .object({
    kind: z.literal("take"),
    /** What the opening still shows (the first talking beat's visual). */
    visual: text(400),
    setting: z.string().trim().max(200).default(""),
    lines: z.array(SpokenLineSchema).min(1).max(8),
    durationSeconds: z.number().positive().max(60),
    character: ClipCharacterSchema.optional(),
    product: SpecProductSchema.optional(),
    /** The recording's shape: the content piece's format. */
    format: ContentFormatSchema.default("9:16"),
  })
  .strict();

/**
 * A transcription with word timestamps. `vocabulary` is the script's lines: Whisper reads it as
 * context, so names and claims are spelled the way the script spells them. Never spoken or shown.
 */
const TranscriptSpecSchema = z
  .object({ kind: z.literal("transcript"), vocabulary: text(1000), language: z.string().trim().min(2).max(8).default("en") })
  .strict();

/** A prompt the assistant or the user wrote; every renderer passes it through unchanged. */
const FreeSpecSchema = z.object({ kind: z.literal("free"), prompt: text(8000) }).strict();

export const ShotSpecSchema = z.discriminatedUnion("kind", [
  FaceSpecSchema,
  BodySpecSchema,
  SheetSpecSchema,
  ProductPhotoSpecSchema,
  StillSpecSchema,
  RefineSpecSchema,
  ClipSpecSchema,
  SpeechSpecSchema,
  ReadSpecSchema,
  TakeSpecSchema,
  TranscriptSpecSchema,
  FreeSpecSchema,
]);
export type ShotSpec = z.infer<typeof ShotSpecSchema>;
export type ShotSpecInput = z.input<typeof ShotSpecSchema>;
export type ShotSpecKind = ShotSpec["kind"];
export type FaceSpec = z.infer<typeof FaceSpecSchema>;
export type BodySpec = z.infer<typeof BodySpecSchema>;
export type SheetSpec = z.infer<typeof SheetSpecSchema>;
export type ProductPhotoSpec = z.infer<typeof ProductPhotoSpecSchema>;
export type StillSpec = z.infer<typeof StillSpecSchema>;
export type RefineSpec = z.infer<typeof RefineSpecSchema>;
export type ClipSpec = z.infer<typeof ClipSpecSchema>;
export type SpeechSpec = z.infer<typeof SpeechSpecSchema>;
export type ReadSpec = z.infer<typeof ReadSpecSchema>;
export type SpokenLine = z.infer<typeof SpokenLineSchema>;
export type TakeSpec = z.infer<typeof TakeSpecSchema>;
export type TranscriptSpec = z.infer<typeof TranscriptSpecSchema>;

/**
 * The longest prompt a person may type into a proposal card. The card's prompt is user input:
 * validated with this on the way back to the server, never trusted for length.
 */
export const EDITED_PROMPT_LIMIT = 8000;
export const EditedPromptSchema = z.string().trim().min(1, "The prompt is empty.").max(EDITED_PROMPT_LIMIT, `Keep the prompt under ${EDITED_PROMPT_LIMIT} characters.`);
