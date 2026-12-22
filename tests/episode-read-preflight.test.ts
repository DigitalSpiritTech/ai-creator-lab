/**
 * A53: the offline pre-flight of an episode's talking beat, as A50's is of the Ad's recording. The
 * beat's read goes through the real Router executor (Fish Audio S3 Pro, in the speaker's hosted
 * voice) and the beat's clip through the real workflow executor (LTX 2.5 audio to video), each up to
 * the network: a fake Router models port and a fake Comfy client stand in for the provider, the key
 * is a placeholder, and nothing is sent anywhere. In order: the read's request body and the voice it
 * records; the clip card; every segment's estimate before segment 1 is sent; each segment admitted
 * again on its own slice of the read; the reservations; the uploads, the frames asked for, and the
 * size; the handover frame read off the picture; no key in any record; the join; and the beat's view.
 * What the fakes cannot reach: the provider's own checks, the graph running, and what the model makes.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { RunResult } from "@comfyorg/sdk";
import sharp from "sharp";
import { type WorkflowRecipe, VOICE_ID_SLOT, coveringLength, snapLength } from "@creator-lab/core/catalog";
import type { ContentPiece } from "@creator-lab/core/domain/content";
import type { GenerationProposal, Job } from "@creator-lab/core/domain/job";
import type { CharacterItem, ProviderVoice } from "@creator-lab/core/domain/library";
import type { BeatInput } from "@creator-lab/core/domain/script";
import { RouterExecutor } from "@creator-lab/executors";
import { decodedAudioSeconds, probeVideo } from "@creator-lab/executors/media";
import type { RouterModelsPort } from "@creator-lab/executors/router";
import type { GenerationRequest } from "@creator-lab/executors/types";
import { WorkflowExecutor, scaleByLength } from "@creator-lab/executors/workflow";
import { FISH_S3_PRO_ID } from "@creator-lab/recipes/voices";
import { resolveMediaPath } from "@/server/media/paths";
import { audioCodecOf } from "@/server/media/read";
import { writeSecrets } from "@/server/secrets";
import { type ToolContext, callTool, createGenerationContext } from "@/server/tools";
import type { PieceSummary } from "@/server/tools/project";
import { startProject } from "@/server/tools/project";
import { averyBible, clock, generateAssets, jonahBible, tempStore } from "./support/domain-fixtures";
import { FakeComfy, afterTest, fishAnswer, frameOf, one, pixelDistance, scratch } from "./support/preflight";

const workflowsDir = fileURLToPath(new URL("../packages/recipes/workflows", import.meta.url));
const KEY = "preflight-placeholder-key";
const SARAH: ProviderVoice = { provider: "fishaudio", id: "933563129e564b19a115bedd57b7406a", label: "Sarah" };
const ADRIAN: ProviderVoice = { provider: "fishaudio", id: "bf322df2096a46f18c579d0baa36f41d", label: "Adrian" };

const beat = (over: Partial<BeatInput> & Pick<BeatInput, "type" | "purpose" | "spokenLine" | "visual" | "durationSeconds">): BeatInput => ({
  onScreenText: "",
  setting: "apartment hallway",
  productVisible: false,
  ...over,
});

/**
 * "The Spare Key", episode 1: Avery (Sarah) and Jonah (Adrian) cast from the Library, three beats,
 * beat 1's still approved as a real 1080x1920 picture. The real Router executor answers from a fake
 * models port; the real workflow executor sends to a fake Comfy client; every workflow estimate and
 * submission is logged in order.
 */
