/**
 * Router's queued delivery and the video input (TASKS B30): Pruna P-Video Upscale through a fake
 * `comfy.models` queue, a fake Comfy upload storage, and a fake CDN, with real ffmpeg clips. The
 * request, queue, and result shapes come from tests/fixtures/router/queued-pruna-p-video-upscale.json
 * and the recorded schema; nothing here is from a real run. No network, no credits.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { routerErrors, type RunResult } from "@comfyorg/sdk";
import { checkAgainstSchema, requestBodySchema, type RouterRecipe } from "@creator-lab/core/catalog";
import { ROUTER_RECIPES } from "@creator-lab/recipes/defaults";
import { ffmpegPath } from "@creator-lab/executors/media";
import { childEnv } from "@creator-lab/executors/process";
import { buildRouterBody, prepareVideo } from "@creator-lab/executors/router-body";
import type { MediaPorts } from "@creator-lab/executors/router-download";
import { extractRouterMedia } from "@creator-lab/executors/router-output";
import { failJob, jobError } from "@creator-lab/executors/jobs";
import {
  classifyQueueError,
  fileSentBodies,
  isQueueOverloaded,
  memorySentBodies,
  queuePollDelay,
  type RouterQueueUpdate,
  type SentBodyStore,
} from "@creator-lab/executors/router-queue";
import { comfyStorageUpload, type UploadFile } from "@creator-lab/executors/router-upload";
import { ceilingFor, RouterExecutor, type RouterModelsPort } from "@creator-lab/executors/router";
import { chargedUsd } from "@creator-lab/executors/spend";
import { MockExecutor } from "@creator-lab/executors";
import type { Job, JobStorePort } from "@creator-lab/executors/types";
import { type RunDeps, runToCompletion, startGeneration } from "@/server/generation/run";
import { MemoryJobStore, admitJob } from "./support/memory-job-store";
import { clock, seedProject, tempStore } from "./support/domain-fixtures";

const execute = promisify(execFile);
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/router/${name}`, import.meta.url), "utf8"));
const queued = fixture("queued-pruna-p-video-upscale.json");
const prunaSchema = fixture("schema-pruna__p-video-upscale.json").document;
const REQUEST_ID = queued.submitted.request_id as string;

const pruna = ROUTER_RECIPES.find((recipe) => recipe.id === "router-pruna-p-video-upscale") as RouterRecipe;

async function withTemp<T>(body: (directory: string) => Promise<T>): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "acl-queued-"));
  try {
    return await body(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** A real H.264 clip from ffmpeg's test sources, with a tone when `audio`. */
async function clip(path: string, options: { width: number; height: number; seconds: number; audio: boolean }): Promise<string> {
  const { width, height, seconds, audio } = options;
  await execute(
    ffmpegPath(),
    [
      ...["-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", `testsrc2=size=${width}x${height}:rate=12:duration=${seconds}`],
      ...(audio ? ["-f", "lavfi", "-i", `sine=frequency=440:sample_rate=48000:duration=${seconds}`] : []),
      ...["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"],
      ...(audio ? ["-c:a", "aac", "-b:a", "64k", "-shortest"] : []),
      path,
    ],
    { env: childEnv(), timeout: 120_000 },
  );
  return path;
}

/** The SDK's view of a status body from the fixture, with Router's Retry-After header in ms. */
function update(body: { status: string; queue_position?: number; error_type?: string }, retryAfterMs: number | null = null): RouterQueueUpdate {
  return { status: body.status, completed: body.status === "COMPLETED", queuePosition: body.queue_position ?? null, errorType: body.error_type ?? null, retryAfterMs };
}

function json(data: unknown, creditsUsed: string | null = null): RunResult {
  return { kind: "json", data, requestId: "collect-1", servingProvider: null, droppedParams: null, replayed: false, creditsUsed } as RunResult;
}

type Answer<T> = T | Error | ((call: number) => T | Error);

