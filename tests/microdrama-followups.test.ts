/**
 * The Microdrama server follow-ups (A51), through the real tools and store on mock recipes with real
 * mock clips: the episode marker on still and clip specs, the assistant view's beat voices, episode
 * lengths, and the cast's would-read voice, the voice judged against the recipe that would read it,
 * each read and clip candidate with what it was made for, the MCP server's plugin guidance, and an
 * Ad, a Video, a Short, and a Social Post unchanged.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterEach, describe, test } from "node:test";
import type { Asset } from "@creator-lab/core/domain/asset";
import { type ContentPiece, MAX_EPISODE_SECONDS, beginExport, madeLength } from "@creator-lab/core/domain/content";
import type { GenerationProposal } from "@creator-lab/core/domain/job";
import type { CharacterItem, ProviderVoice } from "@creator-lab/core/domain/library";
import { createProject } from "@creator-lab/core/domain/project";
import type { Script } from "@creator-lab/core/domain/script";
import { ShotSpecSchema } from "@creator-lab/core/domain/shot-spec";
import { createPluginRegistry, definePlugin } from "@creator-lab/core/registry";
import type { ExecutorSet } from "@creator-lab/executors";
import { MockExecutor } from "@creator-lab/executors";
import { FISH_STOCK_VOICES } from "@creator-lab/recipes/voices";
import { READ_THEN_CLIP } from "@creator-lab/content-microdrama/assistant";
import { serverPlugins } from "@/plugins/server";
import { coreContentLines } from "@/server/agent/cast-state";
import { pluginState, pluginView, pluginViewExtras, projectAssistant } from "@/server/agent/plugin-stage";
import { AGENT_TOOL_DESCRIPTIONS } from "@/server/agent/tools";
import { mcpTools, withGuidance } from "@/server/mcp/server";
import { writeSecrets } from "@/server/secrets";
import { ROSTER_TOOLS, type ToolContext, callTool, createGenerationContext } from "@/server/tools";
import type { BeatVoiceView } from "@/server/tools/beat-read";
import type { PieceSummary } from "@/server/tools/project";
import { startProject } from "@/server/tools/project";
import { averyBible, clock, generateAssets, jonahBible, ridgelineBeats, seedProject, tempStore } from "./support/domain-fixtures";

const workflowsDir = fileURLToPath(new URL("../packages/recipes/workflows", import.meta.url));
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const SARAH: ProviderVoice = { ...FISH_STOCK_VOICES.find((voice) => voice.label === "Sarah")! };
const ADRIAN: ProviderVoice = { ...FISH_STOCK_VOICES.find((voice) => voice.label === "Adrian")! };
const TTS = "mock-text-to-speech";

/** The real tools on a temporary store, the mock making real mp4 clips; offline (no Comfy key) unless `keyed`. */
function harness() {
  const context = tempStore();
  cleanups.push(context.cleanup);
  const now = clock();
  const base = createGenerationContext(context.store, { workflowsDir });
  const mock = new MockExecutor({ jobs: context.store.jobs, video: "mp4", now });
  const executors: ExecutorSet = { ...base.executors, mock, forRecipe: (recipe) => (recipe.kind === "mock" ? mock : base.executors.forRecipe(recipe)) };
  const tools: ToolContext = { store: context.store, now, newId: randomUUID, generation: { ...base, executors, allowanceUsd: () => 5, sleep: async () => undefined } };
  const ok = async <T = GenerationProposal>(name: string, input: unknown, using: ToolContext = tools): Promise<T> => {
    const result = await callTool(using, name, input);
    if (!result.ok) assert.fail(`${name} failed: ${result.failure.code} ${result.failure.message}`);
    return result.output as T;
  };
  const submit = async (proposal: GenerationProposal): Promise<string[]> => {
    const { results } = await ok<{ results: { outcome: string; assetIds: string[] }[] }>("submit_proposal", { proposal, wait: true, confirmUnquoted: true });
    for (const entry of results) assert.equal(entry.outcome, "completed", JSON.stringify(entry));
    return results.flatMap((entry) => entry.assetIds);
  };
  /** The tools with a Comfy key set (a placeholder; nothing is sent), the mock still making mp4 clips. */
  const keyed = (): ToolContext => {
    writeSecrets(context.store.dataDir, { comfyApiKey: "comfy-placeholder-key-not-real" });
    const withKey = createGenerationContext(context.store, { workflowsDir });
    const forRecipe: ExecutorSet["forRecipe"] = (recipe) => (recipe.kind === "mock" ? mock : withKey.executors.forRecipe(recipe));
    return { ...tools, generation: { ...withKey, executors: { ...withKey.executors, mock, forRecipe }, allowanceUsd: () => 5, sleep: async () => undefined } };
  };
  return { ...context, now, tools, ok, submit, keyed };
}

