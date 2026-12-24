/**
 * Voice tools: the voice sample a character's voice-overs are cloned from, and the voice-over
 * proposal for one beat or, with `read`, the recording's read (every line in one voice, A40). The
 * clip for a b-roll beat or text card is ambient only; its line is read in the creator's voice and
 * mixed in at export. A character with a hosted voice (A39) is read in it by the recipe that takes
 * its id (Fish Audio on Router), with no voice sample.
 * @packageDocumentation
 */
import { z } from "zod";
import { type Recipe, VOICE_ID_SLOT, placeRecipe, recipeVoiceInput } from "@creator-lab/core/catalog";
import type { Asset } from "@creator-lab/core/domain/asset";
import { IdSchema, RecipeIdSchema } from "@creator-lab/core/domain/common";
import { type ContentPiece, assertFitsRecording } from "@creator-lab/core/domain/content";
import { MAX_TAKE_SECONDS } from "@creator-lab/core/domain/edl";
import { fail } from "@creator-lab/core/domain/failure";
import { GenerationProposalSchema, type GenerationTarget } from "@creator-lab/core/domain/job";
import { type CharacterItem, CharacterItemSchema, type ProviderVoice, setCharacterReference } from "@creator-lab/core/domain/library";
import { scriptReadLines } from "@creator-lab/core/domain/read";
import type { Script } from "@creator-lab/core/domain/script";
import type { ReadSpec } from "@creator-lab/core/domain/shot-spec";
import { extractVoiceSample } from "@/server/media/audio";
import { type ProposalSpec, buildProposal, proposalRecipe } from "@/server/tools/proposals";
import { voiceSampleOf } from "@/server/tools/voice-sample";
import { type ToolContext, defineTool, requireGeneration } from "@/server/tools/registry";
import { requireActiveAsset } from "@/server/tools/shared";
import { beatCastIn, castMember, linkedCharacters } from "@/server/tools/cast";
import { firstCharacter } from "@creator-lab/core/domain/cast";
import { type WouldRead, characterName, isEpisodeTalking, ownVoice } from "@/server/tools/beat-read";
import type { Store } from "@/server/store";

function linkedCharacter(store: Store, projectId: string, characterId?: string): CharacterItem {
  for (const link of store.library.listLinks(projectId)) {
    if (link.kind !== "character" || (characterId && link.itemId !== characterId)) continue;
    const item = store.library.get(link.itemId);
    if (item && item.kind === "character" && !item.archived) return item;
  }
  return fail("not_found", characterId ? "This character is not linked to the project." : "Link or create a character for this project first.");
}

function latestAd(store: Store, projectId: string, contentId?: string): ContentPiece {
  if (contentId) return store.content.getRequired(contentId);
  const pieces = store.content.listByProject(projectId);
  // In a series the newest-updated piece may be another episode than the one meant (A48).
  const episodes = pieces.filter((piece) => piece.type === "episode");
  if (episodes.length > 1) {
    fail("invalid", `This series has ${episodes.length} episodes. Name the episode with contentId (get_project_state lists them under episodes), so the right episode's beat is read.`);
  }
  const content = pieces.sort((a, b) => b.updatedAt - a.updatedAt)[0];
  return content ?? fail("not_found", "This project has no Ad yet. Save a script and plan its shots first.");
}

function scriptOf(store: Store, content: ContentPiece): Script {
  return store.scripts.get(content.scriptId, content.scriptVersion) ?? fail("storage", "This content piece's script version is missing.");
}

/**
 * The first approved talking clip in cut order, with its spoken line. With `characterId`, only a
 * clip of a beat that character speaks (its speakerId, or the project's first character when the
 * beat names none), so a voice sample is never taken from another character's line. In a project
 * whose beats name no speaker and whose sample is for its first character, that is every talking
 * beat, as before.
 */
function approvedTalkingClip(store: Store, projectId: string, characterId?: string): { clip: Asset; line: string } | undefined {
  const first = firstCharacter(linkedCharacters(store, projectId))?.id;
  for (const content of store.content.listByProject(projectId).sort((a, b) => b.updatedAt - a.updatedAt)) {
    const script = store.scripts.get(content.scriptId, content.scriptVersion);
    if (!script) continue;
    for (const shotId of content.cut.order) {
      const shot = content.shots.find((entry) => entry.id === shotId);
      const beat = shot && script.beats[shot.beatIndex - 1];
      if (!shot || !beat || beat.type !== "talking" || shot.clip.state !== "approved") continue;
      if (characterId && (beat.speakerId ?? first) !== characterId) continue;
      const clip = store.assets.get(shot.clip.assetId);
      if (clip && clip.kind === "video" && clip.state.state === "active" && clip.video?.hasAudio) return { clip, line: beat.spokenLine };
    }
  }
  return undefined;
}

