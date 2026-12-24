/**
 * Runs the comparison's real `paid()` in a child process with fakes for everything outside it: the
 * Router port (images and speech), the Cloud client (transcription, and the Z-Image workflow), the
 * balance, and the network (blocked). `tests/spike-compare-e2e.test.ts` starts it, reads what the
 * fakes logged, and kills it mid-call to test resuming. Usage: `compare-harness.ts <config.json>`.
 *
 * Every fake call is appended to `config.log` as one JSON line. `config.hang` makes one call hang
 * the first time it is reached (after writing `<log>.hang-<name>`), so the parent can SIGKILL the
 * process at that moment; later processes see the marker and answer normally.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { RunResult } from "@comfyorg/sdk";
import sharp from "sharp";
import { defaultRecipes } from "@creator-lab/recipes/defaults";
import { MockExecutor } from "@creator-lab/executors/mock";
import { RouterExecutor, type RouterModelsPort } from "@creator-lab/executors/router";
import { WorkflowExecutor, type WorkflowClient } from "@creator-lab/executors/workflow";
import type { ExecutorSet } from "@creator-lab/executors";
import type { EstimateOutcome } from "@creator-lab/executors/types";
import { SCRIPT_TEXT } from "../../apps/creator/scripts/spike/compare-plan";
import { type CloudClientPort, type CloudJobPort, type CloudOutputPort, WORKFLOWS_DIR, paid } from "../../apps/creator/scripts/spike/compare-run";

interface HarnessConfig {
  outDir: string;
  log: string;
  env: Record<string, string>;
  /** `router:<model>` (a Router call to that model) or `cloud-wait:<call id>` (a Cloud job's wait). */
  hang?: string;
  /** Credits header per Router model; absent means none, so the call counts at its ceiling. */
  credits?: Record<string, string>;
  /** A Router model whose image answer stops at MAX_TOKENS with no image part. */
  truncate?: string;
  /** Answer image estimates the way Router does for Gemini (a range); without it, no quote. */
  quotes?: boolean;
}

const config = JSON.parse(readFileSync(process.argv[2], "utf8")) as HarnessConfig;
globalThis.fetch = () => Promise.reject(new Error("The harness blocks the network."));

function record(entry: Record<string, unknown>): void {
  appendFileSync(config.log, `${JSON.stringify(entry)}\n`);
}

/** Hangs forever the first time `name` is reached, after leaving a marker for the parent. */
async function maybeHang(name: string): Promise<void> {
  if (config.hang !== name) return;
  const marker = `${config.log}.hang-${name.replace(/[^\w.-]+/g, "_")}`;
  if (existsSync(marker)) return;
  writeFileSync(marker, "");
  // Like a request waiting on the network: the process stays alive until the parent kills it.
  setInterval(() => undefined, 1000);
  await new Promise(() => undefined);
}

async function png(width: number, height: number): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: "#000", noise: { type: "gaussian", mean: 128, sigma: 30 } } }).png().toBuffer();
}

/** A real, short, silent WAV, so ffprobe reads its length. */
function wav(seconds: number): Buffer {
  const rate = 8000;
  const samples = Math.round(seconds * rate);
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write("RIFF", 0, "latin1");
  buffer.writeUInt32LE(36 + samples * 2, 4);
  buffer.write("WAVEfmt ", 8, "latin1");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, "latin1");
  buffer.writeUInt32LE(samples * 2, 40);
  return buffer;
}

/**
 * No credits figure, as on Router's queued models: every admitted call then counts at its ceiling,
 * the worst case for the cap, so a call counted twice on a resume pushes the total over 570.
 */
function result(data: unknown, requestId: string, model: string): RunResult {
  return { kind: "json", data, requestId, servingProvider: null, droppedParams: null, replayed: false, creditsUsed: config.credits?.[model] ?? null } as RunResult;
}

/** What the tests compare between a quote and a send: the body without its image bytes. */
function bodyShape(body: Record<string, unknown>): string {
  return JSON.stringify(body, (key, value) => (key === "data" && typeof value === "string" && value.length > 64 ? `<${value.length} bytes>` : value));
}

/** Router's estimate for a Gemini image body: a range topped by the output allowance, lower with a limit. */
async function quote(model: string, body: Record<string, unknown>): Promise<EstimateOutcome> {
  record({ kind: "quote", model, body: bodyShape(body) });
  const edit = JSON.stringify(body).includes("inlineData");
  const limit = (body.generationConfig as { maxOutputTokens?: number } | undefined)?.maxOutputTokens;
  const pro3 = edit ? 1.232916 : 1.229355;
  const pro = limit ? (edit ? 1.0 : 0.99) : edit ? 3.637926 : 3.633937;
  const max = model === "vertexai/gemini-nano-banana-pro-3" ? pro3 : model === "vertexai/gemini-3-pro-image" ? pro : 0.2;
  // A range, as quoteRouter reads Router's answer: the B34 expected reservation applies to it, and
  // the spike's caps must still count the top.
  return { kind: "quoted", usd: max, credits: Math.round(max * 210 * 100) / 100, source: "live", note: `Router estimates $0.0003 to $${max}; the upper bound is reserved.`, range: { minUsd: 0.0003, maxUsd: max } };
}

/** Router: images inline in each family's native shape, speech as audio bytes. */
const routerPort: RouterModelsPort = {
  async run(model, input, options) {
    record({ kind: "router", model, key: options?.idempotencyKey, body: model.startsWith("vertexai/") ? bodyShape(input) : undefined });
    await maybeHang(`router:${model}`);
    const requestId = `req-${options?.idempotencyKey}`;
    if (config.truncate === model) return result({ candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [{ text: "thinking" }] } }] }, requestId, model);
    if (model.startsWith("vertexai/")) return result({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: (await png(768, 1376)).toString("base64") } }] } }] }, requestId, model);
    if (model.startsWith("openai/")) return result({ data: [{ b64_json: (await png(864, 1536)).toString("base64") }] }, requestId, model);
    return { kind: "binary", data: new Uint8Array(wav(4)), contentType: "audio/wav", requestId, servingProvider: null, droppedParams: null, replayed: false, creditsUsed: null } as RunResult;
  },
};

