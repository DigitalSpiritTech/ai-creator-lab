/**
 * B35: Fish Audio S3 Pro on Router as a text to speech recipe read in a voice chosen by its id. The
 * body against the live schema read December 21, audio bytes committed as an audio output through a
 * fake `comfy.models` port and the real run orchestration, the refusals that come before any
 * request, recovery (an uncertain submission, a restart, expiry), and `recipeVoiceInput`. Real
 * ffmpeg media; no network, no credits.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, mock, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ComfyError, type RunResult } from "@comfyorg/sdk";
import {
  type Recipe,
  RouterRecipeSchema,
  VOICE_ID_SLOT,
  VoiceIdSchema,
  checkAgainstSchema,
  inputVoiceId,
  recipeVoiceInput,
  requestBodySchema,
} from "@creator-lab/core/catalog";
import { ffmpegPath } from "@creator-lab/executors/media";
import { MockExecutor, RouterExecutor } from "@creator-lab/executors";
import { buildRouterBody } from "@creator-lab/executors/router-body";
import { routerAudioExtension, type RouterModelsPort } from "@creator-lab/executors/router";
import { DEFAULT_PURPOSE_RECIPE_IDS, DEFAULT_RECIPE_IDS, MOCK_RECIPES, ROUTER_RECIPES, defaultRecipes } from "@creator-lab/recipes/defaults";
import { FISH_S3_PRO_ID, FISH_S3_PRO_RECIPE, FISH_STOCK_VOICES, HOSTED_VOICE_RECIPES } from "@creator-lab/recipes/voices";
import { type RunDeps, runToCompletion, startGeneration } from "@/server/generation/run";
import { MemoryJobStore, admitJob } from "./support/memory-job-store";
import { clock, seedProject, tempStore } from "./support/domain-fixtures";

const run = promisify(execFile);
const workflowsDir = fileURLToPath(new URL("../packages/recipes/workflows", import.meta.url));
const schemaDocument = JSON.parse(readFileSync(new URL("./fixtures/router/schema-fishaudio__s3-pro.json", import.meta.url), "utf8")).document;
const SARAH = FISH_STOCK_VOICES.find((voice) => voice.label === "Sarah")!.id;
const LINE = "Three things I love about this Ridgeline bottle.";
const recipe = FISH_S3_PRO_RECIPE;

const cleanups: (() => Promise<void> | void)[] = [];

beforeEach(() => {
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
});

async function scratch(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "acl-router-voice-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

/** Audio from an ffmpeg lavfi source, encoded by the file's extension (MP3 at 44.1 kHz, as Fish answers). */
async function audioBytes(name: string, source: string): Promise<Uint8Array> {
  const path = join(await scratch(), name);
  await run(ffmpegPath(), ["-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", source, "-ar", "44100", path]);
  return new Uint8Array(await readFile(path));
}

const speech = () => audioBytes("read.mp3", "sine=frequency=220:sample_rate=44100:duration=2.5");

function binary(data: Uint8Array, extra: Partial<RunResult> = {}): RunResult {
  return { kind: "binary", data, contentType: "audio/mpeg", requestId: "req-fish-1", servingProvider: null, droppedParams: null, replayed: false, creditsUsed: "0.15", ...extra } as RunResult;
}

/** Fake `comfy.models`: records every call and answers from a script. */
function fakeModels(answer: (call: number) => RunResult | Error): RouterModelsPort & { calls: { model: string; body: Record<string, unknown>; key: string }[] } {
  const calls: { model: string; body: Record<string, unknown>; key: string }[] = [];
  return {
    calls,
    async run(model, body, options) {
      calls.push({ model, body, key: options!.idempotencyKey! });
      const result = answer(calls.length);
      if (result instanceof Error) throw result;
      return result;
    },
  };
}

const withVoice = (id: string = SARAH) => ({ prompt: LINE, slots: { [VOICE_ID_SLOT]: id } });