/** What to do when a character has no voice sample: approve a talking clip, or upload a recording. */
function sampleWaysOut(): string {
  return "approve a talking clip (its audio becomes the sample), or upload a recording of the creator's voice on the Assets tab";
}

/**
 * The character's voice sample, taking it from the first approved talking clip when none is set.
 * Returns the sample and whether the character was updated. `missing` replaces the refusal when
 * there is none (a hosted voice that cannot run says so, A43).
 */
export async function ensureVoiceSample(
  context: ToolContext,
  projectId: string,
  character: CharacterItem,
  missing?: string,
): Promise<{ sample: Asset; character: CharacterItem; taken: boolean }> {
  const { store } = context;
  const current = character.bible.references.voiceAssetId ? store.assets.get(character.bible.references.voiceAssetId) : undefined;
  if (current && current.state.state === "active" && current.kind === "audio") return { sample: current, character, taken: false };
  const found = approvedTalkingClip(store, projectId, character.id);
  if (!found) {
    fail("invalid", missing ?? `${character.bible.name} has no voice sample yet. Approve a talking clip (its audio becomes the sample), or upload a recording of the creator's voice on the Assets tab.`);
  }
  const sample = await extractVoiceSample(store, found.clip, found.line, { now: context.now(), newId: context.newId });
  const updated = store.library.update(setCharacterReference(character, "voice", sample, context.now())) as CharacterItem;
  return { sample, character: updated, taken: true };
}

export const extractVoiceSampleTool = defineTool({
  name: "extract_voice_sample",
  description:
    "Set a character's voice sample, which every voice-over is cloned from: with clipAssetId, that clip's audio track; without it, the first approved talking clip's. Uploaded recordings are set with select_reference slot voice instead. Example: the user approved beat 1's talking clip and asks for the b-roll voice-overs.",
  input: z
    .object({
      projectId: IdSchema,
      characterId: IdSchema.optional(),
      clipAssetId: IdSchema.optional().describe("A clip with sound from this project; default: the first approved talking clip."),
    })
    .strict(),
  output: z.object({ character: CharacterItemSchema, sample: z.object({ assetId: IdSchema, durationSeconds: z.number(), transcript: z.string().nullable() }) }),
  run: async (context, input) => {
    const { store } = context;
    const character = linkedCharacter(store, input.projectId, input.characterId);
    let sample: Asset;
    let updated: CharacterItem;
    if (input.clipAssetId) {
      const clip = requireActiveAsset(store, input.clipAssetId, ["video"]);
      if (clip.projectId !== input.projectId) fail("invalid", "Choose a clip from this project.");
      assertSeriesClipSpeaker(store, input.projectId, clip, character);
      const line = clipLine(store, input.projectId, clip.id);
      sample = await extractVoiceSample(store, clip, line, { now: context.now(), newId: context.newId });
      updated = store.library.update(setCharacterReference(character, "voice", sample, context.now())) as CharacterItem;
    } else {
      const found =
        approvedTalkingClip(store, input.projectId, character.id) ??
        fail("invalid", input.characterId ? `No talking clip of ${character.bible.name} is approved yet. Approve a clip of a beat ${character.bible.name} speaks, or name a clip with clipAssetId.` : "No talking clip is approved yet. Approve one, or name a clip with clipAssetId.");
      sample = await extractVoiceSample(store, found.clip, found.line, { now: context.now(), newId: context.newId });
      updated = store.library.update(setCharacterReference(character, "voice", sample, context.now())) as CharacterItem;
    }
    return { character: updated, sample: { assetId: sample.id, durationSeconds: sample.audio?.durationSeconds ?? 0, transcript: sample.audio?.transcript ?? null } };
  },
});

/**
 * In a series (a project with episodes), a character's voice sample comes only from a clip of a beat
 * that character speaks (A60): a talking beat whose speaker, as the tools read it (the one the beat
 * names, in a two-shot too, else the project's first character), is this character. A clip of
 * another character's beat, of a b-roll or text-card beat, or of no episode's beat (a loose clip) is
 * refused, naming whose it is. A project without episodes (an Ad, a Video, a Short) is unchanged.
 */