/** A fake queued Router: scripted answers per call, every call recorded. */
function fakeQueue(script: { submit?: Answer<{ requestId: string }>[]; status?: Answer<RouterQueueUpdate>[]; get?: Answer<RunResult>[] }) {
  const calls = { submit: [] as { model: string; body: Record<string, unknown>; key: string }[], status: [] as string[], get: [] as string[], run: 0 };
  const next = <T>(answers: Answer<T>[] | undefined, call: number): T => {
    const answer = answers?.[Math.min(call - 1, answers.length - 1)];
    if (answer === undefined) throw new Error("unscripted call");
    const value = typeof answer === "function" ? (answer as (call: number) => T | Error)(call) : answer;
    if (value instanceof Error) throw value;
    return value;
  };
  const models: RouterModelsPort = {
    async run() {
      calls.run += 1;
      throw new Error("a queued model never goes through models.run");
    },
    async submit(model, body, options) {
      calls.submit.push({ model, body: structuredClone(body), key: options!.idempotencyKey! });
      return next(script.submit, calls.submit.length);
    },
    handle(model, requestId) {
      assert.equal(model, "pruna/p-video-upscale");
      return {
        async status() {
          calls.status.push(requestId);
          return next(script.status, calls.status.length);
        },
        async get() {
          calls.get.push(requestId);
          return next(script.get, calls.get.length);
        },
      };
    },
  };
  return { models, calls };
}

/** An uploader that records each file and returns the fixture's signed download URL. */
function fakeUpload(): UploadFile & { uploads: { path: string; mime: string }[] } {
  const uploads: { path: string; mime: string }[] = [];
  const upload = (async (path: string, mime: string) => {
    uploads.push({ path, mime });
    return queued.storage_created.download_url as string;
  }) as UploadFile & { uploads: typeof uploads };
  upload.uploads = uploads;
  return upload;
}

/** Public DNS and a CDN that serves one file's bytes; no credentials ever reach it. */
function cdn(read: () => Promise<Uint8Array>, gets: string[] = []): MediaPorts {
  return {
    async lookup() {
      return [{ address: "8.8.8.8", family: 4 }];
    },
    async get(url) {
      gets.push(url.href);
      return new Response(new Uint8Array(await read()));
    },
  };
}

interface Rig {
  directory: string;
  jobs: MemoryJobStore;
  bodies: SentBodyStore & { bodies: Map<string, Record<string, unknown>> };
  upload: ReturnType<typeof fakeUpload>;
  crop: string;
  output: string;
  executor(models: RouterModelsPort, extra?: { now?: () => number; busyRetryMs?: number }): RouterExecutor;
  admit(now?: number): Job;
}

/** A 2 s 324x576 crop with sound (the LTX crop's size) and a matching 1080x1920 upscale on the CDN. */
async function rig(directory: string, outputShape = { width: 1080, height: 1920, seconds: 2, audio: true }): Promise<Rig> {
  const crop = await clip(join(directory, "crop.mp4"), { width: 324, height: 576, seconds: 2, audio: true });
  const output = await clip(join(directory, "upscaled.mp4"), outputShape);
  const jobs = new MemoryJobStore();
  const bodies = memorySentBodies();
  const upload = fakeUpload();
  const bytes = () => import("node:fs/promises").then(({ readFile }) => readFile(output));
  return {
    directory,
    jobs,
    bodies,
    upload,
    crop,
    output,
    executor: (models, extra = {}) =>
      new RouterExecutor({ jobs, models, upload, sentBodies: bodies, mediaPorts: cdn(bytes), mediaRoot: directory, busyRetryMs: extra.busyRetryMs ?? 5, now: extra.now }),
    admit: (now = Date.now()) => admitJob(jobs, { recipe: pruna, input: { prompt: "Upscale to 1080 x 1920; keep every frame as it is.", video: crop, aspectRatio: "9:16", durationSeconds: 2 } }, now),
  };
}

test("the Pruna body is the documented request, fits the recorded schema, and takes the clip by URL only", () =>
  withTemp(async (directory) => {
    const crop = await clip(join(directory, "crop.mp4"), { width: 324, height: 576, seconds: 1, audio: false });
    const upload = fakeUpload();
    const video = await prepareVideo(crop, pruna, upload);
    assert.deepEqual(upload.uploads, [{ path: crop, mime: "video/mp4" }]);
    const body = buildRouterBody(pruna, { prompt: "Upscale; keep every frame.", images: [], video: crop, aspectRatio: "9:16" }, [], "this beat", video);
    assert.deepEqual(body, queued.request, "no prompt, no fps, target 1080p, the uploaded URL");
    assert.deepEqual(checkAgainstSchema(body, requestBodySchema(prunaSchema)!, prunaSchema), []);
    assert.match(checkAgainstSchema({ input: { target: "1080p" } }, requestBodySchema(prunaSchema)!, prunaSchema).join(" "), /video is required/);
    assert.match(checkAgainstSchema({ input: { ...queued.request.input, target: "8k" } }, requestBodySchema(prunaSchema)!, prunaSchema).join(" "), /target must be one of/);

    assert.throws(() => buildRouterBody(pruna, { prompt: "p", images: [] }, []), /needs the clip it works on/);
    await assert.rejects(prepareVideo(crop, pruna), /no upload is configured/);
    await writeFile(join(directory, "still.png"), Buffer.from("not a video at all"));
    await assert.rejects(prepareVideo(join(directory, "still.png"), pruna, upload), /must be an MP4/);
    await assert.rejects(prepareVideo(join(directory, "missing.mp4"), pruna, upload), /missing/);
    const banana = ROUTER_RECIPES.find((recipe) => recipe.id === "router-nano-banana-2.1-edit")!;
    await assert.rejects(prepareVideo(crop, banana), /does not take a clip/);
    assert.throws(() => buildRouterBody(banana, { prompt: "p", images: [], video: crop }, []), /does not take a clip/);

    // An inline encoding sends the bytes as a data URL instead (for models whose schema takes one).
    const inline: RouterRecipe = { ...pruna, fieldMap: { ...pruna.fieldMap, video: { path: "video_uri", encoding: "data_url" } } };
    const sent = buildRouterBody(inline, { prompt: "p", images: [] }, [], "this beat", await prepareVideo(crop, inline));
    assert.match(String(sent.video_uri), /^data:video\/mp4;base64,AAAA/);
  }));

