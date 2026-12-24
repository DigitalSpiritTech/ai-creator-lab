/**
 * "The Spare Key" on the real tools and a temporary store, offline, the mock making real mp4 clips:
 * the harness the A53 and A55 tests share (Avery Lane in Sarah, Jonah Pike in Adrian, the invented
 * people in docs/PRODUCT.md).
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterEach } from "node:test";
import type { ContentPiece } from "@creator-lab/core/domain/content";
import type { GenerationProposal } from "@creator-lab/core/domain/job";
import type { CharacterItem, ProviderVoice } from "@creator-lab/core/domain/library";
import type { ExecutorSet } from "@creator-lab/executors";
import { MockExecutor } from "@creator-lab/executors";
import { FISH_STOCK_VOICES } from "@creator-lab/recipes/voices";
import { type ToolContext, callTool, createGenerationContext } from "@/server/tools";
import type { BeatVoiceView } from "@/server/tools/beat-read";
import type { PieceSummary } from "@/server/tools/project";
import { startProject } from "@/server/tools/project";
import { averyBible, clock, generateAssets, jonahBible, tempStore } from "./domain-fixtures";

const workflowsDir = fileURLToPath(new URL("../../packages/recipes/workflows", import.meta.url));
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

export const SARAH: ProviderVoice = { ...FISH_STOCK_VOICES.find((voice) => voice.label === "Sarah")! };
export const ADRIAN: ProviderVoice = { ...FISH_STOCK_VOICES.find((voice) => voice.label === "Adrian")! };
export const TTS = "mock-text-to-speech";

/** The real tools on a temporary store, offline, the mock making real mp4 clips. */
export function harness(owner?: string) {
  const context = tempStore();
  cleanups.push(context.cleanup);
  const now = clock();
  const base = createGenerationContext(context.store, { workflowsDir });
  const mock = new MockExecutor({ jobs: context.store.jobs, video: "mp4", now });
  const executors: ExecutorSet = { ...base.executors, mock, forRecipe: (recipe) => (recipe.kind === "mock" ? mock : base.executors.forRecipe(recipe)) };
  const tools: ToolContext = { store: context.store, now, newId: randomUUID, generation: { ...base, executors, allowanceUsd: () => 5, sleep: async () => undefined }, ...(owner ? { ownerId: owner } : {}) };
  const call = (name: string, input: unknown, using: ToolContext = tools) => callTool(using, name, input);
  const ok = async <T = GenerationProposal>(name: string, input: unknown, using: ToolContext = tools): Promise<T> => {
    const result = await call(name, input, using);
    if (!result.ok) assert.fail(`${name} failed: ${result.failure.code} ${result.failure.message}`);
    return result.output as T;
  };
  const refused = async (name: string, input: unknown, using: ToolContext = tools): Promise<string> => {
    const result = await call(name, input, using);
    assert.equal(result.ok, false, `${name} should be refused`);
    return result.ok ? "" : result.failure.message;
  };
  const submit = async (proposal: GenerationProposal): Promise<string[]> => {
    const { results } = await ok<{ results: { outcome: string; assetIds: string[] }[] }>("submit_proposal", { proposal, wait: true, confirmUnquoted: true });
    for (const entry of results) assert.equal(entry.outcome, "completed", JSON.stringify(entry));
    return results.flatMap((entry) => entry.assetIds);
  };
  return { ...context, now, tools, call, ok, refused, submit };
}

export type Harness = ReturnType<typeof harness>;

export async function castCharacter(h: Harness, projectId: string, bible: ReturnType<typeof averyBible>, wardrobe: string, voice: ProviderVoice | null) {
  const { character } = await h.ok<{ character: CharacterItem }>("save_character_bible", { projectId, wardrobe, bible });
  for (const slot of ["face", "body"] as const) {
    const { assetIds } = await generateAssets(h.store, h.now, { projectId, target: { kind: "character_reference", characterId: character.id, slot } });
    await h.ok("select_reference", { characterId: character.id, slot, assetId: assetIds[0] });
  }
  const sheet = await generateAssets(h.store, h.now, { projectId, target: { kind: "reference_sheet", characterId: character.id } });
  await h.ok("approve", { kind: "sheet", projectId, characterId: character.id, assetId: sheet.assetIds[0] });
  if (voice) await h.ok("set_character_voice", { characterId: character.id, voice });
  return character.id;
}