type Harness = ReturnType<typeof harness>;

async function castCharacter(h: Harness, projectId: string, bible: ReturnType<typeof averyBible>, wardrobe: string, voice: ProviderVoice | null) {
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

/** "The Spare Key", episode 1: a talking beat each for Avery and Jonah, then a b-roll cliffhanger. */
async function spareKey(options: { stills?: boolean; jonahVoice?: ProviderVoice | null } = {}) {
  const h = harness();
  const { project } = startProject(h.tools, { name: "The Spare Key", appId: "microdrama" });
  const avery = await castCharacter(h, project.id, averyBible(), "Oatmeal knit sweater and jeans", SARAH);
  const jonah = await castCharacter(h, project.id, jonahBible(), "Faded green field jacket over a gray henley", options.jonahVoice === undefined ? ADRIAN : options.jonahVoice);
  const beats = [
    { type: "talking", purpose: "hook", spokenLine: "This key is not mine.", onScreenText: "", visual: "Avery holds up a brass key by her mailbox.", setting: "apartment hallway", productVisible: false, durationSeconds: 4, inFrame: [avery], speakerId: avery },
    { type: "talking", purpose: "setup", spokenLine: "Not mine either.", onScreenText: "", visual: "Jonah leans in his doorway across the hall.", setting: "apartment hallway", productVisible: false, durationSeconds: 3, inFrame: [jonah], speakerId: jonah },
    { type: "broll", purpose: "cliffhanger", spokenLine: "", onScreenText: "Whose door?", visual: "The key turning slowly in an unmarked lock.", setting: "apartment hallway", productVisible: false, durationSeconds: 3 },
  ];
  const { script } = await h.ok<{ script: { id: string } }>("save_script", { projectId: project.id, title: "The key", beats });
  const content = await h.ok<ContentPiece>("plan_shots", { projectId: project.id, scriptId: script.id, episodeNumber: 1 });
  if (options.stills !== false) {
    for (const shot of content.shots) {
      const [stillId] = await h.submit(await h.ok("compose_still", { contentId: content.id, beatIndex: shot.beatIndex, count: 1 }));
      await h.ok("approve", { kind: "still", contentId: content.id, beatIndex: shot.beatIndex, assetId: stillId });
    }
  }
  const read = async (beatIndex: number) => (await h.submit(await h.ok("generate_voice_over", { projectId: project.id, contentId: content.id, beatIndex, recipeId: TTS })))[0];
  const state = (using: ToolContext = h.tools) => h.ok<{ summaries: PieceSummary[]; episodes: { contentId: string; totalSeconds: number; plannedSeconds: number; madeSeconds: number; madeFrom: { clip: number; read: number; planned: number }; limitSeconds: number; overLimit: boolean }[] }>("get_project_state", { projectId: project.id }, using);
  const beatVoices = async (using: ToolContext = h.tools): Promise<BeatVoiceView[]> => (await state(using)).summaries.find((entry) => entry.contentId === content.id)!.beatVoices!;
  const view = async (using: ToolContext = h.tools) => {
    const assistant = projectAssistant(h.store, project.id)!;
    return pluginView(h.store, project.id, assistant.contentType, await pluginViewExtras(using, project.id, assistant));
  };
  return { ...h, project, avery, jonah, script, content, read, state, beatVoices, view };
}

describe("an episode's shot spec says it is an episode's (A51)", () => {
  test("compose_still and generate_clip set episode true on an episode's spec, the read-made clip too", async () => {
    const s = await spareKey();
    const still = await s.ok("compose_still", { contentId: s.content.id, beatIndex: 1, count: 1 });
    assert.equal(still.spec?.kind, "still");
    assert.equal((still.spec as { episode?: boolean }).episode, true);
    // B-roll clip (no read) and the talking clip made from the read.
    const broll = await s.ok("generate_clip", { contentId: s.content.id, beatIndex: 3 });
    assert.equal((broll.spec as { episode?: boolean }).episode, true);
    const readId = await s.read(1);
    await s.ok("approve", { kind: "voice", contentId: s.content.id, beatIndex: 1, assetId: readId });
    const fromRead = await s.ok("generate_clip", { contentId: s.content.id, beatIndex: 1 });
    assert.equal(fromRead.capability, "speech_to_video");
    assert.equal((fromRead.spec as { episode?: boolean }).episode, true);
  });

  test("the schemas take episode true or nothing; false is refused, so absent is the only other value", () => {
    const beat = { index: 1, type: "talking", purpose: "hook", spokenLine: "Hi.", onScreenText: "", visual: "A hallway.", setting: "", productVisible: false, durationSeconds: 3 };
    const parsed = (input: Record<string, unknown>) => ShotSpecSchema.parse(input) as { episode?: true };
    assert.equal(parsed({ kind: "still", beat, episode: true }).episode, true);
    assert.equal("episode" in parsed({ kind: "still", beat }), false);
    assert.equal(ShotSpecSchema.safeParse({ kind: "still", beat, episode: false }).success, false);
    assert.equal(parsed({ kind: "clip", beat, mode: "start", durationSeconds: 3, episode: true }).episode, true);
    assert.equal("episode" in parsed({ kind: "clip", beat, mode: "start", durationSeconds: 3 }), false);
  });
});

describe("the assistant view of a series (A51)", () => {
  test("beatVoices per episode and talking beat, episodeLengths, and each cast member's wouldRead; the same entries as get_project_state", async () => {
    const s = await spareKey();
    await s.ok("set_recipe_preference", { projectId: s.project.id, capability: "text_to_speech", recipeId: TTS });
    const view = await s.view();
    const voices = view.beatVoices![s.content.id];
    assert.deepEqual(voices, await s.beatVoices(), "the view's entries are get_project_state's");
    assert.deepEqual(
      voices.map((voice) => [voice.beatIndex, voice.plannedSeconds, voice.readSeconds, voice.voice.source, voice.voice.recipeId]),
      [
        [1, 4, null, "hosted", TTS],
        [2, 3, null, "hosted", TTS],
      ],
    );
    assert.deepEqual(view.episodeLengths, { [s.content.id]: { plannedSeconds: 10, madeSeconds: 10, limitSeconds: MAX_EPISODE_SECONDS, overLimit: false, beats: { clip: 0, read: 0, planned: 3 } } });
    assert.deepEqual(
      view.cast!.map((member) => [member.name, member.voice.wouldRead?.source, member.voice.wouldRead?.recipeId]),
      [
        ["Avery Lane", "hosted", TTS],
        ["Jonah Pike", "hosted", TTS],
      ],
    );
    // An approved read: its seconds on the beat, and the episode's made length follows it.
    const readId = await s.read(1);
    await s.ok("approve", { kind: "voice", contentId: s.content.id, beatIndex: 1, assetId: readId });
    const seconds = s.store.assets.get(readId)!.audio!.durationSeconds;
    const after = await s.view();
    assert.equal(after.beatVoices![s.content.id][0].readSeconds, seconds);
    assert.deepEqual(after.episodeLengths![s.content.id].beats, { clip: 0, read: 1, planned: 2 });
    assert.equal(after.episodeLengths![s.content.id].madeSeconds, Math.round((seconds + 3 + 3) * 100) / 100);
    // The stage gets the same view (the side channel still feeds it).
    const assistant = projectAssistant(s.store, s.project.id)!;
    const { lines } = pluginState(s.store, s.project.id, assistant, await pluginViewExtras(s.tools, s.project.id, assistant));
    assert.match(lines.join("\n"), /Avery Lane \(characterId [0-9a-f-]{36}\): .*hosted voice Sarah \(Fish Audio\)\./);
  });

  test("get_project_state's episodes say planned and made seconds; past 180 s is flagged, and the export is not refused for it", async () => {
    const s = await spareKey({ stills: false });
    const [episode] = (await s.state()).episodes;
    assert.deepEqual(
      { total: episode.totalSeconds, planned: episode.plannedSeconds, made: episode.madeSeconds, from: episode.madeFrom, limit: episode.limitSeconds, over: episode.overLimit },
      { total: 10, planned: 10, made: 10, from: { clip: 0, read: 0, planned: 3 }, limit: 180, over: false },
    );
    // The pure rule: clips as the export cuts them (whole frames), else reads, else planned; over 180 s flagged.
    const beats = [1, 2, 3, 4].map((index) => ({ index, durationSeconds: 40 }));
    const ids: string[] = beats.map(() => randomUUID());
    const shots = beats.map((beat, n) => ({ id: randomUUID(), beatIndex: beat.index, clip: n < 2 ? { state: "approved" as const, assetId: ids[n], candidateIds: [ids[n]] } : { state: "empty" as const }, voice: { state: "empty" as const } }));
    const assets = new Map(ids.map((id) => [id, { id, state: { state: "active" }, video: { durationSeconds: 50.01 } } as unknown as Asset]));
    const length = madeLength({ type: "episode", shots } as unknown as ContentPiece, { beats } as unknown as Script, (id) => assets.get(id), (index) => (index === 3 ? 45 : undefined));
    assert.deepEqual(length, { plannedSeconds: 160, madeSeconds: 185, limitSeconds: 180, overLimit: true, beats: { clip: 2, read: 1, planned: 1 } });
    assert.equal(madeLength({ type: "ad", shots } as unknown as ContentPiece, { beats } as unknown as Script, (id) => assets.get(id)).limitSeconds, null, "an Ad has no limit");
    // beginExport freezes an episode past 180 s as it is: the export runs as long as its clips.
    const all: string[] = beats.map(() => randomUUID());
    const fifty = new Map(all.map((id) => [id, { id, sha256: "a".repeat(64), state: { state: "active" }, video: { durationSeconds: 50 } } as unknown as Asset]));
    const content = {
      id: randomUUID(),
      projectId: randomUUID(),
      type: "episode",
      format: "9:16",
      revision: 1,
      scriptId: randomUUID(),
      scriptVersion: 1,
      cut: { order: [] as string[], mute: false, captions: true },
      shots: beats.map((beat, n) => ({ id: randomUUID(), beatIndex: beat.index, clip: { state: "approved", assetId: all[n], candidateIds: [all[n]] }, voice: { state: "empty" } })),
    };
    content.cut.order = content.shots.map((shot) => shot.id);
    const script = { id: content.scriptId, version: 1, beats: beats.map((beat) => ({ ...beat, type: "broll", onScreenText: "", section: "" })) };
    const record = beginExport(randomUUID(), content as unknown as ContentPiece, script as unknown as Script, (id) => fifty.get(id), 1);
    assert.equal(record.sources.reduce((sum, source) => sum + source.durationSeconds, 0), 200);
  });
});

describe("a voice judged against the recipe that would read it (A51)", () => {
  test("offline with nothing named the hosted voice is unavailable, and the cast line says so too", async () => {
    const s = await spareKey({ stills: false });
    const [avery] = await s.beatVoices();
    assert.equal(avery.voice.source, "unavailable");
    assert.equal(avery.voice.recipeId, null);
    assert.match(avery.voice.note!, /Sarah, Avery Lane's hosted voice, needs a Comfy API key/);
    const view = await s.view();
    assert.deepEqual(view.cast![0].voice.wouldRead, avery.voice, "the cast and the beat agree");
    const assistant = projectAssistant(s.store, s.project.id)!;
    const extras = await pluginViewExtras(s.tools, s.project.id, assistant);
    const lines = coreContentLines(s.store, s.project.id, "episode", extras.castVoices).join("\n");
    assert.match(lines, /hosted voice Sarah \(Fish Audio\)\. Next: Sarah, Avery Lane's hosted voice, needs a Comfy API key/);
    assert.doesNotMatch(lines, /Next: ready\./);
    // Without the would-read (as before A51) the cast line is unchanged.
    assert.match(coreContentLines(s.store, s.project.id, "episode").join("\n"), /hosted voice Sarah \(Fish Audio\)\. Next: ready\./);
  });

  test("the project's preference and the Settings default each read the hosted voice offline, and the view names the recipe generate_voice_over then uses", async () => {
    const s = await spareKey({ stills: false });
    s.store.workspace.update({ defaultRecipes: { text_to_speech: TTS } }, s.now());
    let [avery] = await s.beatVoices();
    assert.deepEqual([avery.voice.source, avery.voice.recipeId, avery.voice.hosted?.label], ["hosted", TTS, "Sarah"]);
    const proposal = await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 1 });
    assert.equal(proposal.recipeId, avery.voice.recipeId, "the view's recipe is the card's");
    assert.equal(proposal.slots?.voiceId, SARAH.id);
    s.store.workspace.update({ defaultRecipes: {} }, s.now());
    assert.equal((await s.beatVoices())[0].voice.source, "unavailable");
    await s.ok("set_recipe_preference", { projectId: s.project.id, capability: "text_to_speech", recipeId: TTS });
    [avery] = await s.beatVoices();
    assert.deepEqual([avery.voice.source, avery.voice.recipeId], ["hosted", TTS]);
    assert.equal((await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 1 })).recipeId, TTS);
  });

  test("with a key the hosted-voice recipe reads it, named in the view; a character with a sample only clones it on the recipe the card uses", async () => {
    const s = await spareKey({ stills: false, jonahVoice: null });
    const keyed = s.keyed();
    const [avery, jonah] = await s.beatVoices(keyed);
    assert.deepEqual([avery.voice.source, avery.voice.recipeId], ["hosted", "router-fish-s3-pro"]);
    assert.equal((await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 1 }, keyed)).recipeId, "router-fish-s3-pro");
    assert.deepEqual([jonah.voice.source, jonah.voice.recipeId], ["none", null]);
    // Jonah with no hosted voice and an uploaded sample: the clone, on the recipe the card picks.
    const { assetIds } = await generateAssets(s.store, s.now, { projectId: s.project.id, kind: "audio" });
    await s.ok("select_reference", { characterId: s.jonah, slot: "voice", assetId: assetIds[0], archiveSiblings: false });
    const [, sampled] = await s.beatVoices();
    assert.equal(sampled.voice.source, "sample");
    assert.equal(sampled.voice.sampleAssetId, assetIds[0]);
    const card = await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 2 });
    assert.ok(sampled.voice.recipeId);
    assert.equal(sampled.voice.recipeId, card.recipeId, "the view's recipe is the card's");
    assert.equal(sampled.voice.recipeTitle, card.recipeTitle ?? sampled.voice.recipeTitle);
  });
});

