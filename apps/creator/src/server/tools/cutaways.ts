/**
 * Take-then-cutaways tools (v0.2 F5; "recording with cutaways" to the person): `generate_take`
 * proposes the Ad's full talking take,
 * `transcribe_take` proposes its transcription with word timestamps (both spend, so both return a
 * proposal for the gate), and `save_edl` drafts the edit decision list from the transcript or saves
 * an edit of it as a new document version. `assemble_ad` with strategy `take_cutaways` renders it.
 * @packageDocumentation
 */
import { z } from "zod";
import { CLOUD_BACKEND_ID, type Recipe, defaultWorkflowBackend, placeRecipe, recipePartnerNodes, resolveLengthStrategy } from "@creator-lab/core/catalog";
import { IdSchema, RecipeIdSchema } from "@creator-lab/core/domain/common";
import { type ContentPiece, ContentPieceSchema, assertFitsRecording, setEdl } from "@creator-lab/core/domain/content";
import { EdlCueSchema, EdlSchema, EdlWindowSchema, MAX_TAKE_SECONDS, estimatedBeats, reviseEdl } from "@creator-lab/core/domain/edl";
import { sameContent } from "@creator-lab/core/domain/document";
import { ServiceError, fail } from "@creator-lab/core/domain/failure";
import { GenerationProposalSchema } from "@creator-lab/core/domain/job";
import { decodedAudioSeconds } from "@creator-lab/executors/media";
import { DEFAULT_RECIPE_IDS, recipesFor } from "@creator-lab/recipes/defaults";
import { inline } from "@creator-lab/recipes/prompts";
import { PLANNED_TRANSCRIPTION_RECIPES, plannedRecipe } from "@creator-lab/recipes/transcription";
import { approvedTake, draftEdlFor } from "@/server/assembly/edl";
import { recordDocument } from "@/server/tools/documents";
import { projectCast } from "@/server/tools/generation";
import { approvedRead, assertReadMatches, projectCharacter } from "@/server/tools/read";
import { resolveMediaPath } from "@/server/media/paths";
import type { Store } from "@/server/store";
import { type ProposalSpec, buildProposal, placeForProposal, proposalRecipe, referenceRange, requiredDefault } from "@/server/tools/proposals";
import { type ToolContext, defineTool, requireGeneration } from "@/server/tools/registry";

