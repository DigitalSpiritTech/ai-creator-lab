/**
 * Voice samples and the recipes that can use them (A28). Chatterbox Turbo asserts a sample longer
 * than 5.0 s; its node catches that and returns one silent sample as a success. Qwen3-TTS (with
 * x_vector_only false) needs the words spoken in the sample, and an upload has none. So a recipe
 * that cannot use the sample is skipped or refused before any spend, the transcript comes from the
 * sample's asset on every path, and speechless audio from a node is a failure with no paid retry.
 *
 * The matrix asserts what planWorkflow plans and what the fake Cloud receives, never the proposal
 * alone: a proposal that looked right is how a Qwen3-TTS run went out without its transcript.
 *
 * Real ffmpeg media and the real tools, gate, and workflow executor; Comfy Cloud is a fake client
 * that counts submissions. Nothing leaves the process and the key is a placeholder.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { registerHooks } from "node:module";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, mock, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { type Recipe, type WorkflowRecipe, WorkflowGraphSchema, bindRecipe } from "@creator-lab/core/catalog";
import { type GenerationProposal, advanceJob, createJob } from "@creator-lab/core/domain/job";
import { createExecutors } from "@creator-lab/executors";
import { ffmpegPath } from "@creator-lab/executors/media";
import { type CloudJobHandle, type WorkflowClient, type WorkflowHandle, planWorkflow } from "@creator-lab/executors/workflow";
import { MOCK_RECIPES, defaultRecipes } from "@creator-lab/recipes/defaults";
import { listBackends } from "@/server/catalog/backends";
import { importAudio } from "@/server/media/audio";
import { commitJobOutputs } from "@/server/media/commit";
import { writeSecrets } from "@/server/secrets";
import { type ToolContext, callTool, createGenerationContext } from "@/server/tools";
import { candidateRequestId, proposalRequest } from "@/server/tools/proposals";
import { averyBible, clock, generateAssets, seedProject, tempStore } from "./support/domain-fixtures";

// Route modules import `server-only`, which throws outside the React server build.
const empty = pathToFileURL(resolve("node_modules/server-only/empty.js")).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "server-only") return { url: empty, shortCircuit: true, format: "commonjs" };
    return next(specifier, context);
  },
});

const run = promisify(execFile);
const KEY = "comfy-placeholder-key-not-real";
const workflowsDir = fileURLToPath(new URL("../packages/recipes/workflows", import.meta.url));
const CHATTERBOX = "chatterbox-turbo-tts";
const QWEN = "qwen3-tts-voice-clone";
const TALKING_LINE = "It was still cold at five.";
const VOICE_OVER_LINE = "And it fits the cup holder.";

const cleanups: (() => unknown)[] = [];
const savedEnv = { ...process.env };

beforeEach(() => {
  for (const name of ["MOCK_RECIPES", "COMFY_API_KEY", "COMFY_BASE_URL", "GENERATION_ALLOWANCE_USD"]) delete process.env[name];
  mock.method(globalThis, "fetch", async () => {
    throw new TypeError("the network is blocked in this test");
  });
  mock.method(Socket.prototype, "connect", () => {
    throw new Error("the network is blocked in this test");
  });
});

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
  mock.restoreAll();
  process.env = { ...savedEnv };
});

/** An ffmpeg lavfi source, encoded by the file's extension, optionally cut to a number of samples. */
async function audioFile(path: string, source: string, samples?: number): Promise<string> {
  const trim = samples === undefined ? [] : ["-af", `atrim=end_sample=${samples}`];
  await run(ffmpegPath(), ["-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", source, ...trim, path]);
  return path;
}

const tone = (seconds: number, rate = 44100) => `sine=frequency=220:sample_rate=${rate}:duration=${seconds}`;

