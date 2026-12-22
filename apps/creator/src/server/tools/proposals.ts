/**
 * Proposals: choose a recipe, pin references, and estimate one run, without spending. Submitting an
 * accepted proposal goes through the run orchestration, one idempotent job per candidate.
 * @packageDocumentation
 */
import { createHash } from "node:crypto";
import { type AspectRatio, type BackendRouting, type Capability, type PromptStyle, type Recipe, type VoiceSample, bindRecipe, capabilityMedia, imageSlotNames, inferPromptStyle, inputVoiceId, placeRecipe, placedTitle, placementNote, recipeVoiceInput, supportsAspectRatio, voiceSampleGap } from "@creator-lab/core/catalog";
import { AspectRatioSchema } from "@creator-lab/core/catalog";
import type { Asset } from "@creator-lab/core/domain/asset";
import { fail } from "@creator-lab/core/domain/failure";
import {
  type EstimateSummary,
  type GenerationInput,
  GenerationInputSchema,
  type GenerationProposal,
  GenerationProposalSchema,
  type GenerationTarget,
  type JobInput,
} from "@creator-lab/core/domain/job";
import { EDITED_PROMPT_LIMIT, type ShotSpec, type ShotSpecInput, ShotSpecSchema } from "@creator-lab/core/domain/shot-spec";
import { DEFAULT_RECIPE_IDS, purposeRecipe } from "@creator-lab/recipes/defaults";
import type { EstimateOutcome, ExecutorSet } from "@creator-lab/executors";
import type { RunDeps } from "@/server/generation/run";
import { chainPromptSummary } from "@creator-lab/recipes/chain";
import { renderPrompt } from "@creator-lab/recipes/render";
import { serverPlugins } from "@/plugins/server";
import type { Store } from "@/server/store";
import type { ToolContext } from "@/server/tools/registry";
import { ownerOf, requireGeneration } from "@/server/tools/registry";
import { type ChainedTake, assertOneRunLength, chainedTake, combineEstimates, pricingInput, readTake, speechClipLength } from "@/server/tools/chain";
import { assertEpisodeSlotDoor } from "@/server/tools/beat-read";
import { linkedReferenceIds, referenceableIn } from "@/server/tools/shared";
import { sampleRefusal, sampleSkipNote, slotsFor, voiceSampleOf } from "@/server/tools/voice-sample";

export interface ProposalSpec {
  projectId: string;
  capability: Capability;
  recipeId?: string;
  /** The shot spec the prompt is rendered from for whichever recipe runs. */
  shot?: ShotSpecInput;
  /** A prompt written by hand; used when there is no `shot` (it becomes a free spec). */
  prompt?: string;
  references: { role: string; assetId: string }[];
  count: number;
  target: GenerationTarget;
  aspectRatio?: AspectRatio;
  durationSeconds?: number;
  /** Extra named workflow slots, such as a voice sample's transcript for a cloning model. */
  slots?: Record<string, string | number | boolean>;
  /** A fixed workflow seed, so two proposals can differ only in prompt or settings. */
  seed?: number;
  /** A sentence the card leads with, before where it runs (such as the voice a read is made in). */
  lead?: string;
}

/** How many reference images a recipe accepts, as [min, max]. */
export function referenceRange(recipe: Recipe): [number, number] {
  if (recipe.kind === "workflow") {
    const slots = imageSlotNames(recipe.sidecar).length;
    return [slots, slots];
  }
  if (recipe.kind === "router") {
    const images = recipe.fieldMap.images;
    return images ? [images.min, images.max] : [0, 0];
  }
  return [0, recipe.limits.maxReferences ?? 16];
}

function fits(recipe: Recipe, references: number): boolean {
  const [min, max] = referenceRange(recipe);
  return references >= min && references <= max;
}

/**
 * Whether a proposal's aspect ratio decides which recipes can make it: only for image and video
 * output, and never for an upscale (its shape comes from the clip it enlarges).
 */
export function ratioMatters(capability: Capability): boolean {
  const media = capabilityMedia(capability);
  return (media === "image" || media === "video") && capability !== "video_upscale";
}

/**
 * The most reference images any recipe for `capability` that can run here takes at `ratio` (its
 * executor configured, or a backend that can run it, and the ratio supported), or undefined when no
 * recipe for it can run at all (the recipe pick then refuses as before).
 */
