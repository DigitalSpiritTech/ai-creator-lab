/**
 * Generation tools. Every spending step returns a proposal (recipe, prompt, references, count,
 * estimate) and submits nothing; `submit_proposal` is the internal tool the UI gate calls once the
 * user (or auto-approve under the allowance) accepts one.
 * @packageDocumentation
 */
import { z } from "zod";
import { AspectRatioSchema, CapabilitySchema, MAX_TAKE_SECONDS, PlannedRecipeSchema, type Recipe, placeRecipe, placementNote } from "@creator-lab/core/catalog";
import { PLANNED_TRANSCRIPTION_RECIPES } from "@creator-lab/recipes/transcription";
import { PLANNED_UPSCALE_RECIPES } from "@creator-lab/recipes/upscale";
import { IdSchema, RecipeIdSchema, text } from "@creator-lab/core/domain/common";
import { type Asset, AssetSchema } from "@creator-lab/core/domain/asset";
import { AssemblyStrategySchema, type ContentPiece, ExportRecordSchema } from "@creator-lab/core/domain/content";
import { fail } from "@creator-lab/core/domain/failure";
import {
  type CharacterItem,
  type CharacterLink,
  type ProductItem,
  type SetItem,
  chooseWardrobe,
} from "@creator-lab/core/domain/library";
import { type GenerationProposal, GenerationProposalSchema, GenerationTargetSchema, type Job, JobSchema } from "@creator-lab/core/domain/job";
import { QUICK_AD } from "@creator-lab/core/domain/quick-ad";
import { sourceBeatOf } from "@creator-lab/core/domain/short";
import { EditedPromptSchema, type ShotSpecInput } from "@creator-lab/core/domain/shot-spec";

/** A still's character references as its spec holds them. */
type StillCharacter = NonNullable<Extract<ShotSpecInput, { kind: "still" }>["character"]>;
import { assembleAd as assembleExport } from "@/server/assembly";
import { defaultRecipes, recipesFor } from "@creator-lab/recipes/defaults";
import { BudgetCrossingSchema, SpendWarningSchema, budgetCrossing, describeCrossing } from "@creator-lab/core/domain/spend";
import { spendCrossing } from "@creator-lab/executors/allowance";
import { chainReserveUsd } from "@creator-lab/executors/chain";
import { cancelChain, chainSummary, currentJob, ensureChainLoop, runChainToCompletion, startChain } from "@/server/generation/chain";
import { runToCompletion, spendPolicy, startGeneration } from "@/server/generation/run";
import type { Store } from "@/server/store";
import { BODY_REFERENCE, FACE_GARMENT, FACE_LOCK, inline } from "@creator-lab/recipes/prompts";
import type { ChainedTake } from "@/server/tools/chain";
import { assertCardMatchesScript } from "@/server/tools/read";
import { approvedBeatRead, assertBeatCardMatches, isEpisodeTalking, ownVoice, voiceWords } from "@/server/tools/beat-read";
import { beatReadLengthProblem } from "@/server/tools/chain";
import { buildProposal, candidateRequestId, estimateTake, maxRunnableReferences, nearestAspect, proposalChain, proposalRequest, runDeps } from "@/server/tools/proposals";
import { type CastMember, beatCastIn, castMember, castMembers } from "@/server/tools/cast";
import { type ToolContext, ownerOf, requireGeneration } from "@/server/tools/registry";
import { resolveMediaPath } from "@/server/media/paths";
import { decodedAudioSeconds } from "@creator-lab/executors/media";
import type { Beat } from "@creator-lab/core/domain/script";
import { defineTool } from "@/server/tools/registry";
import { referenceableIn } from "@/server/tools/shared";

const count = z.number().int().min(1).max(4).default(4);

export interface ProjectCast {
  character?: { item: CharacterItem; link: CharacterLink };
  product?: ProductItem;
  sets: SetItem[];
}

/** The project's linked, unarchived Library items: the first character and product, and every set. */
export function projectCast(store: Store, projectId: string): ProjectCast {
  const cast: ProjectCast = { sets: [] };
  for (const link of store.library.listLinks(projectId)) {
    const item = store.library.get(link.itemId);
    if (!item || item.archived) continue;
    if (!cast.character && item.kind === "character" && link.kind === "character") cast.character = { item, link };
    if (!cast.product && item.kind === "product") cast.product = item;
    if (item.kind === "set") cast.sets.push(item);
  }
  return cast;
}

/**
 * The linked set a beat takes place in: the one whose id or name the beat's setting names (either
 * containing the other, ignoring case), or the only linked set when the beat names no setting.
 */
export function setForBeat(sets: SetItem[], setting: string): SetItem | undefined {
  const wanted = setting.trim().toLowerCase();
  if (!wanted) return sets.length === 1 ? sets[0] : undefined;
  return sets.find((set) => {
    const name = set.name.trim().toLowerCase();
    return set.id === setting.trim() || name === wanted || wanted.includes(name) || name.includes(wanted);
  });
}

/** Whether an asset is an uploaded photo (a real person, product, or place) rather than a generated image. */
function isPhoto(store: Store, assetId: string | null | undefined): boolean {
  return !!assetId && store.assets.get(assetId)?.provenance.source === "upload";
}

export const proposeCandidates = defineTool({
  name: "propose_candidates",
  description:
    "Propose a generation (capability, optional recipe, prompt, reference images, count) and return a proposal with the chosen recipe and estimated cost. Nothing is generated until the user approves it. Used for face lock (text_to_image, four candidates), body reference (image_edit from the face), and manual generations.",
  input: z
    .object({
      projectId: IdSchema,
      capability: CapabilitySchema,
      recipeId: RecipeIdSchema.optional(),
      prompt: text(8000),
      referenceAssetIds: z.array(IdSchema).max(8).default([]),
      count,
      target: GenerationTargetSchema.default({ kind: "loose" }),
      aspectRatio: AspectRatioSchema.optional(),
      durationSeconds: z.number().positive().max(60).optional(),
      slots: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional().describe("Extra named workflow slots the recipe accepts, such as imageStrength."),
      seed: z.number().int().min(0).max(4_294_967_295).optional().describe("A fixed seed for workflow recipes, to compare prompts or settings on the same noise; omit for a seed per job."),
    })
    .strict(),
  output: GenerationProposalSchema,
  run: (context, input) =>
    buildProposal(context, {
      projectId: input.projectId,
      capability: input.capability,
      recipeId: input.recipeId,
      prompt: input.prompt,
      references: input.referenceAssetIds.map((assetId, index) => ({ role: `image${index + 1}`, assetId })),
      count: input.count,
      target: input.target,
      aspectRatio: input.aspectRatio,
      durationSeconds: input.durationSeconds,
      slots: input.slots,
      seed: input.seed,
    }),
});