test("the body carries the line and the voice id, is the B40 body, and fits the recorded schema", () => {
  const body = buildRouterBody(recipe, { images: [], ...withVoice() }, []);
  assert.deepEqual(body, {
    format: "mp3",
    mp3_bitrate: 192,
    sample_rate: 44100,
    normalize: true,
    latency: "normal",
    temperature: 0.7,
    top_p: 0.7,
    prosody: { speed: 1, volume: 0 },
    text: LINE,
    reference_id: SARAH,
  });
  assert.deepEqual(checkAgainstSchema(body, requestBodySchema(schemaDocument)!, schemaDocument), []);
  // Other slots and the beat's length are not sent: Fish takes the text and the voice, nothing else.
  const extra = buildRouterBody(recipe, { images: [], prompt: LINE, durationSeconds: 4, slots: { voiceId: ` ${SARAH} `, refText: "ignored" } }, []);
  assert.deepEqual(extra, body);
});

test("the recipe: text to speech, Fish Audio, verified December 22, 2026, mp3 output as bytes, a fixed 0.02 USD ceiling", () => {
  assert.equal(recipe.id, FISH_S3_PRO_ID);
  assert.equal(recipe.id, "router-fish-s3-pro");
  assert.equal(recipe.capability, "text_to_speech");
  assert.equal(recipe.provider, "fishaudio");
  assert.equal(recipe.model, "fishaudio/s3-pro");
  // The first logged run through the app (docs/VERIFICATION.md, 2026-12-22 13:01): two reads in Sarah.
  assert.equal(recipe.verified, "2026-12-22");
  assert.equal(recipe.verifiedAspectRatios, undefined, "no picture, so no ratio is recorded");
  assert.ok(recipe.costHint.length <= 200, `${recipe.costHint.length} characters`);
  assert.match(recipe.costHint, /^0\.47 credits for an 11 s four-line read through the app \(December 22, 2026\)/, "what the run cost");
  assert.match(recipe.costHint, /Reserves 0\.02 USD \(4\.2 credits\), 1\.5 times a 60 s read\.$/, "the ceiling, unchanged");
  assert.doesNotMatch(`${recipe.costHint} ${recipe.notes}`, /not (yet )?(verified|run|measured)|unverified/i);
  assert.equal(recipe.openWeights, false);
  assert.equal(recipe.fieldMap.output, "binary");
  assert.equal(recipe.ceilingUsd, 0.02);
  assert.equal(recipe.defaults.durationSeconds, undefined, "the ceiling does not scale with the beat's length");
  assert.deepEqual(HOSTED_VOICE_RECIPES, [recipe]);
  assert.deepEqual(RouterRecipeSchema.parse(JSON.parse(JSON.stringify(recipe))), recipe, "the snapshot a job saves parses back the same");
});

test("the stock voices are Sarah and Adrian with the Fish ids this repository has run", () => {
  assert.deepEqual(
    FISH_STOCK_VOICES.map((voice) => ({ ...voice })),
    [
      { provider: "fishaudio", id: "933563129e564b19a115bedd57b7406a", label: "Sarah" },
      { provider: "fishaudio", id: "bf322df2096a46f18c579d0baa36f41d", label: "Adrian" },
    ],
  );
  for (const voice of FISH_STOCK_VOICES) assert.ok(VoiceIdSchema.safeParse(voice.id).success, voice.label);
  const spike = readFileSync(new URL("../apps/creator/scripts/spike/compare-plan.ts", import.meta.url), "utf8");
  for (const voice of FISH_STOCK_VOICES) assert.ok(spike.includes(voice.id), `${voice.label}'s id is the one the comparison ran`);
});

test("it is no text to speech starter default, and listed in the starter catalog since A40, once beside the cloning recipes", async () => {
  const starter = DEFAULT_RECIPE_IDS.text_to_speech!;
  assert.deepEqual([starter.primary, ...(starter.siblings ?? []), starter.hosted].filter(Boolean), ["chatterbox-turbo-tts", "qwen3-tts-voice-clone"]);
  assert.ok(!Object.values(DEFAULT_PURPOSE_RECIPE_IDS).includes(FISH_S3_PRO_ID));
  assert.equal(ROUTER_RECIPES.filter((entry) => entry.id === FISH_S3_PRO_ID).length, 1);
  assert.equal((await defaultRecipes(workflowsDir, { mocks: true })).filter((entry) => entry.id === FISH_S3_PRO_ID).length, 1);
});