function assertSeriesClipSpeaker(store: Store, projectId: string, clip: Asset, character: CharacterItem): void {
  const episodes = store.content.listByProject(projectId).filter((content) => content.type === "episode");
  if (!episodes.length) return;
  const name = character.bible.name;
  const choose = `Choose a clip of a beat ${name} speaks (extract_voice_sample with that clip as clipAssetId).`;
  for (const content of episodes) {
    const script = store.scripts.get(content.scriptId, content.scriptVersion);
    for (const shot of content.shots) {
      const slot = shot.clip;
      const holds = slot.state !== "empty" && (slot.candidateIds.includes(clip.id) || (slot.state === "approved" && slot.assetId === clip.id));
      const beat = script?.beats[shot.beatIndex - 1];
      if (!holds || !beat) continue;
      const where = `This clip is beat ${beat.index}'s of episode ${content.episode?.number ?? "?"}`;
      if (beat.type !== "talking") fail("invalid", `${where}, which is ${beat.type === "broll" ? "b-roll" : "a text card"}, so its sound is not anyone's voice. ${choose}`);
      let speaker: { id: string; name: string } | null;
      try {
        speaker = beatCastIn(store, projectId, beat).speaker;
      } catch {
        // An archived or unlinked speaker is still named from its record (A61), never by its id.
        speaker = beat.speakerId ? { id: beat.speakerId, name: characterName(store)(beat.speakerId) } : null;
      }
      if (speaker?.id === character.id) return;
      const other = speaker?.name ?? "no character";
      fail("invalid", `${where}, which ${other} speaks, so its sound is ${other}'s voice, not ${name}'s. ${choose}`);
    }
  }
  fail("invalid", `This clip is not a clip of any episode's beat, so whose voice it carries cannot be told. ${choose}`);
}

/** The spoken line of the beat a clip is approved for, when it is a talking beat. */
function clipLine(store: Store, projectId: string, clipAssetId: string): string | undefined {
  for (const content of store.content.listByProject(projectId)) {
    const script = store.scripts.get(content.scriptId, content.scriptVersion);
    for (const shot of content.shots) {
      const beat = script?.beats[shot.beatIndex - 1];
      if (shot.clip.state !== "empty" && shot.clip.candidateIds.includes(clipAssetId) && beat?.type === "talking") return beat.spokenLine;
    }
  }
  return undefined;
}

/**
 * How a voice-over or read is voiced: the character's hosted voice by its id, or a clone of the voice
 * sample. `unsampled` is the refusal when the sample is a fallback for a hosted voice that cannot
 * run and there is no sample either (A43).
 */
type VoiceChoice = { kind: "hosted"; recipe: Recipe; voice: ProviderVoice } | { kind: "sample"; recipeId?: string; note: string; unsampled?: string };

/** Whether a recipe can run here: placed on a backend when backends decide it, else an executor for it. */
function canRun(context: ToolContext, recipe: Recipe): boolean {
  const generation = requireGeneration(context);
  const routing = generation.routing?.();
  return routing ? placeRecipe(recipe, routing).ok : !!generation.executors.forRecipe(recipe);
}

/** Whether a recipe reads in a hosted voice for this character: one that takes an id, or the mock standing in for one when the character has a voice. */
function readsHostedVoice(recipe: Recipe, hosted: ProviderVoice | null): boolean {
  if (recipe.kind === "mock") return recipe.capability === "text_to_speech" && hosted !== null;
  return recipeVoiceInput(recipe) === "id";
}

/**
 * The voice a voice-over or read is made in, first match wins: a recipe named for this run, then the
 * project's preference for text to speech (a hosted-voice preference only when the character has a
 * hosted voice and the recipe can run), then the character's hosted voice on the recipe that reads
 * it when one can run here, then the voice sample as before (the workspace default and the starter
 * chain pick the cloning recipe). A hosted-voice recipe named for a character without a hosted voice
 * is refused with the fix. A character without a hosted voice is voiced exactly as before.
 */