describe("candidates say what they were made for (A51)", () => {
  test("each read candidate's line, speaker, and match; each clip candidate's read and whether it still matches", async () => {
    const s = await spareKey();
    const first = await s.read(1);
    const second = await s.read(1);
    let [beat] = await s.beatVoices();
    assert.deepEqual(
      beat.read.candidates.map(({ assetId, line, speaker, matches, problem }) => ({ assetId, line, speaker: speaker?.name, matches, problem })),
      [
        { assetId: first, line: "This key is not mine.", speaker: "Avery Lane", matches: true, problem: null },
        { assetId: second, line: "This key is not mine.", speaker: "Avery Lane", matches: true, problem: null },
      ],
    );
    assert.ok(beat.read.candidates.every((candidate) => candidate.seconds! > 0));
    await s.ok("approve", { kind: "voice", contentId: s.content.id, beatIndex: 1, assetId: second });
    const [clipId] = await s.submit(await s.ok("generate_clip", { contentId: s.content.id, beatIndex: 1 }));
    [beat] = await s.beatVoices();
    assert.deepEqual(
      beat.clip.candidates.map(({ assetId, fromRead, readAssetId, readMatches, problem }) => ({ assetId, fromRead, readAssetId, readMatches, problem })),
      [{ assetId: clipId, fromRead: true, readAssetId: second, readMatches: true, problem: null }],
    );
    // The line changes: the reads and the clip's read no longer match, and each says why.
    const current = s.store.scripts.getRequired(s.script.id);
    await s.ok("save_script", {
      projectId: s.project.id,
      scriptId: current.id,
      baseVersion: current.version,
      title: current.title,
      beats: current.beats.map(({ index, ...entry }) => (index === 1 ? { ...entry, spokenLine: "This key was never mine." } : entry)),
    });
    await s.ok("plan_shots", { projectId: s.project.id, scriptId: s.script.id, contentId: s.content.id });
    [beat] = await s.beatVoices();
    assert.deepEqual(beat.read.candidates.map((candidate) => candidate.assetId), [first, second], "the withdrawn reads stay candidates");
    for (const candidate of beat.read.candidates) {
      assert.equal(candidate.matches, false);
      assert.match(candidate.problem!, /no longer matches the script/);
    }
    const clip = beat.clip.candidates.find((candidate) => candidate.assetId === clipId);
    assert.ok(clip, "the withdrawn clip stays a candidate");
    assert.deepEqual([clip.fromRead, clip.readAssetId, clip.readMatches], [true, second, false]);
    assert.match(clip.problem!, /no longer matches the script/);
  });
});