async function studio() {
  const { store, cleanup } = tempStore();
  const media = await mkdtemp(join(tmpdir(), "acl-voice-test-"));
  cleanups.push(cleanup, () => rm(media, { recursive: true, force: true }));
  writeSecrets(store.dataDir, { comfyApiKey: KEY });
  const now = clock();

  /** What Cloud was sent, and the files it answers with in turn (the last one repeating). */
  const submitted: Record<string, { inputs: Record<string, unknown> }>[] = [];
  let outputs = [await audioFile(join(media, "speech.flac"), tone(2, 24000))];
  const handle = (index: number, status: string): CloudJobHandle => ({
    id: `cloud-${index}`,
    status,
    error: null,
    queuePosition: null,
    metrics: undefined,
    getOutputs: (node: string) =>
      status === "succeeded" && node === "3"
        ? [
            {
              type: "audio",
              contentType: "audio/flac",
              toFile: async (path: string) => {
                await copyFile(outputs[Math.min(index, outputs.length - 1)], path);
                return path;
              },
            },
          ]
        : [],
    cancel: async () => undefined,
  });
  const cloud: WorkflowClient = {
    workflows: {
      fromJson: (graph: Record<string, unknown>): WorkflowHandle => ({
        json: graph,
        setInput(node: string, field: string, value: unknown) {
          (graph[node] as { inputs: Record<string, unknown> }).inputs[field] = value;
        },
      }),
    },
    assets: { fromFile: (path: string) => ({ asset: path }) },
    submit: async (workflow: WorkflowHandle) => {
      submitted.push(structuredClone(workflow.json) as (typeof submitted)[number]);
      return handle(submitted.length - 1, "queued");
    },
    jobs: { get: async (id: string) => handle(Number(id.slice("cloud-".length)), "succeeded") },
  };

  const base = createGenerationContext(store, { workflowsDir });
  const tools: ToolContext = {
    store,
    now,
    newId: randomUUID,
    generation: {
      ...base,
      executors: createExecutors({ jobs: store.jobs, mediaRoot: store.dataDir, apiKey: KEY, workflowsDir, backends: () => listBackends(store), clientFor: () => cloud }),
      // A flat test cap, injected; GENERATION_ALLOWANCE_USD itself is never set.
      allowanceUsd: () => 5,
      sleep: () => delay(1),
    },
  };
  const project = seedProject(store, now);

  async function ok<T = GenerationProposal>(name: string, input: unknown): Promise<T> {
    const result = await callTool(tools, name, input);
    if (!result.ok) assert.fail(`${name} failed: ${result.failure.code} ${result.failure.message}`);
    return result.output as T;
  }

  /** The refusal's message; nothing was submitted and no job was written. */
  async function refused(name: string, input: unknown): Promise<string> {
    const before = [submitted.length, store.jobs.listByProject(project.id).length];
    const result = await callTool(tools, name, input);
    if (result.ok) assert.fail(`${name} was not refused: ${JSON.stringify(result.output).slice(0, 300)}`);
    assert.equal(result.failure.code, "invalid", result.failure.message);
    assert.deepEqual([submitted.length, store.jobs.listByProject(project.id).length], before, "refused before any spend");
    return result.failure.message;
  }

  const { character } = await ok<{ character: { id: string } }>("save_character_bible", { projectId: project.id, bible: averyBible() });
  const { script } = await ok<{ script: { id: string } }>("save_script", {
    projectId: project.id,
    title: "Cold all day",
    beats: [
      { type: "talking", purpose: "hook", spokenLine: TALKING_LINE, visual: "Avery holds the bottle up.", setting: "a kitchen", durationSeconds: 4 },
      { type: "broll", purpose: "proof", spokenLine: VOICE_OVER_LINE, visual: "The bottle in a cup holder.", setting: "a car", durationSeconds: 4 },
    ],
  });
  const contentId = (await ok<{ id: string }>("plan_shots", { projectId: project.id, scriptId: script.id })).id;

  /** An approved talking clip with sound: what the sample is lifted from. */
  async function talkingClip(seconds: number, codec: "aac" | "flac" = "aac"): Promise<void> {
    const still = await generateAssets(store, now, { projectId: project.id, target: { kind: "shot", contentId, beatIndex: 1, slot: "still" } });
    await ok("approve", { kind: "still", contentId, beatIndex: 1, assetId: still.assetIds[0] });
    const path = join(media, `clip-${seconds}.mp4`);
    await run(ffmpegPath(), [
      "-nostdin", "-v", "error", "-y",
      "-f", "lavfi", "-i", `testsrc=size=90x160:rate=24:duration=${seconds}`,
      "-f", "lavfi", "-i", tone(seconds, 48000),
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", codec, "-strict", "-2", path,
    ]);
    const recipe = MOCK_RECIPES.find((entry) => entry.capability === "image_to_video")!;
    const request = { recipe, input: { prompt: TALKING_LINE, images: [] }, inputs: [], target: { kind: "shot" as const, contentId, beatIndex: 1, slot: "clip" as const } };
    let job = store.jobs.add(createJob({ id: randomUUID(), requestId: randomUUID(), projectId: project.id, request }, now())).job;
    for (const status of ["submitting", "running", "retrieving"] as const) {
      const next = advanceJob(job, { status, providerRef: "offline-test" }, now());
      assert.ok(store.jobs.transition(job, next));
      job = next;
    }
    const frames = Math.round(seconds * 24);
    const output = { bytes: await readFile(path), mime: "video/mp4" as const, kind: "video" as const, width: 90, height: 160, video: { durationSeconds: seconds, frameRate: 24, frameCount: frames, hasAudio: true } };
    const { assets } = await commitJobOutputs(store, job, [output], { now: now(), newId: randomUUID });
    await ok("approve", { kind: "clip", contentId, beatIndex: 1, assetId: assets[0].id });
  }

  /** An uploaded recording set as the character's voice. */
  async function recording(file: string, source: string, samples?: number): Promise<string> {
    const bytes = await readFile(await audioFile(join(media, file), source, samples));
    const asset = await importAudio(store, { projectId: project.id, name: file, bytes }, { now: now(), newId: randomUUID });
    await ok("select_reference", { characterId: character.id, slot: "voice", assetId: asset.id, archiveSiblings: false });
    return asset.id;
  }

  const beat = { projectId: project.id, contentId, beatIndex: 2 };

  async function submit(proposal: GenerationProposal) {
    return (await ok<{ results: { outcome: string; assetIds: string[]; message: string | null }[] }>("submit_proposal", { proposal, wait: true, confirmUnquoted: true })).results[0];
  }

  /** The character's sample at an exact length, by the real path: lifted from a clip, or uploaded. */
  async function sample(seconds: number, transcript: boolean): Promise<string> {
    if (!transcript) return recording(`upload-${seconds}.flac`, tone(seconds));
    // FLAC in the clip, so the lifted sample has exactly the clip's length (AAC pads).
    await talkingClip(seconds, "flac");
    return (await ok<{ sample: { assetId: string } }>("extract_voice_sample", { projectId: project.id })).sample.assetId;
  }

  async function catalogRecipe(id: string): Promise<WorkflowRecipe> {
    const recipe = (await tools.generation!.recipes()).find((entry) => entry.id === id);
    assert.ok(recipe && recipe.kind === "workflow", id);
    return recipe;
  }

  /** A card as it was saved before the fix: whatever the recipe, no refText slot. */
  async function oldCard(recipeId: string, sampleId: string): Promise<GenerationProposal> {
    return {
      id: randomUUID(),
      projectId: project.id,
      capability: "text_to_speech",
      recipeId,
      recipeTitle: (await catalogRecipe(recipeId)).title,
      backendId: "cloud",
      prompt: VOICE_OVER_LINE,
      spec: { kind: "speech", line: VOICE_OVER_LINE },
      promptStyle: "standard",
      references: [{ role: "voice", assetId: sampleId }],
      durationSeconds: 4,
      count: 1,
      target: { kind: "shot", contentId, beatIndex: 2, slot: "voice" },
      estimate: { kind: "quoted", usd: 0.03, credits: 6.3, source: "hint", note: "" },
    };
  }

  /** A finished job as it was saved before the fix, with no refText in its input; returns its audio. */
  async function oldTake(recipeId: string, sampleId: string, requestId: string = randomUUID()): Promise<string> {
    const card = await oldCard(recipeId, sampleId);
    const voice = store.assets.getRequired(sampleId);
    const catalog = await catalogRecipe(recipeId);
    const request = {
      // The catalog of then declared neither limit.
      recipe: bindRecipe({ ...catalog, limits: { sizes: catalog.limits.sizes, fps: catalog.limits.fps, maxReferences: catalog.limits.maxReferences } }, listBackends(store).find((backend) => backend.id === "cloud")!),
      input: { prompt: card.prompt, images: [], audio: voice.relativePath, durationSeconds: 4 },
      inputs: [{ role: "voice", assetId: voice.id, sha256: voice.sha256 }],
      target: card.target,
      spec: card.spec,
    };
    let job = store.jobs.add(createJob({ id: randomUUID(), requestId, projectId: project.id, request }, now())).job;
    for (const status of ["submitting", "running", "retrieving"] as const) {
      const next = advanceJob(job, { status, providerRef: "offline-test" }, now());
      assert.ok(store.jobs.transition(job, next));
      job = next;
    }
    const output = { bytes: Buffer.from(`take-${job.id}`), mime: "audio/flac" as const, kind: "audio" as const, width: 0, height: 0, audio: { durationSeconds: 2, codec: "flac" } };
    return (await commitJobOutputs(store, job, [output], { now: now(), newId: randomUUID })).assets[0].id;
  }

  /**
   * What would run and what did: planWorkflow's values for the request the gate builds, then the
   * graph the fake Cloud received.
   */
  async function planAndSubmit(proposal: GenerationProposal) {
    const { recipe, input } = await proposalRequest(tools, proposal);
    assert.ok(recipe.kind === "workflow");
    const graph = WorkflowGraphSchema.parse(JSON.parse(await readFile(join(workflowsDir, recipe.file), "utf8")));
    const plan = planWorkflow(recipe, input, graph, 1);
    const before = submitted.length;
    const result = await submit(proposal);
    assert.equal(result.outcome, "completed", JSON.stringify(result));
    assert.equal(submitted.length, before + 1, "one paid run");
    return { recipeId: recipe.id, values: plan.values, audio: plan.audio?.path, node: submitted[before]["2"].inputs };
  }

  /** A card saved before the fix: Chatterbox with this sample, and so without the transcript slot. */
  function savedChatterboxCard(proposal: GenerationProposal): GenerationProposal {
    return { ...proposal, id: randomUUID(), recipeId: CHATTERBOX, recipeTitle: "Chatterbox Turbo voice clone on Comfy Cloud", slots: undefined };
  }

  return {
    store, tools, project, submitted, beat, contentId, media,
    ok, refused, talkingClip, recording, submit, savedChatterboxCard,
    sample, oldCard, oldTake, planAndSubmit,
    answerWith: (...files: string[]) => void (outputs = files),
  };
}