test("the upload asks Comfy storage for a signed URL with the key, then PUTs the bytes there without it", () =>
  withTemp(async (directory) => {
    const crop = await clip(join(directory, "crop.mp4"), { width: 324, height: 576, seconds: 1, audio: false });
    const requests: { url: string; method: string; headers: Record<string, string>; body: unknown }[] = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>));
      requests.push({ url, method: init?.method ?? "GET", headers, body: init?.method === "POST" ? JSON.parse(String(init.body)) : (init?.body as Uint8Array).length });
      assert.equal(init?.redirect, "error");
      if (url === "https://api.comfy.org/customers/storage") return Response.json(queued.storage_created);
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    const url = await comfyStorageUpload("comfyui-test-key", fetchImpl)(crop, "video/mp4");
    assert.equal(url, queued.storage_created.download_url);
    const [create, put] = requests;
    assert.equal(create.method, "POST");
    assert.equal(create.headers["X-API-Key"], "comfyui-test-key");
    const size = readFileSync(crop).length;
    assert.deepEqual({ ...(create.body as object), file_name: "x" }, { file_name: "x", content_type: "video/mp4", size });
    assert.match((create.body as { file_name: string }).file_name, /^[0-9a-f-]{36}\.mp4$/);
    assert.equal(put.method, "PUT");
    assert.equal(put.url, queued.storage_created.upload_url);
    assert.equal(put.headers["Content-Type"], "video/mp4");
    assert.equal(put.headers["X-API-Key"], undefined, "the key never goes to the storage host");
    assert.equal(put.body, size);

    const refused = (status: number) => (async () => new Response("no", { status })) as unknown as typeof fetch;
    await assert.rejects(comfyStorageUpload("k", refused(401))(crop, "video/mp4"), (error: Error & { failure?: { retryable: boolean } }) => /rejected the API key/.test(error.message) && error.failure?.retryable === false);
    const putFails = (async (input: string | URL | Request) => (String(input).includes("customers/storage") ? Response.json(queued.storage_created) : new Response("", { status: 403 }))) as typeof fetch;
    await assert.rejects(comfyStorageUpload("k", putFails)(crop, "video/mp4"), (error: Error) => /refused the upload \(403\)/.test(error.message) && !error.message.includes("Signature"));
  }));

