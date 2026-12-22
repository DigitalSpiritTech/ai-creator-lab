/**
 * A50: an offline pre-flight of the first real run of one voice. The read goes through the real
 * Router executor (Fish Audio S3 Pro) and the recording through the real workflow executor (LTX 2.5
 * audio to video, and Wan 2.2 S2V), each up to the network: a fake Router models port and a fake
 * Comfy client stand in for the provider, the key is a placeholder, and nothing is sent anywhere.
 * Everything local a real run meets is met, in order: the read's request body, its estimate, and its
 * MP3 committed into the read slot; then every segment's estimate before the chain starts (the fault
 * A50 found: a workflow with an audio slot refused every estimate, because a segment's slice of the
 * read is cut only when the segment is admitted), the reservation, each segment's slice of the read,
 * `planWorkflow` on that slice (the audio slot, the frame count, the size, the start image, the
 * prompt C19 pinned), the files the client would upload, and the next segment's start frame taken
 * from the previous segment's kept frames; then the join. What the fakes cannot reach: the provider's
 * own upload checks, the graph running, and what the model makes.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFile, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { RunResult } from "@comfyorg/sdk";
import sharp from "sharp";
import { type WorkflowRecipe, VOICE_ID_SLOT, WorkflowGraphSchema, coveringLength, snapLength } from "@creator-lab/core/catalog";
import type { GenerationProposal, Job } from "@creator-lab/core/domain/job";
import type { ProviderVoice } from "@creator-lab/core/domain/library";
import type { BeatInput } from "@creator-lab/core/domain/script";
import { RouterExecutor } from "@creator-lab/executors";
import { decodedAudioSeconds, ffmpegPath, probeVideo } from "@creator-lab/executors/media";
import type { RouterModelsPort } from "@creator-lab/executors/router";
import type { GenerationRequest } from "@creator-lab/executors/types";
import { type CloudJobHandle, type WorkflowClient, WorkflowExecutor, type WorkflowHandle, planWorkflow, scaleByLength } from "@creator-lab/executors/workflow";
import { CONTINUES_FROM, SETS_UP } from "@creator-lab/recipes/chain";
import { defaultRecipes } from "@creator-lab/recipes/defaults";
import { FISH_S3_PRO_ID } from "@creator-lab/recipes/voices";
import { resolveMediaPath } from "@/server/media/paths";
import { audioCodecOf } from "@/server/media/read";
import { writeSecrets } from "@/server/secrets";
import { type ToolContext, callTool, createGenerationContext } from "@/server/tools";
import type { PieceSummary } from "@/server/tools/project";
import { averyBible, clock, generateAssets, seedProject, tempStore } from "./support/domain-fixtures";

const run = promisify(execFile);
const workflowsDir = fileURLToPath(new URL("../packages/recipes/workflows", import.meta.url));
const KEY = "preflight-placeholder-key";
const SARAH: ProviderVoice = { provider: "fishaudio", id: "933563129e564b19a115bedd57b7406a", label: "Sarah" };

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function scratch(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "acl-preflight-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

/** Speech-like MP3 at 44.1 kHz, as Fish answers: bursts of harmonics with silences between the lines. */
async function fishAnswer(path: string, bursts: number[], gaps: number[]): Promise<Uint8Array> {
  const spans: string[] = [];
  let at = 0;
  bursts.forEach((burst, index) => {
    spans.push(`between(t,${at.toFixed(3)},${(at + burst).toFixed(3)})`);
    at += burst + (gaps[index] ?? 0);
  });
  const voice = "(sin(2*PI*180*t)+0.5*sin(2*PI*360*t)+0.3*sin(2*PI*720*t))*(0.6+0.4*sin(2*PI*4*t))";
  await run(ffmpegPath(), ["-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", `aevalsrc='0.2*(${spans.join("+")})*${voice}':s=44100:d=${at.toFixed(3)}`, "-ac", "1", "-c:a", "libmp3lame", "-b:a", "192k", path]);
  return new Uint8Array(await readFile(path));
}

/** What the fake Comfy client saw of one submission. */
interface Sent {
  cloudId: string;
  key: string;
  apiKey: string | undefined;
  graph: Record<string, { inputs: Record<string, unknown> }>;
  /** The files uploaded for it, kept (the executor removes its scratch copies after submit). */
  uploads: { path: string; kept: string; ext: string; bytes: number }[];
}

/** A slot's first binding (a slot may write several node inputs). */
function one<T>(binding: T | T[]): T {
  return Array.isArray(binding) ? binding[0] : binding;
}

/** A fake Comfy client: records the graph and the uploads, and answers each job with an H.264 clip of exactly the frames the graph asks for. */
class FakeComfy implements WorkflowClient {
  sent: Sent[] = [];
  private pending: { path: string }[] = [];
  private byId = new Map<string, Sent>();

  constructor(
    private readonly recipe: WorkflowRecipe,
    private readonly keep: string,
  ) {}

  workflows = {
    fromJson: (graph: Record<string, unknown>): WorkflowHandle => ({
      json: graph,
      setInput(nodeId: string, field: string, value: unknown) {
        (graph[nodeId] as { inputs: Record<string, unknown> }).inputs[field] = value;
      },
    }),
  };