const TOO_SHORT = /The voice sample is 4\.\d\d s; Chatterbox Turbo voice clone on Comfy Cloud needs one longer than 5\.0 s\./;
const WHAT_TO_DO = /Pick Qwen3-TTS voice clone, upload a longer recording on the Assets tab, or take the sample from a longer talking clip/;

describe("a sample from a four-second talking clip", () => {
  test("goes to Qwen3-TTS with the clip's line as transcript, and the card says why", async () => {
    const { talkingClip, ok, beat, submit, submitted } = await studio();
    await talkingClip(4.04);
    const proposal = await ok("generate_voice_over", beat);
    assert.equal(proposal.recipeId, QWEN);
    assert.equal(proposal.slots?.refText, TALKING_LINE);
    assert.match(proposal.estimate.note, /^The voice sample is 4\.0\d s, and Chatterbox Turbo voice clone needs one longer than 5\.0 s, so Qwen3-TTS voice clone reads the line\./);
    assert.equal((await submit(proposal)).outcome, "completed");
    assert.equal(submitted.length, 1);
    assert.deepEqual([submitted[0]["2"].inputs.ref_text, submitted[0]["2"].inputs.target_text], [TALKING_LINE, VOICE_OVER_LINE]);
  });

  test("a talking beat's recording for lip-sync takes the same path", async () => {
    const { talkingClip, ok, beat } = await studio();
    await talkingClip(4.04);
    assert.equal((await ok("generate_voice_over", { ...beat, beatIndex: 1 })).recipeId, QWEN);
  });

  test("a hand-written proposal (propose_candidates) is skipped the same way and gets the transcript", async () => {
    const { talkingClip, ok, beat, project } = await studio();
    await talkingClip(4.04);
    const sampleId = (await ok("generate_voice_over", beat)).references[0].assetId;
    const proposal = await ok("propose_candidates", { projectId: project.id, capability: "text_to_speech", prompt: "Cold all day.", referenceAssetIds: [sampleId] });
    assert.deepEqual([proposal.recipeId, proposal.slots?.refText], [QWEN, TALKING_LINE]);
  });

  for (const level of ["project", "Settings"] as const) {
    test(`a ${level} default of Chatterbox is skipped, and the card says why`, async () => {
      const { talkingClip, ok, beat, store, project } = await studio();
      await talkingClip(4.04);
      if (level === "project") await ok("set_recipe_preference", { projectId: project.id, capability: "text_to_speech", recipeId: CHATTERBOX });
      else store.workspace.update({ defaultRecipes: { text_to_speech: CHATTERBOX }, revision: store.workspace.get().revision }, 1);
      const proposal = await ok("generate_voice_over", beat);
      assert.equal(proposal.recipeId, QWEN);
      assert.match(proposal.estimate.note, /needs one longer than 5\.0 s/);
    });
  }

  test("a project default of Qwen3-TTS needs no explanation", async () => {
    const { talkingClip, ok, beat, project } = await studio();
    await talkingClip(4.04);
    await ok("set_recipe_preference", { projectId: project.id, capability: "text_to_speech", recipeId: QWEN });
    const proposal = await ok("generate_voice_over", beat);
    assert.equal(proposal.recipeId, QWEN);
    assert.doesNotMatch(proposal.estimate.note, /longer than/);
  });

  test("an explicit Chatterbox is refused with the length, the minimum, and what to do", async () => {
    const { talkingClip, refused, beat } = await studio();
    await talkingClip(4.04);
    const message = await refused("generate_voice_over", { ...beat, recipeId: CHATTERBOX });
    assert.match(message, TOO_SHORT);
    assert.match(message, WHAT_TO_DO);
  });

  test("the card's rerender to Chatterbox is refused", async () => {
    const { talkingClip, ok, refused, beat } = await studio();
    await talkingClip(4.04);
    const proposal = await ok("generate_voice_over", beat);
    assert.match(await refused("rerender_proposal", { proposal, recipeId: CHATTERBOX }), TOO_SHORT);
  });

  test("a saved Chatterbox card rerendered to Qwen3-TTS gets the transcript", async () => {
    const { talkingClip, ok, beat, savedChatterboxCard } = await studio();
    await talkingClip(4.04);
    const proposal = savedChatterboxCard(await ok("generate_voice_over", beat));
    assert.equal((await ok("rerender_proposal", { proposal, recipeId: QWEN })).slots?.refText, TALKING_LINE);
  });

  test("Regenerate with Chatterbox is refused", async () => {
    const { talkingClip, ok, refused, beat, submit } = await studio();
    await talkingClip(4.04);
    const made = await submit(await ok("generate_voice_over", beat));
    assert.match(await refused("regenerate_with", { assetId: made.assetIds[0], recipeId: CHATTERBOX }), TOO_SHORT);
  });

  test("submitting an already-saved Chatterbox card is refused before any spend", async () => {
    const { talkingClip, ok, refused, beat, savedChatterboxCard } = await studio();
    await talkingClip(4.04);
    const proposal = savedChatterboxCard(await ok("generate_voice_over", beat));
    const message = await refused("submit_proposal", { proposal, wait: true, confirmUnquoted: true });
    assert.match(message, TOO_SHORT);
    assert.match(message, WHAT_TO_DO);
  });

  test("with no recipe that takes it, the refusal gives the sample's reason", async () => {
    const { talkingClip, tools, refused, beat } = await studio();
    await talkingClip(4.04);
    const generation = tools.generation!;
    tools.generation = { ...generation, recipes: async () => (await generation.recipes()).filter((recipe: Recipe) => recipe.id !== QWEN) };
    const message = await refused("generate_voice_over", beat);
    assert.match(message, TOO_SHORT);
    assert.match(message, /upload a longer recording on the Assets tab/i);
    assert.doesNotMatch(message, /Pick Qwen|reference image/);
  });
});