export async function maxRunnableReferences(context: ToolContext, capability: Capability, ratio?: AspectRatio): Promise<number | undefined> {
  const generation = requireGeneration(context);
  const routing = generation.routing?.();
  const runnable = (await generation.recipes()).filter(
    (recipe) =>
      recipe.capability === capability &&
      (routing ? placeRecipe(recipe, routing).ok : !!generation.executors.forRecipe(recipe)) &&
      (!ratio || !ratioMatters(capability) || supportsAspectRatio(recipe, ratio)),
  );
  return runnable.length ? Math.max(...runnable.map((recipe) => referenceRange(recipe)[1])) : undefined;
}

/**
 * A preferred recipe: an id to use when it can run, or one that must run once the choices before it
 * are exhausted (`requiredBy` names whose default it is, for the refusal).
 */
type RecipeChoice = string | undefined | { id: string; requiredBy: string };

/**
 * Picks the recipe for a step: the requested one, else the first runnable of the other preferred
 * ids (see `proposalRecipe` for their order), else the starter primary and its siblings, then open
 * weights, then the hosted alternative, then any runnable recipe, then the mock. Only recipes whose
 * executor is configured and that take this many references qualify. With `routing`, a recipe also
 * needs a backend that can run it (the default backend or the Comfy Cloud fallback), so a workflow
 * the default backend lacks nodes for is skipped, and a requested one is refused with the reason.
 * With `ratio` (an image or video step's aspect ratio), a recipe that cannot make that shape is
 * skipped too, and a requested one is refused ("<recipe> does not make 16:9 output."). A choice with
 * `requiredBy` ends the search: it runs, or it is refused with the reason and what to do instead.
 * With `voice` (a voice-over's sample), a recipe that cannot use that sample (too short, or no
 * transcript for a model that needs one) is skipped, and a requested one is refused with what to do.
 * When only the sample rules the real recipes out, the step is refused, never given to the mock.
 * A text to speech step reads either in a hosted voice (`voiceId`, from `slots.voiceId`) or in a
 * cloned sample, and only recipes that take that kind of voice qualify (`recipeVoiceInput`): without
 * a voice id a hosted-voice recipe is passed over (named, it is refused), and with one a cloning
 * recipe is. The mock text to speech stands in for either.
 */
