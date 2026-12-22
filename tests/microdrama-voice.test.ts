/**
 * An episode's talking beat in its speaker's voice (A48), through the real tools and store on mock
 * recipes with real mock clips: the read of a beat in its speaker's voice (approved on its own), the
 * clip made from it (speech to video, cut in its pauses, the read as its leveled AAC sound, as long as
 * the read), the refusal that keeps a voiced speaker from drifting into the video model's voice, the
 * model's own voice on purpose, stale reads and cards, the per-beat project view, the export, the
 * series restore checked against the links, `contentId` required in a series of several episodes,
 * and an Ad, a Video, and a Short unchanged.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterEach, describe, test } from "node:test";
import type { ContentPiece, ExportRecord } from "@creator-lab/core/domain/content";
import type { GenerationProposal } from "@creator-lab/core/domain/job";
import type { CharacterItem, ProviderVoice } from "@creator-lab/core/domain/library";
import type { PluginPiece } from "@creator-lab/core/domain/piece";
import { beatReadProblem, staleBeatCardMessage } from "@creator-lab/core/domain/read";
import type { BeatInput } from "@creator-lab/core/domain/script";
import type { ExecutorSet } from "@creator-lab/executors";
import { MockExecutor } from "@creator-lab/executors";
import { FISH_STOCK_VOICES } from "@creator-lab/recipes/voices";
import { castLinkProblem, microdramaServerPlugin } from "@creator-lab/content-microdrama/server";
import { planAssembly } from "@/server/assembly/graph";
import { resolveMediaPath } from "@/server/media/paths";
import { READ_LOUDNESS, audioCodecOf, measureLoudness } from "@/server/media/read";
import { writeSecrets } from "@/server/secrets";
import { type ToolContext, callTool, createGenerationContext } from "@/server/tools";
import { isReadRecording } from "@/server/tools/proposals";
import { beatReadLengthProblem } from "@/server/tools/chain";
import type { BeatVoiceView } from "@/server/tools/beat-read";
import type { PieceSummary } from "@/server/tools/project";
import type { Store } from "@/server/store";
import { startProject } from "@/server/tools/project";
import { averyBible, clock, generateAssets, jonahBible, seedProject, tempStore } from "./support/domain-fixtures";

const workflowsDir = fileURLToPath(new URL("../packages/recipes/workflows", import.meta.url));
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const SARAH: ProviderVoice = { ...FISH_STOCK_VOICES.find((voice) => voice.label === "Sarah")! };
const ADRIAN: ProviderVoice = { ...FISH_STOCK_VOICES.find((voice) => voice.label === "Adrian")! };
const TTS = "mock-text-to-speech";

/** The real tools on a temporary store, the mock making real mp4 clips (a clip from a read is joined from them). */
function harness() {
  const context = tempStore();
  cleanups.push(context.cleanup);
  const now = clock();
  const base = createGenerationContext(context.store, { workflowsDir });
  const mock = new MockExecutor({ jobs: context.store.jobs, video: "mp4", now });
  const executors: ExecutorSet = { ...base.executors, mock, forRecipe: (recipe) => (recipe.kind === "mock" ? mock : base.executors.forRecipe(recipe)) };
  const tools: ToolContext = { store: context.store, now, newId: randomUUID, generation: { ...base, executors, allowanceUsd: () => 5, sleep: async () => undefined } };
  const ok = async <T = GenerationProposal>(name: string, input: unknown): Promise<T> => {
    const result = await callTool(tools, name, input);
    if (!result.ok) assert.fail(`${name} failed: ${result.failure.code} ${result.failure.message}`);
    return result.output as T;
  };
  const refused = async (name: string, input: unknown): Promise<string> => {
    const result = await callTool(tools, name, input);
    assert.equal(result.ok, false, `${name} should be refused`);
    return result.ok ? "" : result.failure.message;
  };
  const submit = async (proposal: GenerationProposal): Promise<string[]> => {
    const { results } = await ok<{ results: { outcome: string; assetIds: string[]; message: string | null }[] }>("submit_proposal", { proposal, wait: true, confirmUnquoted: true });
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
  return { ...context, now, tools, ok, refused, submit, keyed };
}

type Harness = ReturnType<typeof harness>;

async function castCharacter(h: Harness, projectId: string, bible: ReturnType<typeof averyBible>, wardrobe: string, voice: ProviderVoice | null) {
  const { character } = await h.ok<{ character: CharacterItem }>("save_character_bible", { projectId, wardrobe, bible });
  for (const slot of ["face", "body"] as const) {
    const { assetIds } = await generateAssets(h.store, h.now, { projectId, target: { kind: "character_reference", characterId: character.id, slot } });
    await h.ok("select_reference", { characterId: character.id, slot, assetId: assetIds[0] });
  }
  if (voice) await h.ok("set_character_voice", { characterId: character.id, voice });
  return character.id;
}

/** Episode 1 of "The Spare Key": three talking beats (beat 3 with both in frame) and a b-roll cliffhanger. */
function episodeOne(avery: string, jonah: string, first = "This key is not mine.", firstSeconds = 4): BeatInput[] {
  return [
    { type: "talking", purpose: "hook", spokenLine: first, onScreenText: "", visual: "Avery holds up a brass key by her mailbox.", setting: "apartment hallway", productVisible: false, durationSeconds: firstSeconds, inFrame: [avery], speakerId: avery },
    { type: "talking", purpose: "setup", spokenLine: "Not mine either.", onScreenText: "", visual: "Jonah leans in his doorway across the hall.", setting: "apartment hallway", productVisible: false, durationSeconds: 3, inFrame: [jonah], speakerId: jonah },
    { type: "talking", purpose: "conflict", spokenLine: "Then whose door does it open?", onScreenText: "", visual: "Both in the hallway, the key between them.", setting: "apartment hallway", productVisible: false, durationSeconds: 4, inFrame: [avery, jonah], speakerId: avery },
    { type: "broll", purpose: "cliffhanger", spokenLine: "", onScreenText: "Whose door?", visual: "The key turning slowly in an unmarked lock.", setting: "apartment hallway", productVisible: false, durationSeconds: 3 },
  ];
}

/** "The Spare Key" with Avery Lane (Sarah) and Jonah Pike (Adrian, or no voice), episode 1 planned and every still approved. */
async function spareKey(options: { jonahVoice?: ProviderVoice | null; first?: string; firstSeconds?: number } = {}) {
  const h = harness();
  const { project } = startProject(h.tools, { name: "The Spare Key", appId: "microdrama" });
  const avery = await castCharacter(h, project.id, averyBible(), "Oatmeal knit sweater and jeans", SARAH);
  const jonah = await castCharacter(h, project.id, jonahBible(), "Faded green field jacket over a gray henley", options.jonahVoice === undefined ? ADRIAN : options.jonahVoice);
  const beats = episodeOne(avery, jonah, options.first, options.firstSeconds);
  const { script } = await h.ok<{ script: { id: string; version: number; title: string } }>("save_script", { projectId: project.id, title: "The key", beats });
  const content = await h.ok<ContentPiece>("plan_shots", { projectId: project.id, scriptId: script.id, episodeNumber: 1 });
  // Real mock stills (images the mock clip can start from).
  for (const shot of content.shots) {
    const [stillId] = await h.submit(await h.ok("compose_still", { contentId: content.id, beatIndex: shot.beatIndex, count: 1 }));
    await h.ok("approve", { kind: "still", contentId: content.id, beatIndex: shot.beatIndex, assetId: stillId });
  }
  const read = async (beatIndex: number) => (await h.submit(await h.ok("generate_voice_over", { projectId: project.id, contentId: content.id, beatIndex, recipeId: TTS })))[0];
  const approveRead = (beatIndex: number, assetId: string) => h.ok("approve", { kind: "voice", contentId: content.id, beatIndex, assetId });
  const piece = () => h.store.content.getRequired(content.id);
  const beatVoices = async () => (await h.ok<{ summaries: PieceSummary[] }>("get_project_state", { projectId: project.id })).summaries.find((entry) => entry.contentId === content.id)!.beatVoices!;
  const revise = async (change: (beats: BeatInput[]) => BeatInput[]) => {
    const current = h.store.scripts.getRequired(piece().scriptId);
    await h.ok("save_script", { projectId: project.id, scriptId: current.id, baseVersion: current.version, title: current.title, beats: change(episodeOne(avery, jonah, options.first, options.firstSeconds)) });
  };
  return { ...h, project, avery, jonah, content, read, approveRead, piece, beatVoices, revise };
}

const stillOf = (content: ContentPiece, beatIndex: number) => (content.shots[beatIndex - 1].still as { assetId: string }).assetId;

describe("the read of an episode's talking beat (A48)", () => {
  test("generate_voice_over with a talking beat reads its line as written in its speaker's voice, into the beat's voice slot, approved on its own", async () => {
    const s = await spareKey();
    const card = await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 1, recipeId: TTS });
    assert.equal(card.capability, "text_to_speech");
    assert.deepEqual(card.target, { kind: "shot", contentId: s.content.id, beatIndex: 1, slot: "voice" });
    assert.deepEqual(card.spec, { kind: "speech", line: "This key is not mine.", speakerId: s.avery, voice: { kind: "hosted", provider: SARAH.provider, id: SARAH.id, label: "Sarah" } }, "the read records its voice (A53)");
    assert.equal(card.prompt, "This key is not mine.", "the text is sent as written");
    assert.equal(card.slots?.voiceId, SARAH.id, "Avery's hosted voice is sent by its id");
    assert.match(card.estimate.note, /^Beat 1's line, read as written in Avery Lane's voice\. Approve the read on its own first: beat 1's clip is then made from it \(speech to video, the read as its sound\), so Avery Lane sounds the same in every beat\. Read in Sarah, Avery Lane's hosted voice; no voice sample is used\./);
    // Beat 2 is Jonah's: his voice, Adrian.
    const jonah = await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 2, recipeId: TTS });
    assert.equal(jonah.slots?.voiceId, ADRIAN.id);
    assert.deepEqual(jonah.spec, { kind: "speech", line: "Not mine either.", speakerId: s.jonah, voice: { kind: "hosted", provider: ADRIAN.provider, id: ADRIAN.id, label: "Adrian" } });
    const [readId] = await s.submit(card);
    assert.equal(s.piece().shots[0].voice.state, "open");
    await s.approveRead(1, readId);
    assert.deepEqual(s.piece().shots[0].voice, { state: "approved", assetId: readId, candidateIds: [readId], approvedAt: s.piece().shots[0].voice.state === "approved" ? (s.piece().shots[0].voice as { approvedAt: number }).approvedAt : 0 });
    assert.equal(s.piece().shots[0].clip.state, "empty", "nothing is made for the video when the read is approved");
  });

  test("the voice follows A40's precedence: the hosted voice when it can run, else the voice sample", async () => {
    const s = await spareKey();
    // No Comfy key: Fish cannot run and Avery has no sample, so nothing reads her hosted voice here.
    const offline = await s.refused("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 1 });
    assert.match(offline, /Sarah/);
    assert.equal((await s.beatVoices())[0].voice.source, "unavailable");
    // With a key, the Fish recipe reads Sarah's id.
    const keyed = s.keyed();
    const hosted = await callTool(keyed, "generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 1 });
    assert.ok(hosted.ok, hosted.ok ? "" : hosted.failure.message);
    const proposal = hosted.output as GenerationProposal;
    assert.equal(proposal.recipeId, "router-fish-s3-pro");
    assert.equal(proposal.slots?.voiceId, SARAH.id);
    assert.equal(proposal.prompt, "This key is not mine.");
    const view = await callTool(keyed, "get_project_state", { projectId: s.project.id });
    const beats = view.ok ? (view.output as { summaries: PieceSummary[] }).summaries[0].beatVoices! : [];
    const fish = { recipeId: "router-fish-s3-pro", recipeTitle: "Fish Audio S3 Pro voice on Comfy Router" };
    assert.deepEqual(beats[0].voice, { source: "hosted", hosted: SARAH, sampleAssetId: null, ...fish, note: null });
    assert.deepEqual(beats[1].voice, { source: "hosted", hosted: ADRIAN, sampleAssetId: null, ...fish, note: null });
  });

  test("in a series of more than one episode a voice-over names its episode; with one it may be left out", async () => {
    const s = await spareKey();
    const one = await s.ok("generate_voice_over", { projectId: s.project.id, beatIndex: 1, recipeId: TTS });
    assert.equal(one.target.kind === "shot" && one.target.contentId, s.content.id);
    const { script } = await s.ok<{ script: { id: string } }>("save_script", { projectId: s.project.id, title: "The door", beats: episodeOne(s.avery, s.jonah, "Look what this opened.") });
    await s.ok("plan_shots", { projectId: s.project.id, scriptId: script.id, episodeNumber: 2 });
    assert.equal(
      await s.refused("generate_voice_over", { projectId: s.project.id, beatIndex: 1, recipeId: TTS }),
      "This series has 2 episodes. Name the episode with contentId (get_project_state lists them under episodes), so the right episode's beat is read.",
    );
    assert.equal((await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 1, recipeId: TTS })).spec?.kind, "speech");
  });
});

