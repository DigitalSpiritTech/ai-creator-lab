/**
 * Fish Audio transcription on Comfy Cloud (B32), offline. The workflow executor runs the real
 * `fish-audio-transcribe-2-pro` graph against a fake Cloud client that answers with a handwritten
 * fixture in Fish's real output shape: SaveText's plain text (with punctuation) and `segments_json`,
 * a bare JSON array of `{ text, start, end }`, one entry per word, without punctuation. The words
 * are invented for the example persona's four-beat script (tests/support/cutaway-fixtures.ts), with
 * two words misheard on purpose ("cupholder", "new" for "noon"); nothing comes from a real run.
 *
 * Asserted on what the fake Cloud receives (the planned graph, the uploaded recording, the submit
 * options), not only on the proposal. The key is a placeholder and the network is blocked.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, mock, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { ComfyError, IdempotencyKeyReuse, NotFound, QueueFull } from "@comfyorg/sdk";
import { type Backend, BackendSchema, RecipeSchema, type WorkflowRecipe, WorkflowGraphSchema, placeRecipe, placementNote, recipeStatusOn } from "@creator-lab/core/catalog";
import { addTakeCandidates } from "@creator-lab/core/domain/content";
import type { GenerationProposal, Job } from "@creator-lab/core/domain/job";
import { alignBeats, parseTranscript } from "@creator-lab/core/domain/transcript";
import { createExecutors, legacyPartnerKey } from "@creator-lab/executors";
import { ffmpegPath, ffprobePath } from "@creator-lab/executors/media";
import { transcriptFromWorkflow } from "@creator-lab/executors/transcript-output";
import { type CloudJobHandle, type WorkflowClient, WorkflowExecutor, type WorkflowHandle, type WorkflowTarget, planWorkflow, scaleByMinutes, withoutSecret } from "@creator-lab/executors/workflow";
import { defaultRecipes } from "@creator-lab/recipes/defaults";
import { adapterRecipes } from "@creator-lab/recipes/router-adapters";
import { FISH_TRANSCRIBE_ID } from "@creator-lab/recipes/transcription";
import { addBackend, listBackends, updateBackend } from "@/server/catalog/backends";
import { writeSecrets } from "@/server/secrets";
import { DATABASE_FILE } from "@/server/store";
import { type ToolContext, callTool, createGenerationContext } from "@/server/tools";
import { importClip } from "./support/assembly-fixtures";
import { CUTAWAY_BEATS } from "./support/cutaway-fixtures";
import { clock, seedProject, tempStore } from "./support/domain-fixtures";
import { MemoryJobStore, admitJob } from "./support/memory-job-store";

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
const WORDS = readFileSync(new URL("./fixtures/transcripts/fish-ridgeline-take.words.json", import.meta.url), "utf8");
const TEXT = readFileSync(new URL("./fixtures/transcripts/fish-ridgeline-take.txt", import.meta.url), "utf8");
const VOCABULARY = CUTAWAY_BEATS.map((beat) => beat.spokenLine).join(" ");
const TAKE_SECONDS = 8;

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

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "acl-fish-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** An H.264 take with an AAC sound track, as the app keeps an approved recording; relative to `root`. */
async function takeFile(root: string, seconds = TAKE_SECONDS, audio = true): Promise<string> {
  const relative = `media/take-${randomUUID()}.mp4`;
  const path = join(root, relative);
  await mkdir(dirname(path), { recursive: true });
  const sound = audio ? ["-f", "lavfi", "-i", `sine=frequency=220:sample_rate=48000:duration=${seconds}`, "-c:a", "aac"] : ["-an"];
  await run(ffmpegPath(), ["-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", `testsrc=size=90x160:rate=24:duration=${seconds}`, ...sound, "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-t", String(seconds), path]);
  return relative;
}

async function streamsOf(path: string): Promise<{ codec_type: string; codec_name: string; channels?: number; sample_rate?: string; duration?: string }[]> {
  const { stdout } = await run(ffprobePath(), ["-v", "error", "-show_streams", "-of", "json", path]);
  return (JSON.parse(stdout) as { streams: { codec_type: string; codec_name: string; channels?: number; sample_rate?: string; duration?: string }[] }).streams;
}

type Graph = Record<string, { class_type: string; inputs: Record<string, unknown> }>;

interface FakeOptions {
  /** The word list Cloud answers with on node 4; undefined means no such output. */
  words?: string;
  /** The plain text on node 3; null means no such output. */
  text?: string | null;
  /** Downloads that fail before one succeeds. */
  failDownloads?: number;
  /** Errors thrown by successive submits. */
  submitErrors?: unknown[];
  /** Thrown by `jobs.get`. */
  getError?: unknown;
  status?: string;
  error?: unknown;
}

/** Comfy Cloud as the SDK presents it, answering with the fixture's two SaveText outputs. */
class FakeCloud implements WorkflowClient {
  submits: { graph: Graph; options: { idempotencyKey: string; apiKey?: string } }[] = [];
  /** Copies of the files handed to `assets.fromFile`, taken at once (the executor deletes its scratch copy). */
  uploads: string[] = [];

  constructor(
    private readonly dir: string,
    readonly options: FakeOptions = { words: WORDS, text: TEXT },
  ) {}