test("a run without a voice id is refused in plain words before any request, by estimate, submit, and the gate", async () => {
  const quotes: unknown[] = [];
  const models = fakeModels(() => new Error("no request may be made"));
  const jobs = new MemoryJobStore();
  const executor = new RouterExecutor({
    jobs,
    models,
    quote: async (_model, body) => {
      quotes.push(body);
      return { kind: "unquoted", ceilingUsd: null, note: "" };
    },
  });
  for (const input of [{ prompt: LINE }, { prompt: LINE, slots: { voiceId: "   " } }, { prompt: LINE, slots: { voiceId: 42 } }]) {
    const estimate = await executor.estimate({ requestId: randomUUID(), projectId: randomUUID(), recipe, input: { images: [], ...input } });
    assert.equal(estimate.kind, "rejected");
    assert.match(estimate.kind === "rejected" ? estimate.error.message : "", /^Fish Audio S3 Pro voice on Comfy Router needs a voice to read in, and none was chosen\. Choose a voice for the character/);
    assert.equal(estimate.kind === "rejected" && estimate.error.code, "invalid");
  }
  const sample = await executor.estimate({ requestId: randomUUID(), projectId: randomUUID(), recipe, input: { images: [], audio: "voice/sample.flac", ...withVoice() } });
  assert.match(sample.kind === "rejected" ? sample.error.message : "", /does not take a voice sample/);
  const malformed = await executor.estimate({ requestId: randomUUID(), projectId: randomUUID(), recipe, input: { images: [], ...withVoice("../not an id") } });
  assert.match(malformed.kind === "rejected" ? malformed.error.message : "", /needs a voice id of letters, digits, dashes, and underscores/);

  const submitted = await executor.submit(admitJob(jobs, { recipe, input: { prompt: LINE } }));
  assert.equal(submitted.kind, "failed");
  assert.equal(submitted.kind === "failed" && submitted.job?.status, "failed");
  assert.match(submitted.kind === "failed" ? submitted.error.message : "", /needs a voice to read in/);
  assert.equal(quotes.length, 0, "no price was asked for");
  assert.equal(models.calls.length, 0, "nothing was sent to Router");

  // Through the app's gate: blocked, no job written.
  const { deps, project, store } = orchestration(models);
  const started = await startGeneration(deps, { requestId: randomUUID(), projectId: project.id, recipe, input: { prompt: LINE, images: [] } }, { confirmUnquoted: true });
  assert.equal(started.kind, "blocked");
  assert.match(started.kind === "blocked" ? started.error.message : "", /needs a voice to read in/);
  assert.equal(store.jobs.listByProject(project.id).length, 0);
  assert.equal(models.calls.length, 0);
});

test("with a voice id, estimate asks for a price with the voice in the body, and falls back to the ceiling", async () => {
  const quotes: Record<string, unknown>[] = [];
  const executor = new RouterExecutor({
    jobs: new MemoryJobStore(),
    models: fakeModels(() => new Error("no run")),
    quote: async (_model, body) => {
      quotes.push(body);
      return { kind: "unquoted", ceilingUsd: null, note: "no pre-flight price" };
    },
  });
  const estimate = await executor.estimate({ requestId: randomUUID(), projectId: randomUUID(), recipe, input: { images: [], ...withVoice() } });
  assert.deepEqual(estimate, { kind: "unquoted", ceilingUsd: 0.02, note: "no pre-flight price" });
  assert.equal(quotes[0].reference_id, SARAH);
  assert.equal(quotes[0].text, LINE);
  const unpriced = new RouterExecutor({ jobs: new MemoryJobStore(), models: fakeModels(() => new Error("no run")) });
  const ceiling = await unpriced.estimate({ requestId: randomUUID(), projectId: randomUUID(), recipe, input: { images: [], durationSeconds: 9, ...withVoice() } });
  assert.equal(ceiling.kind === "unquoted" && ceiling.ceilingUsd, 0.02);
});