describe("the clip from the read (A48)", () => {
  test("speech to video from the beat's approved still and read, as long as the read, the read as its leveled AAC sound", async () => {
    const s = await spareKey();
    const readId = await s.read(1);
    await s.approveRead(1, readId);
    const read = s.store.assets.getRequired(readId);
    const readSeconds = read.audio!.durationSeconds;
    const card = await s.ok("generate_clip", { contentId: s.content.id, beatIndex: 1 });
    assert.equal(card.capability, "speech_to_video");
    assert.equal(card.recipeId, "mock-speech-to-video", "without a Comfy key LTX cannot run, so the capability default");
    assert.deepEqual(card.references, [
      { role: "image1", assetId: stillOf(s.piece(), 1) },
      { role: "voice", assetId: readId },
    ]);
    assert.equal(card.spec?.kind === "clip" && card.spec.mode, "speech");
    assert.ok(Math.abs(card.durationSeconds! - readSeconds) < 0.05, `${card.durationSeconds} s, the read's ${readSeconds} s`);
    // The beat is planned at 4 s and the mock read of five words lasts 2 s: the card says the clip runs the read's length.
    assert.match(card.estimate.note, /^Beat 1 is planned at 4 s and its read lasts 2\.0 s, so the clip, and beat 1 in the export, runs 2\.0 s\. Clip from beat 1's approved read: One run of [\d.]+ s, within the model's 5 s, so nothing is cut\. The read is the sound/);
    const [clipId] = await s.submit(card);
    const chain = s.store.chains.listByProject(s.project.id).find((entry) => entry.outputAssetId === clipId)!;
    assert.equal(chain.join, "cut");
    assert.equal(chain.spine?.assetId, readId);
    assert.deepEqual(chain.target, { kind: "shot", contentId: s.content.id, beatIndex: 1, slot: "clip" });
    const clip = s.store.assets.getRequired(clipId);
    const path = resolveMediaPath(s.store.dataDir, clip.relativePath);
    assert.equal(await audioCodecOf(path), "aac");
    assert.ok(Math.abs(clip.video!.durationSeconds - readSeconds) < 0.1, `the clip lasts the read (${clip.video!.durationSeconds} s)`);
    const loudness = await measureLoudness(path);
    assert.ok(Math.abs(loudness.integrated - READ_LOUDNESS) <= 1, `${loudness.integrated} LUFS`);
    assert.equal(s.piece().shots[0].clip.state, "open");
    await s.ok("approve", { kind: "clip", contentId: s.content.id, beatIndex: 1, assetId: clipId });
    assert.equal(s.piece().shots[0].voice.state, "approved", "the read stays approved under its clip");
  });

  test("a read longer than one run is cut by the same planner and joined with hard cuts", async () => {
    const s = await spareKey({ first: "This key is not mine and it was never mine, so tell me who put it in my mailbox.", firstSeconds: 8 });
    const readId = await s.read(1);
    await s.approveRead(1, readId);
    const card = await s.ok("generate_clip", { contentId: s.content.id, beatIndex: 1 });
    assert.match(card.estimate.note, /^Clip from beat 1's approved read: 2 segments, cut at [\d.]+ s\. The cut at [\d.]+ s is mid-sound: no pause falls within the run of up to 5 s that ends there\./);
    assert.equal((card.prompt.match(/\[Segment \d of 2/g) ?? []).length, 2);
    const [clipId] = await s.submit(card);
    const chain = s.store.chains.listByProject(s.project.id).find((entry) => entry.outputAssetId === clipId)!;
    assert.equal(chain.segments.length, 2);
    assert.equal(chain.join, "cut");
    assert.ok(chain.segments[1].startFrame, "segment 2 starts from segment 1's last frame");
    assert.equal(await audioCodecOf(resolveMediaPath(s.store.dataDir, s.store.assets.getRequired(clipId).relativePath)), "aac");
  });

  test("a read the clip cannot follow is refused in plain words, and a length that is not the read's", async () => {
    assert.equal(beatReadLengthProblem(2, 0.6), "Beat 2's read lasts 0.6 s; a clip made from a read needs at least 1 s of it. Lengthen the line and make a new read.");
    assert.equal(beatReadLengthProblem(2, 61), "Beat 2's read lasts 61.0 s; a clip made from a read is at most 60 s. Shorten the line and make a new read.");
    assert.equal(beatReadLengthProblem(2, 4), null);
    const s = await spareKey();
    await s.approveRead(1, await s.read(1));
    assert.equal(
      await s.refused("generate_clip", { contentId: s.content.id, beatIndex: 1, durationSeconds: 6 }),
      "A clip made from beat 1's read is as long as the read (2.00 s). Leave durationSeconds out, or change the line and make a new read.",
    );
  });

  test("the purpose default is LTX 2.5 audio to video (verified December 22, so no unverified label), after a recipe named and the project's preference", async () => {
    const s = await spareKey();
    await s.approveRead(1, await s.read(1));
    const keyed = s.keyed();
    const result = await callTool(keyed, "generate_clip", { contentId: s.content.id, beatIndex: 1 });
    assert.ok(result.ok, result.ok ? "" : result.failure.message);
    const ltx = result.output as GenerationProposal;
    assert.equal(ltx.recipeId, "ltx-2.5-a2v");
    assert.doesNotMatch(ltx.estimate.note, /Not verified/, "both recipes of the path are verified since the December 22 run");
    assert.match(ltx.estimate.note, /Clip from beat 1's approved read: One run/);
    const named = await callTool(keyed, "generate_clip", { contentId: s.content.id, beatIndex: 1, recipeId: "mock-speech-to-video" });
    assert.equal(named.ok && (named.output as GenerationProposal).recipeId, "mock-speech-to-video", "a recipe named for the run comes first");
    await s.ok("set_recipe_preference", { projectId: s.project.id, capability: "speech_to_video", recipeId: "mock-speech-to-video" });
    const preferred = await callTool(keyed, "generate_clip", { contentId: s.content.id, beatIndex: 1 });
    assert.equal(preferred.ok && (preferred.output as GenerationProposal).recipeId, "mock-speech-to-video", "then the project's preference");
  });
});

describe("no silent drift, and the model's own voice on purpose (A48)", () => {
  test("a voiced speaker's beat without an approved read is refused, naming the beat, the speaker, and both ways forward", async () => {
    const s = await spareKey();
    assert.equal(
      await s.refused("generate_clip", { contentId: s.content.id, beatIndex: 2 }),
      "Beat 2 is spoken by Jonah Pike, who has a voice (Adrian, Jonah Pike's hosted voice), and beat 2 has no approved read, so this clip would carry the video model's own voice instead. Either make and approve beat 2's read in Jonah Pike's voice (generate_voice_over with beatIndex 2, then approve kind voice), or name an image to video model for this run (recipeId) to use the model's own voice on purpose.",
    );
    await s.read(2);
    assert.match(await s.refused("generate_clip", { contentId: s.content.id, beatIndex: 2 }), /Either approve one of beat 2's reads \(approve kind voice\), or make a new one in Jonah Pike's voice/);
    // A speech to video model named without a read is still refused: it has nothing to follow.
    assert.match(await s.refused("generate_clip", { contentId: s.content.id, beatIndex: 2, recipeId: "mock-speech-to-video" }), /has no approved read/);
  });

  test("a speaker with no voice at all gets the clip as before, and the card says whose voice it will be and how to give one", async () => {
    const s = await spareKey({ jonahVoice: null });
    const card = await s.ok("generate_clip", { contentId: s.content.id, beatIndex: 2 });
    assert.equal(card.capability, "image_to_video");
    assert.deepEqual(card.references.map((reference) => reference.role), ["image1"]);
    assert.equal(card.durationSeconds, 3, "the beat's own length, as before");
    assert.match(
      card.estimate.note,
      /^This clip will carry the video model's own voice, which can differ from beat to beat: Jonah Pike has no voice yet\. To give Jonah Pike one voice in every beat, set Jonah Pike's voice \(set_character_voice\) or give Jonah Pike a voice sample \(upload a recording on the Assets tab\), then read each of Jonah Pike's lines \(generate_voice_over\) and make the clips from the reads\./,
    );
    const view = (await s.beatVoices())[1];
    assert.equal(view.voice.source, "none");
    assert.match(view.voice.note ?? "", /Jonah Pike has no voice yet/);
  });

  test("an image to video model named for the run makes the clip in the model's voice on purpose; the read stays approved", async () => {
    const s = await spareKey();
    const readId = await s.read(1);
    await s.approveRead(1, readId);
    const card = await s.ok("generate_clip", { contentId: s.content.id, beatIndex: 1, recipeId: "mock-image-to-video" });
    assert.equal(card.capability, "image_to_video");
    assert.deepEqual(card.references, [{ role: "image1", assetId: stillOf(s.piece(), 1) }]);
    assert.equal(card.durationSeconds, 4, "the beat's length, not the read's");
    assert.match(card.estimate.note, /^This clip will carry the video model's own voice and will not use beat 1's approved read\. The read stays approved: to make the clip from it, propose the clip again without choosing a model\./);
    const [clipId] = await s.submit(card);
    await s.ok("approve", { kind: "clip", contentId: s.content.id, beatIndex: 1, assetId: clipId });
    assert.equal(s.piece().shots[0].voice.state, "approved");
    const view = (await s.beatVoices())[0];
    const { candidates, ...clip } = view.clip;
    assert.deepEqual(clip, { state: "approved", assetId: clipId, fromRead: false, readAssetId: null, readVoice: null, readSpeaker: null, problem: null });
    assert.deepEqual(
      candidates.map(({ assetId, fromRead, readAssetId, readMatches }) => ({ assetId, fromRead, readAssetId, readMatches })),
      [{ assetId: clipId, fromRead: false, readAssetId: null, readMatches: null }],
    );
    assert.equal(view.read.state, "approved");
    // With a voice and no read, naming the model says what is given up.
    const jonah = await s.ok("generate_clip", { contentId: s.content.id, beatIndex: 2, recipeId: "mock-image-to-video" });
    assert.match(jonah.estimate.note, /^This clip will carry the video model's own voice, not Adrian, Jonah Pike's hosted voice, so Jonah Pike can sound different in this beat than in the others\. To keep Jonah Pike's voice, make and approve beat 2's read \(generate_voice_over with beatIndex 2\), then propose the clip again without choosing a model\./);
  });
});

describe("stale reads and cards (A48)", () => {
  test("a changed line withdraws the read's and the clip's approval, and the old read is refused at approval and by generate_clip", async () => {
    const s = await spareKey();
    const readId = await s.read(1);
    await s.approveRead(1, readId);
    const [clipId] = await s.submit(await s.ok("generate_clip", { contentId: s.content.id, beatIndex: 1 }));
    await s.ok("approve", { kind: "clip", contentId: s.content.id, beatIndex: 1, assetId: clipId });
    await s.revise((beats) => beats.map((beat, index) => (index === 0 ? { ...beat, spokenLine: "This key was never mine." } : beat)));
    const shot = s.piece().shots[0];
    assert.notEqual(shot.voice.state, "approved");
    assert.notEqual(shot.clip.state, "approved");
    assert.equal(s.piece().shots[1].voice.state, "empty", "beat 2 is untouched");
    assert.equal(
      await s.refused("approve", { kind: "voice", contentId: s.content.id, beatIndex: 1, assetId: readId }),
      `Beat 1's read says "This key is not mine.", and its line is now "This key was never mine.", so the read no longer matches the script. Make a new read of beat 1 (generate_voice_over with beatIndex 1) and approve it.`,
    );
    assert.match(await s.refused("approve", { kind: "clip", contentId: s.content.id, beatIndex: 1, assetId: clipId }), /Beat 1's read says "This key is not mine\."/);
    assert.match(await s.refused("generate_clip", { contentId: s.content.id, beatIndex: 1 }), /^Beat 1 is spoken by Avery Lane, who has a voice/);
    const view = (await s.beatVoices())[0];
    assert.equal(view.read.state, "stale");
    assert.match(view.read.problem ?? "", /no longer matches the script/);
  });

  test("a changed speaker withdraws the read and the clip; the old speaker's read is refused", async () => {
    const s = await spareKey();
    const readId = await s.read(3);
    await s.approveRead(3, readId);
    assert.equal(s.piece().shots[2].voice.state, "approved");
    await s.revise((beats) => beats.map((beat, index) => (index === 2 ? { ...beat, speakerId: s.jonah } : beat)));
    assert.notEqual(s.piece().shots[2].voice.state, "approved");
    assert.equal(
      await s.refused("approve", { kind: "voice", contentId: s.content.id, beatIndex: 3, assetId: readId }),
      "Beat 3's read is in Avery Lane's voice, and beat 3 is now spoken by Jonah Pike. Make a new read of beat 3 (generate_voice_over with beatIndex 3) and approve it.",
    );
    const view = (await s.beatVoices())[2];
    assert.deepEqual(view.speaker, { characterId: s.jonah, name: "Jonah Pike" });
    assert.equal(view.read.state, "stale");
    assert.deepEqual(view.read.speaker, { characterId: s.avery, name: "Avery Lane" });
  });

  test("read and clip cards made before the line or the speaker changed are refused at submit, before anything is reserved or sent", async () => {
    const s = await spareKey();
    const readCard = await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 1, recipeId: TTS });
    const readId = await s.read(1);
    await s.approveRead(1, readId);
    const clipCard = await s.ok("generate_clip", { contentId: s.content.id, beatIndex: 1 });
    const speakerCard = await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 3, recipeId: TTS });
    await s.revise((beats) => beats.map((beat, index) => (index === 0 ? { ...beat, spokenLine: "This key was never mine." } : index === 2 ? { ...beat, speakerId: s.jonah } : beat)));
    const jobs = s.store.jobs.listByProject(s.project.id).length;
    const chains = s.store.chains.listByProject(s.project.id).length;
    const refusal = async (proposal: GenerationProposal) => {
      const result = await callTool(s.tools, "submit_proposal", { proposal, wait: true, confirmUnquoted: true });
      assert.equal(result.ok, false);
      return result.ok ? "" : result.failure.message;
    };
    assert.equal(await refusal(readCard), "This read card for beat 1 was made for the line as it was before it changed, so it no longer matches the script. Propose the read again (generate_voice_over with beatIndex 1); nothing was spent on this card.");
    assert.equal(await refusal(clipCard), "This clip card for beat 1 was made for the line as it was before it changed, so it no longer matches the script. Propose the clip again (generate_clip with beatIndex 1); nothing was spent on this card.");
    assert.equal(await refusal(speakerCard), "This read card for beat 3 was made for Avery Lane, and beat 3 is now spoken by Jonah Pike. Propose the read again (generate_voice_over with beatIndex 3); nothing was spent on this card.");
    assert.equal(s.store.jobs.listByProject(s.project.id).length, jobs, "no job was made");
    assert.equal(s.store.chains.listByProject(s.project.id).length, chains, "no chain was started");
  });

  test("the pure rules: a read's line and speaker against the beat, and a card's", () => {
    const nameOf = (id: string) => ({ a: "Avery Lane", j: "Jonah Pike" })[id] ?? id;
    const beat = { index: 2, spokenLine: "Not mine either.", speaker: { id: "j", name: "Jonah Pike" } };
    assert.equal(beatReadProblem({ beatIndex: 2, line: " Not mine   either. ", speakerId: "j" }, beat, nameOf), null, "spacing is not a change");
    assert.equal(beatReadProblem({ beatIndex: 2, line: "Not mine either." }, beat, nameOf), null, "a read with no speaker is judged by its words");
    assert.match(beatReadProblem({ beatIndex: 2, line: "Not mine either.", speakerId: "a" }, beat, nameOf) ?? "", /in Avery Lane's voice, and beat 2 is now spoken by Jonah Pike/);
    assert.equal(staleBeatCardMessage("clip", { line: "Not mine either.", speakerId: "j" }, beat, nameOf), null);
    assert.match(staleBeatCardMessage("clip", { line: "Not mine.", speakerId: "j" }, beat, nameOf) ?? "", /^This clip card for beat 2/);
  });
});

describe("the project view and the export (A48)", () => {
  test("each talking beat says its speaker, the voice that would read it, its read, and whether its clip was made from the read; the export keeps a read's sound as it is", async () => {
    const s = await spareKey();
    let views: BeatVoiceView[] = await s.beatVoices();
    assert.deepEqual(views.map((view) => view.beatIndex), [1, 2, 3], "talking beats only");
    assert.deepEqual(views[0].speaker, { characterId: s.avery, name: "Avery Lane" });
    assert.deepEqual(views[0].read, { state: "none", assetId: null, candidateIds: [], problem: null, voice: null, voiceMadeIn: null, speaker: null, deletedAssetId: null, candidates: [] });
    const reads: string[] = [];
    for (const beatIndex of [1, 2, 3]) {
      const readId = await s.read(beatIndex);
      if (beatIndex === 2) assert.equal((await s.beatVoices())[1].read.state, "candidates");
      await s.approveRead(beatIndex, readId);
      reads.push(readId);
      const [clipId] = await s.submit(await s.ok("generate_clip", { contentId: s.content.id, beatIndex }));
      await s.ok("approve", { kind: "clip", contentId: s.content.id, beatIndex, assetId: clipId });
    }
    const [broll] = await s.submit(await s.ok("generate_clip", { contentId: s.content.id, beatIndex: 4, recipeId: "mock-image-to-video" }));
    await s.ok("approve", { kind: "clip", contentId: s.content.id, beatIndex: 4, assetId: broll });
    views = await s.beatVoices();
    const { candidates: readCandidates, ...approvedRead } = views[1].read;
    assert.deepEqual(approvedRead, { state: "approved", assetId: reads[1], candidateIds: [reads[1]], problem: null, voice: ADRIAN, voiceMadeIn: { kind: "hosted", ...ADRIAN }, speaker: { characterId: s.jonah, name: "Jonah Pike" }, deletedAssetId: null });
    assert.deepEqual(readCandidates.map(({ assetId, matches }) => ({ assetId, matches })), [{ assetId: reads[1], matches: true }]);
    assert.deepEqual(
      views.map((view) => ({ fromRead: view.clip.fromRead, readAssetId: view.clip.readAssetId, readVoice: view.clip.readVoice?.label, readSpeaker: view.clip.readSpeaker?.name })),
      [
        { fromRead: true, readAssetId: reads[0], readVoice: "Sarah", readSpeaker: "Avery Lane" },
        { fromRead: true, readAssetId: reads[1], readVoice: "Adrian", readSpeaker: "Jonah Pike" },
        { fromRead: true, readAssetId: reads[2], readVoice: "Sarah", readSpeaker: "Avery Lane" },
      ],
    );

    const { export: record, asset } = await s.ok<{ export: ExportRecord; asset: { relativePath: string; video: { hasAudio: boolean } } | null }>("assemble_ad", { contentId: s.content.id });
    assert.equal(record.status, "completed");
    assert.deepEqual(
      record.sources.map((source) => ({ speech: source.speech, leveled: source.leveled ?? false, voice: !!source.voice })),
      [
        { speech: true, leveled: true, voice: false },
        { speech: true, leveled: true, voice: false },
        { speech: true, leveled: true, voice: false },
        { speech: false, leveled: false, voice: false },
      ],
      "each read-made clip's sound is kept, and no voice-over is mixed on a talking clip",
    );
    const output = resolveMediaPath(s.store.dataDir, asset!.relativePath);
    assert.equal(await audioCodecOf(output), "aac");
  });

  test("the join levels a talking clip's speech unless it is already a leveled read", () => {
    const plan = planAssembly(
      [
        { source: "video", path: "read.mp4", hasAudio: true, frames: 48, caption: "", speech: true, leveled: true },
        { source: "video", path: "model.mp4", hasAudio: true, frames: 48, caption: "", speech: true },
      ],
      { mute: false, output: "out.mp4" },
    );
    const [first, second] = plan.filterGraph.split(";").filter((chain) => /\[a\d\]$/.test(chain));
    assert.doesNotMatch(first, /loudnorm/, "a read-made clip is not leveled a second time");
    assert.match(second, /loudnorm=I=-20/);
    assert.match(plan.summary, /1 talking clip leveled to -20 LUFS, 1 clip made from a read kept at the read's -20 LUFS/);
  });
});

describe("the series restore and links (A48 fold-in)", () => {
  test("restoring a series version whose role names a character no longer linked, or archived, is refused in the words used at save", async () => {
    const s = await spareKey();
    const roles = [
      { characterId: s.avery, role: "Finds the key; lives in 4B" },
      { characterId: s.jonah, role: "The neighbor across the hall" },
    ];
    const series = { logline: "A key that belongs to no one opens a door neither neighbor knew about.", premise: "Avery finds a key that is not hers in her mailbox." };
    const first = await s.ok<{ series: PluginPiece }>("microdrama_save_series", { projectId: s.project.id, series: { ...series, cast: roles } });
    await s.ok("microdrama_save_series", { projectId: s.project.id, series: { ...series, cast: roles.slice(0, 1) }, revision: first.series.revision });
    await s.ok("archive_library_item", { itemId: s.jonah });
    assert.equal(
      await s.refused("restore_document_version", { kind: "piece", subjectId: first.series.id, version: 1 }),
      "Version 1 cannot be restored as it is. Jonah Pike is archived in the Library. Restore Jonah Pike (archive_library_item with restore true), or take Jonah Pike's role out of the cast.",
    );
    await s.ok("archive_library_item", { itemId: s.jonah, restore: true });
    await s.ok("restore_document_version", { kind: "piece", subjectId: first.series.id, version: 1 });
  });

  test("the series piece type's link check: a role whose character is not linked, or archived, in the save's words", () => {
    const pieceType = microdramaServerPlugin.pieces?.find((entry) => entry.pieceType === "series");
    const id = randomUUID();
    const body = { logline: "A key that belongs to no one.", premise: "Avery finds a key.", cast: [{ characterId: id, role: "Finds the key" }], episodes: [] };
    assert.equal(pieceType?.checkLinks?.(body, [{ id: id, name: "Avery Lane", archived: false }]), null);
    assert.equal(
      pieceType?.checkLinks?.(body, []),
      `The series cast names a character (${id}) that is not linked to this project. Link the character first (link_library_item), or take that role out of the cast.`,
    );
    assert.equal(castLinkProblem(body, [{ id: id, name: "Avery Lane", archived: true }]), "Avery Lane is archived in the Library. Restore Avery Lane (archive_library_item with restore true), or take Avery Lane's role out of the cast.");
  });
});

describe("an Ad, a Video, and a Short unchanged (A48)", () => {
  test("an Ad's beat voice-over has no speaker, its lip-synced clip is one run from the voice, and its export levels the talking clip as before", async () => {
    const h = harness();
    const project = seedProject(h.store, h.now);
    const { character } = await h.ok<{ character: { id: string } }>("save_character_bible", { projectId: project.id, bible: averyBible() });
    await h.ok("set_character_voice", { characterId: character.id, voice: SARAH });
    const { script } = await h.ok<{ script: { id: string } }>("save_script", {
      projectId: project.id,
      title: "Cold all day",
      beats: [{ type: "talking", purpose: "hook", spokenLine: "It was still cold at five.", visual: "Avery holds the bottle up.", setting: "a kitchen", durationSeconds: 4 }],
    });
    const content = await h.ok<ContentPiece>("plan_shots", { projectId: project.id, scriptId: script.id });
    const [stillId] = await h.submit(await h.ok("compose_still", { contentId: content.id, beatIndex: 1, count: 1 }));
    await h.ok("approve", { kind: "still", contentId: content.id, beatIndex: 1, assetId: stillId });
    // Without a voice-over, the Ad's talking clip is made as before, with nothing said about a read.
    const plain = await h.ok("generate_clip", { contentId: content.id, beatIndex: 1 });
    assert.equal(plain.capability, "image_to_video");
    assert.doesNotMatch(plain.estimate.note, /own voice|read/);
    const card = await h.ok("generate_voice_over", { projectId: project.id, contentId: content.id, beatIndex: 1, recipeId: TTS });
    assert.deepEqual(card.spec, { kind: "speech", line: "It was still cold at five." }, "no speaker on an Ad's read");
    assert.doesNotMatch(card.estimate.note, /Approve the read on its own/);
    const [voiceId] = await h.submit(card);
    await h.ok("approve", { kind: "voice", contentId: content.id, beatIndex: 1, assetId: voiceId });
    // Start mode is still allowed and still uses the approved voice for its length (as before).
    assert.equal((await h.ok("generate_clip", { contentId: content.id, beatIndex: 1 })).capability, "image_to_video");
    const speech = await h.ok("generate_clip", { contentId: content.id, beatIndex: 1, mode: "speech" });
    assert.equal(speech.capability, "speech_to_video");
    assert.doesNotMatch(speech.estimate.note, /Clip from beat|Not verified/);
    assert.equal(isReadRecording({ capability: "speech_to_video", target: { kind: "shot", contentId: content.id, beatIndex: 1, slot: "clip" } }, h.store), false);
    const [clipId] = await h.submit(speech);
    assert.equal(h.store.chains.listByProject(project.id).length, 0, "one run, no chain");
    await h.ok("approve", { kind: "clip", contentId: content.id, beatIndex: 1, assetId: clipId });
    const view = (await h.ok<{ summaries: PieceSummary[] }>("get_project_state", { projectId: project.id })).summaries[0];
    assert.equal(view.beatVoices, undefined, "no per-beat voices outside an episode");
    const { export: record } = await h.ok<{ export: ExportRecord }>("assemble_ad", { contentId: content.id });
    assert.equal(record.sources[0].leveled, undefined);
    assert.equal(record.sources[0].speech, true);
  });

  test("a Video's and a Short's shot clips are not read clips; an episode's is", () => {
    for (const type of ["ad", "video", "short", "episode"] as const) {
      const store = { content: { get: () => ({ type }) } } as unknown as Store;
      const clip = { capability: "speech_to_video" as const, target: { kind: "shot" as const, contentId: randomUUID(), beatIndex: 1, slot: "clip" as const } };
      assert.equal(isReadRecording(clip, store), type === "episode", type);
      assert.equal(isReadRecording({ ...clip, capability: "image_to_video" }, store), false, `${type}, image to video`);
    }
    assert.equal(isReadRecording({ capability: "speech_to_video", target: { kind: "take", contentId: randomUUID(), slot: "clip" } }), true, "an Ad's recording from its read, as before");
  });
});