describe("where the minimum sits", () => {
  test("only Chatterbox Turbo declares one, over 5.0 s", async () => {
    const declared = (await defaultRecipes(workflowsDir)).flatMap((recipe) => {
      const limit = (recipe.limits as { voiceSampleOverSeconds?: number }).voiceSampleOverSeconds;
      return limit === undefined ? [] : [[recipe.id, limit]];
    });
    assert.deepEqual(declared, [[CHATTERBOX, 5]]);
  });

  for (const { name, file, source, samples, over } of [
    { name: "exactly 5.0 s of FLAC is not over", file: "five.flac", source: tone(6), samples: 5 * 44100, over: false },
    { name: "exactly 5.0 s of WAV is not over", file: "five.wav", source: tone(6), samples: 5 * 44100, over: false },
    { name: "one sample short of 5.0 s is not over", file: "under.flac", source: tone(6), samples: 5 * 44100 - 1, over: false },
    { name: "one sample past 5.0 s is over", file: "over.flac", source: tone(6), samples: 5 * 44100 + 1, over: true },
    { name: "a 4.97 s MP3 is not over, though its container says 5.02", file: "short.mp3", source: tone(4.97), samples: undefined, over: false },
    { name: "a 4.99 s MP3 is not over, though its container says 5.04", file: "near.mp3", source: tone(4.99), samples: undefined, over: false },
    { name: "exactly 5.0 s of MP3 is not over, though its container says 5.04", file: "five.mp3", source: tone(5), samples: undefined, over: false },
    { name: "a 5.2 s MP3 is over", file: "long.mp3", source: tone(5.2), samples: undefined, over: true },
  ]) {
    test(name, async () => {
      const { recording, ok, refused, beat } = await studio();
      await recording(file, source, samples);
      if (over) assert.equal((await ok("generate_voice_over", beat)).recipeId, CHATTERBOX);
      // An upload has no transcript, so nothing is left to fall back to.
      else assert.match(await refused("generate_voice_over", beat), /Upload a recording longer than 5 seconds/);
    });
  }

  test("a refusal never rounds a short sample up to the minimum", async () => {
    const { recording, refused, beat } = await studio();
    await recording("almost.flac", tone(6), Math.round(4.999 * 44100));
    assert.match(await refused("generate_voice_over", { ...beat, recipeId: CHATTERBOX }), /The voice sample is 4\.99 s/);
  });

  test("a 5.2 s talking clip keeps Chatterbox with no note; Regenerate with Qwen3-TTS then gets the transcript", async () => {
    const { talkingClip, ok, beat, submit } = await studio();
    await talkingClip(5.2);
    const proposal = await ok("generate_voice_over", beat);
    assert.equal(proposal.recipeId, CHATTERBOX);
    assert.doesNotMatch(proposal.estimate.note, /voice sample is/);
    const made = await submit(proposal);
    assert.equal(made.outcome, "completed");
    assert.equal((await ok("regenerate_with", { assetId: made.assetIds[0], recipeId: QWEN })).slots?.refText, TALKING_LINE);
  });
});