test("the audio bytes Router answers with are committed as an MP3 audio output, with the credits header", async () => {
  const directory = await scratch();
  const bytes = await speech();
  const jobs = new MemoryJobStore();
  const models = fakeModels(() => binary(bytes));
  const executor = new RouterExecutor({ jobs, models, schemaFor: async () => schemaDocument });
  const submitted = await executor.submit(admitJob(jobs, { recipe, input: withVoice() }));
  assert.equal(submitted.kind, "accepted");
  const job = submitted.job!;
  assert.equal(job.status, "retrieving");
  assert.equal(job.providerRef, "req-fish-1");
  assert.equal(job.creditsUsed, 0.15);
  assert.equal(models.calls[0].model, "fishaudio/s3-pro");
  assert.equal(models.calls[0].key, job.id);
  assert.equal(models.calls[0].body.reference_id, SARAH);
  assert.equal(models.calls[0].body.text, LINE);
  assert.ok(!("audio" in models.calls[0].body), "no sample is sent");

  const retrieved = await executor.retrieve(job.id, { root: directory, folder: "media" });
  assert.equal(retrieved.kind, "completed");
  const [saved] = jobs.get(job.id)!.retrieved;
  assert.equal(saved.relativePath, `media/${job.id}-0.mp3`);
  assert.equal(saved.mime, "audio/mpeg");
  assert.equal(saved.width, 0);
  assert.equal(saved.audio?.codec, "mp3");
  assert.ok(saved.audio!.durationSeconds > 2.4 && saved.audio!.durationSeconds < 2.7, String(saved.audio!.durationSeconds));
  assert.deepEqual(new Uint8Array(await readFile(join(directory, saved.relativePath))), bytes);
  assert.equal(models.calls.length, 1);
});

test("through the run orchestration: the ceiling is reserved after the no-price confirmation, and the read settles at its credits", async () => {
  const bytes = await speech();
  const calls: string[] = [];
  const models: RouterModelsPort = {
    async run(_model, body, options) {
      calls.push(options!.idempotencyKey!);
      assert.equal(body.reference_id, SARAH);
      if (calls.length === 1) throw new TypeError("fetch failed");
      return binary(bytes, { replayed: true });
    },
  };
  const { deps, project, store } = orchestration(models);
  const request = { requestId: randomUUID(), projectId: project.id, recipe, input: { images: [], ...withVoice() } };
  const unconfirmed = await startGeneration(deps, request);
  assert.equal(unconfirmed.kind, "needs_confirmation");
  assert.equal(unconfirmed.kind === "needs_confirmation" && unconfirmed.reserveUsd, 0.02);
  const started = await startGeneration(deps, request, { confirmUnquoted: true });
  assert.equal(started.kind, "started");
  if (started.kind !== "started") return;
  assert.equal(started.job.reservedUsd, 0.02);
  assert.equal((await started.settled).kind, "uncertain");
  const again = await startGeneration(deps, request, { confirmUnquoted: true });
  assert.equal(again.kind, "existing", "the same request id never admits a second job");

  const done = await runToCompletion(deps, started.job.id);
  assert.equal(done.kind, "completed");
  if (done.kind !== "completed") return;
  assert.deepEqual(calls, [started.job.id, started.job.id], "the lost answer is collected under the same key");
  assert.equal(done.job.creditsUsed, 0.15);
  assert.equal(done.assets.length, 1);
  assert.equal(done.assets[0].kind, "audio");
  assert.equal(done.assets[0].mime, "audio/mpeg");
  assert.equal(store.jobs.listByProject(project.id).length, 1);
});

test("a lost answer is collected again under the same key after a restart, and a download past 24 hours expires", async () => {
  const directory = await scratch();
  const bytes = await speech();
  const jobs = new MemoryJobStore();
  let now = 10_000_000;
  const models = fakeModels((call) => (call === 1 ? new TypeError("fetch failed") : call === 2 ? binary(bytes, { replayed: true }) : new TypeError("fetch failed")));
  const first = new RouterExecutor({ jobs, models, now: () => now });
  const submitted = await first.submit(admitJob(jobs, { recipe, input: withVoice() }, now));
  assert.equal(submitted.kind, "uncertain");
  const job = submitted.job!;
  assert.match(job.notice!, /never charged twice/);
  assert.equal((await first.poll(job.id)).kind, "ready");
  assert.deepEqual(new Set(models.calls.map((call) => call.key)), new Set([job.id]));
  assert.deepEqual(models.calls[0].body, models.calls[1].body);

  // The process restarts before the bytes are saved: the parsed result is gone, the replay fails for now.
  const restarted = new RouterExecutor({ jobs, models, now: () => now });
  const retry = await restarted.retrieve(job.id, { root: directory, folder: "voice" });
  assert.equal(retry.kind, "retry");
  assert.equal(models.calls.length, 3);
  assert.equal(models.calls[2].key, job.id);
  now += 25 * 60 * 60 * 1000;
  const expired = await restarted.retrieve(job.id, { root: directory, folder: "voice" });
  assert.equal(expired.kind, "failed");
  assert.equal(expired.kind === "failed" && expired.error.providerCode, "expired");
  assert.deepEqual(await readdir(directory), [], "nothing partial was left behind");
});