describe("MCP guidance from a plugin (A51)", () => {
  test("generate_voice_over and generate_clip carry the series guidance under its lead; every other tool's description is as before", () => {
    const tools = mcpTools({ spend: false, delete: false });
    const base = (name: string) => AGENT_TOOL_DESCRIPTIONS[name] ?? ROSTER_TOOLS.find((tool) => tool.name === name)!.description;
    for (const name of ["generate_voice_over", "generate_clip"] as const) {
      const description = tools.find((tool) => tool.name === name)!.description;
      assert.equal(description, `${base(name)}\n\nIn a Microdrama series: ${READ_THEN_CLIP.tools[name]}`);
    }
    for (const tool of tools.filter((entry) => entry.name !== "generate_voice_over" && entry.name !== "generate_clip")) assert.equal(tool.description, base(tool.name), tool.name);
    // With no plugin guidance, the descriptions are the roster's.
    const empty = mcpTools({ spend: false, delete: false }, { toolGuidance: () => [] });
    for (const tool of empty) assert.equal(tool.description, base(tool.name), tool.name);
    assert.equal(withGuidance("Base.", "approve", [{ lead: "In a Memo:", tools: { approve: "Memo text." } }, { lead: "In a Jingle:", tools: { approve: "Jingle text." } }]), "Base.\n\nIn a Memo: Memo text.\n\nIn a Jingle: Jingle text.");
  });

  test("the registry keeps a plugin's guidance and refuses guidance for another plugin's content type or with no lead", () => {
    assert.deepEqual(
      serverPlugins.toolGuidance().map((entry) => [entry.plugin, entry.contentType, entry.lead, Object.keys(entry.tools)]),
      [["microdrama", "episode", "In a Microdrama series:", ["generate_voice_over", "generate_clip"]]],
    );
    const plugin = (guidance: { contentType: string; lead: string; tools: Record<string, string> }) =>
      definePlugin({
        id: "memo-pad",
        label: "Memo Pad",
        contentTypes: [{ id: "memo", label: "Memo", app: { id: "memo-pad", label: "Memo Pad" }, description: "A short memo.", pieceType: "memo", defaultPanel: "memo-pad.editor" }],
        steps: [{ id: "write", contentType: "memo", number: 1, title: "Write", panel: "memo-pad.editor" }],
        panels: [{ id: "memo-pad.editor", contentType: "memo", title: "Editor", order: 10 }],
        toolGuidance: [guidance],
      });
    assert.throws(() => createPluginRegistry().registerPlugin(plugin({ contentType: "episode", lead: "In a memo:", tools: { approve: "x" } })), /must be for one of this plugin's content types/);
    assert.throws(() => createPluginRegistry().registerPlugin(plugin({ contentType: "memo", lead: " ", tools: { approve: "x" } })), /needs a lead/);
    const registry = createPluginRegistry();
    registry.registerPlugin(plugin({ contentType: "memo", lead: "In a memo:", tools: { approve: "Approve the memo." } }));
    assert.deepEqual(registry.toolGuidance(), [{ contentType: "memo", lead: "In a memo:", tools: { approve: "Approve the memo." }, plugin: "memo-pad" }]);
  });
});

describe("an Ad, a Video, a Short, and a Social Post unchanged (A51)", () => {
  test("an Ad's still and clip specs carry no episode marker and its summary no beat voices", async () => {
    const h = harness();
    const project = seedProject(h.store, h.now);
    const { character } = await h.ok<{ character: CharacterItem }>("save_character_bible", { projectId: project.id, bible: averyBible() });
    // A beat that names its cast (as an MCP client could send): the spec carries the cast, never the episode marker.
    const [hook, second] = ridgelineBeats();
    const beats = [{ ...hook, inFrame: [character.id], speakerId: character.id }, second];
    const { script } = await h.ok<{ script: { id: string } }>("save_script", { projectId: project.id, title: "Cold all day", beats });
    const content = await h.ok<ContentPiece>("plan_shots", { projectId: project.id, scriptId: script.id });
    const still = await h.ok("compose_still", { contentId: content.id, beatIndex: 1, count: 1 });
    assert.equal("episode" in still.spec!, false);
    assert.equal((still.spec as { cast?: unknown[] }).cast?.length, 1);
    const [stillId] = await h.submit(still);
    await h.ok("approve", { kind: "still", contentId: content.id, beatIndex: 1, assetId: stillId });
    const clip = await h.ok("generate_clip", { contentId: content.id, beatIndex: 1 });
    assert.equal("episode" in clip.spec!, false);
    assert.equal((clip.spec as { cast?: unknown[] }).cast?.length, 1);
    const state = await h.ok<{ summaries: PieceSummary[]; episodes?: unknown[] }>("get_project_state", { projectId: project.id });
    assert.equal(state.summaries[0].beatVoices, undefined);
    assert.equal(state.episodes, undefined);
  });

  test("a Video's and a Short's specs carry no episode marker", async () => {
    const h = harness();
    const project = h.store.projects.create(createProject({ name: "Carry-on video", appId: "video-studio" }, randomUUID(), h.now()));
    const beats = ridgelineBeats().slice(0, 2).map((beat) => ({ ...beat, durationSeconds: 5 }));
    const { script } = await h.ok<{ script: { id: string } }>("save_script", { projectId: project.id, title: "Carry-on", beats });
    const video = await h.ok<ContentPiece>("plan_shots", { projectId: project.id, scriptId: script.id });
    assert.equal(video.type, "video");
    for (const beatIndex of [1, 2]) {
      const still = await h.ok("compose_still", { contentId: video.id, beatIndex, count: 1 });
      assert.equal("episode" in still.spec!, false);
      const [stillId] = await h.submit(still);
      await h.ok("approve", { kind: "still", contentId: video.id, beatIndex, assetId: stillId });
      const clip = await h.ok("generate_clip", { contentId: video.id, beatIndex });
      assert.equal("episode" in clip.spec!, false);
      const [clipId] = await h.submit(clip);
      await h.ok("approve", { kind: "clip", contentId: video.id, beatIndex, assetId: clipId });
    }
    const { content: short } = await h.ok<{ content: ContentPiece }>("derive_short", { projectId: project.id, sourceContentId: video.id, title: "Zip test", picks: [{ beatIndex: 1, path: "regenerate" }] });
    const still = await h.ok("compose_still", { contentId: short.id, beatIndex: 1, count: 1 });
    assert.equal("episode" in still.spec!, false);
  });

  test("a Social Post's view has no beat voices, episode lengths, or cast", async () => {
    const h = harness();
    const { project } = startProject(h.tools, { name: "Ridgeline launch post", appId: "social-post" });
    const assistant = projectAssistant(h.store, project.id)!;
    const extras = await pluginViewExtras(h.tools, project.id, assistant);
    assert.deepEqual(extras, {});
    const view = pluginView(h.store, project.id, assistant.contentType, extras);
    assert.equal("beatVoices" in view, false);
    assert.equal("episodeLengths" in view, false);
    assert.equal("cast" in view, false);
  });
});