export const generateFaceCandidates = defineTool({
  name: "generate_face_candidates",
  description:
    "Propose face-lock candidates for a character linked to this project from its bible alone (text to image, the standard face prompt). The same proposal the chat builds, as one click from the workspace.",
  input: z
    .object({
      projectId: IdSchema,
      characterId: IdSchema,
      recipeId: RecipeIdSchema.optional(),
      count: z.number().int().min(1).max(4).default(FACE_LOCK.count),
    })
    .strict(),
  output: GenerationProposalSchema,
  run: async (context, input) => {
    const { store } = context;
    const link = store.library.getLink(input.projectId, input.characterId);
    if (!link || link.kind !== "character") fail("not_found", "Link this character to the project first.");
    const item = store.library.getRequired(input.characterId);
    if (item.kind !== "character") fail("invalid", "Choose a character from the Library.");
    // The prompt follows the recipe that runs: Krea 2 reads sentences, Nano Banana a narrative, and so on.
    return buildProposal(context, {
      capability: FACE_LOCK.capability,
      recipeId: input.recipeId,
      target: { kind: "character_reference", characterId: item.id, slot: "face" },
      projectId: input.projectId,
      shot: { kind: "face", visualCore: item.bible.visualCore, garment: FACE_GARMENT },
      references: [],
      count: input.count,
      aspectRatio: FACE_LOCK.aspectRatio,
    });
  },
});

export const generateBodyReference = defineTool({
  name: "generate_body_reference",
  description:
    "Propose full-body reference candidates for a character from its locked face (image edit with one reference, the standard athleticwear prompt). Needs the face locked first.",
  input: z
    .object({
      projectId: IdSchema,
      characterId: IdSchema,
      recipeId: RecipeIdSchema.optional(),
      count: z.number().int().min(1).max(4).default(BODY_REFERENCE.count),
    })
    .strict(),
  output: GenerationProposalSchema,
  run: async (context, input) => {
    const { store } = context;
    const link = store.library.getLink(input.projectId, input.characterId);
    if (!link || link.kind !== "character") fail("not_found", "Link this character to the project first.");
    const item = store.library.getRequired(input.characterId);
    if (item.kind !== "character") fail("invalid", "Choose a character from the Library.");
    const { faceAssetId } = item.bible.references;
    if (!faceAssetId) fail("invalid", "Lock the face before making a body reference.");
    return buildProposal(context, {
      projectId: input.projectId,
      capability: BODY_REFERENCE.capability,
      recipeId: input.recipeId,
      shot: { kind: "body", build: item.bible.build, backdrop: "gray", face: 1, photographed: isPhoto(store, faceAssetId) },
      references: [{ role: "image1", assetId: faceAssetId }],
      count: input.count,
      target: { kind: "character_reference", characterId: item.id, slot: "body" },
      aspectRatio: BODY_REFERENCE.aspectRatio,
    });
  },
});

export const generateProductImages = defineTool({
  name: "generate_product_images",
  description:
    "Propose product photo candidates for a product linked to this project from its appearance line (text to image, no brand name in the prompt). Approving one adds it to the product card's images. The appearance line must be filled in first.",
  input: z
    .object({
      projectId: IdSchema,
      productId: IdSchema,
      setting: text(200).optional().describe("Where the product stands, for example 'a light wooden kitchen counter by a window'."),
      recipeId: RecipeIdSchema.optional(),
      count: z.number().int().min(1).max(4).default(2),
    })
    .strict(),
  output: GenerationProposalSchema,
  run: async (context, input) => {
    const { store } = context;
    const link = store.library.getLink(input.projectId, input.productId);
    if (!link || link.kind !== "product") fail("not_found", "Link this product to the project first.");
    const item = store.library.getRequired(input.productId);
    if (item.kind !== "product") fail("invalid", "Choose a product from the Library.");
    if (!item.appearance?.trim()) fail("invalid", "Describe the product's appearance on its card first (color, material, shape, cap or lid); the prompt is built from it, never from the name.");
    return buildProposal(context, {
      projectId: input.projectId,
      capability: "text_to_image",
      recipeId: input.recipeId,
      shot: { kind: "product_photo", product: { name: item.name, appearance: item.appearance }, ...(input.setting ? { setting: input.setting } : {}) },
      references: [],
      count: input.count,
      target: { kind: "product_image", productId: item.id },
      aspectRatio: "1:1",
    });
  },
});

export const generateReferenceSheet = defineTool({
  name: "generate_reference_sheet",
  description:
    "Propose this project's character reference sheet from the approved face (reference image 1) and body (reference image 2) in the project's wardrobe. Passing wardrobe records it for the project first.",
  input: z
    .object({
      projectId: IdSchema,
      characterId: IdSchema,
      wardrobe: text(300).optional(),
      recipeId: RecipeIdSchema.optional(),
      count: z.number().int().min(1).max(4).default(2),
    })
    .strict(),
  output: GenerationProposalSchema,
  run: async (context, input) => {
    const { store } = context;
    const link = store.transaction(() => {
      const current = store.library.getLink(input.projectId, input.characterId);
      if (!current || current.kind !== "character") fail("not_found", "Link this character to the project first.");
      if (!input.wardrobe) return current;
      const chosen = chooseWardrobe(current, input.wardrobe, context.now());
      return chosen === current ? current : (store.library.updateLink(chosen) as CharacterLink);
    });
    if (!link.wardrobe) fail("invalid", "Choose this project's wardrobe before making a reference sheet.");
    const item = store.library.getRequired(input.characterId);
    if (item.kind !== "character") fail("invalid", "Choose a character from the Library.");
    const { faceAssetId, bodyAssetId } = item.bible.references;
    if (!faceAssetId || !bodyAssetId) fail("invalid", "Lock the face and the body reference before making a reference sheet.");
    return buildProposal(context, {
      projectId: input.projectId,
      capability: "image_edit",
      recipeId: input.recipeId,
      shot: { kind: "sheet", visualCore: item.bible.visualCore, wardrobe: link.wardrobe, face: 1, body: 2, photographed: isPhoto(store, faceAssetId) },
      references: [
        { role: "image1", assetId: faceAssetId },
        { role: "image2", assetId: bodyAssetId },
      ],
      count: input.count,
      target: { kind: "reference_sheet", characterId: item.id },
      aspectRatio: "16:9",
    });
  },
});