export function pickRecipe(
  recipes: Recipe[],
  executors: ExecutorSet,
  capability: Capability,
  references: number,
  preferred: [requested: string | undefined, ...others: RecipeChoice[]],
  routing?: BackendRouting,
  ratio?: AspectRatio,
  voice?: VoiceSample,
  voiceId?: string,
): Recipe {
  /** Why a recipe cannot make this step here whatever the voice sample. */
  const blockerFor = (recipe: Recipe): string | undefined => {
    if (recipe.capability !== capability) return `${recipe.title} does ${recipe.capability.replaceAll("_", " ")}, not ${capability.replaceAll("_", " ")}.`;
    const voiceProblem = voiceKindProblem(recipe, voiceId);
    if (voiceProblem) return voiceProblem;
    if (routing) {
      const placement = placeRecipe(recipe, routing);
      if (!placement.ok) return placement.reason;
    } else if (!executors.forRecipe(recipe)) return `${recipe.title} needs a Comfy API key in .env.local before it can run.`;
    if (!fits(recipe, references)) return `${recipe.title} takes ${referenceRange(recipe).join(" to ")} reference images; this step has ${references}.`;
    if (ratio && ratioMatters(capability) && !supportsAspectRatio(recipe, ratio)) return `${recipe.title} does not make ${ratio} output.`;
    return undefined;
  };
  const cannotUseSample = (recipe: Recipe) => voiceSampleGap(recipe, voice) !== undefined;
  /** Why a recipe cannot make this step here, or undefined when it can. */
  const problemWith = (recipe: Recipe): string | undefined => {
    const blocker = blockerFor(recipe);
    if (blocker || !cannotUseSample(recipe)) return blocker;
    const real = recipes.filter((other) => other.kind !== "mock" && !blockerFor(other));
    return sampleRefusal(recipe, voice!, real.find((other) => !cannotUseSample(other)), real.filter(cannotUseSample));
  };
  const runnable = (recipe: Recipe | undefined): recipe is Recipe => !!recipe && problemWith(recipe) === undefined;
  const byId = (id: string | undefined) => (id ? recipes.find((recipe) => recipe.id === id) : undefined);
  const [requested, ...others] = preferred;
  if (requested) {
    const recipe = byId(requested);
    if (!recipe) fail("not_found", `There is no recipe ${requested}.`);
    const problem = problemWith(recipe);
    if (problem) fail("invalid", problem);
    return recipe;
  }
  for (const choice of others) {
    const required = typeof choice === "object" ? choice : undefined;
    const id = typeof choice === "object" ? choice.id : choice;
    const recipe = byId(id);
    if (runnable(recipe)) return recipe;
    if (required) {
      const problem = recipe ? problemWith(recipe) : `There is no recipe ${id}.`;
      fail("invalid", `${problem} It is the ${required.requiredBy} default for this step, so nothing else was picked for you. Pick another model on this step or in Settings.`);
    }
  }
  const starter = DEFAULT_RECIPE_IDS[capability];
  for (const id of [starter?.primary, ...(starter?.siblings ?? [])]) {
    const recipe = byId(id);
    if (runnable(recipe)) return recipe;
  }
  // Open weights first: a sibling workflow that takes this many references (the one-, two- and
  // three-reference Qwen graphs) comes before the hosted alternative.
  const rank = (recipe: Recipe) => Number(recipe.kind === "mock") * 4 + Number(!recipe.openWeights) * 2 + Number(!recipe.verified);
  const ranked = recipes.filter(runnable).sort((a, b) => rank(a) - rank(b));
  const openWeights = ranked.find((recipe) => recipe.openWeights && recipe.kind !== "mock");
  if (openWeights) return openWeights;
  const hosted = byId(starter?.hosted);
  if (runnable(hosted)) return hosted;
  if (ranked[0] && ranked[0].kind !== "mock") return ranked[0];
  const ruledOutBySample = recipes.find((recipe) => recipe.kind !== "mock" && !blockerFor(recipe) && cannotUseSample(recipe));
  if (ruledOutBySample) fail("invalid", problemWith(ruledOutBySample)!);
  if (ranked[0]) return ranked[0];
  const shape = ratio && ratioMatters(capability) ? ` at ${ratio}` : "";
  return fail("invalid", `No configured recipe can do ${capability.replaceAll("_", " ")}${shape} with ${references} reference image${references === 1 ? "" : "s"}.`);
}

/**
 * Why a text to speech recipe cannot read this step's voice: a hosted-voice recipe (`"id"`) needs
 * the voice id the step lacks, and a cloning recipe (`"sample"`) clones a sample when the step reads
 * in a hosted voice. Undefined when they match, for the mock (a stand-in for either), and for every
 * other capability.
 */
export function voiceKindProblem(recipe: Recipe, voiceId: string | undefined): string | undefined {
  if (recipe.capability !== "text_to_speech" || recipe.kind === "mock") return undefined;
  const takes = recipeVoiceInput(recipe);
  if (takes === "id" && !voiceId) {
    return `${recipe.title} reads in a hosted voice chosen by its id, and this step has none. Set the character's voice first (set_character_voice, or the voice on the character in the Library), or pick a recipe that clones the voice sample.`;
  }
  if (takes === "sample" && voiceId) {
    return `${recipe.title} clones the character's voice sample, and this step reads in the character's hosted voice. Leave the recipe out to read it in that voice, or clear the character's voice to clone the sample.`;
  }
  return undefined;
}

/** A reference that is the run's one recording: a voice sample, or the take a transcription listens to. */
function isRecording(asset: Asset, capability?: Capability): boolean {
  return asset.kind === "audio" || (asset.kind === "video" && capability !== "video_upscale");
}

/** The clip an upscale enlarges (`GenerationInput.video`, pinned with the role `video`). */
function isUpscaleSource(asset: Asset, capability?: Capability): boolean {
  return capability === "video_upscale" && asset.kind === "video";
}

/** The images a recipe receives: every reference that is neither the recording nor an upscale's clip. */
function imageAssets(assets: Asset[], capability?: Capability): Asset[] {
  return assets.filter((asset) => !isRecording(asset, capability) && !isUpscaleSource(asset, capability));
}

/**
 * Loads proposal references, checking they are active stills (or, for a voice-over, one voice
 * recording; for a transcription, the take with its sound) from this project or the Library.
 */