test("submit queues once with the job id as key, polls at Router's pace, collects, and verifies the 1080x1920 upscale", () =>
  withTemp(async (directory) => {
    const r = await rig(directory);
    const { models, calls } = fakeQueue({
      submit: [{ requestId: REQUEST_ID }],
      status: [update(queued.status_in_queue, 4000), update(queued.status_in_progress, 8000), update(queued.status_completed)],
      get: [json(queued.result_succeeded)],
    });
    const executor = r.executor(models);
    const job = r.admit();

    const estimate = await executor.estimate({ requestId: job.requestId, projectId: job.projectId, recipe: pruna, input: job.request.input });
    assert.deepEqual(estimate, { kind: "unquoted", ceilingUsd: ceilingFor(pruna, job.request.input), note: pruna.costHint });
    assert.equal(ceilingFor(pruna, job.request.input), 0.07, "2 s of the 15 s ceiling");
    assert.equal(r.upload.uploads.length, 0, "pricing uploads nothing");

    const submitted = await executor.submit(job);
    assert.equal(submitted.kind, "accepted");
    assert.equal(submitted.job?.status, "running");
    assert.equal(submitted.job?.providerRef, REQUEST_ID, "the request id is saved the moment Router admits the run");
    assert.deepEqual(calls.submit, [{ model: "pruna/p-video-upscale", body: queued.request, key: job.id }]);
    assert.deepEqual(await r.bodies.get(job.id), queued.request, "the sent body is saved for a resend");

    const first = await executor.poll(job.id);
    assert.equal(first.kind, "pending");
    assert.equal(first.kind === "pending" && first.queuePosition, 2);
    assert.equal(first.kind === "pending" && first.retryAfterMs, 4000, "Router's Retry-After paces the next poll");
    assert.match(first.job.notice!, /Queued at Router, 2 ahead/);
    const second = await executor.poll(job.id);
    assert.equal(second.kind === "pending" && second.retryAfterMs, 8000);
    assert.match(second.job.notice!, /Router is generating/);
    const ready = await executor.poll(job.id);
    assert.equal(ready.kind, "ready");
    assert.equal(ready.job.status, "retrieving");
    assert.equal(ready.job.creditsUsed, null, "the queued result reports no credits; the job settles at its reservation");

    const retrieved = await executor.retrieve(job.id, { root: directory, folder: "clips" });
    assert.equal(retrieved.kind, "completed");
    const [file] = retrieved.job.retrieved;
    assert.deepEqual([file.width, file.height, file.mime], [1080, 1920, "video/mp4"]);
    assert.equal(file.video?.hasAudio, true);
    assert.ok(Math.abs(file.video!.durationSeconds - 2) < 0.2);
    assert.deepEqual([calls.submit.length, calls.status.length, calls.get.length, calls.run], [1, 3, 1, 0]);
    assert.equal(r.upload.uploads.length, 1);
    assert.equal(await r.bodies.get(job.id), undefined, "the saved body goes once the output is safe");
  }));

test("a restart mid-poll resumes from the saved request id, and a restart before retrieval collects again; nothing is queued twice", () =>
  withTemp(async (directory) => {
    const r = await rig(directory);
    let now = 50_000_000;
    const { models, calls } = fakeQueue({
      submit: [{ requestId: REQUEST_ID }],
      status: [update(queued.status_in_progress, 6000), update(queued.status_completed)],
      get: [json(queued.result_succeeded, "36.18"), json(queued.result_succeeded)],
    });
    const job = r.admit(now);
    assert.equal((await r.executor(models, { now: () => now }).submit(job)).kind, "accepted");
    assert.equal((await r.executor(models, { now: () => now }).poll(job.id)).kind, "pending");

    // The app restarts: a new executor with nothing in memory, the job store, and the saved request id.
    now += 10 * 60_000;
    const afterRestart = r.executor(models, { now: () => now });
    const ready = await afterRestart.poll(job.id);
    assert.equal(ready.kind, "ready");
    assert.equal(ready.job.creditsUsed, 36.18, "a credits figure is kept when Router sends one");

    // And again before the download: the result is collected from the same request at no charge.
    const beforeDownload = r.executor(models, { now: () => now });
    const retrieved = await beforeDownload.retrieve(job.id, { root: directory, folder: "clips" });
    assert.equal(retrieved.kind, "completed");
    assert.deepEqual([calls.submit.length, calls.get.length, calls.run], [1, 2, 0], "one submission, two free collections");
    assert.deepEqual(new Set(calls.status), new Set([REQUEST_ID]));
    assert.equal(r.upload.uploads.length, 1);
  }));

test("an uncertain submission resends the same saved body under the same key, so Router replays it", () =>
  withTemp(async (directory) => {
    const r = await rig(directory);
    const { models, calls } = fakeQueue({
      submit: [new TypeError("fetch failed"), { requestId: REQUEST_ID }],
      status: [update(queued.status_completed)],
      get: [json(queued.result_succeeded)],
    });
    const job = r.admit();
    const submitted = await r.executor(models).submit(job);
    assert.equal(submitted.kind, "uncertain");
    assert.equal(submitted.job?.providerRef, null);
    assert.match(submitted.job!.notice!, /same idempotency key and the same body/);

    // After a restart, the poll resends: same key, byte-for-byte the same body, no second upload.
    const restarted = r.executor(models);
    const resent = await restarted.poll(job.id);
    assert.equal(resent.kind, "pending");
    assert.equal(resent.job.providerRef, REQUEST_ID);
    assert.equal(calls.submit.length, 2);
    assert.deepEqual(new Set(calls.submit.map((call) => call.key)), new Set([job.id]));
    assert.deepEqual(calls.submit[0].body, calls.submit[1].body);
    assert.equal(r.upload.uploads.length, 1, "the clip is uploaded once; the signed URL rides in the saved body");
    assert.equal((await restarted.poll(job.id)).kind, "ready");
    assert.equal((await restarted.retrieve(job.id, { root: directory, folder: "clips" })).kind, "completed");
  }));