export const generateTake = defineTool({
  name: "generate_take",
  description:
    "Propose the Ad's full talking recording for a recording-with-cutaways export: one continuous clip from the first talking beat's approved still in which the creator says every beat's line in order, as long as the beats added up (60 s at most). With an approved read (generate_voice_over with read true, approve kind read) it is a speech to video recording that follows the read: as long as the read, cut at its pauses into runs the recipe makes (each from the last frame of the one before, joined with hard cuts), the read itself as its sound (LTX 2.5 audio to video by default after a recipe you name and the project's preference); a read whose lines changed is refused. A recipeId naming an image to video model makes it without the read instead, in that model's own voice, and the read stays approved (a preference or Settings default never does this). Without one, longer than the recipe makes in one run, it is proposed as a chained recording (segments from each other's last frames, stitched with short crossfades, the line shared out), priced as a whole; without a recipeId a recipe that cannot reach the length at all is passed over for one that can (never in a mode with its own default, such as the Quick Ad with a Comfy key: that is refused with the reason). B-roll is cut over some lines later from the edit decision list; the recording's sound is kept untouched. It lands in the Ad's take slot; approve one with approve kind take. Nothing runs until the proposal is accepted.",
  input: z
    .object({
      contentId: IdSchema,
      recipeId: RecipeIdSchema.optional(),
      count: z.number().int().min(1).max(2).default(1),
    })
    .strict(),
  output: GenerationProposalSchema,
  run: async (context, input) => {
    const { store } = context;
    const generation = requireGeneration(context);
    const content = store.content.getRequired(input.contentId);
    const script = store.scripts.get(content.scriptId, content.scriptVersion) ?? fail("storage", "This Ad's script version is missing.");
    assertFitsRecording(content, script);
    const opening = script.beats.find((beat) => beat.type === "talking") ?? fail("invalid", "A talking recording needs a talking beat: the creator says the script on camera, and b-roll is cut in over it.");
    const shot = content.shots[opening.index - 1];
    if (!shot || shot.still.state !== "approved") fail("invalid", `Approve a still for beat ${opening.index}, the first talking beat; the talking recording starts from it.`);
    // With an approved read the recording follows it (A41), unless this run names an image to video
    // model: then it is made the way it was before reads, in the model's own voice, and the read stays
    // approved (A42). Only the per-run choice does that; a preference or Settings default never does.
    const approved = approvedRead(store, content);
    const ownVoice = !!approved && !!input.recipeId && (await generation.recipes()).find((recipe) => recipe.id === input.recipeId)?.capability === "image_to_video";
    const read = ownVoice ? undefined : approved;
    // A read made from lines that changed since is never used for the new ones (A40).
    if (read) assertReadMatches(store, read.asset, script);
    const lines = script.beats.filter((beat) => beat.spokenLine.trim()).map((beat) => ({ beatIndex: beat.index, text: beat.spokenLine.trim() }));
    const durationSeconds = Math.min(MAX_TAKE_SECONDS, script.beats.reduce((sum, beat) => sum + beat.durationSeconds, 0));
    const stillId = shot.still.assetId;
    const cast = projectCast(store, content.projectId);
    const person = cast.character?.item.bible;
    const readSeconds = read ? await decodedAudioSeconds(resolveMediaPath(store.dataDir, read.asset.relativePath)) : 0;
    if (readSeconds > MAX_TAKE_SECONDS) fail("invalid", `The approved read lasts ${readSeconds.toFixed(1)} s; a recording is at most ${MAX_TAKE_SECONDS} s. Shorten the lines and make a new read.`);
    const length = read ? Math.round(readSeconds * 1000) / 1000 : durationSeconds;
    const spec = (recipeId: string | undefined): ProposalSpec => ({
      projectId: content.projectId,
      // With an approved read the recording follows it (A41): speech to video, the read as its sound.
      capability: read ? "speech_to_video" : "image_to_video",
      recipeId,
      shot: {
        kind: "take",
        visual: opening.visual,
        setting: opening.setting,
        lines,
        durationSeconds: length,
        format: content.format,
        ...(person
          ? {
              character: {
                name: person.name,
                visualCore: person.visualCore,
                wardrobe: cast.character!.link.wardrobe ?? person.wardrobeDefaults[0] ?? "the outfit shown in the start image",
                voice: `a natural voice, ${inline(person.voice.pace)}`.slice(0, 200),
              },
            }
          : {}),
        ...(cast.product ? { product: { name: cast.product.name, ...(cast.product.appearance ? { appearance: cast.product.appearance } : {}) } } : {}),
      },
      references: [{ role: "image1", assetId: stillId }, ...(read ? [{ role: "voice", assetId: read.asset.id }] : [])],
      count: input.count,
      target: { kind: "take", contentId: content.id, slot: "clip" },
      aspectRatio: content.format,
      durationSeconds: length,
      ...(read ? {} : ownVoice ? { lead: OWN_VOICE_LEAD } : withoutReadNote(store, content)),
    });
    if (read) return buildProposal(context, spec(input.recipeId));
    try {
      return await buildProposal(context, spec(input.recipeId));
    } catch (error) {
      // Item 11's length strategy decides native, chained, or unsupported; only an unrequested recipe that cannot reach the length is swapped.
      if (input.recipeId || !(error instanceof ServiceError) || error.code !== "invalid") throw error;
      // Where the mode's default must run, swapping would hide its refusal behind a Comfy Cloud recipe.
      if (requiredDefault(context, spec(undefined))) throw error;
      const others = recipesFor(await generation.recipes(), "image_to_video", generation.routing?.()).filter((recipe) => {
        const [min, max] = referenceRange(recipe);
        return min <= 1 && max >= 1 && !!generation.executors.forRecipe(recipe) && resolveLengthStrategy(recipe, durationSeconds).kind !== "unsupported";
      });
      if (!others[0]) throw error;
      return buildProposal(context, spec(others[0].id));
    }
  },
});