  assets = {
    fromFile: (path: string) => {
      this.pending.push({ path });
      return { upload: path };
    },
  };

  async submit(workflow: WorkflowHandle, options: { idempotencyKey: string; apiKey?: string }): Promise<CloudJobHandle> {
    const cloudId = `cloud-${this.sent.length + 1}`;
    const uploads: Sent["uploads"] = [];
    // The SDK uploads during submit, while the executor's fitted copies still exist.
    for (const { path } of this.pending.splice(0)) {
      const kept = join(this.keep, `${cloudId}-${basename(path)}`);
      await copyFile(path, kept);
      uploads.push({ path, kept, ext: extname(path).toLowerCase(), bytes: (await stat(path)).size });
    }
    const sent: Sent = { cloudId, key: options.idempotencyKey, apiKey: options.apiKey, graph: structuredClone(workflow.json) as Sent["graph"], uploads };
    this.sent.push(sent);
    this.byId.set(cloudId, sent);
    return this.handle(cloudId, "queued");
  }

  jobs = { get: async (id: string): Promise<CloudJobHandle> => this.handle(id, "succeeded") };

  /** A slot's value in a submitted graph. */
  slot(sent: Sent, name: string): unknown {
    const binding = one(this.recipe.sidecar.slots[name]);
    return sent.graph[binding.node].inputs[binding.input];
  }

  private handle(id: string, status: string): CloudJobHandle {
    const sent = this.byId.get(id)!;
    const fps = this.recipe.sidecar.limits.fps!;
    return {
      id,
      status,
      error: null,
      queuePosition: null,
      metrics: undefined,
      getOutputs: (nodeId: string) =>
        status === "succeeded" && nodeId === this.recipe.sidecar.outputNode
          ? [
              {
                type: "output",
                contentType: "video/mp4",
                toFile: async (path: string) => {
                  const frames = Number(this.slot(sent, "length"));
                  const width = Number(this.slot(sent, "width"));
                  const height = Number(this.slot(sent, "height"));
                  // Every frame is one grey, three levels from the next (repeating every 53 frames), so a frame
                  // is told by its pixels: the handover frame, and where a segment sits in a stitch.
                  const frameGrey = `color=c=gray:size=16x16:rate=${fps},geq=lum='60+mod(N*3,159)':cb=128:cr=128,scale=${width}:${height}:flags=neighbor`;
                  await run(ffmpegPath(), ["-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", frameGrey, "-frames:v", String(frames), "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-f", "mp4", path]);
                  return path;
                },
              },
            ]
          : [],
      cancel: async () => undefined,
    };
  }
}

/** The mean absolute difference of two images' pixels, 0 to 255. */
async function pixelDistance(a: string, b: string): Promise<number> {
  const [x, y] = await Promise.all([a, b].map((path) => sharp(path).removeAlpha().raw().toBuffer({ resolveWithObject: true })));
  assert.equal(x.info.width, y.info.width);
  assert.equal(x.info.height, y.info.height);
  let sum = 0;
  for (let index = 0; index < x.data.length; index++) sum += Math.abs(x.data[index] - y.data[index]);
  return sum / x.data.length;
}

async function frameOf(video: string, index: number, out: string): Promise<string> {
  await run(ffmpegPath(), ["-nostdin", "-v", "error", "-y", "-i", video, "-vf", `select=eq(n\\,${index})`, "-sws_flags", "accurate_rnd+full_chroma_int", "-fps_mode", "passthrough", "-frames:v", "1", "-update", "1", "-f", "image2", "-c:v", "png", out]);
  return out;
}

const LINES: BeatInput[] = [
  { type: "talking", purpose: "hook", spokenLine: "It was still cold at five in the morning.", visual: "Avery holds the bottle up.", setting: "a kitchen", durationSeconds: 3 },
  { type: "broll", purpose: "proof", spokenLine: "And it fits the cup holder in my car.", visual: "The bottle in a cup holder.", setting: "a car", durationSeconds: 3 },
  { type: "talking", purpose: "cta", spokenLine: "Grab one before the weekend sale ends.", visual: "Avery smiles at the camera.", setting: "a kitchen", durationSeconds: 3 },
];

/**
 * A studio with a placeholder Comfy key: the real Router executor on a fake models port (Fish
 * answers with `answer`), the real workflow executor on a fake Comfy client, and the mock for the
 * still. Every executor call is logged in order.
 */