describe("audio that is not speech", () => {
  for (const { name, source, samples } of [
    { name: "the node's one silent sample", source: "anullsrc=r=24000:cl=stereo", samples: 1 },
    { name: "a 0.05 s blip", source: tone(0.05, 24000), samples: undefined },
  ]) {
    test(`${name} fails as no speech, with no paid retry`, async () => {
      const { recording, ok, beat, submit, submitted, answerWith, media, store, project } = await studio();
      await recording("voice.flac", tone(6));
      answerWith(await audioFile(join(media, "out.flac"), source, samples));
      const proposal = await ok("generate_voice_over", beat);
      assert.equal(proposal.recipeId, CHATTERBOX);
      const result = await submit(proposal);
      assert.equal(result.outcome, "failed");
      assert.match(result.message ?? "", /returned no speech/);
      assert.equal(submitted.length, 1, "one paid run");
      const jobs = store.jobs.listByProject(project.id).filter((job) => job.capability === "text_to_speech");
      assert.equal(jobs.length, 1, "no retry job");
      const [job] = jobs;
      assert.equal(job.status === "failed" && job.error.retryable, false);
      assert.equal(job.status === "failed" && job.error.providerCode, "no_speech");
      assert.doesNotMatch(JSON.stringify([result, job]), /black/i);
    });
  }

  test("a 0.3 s word is speech", async () => {
    const { recording, ok, beat, submit, answerWith, media } = await studio();
    await recording("voice.flac", tone(6));
    answerWith(await audioFile(join(media, "word.flac"), tone(0.3, 24000)));
    assert.equal((await submit(await ok("generate_voice_over", beat))).outcome, "completed");
  });

  test("seconds of silence may be a bad seed: one retry, and it never says black", async () => {
    const { recording, ok, beat, submit, submitted, answerWith, media, store, project } = await studio();
    await recording("voice.flac", tone(6));
    answerWith(await audioFile(join(media, "silence.flac"), "anullsrc=r=24000:cl=mono", 2 * 24000));
    const result = await submit(await ok("generate_voice_over", beat));
    assert.equal(result.outcome, "failed");
    assert.match(result.message ?? "", /returned no speech/);
    assert.equal(submitted.length, 2, "the run and its one retry");
    assert.notEqual(submitted[0]["2"].inputs.seed, submitted[1]["2"].inputs.seed);
    const jobs = store.jobs.listByProject(project.id).filter((job) => job.capability === "text_to_speech");
    assert.doesNotMatch(JSON.stringify([result, jobs]), /black/i, "not in an error, and not in a notice");
  });
});

