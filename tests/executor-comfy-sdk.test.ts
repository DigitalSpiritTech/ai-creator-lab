/**
 * The real `@comfyorg/sdk` client behind the workflow executor and the Router port, against a local
 * server that answers in the v2 shapes the SDK's published types describe and the recorded states in
 * `tests/fixtures/`. The other executor tests replace the SDK with a fake, so this is where an SDK
 * upgrade is checked on the wire. No network, no credits.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, test } from "node:test";
import { comfy } from "@comfyorg/sdk";
import sharp from "sharp";
import { createRouterModels } from "@creator-lab/executors/router";
import { createBackendClient, WorkflowExecutor } from "@creator-lab/executors/workflow";
import { defaultRecipes } from "@creator-lab/recipes/defaults";
import { MemoryJobStore, admitJob } from "./support/memory-job-store";

const KEY = "comfyui-fake";
const workflowsDir = fileURLToPath(new URL("../packages/recipes/workflows", import.meta.url));
const recorded = JSON.parse(readFileSync(new URL("./fixtures/cloud/jobs.json", import.meta.url), "utf8"));
const queued = JSON.parse(readFileSync(new URL("./fixtures/router/queued-pruna-p-video-upscale.json", import.meta.url), "utf8"));

interface Call {
  method: string;
  path: string;
  headers: IncomingMessage["headers"];
  body: Buffer;
}

const cleanups: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function json(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  response.writeHead(status, { "Content-Type": "application/json", ...headers });
  response.end(JSON.stringify(body));
}

async function serve(handler: (call: Call, response: ServerResponse, base: string) => void): Promise<{ base: string; calls: Call[] }> {
  const calls: Call[] = [];
  let base = "";
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const call = { method: request.method ?? "", path: request.url ?? "", headers: request.headers, body: Buffer.concat(chunks) };
      calls.push(call);
      handler(call, response, base);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { base, calls };
}

async function tempDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "acl-comfy-sdk-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

async function png(path: string, width: number, height: number): Promise<string> {
  await sharp({ create: { width, height, channels: 3, background: "#000", noise: { type: "gaussian", mean: 128, sigma: 40 } } }).png().toFile(path);
  return path;
}

/** A v2 job in the SDK's published shape, around one recorded state. */
function v2Job(base: string, id: string, state: { status: string; queuePosition?: number | null; metrics?: Record<string, number>; error?: unknown }, outputs: unknown[] = []) {
  const at = "2026-10-26T20:00:00Z";
  return {
    id,
    status: state.status,
    created_at: at,
    started_at: state.status === "queued" ? null : at,
    completed_at: state.status === "succeeded" ? at : null,
    expires_at: "2099-01-01T00:00:00Z",
    queue_position: state.queuePosition ?? null,
    progress: null,
    outputs: state.status === "succeeded" ? outputs : [],
    error: state.error ?? null,
    ...(state.metrics ? { metrics: state.metrics } : {}),
    urls: { self: `${base}/api/v2/jobs/${id}`, events: `${base}/api/v2/jobs/${id}/events`, cancel: `${base}/api/v2/jobs/${id}/cancel` },
  };
}