test("a submission still unconfirmed after a day is never resent and its saved body is removed (QA M3)", () =>
  withTemp(async (directory) => {
    const r = await rig(directory);
    const bodies = fileSentBodies(directory);
    const { models, calls } = fakeQueue({ submit: [new TypeError("fetch failed")] });
    const executor = () => new RouterExecutor({ jobs: r.jobs, models, upload: r.upload, sentBodies: bodies, mediaRoot: directory });
    const job = r.admit(Date.now() - 23 * 60 * 60_000 - 60_000);
    const submitted = await executor().submit(job);
    assert.equal(submitted.kind, "uncertain");
    assert.deepEqual(await readdir(join(directory, "router-requests")), [`${job.id}.json`], "saved before it was sent");

    const polled = await executor().poll(job.id);
    assert.equal(polled.kind, "uncertain");
    assert.match(polled.job.notice!, /could not be confirmed within a day/);
    assert.equal(polled.job.providerRef, null);
    assert.equal(calls.submit.length, 1, "past the recovery window nothing is resent");
    assert.deepEqual(await readdir(join(directory, "router-requests")), [], "the body with its signed URL is gone");
    assert.equal(await bodies.get(job.id), undefined);

    const again = await executor().poll(job.id);
    assert.equal(again.kind, "uncertain");
    assert.equal(calls.submit.length, 1);
  }));

test("concurrency_limit_exceeded stays uncertain and keeps its body, even on a 429 (QA L1)", () =>
  withTemp(async (directory) => {
    const admitting = (httpStatus: number) => new routerErrors.ConcurrencyLimitExceeded("This key is still being admitted.", { httpStatus });
    assert.equal(isQueueOverloaded(admitting(429)), false);
    assert.equal(isQueueOverloaded(admitting(409)), false);
    assert.equal(isQueueOverloaded(new routerErrors.RouterError("Slow down.", { httpStatus: 429, errorType: "concurrency_limit_exceeded" })), false);
    assert.equal(isQueueOverloaded(new routerErrors.RateLimited("Too many requests.", { httpStatus: 429 })), true);
    assert.equal(isQueueOverloaded(new routerErrors.RouterError("Too many requests.", { httpStatus: 429 })), true, "a bare 429 queued nothing");
    assert.equal(isQueueOverloaded(new routerErrors.RouterError("Backlog full.", { httpStatus: 503, errorType: "queue_backlog_full" })), true);
    assert.equal(isQueueOverloaded(new TypeError("fetch failed")), false);

    // Past the waiting window, the same refusal leaves the job uncertain with its body, to be resent under its key.
    const r = await rig(directory);
    const { models, calls } = fakeQueue({ submit: [admitting(429)] });
    const executor = new RouterExecutor({ jobs: r.jobs, models, upload: r.upload, sentBodies: r.bodies, mediaRoot: directory, busyRetryMs: 1, busyRetryWindowMs: 0 });
    const job = r.admit();
    const submitted = await executor.submit(job);
    assert.equal(submitted.kind, "uncertain");
    assert.equal(submitted.job?.status, "uncertain");
    assert.ok(calls.submit.length >= 1);
    assert.deepEqual(await r.bodies.get(job.id), calls.submit[0].body, "the saved body stays for the resend");
  }));

test("a busy or rate-limited Router waits and resends the same key; a rate-limited status read only waits", () =>
  withTemp(async (directory) => {
    const r = await rig(directory);
    const busy = () => new routerErrors.RateLimited("Too many requests.", { httpStatus: 429, retryAfter: 1 });
    const admitting = () => new routerErrors.ConcurrencyLimitExceeded("This key is still being admitted.", { httpStatus: 409 });
    const { models, calls } = fakeQueue({
      submit: [busy(), admitting(), { requestId: REQUEST_ID }],
      status: [busy(), update(queued.status_in_progress, 120_000)],
    });
    const job = r.admit();
    const submitted = await r.executor(models).submit(job);
    assert.equal(submitted.kind, "accepted");
    assert.equal(calls.submit.length, 3);
    assert.deepEqual(new Set(calls.submit.map((call) => JSON.stringify([call.key, call.body]))).size, 1, "one key, one body");

    const executor = r.executor(models);
    const limited = await executor.poll(job.id);
    assert.equal(limited.kind, "pending");
    assert.equal(limited.job.status, "running", "a refused status read changes nothing");
    assert.equal(limited.job.providerRef, REQUEST_ID);
    const paced = await executor.poll(job.id);
    assert.equal(paced.kind === "pending" && paced.retryAfterMs, 60_000, "Router's hint is capped at a minute");
    assert.equal(queuePollDelay(null, 500), 2000);

    // Past the waiting window the refusal is a retryable failure, still sent under one key.
    const { models: stubborn, calls: tried } = fakeQueue({ submit: [busy()] });
    const giveUp = new RouterExecutor({ jobs: r.jobs, models: stubborn, upload: r.upload, sentBodies: r.bodies, mediaRoot: directory, busyRetryMs: 1, busyRetryWindowMs: 0 });
    const other = r.admit();
    const failed = await giveUp.submit(other);
    assert.equal(failed.kind, "failed");
    assert.equal(failed.kind === "failed" && failed.error.retryable, true);
    assert.ok(tried.submit.length >= 1);
  }));