async function episode() {
  const { store, cleanup } = tempStore();
  afterTest(cleanup);
  const keep = await scratch();
  writeSecrets(store.dataDir, { comfyApiKey: KEY });
  const now = clock();
  const base = createGenerationContext(store, { workflowsDir });
  const video = (await base.recipes()).find((recipe) => recipe.id === "ltx-2.5-a2v") as WorkflowRecipe;
  assert.equal(video.kind, "workflow");
  const comfy = new FakeComfy(video, keep);
  const log: { step: string; requestId: string; job?: Job; request?: GenerationRequest }[] = [];
  // Three spoken phrases with pauses between them: a read of about 7.5 s, more than one run cuts at once.
  const answer = await fishAnswer(join(keep, "fish.mp3"), [2.2, 2.1, 2.0], [0.6, 0.6]);
  const fishCalls: { model: string; body: Record<string, unknown>; key: string }[] = [];
  const models: RouterModelsPort = {
    async run(model, body, options) {
      fishCalls.push({ model, body, key: options!.idempotencyKey! });
      return { kind: "binary", data: answer, contentType: "audio/mpeg", requestId: `fish-${fishCalls.length}`, servingProvider: null, droppedParams: null, replayed: false, creditsUsed: "0.03" } as RunResult;
    },
  };
  const router = new RouterExecutor({ jobs: store.jobs, models, mediaRoot: store.dataDir, now });
  class Logged extends WorkflowExecutor {
    override async estimate(request: GenerationRequest) {
      log.push({ step: "estimate", requestId: request.requestId, request });
      return super.estimate(request);
    }
    override async submit(job: Job) {
      log.push({ step: "submit", requestId: job.requestId, job });
      return super.submit(job);
    }
  }
  const workflow = new Logged({ jobs: store.jobs, mediaRoot: store.dataDir, workflowsDir, now, targets: () => ({ client: comfy, label: "Comfy Cloud", freeFor: () => false, partnerKey: () => KEY }) });
  const tools: ToolContext = {
    store,
    now,
    newId: randomUUID,
    generation: {
      ...base,
      executors: { ...base.executors, router, workflow, forRecipe: (recipe) => (recipe.kind === "router" ? router : recipe.kind === "workflow" ? workflow : base.executors.forRecipe(recipe)) },
      allowanceUsd: () => 5,
      sleep: async () => undefined,
    },
  };
  const { project } = startProject(tools, { name: "The Spare Key", appId: "microdrama" });
  async function ok<T = GenerationProposal>(name: string, input: unknown): Promise<T> {
    const result = await callTool(tools, name, input);
    if (!result.ok) assert.fail(`${name} failed: ${result.failure.code} ${result.failure.message}`);
    return result.output as T;
  }
  const cast = async (bible: ReturnType<typeof averyBible>, voice: ProviderVoice) => {
    const { character } = await ok<{ character: CharacterItem }>("save_character_bible", { projectId: project.id, bible });
    for (const slot of ["face", "body"] as const) {
      const { assetIds } = await generateAssets(store, now, { projectId: project.id, target: { kind: "character_reference", characterId: character.id, slot } });
      await ok("select_reference", { characterId: character.id, slot, assetId: assetIds[0] });
    }
    await ok("set_character_voice", { characterId: character.id, voice });
    return character.id;
  };
  const avery = await cast(averyBible(), SARAH);
  const jonah = await cast(jonahBible(), ADRIAN);
  const beats = [
    beat({ type: "talking", purpose: "hook", spokenLine: "This key is not mine.", visual: "Avery holds up a brass key by her mailbox.", durationSeconds: 4, inFrame: [avery], speakerId: avery }),
    beat({ type: "talking", purpose: "setup", spokenLine: "Not mine either.", visual: "Jonah leans in his doorway across the hall.", durationSeconds: 3, inFrame: [jonah], speakerId: jonah }),
    // Read off screen by Jonah (A55): a b-roll beat's voice-over.
    beat({ type: "broll", purpose: "cliffhanger", spokenLine: "Then whose door does it open?", visual: "The key turning slowly in an unmarked lock.", durationSeconds: 3, speakerId: jonah }),
  ];
  const { script } = await ok<{ script: { id: string } }>("save_script", { projectId: project.id, title: "The key", beats });
  const contentId = (await ok<ContentPiece>("plan_shots", { projectId: project.id, scriptId: script.id, episodeNumber: 1 })).id;
  const still = await generateAssets(store, now, { projectId: project.id, target: { kind: "shot", contentId, beatIndex: 1, slot: "still" } });
  await sharp({ create: { width: 1080, height: 1920, channels: 3, background: "#000", noise: { type: "gaussian", mean: 128, sigma: 40 } } })
    .png()
    .toFile(resolveMediaPath(store.dataDir, store.assets.getRequired(still.assetIds[0]).relativePath));
  await ok("approve", { kind: "still", contentId, beatIndex: 1, assetId: still.assetIds[0] });
  const submit = async (proposal: GenerationProposal) => {
    const results = (await ok<{ results: { outcome: string; assetIds: string[]; message: string | null }[] }>("submit_proposal", { proposal, wait: true, confirmUnquoted: true })).results;
    for (const entry of results) assert.equal(entry.outcome, "completed", JSON.stringify(entry));
    return results.flatMap((entry) => entry.assetIds);
  };
  const summary = async () => (await ok<{ summaries: PieceSummary[] }>("get_project_state", { projectId: project.id })).summaries.find((entry) => entry.contentId === contentId)!;
  return { store, project, contentId, avery, jonah, ok, submit, summary, comfy, log, fishCalls, video, keep };
}