export const composeStill = defineTool({
  name: "compose_still",
  description:
    "Propose start-frame candidates for one beat in the content piece's format (9:16 for an Ad or a Short, 16:9 for a Video): the approved reference sheet (or face plus body) as the character reference, the product photo, and the beat's visual and setting as the prompt. B-roll beats use the product only. On a Short's beat, the source Video's approved still comes first and the frame is recomposed from it as a vertical photo of the same moment.",
  input: z
    .object({
      contentId: IdSchema,
      beatIndex: z.number().int().positive(),
      recipeId: RecipeIdSchema.optional(),
      count: z.number().int().min(1).max(4).optional().describe("Candidates to make: 4 by default, 1 in a Quick Ad."),
    })
    .strict(),
  output: GenerationProposalSchema,
  run: async (context, input) => {
    const { store } = context;
    const content = store.content.getRequired(input.contentId);
    const script = store.scripts.get(content.scriptId, content.scriptVersion) ?? fail("storage", "This content piece's script version is missing.");
    const beat = script.beats[input.beatIndex - 1] ?? fail("not_found", `Beat ${input.beatIndex} is not in the script.`);
    const { character, product, sets } = projectCast(store, content.projectId);
    const cast = beatCastIn(store, content.projectId, beat);
    const references: { role: string; assetId: string }[] = [];
    /** What each reference is, in the same order, for the refusal when there are too many. */
    const labels: string[] = [];
    const add = (assetId: string, label: string) => {
      references.push({ role: `image${references.length + 1}`, assetId });
      labels.push(label);
      return references.length;
    };
    const parts: Extract<ShotSpecInput, { kind: "still" }> = { kind: "still", beat, format: content.format };
    // A Short's beat from a horizontal Video is recomposed from the Video's approved still: it goes
    // first, so the renderer keeps the same person, product, set, and moment in a vertical frame.
    const recomposeFrom = recomposeSource(store, content, beat.index);
    if (recomposeFrom) {
      add(recomposeFrom, "the Video's approved still");
      parts.recompose = "16:9->9:16";
    }
    /** A character's references: this project's sheet, else the locked face and body. */
    const referencesOf = ({ link, item }: CastMember): StillCharacter | undefined => {
      const photographed = isPhoto(store, item.bible.references.faceAssetId);
      const name = item.bible.name;
      if (link.sheetAssetId) return { mode: "sheet", image: add(link.sheetAssetId, `${name}'s reference sheet`), photographed };
      if (!item.bible.references.faceAssetId) return undefined;
      const face = add(item.bible.references.faceAssetId, `${name}'s face`);
      const body = item.bible.references.bodyAssetId ? add(item.bible.references.bodyAssetId, `${name}'s body`) : undefined;
      return { mode: "face", face, body, photographed };
    };
    if (cast.named) {
      // A beat that names its cast shows each character in frame, in order, from its own sheet (or
      // face and body) in this project's wardrobe, on any kind of beat.
      const members = castMembers(store, content.projectId);
      const inFrame = cast.inFrame.map((entry) => members.find(({ item }) => item.id === entry.id)!);
      parts.cast = inFrame.map((member) => {
        const references = referencesOf(member);
        return {
          name: member.item.bible.name,
          visualCore: member.item.bible.visualCore,
          wardrobe: member.link.wardrobe,
          ...(references ? { character: references } : {}),
          speaks: cast.speaker?.id === member.item.id,
        };
      });
      if (parts.cast.length) {
        const [first] = parts.cast;
        parts.visualCore = first.visualCore;
        parts.wardrobe = first.wardrobe ?? null;
        if (first.character) parts.character = first.character;
      } else delete parts.cast;
    } else if (character && beat.type === "talking") {
      const { link, item } = character;
      parts.visualCore = item.bible.visualCore;
      parts.wardrobe = link.wardrobe;
      const references = referencesOf(character);
      if (references) parts.character = references;
    }
    if (product) {
      const photo = product.imageAssetIds.find((id) => store.assets.get(id)?.state.state === "active");
      parts.product = { name: product.name, ...(product.appearance ? { appearance: product.appearance } : {}), ...(photo ? { image: add(photo, "the product photo") } : {}) };
    }
    const set = setForBeat(sets, beat.setting);
    if (set) {
      const photo = set.imageAssetIds.find((id) => store.assets.get(id)?.state.state === "active");
      parts.set = { name: set.name, ...(photo ? { image: add(photo, `the photo of ${set.name}`) } : {}), photo: isPhoto(store, photo) };
    }
    if (references.length && !input.recipeId) {
      const most = await maxRunnableReferences(context, "image_edit", content.format);
      if (most !== undefined && references.length > most) fail("invalid", tooManyReferences(beat.index, labels, most, { faceAndBody: (parts.cast ?? []).filter((member) => member.character?.mode === "face" && member.character.body !== undefined).map((member) => member.name), twoInFrame: (parts.cast?.length ?? 0) > 1, set: !!parts.set?.image, product: !!parts.product?.image }));
    }
    return buildProposal(context, {
      projectId: content.projectId,
      capability: references.length ? "image_edit" : "text_to_image",
      recipeId: input.recipeId,
      shot: parts,
      references,
      count: input.count ?? (content.mode === "quick" ? QUICK_AD.frameCount : 4),
      target: { kind: "shot", contentId: content.id, beatIndex: beat.index, slot: "still" },
      aspectRatio: content.format,
    });
  },
});

/**
 * The refusal for a still that needs more reference images than any recipe that can run here
 * takes: how many it needs and what each is, the most a recipe takes, and what would make it fit.
 */
export function tooManyReferences(beatIndex: number, labels: readonly string[], most: number, ways: { faceAndBody: string[]; twoInFrame: boolean; set: boolean; product: boolean }): string {
  const fixes = [
    ...ways.faceAndBody.map((name) => `approve a reference sheet for ${name} in this project (one image in place of the face and the body)`),
    ...(ways.twoInFrame ? ["show one character in this beat's frame"] : []),
    ...(ways.set ? ["leave the set out of this beat's setting"] : []),
    ...(ways.product ? ["unlink the product from this project"] : []),
  ];
  if (!fixes.length) fixes.push("choose a recipe that takes more reference images");
  return `Beat ${beatIndex}'s still needs ${labels.length} reference images (${labels.join(", ")}), and the most any image edit recipe that can run here takes is ${most}. To make it fit, ${fixes.join(", or ")}.`;
}

/**
 * The still a Short's beat is recomposed from: the source Video's approved, active still for that
 * beat, when the Video is horizontal. Undefined on any other piece, or when that still is gone.
 */