test("an expired request, a refusal, and a cancellation end the job; nothing is resubmitted", () =>
  withTemp(async (directory) => {
    const r = await rig(directory);
    const gone = new routerErrors.RouterError("Gone.", { httpStatus: 410 });
    const cases: [RouterQueueUpdate | Error, RegExp, string | undefined][] = [
      [gone, /24-hour output retention has passed/, "expired"],
      [update(queued.status_completed_refused), /declined this request/, "content_policy_violation"],
      [update(queued.status_completed_cancelled), /cancelled at Router/, "cancelled"],
      [new routerErrors.RequestNotFound("No such request.", { httpStatus: 404 }), /no queued request with this id/, "request_not_found"],
    ];
    for (const [answer, message, code] of cases) {
      const { models, calls } = fakeQueue({ submit: [{ requestId: REQUEST_ID }], status: [answer] });
      const job = r.admit();
      await r.executor(models).submit(job);
      const polled = await r.executor(models).poll(job.id);
      assert.equal(polled.kind, "failed", String(message));
      assert.match(polled.kind === "failed" ? polled.error.message : "", message);
      assert.equal(polled.kind === "failed" && polled.error.retryable, false);
      assert.equal(polled.kind === "failed" ? polled.error.providerCode : undefined, code);
      assert.equal(polled.job.providerRef, REQUEST_ID, "the provider reference stays, so the reservation counts as spent");
      assert.equal(calls.submit.length, 1);
      assert.equal(await r.bodies.get(job.id), undefined);
    }

    // A result that expires between the status read and the download, after a restart.
    const { models } = fakeQueue({ submit: [{ requestId: REQUEST_ID }], status: [update(queued.status_completed)], get: [json(queued.result_succeeded), gone] });
    const job = r.admit();
    await r.executor(models).submit(job);
    assert.equal((await r.executor(models).poll(job.id)).kind, "ready");
    const expired = await r.executor(models).retrieve(job.id, { root: directory, folder: "clips" });
    assert.equal(expired.kind, "failed");
    assert.match(expired.kind === "failed" ? expired.error.message : "", /24-hour/);

    // Router's own words for a moderated or failed prediction come through the Pruna parser.
    assert.throws(() => extractRouterMedia("pruna", { kind: "json", data: queued.result_failed_moderation }), /declined this request: Output flagged/);
    assert.throws(() => extractRouterMedia("pruna", { kind: "json", data: queued.result_failed }), /failed generation: The source video could not be decoded/);
    assert.throws(() => extractRouterMedia("pruna", { kind: "json", data: queued.result_canceled }), /failed generation: The prediction was canceled/);
    assert.throws(() => extractRouterMedia("pruna", { kind: "json", data: {} }), /recognizable output/);
    assert.deepEqual(extractRouterMedia("pruna", { kind: "json", data: queued.result_succeeded }), { kind: "url", url: queued.result_succeeded.generation_url });
    assert.equal(classifyQueueError(new routerErrors.InternalError("Oops.", { httpStatus: 500 })).outcome, "transient");
  }));