test("a busy Router makes the read wait and resend the same key", async () => {
  const directory = await scratch();
  const bytes = await speech();
  const jobs = new MemoryJobStore();
  const busy = new ComfyError("too many concurrent requests", { code: "rate_limited", httpStatus: 429 });
  const models = fakeModels((call) => (call === 1 ? busy : binary(bytes)));
  const executor = new RouterExecutor({ jobs, models, busyRetryMs: 1 });
  const submitted = await executor.submit(admitJob(jobs, { recipe, input: withVoice() }));
  assert.equal(submitted.kind, "accepted");
  assert.deepEqual(models.calls.map((call) => call.key), [submitted.job!.id, submitted.job!.id]);
  assert.equal((await executor.retrieve(submitted.job!.id, { root: directory, folder: "voice" })).kind, "completed");
});

test("silence, unreadable bytes, and a format the asset pipeline cannot hold fail the job without a file", async () => {
  const directory = await scratch();
  const cases: { bytes: Uint8Array; contentType: string; message: RegExp; code?: string }[] = [
    { bytes: await audioBytes("silence.mp3", "anullsrc=r=44100:cl=mono:d=2"), contentType: "audio/mpeg", message: /only silence/, code: "silent_output" },
    { bytes: new Uint8Array(Buffer.from("OggS\0\x02 not mp3 at all")), contentType: "audio/ogg", message: /not MP3, WAV, or FLAC/, code: "unexpected_response" },
  ];
  for (const entry of cases) {
    const jobs = new MemoryJobStore();
    const executor = new RouterExecutor({ jobs, models: fakeModels(() => binary(entry.bytes, { contentType: entry.contentType })) });
    const submitted = await executor.submit(admitJob(jobs, { recipe, input: withVoice() }));
    const retrieved = await executor.retrieve(submitted.job!.id, { root: directory, folder: "voice" });
    assert.equal(retrieved.kind, "failed");
    assert.match(retrieved.kind === "failed" ? retrieved.error.message : "", entry.message);
    assert.equal(retrieved.kind === "failed" && retrieved.error.providerCode, entry.code);
  }
  assert.deepEqual(await readdir(join(directory, "voice")).catch(() => []), []);
});

test("the audio file type comes from the bytes' signature, else Router's media type", () => {
  assert.equal(routerAudioExtension(new Uint8Array(Buffer.from("ID3\x04\0\0")), ""), "mp3");
  assert.equal(routerAudioExtension(new Uint8Array([0xff, 0xfb, 0x90, 0x64]), ""), "mp3");
  assert.equal(routerAudioExtension(new Uint8Array(Buffer.from("RIFF\0\0\0\0WAVEfmt ")), ""), "wav");
  assert.equal(routerAudioExtension(new Uint8Array(Buffer.from("fLaC\0\0\0\x22")), ""), "flac");
  assert.equal(routerAudioExtension(new Uint8Array([1, 2, 3]), "audio/mpeg; charset=binary"), "mp3");
  assert.equal(routerAudioExtension(new Uint8Array([1, 2, 3]), "audio/x-wav"), "wav");
  assert.throws(() => routerAudioExtension(new Uint8Array([1, 2, 3]), "audio/opus"), /not MP3, WAV, or FLAC/);
});