export function recomposeSource(store: Store, content: ContentPiece, beatIndex: number): string | undefined {
  const sourceBeat = sourceBeatOf(content, beatIndex);
  if (sourceBeat === undefined || !content.derivedFrom) return undefined;
  const source = store.content.get(content.derivedFrom.contentId);
  if (!source || source.format !== "16:9") return undefined;
  const slot = source.shots.find((shot) => shot.beatIndex === sourceBeat)?.still;
  if (!slot || slot.state !== "approved") return undefined;
  return store.assets.get(slot.assetId)?.state.state === "active" ? slot.assetId : undefined;
}

export const refineStill = defineTool({
  name: "refine_still",
  description:
    "Propose a text-guided edit of one candidate image when it is close but not right. The result lands where the original did (the same beat or reference sheet).",
  input: z
    .object({
      assetId: IdSchema,
      instruction: text(1000),
      projectId: IdSchema.optional().describe("The project to refine in; defaults to the image's own project."),
      recipeId: RecipeIdSchema.optional(),
    })
    .strict(),
  output: GenerationProposalSchema,
  run: (context, input) => {
    const { store } = context;
    const asset = store.assets.getRequired(input.assetId);
    if (asset.kind !== "image" && asset.kind !== "sheet") fail("invalid", "Only still images can be refined.");
    const projectId = input.projectId ?? asset.projectId ?? fail("invalid", "Say which project to refine this Library image in.");
    if (!referenceableIn(store, projectId, asset)) {
      fail("invalid", "This image is not part of the project or of a Library item linked to it. Link the item first.");
    }
    const source = asset.provenance.source === "generated" ? store.jobs.get(asset.provenance.jobId) : undefined;
    const target = source && source.projectId === projectId ? source.request.target : { kind: "loose" as const };
    // A beat's still keeps its piece's format; anything else keeps the image's own shape.
    const piece = target.kind === "shot" ? store.content.get(target.contentId) : undefined;
    return buildProposal(context, {
      projectId,
      capability: "image_edit",
      recipeId: input.recipeId,
      shot: { kind: "refine", instruction: input.instruction, subject: asset.kind === "sheet" ? "sheet" : "still" },
      references: [{ role: "image1", assetId: asset.id }],
      count: 1,
      target,
      aspectRatio: piece?.format ?? nearestAspect(asset.width, asset.height),
    });
  },
});

/**
 * The ending frame for a first-and-last clip: an approved still from any beat of this content piece,
 * or a reference sheet linked to this project's character. Anything else is refused.
 */
export function endingFrame(store: Store, content: ContentPiece, assetId: string, startAssetId: string): string {
  if (assetId === startAssetId) fail("invalid", "The ending frame must be a different image from the starting still.");
  const asset = store.assets.getRequired(assetId);
  if (asset.state.state !== "active") fail("invalid", "Restore the ending frame before using it.");
  const approvedStill = content.shots.some((shot) => shot.still.state === "approved" && shot.still.assetId === assetId);
  const linkedSheet =
    asset.kind === "sheet" &&
    store.library.listLinks(content.projectId).some((link) => link.kind === "character" && link.sheetAssetId === assetId);
  if (!approvedStill && !linkedSheet) {
    fail("invalid", "The ending frame must be an approved still in this content piece or the project's reference sheet.");
  }
  return assetId;
}