test("the retrieval check refuses an upscale that changed the length, lost the sound, or left 9:16", async () => {
  const shapes = [
    { shape: { width: 1080, height: 1920, seconds: 1, audio: true }, message: /is 1\.\d+ s long; the clip sent was 2\.\d+ s/ },
    { shape: { width: 1080, height: 1920, seconds: 2, audio: false }, message: /without its sound/ },
    { shape: { width: 1920, height: 1080, seconds: 2, audio: true }, message: /does not match the requested aspect ratio/ },
  ];
  for (const { shape, message } of shapes) {
    await withTemp(async (directory) => {
      const r = await rig(directory, shape);
      const { models } = fakeQueue({ submit: [{ requestId: REQUEST_ID }], status: [update(queued.status_completed)], get: [json(queued.result_succeeded)] });
      const executor = r.executor(models);
      const job = r.admit();
      await executor.submit(job);
      await executor.poll(job.id);
      const retrieved = await executor.retrieve(job.id, { root: directory, folder: "clips" });
      assert.equal(retrieved.kind, "failed", String(message));
      assert.match(retrieved.kind === "failed" ? retrieved.error.message : "", message);
      assert.equal(retrieved.kind === "failed" && retrieved.error.retryable, false);
      assert.deepEqual(await readdir(join(directory, "clips")), [], "nothing half-verified is kept");
    });
  }
});

test("a clip that is not 9:16 is refused before anything is uploaded or queued", () =>
  withTemp(async (directory) => {
    const r = await rig(directory);
    const wide = await clip(join(directory, "wide.mp4"), { width: 576, height: 324, seconds: 1, audio: false });
    const { models, calls } = fakeQueue({ submit: [{ requestId: REQUEST_ID }] });
    const executor = r.executor(models);
    const input = { prompt: "Upscale.", images: [], video: wide };
    const estimate = await executor.estimate({ requestId: randomUUID(), projectId: randomUUID(), recipe: pruna, input });
    assert.equal(estimate.kind, "rejected");
    assert.match(estimate.kind === "rejected" ? estimate.error.message : "", /takes a 9:16 clip; this one is 576x324/);
    const job = admitJob(r.jobs, { recipe: pruna, input });
    const submitted = await executor.submit(job);
    assert.equal(submitted.kind, "failed");
    assert.equal(submitted.kind === "failed" && submitted.error.code, "invalid");
    assert.deepEqual([r.upload.uploads.length, calls.submit.length], [0, 0]);
    assert.equal(chargedUsd(submitted.job!, Date.now()).spentUsd, 0, "refused locally, nothing is charged");
  }));

test("sent bodies on disk survive a new executor and are removed when the job ends", () =>
  withTemp(async (directory) => {
    const bodies = fileSentBodies(directory);
    const jobId = randomUUID();
    assert.equal(await bodies.get(jobId), undefined);
    await bodies.put(jobId, queued.request);
    assert.deepEqual(await fileSentBodies(directory).get(jobId), queued.request);
    assert.deepEqual(await readdir(join(directory, "router-requests")), [`${jobId}.json`]);
    await bodies.remove(jobId);
    assert.deepEqual(await readdir(join(directory, "router-requests")), []);
    await assert.rejects(bodies.put("../escape", {}), /plain id/);
  }));

/** Sets a saved body's modification time back by `hours`. */
async function age(directory: string, name: string, hours: number): Promise<void> {
  const then = new Date(Date.now() - hours * 60 * 60_000);
  await utimes(join(directory, "router-requests", name), then, then);
}

test("a new executor sweeps saved bodies older than a day whose job is not live (QA M3)", () =>
  withTemp(async (directory) => {
    const r = await rig(directory);
    const bodies = fileSentBodies(directory);
    const live = r.admit();
    const ended = r.admit();
    failJob(r.jobs, ended, jobError("provider", "Refused.", false), Date.now());
    const gone = randomUUID();
    const fresh = randomUUID();
    for (const id of [live.id, ended.id, gone, fresh]) await bodies.put(id, queued.request);
    const stray = `${gone}.json.${randomUUID()}.tmp`;
    await writeFile(join(directory, "router-requests", stray), "{");
    await writeFile(join(directory, "router-requests", "notes.txt"), "not a body");
    for (const name of [`${live.id}.json`, `${ended.id}.json`, `${gone}.json`, stray, "notes.txt"]) await age(directory, name, 25);

    const { models, calls } = fakeQueue({});
    const executor = new RouterExecutor({ jobs: r.jobs, models, upload: r.upload, sentBodies: bodies, mediaRoot: directory });
    assert.deepEqual((await executor.sweptBodies).sort(), [ended.id, gone, gone].sort());
    assert.deepEqual((await readdir(join(directory, "router-requests"))).sort(), [`${fresh}.json`, `${live.id}.json`, "notes.txt"].sort());
    assert.deepEqual(await bodies.get(live.id), queued.request, "a live job keeps its body, whatever its age");
    assert.deepEqual([calls.submit.length, calls.status.length, r.upload.uploads.length], [0, 0, 0]);

    // No folder yet (nothing was ever queued): the sweep creates nothing.
    const empty = join(directory, "empty");
    await mkdir(empty);
    assert.deepEqual(await new RouterExecutor({ jobs: r.jobs, models, mediaRoot: empty }).sweptBodies, []);
    assert.deepEqual(await readdir(empty), []);
  }));