  workflows = {
    fromJson: (graph: Record<string, unknown>): WorkflowHandle => ({
      json: graph,
      setInput(node: string, field: string, value: unknown) {
        (graph[node] as { inputs: Record<string, unknown> }).inputs[field] = value;
      },
    }),
  };

  assets = {
    fromFile: (path: string) => {
      const copy = join(this.dir, `upload-${this.uploads.length}${extname(path)}`);
      copyFileSync(path, copy);
      this.uploads.push(copy);
      return { asset: path.split("/").at(-1) };
    },
  };

  async submit(workflow: WorkflowHandle, options: { idempotencyKey: string; apiKey?: string }): Promise<CloudJobHandle> {
    this.submits.push({ graph: structuredClone(workflow.json) as Graph, options: { ...options } });
    const error = this.options.submitErrors?.shift();
    if (error) throw error;
    return this.handle("queued");
  }

  jobs = {
    get: async (): Promise<CloudJobHandle> => {
      if (this.options.getError) throw this.options.getError;
      return this.handle(this.options.status ?? "succeeded");
    },
  };

  private output(content: string, type: string) {
    return {
      type: "text",
      contentType: type,
      toFile: async (path: string) => {
        if ((this.options.failDownloads ?? 0) > 0) {
          this.options.failDownloads! -= 1;
          throw new Error("connection reset while downloading");
        }
        await writeFile(path, content);
        return path;
      },
    };
  }

  private handle(status: string): CloudJobHandle {
    return {
      id: "cloud-job-1",
      status,
      error: this.options.error ?? null,
      queuePosition: null,
      metrics: { execution_ms: 9000, queue_ms: 1200 },
      getOutputs: (node: string) => {
        if (status !== "succeeded") return [];
        if (node === "4" && this.options.words !== undefined) return [this.output(this.options.words, "application/json")];
        if (node === "3" && this.options.text !== null && this.options.text !== undefined) return [this.output(this.options.text, "text/plain")];
        return [];
      },
      cancel: async () => undefined,
    };
  }
}

async function fishRecipe(backendId?: string): Promise<WorkflowRecipe> {
  const recipe = (await defaultRecipes(workflowsDir)).find((entry) => entry.id === FISH_TRANSCRIBE_ID);
  assert.ok(recipe && recipe.kind === "workflow", "the Fish recipe is in the catalog");
  return backendId ? { ...recipe, backendId } : recipe;
}

function cloudTarget(client: WorkflowClient, partnerKey: string | undefined = KEY): WorkflowTarget {
  return { client, label: "Comfy Cloud", freeFor: () => false, ...(partnerKey ? { partnerKey: () => partnerKey } : {}) };
}

/** One transcription job on a workflow executor whose targets are given by backend id. */
async function transcription(targets: Record<string, WorkflowTarget>, options: { backendId?: string; client?: WorkflowClient; partnerKey?: () => string | undefined; audio?: boolean } = { backendId: "cloud" }) {
  const root = await tempDir();
  const jobs = new MemoryJobStore();
  const executor = new WorkflowExecutor({ jobs, mediaRoot: root, workflowsDir, targets: (id) => targets[id], client: options.client, partnerKey: options.partnerKey });
  const take = await takeFile(root, TAKE_SECONDS, options.audio ?? true);
  const recipe = await fishRecipe(options.backendId);
  const job = admitJob(jobs, { recipe, input: { prompt: VOCABULARY, audio: take }, target: { kind: "take", contentId: randomUUID(), slot: "transcript" } });
  const destination = { root, folder: "media" };
  return { root, jobs, executor, job, recipe, take, destination };
}

function noKeyAnywhere(jobs: MemoryJobStore): void {
  assert.ok(!JSON.stringify(jobs.all()).includes(KEY), "the key is in no job record");
}