const SAMPLES = [
  { seconds: 4.99, transcript: true },
  { seconds: 4.99, transcript: false },
  { seconds: 5.01, transcript: true },
  { seconds: 5.01, transcript: false },
];
type Sample = (typeof SAMPLES)[number];
const RECIPES = [CHATTERBOX, QWEN] as const;
const PATHS = ["fresh", "card switch", "Regenerate with", "project preference", "old saved card"] as const;
const takes = (recipeId: string, { seconds, transcript }: Sample) => (recipeId === CHATTERBOX ? seconds > 5 : transcript);
const otherThan = (recipeId: string) => (recipeId === CHATTERBOX ? QWEN : CHATTERBOX);
const describeSample = ({ seconds, transcript }: Sample) => `${seconds} s ${transcript ? "with" : "without"} a transcript`;

const NEITHER = /has no transcript, so no voice recipe can use it.*Upload a recording longer than 5 seconds on the Assets tab/;
const NO_TRANSCRIPT = /Qwen3-TTS voice clone on Comfy Cloud needs the words spoken in the voice sample, and this 5\.01 s sample has no transcript.*Pick Chatterbox Turbo voice clone, or take the sample from an approved talking clip/;
const SHORT = /The voice sample is 4\.99 s; Chatterbox Turbo voice clone on Comfy Cloud needs one longer than 5\.0 s\. Pick Qwen3-TTS voice clone, upload a longer recording/;

function refusalFor(recipeId: string, sample: Sample): RegExp {
  if (!takes(CHATTERBOX, sample) && !takes(QWEN, sample)) return NEITHER;
  return recipeId === QWEN ? NO_TRANSCRIPT : SHORT;
}

/** The planned values and the submitted graph, for the recipe that ran. */
function assertGraph(ran: { recipeId: string; values: Record<string, unknown>; audio?: string; node: Record<string, unknown> }, recipeId: string, samplePath: string): void {
  assert.equal(ran.recipeId, recipeId);
  assert.equal(ran.audio, samplePath, "the pinned sample");
  if (recipeId === QWEN) {
    assert.equal(ran.values.refText, TALKING_LINE, "planWorkflow plans the transcript");
    assert.equal(ran.values.prompt, VOICE_OVER_LINE);
    assert.deepEqual([ran.node.ref_text, ran.node.target_text, ran.node.x_vector_only], [TALKING_LINE, VOICE_OVER_LINE, false], "and Cloud receives it");
  } else {
    assert.equal(ran.values.refText, undefined);
    assert.equal(ran.node.text, VOICE_OVER_LINE);
  }
}