/** A beat as `save_script` takes it, with the cast's ids. */
export type BeatDraft = Record<string, unknown>;

/**
 * "The Spare Key", episode 1: Avery (Sarah) and Jonah (Adrian) each say a line, then a b-roll
 * cliffhanger (or `extra(avery, jonah)` beats in its place, or with `only` those beats alone); every
 * still approved. Avery is linked first.
 */
export async function spareKey(extra?: (avery: string, jonah: string) => BeatDraft[], options: { only?: boolean } = {}) {
  const h = harness();
  const { project } = startProject(h.tools, { name: "The Spare Key", appId: "microdrama" });
  const avery = await castCharacter(h, project.id, averyBible(), "Oatmeal knit sweater and jeans", SARAH);
  const jonah = await castCharacter(h, project.id, jonahBible(), "Faded green field jacket over a gray henley", ADRIAN);
  const opening: BeatDraft[] = [
    { type: "talking", purpose: "hook", spokenLine: "This key is not mine.", onScreenText: "", visual: "Avery holds up a brass key by her mailbox.", setting: "apartment hallway", productVisible: false, durationSeconds: 4, inFrame: [avery], speakerId: avery },
    { type: "talking", purpose: "setup", spokenLine: "Not mine either.", onScreenText: "", visual: "Jonah leans in his doorway across the hall.", setting: "apartment hallway", productVisible: false, durationSeconds: 3, inFrame: [jonah], speakerId: jonah },
  ];
  const rest = extra?.(avery, jonah) ?? [{ type: "broll", purpose: "cliffhanger", spokenLine: "", onScreenText: "Whose door?", visual: "The key turning slowly in an unmarked lock.", setting: "apartment hallway", productVisible: false, durationSeconds: 3 }];
  const beats = options.only ? rest : [...opening, ...rest];
  const { script } = await h.ok<{ script: { id: string } }>("save_script", { projectId: project.id, title: "The key", beats });
  const content = await h.ok<ContentPiece>("plan_shots", { projectId: project.id, scriptId: script.id, episodeNumber: 1 });
  for (const shot of content.shots) {
    const [stillId] = await h.submit(await h.ok("compose_still", { contentId: content.id, beatIndex: shot.beatIndex, count: 1 }));
    await h.ok("approve", { kind: "still", contentId: content.id, beatIndex: shot.beatIndex, assetId: stillId });
  }
  const read = async (beatIndex: number) => (await h.submit(await h.ok("generate_voice_over", { projectId: project.id, contentId: content.id, beatIndex, recipeId: TTS })))[0];
  const approveRead = (beatIndex: number, assetId: string) => h.ok("approve", { kind: "voice", contentId: content.id, beatIndex, assetId });
  const clip = async (beatIndex: number, recipeId?: string) => (await h.submit(await h.ok("generate_clip", { contentId: content.id, beatIndex, ...(recipeId ? { recipeId } : {}) })))[0];
  const approveClip = (beatIndex: number, assetId: string) => h.ok("approve", { kind: "clip", contentId: content.id, beatIndex, assetId });
  const summary = async (): Promise<PieceSummary> => (await h.ok<{ summaries: PieceSummary[] }>("get_project_state", { projectId: project.id })).summaries.find((entry) => entry.contentId === content.id)!;
  const beatVoices = async (): Promise<BeatVoiceView[]> => (await summary()).beatVoices!;
  const piece = () => h.store.content.getRequired(content.id);
  const setVoice = (characterId: string, voice: ProviderVoice | null) => h.ok("set_character_voice", { characterId, voice });
  /** Beats 2 and 3 done (Jonah's read and clip, the b-roll clip), so the export turns on beat 1. */
  const finishOthers = async () => {
    await approveRead(2, await read(2));
    await approveClip(2, await clip(2));
    await approveClip(3, await clip(3));
  };
  return { ...h, project, avery, jonah, script, content, read, approveRead, clip, approveClip, summary, beatVoices, piece, setVoice, finishOthers };
}