async function studio(videoRecipeId: string) {
  const { store, cleanup } = tempStore();
  cleanups.push(cleanup);
  const keep = await scratch();
  writeSecrets(store.dataDir, { comfyApiKey: KEY });
  const now = clock();
  const base = createGenerationContext(store, { workflowsDir });
  const recipes = await base.recipes();
  const video = recipes.find((recipe) => recipe.id === videoRecipeId) as WorkflowRecipe;
  assert.equal(video.kind, "workflow");
  const comfy = new FakeComfy(video, keep);
  const log: { step: string; requestId: string; job?: Job; request?: GenerationRequest }[] = [];
  let answer = await fishAnswer(join(keep, "fish.mp3"), [2.2, 2.1, 2.0], [0.6, 0.6]);
  /** What Fish answers from now on: speech in `bursts` with `gaps` between them. */
  const fishSays = async (bursts: number[], gaps: number[]) => {
    answer = await fishAnswer(join(keep, `fish-${randomUUID()}.mp3`), bursts, gaps);
  };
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
  const workflow = new Logged({
    jobs: store.jobs,
    mediaRoot: store.dataDir,
    workflowsDir,
    now,
    targets: () => ({ client: comfy, label: "Comfy Cloud", freeFor: () => false, partnerKey: () => KEY }),
  });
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
  const project = seedProject(store, now);
  async function ok<T = GenerationProposal>(name: string, input: unknown): Promise<T> {
    const result = await callTool(tools, name, input);
    if (!result.ok) assert.fail(`${name} failed: ${result.failure.code} ${result.failure.message}`);
    return result.output as T;
  }
  const { character } = await ok<{ character: { id: string } }>("save_character_bible", { projectId: project.id, bible: averyBible() });
  await ok("set_character_voice", { characterId: character.id, voice: SARAH });
  const { script } = await ok<{ script: { id: string } }>("save_script", { projectId: project.id, title: "Cold all day", beats: LINES });
  const contentId = (await ok<{ id: string }>("plan_shots", { projectId: project.id, scriptId: script.id })).id;
  const still = await generateAssets(store, now, { projectId: project.id, target: { kind: "shot", contentId, beatIndex: 1, slot: "still" } });
  // A real 1080x1920 picture in place of the fixture's bytes, as a provider's still is.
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
  return { store, tools, project, contentId, ok, submit, summary, comfy, log, fishCalls, video, recipes, keep, fishSays };
}

type Studio = Awaited<ReturnType<typeof studio>>;

/** The read on Router: its card, the body the client would send, and the MP3 in the read slot. */
async function readOnRouter(s: Studio): Promise<string> {
  const card = await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, read: true });
  assert.equal(card.recipeId, FISH_S3_PRO_ID);
  assert.deepEqual(card.slots, { [VOICE_ID_SLOT]: SARAH.id });
  assert.deepEqual(card.references, [], "no voice sample is sent");
  // Router has no pre-flight price for Fish: the ceiling is reserved after the person confirms it.
  assert.equal(card.estimate.kind, "unquoted");
  assert.equal(card.estimate.usd, 0.02);
  // Verified by the December 22, 2026 run through the app (B35): the card states the cost, not "not verified".
  assert.match(card.estimate.note ?? "", /^Read in Sarah, Avery Lane's hosted voice; no voice sample is used\. A recording made from a read is at most 60 s;/);
  assert.match(card.estimate.note ?? "", /0\.47 credits for an 11 s four-line read through the app \(December 22, 2026\)/);
  assert.doesNotMatch(card.estimate.note ?? "", /not verified/i);
  const [readId] = await s.submit(card);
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
    text: "It was still cold at five in the morning.\n\nAnd it fits the cup holder in my car.\n\nGrab one before the weekend sale ends.",
    reference_id: SARAH.id,
  });
  const job = s.store.jobs.listByProject(s.project.id).find((entry) => entry.requestId && entry.request.recipe.id === FISH_S3_PRO_ID)!;
  assert.equal(call.key, job.id, "the job id is the idempotency key");
  const read = s.store.assets.getRequired(readId);
  assert.equal(read.kind, "audio");
  assert.equal(read.mime, "audio/mpeg");
  assert.equal(read.audio?.codec, "mp3");
  assert.deepEqual(s.store.content.getRequired(s.contentId).read, { state: "open", candidateIds: [readId], selectedId: null });
  await s.ok("approve", { kind: "read", contentId: s.contentId, assetId: readId });
  return readId;
}