describe("the Fish Audio workflow", () => {
  test("the sidecar binds the recording to LoadAudio and declares the partner node, the word list, and the text", async () => {
    const recipe = await fishRecipe();
    const graph = WorkflowGraphSchema.parse(JSON.parse(readFileSync(join(workflowsDir, recipe.file), "utf8")));
    assert.equal(recipe.capability, "speech_to_text");
    assert.equal(recipe.openWeights, false);
    assert.equal(recipe.verified, "2026-12-20", "the logged run in docs/VERIFICATION.md");
    assert.deepEqual(recipe.tags, ["offered"]);
    assert.equal(recipe.ceilingUsd, 0.006, "1.5 times the 0.8 credits a minute listed from January 1, 2027, rounded up, per started minute");
    assert.ok(recipe.costHint.length <= 200, `${recipe.costHint.length} characters`);
    assert.match(recipe.costHint, /0\.08 credits for 17 s/, "the measured run");
    assert.match(recipe.costHint, /1\.26 credits \(0\.006 USD\) a started minute: 1\.5 x the 0\.8/, "the ceiling's arithmetic");
    assert.ok(recipe.ceilingUsd! * 210 >= 0.8 && recipe.ceilingUsd! * 210 >= (0.08 / 16.99) * 60, "above the measured cost and the listed rate after January 1, 2027");
    assert.deepEqual(recipe.sidecar.partnerNodes, ["FishAudioSpeechToText"]);
    assert.deepEqual([recipe.sidecar.outputNode, recipe.sidecar.textNode], ["4", "3"]);
    assert.deepEqual(recipe.sidecar.slots, { recording: { node: "1", input: "audio", kind: "audio" } });
    assert.equal(graph["1"].class_type, "LoadAudio");
    assert.deepEqual(graph["2"], { class_type: "FishAudioSpeechToText", inputs: { audio: ["1", 0], language: "en", precise_timestamps: true, model: "transcribe-2-pro" } });
    // Output 0 is the text, output 2 the word list (`segments_json`), as the December 17 runs read them.
    assert.deepEqual([graph["3"].inputs.text, graph["3"].inputs.format], [["2", 0], "txt"]);
    assert.deepEqual([graph["4"].inputs.text, graph["4"].inputs.format], [["2", 2], "json"]);
    const plan = planWorkflow(recipe, { prompt: VOCABULARY, images: [], audio: "/tmp/take.mp4" }, graph, 0);
    assert.deepEqual(plan.values, {}, "the node takes no prompt, so the vocabulary is not written into the graph");
    assert.deepEqual(plan.audio, { slot: "recording", path: "/tmp/take.mp4" });
    assert.deepEqual(plan.expectation, { media: "transcript" });
    assert.throws(() => planWorkflow(recipe, { prompt: VOCABULARY, images: [] }, graph, 0), /needs the recording to transcribe/);
  });
});