export function referenceAssets(context: ToolContext, projectId: string, references: { role: string; assetId: string }[], capability?: Capability): Asset[] {
  const linked = linkedReferenceIds(context.store, projectId);
  const assets = references.map(({ assetId }) => {
    const asset = context.store.assets.getRequired(assetId);
    // Another owner's image is not found, as if it did not exist (A36).
    if (asset.ownerId !== ownerOf(context)) fail("not_found", "This asset could not be found.");
    if (asset.state.state !== "active") fail("invalid", "Restore every reference before using it.");
    const transcribes = capability === "speech_to_text" && asset.kind === "video" && asset.video?.hasAudio === true;
    if (asset.kind !== "image" && asset.kind !== "sheet" && asset.kind !== "audio" && !transcribes && !isUpscaleSource(asset, capability)) {
      fail("invalid", "References must be still images, reference sheets, or a voice recording.");
    }
    if (!referenceableIn(context.store, projectId, asset, linked)) {
      fail("invalid", "References must come from this project or from a Library item linked to it. Link the item first.");
    }
    return asset;
  });
  if (assets.filter((asset) => isRecording(asset, capability)).length > 1) fail("invalid", "A generation takes one voice recording.");
  if (capability === "video_upscale" && (assets.length !== 1 || !isUpscaleSource(assets[0], capability))) fail("invalid", "An upscale takes one clip as its only reference.");
  return assets;
}

function generationInput(spec: { prompt: string; capability: Capability } & Pick<ProposalSpec, "aspectRatio" | "durationSeconds" | "slots" | "seed">, assets: Asset[]): GenerationInput {
  const voice = assets.find((asset) => isRecording(asset, spec.capability));
  const video = assets.find((asset) => isUpscaleSource(asset, spec.capability));
  return {
    prompt: spec.prompt,
    images: imageAssets(assets, spec.capability).map((asset) => asset.relativePath),
    ...(voice ? { audio: voice.relativePath } : {}),
    ...(video ? { video: video.relativePath } : {}),
    ...(spec.aspectRatio ? { aspectRatio: spec.aspectRatio } : {}),
    ...(spec.durationSeconds ? { durationSeconds: spec.durationSeconds } : {}),
    ...(spec.slots && Object.keys(spec.slots).length ? { slots: spec.slots } : {}),
    ...(spec.seed !== undefined ? { seed: spec.seed } : {}),
  };
}

/**
 * A proposal's note: the lead (where it runs, whether it is verified) before the estimate's own note,
 * within the 600 characters a note may hold. The lead is shortened, never the estimate's note, which
 * carries a range or an expected reservation (B34) that the card and the assistant read back.
 */
export function withLead(lead: string, note: string): string {
  const own = note.trim().slice(0, 600);
  const room = 600 - own.length - 1;
  if (room <= 0) return own;
  const trimmed = lead.trim();
  const head = trimmed.length > room ? `${trimmed.slice(0, Math.max(0, room - 1)).trimEnd()}…` : trimmed;
  return `${head} ${own}`.trim();
}

export function summarizeEstimate(estimate: EstimateOutcome): EstimateSummary {
  switch (estimate.kind) {
    case "free":
      return { kind: "free", usd: 0, credits: 0, note: estimate.note };
    case "quoted":
      // The summary keeps the keys every build parses: usd is the most the run can cost, and a
      // measured recipe's expected reservation (B34) is in the note (readEstimateNote).
      return { kind: "quoted", usd: estimate.usd, credits: estimate.credits, source: estimate.source, note: estimate.note };
    case "unquoted":
      return { kind: "unquoted", usd: estimate.ceilingUsd, credits: null, note: estimate.note };
    case "rejected":
      return { kind: "rejected", usd: null, credits: null, note: estimate.error.message };
  }
}

/** The closest catalog aspect ratio to an image's size. */
export function nearestAspect(width: number, height: number): AspectRatio {
  const ratio = width / height;
  let best: AspectRatio = "9:16";
  for (const option of AspectRatioSchema.options) {
    const [w, h] = option.split(":").map(Number);
    const [bw, bh] = best.split(":").map(Number);
    if (Math.abs(w / h - ratio) < Math.abs(bw / bh - ratio)) best = option;
  }
  return best;
}

/** A face lock from text: the step whose purpose default is `character_start`. */
export function isFaceLock(spec: Pick<ProposalSpec, "capability" | "target">): boolean {
  return spec.capability === "text_to_image" && spec.target.kind === "character_reference" && spec.target.slot === "face";
}