/** Drives the recording from the read through the workflow executor and checks every local step in order. */
async function recordingOnWorkflow(s: Studio, readId: string, recipeId?: string) {
  const card = await s.ok("generate_take", { contentId: s.contentId, ...(recipeId ? { recipeId } : {}) });
  assert.equal(card.recipeId, s.video.id);
  assert.equal(card.capability, "speech_to_video");
  // Both video recipes are verified (Wan S2V October 28, LTX 2.5 audio to video December 22, B41): the card leads with the cuts.
  assert.match(card.estimate.note ?? "", /^Recording from the approved read: \d+ segments, cut in the read's pauses at /);
  assert.doesNotMatch(card.estimate.note ?? "", /not verified|not yet run/i);
  const fps = s.video.sidecar.limits.fps!;
  const lengthRule = s.video.sidecar.limits.length!;
  const before = s.log.length;
  const [takeId] = await s.submit(card);
  const chain = s.store.chains.listByProject(s.project.id).find((entry) => entry.outputAssetId === takeId)!;
  assert.equal(chain.join, "cut");
  assert.equal(chain.drive, "audio");
  assert.ok(chain.segments.length >= 2, `a read of about 7.9 s is more than one run (${chain.segments.length})`);
  const steps = s.log.slice(before);

  // 1. Every segment is estimated before anything is submitted, each at its own length (A50).
  const firstSubmit = steps.findIndex((entry) => entry.step === "submit");
  const ours = (entry: (typeof steps)[number]) => chain.segments.some((segment) => segment.requestId === entry.requestId);
  const estimates = steps.slice(0, firstSubmit).filter((entry) => entry.step === "estimate" && ours(entry));
  const priced = estimates.slice(0, chain.segments.length);
  assert.deepEqual(priced.map((entry) => entry.requestId), chain.segments.map((segment) => segment.requestId), "every segment priced before segment 1 is sent");
  for (const [position, entry] of priced.entries()) {
    assert.equal(entry.request!.input.durationSeconds, chain.segments[position].durationSeconds);
    assert.equal(entry.request!.input.audio, s.store.assets.getRequired(readId).relativePath, "priced with the read itself as the sound, before any slice exists");
  }
  // Each segment is then admitted with its own estimate, on its slice, just before it is sent.
  for (const segment of chain.segments) {
    const at = steps.findIndex((entry) => entry.step === "submit" && entry.requestId === segment.requestId);
    const admitted = steps.slice(0, at).filter((entry) => entry.step === "estimate" && entry.requestId === segment.requestId).at(-1)!;
    assert.equal(admitted.request!.input.audio, segment.audio!.relativePath, `segment ${segment.index} is admitted on its slice`);
  }

  // 2. The reservation: each segment holds the recipe's ceiling scaled to the frames it asks for.
  const frameCount = (seconds: number) => (lengthRule.cover ? coveringLength(seconds, fps, lengthRule.rule) : snapLength(seconds * fps, lengthRule.rule, lengthRule.max));
  for (const segment of chain.segments) {
    assert.equal(segment.reserveUsd, scaleByLength(s.video.ceilingUsd!, frameCount(segment.durationSeconds), s.video.defaults.length ?? lengthRule.default));
  }

  // 3 to 6, per segment, in order.
  const submits = steps.filter((entry) => entry.step === "submit");
  assert.equal(submits.length, chain.segments.length, "one submission per segment, none twice");
  assert.equal(s.comfy.sent.length >= chain.segments.length, true);
  const sent = s.comfy.sent.slice(-chain.segments.length);
  const readSeconds = await decodedAudioSeconds(resolveMediaPath(s.store.dataDir, s.store.assets.getRequired(readId).relativePath));
  const frames: { asked: number; kept: number }[] = [];
  for (const [position, segment] of chain.segments.entries()) {
    const job = s.store.jobs.getRequired(segment.jobId!);
    assert.equal(submits[position].requestId, segment.requestId);
    assert.equal(sent[position].key, job.id, "the job id is the idempotency key");
    // 3. The slice of the read for this segment, cut before it was sent.
    assert.ok(segment.audio, `segment ${segment.index} has its slice`);
    assert.equal(job.request.input.audio, segment.audio!.relativePath);
    const slicePath = resolveMediaPath(s.store.dataDir, segment.audio!.relativePath);
    assert.ok(Math.abs((await decodedAudioSeconds(slicePath)) - segment.durationSeconds) < 0.03, `segment ${segment.index}'s slice lasts its ${segment.durationSeconds} s`);
    // 4. planWorkflow on the slice: the audio slot holds that slice, the frames cover it, the size, the start image, the prompt.
    const audioSlot = Object.entries(s.video.sidecar.slots).find(([, binding]) => one(binding).kind === "audio")![0];
    const imageSlot = Object.entries(s.video.sidecar.slots).find(([, binding]) => one(binding).kind === "image")![0];
    assert.deepEqual(s.comfy.slot(sent[position], audioSlot), { upload: slicePath });
    const asked = Number(s.comfy.slot(sent[position], "length"));
    assert.equal(asked, frameCount(segment.durationSeconds));
    assert.ok(asked <= lengthRule.max!, `segment ${segment.index}: ${asked} frames within ${lengthRule.max}`);
    const kept = Math.round(segment.durationSeconds * fps);
    frames.push({ asked, kept });
    const [width, height] = [Number(s.comfy.slot(sent[position], "width")), Number(s.comfy.slot(sent[position], "height"))];
    assert.ok(s.video.sidecar.limits.sizes!.some(([w, h]) => w === width && h === height), `${width}x${height} is a size the workflow takes`);
    assert.ok(width < height, "9:16");
    const prompt = String(s.comfy.slot(sent[position], "prompt"));
    assert.equal(prompt, segment.prompt);
    // The paragraph C19 pinned (tests/prompts-speech.test.ts), without its product sentence: this Ad links no product.
    assert.equal(
      prompt,
      "Use the provided start image as the first frame. The person in the start image looks into the phone camera and talks naturally, mouth and expression following the voice, with small natural head movement. Handheld phone framing with a subtle natural sway, no cuts, natural real-time speed.",
    );
    for (const words of ["cold at five", "cup holder", "weekend sale"]) assert.ok(!prompt.includes(words), "the words are never in the prompt");
    for (const sentence of [CONTINUES_FROM, SETS_UP.talking]) assert.ok(!prompt.includes(sentence), "no continuity sentences on a cut chain");
    // 5. The uploads: the start image fitted to the workflow's size as PNG, and the slice as WAV.
    const uploads = sent[position].uploads;
    assert.deepEqual(uploads.map((upload) => upload.ext).sort(), [".png", ".wav"]);
    const image = uploads.find((upload) => upload.ext === ".png")!;
    const meta = await sharp(image.kept).metadata();
    assert.deepEqual([meta.width, meta.height], [width, height], "the start image is fitted to the run's size");
    assert.deepEqual(s.comfy.slot(sent[position], imageSlot), { upload: image.path });
    const voice = uploads.find((upload) => upload.ext === ".wav")!;
    assert.equal(voice.path, slicePath);
    assert.ok(voice.bytes > 1000);
    // 6. The next segment starts from this segment's last kept frame.
    if (position > 0) {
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
    } else {
      assert.equal(segment.startFrame, null, "segment 1 starts from the approved still");
    }
  }
  // The partner-node key is sent only where the graph needs it; the placeholder never reaches a record.
  const records = JSON.stringify([s.store.jobs.listByProject(s.project.id), s.store.chains.listByProject(s.project.id)]);
  assert.ok(!records.includes(KEY));

  // The join: the read's frames, AAC sound, and the project view.
  const take = s.store.assets.getRequired(takeId);
  const takePath = resolveMediaPath(s.store.dataDir, take.relativePath);
  const info = await probeVideo(takePath);
  assert.equal(info.frames, Math.ceil(readSeconds * fps - 1e-6));
  assert.equal(await audioCodecOf(takePath), "aac");
  await s.ok("approve", { kind: "take", contentId: s.contentId, assetId: takeId });
  const view = (await s.summary()).recording!;
  assert.deepEqual(view.take, { state: "approved", assetId: takeId, fromRead: true, readAssetId: readId, readVoice: SARAH });
  return { chain, frames, fps };
}

describe("A50: the first real run of one voice, up to the network", () => {
  test("the read on Router (Fish Audio S3 Pro), then the recording on LTX 2.5 audio to video through the workflow executor", async (t) => {
    const s = await studio("ltx-2.5-a2v");
    const readId = await readOnRouter(s);
    const { frames } = await recordingOnWorkflow(s, readId);
    t.diagnostic(`LTX frames asked and kept per segment: ${JSON.stringify(frames)}`);
    // LTX's frames cover each slice (8n+1, never fewer than the slice): the join trims, never holds a frame.
    for (const { asked, kept } of frames) assert.ok(asked >= kept, `${asked} frames made for ${kept} kept`);
  });

  test("the same recording on Wan 2.2 S2V, named for the run", async (t) => {
    const s = await studio("wan-2.2-s2v");
    const readId = await readOnRouter(s);
    const { frames } = await recordingOnWorkflow(s, readId, "wan-2.2-s2v");
    t.diagnostic(`Wan frames asked and kept per segment: ${JSON.stringify(frames)}`);
    // B43: Wan's frames cover each slice too (4n+1, rounded up): the join trims, never holds a frame.
    assert.equal(s.video.sidecar.limits.length?.cover, true);
    for (const { asked, kept } of frames) assert.ok(asked >= kept, `${asked} frames made for ${kept} kept`);
  });

  test("B43: every slice of a read Wan 2.2 S2V can be given is covered, so a 74-frame slice asks for at least 74", async () => {
    const recipes = await defaultRecipes(workflowsDir, { mocks: false });
    const wan = recipes.find((recipe) => recipe.id === "wan-2.2-s2v") as WorkflowRecipe;
    const graph = WorkflowGraphSchema.parse(JSON.parse(await readFile(join(workflowsDir, wan.file), "utf8")));
    const fps = wan.sidecar.limits.fps!;
    const max = wan.sidecar.limits.length!.max!;
    // A segment's length as the read's cuts give it (whole frames, in seconds to the millisecond) and as the join keeps it.
    const asked = (slice: number) => planWorkflow(wan, { prompt: "Talk.", images: ["still.png"], audio: "slice.wav", aspectRatio: "9:16", durationSeconds: Math.round((slice / fps) * 1000) / 1000 }, graph, 1).length!;
    assert.ok(asked(74) >= 74, `a 74-frame slice asks for ${asked(74)}`);
    assert.equal(asked(74), 77);
    assert.equal(snapLength(74, "4n+1", 77), 73, "the nearest 4n+1 is one short: what the join held before B43");
    for (let slice = 1; slice <= max; slice++) {
      const frames = asked(slice);
      const kept = Math.max(1, Math.round((Math.round((slice / fps) * 1000) / 1000) * fps));
      assert.equal(kept, slice);
      assert.ok(frames >= kept && frames <= max && (frames - 1) % 4 === 0 && frames - kept < 4, `${slice} frames: asks for ${frames}`);
    }
    // Past one run it is refused, never cut: a longer recording is chained.
    assert.throws(() => planWorkflow(wan, { prompt: "Talk.", images: ["still.png"], audio: "slice.wav", aspectRatio: "9:16", durationSeconds: 78 / fps }, graph, 1), /needs 81 frames; Wan 2\.2 S2V speech to video on Comfy Cloud makes at most 77/);
  });

  test("an audio-driven chain from before reads (a long talking beat in speech mode) is estimated on a workflow too", async () => {
    const s = await studio("wan-2.2-s2v");
    // The beat's own voice-over, read in the hosted voice on Router, drives a Wan clip longer than one run.
    const [line] = LINES;
    await s.ok("save_script", {
      projectId: s.project.id,
      scriptId: s.store.content.getRequired(s.contentId).scriptId,
      baseVersion: s.store.scripts.getRequired(s.store.content.getRequired(s.contentId).scriptId).version,
      title: "Cold all day",
      beats: [{ ...line, durationSeconds: 8 }, ...LINES.slice(1)],
    });
    const voiceCard = await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, beatIndex: 1 });
    const [voiceId] = await s.submit(voiceCard);
    await s.ok("approve", { kind: "voice", contentId: s.contentId, beatIndex: 1, assetId: voiceId });
    const clip = await s.ok("generate_clip", { contentId: s.contentId, beatIndex: 1, mode: "speech", recipeId: "wan-2.2-s2v" });
    const before = s.log.length;
    const [clipId] = await s.submit(clip);
    const chain = s.store.chains.listByProject(s.project.id).find((entry) => entry.outputAssetId === clipId)!;
    assert.equal(chain.drive, "audio");
    assert.ok(chain.segments.length >= 2);
    const estimates = s.log.slice(before).filter((entry) => entry.step === "estimate" && chain.segments.some((segment) => segment.requestId === entry.requestId));
    assert.equal(estimates.length >= chain.segments.length, true, "every segment priced");
    for (const segment of chain.segments) assert.ok(segment.audio && segment.jobId, `segment ${segment.index} ran on its slice`);
    // B43 on this older path: each segment's frames cover its slice of the voice (rounded up to 4n+1),
    // where before they snapped to the nearest. Since A52 the crossfade stitch places each segment by
    // its slice, not by the length it came back at (the A52 tests below read it off the picture).
    const sent = s.comfy.sent.slice(-chain.segments.length);
    const fps = s.video.sidecar.limits.fps!;
    for (const [position, segment] of chain.segments.entries()) {
      const asked = Number(s.comfy.slot(sent[position], "length"));
      assert.equal(asked, coveringLength(segment.durationSeconds, fps, "4n+1"), `segment ${segment.index}`);
      assert.ok(asked / fps >= segment.durationSeconds && asked / fps - segment.durationSeconds < 4 / fps, `segment ${segment.index}: ${asked} frames for ${segment.durationSeconds} s`);
    }
  });
});