describe("transcription through the workflow executor", () => {
  test("Cloud receives the planned graph, the take's sound as mono FLAC, and the key; the word list becomes a transcript", async () => {
    const cloud = new FakeCloud(await tempDir());
    const { executor, job, jobs, destination, root } = await transcription({ cloud: cloudTarget(cloud) });

    const estimate = await executor.estimate({ requestId: job.requestId, projectId: job.projectId, recipe: job.request.recipe, input: job.request.input });
    assert.deepEqual(estimate.kind === "quoted" && [estimate.usd, estimate.source], [0.006, "hint"], "an 8 s take reserves one started minute");
    assert.equal((await executor.submit(job)).kind, "accepted");
    assert.equal(cloud.submits.length, 1);
    const [sent] = cloud.submits;
    assert.deepEqual(sent.options, { idempotencyKey: job.id, apiKey: KEY }, "the partner key goes with the submission, the job id is the idempotency key");
    assert.ok(!JSON.stringify(sent.graph).includes(KEY), "the key is not in the graph");
    assert.deepEqual(Object.keys(sent.graph).sort(), ["1", "2", "3", "4"]);
    assert.deepEqual(sent.graph["1"], { class_type: "LoadAudio", inputs: { audio: { asset: "recording.flac" } } });
    assert.deepEqual(sent.graph["2"].inputs, { audio: ["1", 0], language: "en", precise_timestamps: true, model: "transcribe-2-pro" });
    assert.equal(cloud.uploads.length, 1);
    const [stream, ...others] = await streamsOf(cloud.uploads[0]);
    assert.deepEqual([others.length, stream.codec_type, stream.codec_name, stream.channels, stream.sample_rate], [0, "audio", "flac", 1, "44100"], "only the sound, never the video");
    assert.ok(Math.abs(Number(stream.duration) - TAKE_SECONDS) < 0.1);

    assert.equal((await executor.poll(job.id)).kind, "ready");
    const retrieved = await executor.retrieve(job.id, destination);
    assert.equal(retrieved.kind, "completed");
    const [file] = retrieved.job.retrieved;
    assert.equal(file.mime, "application/json");
    assert.equal(file.relativePath, `media/${job.id}-0.json`);
    assert.deepEqual([file.width, file.height, file.transcription?.wordCount, file.transcription?.language], [0, 0, 16, null]);
    assert.ok(Math.abs(file.transcription!.durationSeconds - TAKE_SECONDS) < 0.1);
    const bytes = await readFile(join(root, file.relativePath));
    assert.equal(file.sha256, createHash("sha256").update(bytes).digest("hex"));

    const transcript = parseTranscript(JSON.parse(bytes.toString("utf8")));
    assert.equal(transcript.text, TEXT, "the plain text keeps Fish's punctuation");
    assert.deepEqual(transcript.words.slice(0, 4).map((word) => word.text), ["This", "fits", "my", "cupholder"]);
    const { spans, unplaced } = alignBeats(CUTAWAY_BEATS.map((beat, index) => ({ index: index + 1, spokenLine: beat.spokenLine ?? "" })), transcript);
    assert.deepEqual(unplaced, []);
    assert.deepEqual(
      spans.map((span) => [span.beatIndex, span.start, span.end, span.matchedWords, span.totalWords, span.estimated]),
      [
        [1, 0.12, 0.72, 3, 5, false],
        [2, 2.04, 3.61, 4, 5, false],
        [3, 4.08, 5.52, 5, 5, false],
        [4, 6.1, 6.9, 2, 2, false],
      ],
      "words without punctuation, a merged word, and a misheard one still place every beat",
    );
    noKeyAnywhere(jobs);
  });

  test("without the text output the words make the text", async () => {
    const cloud = new FakeCloud(await tempDir(), { words: WORDS, text: null });
    const { executor, job, destination, root } = await transcription({ cloud: cloudTarget(cloud) });
    await executor.submit(job);
    await executor.poll(job.id);
    const retrieved = await executor.retrieve(job.id, destination);
    assert.equal(retrieved.kind, "completed");
    const transcript = parseTranscript(JSON.parse(await readFile(join(root, retrieved.job.retrieved[0].relativePath), "utf8")));
    assert.equal(transcript.text, "This fits my cupholder Warm by new every day Still cold a day later Link below");
  });

  const unusable: [string, FakeOptions, RegExp][] = [
    ["an empty word list with text", { words: "[]", text: TEXT }, /returned text but no word timestamps/],
    ["an empty word list and no text", { words: "[]\n", text: "" }, /found no words in the recording/],
    ["sentence timestamps", { words: JSON.stringify([{ text: "This fits my cupholder", start: 0.12, end: 1.46 }]), text: TEXT }, /sentence timestamps, not word timestamps/],
    ["words without times", { words: JSON.stringify([{ text: "This" }, { text: "fits" }]), text: TEXT }, /no word timestamps/],
    ["a word list that is not JSON", { words: "This fits my cupholder", text: TEXT }, /not JSON/],
    ["an object with text and no words", { words: JSON.stringify({ text: "This fits my cup holder." }), text: TEXT }, /no word timestamps/],
  ];
  for (const [name, options, message] of unusable) {
    test(`${name} fails the job for good, keeping nothing`, async () => {
      const cloud = new FakeCloud(await tempDir(), options);
      const { executor, job, jobs, destination, root } = await transcription({ cloud: cloudTarget(cloud) });
      await executor.submit(job);
      await executor.poll(job.id);
      const retrieved = await executor.retrieve(job.id, destination);
      assert.equal(retrieved.kind, "failed");
      assert.ok(retrieved.kind === "failed" && retrieved.error);
      assert.match(retrieved.error.message, message);
      assert.equal(retrieved.error.retryable, false);
      assert.equal(retrieved.error.providerCode, "unusable_transcript");
      assert.equal(jobs.get(job.id)?.status, "failed");
      assert.deepEqual((await readdir(join(root, "media"))).filter((name) => name.endsWith(".json")), [], "no transcript file is kept");
    });
  }

  test("a job that finished without its word list fails, not retried", async () => {
    const cloud = new FakeCloud(await tempDir(), { text: TEXT });
    const { executor, job, destination } = await transcription({ cloud: cloudTarget(cloud) });
    await executor.submit(job);
    await executor.poll(job.id);
    const retrieved = await executor.retrieve(job.id, destination);
    assert.ok(retrieved.kind === "failed" && retrieved.error && !retrieved.error.retryable && /without an output on node 4/.test(retrieved.error.message));
  });

  test("a download that does not finish is retried, then collected", async () => {
    const cloud = new FakeCloud(await tempDir(), { words: WORDS, text: TEXT, failDownloads: 1 });
    const { executor, job, jobs, destination } = await transcription({ cloud: cloudTarget(cloud) });
    await executor.submit(job);
    await executor.poll(job.id);
    const first = await executor.retrieve(job.id, destination);
    assert.equal(first.kind, "retry");
    assert.ok(first.kind === "retry" && first.error.retryable && /did not finish/.test(first.error.message));
    assert.equal(jobs.get(job.id)?.status, "retrieving");
    const second = await executor.retrieve(job.id, destination);
    assert.equal(second.kind, "completed");
    assert.equal(cloud.submits.length, 1, "collecting again never resubmits");
  });

  test("outputs Comfy no longer keeps fail with the reason", async () => {
    const cloud = new FakeCloud(await tempDir());
    const { executor, job, destination } = await transcription({ cloud: cloudTarget(cloud) });
    await executor.submit(job);
    await executor.poll(job.id);
    cloud.options.getError = new NotFound("job not found", { code: "not_found", httpStatus: 404 });
    const retrieved = await executor.retrieve(job.id, destination);
    assert.ok(retrieved.kind === "failed" && retrieved.error?.providerCode === "expired" && /expire/.test(retrieved.error.message));
  });

  test("an uncertain submission is checked under the same key, with the partner key again, before anything new is sent", async () => {
    const cloud = new FakeCloud(await tempDir(), { words: WORDS, text: TEXT, submitErrors: [new Error("socket hang up")] });
    const { executor, job, jobs, destination } = await transcription({ cloud: cloudTarget(cloud) });
    const submitted = await executor.submit(job);
    assert.equal(submitted.kind, "uncertain");
    assert.equal(jobs.get(job.id)?.providerRef, null);
    // The next poll resends under the job id: Cloud never runs one key twice.
    assert.equal((await executor.poll(job.id)).kind, "pending");
    assert.deepEqual(cloud.submits.map((entry) => entry.options), [
      { idempotencyKey: job.id, apiKey: KEY },
      { idempotencyKey: job.id, apiKey: KEY },
    ]);
    assert.deepEqual(cloud.submits[0].graph, cloud.submits[1].graph, "the same graph both times");
    assert.equal((await executor.poll(job.id)).kind, "ready");
    assert.equal((await executor.retrieve(job.id, destination)).kind, "completed");
    noKeyAnywhere(jobs);
  });

  test("a resend Cloud already has stays uncertain and is not counted as a new job", async () => {
    const reuse = new IdempotencyKeyReuse("Idempotency key reused", { code: "idempotency_key_reuse", httpStatus: 422 });
    const cloud = new FakeCloud(await tempDir(), { words: WORDS, text: TEXT, submitErrors: [new Error("socket hang up"), reuse] });
    const { executor, job, jobs } = await transcription({ cloud: cloudTarget(cloud) });
    await executor.submit(job);
    assert.equal((await executor.poll(job.id)).kind, "uncertain");
    assert.match(jobs.get(job.id)?.notice ?? "", /already received this submission/);
  });

  test("a full queue fails as retryable, and a refusal that echoes the key keeps it out of the record", async () => {
    const queue = new FakeCloud(await tempDir(), { words: WORDS, text: TEXT, submitErrors: [new QueueFull("queue full", { code: "queue_full", httpStatus: 429, retryAfter: 5 })] });
    const first = await transcription({ cloud: cloudTarget(queue) });
    const busy = await first.executor.submit(first.job);
    assert.ok(busy.kind === "failed" && busy.error.retryable && /queue is full/.test(busy.error.message));

    const echo = new ComfyError(`Invalid extra_data: api_key_comfy_org ${KEY} is not allowed here`, { code: "bad_request", httpStatus: 400 });
    const refusing = new FakeCloud(await tempDir(), { words: WORDS, text: TEXT, submitErrors: [echo] });
    const second = await transcription({ cloud: cloudTarget(refusing) });
    const refused = await second.executor.submit(second.job);
    assert.equal(refused.kind, "failed");
    assert.ok(refused.kind === "failed" && refused.error.message.includes("[redacted]") && !refused.error.message.includes(KEY));
    noKeyAnywhere(second.jobs);

    const failing = new FakeCloud(await tempDir(), { words: WORDS, text: TEXT, status: "failed", error: { message: `node error with ${KEY}`, class_type: "FishAudioSpeechToText", node_id: "2" } });
    const third = await transcription({ cloud: cloudTarget(failing) });
    await third.executor.submit(third.job);
    const polled = await third.executor.poll(third.job.id);
    assert.ok(polled.kind === "failed" && /FishAudioSpeechToText \(node 2\)/.test(polled.error?.message ?? "") && !polled.error?.message.includes(KEY));
    noKeyAnywhere(third.jobs);
    assert.equal(withoutSecret("short", "abc"), "short", "a short value is never treated as a secret");
  });

  test("a take with no sound is refused before anything is sent", async () => {
    const cloud = new FakeCloud(await tempDir());
    const { executor, job } = await transcription({ cloud: cloudTarget(cloud) }, { backendId: "cloud", audio: false });
    const estimate = await executor.estimate({ requestId: job.requestId, projectId: job.projectId, recipe: job.request.recipe, input: job.request.input });
    assert.ok(estimate.kind === "rejected" && /no sound/.test(estimate.error.message));
    const submitted = await executor.submit(job);
    assert.ok(submitted.kind === "failed" && /sound could not be read/.test(submitted.error.message));
    assert.equal(cloud.submits.length, 0);
  });
});