test("without a view of the jobs, the sweep goes by age alone (QA M3)", () =>
  withTemp(async (directory) => {
    const r = await rig(directory);
    const bodies = fileSentBodies(directory);
    const [old, recent] = [r.admit(), r.admit()];
    await bodies.put(old.id, queued.request);
    await bodies.put(recent.id, queued.request);
    await age(directory, `${old.id}.json`, 25);
    await age(directory, `${recent.id}.json`, 23);

    // The store's own sweep, with no job check at all.
    assert.deepEqual(await bodies.sweep!({ now: Date.now(), olderThanMs: 24 * 60 * 60_000 }), [old.id]);
    assert.deepEqual(await readdir(join(directory, "router-requests")), [`${recent.id}.json`]);

    // An executor whose job store cannot be read: past 24 hours even a job it cannot rule out goes.
    await age(directory, `${recent.id}.json`, 25);
    const blind: JobStorePort = {
      add: (job) => r.jobs.add(job),
      get: () => {
        throw new Error("The job store is closed.");
      },
      getByRequest: (requestId) => r.jobs.getByRequest(requestId),
      listUnfinished: () => r.jobs.listUnfinished(),
      transition: (previous, next) => r.jobs.transition(previous, next),
    };
    const { models } = fakeQueue({});
    assert.deepEqual(await new RouterExecutor({ jobs: blind, models, sentBodies: bodies, mediaRoot: directory }).sweptBodies, [recent.id]);
    assert.deepEqual(await readdir(join(directory, "router-requests")), []);
  }));

test("through the run path, an unquoted upscale reserves its ceiling, completes, and settles at the reservation", async () => {
  const context = tempStore();
  try {
    const now = clock();
    const project = seedProject(context.store, now);
    await mkdir(join(context.store.dataDir, "media"), { recursive: true });
    const cropPath = await clip(join(context.store.dataDir, "media", "crop.mp4"), { width: 324, height: 576, seconds: 2, audio: true });
    const output = await clip(join(context.dir, "upscaled.mp4"), { width: 1080, height: 1920, seconds: 2, audio: true });
    assert.ok(cropPath);
    const { models, calls } = fakeQueue({ submit: [{ requestId: REQUEST_ID }], status: [update(queued.status_completed)], get: [json(queued.result_succeeded)] });
    const upload = fakeUpload();
    const bytes = () => import("node:fs/promises").then(({ readFile }) => readFile(output));
    const router = new RouterExecutor({ jobs: context.store.jobs, models, upload, mediaPorts: cdn(bytes), mediaRoot: context.store.dataDir, now });
    const mockExecutor = new MockExecutor({ jobs: context.store.jobs, now });
    const deps: RunDeps = {
      store: context.store,
      executors: { mock: mockExecutor, router, forRecipe: (entry) => (entry.kind === "router" ? router : mockExecutor) },
      allowanceUsd: () => 5,
      now,
      // A real pause, so the detached submission (ffprobe, the fake upload) gets to run between polls.
      sleep: () => new Promise((resolve) => setTimeout(resolve, 5)),
      poster: async () => undefined,
    };
    const request = {
      requestId: randomUUID(),
      projectId: project.id,
      recipe: pruna,
      input: { prompt: "Upscale to 1080 x 1920; keep every frame as it is.", images: [], video: "media/crop.mp4", aspectRatio: "9:16" as const, durationSeconds: 2 },
    };
    assert.equal((await startGeneration(deps, request)).kind, "needs_confirmation", "no price before the run: the person confirms the ceiling");
    const started = await startGeneration(deps, request, { confirmUnquoted: true });
    assert.equal(started.kind, "started");
    if (started.kind !== "started") return;
    assert.equal(started.job.reservedUsd, 0.07);
    const done = await runToCompletion(deps, started.job.id);
    assert.equal(done.kind, "completed");
    if (done.kind !== "completed") return;
    assert.deepEqual([done.assets[0].width, done.assets[0].height, done.assets[0].kind], [1080, 1920, "video"]);
    assert.equal(done.job.creditsUsed, null);
    assert.deepEqual(chargedUsd(done.job, now()), { spentUsd: 0.07, reservedUsd: 0 }, "settled at the ceiling for 2 s, as B14 does for Kling");
    assert.equal(calls.submit.length, 1);
    assert.equal(upload.uploads[0].path, join(context.store.dataDir, "media", "crop.mp4"));
  } finally {
    context.cleanup();
  }
});