test("text and transcription models are still not retrieved from Router", async () => {
  for (const [capability, what] of [
    ["speech_to_text", "Transcription"],
    ["text_generation", "Text"],
  ] as const) {
    const jobs = new MemoryJobStore();
    const other = RouterRecipeSchema.parse({ ...recipe, id: `router-test-${capability.replaceAll("_", "-")}`, capability, fieldMap: { prompt: { path: "text" }, output: "binary" } });
    const executor = new RouterExecutor({ jobs, models: fakeModels(() => binary(new Uint8Array([1]))) });
    const submitted = await executor.submit(admitJob(jobs, { recipe: other, input: { prompt: LINE } }));
    const retrieved = await executor.retrieve(submitted.job!.id, { root: await scratch(), folder: "out" });
    assert.equal(retrieved.kind, "failed");
    assert.match(retrieved.kind === "failed" ? retrieved.error.message : "", new RegExp(`^${what} models are not retrieved from Router`));
  }
});

test("no key reaches a refusal or a failure, even when Router's error names it", async () => {
  // A placeholder that does not look like a real key, so the release secret scan stays clean (A44).
  const key = "router-voice-test-placeholder-key";
  const jobs = new MemoryJobStore();
  const executor = new RouterExecutor({ jobs, models: fakeModels(() => new ComfyError(`key ${key} is not allowed to use fishaudio/s3-pro`, { code: "unauthorized", httpStatus: 401 })) });
  const refused = await executor.submit(admitJob(jobs, { recipe, input: withVoice() }));
  const missing = await executor.estimate({ requestId: randomUUID(), projectId: randomUUID(), recipe, input: { images: [], prompt: LINE } });
  const text = JSON.stringify([refused, missing, jobs.get(refused.job!.id)]);
  assert.ok(!text.includes(key) && !/comfyui-[0-9a-f]{8}/.test(text));
  assert.equal(refused.kind === "failed" && refused.error.message, "Comfy rejected the API key, or it is not allowed to use this model.");
});

test("recipeVoiceInput: an id for the Fish recipe, a sample for the cloning recipes and the mock, none for everything else", async () => {
  const catalog = await defaultRecipes(workflowsDir, { mocks: true });
  const byId = (id: string): Recipe => catalog.find((entry) => entry.id === id) ?? assert.fail(id);
  assert.equal(recipeVoiceInput(recipe), "id");
  assert.equal(recipeVoiceInput(byId("chatterbox-turbo-tts")), "sample");
  assert.equal(recipeVoiceInput(byId("qwen3-tts-voice-clone")), "sample");
  assert.equal(recipeVoiceInput(MOCK_RECIPES.find((entry) => entry.capability === "text_to_speech")!), "sample");
  // An audio slot that is a recording, not a voice: speech to video and transcription.
  assert.equal(recipeVoiceInput(byId("wan-2.2-s2v")), null);
  assert.equal(recipeVoiceInput(byId("fish-audio-transcribe-2-pro")), null);
  assert.equal(recipeVoiceInput(byId("router-nano-banana-2.1-edit")), null);
  assert.equal(recipeVoiceInput(byId("ltx-2.5-i2v")), null);
  assert.equal(recipeVoiceInput(MOCK_RECIPES.find((entry) => entry.capability === "image_edit")!), null);
  // Fish Audio S3 Pro is the one catalog recipe that takes a voice id (listed by A40).
  assert.deepEqual(catalog.filter((entry) => recipeVoiceInput(entry) === "id").map((entry) => entry.id), [FISH_S3_PRO_ID]);
  assert.equal(inputVoiceId({ voiceId: ` ${SARAH} ` }), SARAH);
  assert.equal(inputVoiceId({ voiceId: "" }), undefined);
  assert.equal(inputVoiceId({ voiceId: true }), undefined);
  assert.equal(inputVoiceId(undefined), undefined);
});

/** A temporary store with the run orchestration over this Router port and the mock. */
function orchestration(models: RouterModelsPort) {
  const context = tempStore();
  cleanups.push(context.cleanup);
  const now = clock();
  const router = new RouterExecutor({ jobs: context.store.jobs, models, mediaRoot: context.store.dataDir, now });
  const mockExecutor = new MockExecutor({ jobs: context.store.jobs, now });
  const deps: RunDeps = {
    store: context.store,
    executors: { mock: mockExecutor, router, forRecipe: (entry) => (entry.kind === "router" ? router : mockExecutor) },
    // A flat test cap, injected; GENERATION_ALLOWANCE_USD itself is never set.
    allowanceUsd: () => 5,
    now,
    sleep: async () => undefined,
  };
  return { deps, store: context.store, project: seedProject(context.store, now) };
}