/** What a recording proposal says when an image to video model was chosen for the run while a read is approved (A42). */
export const OWN_VOICE_LEAD =
  "This recording will carry the video model's own voice and will not use the approved read. The read stays approved: to make the recording from it, propose the recording again without choosing a model.";

/**
 * What a recording proposal without an approved read says when the character has a hosted voice:
 * the recording carries the video model's own voice, and a read can be made first (A41).
 */
function withoutReadNote(store: Store, content: ContentPiece): { lead?: string } {
  const character = projectCharacter(store, content.projectId);
  const voice = character?.bible.references.providerVoice;
  if (!character || !voice) return {};
  const reads = content.read.state === "open" && content.read.candidateIds.length > 0;
  const next = reads ? "approve one of the reads" : "make the read first (every line in that voice, generate_voice_over with read true) and approve it";
  return { lead: `This recording will carry the video model's own voice, not ${voice.label}, ${character.bible.name}'s voice. For one voice from the first line to the last, ${next}, then propose the recording again.` };
}

/** Why no transcription recipe can run when the catalog holds none, naming what each planned one is waiting for. */
function noTranscriptionRecipe(): string {
  const pending = PLANNED_TRANSCRIPTION_RECIPES.map((recipe) => `${recipe.title} is not ready yet (${recipe.pending.split(". ")[0]}.)`).join(" ");
  return `No transcription recipe can run here. ${pending}`;
}

/** Whether a transcription can run for an Ad, with the recipe it would use, or why not in plain words. */
export type TranscriptionAvailability = { runnable: true; recipe: Recipe; recipeTitle: string } | { runnable: false; reason: string };

/** A recipe's model name, without the partner-node mark or where it runs. */
function modelName(recipe: Pick<Recipe, "title">): string {
  return recipe.title.replace(/ \(partner node\)/, "").replace(/ on Comfy (Cloud|Router)$/, "");
}

/**
 * Why the unrequested pick failed, in one sentence a person can act on. A partner-node workflow runs
 * on Comfy Cloud only, so without a Comfy key it cannot run anywhere: that is said with what to set
 * up. Otherwise the placement's own reason for the starter recipe, or the pick's refusal.
 */
function whyNoTranscription(context: ToolContext, recipes: readonly Recipe[], refusal: string): string {
  const { routing, executors } = requireGeneration(context);
  const placing = routing?.();
  const starterId = DEFAULT_RECIPE_IDS.speech_to_text?.primary;
  const real = recipes.filter((recipe) => recipe.capability === "speech_to_text" && recipe.kind !== "mock");
  const starter = real.find((recipe) => recipe.id === starterId) ?? real[0];
  if (!starter) return refusal;
  const hasKey = placing ? placing.hasComfyKey : !!executors.router;
  if (!hasKey && recipePartnerNodes(starter).length) {
    const local = placing ? defaultWorkflowBackend(placing.backends) : undefined;
    const elsewhere = local && local.id !== CLOUD_BACKEND_ID ? `; ${local.label} cannot run it, because a partner node runs on Comfy Cloud only` : "";
    return `Transcription uses ${modelName(starter)} on Comfy Cloud, which needs a Comfy API key in Settings and a Comfy plan with API access${elsewhere}.`;
  }
  const placement = placing ? placeRecipe(starter, placing) : undefined;
  return placement && !placement.ok ? placement.reason : refusal;
}