/**
 * A52: a long talking beat in speech mode, the beat's own voice-over driving the clip, on a recipe
 * that covers its slice. Beat 1 lasts `beatSeconds`; Fish answers with `bursts` of speech and `gaps`.
 */
async function speechBeat(s: Studio, beatSeconds: number, bursts: number[], gaps: number[]) {
  const [line] = LINES;
  const content = s.store.content.getRequired(s.contentId);
  await s.ok("save_script", {
    projectId: s.project.id,
    scriptId: content.scriptId,
    baseVersion: s.store.scripts.getRequired(content.scriptId).version,
    title: "Cold all day",
    beats: [{ ...line, durationSeconds: beatSeconds }, ...LINES.slice(1)],
  });
  await s.fishSays(bursts, gaps);
  const [voiceId] = await s.submit(await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, beatIndex: 1 }));
  await s.ok("approve", { kind: "voice", contentId: s.contentId, beatIndex: 1, assetId: voiceId });
  return s.store.assets.getRequired(voiceId);
}

/**
 * Where each segment's picture starts in a stitched crossfade chain, in seconds, read off the
 * pixels: a frame half a second past the segment's crossfade is matched against that segment's own
 * frames, and the picture's start is the frame's time less the matched frame's time in the segment.
 */
async function pictureStarts(s: Studio, chain: { segments: { index: number; startSeconds: number; assetId: string | null }[]; overlapSeconds: number }, stitched: string, fps: number) {
  const starts: number[] = [0];
  for (const segment of chain.segments.slice(1)) {
    const own = resolveMediaPath(s.store.dataDir, s.store.assets.getRequired(segment.assetId!).relativePath);
    const at = Math.round((segment.startSeconds + chain.overlapSeconds + 0.5) * fps);
    const shown = await frameOf(stitched, at, join(s.keep, `stitched-${segment.index}-${at}.png`));
    const guess = Math.round(at - segment.startSeconds * fps);
    const distances: { frame: number; distance: number }[] = [];
    for (let frame = guess - 16; frame <= guess + 16; frame++) {
      if (frame < 0) continue;
      distances.push({ frame, distance: await pixelDistance(shown, await frameOf(own, frame, join(s.keep, `own-${segment.index}-${frame}.png`))) });
    }
    const best = distances.reduce((a, b) => (b.distance < a.distance ? b : a));
    starts.push((at - best.frame) / fps);
  }
  return starts;
}