describe("matrix: sample length x transcript x recipe x path, down to the planned and submitted graph", () => {
  for (const given of SAMPLES) {
    for (const recipeId of RECIPES) {
      for (const path of PATHS) {
        const fits = takes(recipeId, given);
        const other = otherThan(recipeId);
        const expected = fits ? recipeId : path === "project preference" && takes(other, given) ? other : null;
        test(`${describeSample(given)}, ${recipeId}, ${path}: ${expected ?? "refused"}`, async () => {
          const { sample, oldCard, oldTake, ok, refused, beat, project, store, planAndSubmit } = await studio();
          const sampleId = await sample(given.seconds, given.transcript);
          const samplePath = store.assets.getRequired(sampleId).relativePath;

          // The call each path makes. The card and the job it starts from were saved by the other recipe.
          let name = "generate_voice_over";
          let input: Record<string, unknown> = { ...beat, recipeId };
          if (path === "card switch") [name, input] = ["rerender_proposal", { proposal: await oldCard(other, sampleId), recipeId }];
          if (path === "Regenerate with") [name, input] = ["regenerate_with", { assetId: await oldTake(other, sampleId), recipeId }];
          if (path === "project preference") {
            await ok("set_recipe_preference", { projectId: project.id, capability: "text_to_speech", recipeId });
            input = beat;
          }
          if (path === "old saved card") [name, input] = ["submit_proposal", { proposal: await oldCard(recipeId, sampleId), wait: true, confirmUnquoted: true }];

          if (!expected) {
            assert.match(await refused(name, input), refusalFor(recipeId, given));
            return;
          }
          const proposal = path === "old saved card" ? (input.proposal as GenerationProposal) : await ok(name, input);
          if (path === "project preference" && expected !== recipeId) {
            assert.match(proposal.estimate.note, recipeId === CHATTERBOX ? /^The voice sample is 4\.99 s, and Chatterbox/ : /^The voice sample has no transcript, and Qwen3-TTS/);
          }
          assertGraph(await planAndSubmit(proposal), expected, samplePath);
        });
      }
    }

    test(`${describeSample(given)}, nothing chosen: ${RECIPES.find((id) => takes(id, given)) ?? "refused"}`, async () => {
      const { sample, ok, refused, beat, store, planAndSubmit } = await studio();
      const sampleId = await sample(given.seconds, given.transcript);
      const expected = RECIPES.find((id) => takes(id, given));
      if (!expected) return assert.match(await refused("generate_voice_over", beat), NEITHER);
      assertGraph(await planAndSubmit(await ok("generate_voice_over", beat)), expected, store.assets.getRequired(sampleId).relativePath);
    });
  }
});

describe("the transcript comes from the pinned sample", () => {
  test("the same recipe from an old job (no slots) gets it too", async () => {
    const { sample, oldTake, ok, planAndSubmit, store } = await studio();
    const sampleId = await sample(5.01, true);
    const proposal = await ok("regenerate_with", { assetId: await oldTake(QWEN, sampleId), recipeId: QWEN });
    assertGraph(await planAndSubmit(proposal), QWEN, store.assets.getRequired(sampleId).relativePath);
  });

  for (const transcript of [true, false]) {
    test(`an explicit refText wins, on a sample ${transcript ? "with" : "without"} a transcript`, async () => {
      const { sample, ok, project, planAndSubmit } = await studio();
      const sampleId = await sample(4.99, transcript);
      const proposal = await ok("propose_candidates", {
        projectId: project.id, capability: "text_to_speech", prompt: VOICE_OVER_LINE,
        referenceAssetIds: [sampleId], slots: { refText: "The words I typed." }, count: 1,
      });
      const ran = await planAndSubmit(proposal);
      assert.deepEqual([ran.recipeId, ran.values.refText, ran.node.ref_text], [QWEN, "The words I typed.", "The words I typed."]);
    });

    test(`a blank refText is not a transcript, on a sample ${transcript ? "with" : "without"} one`, async () => {
      const { sample, ok, refused, project, planAndSubmit } = await studio();
      const sampleId = await sample(4.99, transcript);
      const input = { projectId: project.id, capability: "text_to_speech", prompt: VOICE_OVER_LINE, recipeId: QWEN, referenceAssetIds: [sampleId], slots: { refText: "  " }, count: 1 };
      if (!transcript) return assert.match(await refused("propose_candidates", input), NEITHER);
      assert.equal((await planAndSubmit(await ok("propose_candidates", input))).values.refText, TALKING_LINE);
    });
  }

  test("an explicit refText on a saved card wins at submit", async () => {
    const { sample, oldCard, planAndSubmit } = await studio();
    const card = await oldCard(QWEN, await sample(5.01, true));
    assert.equal((await planAndSubmit({ ...card, slots: { refText: "Typed." } })).values.refText, "Typed.");
  });

  test("a slot left over from another recipe never reaches this one's plan", async () => {
    const { sample, oldCard, planAndSubmit } = await studio();
    const card = await oldCard(CHATTERBOX, await sample(5.01, true));
    assert.equal((await planAndSubmit({ ...card, slots: { refText: "Left over." } })).values.refText, undefined);
  });

  for (const recipeId of RECIPES) {
    test(`an old ${recipeId} card that already ran comes back as that job, not a conflict or a second run`, async () => {
      const { sample, oldCard, oldTake, ok, submitted } = await studio();
      const sampleId = await sample(5.01, true);
      const proposal = await oldCard(recipeId, sampleId);
      await oldTake(recipeId, sampleId, candidateRequestId(proposal.id, 0));
      const { results } = await ok<{ results: { outcome: string; message: string | null }[] }>("submit_proposal", { proposal });
      assert.equal(results[0].outcome, "existing", JSON.stringify(results[0]));
      assert.equal(submitted.length, 0);
    });
  }

  test("with mocks listed and a key, a sample neither recipe takes is refused, not given to the mock", async () => {
    process.env.MOCK_RECIPES = "1";
    const { sample, refused, beat } = await studio();
    await sample(4.99, false);
    assert.match(await refused("generate_voice_over", beat), NEITHER);
  });
});