test("the workflow executor uploads references, submits once with its job id, polls, and saves the output through the SDK", async () => {
  const directory = await tempDirectory();
  const face = await png(join(directory, "face.png"), 640, 800);
  const bottle = await png(join(directory, "bottle.png"), 800, 800);
  const outputBytes = await readFile(await png(join(directory, "out.png"), 768, 1344));
  const { id, states } = recorded.succeeded;
  let uploads = 0;
  let polls = 0;

  const { base, calls } = await serve((call, response, origin) => {
    if (call.method === "HEAD" && call.path.startsWith("/api/v2/assets/by-hash/")) return void response.writeHead(404).end();
    if (call.method === "POST" && call.path === "/api/v2/assets") {
      uploads += 1;
      return json(response, 201, {
        id: `00000000-0000-4000-8000-00000000000${uploads}`,
        hash: null,
        size_bytes: 1,
        content_type: "image/png",
        file_path: `upload-${uploads}.png`,
        created_new: true,
        created_at: "2026-10-26T20:00:00Z",
        url: `${origin}/files/upload-${uploads}.png`,
        url_expires_at: "2099-01-01T00:00:00Z",
      });
    }
    if (call.method === "POST" && call.path === "/api/v2/jobs") return json(response, 201, v2Job(origin, id, states[0]));
    if (call.method === "GET" && call.path === `/api/v2/jobs/${id}`) {
      const state = states[Math.min(polls, states.length - 1)];
      polls += 1;
      return json(response, 200, v2Job(origin, id, state, [
        { node_id: "9", name: "out.png", type: "image", content_type: "image/png", size_bytes: outputBytes.length, id: "00000000-0000-4000-8000-0000000000ff", hash: null, url: `${origin}/files/out.png`, url_expires_at: "2099-01-01T00:00:00Z" },
      ]));
    }
    if (call.method === "GET" && (call.path === "/files/out.png" || call.path.endsWith("/content"))) {
      response.writeHead(200, { "Content-Type": "image/png", "Content-Length": String(outputBytes.length) });
      return void response.end(outputBytes);
    }
    json(response, 500, { error: { code: "unexpected", message: `${call.method} ${call.path}` } });
  });

  const repository = new MemoryJobStore();
  const executor = new WorkflowExecutor({ jobs: repository, client: createBackendClient(base, KEY), workflowsDir });
  const recipe = (await defaultRecipes(workflowsDir)).find((entry) => entry.id === "qwen-image-edit-2511-2ref");
  assert.ok(recipe);
  const submitted = await executor.submit(admitJob(repository, { recipe, input: { prompt: "She holds the bottle", images: [face, bottle], aspectRatio: "9:16", seed: 7 } }));
  assert.equal(submitted.kind, "accepted", JSON.stringify(submitted));
  const job = submitted.job!;
  assert.equal(job.providerRef, id);

  const submissions = calls.filter((call) => call.method === "POST" && call.path === "/api/v2/jobs");
  assert.equal(submissions.length, 1);
  assert.equal(submissions[0].headers["idempotency-key"], job.id);
  assert.equal(submissions[0].headers.authorization, `Bearer ${KEY}`);
  assert.equal(submissions[0].headers["x-comfy-project-id"], undefined, "no Comfy Cloud project unless one is set");
  assert.equal(uploads, 2, "each reference is uploaded once");
  const body = JSON.parse(submissions[0].body.toString("utf8")) as { workflow: Record<string, { inputs: Record<string, unknown> }> };
  assert.deepEqual(Object.keys(body), ["workflow"], "nothing beside the graph is sent");
  const text = JSON.stringify(body.workflow);
  assert.match(text, /She holds the bottle/);
  assert.match(text, /00000000-0000-4000-8000-000000000001/);
  assert.match(text, /00000000-0000-4000-8000-000000000002/);
  assert.ok(!text.includes(directory), "no local path leaves this computer");

  assert.equal((await executor.poll(job.id)).kind, "pending");
  assert.equal((await executor.poll(job.id)).kind, "pending");
  assert.equal((await executor.poll(job.id)).kind, "ready");
  const retrieved = await executor.retrieve(job.id, { root: directory, folder: "media" });
  assert.equal(retrieved.kind, "completed", JSON.stringify(retrieved));
  if (retrieved.kind !== "completed") return;
  assert.deepEqual(retrieved.metrics, { queue_ms: 8400, execution_ms: 7700 });
  assert.deepEqual(await readFile(join(directory, retrieved.job.retrieved[0].relativePath)), outputBytes);
});