/**
 * A talking recording made from an approved read (A41), or an episode's talking beat made from its
 * read (A48, with `store` to tell an episode): the step whose purpose default is `read_recording`.
 * An Ad's speech clip of a beat is not one, as before.
 */
export function isReadRecording(spec: Pick<ProposalSpec, "capability" | "target">, store?: Store): boolean {
  if (spec.capability !== "speech_to_video") return false;
  if (spec.target.kind === "take") return spec.target.slot === "clip";
  return spec.target.kind === "shot" && spec.target.slot === "clip" && store?.content.get(spec.target.contentId)?.type === "episode";
}

/** The default recipe of the mode the target's content piece was made in, with the mode's label, as its plugin declares it. */
function modeDefault(store: Store, spec: Pick<ProposalSpec, "capability" | "target">): { id: string; label: string } | undefined {
  const { target, capability } = spec;
  if (target.kind !== "shot" && target.kind !== "take") return undefined;
  const content = store.content.get(target.contentId);
  if (!content) return undefined;
  const type = serverPlugins.contentTypes().find((entry) => entry.pieceType === content.type);
  const mode = type?.modes.find((entry) => entry.id === content.mode);
  const id = mode?.defaultRecipes[capability];
  return mode && id ? { id, label: mode.label } : undefined;
}

/**
 * The mode default when it must run: with a Comfy key set, a step that has one never falls through
 * to the starter chain (Comfy Cloud, which needs a plan). Undefined without a key, so the mock and
 * self-hosted setups keep the chain.
 */
export function requiredDefault(context: ToolContext, spec: Pick<ProposalSpec, "capability" | "target">): { id: string; requiredBy: string } | undefined {
  const found = modeDefault(context.store, spec);
  if (!found) return undefined;
  const { routing, executors } = requireGeneration(context);
  const hasKey = routing ? routing().hasComfyKey : !!executors.router;
  return hasKey ? { id: found.id, requiredBy: found.label } : undefined;
}

/**
 * The recipe a proposal runs, first match wins (documented in `@creator-lab/core/domain/preferences`):
 * the requested one, else this project's preference for the capability, else the workspace default,
 * else the default of the piece's mode (its plugin declares it), else the purpose default
 * (`character_start` for a face lock, when configured and verified), else the capability's starter
 * chain. The requested recipe is strict, and so is the mode's default when a Comfy key is set
 * (`requiredDefault`); the rest are skipped when they cannot run here, cannot take this many
 * references, cannot make the ratio, or cannot use the `voice` sample.
 */
export async function proposalRecipe(
  context: ToolContext,
  spec: Pick<ProposalSpec, "capability" | "recipeId" | "target" | "aspectRatio"> & { projectId?: string; slots?: ProposalSpec["slots"] },
  references: number,
  voice?: VoiceSample,
): Promise<Recipe> {
  const generation = requireGeneration(context);
  const recipes = await generation.recipes();
  return pickRecipe(
    recipes,
    generation.executors,
    spec.capability,
    references,
    [
      spec.recipeId,
      spec.projectId ? context.store.preferences.get(spec.projectId).recipes[spec.capability] : undefined,
      context.store.workspace.get().defaultRecipes[spec.capability],
      requiredDefault(context, spec) ?? modeDefault(context.store, spec)?.id,
      isFaceLock(spec) ? purposeRecipe(recipes, "character_start")?.id : isReadRecording(spec, context.store) ? purposeRecipe(recipes, "read_recording")?.id : undefined,
    ],
    generation.routing?.(),
    spec.aspectRatio,
    voice,
    inputVoiceId(spec.slots),
  );
}

/**
 * The recipe bound to the backend it runs on, with the title and note the proposal shows. Without
 * routing the recipe is returned as it is.
 */
export function placeForProposal(context: ToolContext, recipe: Recipe): { recipe: Recipe; title: string; note: string; backendId?: string } {
  const routing = requireGeneration(context).routing?.();
  if (!routing) return { recipe, title: recipe.title, note: "" };
  const placement = placeRecipe(recipe, routing);
  if (!placement.ok) fail("invalid", placement.reason);
  const bound = bindRecipe(recipe, placement.backend);
  return {
    recipe: bound,
    title: placedTitle(recipe, placement.backend),
    note: placementNote(placement),
    ...(bound.kind === "workflow" && bound.backendId ? { backendId: bound.backendId } : {}),
  };
}