export const generateClip = defineTool({
  name: "generate_clip",
  description:
    "Propose a clip for one beat from its approved still (the first frame). Talking beats carry the spoken line in quotes for synchronized audio; b-roll is ambient sound only. With mode first_last, the clip also ends on lastAssetId, which must be an approved still in this content piece or the project's reference sheet; use it only when that ending still was composed for the same shot, since unrelated endpoints produce a dissolve. With mode speech, a talking beat's approved voice recording drives the clip (lip sync, speech_to_video) and sets its length, so every talking beat can share one cloned voice. Length is a capability: durationSeconds (up to 60) sets the clip's length when it should differ from the beat's, and a clip longer than the recipe makes in one run is proposed as a chained recording (segments from each other's last frames, stitched with short crossfades, the beat's approved voice recording as the one audio track), with the whole recording priced and reserved up front. In a Microdrama episode a talking beat follows its read: with an approved read (generate_voice_over with beatIndex) the clip is speech to video from the still and the read, as long as the read, cut in its pauses and joined under it (LTX 2.5 audio to video by default after a recipe named and the project's preference); when the speaker has a voice and the beat has no approved read it is refused, so the voice never drifts; a recipeId naming an image to video model makes it in that model's own voice on purpose, and the read stays approved; a speaker with no voice gets the clip as before, in the model's voice.",
  input: z
    .object({
      contentId: IdSchema,
      beatIndex: z.number().int().positive(),
      recipeId: RecipeIdSchema.optional(),
      count: z.number().int().min(1).max(4).default(1),
      mode: z.enum(["start", "first_last", "speech"]).default("start").describe("start animates from the approved still; first_last also lands on an ending frame; speech lip-syncs the beat's approved voice recording."),
      lastAssetId: IdSchema.optional().describe("The ending frame for mode first_last."),
      durationSeconds: z
        .number()
        .min(1)
        .max(MAX_TAKE_SECONDS)
        .optional()
        .describe("The clip's length in seconds when it should differ from the beat's (talking clips over the model's one-run length are chained recordings). Mode speech defaults to the voice recording's length."),
    })
    .strict(),
  output: GenerationProposalSchema,
  run: async (context, input) => {
    const { store } = context;
    const content = store.content.getRequired(input.contentId);
    const script = store.scripts.get(content.scriptId, content.scriptVersion) ?? fail("storage", "This content piece's script version is missing.");
    const beat = script.beats[input.beatIndex - 1] ?? fail("not_found", `Beat ${input.beatIndex} is not in the script.`);
    const shot = content.shots[input.beatIndex - 1];
    // An episode's talking beat follows its read in its speaker's voice (A48), or is refused rather
    // than drift into the video model's voice; a model named for the run uses its own voice on purpose.
    const episodeVoice = isEpisodeTalking(content, beat) && shot?.still.state === "approved" && !(input.mode !== "first_last" && input.lastAssetId) ? await episodeClipVoice(context, content, beat, input) : undefined;
    const speech = input.mode === "speech" || episodeVoice?.kind === "read";
    if (speech && beat.type !== "talking") {
      fail("invalid", `Beat ${beat.index} is ${beat.type === "broll" ? "b-roll" : "a text card"}; its line is a voice-over mixed in at export, not lip-synced. Use mode start.`);
    }
    if (!shot || shot.still.state !== "approved") fail("invalid", `Approve a still for beat ${input.beatIndex} before making its clip.`);
    if (input.mode !== "first_last" && input.lastAssetId) fail("invalid", "An ending frame needs mode first_last.");
    const firstLast = input.mode === "first_last";
    const lastAssetId = firstLast
      ? endingFrame(store, content, input.lastAssetId ?? fail("invalid", "Choose the ending frame (lastAssetId) for a first-and-last clip."), shot.still.assetId)
      : undefined;
    let take: Asset | undefined;
    if (episodeVoice?.kind === "read") {
      take = episodeVoice.read;
    } else if (speech) {
      if (shot.voice.state !== "approved") fail("invalid", `Approve a voice recording for beat ${beat.index} first (generate_voice_over), then make the clip from it.`);
      take = store.assets.getRequired(shot.voice.assetId);
      if (take.kind !== "audio" || !take.audio) fail("invalid", "The approved voice-over is not an audio recording.");
    }
    const cast = projectCast(store, content.projectId);
    const beatCast = beatCastIn(store, content.projectId, beat);
    const members = castMembers(store, content.projectId);
    const memberOf = (id: string | undefined) => (id ? members.find(({ item }) => item.id === id) : undefined);
    // The person a talking clip shows speaking is the beat's speaker; a named b-roll beat shows the
    // first character in its frame. A beat without a cast uses the project's first character, as before.
    const shown = beat.type !== "talking" && beatCast.named && beatCast.inFrame[0] ? memberOf(beatCast.inFrame[0].id) : beatCast.named ? memberOf(beatCast.speaker?.id) : cast.character;
    const clipCharacter = ({ item, link }: CastMember) => ({
      name: item.bible.name,
      visualCore: item.bible.visualCore,
      wardrobe: link.wardrobe ?? item.bible.wardrobeDefaults[0] ?? "the outfit shown in the start image",
      voice: `a natural voice, ${inline(item.bible.voice.pace)}`.slice(0, 200),
    });
    const clipCast = beatCast.named ? beatCast.inFrame.map((entry) => ({ ...clipCharacter(memberOf(entry.id)!), speaks: beatCast.speaker?.id === entry.id })) : [];
    // The clip's length: as asked, else the beat's, except that a voice recording longer than the
    // beat sets it (plus a breath) so the voice is never cut: a lip-synced clip follows its recording
    // (audio sets the length where the model accepts it), and a start-mode talking beat with an
    // approved voice-over uses it as the clip's audio. Within the beat, a lip-synced clip lasts its
    // recording plus a breath, as before.
    // An episode's voice slot is its read, never the audio of a clip in the model's own voice.
    const spoken = !speech && beat.type === "talking" && content.type !== "episode" && shot.voice.state === "approved" ? store.assets.get(shot.voice.assetId)?.audio?.durationSeconds : undefined;
    const voiceSeconds = take?.audio?.durationSeconds ?? spoken;
    const fromAudio =
      voiceSeconds === undefined
        ? beat.durationSeconds
        : voiceSeconds > beat.durationSeconds
          ? voiceSeconds + 0.4
          : take
            ? Math.min(beat.durationSeconds, voiceSeconds + 0.4)
            : beat.durationSeconds;
    let durationSeconds = Math.round(Math.min(MAX_TAKE_SECONDS, input.durationSeconds ?? fromAudio) * 100) / 100;
    let lead = episodeVoice?.kind === "own" ? episodeVoice.lead : undefined;
    if (episodeVoice?.kind === "read") {
      // The clip is as long as the read: the read is its sound, cut in its pauses (A41's planner).
      const readSeconds = Math.round((await decodedAudioSeconds(resolveMediaPath(store.dataDir, episodeVoice.read.relativePath))) * 1000) / 1000;
      const length = beatReadLengthProblem(beat.index, readSeconds);
      if (length) fail("invalid", length);
      if (input.durationSeconds !== undefined && Math.abs(input.durationSeconds - readSeconds) > 0.05) {
        fail("invalid", `A clip made from beat ${beat.index}'s read is as long as the read (${readSeconds.toFixed(2)} s). Leave durationSeconds out, or change the line and make a new read.`);
      }
      durationSeconds = readSeconds;
      if (Math.abs(readSeconds - beat.durationSeconds) >= 1) {
        lead = `Beat ${beat.index} is planned at ${beat.durationSeconds} s and its read lasts ${readSeconds.toFixed(1)} s, so the clip, and beat ${beat.index} in the export, runs ${readSeconds.toFixed(1)} s.`;
      }
    }
    return buildProposal(context, {
      projectId: content.projectId,
      capability: firstLast ? "first_last_to_video" : speech ? "speech_to_video" : "image_to_video",
      recipeId: input.recipeId,
      ...(lead ? { lead } : {}),
      shot: {
        kind: "clip",
        beat,
        mode: speech ? "speech" : input.mode,
        format: content.format,
        // The spec holds one run's length; a longer take is split into segment specs at submit.
        durationSeconds: Math.min(15, durationSeconds),
        ...(shown ? { character: clipCharacter(shown) } : {}),
        ...(clipCast.length ? { cast: clipCast } : {}),
        ...(cast.product ? { product: { name: cast.product.name, ...(cast.product.appearance ? { appearance: cast.product.appearance } : {}) } } : {}),
      },
      references: lastAssetId
        ? [
            { role: "first", assetId: shot.still.assetId },
            { role: "last", assetId: lastAssetId },
          ]
        : take
          ? [
              { role: "image1", assetId: shot.still.assetId },
              { role: "voice", assetId: take.id },
            ]
          : [{ role: "image1", assetId: shot.still.assetId }],
      count: input.count,
      target: { kind: "shot", contentId: content.id, beatIndex: beat.index, slot: "clip" },
      aspectRatio: content.format,
      durationSeconds,
    });
  },
});

/**
 * How an episode's talking beat gets its voice (A48), first match wins:
 * - a model named for this run that makes video from images (image to video, or first and last):
 *   the clip is made as before, in the model's own voice, on purpose; the card says so, and an
 *   approved read stays approved;
 * - an approved read (and no first-and-last mode): the clip is made from it;
 * - a speaker with a voice (hosted or a sample) and no approved read: refused, naming the beat, the
 *   speaker, and both ways forward;
 * - a speaker with no voice at all: made as before, and the card says the voice is the model's own.
 */