/**
 * Whether a transcription of this Ad's recording can run here, decided the way `transcribe_take`
 * proposes it: the same recipe choice (`proposalRecipe`: requested, project and workspace
 * preferences, the mode's default, the starter chain), the same placement (`placeForProposal`), and
 * the same executor lookup (`executors.forRecipe`). The agent loop reads it each turn, so the
 * assistant never offers the recording path on an install that cannot transcribe it. A planned
 * recipe asked for by id says what it is waiting for; an id not in the catalog throws `not_found`.
 */
export async function transcriptionAvailability(context: ToolContext, scope: { projectId: string; contentId: string; recipeId?: string }): Promise<TranscriptionAvailability> {
  const generation = requireGeneration(context);
  if (scope.recipeId) {
    const planned = plannedRecipe(scope.recipeId);
    if (planned) return { runnable: false, reason: `${planned.title} cannot run yet: ${planned.pending}` };
  }
  const recipes = await generation.recipes();
  if (!scope.recipeId && !recipes.some((recipe) => recipe.capability === "speech_to_text")) return { runnable: false, reason: noTranscriptionRecipe() };
  const spec = { projectId: scope.projectId, capability: "speech_to_text" as const, recipeId: scope.recipeId, target: { kind: "take" as const, contentId: scope.contentId, slot: "transcript" as const } };
  try {
    // A transcription takes the recording and no reference images.
    const picked = await proposalRecipe(context, spec, 0);
    const placed = placeForProposal(context, picked);
    if (!generation.executors.forRecipe(placed.recipe)) return { runnable: false, reason: `${placed.title} cannot run with the keys and backends configured now.` };
    return { runnable: true, recipe: placed.recipe, recipeTitle: placed.title };
  } catch (error) {
    // A recipe id that is not in the catalog stays a not_found failure, as for any proposal.
    if (!(error instanceof ServiceError) || error.code !== "invalid") throw error;
    // A recipe the caller named keeps its own refusal (where it cannot run, and why).
    return { runnable: false, reason: scope.recipeId ? error.message : whyNoTranscription(context, recipes, error.message) };
  }
}

export const transcribeTake = defineTool({
  name: "transcribe_take",
  description:
    "Propose a transcription of the Ad's approved talking recording with word timestamps (speech to text), so the beats can be aligned to times and the edit decision list drafted (save_edl). Fish Audio takes no vocabulary, so the script's lines are not sent: they are kept on the proposal, and save_edl lines each beat up with the heard words afterwards (a few misheard words never shift a beat). Spends like any generation: returns a proposal for the gate. It runs Fish Audio transcribe-2-pro on Comfy Cloud, a partner node: it needs a Comfy API key and a Comfy plan with API access, never runs on a self-hosted ComfyUI or a deployment, and was verified on a real account on December 20, 2026. Open-weights Whisper on Comfy Cloud is planned; list_recipes with capability speech_to_text shows what it is waiting for. When nothing can transcribe here, it is refused with the reason.",
  input: z.object({ contentId: IdSchema, recipeId: RecipeIdSchema.optional() }).strict(),
  output: GenerationProposalSchema,
  run: async (context, input) => {
    const { store } = context;
    const content = store.content.getRequired(input.contentId);
    const availability = await transcriptionAvailability(context, { projectId: content.projectId, contentId: content.id, recipeId: input.recipeId });
    if (!availability.runnable) fail("invalid", availability.reason);
    const take = approvedTake(store, content);
    if (!take.video?.hasAudio) fail("invalid", "The approved recording has no sound to transcribe.");
    const script = store.scripts.get(content.scriptId, content.scriptVersion) ?? fail("storage", "This Ad's script version is missing.");
    const words = script.beats.map((beat) => beat.spokenLine.trim()).filter(Boolean).join(" ");
    const vocabulary = (words || script.title).slice(0, 1000);
    return buildProposal(context, {
      projectId: content.projectId,
      capability: "speech_to_text",
      recipeId: input.recipeId,
      shot: { kind: "transcript", vocabulary },
      references: [{ role: "take", assetId: take.id }],
      count: 1,
      target: { kind: "take", contentId: content.id, slot: "transcript" },
    });
  },
});