async function chooseVoice(context: ToolContext, projectId: string, character: CharacterItem, requested: string | undefined): Promise<VoiceChoice> {
  const generation = requireGeneration(context);
  const recipes = await generation.recipes();
  const hosted = character.bible.references.providerVoice;
  const name = character.bible.name;
  const byId = (id: string) => recipes.find((recipe) => recipe.id === id && recipe.capability === "text_to_speech");
  if (requested) {
    const recipe = recipes.find((entry) => entry.id === requested) ?? fail("not_found", `There is no recipe ${requested}.`);
    if (recipeVoiceInput(recipe) === "id" && !hosted) {
      fail("invalid", `${recipe.title} reads in a hosted voice chosen by its id, and ${name} has none. Set ${name}'s voice first (set_character_voice, or the voice on the character in the Library), or leave the recipe out to clone ${name}'s voice sample.`);
    }
    return readsHostedVoice(recipe, hosted) && hosted ? { kind: "hosted", recipe, voice: hosted } : { kind: "sample", recipeId: requested, note: "" };
  }
  const preferredId = context.store.preferences.get(projectId).recipes.text_to_speech;
  const preferred = preferredId ? byId(preferredId) : undefined;
  if (preferred && hosted && readsHostedVoice(preferred, hosted) && canRun(context, preferred)) return { kind: "hosted", recipe: preferred, voice: hosted };
  // A cloning preference keeps its place: the recipe pick reads it before the workspace default.
  if (preferred && recipeVoiceInput(preferred) === "sample" && canRun(context, preferred)) return { kind: "sample", note: "" };
  if (!hosted) return { kind: "sample", note: "" };
  const reading = recipes.filter((recipe) => recipe.capability === "text_to_speech" && recipe.kind === "router" && recipeVoiceInput(recipe) === "id" && recipe.provider === hosted.provider);
  const runnable = reading.find((recipe) => canRun(context, recipe));
  if (runnable) return { kind: "hosted", recipe: runnable, voice: hosted };
  // When no recipe that reads hosted voices can run, a Settings default that reads one still does
  // (A51: the mock offline), before the voice sample.
  const defaultId = context.store.workspace.get().defaultRecipes.text_to_speech;
  const settingsDefault = defaultId ? byId(defaultId) : undefined;
  if (settingsDefault && readsHostedVoice(settingsDefault, hosted) && canRun(context, settingsDefault)) return { kind: "hosted", recipe: settingsDefault, voice: hosted };
  const why = reading[0] ? `${reading[0].title} cannot run here (it needs a Comfy API key)` : "no recipe that reads hosted voices is installed";
  return { kind: "sample", note: `${name}'s voice is ${hosted.label}, a hosted voice, but ${why}, so this clones ${name}'s voice sample instead.`, unsampled: hostedCannotRun(context, character, hosted, reading[0]) };
}

/**
 * The voice a read for a character would be made in now, with no recipe named (A48's project view):
 * the same choice `generate_voice_over` makes. `none` when it would clone a sample the character
 * does not have, with how to give the character a voice.
 */