async function episodeClipVoice(
  context: ToolContext,
  content: ContentPiece,
  beat: Beat,
  input: { recipeId?: string; mode: "start" | "first_last" | "speech" },
): Promise<{ kind: "read"; read: Asset } | { kind: "own"; lead?: string }> {
  const { store } = context;
  const named = input.recipeId ? (await requireGeneration(context).recipes()).find((recipe) => recipe.id === input.recipeId) : undefined;
  const onPurpose = named?.capability === "image_to_video" || named?.capability === "first_last_to_video";
  const read = approvedBeatRead(store, content, beat.index);
  const entry = beatCastIn(store, content.projectId, beat).speaker;
  const speaker = entry ? castMember(store, content.projectId, entry.id).item : undefined;
  const voice = speaker ? ownVoice(store, speaker) : undefined;
  const n = beat.index;
  const noVoice = speaker ? noVoiceLead(speaker.bible.name) : undefined;
  if (onPurpose) {
    if (read) return { kind: "own", lead: `This clip will carry the video model's own voice and will not use beat ${n}'s approved read. The read stays approved: to make the clip from it, propose the clip again without choosing a model.` };
    if (speaker && voice?.has) {
      const name = speaker.bible.name;
      return { kind: "own", lead: `This clip will carry the video model's own voice, not ${voiceWords(speaker, voice)}, so ${name} can sound different in this beat than in the others. To keep ${name}'s voice, make and approve beat ${n}'s read (generate_voice_over with beatIndex ${n}), then propose the clip again without choosing a model.` };
    }
    return { kind: "own", lead: noVoice };
  }
  if (read && input.mode !== "first_last") return { kind: "read", read };
  if (speaker && voice?.has) {
    const name = speaker.bible.name;
    if (read) {
      fail("invalid", `Beat ${n} has an approved read in ${name}'s voice, and a first-and-last clip would carry the video model's own voice instead. Leave mode out to make the clip from the read, or name a first-and-last model for this run (recipeId) to use the model's own voice on purpose.`);
    }
    const slot = content.shots[n - 1]?.voice;
    const reads = slot?.state === "open" && slot.candidateIds.length > 0;
    const first = reads
      ? `approve one of beat ${n}'s reads (approve kind voice), or make a new one in ${name}'s voice (generate_voice_over with beatIndex ${n})`
      : `make and approve beat ${n}'s read in ${name}'s voice (generate_voice_over with beatIndex ${n}, then approve kind voice)`;
    fail("invalid", `Beat ${n} is spoken by ${name}, who has a voice (${voiceWords(speaker, voice)}), and beat ${n} has no approved read, so this clip would carry the video model's own voice instead. Either ${first}, or name an image to video model for this run (recipeId) to use the model's own voice on purpose.`);
  }
  return { kind: "own", lead: noVoice };
}

/** What a clip card says when the speaker has no voice at all: the model's voice, and how to give one (A48). */
function noVoiceLead(name: string): string {
  return `This clip will carry the video model's own voice, which can differ from beat to beat: ${name} has no voice yet. To give ${name} one voice in every beat, set ${name}'s voice (set_character_voice) or give ${name} a voice sample (upload a recording on the Assets tab), then read each of ${name}'s lines (generate_voice_over) and make the clips from the reads.`;
}

const SubmitResultSchema = z.object({
  requestId: IdSchema,
  outcome: z.enum(["started", "existing", "completed", "failed", "blocked", "needs_confirmation"]),
  job: JobSchema.nullable(),
  assetIds: z.array(IdSchema),
  message: z.string().nullable(),
  reserveUsd: z.number().nonnegative().nullable(),
  /** Set on a blocked result when the run would cross this month's remaining budget. */
  budget: BudgetCrossingSchema.nullable().default(null),
});

export const submitProposal = defineTool({
  name: "submit_proposal",
  description:
    "Internal: submit an approved proposal as one generation job per candidate (a chained recording per candidate when the clip is longer than one run). Called by the UI gate after the user approves, or by auto-approve under the budget; the assistant never calls it on its own. A proposal whose cost would cross this month's remaining budget is blocked as a whole, with the spent, remaining, and cost figures. Submitting the same proposal again never runs it twice; for a paused chained recording it resumes it, and with cancel it stops the chained recordings it started and releases what they hold.",
  input: z
    .object({
      proposal: GenerationProposalSchema,
      confirmUnquoted: z.boolean().default(false).describe("The user accepted a reservation for a recipe without a live price."),
      wait: z.boolean().default(false).describe("Wait for every candidate to finish instead of returning once submitted."),
      cancel: z.boolean().default(false).describe("Stop the chained recordings this proposal started (running or paused): nothing more is generated and their reservation is released; segments already made are kept."),
    })
    .strict(),
  output: z.object({
    results: z.array(SubmitResultSchema),
    /** The share of this month's budget in use after submitting: 0, 50, 80, or 100 percent. */
    warning: SpendWarningSchema,
  }),
  run: async (context, input) => {
    let { proposal } = input;
    // A prompt edited on the card is user input: bounded and checked here, whatever the client sent,
    // and what runs is the trimmed text.
    if (proposal.promptEdited) {
      const edited = EditedPromptSchema.safeParse(proposal.prompt);
      if (!edited.success) fail("invalid", edited.error.issues[0]?.message ?? "The edited prompt is not valid.");
      proposal = { ...proposal, prompt: edited.data };
    }
    const deps = runDeps(context);
    if (input.cancel) return cancelChained(context, proposal);
    // A read or recording card made before a line changed never reserves or sends anything (A44), nor
    // an episode beat's read or clip card made before its line or speaker changed (A48).
    assertCardMatchesScript(context.store, proposal);
    assertBeatCardMatches(context.store, proposal);
    const chained = await proposalChain(context, proposal);
    if (chained) return submitChained(context, proposal, chained, input);
    const request = await proposalRequest(context, proposal);
    const results: z.input<typeof SubmitResultSchema>[] = [];
    // The candidates not yet admitted are checked as a whole first, so a proposal that would cross
    // the budget starts none of them. The amount is the executor's own estimate, never the
    // client-supplied `proposal.estimate`; each candidate is still gated on its own estimate below.
    const candidates = Array.from({ length: proposal.count }, (_, index) => candidateRequestId(proposal.id, index));
    const fresh = candidates.filter((requestId) => !context.store.jobs.getByRequest(requestId));
    const executor = deps.executors.forRecipe(request.recipe);
    const before = spendPolicy(deps);
    if (executor && fresh.length && before.ceilingUsd > 0) {
      const estimate = await executor.estimate({ requestId: fresh[0], projectId: proposal.projectId, recipe: request.recipe, input: request.input, spec: request.spec });
      // The expected reservations against the budget and (B34) the worst cases against the operator ceiling.
      const refused = spendCrossing(before, estimate, request.recipe, fresh.length);
      if (refused) {
        // Candidates admitted by an earlier submission are reported as they are, so the card never
        // says nothing ran when some did.
        for (const requestId of candidates) {
          const job = context.store.jobs.getByRequest(requestId);
          if (!job) continue;
          results.push({ requestId, outcome: "existing", job, assetIds: job.status === "completed" ? job.outputs : [], message: null, reserveUsd: job.reservedUsd, budget: null });
        }
        results.push({ requestId: fresh[0], outcome: "blocked", job: null, assetIds: [], message: refused.message, reserveUsd: null, budget: refused.crossing });
        return { results, warning: before.warning };
      }
    }
    for (let index = 0; index < proposal.count; index++) {
      const requestId = candidateRequestId(proposal.id, index);
      const started = await startGeneration(
        deps,
        { requestId, projectId: proposal.projectId, ...request, target: proposal.target },
        { confirmUnquoted: input.confirmUnquoted },
      );
      if (started.kind === "blocked" || started.kind === "needs_confirmation") {
        results.push({
          requestId,
          outcome: started.kind,
          job: null,
          assetIds: [],
          message: started.kind === "blocked" ? started.error.message : started.reason,
          reserveUsd: started.kind === "needs_confirmation" ? started.reserveUsd : null,
          budget: started.kind === "blocked" ? (started.budget ?? null) : null,
        });
        break;
      }
      if (started.kind === "failed") {
        results.push({ requestId, outcome: "failed", job: started.job, assetIds: [], message: started.error.message, reserveUsd: null });
        continue;
      }
      let job: Job = started.job;
      let outcome: "started" | "existing" | "completed" | "failed" = started.kind;
      let message: string | null = null;
      let assetIds: string[] = [];
      if (input.wait) {
        const step = await runToCompletion(deps, job.id);
        job = step.job;
        if (step.kind === "completed") {
          outcome = "completed";
          assetIds = step.assets.map((asset) => asset.id);
        } else if (step.kind === "failed") {
          outcome = "failed";
          message = step.error.message;
        }
      } else if (started.kind === "started") {
        void runToCompletion(deps, job.id).catch(() => undefined);
      }
      results.push({ requestId, outcome, job, assetIds, message, reserveUsd: job.reservedUsd });
    }
    return { results, warning: spendPolicy(deps).warning };
  },
});