describe("the recipe selector shows what cannot take this sample", () => {
  interface Options {
    options: { id: string; fits: boolean; reason: string | null }[];
  }

  function assertOptions({ options }: Options, given: Sample): void {
    for (const id of RECIPES) {
      const option = options.find((entry) => entry.id === id);
      assert.ok(option, `${id} is listed, never hidden`);
      assert.equal(option.fits, takes(id, given), id);
      if (option.fits) assert.equal(option.reason, null);
      else assert.match(option.reason ?? "", id === CHATTERBOX ? /Needs a sample longer than 5\.0 s; this one is 4\.99 s\./ : /Needs the words spoken in the sample; this one has no transcript\./);
    }
  }

  for (const given of SAMPLES) {
    test(`${describeSample(given)}: for a card, for a finished candidate, and through the route`, async () => {
      const { sample, oldTake, ok, project, store } = await studio();
      const sampleId = await sample(given.seconds, given.transcript);
      assertOptions(await ok<Options>("recipe_options", { projectId: project.id, capability: "text_to_speech", voiceAssetId: sampleId }), given);
      // propose_candidates pins the sample as image1, so the card counts an image; it is still the sample.
      assertOptions(await ok<Options>("recipe_options", { projectId: project.id, capability: "text_to_speech", references: 1, voiceAssetId: sampleId }), given);
      assertOptions(await ok<Options>("recipe_options", { projectId: project.id, assetId: await oldTake(CHATTERBOX, sampleId) }), given);

      process.env.STUDIO_DATA_DIR = store.dataDir;
      const runtime = await import("@/server/runtime");
      cleanups.push(() => runtime.closeStore());
      const route = await import("@/app/api/projects/[id]/recipe-options/route");
      const query = new URLSearchParams({ capability: "text_to_speech", references: "0", voiceAssetId: sampleId });
      const response = await route.GET(new Request(`http://localhost/api/projects/${project.id}/recipe-options?${query}`), { params: Promise.resolve({ id: project.id }) });
      assert.equal(response.status, 200);
      assertOptions((await response.json()) as Options, given);
    });
  }

  test("D22: a hosted-voice card's voiceId goes through the route, so cloning recipes are not listed as fitting", async () => {
    const { project, store } = await studio();
    process.env.STUDIO_DATA_DIR = store.dataDir;
    const runtime = await import("@/server/runtime");
    cleanups.push(() => runtime.closeStore());
    const route = await import("@/app/api/projects/[id]/recipe-options/route");
    const ask = async (extra: Record<string, string>) => {
      const query = new URLSearchParams({ capability: "text_to_speech", references: "0", ...extra });
      const response = await route.GET(new Request(`http://localhost/api/projects/${project.id}/recipe-options?${query}`), { params: Promise.resolve({ id: project.id }) });
      assert.equal(response.status, 200);
      return (await response.json()) as Options;
    };
    const hosted = await ask({ voiceId: "933563129e564b19a115bedd57b7406a" });
    for (const id of RECIPES) {
      const option = hosted.options.find((entry) => entry.id === id);
      assert.equal(option?.fits, false, `${id} clones a sample, so it does not fit a read in a hosted voice`);
      assert.match(option?.reason ?? "", /clones the character's voice sample, and this step reads in the character's hosted voice/);
    }
    const plain = await ask({});
    for (const id of RECIPES) assert.doesNotMatch(plain.options.find((entry) => entry.id === id)?.reason ?? "", /hosted voice/, `${id} without a voice id`);
  });

  test("a card with its own refText fits Qwen3-TTS on an upload", async () => {
    const { sample, ok, project } = await studio();
    const voiceAssetId = await sample(4.99, false);
    const { options } = await ok<Options>("recipe_options", { projectId: project.id, capability: "text_to_speech", voiceAssetId, refTextGiven: true });
    assert.equal(options.find((option) => option.id === QWEN)?.fits, true);
  });

  test("the card asks about its sample, and the query carries it", async () => {
    const { recipeOptionsQuery } = await import("@/components/cards/proposal-card");
    const { recipeOptionsParams } = await import("@/lib/client/api");
    const { sample, oldCard } = await studio();
    const sampleId = await sample(5.01, true);
    const card = await oldCard(CHATTERBOX, sampleId);
    assert.equal(new URLSearchParams(recipeOptionsParams(recipeOptionsQuery(card))).get("voiceAssetId"), sampleId);
    const typed = new URLSearchParams(recipeOptionsParams(recipeOptionsQuery({ ...card, slots: { refText: "Typed." } })));
    assert.equal(typed.get("refTextGiven"), "1");
  });
});