/** The shot spec of a proposal spec: its own, or the hand-written prompt as a free spec. */
export function shotOf(spec: Pick<ProposalSpec, "shot" | "prompt">): ShotSpec {
  if (spec.shot) return ShotSpecSchema.parse(spec.shot);
  if (!spec.prompt) fail("invalid", "A proposal needs a prompt or a shot spec.");
  const prompt = spec.prompt.trim();
  if (prompt.length > EDITED_PROMPT_LIMIT) {
    fail("invalid", `This prompt is ${prompt.length.toLocaleString("en-US")} characters, longer than the ${EDITED_PROMPT_LIMIT.toLocaleString("en-US")} another recipe takes. Shorten it on the card first.`);
  }
  return ShotSpecSchema.parse({ kind: "free", prompt });
}

/** The spec rendered in the recipe's prompt style; a spec the model cannot take is refused readably. */
export function renderFor(recipe: Recipe, shot: ShotSpec): { prompt: string; style: PromptStyle } {
  const rendered = renderPrompt(shot, recipe, serverPlugins.renderers());
  if (!rendered.ok) fail("invalid", rendered.error);
  return { prompt: rendered.prompt, style: rendered.style };
}

/** Builds and estimates a proposal. Nothing is submitted. */
export async function buildProposal(context: ToolContext, spec: ProposalSpec): Promise<GenerationProposal> {
  const generation = requireGeneration(context);
  context.store.projects.getRequired(spec.projectId);
  if (spec.target.kind === "piece") {
    // A plugin piece's slot must exist in this project, or the outputs would land nowhere.
    const piece = context.store.pieces.get(spec.target.contentId);
    if (!piece || piece.projectId !== spec.projectId) fail("not_found", "This content piece is not in the project.");
    if (!piece.slots[spec.target.slot]) fail("invalid", `This ${piece.type} has no ${spec.target.slot} slot. Its slots: ${Object.keys(piece.slots).join(", ")}.`);
  }
  const assets = referenceAssets(context, spec.projectId, spec.references, spec.capability);
  episodeSlotDoor(context.store, spec, assets);
  const voice = await voiceSampleOf(context, assets, spec.capability, spec.slots);
  const images = imageAssets(assets, spec.capability).length;
  const picked = await proposalRecipe(context, spec, images, voice);
  const skipped = voice && !spec.recipeId ? sampleSkipNote(await proposalRecipe(context, spec, images), picked, voice) : "";
  const placed = placeForProposal(context, picked);
  const recipe = placed.recipe;
  const asked = shotOf(spec);
  // A recording made from a read follows the read (its own length, cut in its pauses).
  const fromRead = await readTake(context, { projectId: spec.projectId, recipe, shot: asked, assets, target: spec.target });
  // Any other lip-synced clip whose voice fits one run stays one run: the breath after it is shortened (A52).
  const fitted = fromRead ? undefined : speechClipLength(context, { recipe, shot: asked, durationSeconds: spec.durationSeconds, assets });
  if (fitted) spec = { ...spec, durationSeconds: fitted.durationSeconds };
  const shot: ShotSpec = fitted && asked.kind === "clip" ? { ...asked, durationSeconds: Math.min(asked.durationSeconds, fitted.durationSeconds) } : asked;
  // A clip longer than the recipe makes in one run is a chained recording: one prompt per segment,
  // priced as a whole. Any other video proposal must fit one run.
  assertOneRunLength(context, recipe, shot, spec.durationSeconds);
  const take = fromRead ?? chainedTake(context, { projectId: spec.projectId, recipe, shot, durationSeconds: spec.durationSeconds, target: spec.target, assets });
  const { prompt, style } = take ? { prompt: chainPromptSummary(take.plan, take.prompts), style: inferPromptStyle(recipe) } : renderFor(recipe, shot);
  const id = context.newId();
  const executor = generation.executors.forRecipe(recipe) ?? fail("invalid", `${placed.title} cannot run with the keys and backends configured now.`);
  const slots = slotsFor(recipe, spec.slots, voice);
  const estimated = take
    ? await estimateTake(executor, { requestId: id, projectId: spec.projectId, recipe, take, base: { aspectRatio: spec.aspectRatio, seed: spec.seed, slots } })
    : summarizeEstimate(await executor.estimate({ requestId: id, projectId: spec.projectId, recipe, input: generationInput({ ...spec, prompt, slots }, assets), spec: shot }));
  // The card's selector does not list an unverified recipe, so a mode default without a logged run says so here.
  const untried = !recipe.verified && recipe.id === modeDefault(context.store, spec)?.id ? "Not verified on a real account yet." : "";
  // Where it runs comes first, so a fallback to Comfy Cloud is never silent.
  const lead = [spec.lead, skipped, placed.note, untried, fitted?.note].filter(Boolean).join(" ");
  const estimate = lead ? { ...estimated, note: withLead(lead, estimated.note) } : estimated;
  return GenerationProposalSchema.parse({
    id,
    projectId: spec.projectId,
    capability: spec.capability,
    recipeId: recipe.id,
    recipeTitle: placed.title,
    ...(placed.backendId ? { backendId: placed.backendId } : {}),
    prompt,
    spec: shot,
    promptStyle: style,
    references: spec.references,
    aspectRatio: spec.aspectRatio,
    durationSeconds: spec.durationSeconds,
    ...(Object.keys(slots).length ? { slots } : {}),
    ...(spec.seed !== undefined && recipe.kind === "workflow" ? { seed: spec.seed } : {}),
    count: spec.count,
    target: spec.target,
    estimate,
  });
}