describe("A55: an episode's off-screen voice-over, up to the network", () => {
  test("beat 3's b-roll voice-over on Router (Fish Audio S3 Pro) in Jonah's hosted voice: the body sent, the voice recorded, the view", async () => {
    const s = await episode();
    const card = await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, beatIndex: 3 });
    assert.equal(card.recipeId, FISH_S3_PRO_ID);
    assert.deepEqual(card.slots, { [VOICE_ID_SLOT]: ADRIAN.id });
    assert.deepEqual(card.references, [], "no voice sample is sent");
    assert.equal(card.estimate.kind, "unquoted");
    assert.deepEqual(card.spec, { kind: "speech", line: "Then whose door does it open?", speakerId: s.jonah, voice: { kind: "hosted", ...ADRIAN } });
    const [voiceOverId] = await s.submit(card);
    assert.equal(s.fishCalls.length, 1, "one Router call");
    const [call] = s.fishCalls;
    assert.equal(call.model, "fishaudio/s3-pro");
    assert.deepEqual(call.body, {
      format: "mp3",
      mp3_bitrate: 192,
      sample_rate: 44100,
      normalize: true,
      latency: "normal",
      temperature: 0.7,
      top_p: 0.7,
      prosody: { speed: 1, volume: 0 },
      text: "Then whose door does it open?",
      reference_id: ADRIAN.id,
    });
    const job = s.store.jobs.listByProject(s.project.id).find((entry) => entry.request.recipe.id === FISH_S3_PRO_ID)!;
    assert.equal(call.key, job.id, "the job id is the idempotency key");
    assert.deepEqual(job.request.spec, card.spec, "the voice it was made in is on the job");
    const asset = s.store.assets.getRequired(voiceOverId);
    assert.deepEqual([asset.kind, asset.mime, asset.audio?.codec], ["audio", "audio/mpeg", "mp3"]);
    await s.ok("approve", { kind: "voice", contentId: s.contentId, beatIndex: 3, assetId: voiceOverId });
    const summary = await s.summary();
    assert.deepEqual(
      summary.beatVoices!.map((entry) => entry.beatIndex),
      [1, 2],
    );
    const [entry] = summary.voiceOvers!;
    assert.deepEqual(
      [entry.beatIndex, entry.reader, entry.readerNamed, entry.state, entry.assetId, entry.voiceLabel, entry.voiceMadeIn, entry.problem],
      [3, { characterId: s.jonah, name: "Jonah Pike" }, true, "approved", voiceOverId, "Adrian", { kind: "hosted", ...ADRIAN }, null],
    );
    const records = JSON.stringify([s.store.jobs.listByProject(s.project.id), s.store.assets.list({ projectId: s.project.id })]);
    assert.ok(!records.includes(KEY));
  });
});