/**
 * Cancels the chained recordings a proposal started; a proposal that started none is refused. A
 * proposal names its project, and the chains its candidates started must be in that project and
 * belong to the same owner as the request: a proposal body copied to another project (or sent for
 * another owner) is refused as a conflict before anything is canceled.
 */
async function cancelChained(context: ToolContext, proposal: GenerationProposal): Promise<{ results: z.input<typeof SubmitResultSchema>[]; warning: z.infer<typeof SpendWarningSchema> }> {
  const deps = runDeps(context);
  const project = context.store.projects.getRequired(proposal.projectId);
  const owner = ownerOf(context);
  const found = Array.from({ length: proposal.count }, (_, index) => candidateRequestId(proposal.id, index)).flatMap((requestId) => {
    const chain = context.store.chains.getByRequest(requestId);
    return chain ? [{ requestId, chain }] : [];
  });
  if (found.some(({ chain }) => chain.projectId !== project.id || chain.ownerId !== project.ownerId || chain.ownerId !== owner)) {
    fail("conflict", "This proposal's chained recording belongs to another project.");
  }
  const results: z.input<typeof SubmitResultSchema>[] = [];
  for (const { requestId, chain: started } of found) {
    const chain = await cancelChain(deps, started.id);
    results.push({ requestId, outcome: chain.status === "completed" ? "completed" : "failed", job: currentJob(deps, chain), assetIds: chain.outputAssetId ? [chain.outputAssetId] : [], message: chainSummary(chain), reserveUsd: chainReserveUsd(chain) });
  }
  if (!results.length) fail("invalid", "Only a chained recording can be canceled, and this proposal started none.");
  return { results, warning: spendPolicy(deps).warning };
}

/**
 * Submits a chained proposal: one chain per candidate. The candidates not yet admitted are checked as
 * a whole first (every segment of every recording), so a proposal that would cross the budget starts
 * none of them; each chain then reserves all of its segments before segment 1 runs.
 */