/**
 * An episode's sound comes only from the tools made for it (A58): a card for a beat's `voice` slot
 * or a talking beat's audio-driven `clip` that was not built by `generate_voice_over` or
 * `generate_clip` is refused here, naming the tool to use. Every other piece passes unchanged.
 */
function episodeSlotDoor(store: Store, spec: ProposalSpec, assets: Asset[]): void {
  const { target } = spec;
  if (target.kind !== "shot" || (target.slot !== "voice" && target.slot !== "clip")) return;
  const content = store.content.get(target.contentId);
  if (!content || content.type !== "episode") return;
  const beat = store.scripts.get(content.scriptId, content.scriptVersion)?.beats[target.beatIndex - 1];
  if (!beat) return;
  assertEpisodeSlotDoor(content, beat, { slot: target.slot, capability: spec.capability, specKind: shotOf(spec).kind, drivenByAudio: assets.some((asset) => asset.kind === "audio") });
}

/** Every segment of a chained recording priced by the executor, as one estimate for the card. */
export async function estimateTake(
  executor: Pick<NonNullable<ReturnType<ExecutorSet["forRecipe"]>>, "estimate">,
  args: { requestId: string; projectId: string; recipe: Recipe; take: ChainedTake; base: Pick<GenerationInput, "aspectRatio" | "seed" | "slots"> },
): Promise<EstimateSummary> {
  const estimates: EstimateOutcome[] = [];
  for (let index = 0; index < args.take.plan.segments.length; index++) {
    estimates.push(await executor.estimate({ requestId: args.requestId, projectId: args.projectId, recipe: args.recipe, input: pricingInput(args.take, index, args.base) }));
  }
  return combineEstimates(args.take, args.recipe, estimates);
}

/**
 * The chained recording a proposal runs, or undefined when it runs as one job per candidate. Decided
 * the same way as when the proposal was built, for the recipe bound at submit.
 */
export async function proposalChain(context: ToolContext, proposal: GenerationProposal): Promise<{ recipe: Recipe; take: ChainedTake } | undefined> {
  if (proposal.spec?.kind !== "clip" && proposal.spec?.kind !== "take") return undefined;
  const generation = requireGeneration(context);
  const listed = (await generation.recipes()).find((entry) => entry.id === proposal.recipeId);
  if (!listed) fail("not_found", `There is no recipe ${proposal.recipeId}.`);
  if (listed.capability !== proposal.capability) fail("invalid", "The proposal's recipe does not match its capability.");
  const recipe = boundForSubmit(generation.routing?.(), listed, proposal.backendId);
  const assets = referenceAssets(context, proposal.projectId, proposal.references, proposal.capability);
  const take =
    (await readTake(context, { projectId: proposal.projectId, recipe, shot: proposal.spec, assets, target: proposal.target })) ??
    chainedTake(context, { projectId: proposal.projectId, recipe, shot: proposal.spec, durationSeconds: proposal.durationSeconds, target: proposal.target, assets });
  return take ? { recipe, take } : undefined;
}