export async function wouldReadIn(context: ToolContext, projectId: string, character: CharacterItem): Promise<WouldRead> {
  const { hosted, sample } = ownVoice(context.store, character);
  const name = character.bible.name;
  const none = { recipeId: null, recipeTitle: null };
  if (!hosted && !sample) {
    return {
      source: "none",
      hosted: null,
      sampleAssetId: null,
      ...none,
      note: `${name} has no voice yet, so ${name}'s clips carry the video model's own voice, which can differ from beat to beat. Set ${name}'s voice (set_character_voice) or give ${name} a voice sample (upload a recording on the Assets tab).`,
    };
  }
  // Without the generation context (recipes) the hosted voice is shown as the voice, as set.
  if (!context.generation) return hosted ? { source: "hosted", hosted, sampleAssetId: null, ...none, note: null } : { source: "sample", hosted: null, sampleAssetId: sample!.id, ...none, note: null };
  // The same choice generate_voice_over makes with no recipe named (A51: the run's recipe is the
  // person's; the project's preference and the Settings default are judged here).
  const choice = await chooseVoice(context, projectId, character, undefined);
  if (choice.kind === "hosted") return { source: "hosted", hosted: choice.voice, sampleAssetId: null, recipeId: choice.recipe.id, recipeTitle: choice.recipe.title, note: null };
  if (!sample) return { source: "unavailable", hosted, sampleAssetId: null, ...none, note: choice.unsampled ?? (choice.note || null) };
  // The recipe that would clone the sample: the recipe pick for this sample, or why none can.
  try {
    const voice = await voiceSampleOf(context, [sample], "text_to_speech", undefined);
    const recipe = await proposalRecipe(context, { capability: "text_to_speech", recipeId: choice.recipeId, projectId, target: { kind: "loose" }, aspectRatio: undefined }, 0, voice);
    return { source: "sample", hosted: null, sampleAssetId: sample.id, recipeId: recipe.id, recipeTitle: recipe.title, note: choice.note || null };
  } catch (error) {
    return { source: "unavailable", hosted, sampleAssetId: sample.id, ...none, note: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Why nothing can read for a character whose hosted voice cannot run here and who has no voice
 * sample to clone instead, with both ways out (A43): the missing Comfy key by name when that is the
 * cause, else what keeps the voice from running.
 */
function hostedCannotRun(context: ToolContext, character: CharacterItem, hosted: ProviderVoice, reader: Recipe | undefined): string {
  const name = character.bible.name;
  const generation = requireGeneration(context);
  const routing = generation.routing?.();
  const hasKey = routing ? routing.hasComfyKey : !!generation.executors.router;
  const sample = `give ${name} a voice sample to clone: ${sampleWaysOut()}`;
  if (reader && !hasKey) {
    return `${hosted.label}, ${name}'s hosted voice, needs a Comfy API key to run (${reader.title} reads it), and ${name} has no voice sample to clone instead. Either set a Comfy API key in Settings to read in ${hosted.label}, or ${sample}.`;
  }
  const why = reader ? `${reader.title} cannot run here` : "no recipe that reads hosted voices is installed";
  return `${hosted.label}, ${name}'s hosted voice, cannot be read here (${why}), and ${name} has no voice sample to clone instead. To read now, ${sample}.`;
}

/**
 * What a read's card says about the recording's limit (A44), with the script's planned length: a read
 * runs longer than the beats once spoken with pauses between lines, and a recording past the limit
 * is refused after the read was paid for.
 */
export function readLimitNote(plannedSeconds: number): string {
  const planned = Math.round(plannedSeconds * 10) / 10;
  return `A recording made from a read is at most ${MAX_TAKE_SECONDS} s; this script is planned at ${planned} s, and the read can run longer with its pauses between lines.`;
}

/** The read's target and lines: every line of the piece in beat order (A40). */
function readOf(store: Store, content: ContentPiece): { spec: ReadSpec; seconds: number; note: string } {
  const script = scriptOf(store, content);
  // A read is the sound of one talking recording, so it covers what one recording covers.
  assertFitsRecording(content, script);
  const lines = scriptReadLines(script);
  if (!lines.length) fail("invalid", "No beat has a line to read. Add the lines to the script first.");
  const planned = script.beats.reduce((sum, beat) => sum + beat.durationSeconds, 0);
  return { spec: { kind: "read", lines }, seconds: Math.min(MAX_TAKE_SECONDS, planned), note: readLimitNote(planned) };
}

export const generateVoiceOver = defineTool({
  name: "generate_voice_over",
  description:
    "Propose a voice recording: one beat's line (beatIndex), or with read true the recording's read, every line of the piece in beat order read once in one voice, each line its own paragraph so the voice pauses between lines (approve kind read; a talking recording made with generate_take then follows it, so the whole recording has one voice). The voice: a recipe named here, then the project's preference, then the character's hosted voice (set_character_voice) on the recipe that reads it (Fish Audio on Comfy Router, with a Comfy key: the voice id is sent and no voice sample is used), then the creator's cloned voice from the character's voice sample (taken from the first approved talking clip when none is set). A recipe that reads hosted voices is refused for a character without one, with the fix. On a b-roll or text card beat the approved recording is the voice-over the export mixes over the clip; on a talking beat it is the speech a lip-synced clip is made from (generate_clip with mode speech). Chatterbox Turbo needs a sample longer than 5.0 s and Qwen3-TTS needs the words spoken in it (a talking clip's sample has them, an uploaded recording has none): without a recipeId one that can use the sample is proposed and the card says why; naming one that cannot, or a sample neither can use (a short upload), is refused with the fix. Nothing is generated until the user approves the proposal. Example: beat 2 is b-roll with a line and has no approved voice-over.",
  input: z
    .object({
      projectId: IdSchema,
      contentId: IdSchema.optional().describe("Default: the project's newest Ad."),
      beatIndex: z.number().int().positive().optional().describe("The beat whose line is read; required unless read is true."),
      read: z.boolean().default(false).describe("The recording's read: every line of the piece in beat order, as one recording in one voice."),
      recipeId: RecipeIdSchema.optional(),
      count: z.number().int().min(1).max(4).default(1),
    })
    .strict()
    .superRefine((input, issues) => {
      if (input.read && input.beatIndex !== undefined) issues.addIssue({ code: "custom", message: "A read covers every line; leave beatIndex out with read true.", path: ["beatIndex"] });
      if (!input.read && input.beatIndex === undefined) issues.addIssue({ code: "custom", message: "beatIndex is required unless read is true.", path: ["beatIndex"] });
    }),
  output: GenerationProposalSchema,
  run: async (context, input) => {
    const { store } = context;
    const content = latestAd(store, input.projectId, input.contentId);
    if (content.projectId !== input.projectId) fail("invalid", "This Ad belongs to another project.");
    let shot: ProposalSpec["shot"];
    let target: GenerationTarget;
    let durationSeconds: number;
    let limitNote: string | undefined;
    // The read is every line in one voice: the project's first character's. A beat's line is read
    // in its speaker's voice (the project's first character when the beat names none, as before).
    let character: CharacterItem;
    /** An episode's talking beat (A48): its read is the speech its clip is then made from. */
    let beatLead: string | undefined;
    if (input.read) {
      const read = readOf(store, content);
      limitNote = read.note;
      shot = read.spec;
      target = { kind: "take", contentId: content.id, slot: "read" };
      durationSeconds = read.seconds;
      character = linkedCharacter(store, input.projectId);
    } else {
      const script = scriptOf(store, content);
      const beat = script.beats[input.beatIndex! - 1] ?? fail("not_found", `Beat ${input.beatIndex} is not in the script.`);
      if (!beat.spokenLine.trim()) fail("invalid", `Beat ${beat.index} has no line. Add a line to the script first.`);
      target = { kind: "shot", contentId: content.id, beatIndex: beat.index, slot: "voice" };
      durationSeconds = beat.durationSeconds;
      const speaker = beatCastIn(store, input.projectId, beat).speaker;
      character = speaker ? castMember(store, input.projectId, speaker.id).item : linkedCharacter(store, input.projectId);
      // In an episode the read names its speaker, so a read or a card for another speaker is told apart.
      const episode = content.type === "episode";
      shot = { kind: "speech", line: beat.spokenLine.trim(), ...(episode && speaker ? { speakerId: speaker.id } : {}) };
      if (isEpisodeTalking(content, beat)) {
        const name = character.bible.name;
        beatLead = `Beat ${beat.index}'s line, read as written in ${name}'s voice. Approve the read on its own first: beat ${beat.index}'s clip is then made from it (speech to video, the read as its sound), so ${name} sounds the same in every beat.`;
      }
    }
    const choice = await chooseVoice(context, input.projectId, character, input.recipeId);
    // An episode's read records the voice it is made in (A53), so a changed voice makes it out of date.
    const recordsVoice = shot?.kind === "speech" && !!shot.speakerId;
    const base = { projectId: input.projectId, capability: "text_to_speech" as const, shot, count: input.count, target, durationSeconds };
    if (choice.kind === "hosted") {
      const untried = choice.recipe.verified ? "" : ` ${choice.recipe.title.replace(/ on Comfy Router$/, "")} is not verified on a real account yet.`;
      const voice = { kind: "hosted" as const, provider: choice.voice.provider, id: choice.voice.id, label: choice.voice.label };
      return buildProposal(context, {
        ...base,
        ...(recordsVoice && shot?.kind === "speech" ? { shot: { ...shot, voice } } : {}),
        recipeId: choice.recipe.id,
        references: [],
        slots: { [VOICE_ID_SLOT]: choice.voice.id },
        lead: [beatLead, `Read in ${choice.voice.label}, ${character.bible.name}'s hosted voice; no voice sample is used.${untried}`, limitNote].filter(Boolean).join(" "),
      });
    }
    const { sample } = await ensureVoiceSample(context, input.projectId, character, choice.unsampled);
    const lead = [beatLead, choice.note, limitNote].filter(Boolean).join(" ");
    // A clone made while the speaker has a hosted voice stands in for it (A58): it matches while that
    // hosted voice is the speaker's, and a clone made before a hosted voice was set does not.
    const hosted = character.bible.references.providerVoice;
    const standsInFor = hosted ? { standsInFor: { provider: hosted.provider, id: hosted.id, label: hosted.label } } : {};
    const sampled = recordsVoice && shot?.kind === "speech" ? { shot: { ...shot, voice: { kind: "sample" as const, assetId: sample.id, ...standsInFor } } } : {};
    return buildProposal(context, { ...base, ...sampled, recipeId: choice.recipeId, references: [{ role: "voice", assetId: sample.id }], ...(lead ? { lead } : {}) });
  },
});