describe("A53: an episode beat's read and clip, up to the network", () => {
  test("beat 1's read on Router (Fish Audio S3 Pro), then its clip on LTX 2.5 audio to video through the workflow executor", async () => {
    const s = await episode();

    // The read: beat 1's line alone, in Avery's hosted voice, recorded on the read (A53).
    const readCard = await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, beatIndex: 1 });
    assert.equal(readCard.recipeId, FISH_S3_PRO_ID);
    assert.deepEqual(readCard.slots, { [VOICE_ID_SLOT]: SARAH.id });
    assert.deepEqual(readCard.references, [], "no voice sample is sent");
    assert.equal(readCard.estimate.kind, "unquoted");
    assert.deepEqual(readCard.spec, { kind: "speech", line: "This key is not mine.", speakerId: s.avery, voice: { kind: "hosted", ...SARAH } });
    const [readId] = await s.submit(readCard);
    assert.equal(s.fishCalls.length, 1, "one Router call");
    const [call] = s.fishCalls;
    assert.equal(call.model, "fishaudio/s3-pro");
    assert.deepEqual(call.body, {
      format: "mp3",
      mp3_bitrate: 192,
      sample_rate: 44100,
      normalize: true,
      latency: "normal",
      temperature: 0.7,
      top_p: 0.7,
      prosody: { speed: 1, volume: 0 },
      text: "This key is not mine.",
      reference_id: SARAH.id,
    });
    const readJob = s.store.jobs.listByProject(s.project.id).find((entry) => entry.request.recipe.id === FISH_S3_PRO_ID)!;
    assert.equal(call.key, readJob.id, "the job id is the idempotency key");
    const read = s.store.assets.getRequired(readId);
    assert.deepEqual([read.kind, read.mime, read.audio?.codec], ["audio", "audio/mpeg", "mp3"]);
    await s.ok("approve", { kind: "voice", contentId: s.contentId, beatIndex: 1, assetId: readId });
    const readSeconds = await decodedAudioSeconds(resolveMediaPath(s.store.dataDir, read.relativePath));

    // The clip card: speech to video from the approved read, cut in its pauses.
    const clipCard = await s.ok("generate_clip", { contentId: s.contentId, beatIndex: 1 });
    assert.equal(clipCard.recipeId, s.video.id);
    assert.equal(clipCard.capability, "speech_to_video");
    assert.deepEqual(
      clipCard.references.map((reference) => reference.role),
      ["image1", "voice"],
    );
    assert.equal(clipCard.references.find((reference) => reference.role === "voice")!.assetId, readId);
    assert.equal(clipCard.estimate.kind, "quoted");
    assert.match(clipCard.estimate.note ?? "", /Clip from beat 1's approved read: \d+ segments, cut in the read's pauses at /);

    const fps = s.video.sidecar.limits.fps!;
    const lengthRule = s.video.sidecar.limits.length!;
    const before = s.log.length;
    const [clipId] = await s.submit(clipCard);
    const chain = s.store.chains.listByProject(s.project.id).find((entry) => entry.outputAssetId === clipId)!;
    assert.equal(chain.join, "cut");
    assert.equal(chain.drive, "audio");
    assert.equal(chain.segments.length, 2, "a read of about 7.5 s is two runs");
    const steps = s.log.slice(before);

    // 1. Both segments are estimated before segment 1 is sent, each at its own length, on the whole read.
    const firstSubmit = steps.findIndex((entry) => entry.step === "submit");
    const ours = (entry: (typeof steps)[number]) => chain.segments.some((segment) => segment.requestId === entry.requestId);
    const priced = steps
      .slice(0, firstSubmit)
      .filter((entry) => entry.step === "estimate" && ours(entry))
      .slice(0, chain.segments.length);
    assert.deepEqual(
      priced.map((entry) => entry.requestId),
      chain.segments.map((segment) => segment.requestId),
      "every segment priced before segment 1 is sent",
    );
    for (const [position, entry] of priced.entries()) {
      assert.equal(entry.request!.input.durationSeconds, chain.segments[position].durationSeconds);
      assert.equal(entry.request!.input.audio, read.relativePath, "priced with the read itself, before any slice exists");
    }
    // Each segment is admitted again, on its own slice, just before it is sent.
    for (const segment of chain.segments) {
      const at = steps.findIndex((entry) => entry.step === "submit" && entry.requestId === segment.requestId);
      const admitted = steps
        .slice(0, at)
        .filter((entry) => entry.step === "estimate" && entry.requestId === segment.requestId)
        .at(-1)!;
      assert.equal(admitted.request!.input.audio, segment.audio!.relativePath, `segment ${segment.index} is admitted on its slice`);
    }

    // 2. The reservations: each segment holds the recipe's ceiling scaled to the frames it asks for.
    const frameCount = (seconds: number) => (lengthRule.cover ? coveringLength(seconds, fps, lengthRule.rule) : snapLength(seconds * fps, lengthRule.rule, lengthRule.max));
    for (const segment of chain.segments) {
      assert.equal(segment.reserveUsd, scaleByLength(s.video.ceilingUsd!, frameCount(segment.durationSeconds), s.video.defaults.length ?? lengthRule.default));
    }

    // 3 to 6, per segment, in order: the slice, the graph, the uploads, the handover frame.
    const submits = steps.filter((entry) => entry.step === "submit");
    assert.equal(submits.length, chain.segments.length, "one submission per segment, none twice");
    const sent = s.comfy.sent.slice(-chain.segments.length);
    const audioSlot = Object.entries(s.video.sidecar.slots).find(([, binding]) => one(binding).kind === "audio")![0];
    const imageSlot = Object.entries(s.video.sidecar.slots).find(([, binding]) => one(binding).kind === "image")![0];
    const frames: { asked: number; kept: number }[] = [];
    for (const [position, segment] of chain.segments.entries()) {
      const job = s.store.jobs.getRequired(segment.jobId!);
      assert.equal(submits[position].requestId, segment.requestId);
      assert.equal(sent[position].key, job.id, "the job id is the idempotency key");
      const slicePath = resolveMediaPath(s.store.dataDir, segment.audio!.relativePath);
      assert.equal(job.request.input.audio, segment.audio!.relativePath);
      assert.ok(Math.abs((await decodedAudioSeconds(slicePath)) - segment.durationSeconds) < 0.03, `segment ${segment.index}'s slice lasts its ${segment.durationSeconds} s`);
      assert.deepEqual(s.comfy.slot(sent[position], audioSlot), { upload: slicePath });
      const asked = Number(s.comfy.slot(sent[position], "length"));
      assert.equal(asked, frameCount(segment.durationSeconds));
      assert.ok(asked <= lengthRule.max!, `segment ${segment.index}: ${asked} frames within ${lengthRule.max}`);
      const kept = Math.round(segment.durationSeconds * fps);
      assert.ok(asked >= kept, `segment ${segment.index}: ${asked} frames made for ${kept} kept`);
      frames.push({ asked, kept });
      const [width, height] = [Number(s.comfy.slot(sent[position], "width")), Number(s.comfy.slot(sent[position], "height"))];
      assert.ok(s.video.sidecar.limits.sizes!.some(([w, h]) => w === width && h === height), `${width}x${height} is a size the workflow takes`);
      assert.ok(width < height, "9:16");
      // An episode's talking beat is shot and reverse shot: the speaker looks off camera, never into the lens.
      const prompt = String(s.comfy.slot(sent[position], "prompt"));
      assert.equal(prompt, segment.prompt);
      assert.match(prompt, /looks just off camera at the person they are talking to/);
      assert.match(prompt, /never looking into the lens/);
      assert.ok(!prompt.includes("This key is not mine"), "the words are never in the prompt");
      const uploads = sent[position].uploads;
      assert.deepEqual(uploads.map((upload) => upload.ext).sort(), [".png", ".wav"]);
      const image = uploads.find((upload) => upload.ext === ".png")!;
      const meta = await sharp(image.kept).metadata();
      assert.deepEqual([meta.width, meta.height], [width, height], "the start image is fitted to the run's size");
      assert.deepEqual(s.comfy.slot(sent[position], imageSlot), { upload: image.path });
      const voice = uploads.find((upload) => upload.ext === ".wav")!;
      assert.equal(voice.path, slicePath);
      assert.ok(voice.bytes > 1000);
      if (position === 0) {
        assert.equal(segment.startFrame, null, "segment 1 starts from the approved still");
        continue;
      }
      // The handover: segment 2 starts from segment 1's last kept frame, read off the picture.
      const previous = chain.segments[position - 1];
      assert.ok(segment.startFrame, `segment ${segment.index} has a start frame`);
      assert.equal(job.request.input.images[0], segment.startFrame!.relativePath);
      const output = resolveMediaPath(s.store.dataDir, s.store.assets.getRequired(previous.assetId!).relativePath);
      const keptBefore = Math.min(frames[position - 1].asked, frames[position - 1].kept);
      const startFrame = resolveMediaPath(s.store.dataDir, segment.startFrame!.relativePath);
      const distances: number[] = [];
      for (let index = keptBefore - 3; index <= keptBefore + 1; index++) {
        if (index < 0 || index >= frames[position - 1].asked) continue;
        distances.push(await pixelDistance(startFrame, await frameOf(output, index, join(s.keep, `frame-${segment.index}-${index}.png`))));
      }
      const best = distances.indexOf(Math.min(...distances));
      assert.equal(keptBefore - 3 + best, keptBefore - 1, `segment ${segment.index} starts from frame ${keptBefore - 1} of segment ${previous.index} (distances ${distances.map((d) => d.toFixed(1)).join(", ")})`);
    }

    // No key in any record: the placeholder reaches only the client's own submit option.
    const records = JSON.stringify([s.store.jobs.listByProject(s.project.id), s.store.chains.listByProject(s.project.id), s.store.assets.list({ projectId: s.project.id })]);
    assert.ok(!records.includes(KEY));

    // The join: the read's frames, its sound as AAC.
    const clip = s.store.assets.getRequired(clipId);
    const clipPath = resolveMediaPath(s.store.dataDir, clip.relativePath);
    const info = await probeVideo(clipPath);
    assert.equal(info.frames, Math.ceil(readSeconds * fps - 1e-6));
    assert.equal(await audioCodecOf(clipPath), "aac");

    // The beat's view: the read in Sarah, the clip made from it and matching it.
    await s.ok("approve", { kind: "clip", contentId: s.contentId, beatIndex: 1, assetId: clipId });
    const view = (await s.summary()).beatVoices!.find((entry) => entry.beatIndex === 1)!;
    assert.equal(view.read.state, "approved");
    assert.equal(view.read.assetId, readId);
    assert.deepEqual(view.read.voice, SARAH);
    assert.deepEqual(
      { state: view.clip.state, assetId: view.clip.assetId, fromRead: view.clip.fromRead, readAssetId: view.clip.readAssetId, problem: view.clip.problem },
      { state: "approved", assetId: clipId, fromRead: true, readAssetId: readId, problem: null },
    );
  });
});