/** A stable request id per candidate, so submitting the same proposal twice never runs twice. */
export function candidateRequestId(proposalId: string, index: number): string {
  const hex = createHash("sha256").update(`${proposalId}:${index}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function runDeps(context: ToolContext): RunDeps {
  const generation = requireGeneration(context);
  return {
    store: context.store,
    executors: generation.executors,
    allowanceUsd: generation.allowanceUsd,
    operatorCeilingUsd: generation.operatorCeilingUsd,
    now: context.now,
    newId: context.newId,
    sleep: generation.sleep,
    poster: generation.poster,
  };
}

/**
 * The catalog recipe bound to the backend the proposal named. The backend must still be able to run
 * it; a workflow proposal made before backends existed runs where it would now only when that is not
 * a fallback, so a changed backend always comes back as a new proposal.
 */
export function boundForSubmit(routing: BackendRouting | undefined, recipe: Recipe, backendId: string | undefined): Recipe {
  if (!routing || recipe.kind !== "workflow") return recipe;
  const placement = placeRecipe(recipe, routing, backendId);
  if (!placement.ok) fail("invalid", placement.reason);
  if (placement.fallbackFrom) fail("invalid", `${placementNote(placement)} Propose it again to run it there.`);
  return bindRecipe(recipe, placement.backend);
}

/** The recipe, semantic input, and pinned references a proposal turns into. */
export async function proposalRequest(
  context: ToolContext,
  proposal: GenerationProposal,
): Promise<{ recipe: Recipe; input: GenerationInput; inputs: JobInput[]; spec?: ShotSpec }> {
  const generation = requireGeneration(context);
  const listed = (await generation.recipes()).find((entry) => entry.id === proposal.recipeId);
  if (!listed) fail("not_found", `There is no recipe ${proposal.recipeId}.`);
  if (listed.capability !== proposal.capability) fail("invalid", "The proposal's recipe does not match its capability.");
  const recipe = boundForSubmit(generation.routing?.(), listed, proposal.backendId);
  const assets = referenceAssets(context, proposal.projectId, proposal.references, proposal.capability);
  const voice = await voiceSampleOf(context, assets, proposal.capability, proposal.slots);
  if (voiceSampleGap(recipe, voice)) {
    // A card saved before the sample was checked: naming its recipe refuses it as a fresh pick would be.
    await proposalRecipe(context, { ...proposal, recipeId: recipe.id }, imageAssets(assets, proposal.capability).length, voice);
  }
  const inputs = assets.map((asset, index) => ({ role: proposal.references[index].role, assetId: asset.id, sha256: asset.sha256 }));
  // The server renders the prompt from the spec for the recipe that runs; only a prompt the person
  // edited on the card (bounded by EditedPromptSchema at the gate) replaces it.
  const prompt = proposal.spec && !proposal.promptEdited ? renderFor(recipe, proposal.spec).prompt : proposal.prompt;
  const spec = proposal.spec ? { spec: proposal.spec } : {};
  if (!voice) return { recipe, input: generationInput({ ...proposal, prompt }, assets), inputs, ...spec };
  // Derived here as well, so a card saved without the slot (or with another recipe's) still works.
  const input = generationInput({ ...proposal, prompt, slots: slotsFor(recipe, proposal.slots, voice) }, assets);
  return { ...(admittedRun(context, proposal, recipe, input) ?? { recipe, input }), inputs, ...spec };
}

/**
 * The recipe and input a voice-over card was admitted with, when all of its candidates already were
 * and differ from today's only by what is derived (the transcript) or declared (the recipe's
 * limits): resubmitting the card then returns those jobs, as always, instead of a conflict.
 */
function admittedRun(context: ToolContext, proposal: GenerationProposal, recipe: Recipe, input: GenerationInput): { recipe: Recipe; input: GenerationInput } | undefined {
  const jobs = Array.from({ length: proposal.count }, (_, index) => context.store.jobs.getByRequest(candidateRequestId(proposal.id, index)));
  const first = jobs[0];
  if (!first || !jobs.every(Boolean) || first.recipeId !== recipe.id) return undefined;
  const withoutTranscript = (value: GenerationInput) =>
    JSON.stringify(GenerationInputSchema.parse({ ...value, slots: Object.fromEntries(Object.entries(value.slots ?? {}).filter(([name]) => name !== "refText")) }));
  return withoutTranscript(first.request.input) === withoutTranscript(input) ? { recipe: first.request.recipe, input: first.request.input } : undefined;
}