describe("partner nodes run on Comfy Cloud only", () => {
  test("a run bound to a self-hosted ComfyUI, or the COMFY_BASE_URL client off Cloud, is refused with nothing sent", async () => {
    const local = new FakeCloud(await tempDir());
    const selfHosted: WorkflowTarget = { client: local, label: "Studio PC", freeFor: () => true };
    const bound = await transcription({ local: selfHosted }, { backendId: "local" });
    const estimate = await bound.executor.estimate({ requestId: bound.job.requestId, projectId: bound.job.projectId, recipe: bound.job.request.recipe, input: bound.job.request.input });
    assert.ok(estimate.kind === "rejected" && /uses partner node FishAudioSpeechToText, so it runs on Comfy Cloud only/.test(estimate.error.message), "never estimated as free on a self-hosted ComfyUI");
    const submitted = await bound.executor.submit(bound.job);
    assert.ok(submitted.kind === "failed" && !submitted.error.retryable);
    assert.equal(local.submits.length, 0);
    assert.equal(bound.jobs.get(bound.job.id)?.status, "failed");

    const proxy = new FakeCloud(await tempDir());
    const legacy = await transcription({}, { client: proxy });
    assert.equal((await legacy.executor.submit(legacy.job)).kind, "failed");
    assert.equal(proxy.submits.length, 0);

    const legacyCloud = new FakeCloud(await tempDir());
    const onCloud = await transcription({}, { client: legacyCloud, partnerKey: () => KEY });
    assert.equal((await onCloud.executor.submit(onCloud.job)).kind, "accepted");
    assert.equal(legacyCloud.submits[0].options.apiKey, KEY);
  });

  test("an open-weights graph never carries the key, even on Cloud", async () => {
    const root = await tempDir();
    const cloud = new FakeCloud(root);
    const jobs = new MemoryJobStore();
    const executor = new WorkflowExecutor({ jobs, mediaRoot: root, workflowsDir, targets: (id) => (id === "cloud" ? cloudTarget(cloud) : undefined) });
    const recipe = (await defaultRecipes(workflowsDir)).find((entry) => entry.id === "chatterbox-turbo-tts");
    assert.ok(recipe);
    const sample = join(root, "voice.flac");
    await run(ffmpegPath(), ["-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=44100:duration=6", sample]);
    const job = admitJob(jobs, { recipe: { ...recipe, backendId: "cloud" } as typeof recipe, input: { prompt: "And it fits the cup holder.", audio: sample } });
    assert.equal((await executor.submit(job)).kind, "accepted");
    assert.deepEqual(cloud.submits[0].options, { idempotencyKey: job.id });
  });

  test("the executor factory gives the partner key to the Comfy Cloud target only", async () => {
    const now = Date.now();
    const backend = (fields: Partial<Backend> & Pick<Backend, "id" | "kind" | "label" | "baseUrl">): Backend => BackendSchema.parse({ builtIn: false, createdAt: now, updatedAt: now, ...fields });
    const backends = [
      backend({ id: "cloud", kind: "cloud", label: "Comfy Cloud", baseUrl: "https://cloud.comfy.org", builtIn: true }),
      backend({ id: "local", kind: "comfyui", label: "Studio PC", baseUrl: "http://127.0.0.1:8189" }),
      backend({ id: "hosted", kind: "deployment", label: "My deployment", baseUrl: "https://ridgeline.run.comfy.app" }),
    ];
    const root = await tempDir();
    const clients = new Map<string, FakeCloud>();
    const built: [string, string | null, string | undefined][] = [];
    const jobs = new MemoryJobStore();
    const executors = createExecutors({
      jobs,
      mediaRoot: root,
      apiKey: KEY,
      workflowsDir,
      backends: () => backends,
      clientFor: (baseUrl, apiKey, entry) => {
        built.push([entry.id, baseUrl, apiKey]);
        const client = new FakeCloud(root);
        clients.set(entry.id, client);
        return client;
      },
    });
    const take = await takeFile(root);
    for (const id of ["cloud", "local", "hosted"]) {
      const job = admitJob(jobs, { recipe: await fishRecipe(id), input: { prompt: VOCABULARY, audio: take }, target: { kind: "take", contentId: randomUUID(), slot: "transcript" } });
      const outcome = await executors.workflow!.submit(job);
      assert.equal(outcome.kind, id === "cloud" ? "accepted" : "failed", id);
    }
    assert.deepEqual(built, [
      ["cloud", null, KEY],
      ["local", "http://127.0.0.1:8189", undefined],
      ["hosted", "https://ridgeline.run.comfy.app", KEY],
    ], "the constructor key follows B26: Cloud and Comfy-hosted deployments, never a self-hosted ComfyUI");
    assert.deepEqual([...clients.entries()].map(([id, client]) => [id, client.submits.map((entry) => entry.options.apiKey)]), [
      ["cloud", [KEY]],
      ["local", []],
      ["hosted", []],
    ], "the partner key goes to Comfy Cloud and to nothing else");
    noKeyAnywhere(jobs);

    assert.equal(legacyPartnerKey(KEY, {})?.(), KEY);
    assert.equal(legacyPartnerKey(KEY, { COMFY_BASE_URL: "https://cloud.comfy.org/" })?.(), KEY);
    assert.equal(legacyPartnerKey(KEY, { COMFY_BASE_URL: "http://127.0.0.1:8189" }), undefined);
    assert.equal(legacyPartnerKey(KEY, { COMFY_BASE_URL: "https://ridgeline.run.comfy.app" }), undefined);
    assert.equal(legacyPartnerKey(undefined, {}), undefined);
  });

  test("placement keeps a partner-node workflow off every backend but Cloud, probed or not", async () => {
    const recipe = await fishRecipe();
    const now = Date.now();
    const cloud = BackendSchema.parse({ id: "cloud", kind: "cloud", label: "Comfy Cloud", baseUrl: "https://cloud.comfy.org", builtIn: true, createdAt: now, updatedAt: now });
    const local = BackendSchema.parse({ id: "b-local", kind: "comfyui", label: "Studio PC", baseUrl: "http://127.0.0.1:8189", default: true, createdAt: now, updatedAt: now });
    const probed = { ...local, lastProbe: { at: now, ok: true, nodeClasses: 900, checked: [recipe.id], missing: {} } };
    const routing = { backends: [cloud, local], hasComfyKey: true };

    assert.deepEqual(recipeStatusOn(recipe, local), { status: "unavailable", nodes: [], models: [], partnerNodes: ["FishAudioSpeechToText"] }, "unprobed");
    assert.equal(recipeStatusOn(recipe, probed).status, "unavailable", "a probe that found every node changes nothing");
    assert.deepEqual(recipeStatusOn(recipe, cloud), { status: "verified", date: "2026-12-20" }, "the catalog's verified date is a run on Comfy Cloud");
    const placed = placeRecipe(recipe, routing);
    assert.ok(placed.ok && placed.backend?.id === "cloud");
    assert.match(placementNote(placed), /Runs on Comfy Cloud because Studio PC cannot run it \(uses partner node FishAudioSpeechToText, which bills the Comfy account signed in there\)/);
    const pinned = placeRecipe(recipe, routing, "b-local");
    assert.ok(!pinned.ok && /uses partner node FishAudioSpeechToText/.test(pinned.reason));
    const keyless = placeRecipe(recipe, { ...routing, hasComfyKey: false });
    assert.ok(!keyless.ok && /needs a Comfy API key/.test(keyless.reason));
    const zImage = (await defaultRecipes(workflowsDir)).find((entry) => entry.id === "z-image-turbo-t2i")!;
    const open = placeRecipe(zImage, routing);
    assert.ok(open.ok && open.backend?.id === "b-local", "open-weights graphs still run on the self-hosted default");
  });
});