describe("A52: speech-mode chains on a recipe that covers its slice", () => {
  // Lengths chosen so each segment comes back well past its slice: Wan's 4.375 s slices are 70 frames
  // and come back 73 (4n+1), LTX's 4.05 s slices are 97.2 frames and come back 105 (8n+1).
  for (const [recipeId, bursts, gaps, durationSeconds] of [
    ["wan-2.2-s2v", [3.6, 3.5, 3.5], [0.7, 0.7], 12.625],
    ["ltx-2.5-a2v", [3.4, 3.3, 3.3], [0.6, 0.6], 11.65],
  ] as [string, number[], number[], number][]) {
    test(`${recipeId}: a ${durationSeconds} s clip from the voice in three crossfaded segments, every picture within one frame of its slice of the voice`, async (t) => {
      const s = await studio(recipeId);
      const voice = await speechBeat(s, 15, bursts, gaps);
      const clip = await s.ok("generate_clip", { contentId: s.contentId, beatIndex: 1, mode: "speech", recipeId, durationSeconds });
      const [clipId] = await s.submit(clip);
      const chain = s.store.chains.listByProject(s.project.id).find((entry) => entry.outputAssetId === clipId)!;
      assert.equal(chain.drive, "audio");
      assert.notEqual(chain.join, "cut", "crossfades, not the read's hard cuts");
      assert.equal(chain.segments.length, 3);
      const fps = s.video.sidecar.limits.fps!;
      const sent = s.comfy.sent.slice(-3);
      const made = sent.map((entry) => Number(s.comfy.slot(entry, "length")));
      // Read off the stitched picture: where each segment starts against where its slice of the voice does.
      const stitched = resolveMediaPath(s.store.dataDir, s.store.assets.getRequired(clipId).relativePath);
      const starts = await pictureStarts(s, chain, stitched, fps);
      const drift = starts.map((start, position) => start - chain.segments[position].startSeconds);
      t.diagnostic(`${recipeId}: slices start at ${chain.segments.map((segment) => segment.startSeconds).join(", ")} s (${chain.segments.map((segment) => segment.durationSeconds).join(", ")} s long, ${chain.overlapSeconds} s crossfades); frames made ${made.join(", ")} for ${chain.segments.map((segment) => Math.round(segment.durationSeconds * fps)).join(", ")} kept; pictures start at ${starts.map((start) => start.toFixed(3)).join(", ")} s; drift ${drift.map((value) => value.toFixed(3)).join(", ")} s`);
      for (const [position, value] of drift.entries()) assert.ok(Math.abs(value) <= 1 / fps + 0.001, `segment ${position + 1} starts ${value.toFixed(3)} s off its slice`);
      // Each segment came back covering its slice, more than a frame longer than it.
      for (const [position, segment] of chain.segments.entries()) {
        assert.ok(made[position] - segment.durationSeconds * fps > 1, `segment ${segment.index}: ${made[position]} frames for ${segment.durationSeconds} s`);
      }
      // Every slice overlaps the next by the crossfade: slice k+1 starts at slice k's start plus its length less the crossfade.
      for (const [position, segment] of chain.segments.slice(1).entries()) {
        const previous = chain.segments[position];
        assert.ok(Math.abs(segment.startSeconds - (previous.startSeconds + previous.durationSeconds - chain.overlapSeconds)) < 0.002);
      }
      // The seams sit in the middle of each crossfade, by the slices (to the frame), not by the lengths made.
      for (const [position, seam] of chain.seams.entries()) {
        const next = chain.segments[position + 1];
        assert.ok(Math.abs(seam.seconds - (next.startSeconds + chain.overlapSeconds / 2)) <= 1 / fps + 0.001, `seam ${position + 1} at ${seam.seconds} s, slice ${next.startSeconds} s`);
      }
      // Segment k+1 starts from segment k's frame just before the crossfade begins, counted on its slice.
      for (const segment of chain.segments.slice(1)) {
        const previous = chain.segments[segment.index - 2];
        const own = resolveMediaPath(s.store.dataDir, s.store.assets.getRequired(previous.assetId!).relativePath);
        const expected = Math.round(previous.durationSeconds * fps) - 1 - Math.round(chain.overlapSeconds * fps);
        const startFrame = resolveMediaPath(s.store.dataDir, segment.startFrame!.relativePath);
        const distances: number[] = [];
        for (let frame = expected - 2; frame <= expected + 2; frame++) distances.push(await pixelDistance(startFrame, await frameOf(own, frame, join(s.keep, `hand-${segment.index}-${frame}.png`))));
        assert.equal(distances.indexOf(Math.min(...distances)) - 2, 0, `segment ${segment.index} starts from frame ${expected} of segment ${previous.index}`);
      }
      // None of the voice is cut: the clip lasts the plan, which reaches past the voice's end, and its sound is the voice.
      const info = await probeVideo(stitched);
      const voiceSeconds = voice.audio!.durationSeconds;
      assert.ok(chain.totalSeconds >= voiceSeconds, `the plan (${chain.totalSeconds} s) covers the voice (${voiceSeconds} s)`);
      assert.ok(Math.abs(info.durationSeconds - chain.totalSeconds) <= 1 / fps + 0.01, `the clip lasts ${info.durationSeconds} s, the plan ${chain.totalSeconds} s`);
      assert.ok(info.hasAudio);
    });
  }

  test("a 4.5 s line in a 5 s beat is one run on Wan 2.2 S2V and on LTX 2.5 audio to video, the breath shortened to fit", async (t) => {
    for (const recipeId of ["wan-2.2-s2v", "ltx-2.5-a2v"]) {
      const s = await studio(recipeId);
      const voice = await speechBeat(s, 5, [2.0, 2.1], [0.4]);
      const voiceSeconds = voice.audio!.durationSeconds;
      assert.ok(voiceSeconds >= 4.5 && voiceSeconds < 4.6, `the voice lasts ${voiceSeconds} s`);
      const card = await s.ok("generate_clip", { contentId: s.contentId, beatIndex: 1, mode: "speech", recipeId });
      const fps = s.video.sidecar.limits.fps!;
      const max = s.video.sidecar.limits.length!.max!;
      assert.ok(card.durationSeconds! >= voiceSeconds, "the voice is never cut");
      assert.ok(coveringLength(card.durationSeconds!, fps, s.video.sidecar.limits.length!.rule) <= max, `${card.durationSeconds} s is one run`);
      assert.doesNotMatch(card.estimate.note ?? "", /segments/, "not a chained recording");
      if (recipeId === "wan-2.2-s2v") {
        // Voice plus the 0.4 s breath is 4.95 s, past Wan's 4.813 s run: the breath is shortened, and the card says so.
        assert.equal(card.durationSeconds, 4.813);
        assert.equal((card.spec as { durationSeconds: number }).durationSeconds, 4.813);
        assert.ok(card.estimate.note!.includes(`The voice lasts ${voiceSeconds.toFixed(2)} s; the pause after it is shortened to ${(4.813 - voiceSeconds).toFixed(2)} s so the clip is one run (4.81 s).`), card.estimate.note);
      } else {
        // On LTX the voice and its breath already fit one run of 5.04 s: nothing changes, and the card says nothing about it.
        assert.equal(card.durationSeconds, Math.round((voiceSeconds + 0.4) * 100) / 100);
        assert.doesNotMatch(card.estimate.note ?? "", /pause after it/);
      }
      const before = s.comfy.sent.length;
      const [clipId] = await s.submit(card);
      assert.equal(s.comfy.sent.length - before, 1, "one run");
      assert.equal(s.store.chains.listByProject(s.project.id).length, 0, "no chain");
      const [sent] = s.comfy.sent.slice(-1);
      const frames = Number(s.comfy.slot(sent, "length"));
      assert.ok(frames <= max && frames / fps >= voiceSeconds, `${frames} frames cover the ${voiceSeconds} s voice`);
      const audioSlot = Object.entries(s.video.sidecar.slots).find(([, binding]) => one(binding).kind === "audio")![0];
      assert.deepEqual(s.comfy.slot(sent, audioSlot), { upload: resolveMediaPath(s.store.dataDir, voice.relativePath) }, "the whole voice is sent");
      const clip = s.store.assets.getRequired(clipId);
      t.diagnostic(`${recipeId}: a ${voiceSeconds} s voice in a 5 s beat is one run of ${frames} frames (${clip.video!.durationSeconds} s), the card at ${card.durationSeconds} s`);
    }
  });

  test("an Ad's talking beat in speech mode at 4.5 s, 5.2 s, and 12 s of voice, on both recipes", async (t) => {
    const rows: string[] = [];
    for (const recipeId of ["wan-2.2-s2v", "ltx-2.5-a2v"]) {
      for (const [beatSeconds, bursts, gaps, runs] of [
        [5, [2.0, 2.1], [0.4], 1],
        [5, [2.4, 2.4], [0.4], 2],
        [12, [3.6, 3.5, 3.5], [0.7, 0.7], 3],
      ] as [number, number[], number[], number][]) {
        const s = await studio(recipeId);
        const voice = await speechBeat(s, beatSeconds, bursts, gaps);
        const card = await s.ok("generate_clip", { contentId: s.contentId, beatIndex: 1, mode: "speech", recipeId });
        const segments = Number(/Chained recording: (\d+) segments/.exec(card.estimate.note ?? "")?.[1] ?? 1);
        rows.push(`${recipeId}, ${voice.audio!.durationSeconds} s voice in a ${beatSeconds} s beat: ${card.durationSeconds} s, ${segments} run${segments === 1 ? "" : "s"}`);
        assert.equal(segments, runs, rows.at(-1));
        assert.ok(card.durationSeconds! >= voice.audio!.durationSeconds, "the voice is never cut");
      }
    }
    t.diagnostic(rows.join("; "));
  });
});