/** The providers' raw word lists, in the shapes the partner nodes return. */
function wordList(callId: string): string {
  const words = (callId.endsWith("-ad") ? "Okay so this one is the ad" : SCRIPT_TEXT).split(/\s+/);
  if (callId.startsWith("stt-fish")) return JSON.stringify(words.map((text, index) => ({ text, start: index * 0.1, end: index * 0.1 + 0.08 })));
  return JSON.stringify(
    words.flatMap((text, index) => [
      { text, start: index * 0.1, end: index * 0.1 + 0.08, type: "word", logprob: -0.01 },
      { text: " ", start: index * 0.1 + 0.08, end: index * 0.1 + 0.1, type: "spacing" },
    ]),
  );
}

function output(nodeId: string, contentType: string, bytes: () => Promise<Buffer>): CloudOutputPort {
  return {
    nodeId,
    name: `out-${nodeId}`,
    type: contentType.startsWith("image") ? "images" : "text",
    contentType,
    sizeBytes: 1,
    toBytes: async () => new Uint8Array(await bytes()),
    toFile: async (path) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, await bytes());
      return path;
    },
  };
}

/** A Cloud job rebuilt from its id, so a later process can collect it. */
function job(id: string): CloudJobPort & { queuePosition: null; cancel(): Promise<unknown> } {
  const [kind, detail] = id.split("|");
  const outputs: CloudOutputPort[] =
    kind === "stt"
      ? [output("3", "text/plain", async () => Buffer.from(detail.endsWith("-ad") ? "Okay so this one is the ad" : SCRIPT_TEXT)), output("4", "application/json", async () => Buffer.from(wordList(detail)))]
      : [output("9", "image/png", async () => png(...(detail.split("x").map(Number) as [number, number])))];
  return {
    id,
    status: "succeeded",
    error: null,
    metrics: {},
    queuePosition: null,
    outputs,
    async wait() {
      record({ kind: "cloud-wait", id });
      if (kind === "stt") await maybeHang(`cloud-wait:${detail}`);
      return this;
    },
    getOutputs: (nodeId) => outputs.filter((entry) => entry.nodeId === nodeId),
    cancel: async () => undefined,
  };
}

type Handle = { json: Record<string, unknown>; setInput(nodeId: string, field: string, value: unknown): void };

/** One fake for the transcription client and the Z-Image workflow client. */
const cloudClient: CloudClientPort & WorkflowClient = {
  workflows: {
    fromJson(graph) {
      const json = structuredClone(graph) as Record<string, { class_type: string; inputs: Record<string, unknown> }>;
      return { json, setInput: (nodeId: string, field: string, value: unknown) => void (json[nodeId].inputs[field] = value !== null && typeof value === "object" ? "asset" : value) };
    },
  },
  assets: { fromFile: (path: string) => ({ path }) },
  async submit(workflow, options) {
    const json = (workflow as Handle).json as Record<string, { class_type: string; inputs: Record<string, unknown> }>;
    const save = Object.values(json).find((node) => node.class_type === "SaveText");
    const size = Object.values(json).find((node) => typeof node.inputs.width === "number");
    const id = save ? `stt|${String(save.inputs.filename_prefix).replace("text/compare-", "")}` : `img|${size?.inputs.width}x${size?.inputs.height}`;
    record({ kind: "cloud-submit", id, key: options.idempotencyKey, keyed: "apiKey" in options });
    return job(id);
  },
  jobs: {
    async get(id: string) {
      record({ kind: "cloud-get", id });
      return job(id);
    },
  },
} as CloudClientPort & WorkflowClient;

async function main(): Promise<void> {
  await paid(["images", "voices"], {
    outDir: config.outDir,
    env: config.env,
    defaultDataDir: () => {
      throw new Error("APP_DATA_DIR is set in the harness");
    },
    router: () => routerPort,
    cloud: () => cloudClient,
    balance: async () => 1000,
    generation: (store) => {
      const recipes = defaultRecipes(WORKFLOWS_DIR, { mocks: false });
      const mock = new MockExecutor({ jobs: store.jobs });
      // A stale submit is resent at once (same key) so a resumed image does not wait two minutes.
      const router = new RouterExecutor({ jobs: store.jobs, mediaRoot: store.dataDir, models: routerPort, staleSubmitMs: 0, ...(config.quotes ? { quote } : {}) });
      const workflow = new WorkflowExecutor({ jobs: store.jobs, mediaRoot: store.dataDir, client: cloudClient, workflowsDir: WORKFLOWS_DIR });
      const executors: ExecutorSet = {
        mock,
        router,
        workflow,
        forRecipe: (recipe) => (recipe.kind === "mock" ? mock : recipe.kind === "router" ? router : workflow.canRun(recipe as never) ? workflow : undefined),
      };
      // A real (short) timer: an instant sleep would spin the poll loop and starve the I/O it waits for.
      return { executors, recipes: () => recipes, sleep: (ms: number) => new Promise((done) => setTimeout(done, Math.min(ms, 20))) };
    },
    sleep: async () => undefined,
  });
}

main().then(
  () => process.exit(process.exitCode ?? 0),
  (error) => {
    console.error("FAILED:", error instanceof Error ? error.message : String(error));
    process.exit(1);
  },
);