describe("the transcript from Fish's word list", () => {
  test("apostrophes, digits, and missing punctuation still align a line word for word", () => {
    const words = JSON.stringify(["Honestly", "it's", "still", "cold", "after", "24", "hours"].map((text, index) => ({ text, start: 0.2 + index * 0.4, end: 0.5 + index * 0.4 })));
    const transcript = transcriptFromWorkflow(words, "Honestly, it's still cold after 24 hours.", 3.5);
    assert.equal(transcript.text, "Honestly, it's still cold after 24 hours.");
    const { spans } = alignBeats([{ index: 1, spokenLine: "Honestly, it's still cold after 24 hours." }], transcript);
    assert.deepEqual(spans.map((span) => [span.matchedWords, span.totalWords, span.estimated]), [[7, 7, false]]);
  });

  test("the ceiling is reserved once for every started minute of the recording", () => {
    assert.deepEqual([8, 60, 60.4, 61, 600].map((seconds) => scaleByMinutes(0.006, seconds)), [0.006, 0.006, 0.012, 0.012, 0.06]);
  });

  test("times are held inside the recording and words put in time order", () => {
    const words = JSON.stringify([{ text: "below", start: 2.1, end: 2.62 }, { text: "Link", start: 1.7, end: 2.1 }]);
    const transcript = transcriptFromWorkflow(words, undefined, 2.5);
    assert.deepEqual(transcript.words.map((word) => [word.text, word.start, word.end]), [["Link", 1.7, 2.1], ["below", 2.1, 2.5]]);
  });

  test("a word list already in a shape parseTranscript reads goes through as it is", () => {
    const whisper = JSON.parse(readFileSync(new URL("./fixtures/transcripts/ridgeline-take.json", import.meta.url), "utf8"));
    const transcript = transcriptFromWorkflow(JSON.stringify(whisper), undefined, TAKE_SECONDS);
    assert.ok(transcript.words.length > 0);
  });
});