export const saveEdl = defineTool({
  name: "save_edl",
  description:
    "Save the Ad's edit decision list (EDL), a document in the artifact panel. With draft true, or when the Ad has none yet and no windows or captions are given, it is drafted from the newest transcript of the approved talking recording: each b-roll or text card beat whose line is heard gets a window from its first word to the next line's first word, and each beat's on-screen text becomes a caption over the same stretch. With windows and/or captions, those replace the current ones (times in seconds on the recording; windows show b-roll or text card beats, at least 0.5 s, in order, never overlapping). Every save is a new version; re-export with assemble_ad strategy take_cutaways. Nothing is generated.",
  input: z
    .object({
      contentId: IdSchema,
      draft: z.boolean().default(false).describe("Draft it again from the recording's transcript, replacing the current windows and captions."),
      windows: z.array(EdlWindowSchema).max(8).optional().describe("The b-roll windows: { beatIndex, start, end } in seconds on the recording."),
      captions: z.array(EdlCueSchema).max(64).optional().describe("The captions: { start, end, text } in seconds on the recording."),
    })
    .strict(),
  output: z.object({
    content: ContentPieceSchema,
    edl: EdlSchema,
    /** The saved version, or null when nothing changed. */
    version: z.number().int().positive().nullable(),
    /** Non-talking beats the draft could not place (no line, or a line the recording never says). */
    unplaced: z.array(z.number().int().positive()),
    /** Beats placed by estimate: none of their words was heard, so they sit in the gap their neighbours leave. */
    estimated: z.array(z.number().int().positive()),
  }),
  run: async (context, input) => {
    const { store, now } = context;
    const before = store.content.getRequired(input.contentId);
    const editing = input.windows !== undefined || input.captions !== undefined;
    if (input.draft && editing) fail("invalid", "Draft the list or edit it, not both in one save.");
    const drafted = input.draft || (!editing && !before.edl) ? await draftEdlFor(store, before) : null;
    return store.transaction(() => {
      const content = store.content.getRequired(input.contentId);
      if (content.revision !== before.revision && drafted) fail("conflict", "The Ad changed while the list was being drafted. Save again.");
      const script = store.scripts.get(content.scriptId, content.scriptVersion) ?? fail("storage", "This Ad's script version is missing.");
      const current = content.edl;
      if (!drafted && !current) fail("invalid", "This Ad has no edit decision list yet. Draft it first (draft true).");
      if (!drafted && current) {
        // Editing a list for another recording, or an older script, would save times that match nothing.
        if (content.take.state !== "approved" || current.take.assetId !== content.take.assetId) {
          fail("conflict", "This edit decision list was drafted for another recording. Draft it again from the approved recording's transcript (draft true), then edit it.");
        }
        if (current.scriptVersion < content.scriptVersion) {
          fail("conflict", "The script changed since this edit decision list was drafted. Draft it again (draft true), then edit it.");
        }
      }
      const edl = drafted ? reviseEdl(drafted.edl, {}, script) : reviseEdl(current!, { windows: input.windows, captions: input.captions }, script);
      const unplaced = drafted?.unplaced ?? [];
      if (current && sameContent(current, edl)) return { content, edl: current, version: null, unplaced, estimated: estimatedBeats(current) };
      const saved = store.content.update(setEdl(content, edl, now()));
      const document = recordDocument(context, "edl", saved.id, saved.edl!);
      return { content: saved, edl: saved.edl!, version: document?.version ?? null, unplaced, estimated: estimatedBeats(saved.edl!) };
    });
  },
});