async function submitChained(
  context: ToolContext,
  proposal: GenerationProposal,
  chained: { recipe: Recipe; take: ChainedTake },
  input: { confirmUnquoted: boolean; wait: boolean },
): Promise<{ results: z.input<typeof SubmitResultSchema>[]; warning: z.infer<typeof SpendWarningSchema> }> {
  if (proposal.promptEdited) {
    fail("invalid", "A chained recording renders one prompt per segment from the beat. Change the line or the clip's length instead of editing the prompt, or pick a recipe that makes the clip in one run.");
  }
  const { store } = context;
  const deps = runDeps(context);
  const { recipe, take } = chained;
  const slots = recipe.kind === "workflow" ? Object.fromEntries(Object.entries(proposal.slots ?? {}).filter(([name]) => name in recipe.sidecar.slots)) : undefined;
  const base = { aspectRatio: proposal.aspectRatio, seed: proposal.seed, slots };
  const results: z.input<typeof SubmitResultSchema>[] = [];
  const candidates = Array.from({ length: proposal.count }, (_, index) => candidateRequestId(proposal.id, index));
  const fresh = candidates.filter((requestId) => !store.chains.getByRequest(requestId));
  const executor = deps.executors.forRecipe(recipe);
  const before = spendPolicy(deps);
  if (executor && fresh.length && before.ceilingUsd > 0) {
    const estimate = await estimateTake(executor, { requestId: fresh[0], projectId: proposal.projectId, recipe, take, base });
    const crossing = estimate.usd === null ? null : budgetCrossing(before, estimate.usd * fresh.length);
    if (crossing) {
      for (const requestId of candidates) {
        const chain = store.chains.getByRequest(requestId);
        if (!chain) continue;
        results.push({ requestId, outcome: "existing", job: currentJob(deps, chain), assetIds: chain.outputAssetId ? [chain.outputAssetId] : [], message: chainSummary(chain), reserveUsd: chainReserveUsd(chain), budget: null });
      }
      results.push({ requestId: fresh[0], outcome: "blocked", job: null, assetIds: [], message: `The whole recording is reserved before segment 1 runs. ${describeCrossing(crossing)}`, reserveUsd: null, budget: crossing });
      return { results, warning: before.warning };
    }
  }
  const stillRole = proposal.references.find((reference) => reference.assetId === take.still.id)?.role ?? "image1";
  for (const requestId of candidates) {
    const started = await startChain(
      deps,
      {
        requestId,
        projectId: proposal.projectId,
        recipe,
        drive: take.strategy.drive,
        plan: take.plan,
        prompts: take.prompts.map(({ line, prompt }) => ({ line, prompt })),
        spec: proposal.spec!,
        inputs: [
          { role: stillRole, assetId: take.still.id, sha256: take.still.sha256 },
          ...(take.identity ? [{ role: "identity", assetId: take.identity.id, sha256: take.identity.sha256 }] : []),
        ],
        images: [take.still.relativePath, ...(take.identity ? [take.identity.relativePath] : [])],
        spine: take.spine,
        ...(take.join ? { join: take.join } : {}),
        target: proposal.target,
        ...base,
      },
      { confirmUnquoted: input.confirmUnquoted },
    );
    if (started.kind === "blocked" || started.kind === "needs_confirmation") {
      results.push({
        requestId,
        outcome: started.kind,
        job: null,
        assetIds: [],
        message: started.kind === "blocked" ? started.error.message : started.reason,
        reserveUsd: started.kind === "needs_confirmation" ? started.reserveUsd : null,
        budget: started.kind === "blocked" ? (started.budget ?? null) : null,
      });
      break;
    }
    if (started.kind === "failed") {
      results.push({ requestId, outcome: "failed", job: started.chain ? currentJob(deps, started.chain) : null, assetIds: [], message: started.chain?.notice ?? started.error.message, reserveUsd: null });
      continue;
    }
    let chain = started.chain;
    let outcome: "started" | "existing" | "completed" | "failed" | "blocked" = started.kind;
    if (input.wait) {
      const step = await runChainToCompletion(deps, chain.id);
      chain = step.chain;
      if (step.kind === "completed") outcome = "completed";
      else if (step.kind === "failed") outcome = "failed";
      else if (step.kind === "paused") outcome = "blocked";
    } else {
      // A started (or resumed) chain gets a loop; one already running keeps the loop it has, and gets
      // one only when none is driving it here (its loop reached its deadline, or the app restarted).
      ensureChainLoop(deps, chain);
    }
    results.push({
      requestId,
      outcome,
      job: currentJob(deps, chain),
      assetIds: chain.outputAssetId ? [chain.outputAssetId] : [],
      message: chainSummary(chain),
      reserveUsd: chainReserveUsd(chain),
    });
  }
  return { results, warning: spendPolicy(deps).warning };
}

export const assembleAd = defineTool({
  name: "assemble_ad",
  description:
    "Assemble a content piece into one 24 fps MP4 sized by its format: 1080 x 1920 for an Ad or a Short, 1920 x 1080 for a Video (whose export also lists YouTube chapters from the beats' sections when there are at least three of ten seconds or more). A Short's reframed beat plays the Video's clip cropped to 9:16 around its focus. strategy component (the default) joins the approved clips in cut order with the beats' on-screen text burned in; every beat needs an approved clip. strategy take_cutaways (a piece of at most 60 s and 8 beats) keeps the approved talking recording whole, its sound untouched, replaces the picture with each b-roll window's approved clip, and burns the captions at the edit decision list's times (generate_take, transcribe_take, and save_edl first); editing the list and exporting again re-renders from the same media, nothing is generated. captions false skips captions; mute true drops the sound. Returns the saved export record (strategy, sources, hashes, script version, options, output hash, duration) and the export asset. Passing the same exportId again returns the same export instead of rendering twice.",
  input: z
    .object({
      contentId: IdSchema,
      exportId: IdSchema.optional().describe("Optional id that makes retries safe; reuse it to get the same export back."),
      mute: z.boolean().optional(),
      captions: z.boolean().optional(),
      strategy: AssemblyStrategySchema.optional().describe("component (the default for a new export) joins one clip per beat; take_cutaways cuts b-roll into the approved talking recording at the edit decision list's windows. Omit it to reuse an exportId as it was."),
    })
    .strict(),
  output: z.object({ export: ExportRecordSchema, asset: AssetSchema.nullable() }),
  run: ({ store, now, newId }, input) => assembleExport(store, input, { now, newId }),
});

export const listRecipes = defineTool({
  name: "list_recipes",
  description:
    "List recipes that can run a capability, verified first and mocks last, with whether each is verified on a real account, uses open weights, can run with the keys and backends configured now, and which backend it would run on (runsOn; backendNote says why one cannot run or that it falls back to Comfy Cloud).",
  input: z.object({ capability: CapabilitySchema.optional() }).strict(),
  output: z.object({
    recipes: z.array(
      z.object({
        id: RecipeIdSchema,
        title: z.string(),
        capability: CapabilitySchema,
        kind: z.enum(["router", "workflow", "mock"]),
        verified: z.boolean(),
        verifiedOn: z.string().nullable(),
        openWeights: z.boolean(),
        costHint: z.string(),
        available: z.boolean(),
        /** The backend it would run on now (Settings, Backends), when backends decide it. */
        runsOn: z.string().nullable(),
        /** Why it cannot run, or that it falls back to Comfy Cloud, in words for the person. */
        backendNote: z.string().nullable(),
      }),
    ),
    /** Recipes named in the catalog that cannot run yet (unverified, with their ceiling and what is pending). */
    planned: z.array(PlannedRecipeSchema).default([]),
  }),
  run: async (context, input) => {
    const recipes = context.generation ? await context.generation.recipes() : await defaultRecipes();
    const listed = input.capability
      ? recipesFor(recipes, input.capability)
      : [...recipes].sort((a, b) => Number(a.kind === "mock") - Number(b.kind === "mock") || Number(!a.verified) - Number(!b.verified));
    const routing = context.generation?.routing?.();
    return {
      recipes: listed.map((recipe) => {
        const placement = routing ? placeRecipe(recipe, routing) : undefined;
        return {
        id: recipe.id,
        title: recipe.title,
        capability: recipe.capability,
        kind: recipe.kind,
        verified: recipe.verified !== null,
        verifiedOn: recipe.verified,
        openWeights: recipe.openWeights,
        costHint: recipe.costHint,
        available: placement ? placement.ok : context.generation ? !!context.generation.executors.forRecipe(recipe) : recipe.kind === "mock",
        runsOn: placement?.ok ? (placement.backend?.label ?? null) : null,
        backendNote: placement ? (placement.ok ? placementNote(placement) || null : placement.reason) : null,
        };
      }),
      planned: [...PLANNED_TRANSCRIPTION_RECIPES, ...PLANNED_UPSCALE_RECIPES].filter((recipe) => !input.capability || recipe.capability === input.capability),
    };
  },
});