test("SDK errors still map to the executor's outcomes: no credits, a failed node, and a lost job", async () => {
  const recipe = (await defaultRecipes(workflowsDir)).find((entry) => entry.id === "z-image-turbo-t2i");
  assert.ok(recipe);
  const { id, states } = recorded.failed;
  // What the server answers next; no `body` means the recorded job.
  const replies: { submit: { status: number; body?: unknown }; read: { status: number; body?: unknown } } = {
    submit: { status: 402, body: { error: { code: "insufficient_credits", message: "Not enough credits" } } },
    read: { status: 200 },
  };
  const { base } = await serve((call, response, origin) => {
    if (call.method === "POST") return json(response, replies.submit.status, replies.submit.body ?? v2Job(origin, id, { status: "queued" }));
    json(response, replies.read.status, replies.read.body ?? v2Job(origin, id, states[0]));
  });
  const repository = new MemoryJobStore();
  const executor = new WorkflowExecutor({ jobs: repository, client: createBackendClient(base, KEY), workflowsDir });
  const start = (prompt: string) => executor.submit(admitJob(repository, { recipe, input: { prompt } }));

  const broke = await start("One");
  assert.equal(broke.kind === "failed" && broke.error.code, "budget");

  replies.submit = { status: 201 };
  const accepted = await start("Two");
  assert.equal(accepted.kind, "accepted");
  const failed = await executor.poll(accepted.job!.id);
  assert.equal(failed.kind === "failed" && failed.error.providerCode, "node_execution_error");
  assert.match(failed.kind === "failed" ? failed.error.message : "", /ImageScaleToTotalPixels \(node 30\)/);

  const lost = await start("Three");
  replies.read = { status: 404, body: { error: { code: "job_not_found", message: "No such job" } } };
  const gone = await executor.poll(lost.job!.id);
  assert.equal(gone.kind === "failed" && gone.error.providerCode, "not_found");
});

test("the Router port runs a model, reads the credits header, and follows a queued request through the SDK", async () => {
  const requestId = queued.submitted.request_id as string;
  const model = "pruna/p-video-upscale";
  const { base, calls } = await serve((call, response) => {
    if (call.method === "POST" && call.path === "/v2/models/vertexai/gemini-nano-banana-2.1") {
      return json(response, 200, { candidates: [] }, { "x-comfy-credits-used": "14.2", "x-comfy-request-id": "run-1" });
    }
    if (call.method === "POST" && call.path === `/v2/models/${model}/requests`) return json(response, 201, queued.submitted);
    if (call.method === "GET" && call.path === `/v2/models/${model}/requests/${requestId}/status`) return json(response, 200, queued.status_completed, { "Retry-After": "5" });
    if (call.method === "GET" && call.path === `/v2/models/${model}/requests/${requestId}`) return json(response, 200, queued.result_succeeded);
    json(response, 500, { error: { code: "unexpected", message: `${call.method} ${call.path}` } });
  });
  const models = createRouterModels(KEY);
  // A later config call keeps the credentials and points the process-wide namespace at the local server.
  comfy.config({ credentials: KEY, baseUrl: base });

  const direct = await models.run("vertexai/gemini-nano-banana-2.1", { contents: [] }, { idempotencyKey: "job-1" });
  assert.equal(direct.kind, "json");
  assert.equal(direct.creditsUsed, "14.2");
  assert.equal(calls[0].headers["idempotency-key"], "job-1");
  assert.equal(calls[0].headers.authorization, `Bearer ${KEY}`);
  assert.equal(calls[0].headers.prefer, undefined, "the synchronous route is kept; respondAsync is opt-in");
  assert.deepEqual(JSON.parse(calls[0].body.toString("utf8")), { contents: [] });

  const handle = await models.submit!(model, queued.request, { idempotencyKey: "job-2" });
  assert.equal(handle.requestId, requestId);
  assert.equal(calls[1].headers["idempotency-key"], "job-2");
  const rebuilt = models.handle!(model, requestId);
  const status = await rebuilt.status();
  assert.deepEqual([status.status, status.completed, status.errorType], ["COMPLETED", true, null]);
  const result = await rebuilt.get();
  assert.equal(result.kind, "json");
  assert.deepEqual(result.kind === "json" ? result.data : undefined, queued.result_succeeded);
  assert.equal(calls.filter((call) => call.method === "POST").length, 2, "collecting never submits again");
});