describe("transcribe_take on a studio with Comfy Cloud configured", () => {
  async function studio() {
    const { store, cleanup } = tempStore();
    cleanups.push(cleanup);
    writeSecrets(store.dataDir, { comfyApiKey: KEY });
    const now = clock();
    const cloud = new FakeCloud(await tempDir());
    const built: string[] = [];
    const base = createGenerationContext(store, { workflowsDir });
    const tools: ToolContext = {
      store,
      now,
      newId: randomUUID,
      generation: {
        ...base,
        executors: createExecutors({
          jobs: store.jobs,
          mediaRoot: store.dataDir,
          apiKey: KEY,
          workflowsDir,
          backends: () => listBackends(store),
          clientFor: (_baseUrl, _key, backend) => {
            built.push(backend.kind);
            return cloud;
          },
        }),
        // A flat test cap, injected; GENERATION_ALLOWANCE_USD itself is never set.
        allowanceUsd: () => 5,
        sleep: () => delay(1),
      },
    };
    const project = seedProject(store, now);
    const ok = async <T>(name: string, input: unknown): Promise<T> => {
      const result = await callTool(tools, name, input);
      if (!result.ok) assert.fail(`${name} failed: ${result.failure.code} ${result.failure.message}`);
      return result.output as T;
    };
    const { script } = await ok<{ script: { id: string } }>("save_script", { projectId: project.id, title: "Cup holder", beats: CUTAWAY_BEATS });
    const ad = await ok<{ id: string }>("plan_shots", { projectId: project.id, scriptId: script.id });
    const take = await importClip(store, project.id, { color: "testsrc", width: 180, height: 320, rate: 24, seconds: TAKE_SECONDS, audio: true }, now());
    store.content.update(addTakeCandidates(store.content.getRequired(ad.id), [take.id], now()));
    await ok("approve", { kind: "take", contentId: ad.id, assetId: take.id });
    return { store, tools, cloud, built, ok, ad, take };
  }

  test("proposes Fish on Comfy Cloud, transcribes through the gate, and drafts the edit list from it", async () => {
    const { store, cloud, built, ok, ad, take } = await studio();
    const proposal = await ok<GenerationProposal>("transcribe_take", { contentId: ad.id });
    assert.deepEqual([proposal.recipeId, proposal.backendId, proposal.capability], [FISH_TRANSCRIBE_ID, "cloud", "speech_to_text"]);
    assert.deepEqual(proposal.references, [{ role: "take", assetId: take.id }], "the approved recording, pinned with the role take");
    assert.deepEqual(proposal.estimate.kind === "quoted" && [proposal.estimate.usd, proposal.estimate.credits], [0.006, 1.26]);
    assert.equal(proposal.prompt, VOCABULARY, "the script's lines are kept on the proposal (Fish takes no prompt, so they are not sent)");

    const { results } = await ok<{ results: { outcome: string; assetIds: string[]; message: string | null; job: Job | null }[] }>("submit_proposal", { proposal, wait: true, confirmUnquoted: true });
    assert.equal(results[0].outcome, "completed", results[0].message ?? "");
    assert.equal(cloud.submits.length, 1);
    assert.equal(cloud.submits[0].options.apiKey, KEY);
    assert.deepEqual(cloud.submits[0].graph["1"].inputs, { audio: { asset: "recording.flac" } });
    assert.equal((await streamsOf(cloud.uploads[0]))[0].codec_name, "flac");
    assert.deepEqual([...new Set(built)], ["cloud"], "no client was made for any other backend");

    const asset = store.assets.getRequired(results[0].assetIds[0]);
    assert.deepEqual([asset.kind, asset.mime, asset.transcription?.wordCount], ["transcript", "application/json", 16]);
    const drafted = await ok<{ version: number; estimated: number[]; edl: { windows: { beatIndex: number }[] } }>("save_edl", { contentId: ad.id });
    assert.equal(drafted.version, 1);
    assert.deepEqual(drafted.estimated, [], "every line was heard");
    assert.deepEqual(drafted.edl.windows.map((window) => window.beatIndex), [2, 4], "the two b-roll lines get windows");

    const database = readFileSync(join(store.dataDir, DATABASE_FILE));
    assert.ok(!database.includes(Buffer.from(KEY)), "the key is nowhere in the database");
    assert.ok(!JSON.stringify(store.jobs.listByProject(proposal.projectId)).includes(KEY));
  });

  test("with a self-hosted ComfyUI as the default backend, it still runs on Comfy Cloud and says why", async () => {
    const { store, ok, ad } = await studio();
    const local = addBackend(store, { kind: "comfyui", label: "Studio PC", baseUrl: "http://127.0.0.1:8189" });
    updateBackend(store, local.id, { default: true });
    const proposal = await ok<GenerationProposal>("transcribe_take", { contentId: ad.id });
    assert.equal(proposal.backendId, "cloud");
    assert.match(proposal.estimate.note ?? "", /Runs on Comfy Cloud because Studio PC cannot run it \(uses partner node FishAudioSpeechToText/);
  });
});

/** develop (daa3f33) snapshot hashes, generated from its own catalog and schema before B32. */
const DEVELOP_SNAPSHOTS = JSON.parse(readFileSync(new URL("./fixtures/recipe-snapshots-daa3f33.json", import.meta.url), "utf8")) as Record<string, string>;
const ADAPTER_MODELS = [
  "vertexai/gemini-3-pro-image",
  "vertexai/gemini-nano-banana-pro-3",
  "vertexai/gemini-nano-banana-2.1",
  "openai/gpt-image-1.5",
  "openai/gpt-image-2",
  "openai/gpt-image-2.6-flare",
  "openai/gpt-image-2.6-sunburst",
  "byteplus/dreamina-seedance-2-5-260628",
  "kling/kling-v3-omni",
  "alibaba/wan3.0-i2v",
];

describe("B37: idempotency across builds", () => {
  test("every recipe develop had saves the same snapshot, so its saved jobs and cards resubmit as existing", async () => {
    const starters = await defaultRecipes(workflowsDir, { mocks: true });
    const now = new Map<string, string>();
    for (const [from, list] of [["starter", starters], ["adapter", adapterRecipes(ADAPTER_MODELS)]] as const) {
      for (const recipe of list) now.set(`${from}:${recipe.id}`, createHash("sha256").update(JSON.stringify(RecipeSchema.parse(recipe))).digest("hex").slice(0, 16));
    }
    const changed = Object.entries(DEVELOP_SNAPSHOTS).filter(([key, hash]) => now.get(key) !== hash).map(([key]) => key);
    // B43 gave Wan 2.2 S2V's sidecar the cover rule, on purpose: a Wan S2V card saved before it is a conflict, not "existing".
    // B45 recorded the December 23 run, on purpose: Qwen Image Edit's two cost hints and Z-Image Turbo's 9:16 verified ratio.
    assert.deepEqual(changed.sort(), ["starter:qwen-image-edit-2511-1ref", "starter:qwen-image-edit-2511-2ref", "starter:wan-2.2-s2v", "starter:z-image-turbo-t2i"]);
    assert.deepEqual([...now.keys()].filter((key) => !(key in DEVELOP_SNAPSHOTS)), [`starter:${FISH_TRANSCRIBE_ID}`, "starter:ltx-2.5-a2v", "starter:router-fish-s3-pro"], "the only new recipes: Fish (B32), LTX 2.5 audio to video (B41), and Fish Audio S3 Pro (B35, listed by A40)");
    // The new sidecar keys are optional with no default, so no other snapshot grows them.
    for (const recipe of starters) if (recipe.kind === "workflow" && recipe.id !== FISH_TRANSCRIBE_ID) assert.ok(!("partnerNodes" in recipe.sidecar) && !("textNode" in recipe.sidecar), recipe.id);
  });
});
