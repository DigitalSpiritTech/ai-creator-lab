/**
 * The Fish voice consistency spike (TASKS B40, approved by the maintainer on December 21, 2026 with
 * a hard cap of 172 credits): does one stock Fish Audio voice, with talking clips made from its audio,
 * keep a character's voice the same where the chained LTX recording drifted? Everything the run
 * makes stays under `.data/spike/voice/<run>/` in this checkout.
 *
 * Usage, from the repository root:
 *   npm run spike:voice                 dry run: the network is blocked and no key is read; every
 *                                       body and graph is built and checked (the Fish body against
 *                                       Router's saved schema, every graph against Comfy Cloud's
 *                                       object_info saved in tests/fixtures/spike), and each step is
 *                                       printed with its reservation and the cap
 *   PAID=1 npm run spike:voice          the paid calls, in plan order, under the guards below
 *   MEASURE=1 RUN=<run> npm run spike:voice
 *                                       free and local: pitch, loudness, the sound of each clip
 *                                       against its read, the transcripts against the script, the
 *                                       contact sheets, and results.json
 *
 *   ONLY=<call ids>     run only these calls (comma separated); the two corrected resubmissions of
 *                       the first clip (ltx-line1-fix1, -fix2) run only when named here
 *   RUN=<name>          the run folder to resume; a paid run refuses a second folder, so the cap
 *                       and the job count cover the whole spike
 *   FIRST_CLIP_OK=1     the first LTX clip has been looked at and is usable; nothing after it runs without this
 *   BALANCE_SETTLE_MS   the wait before each balance reading after a call (default 65000)
 *
 * Paid guards: GENERATION_ALLOWANCE_USD above zero and COMFY_API_KEY, both from the environment
 * (loaded from the repository root's .env.local the way the other spikes do, values already set
 * winning; nothing is printed). The balance is read before the first paid call and after every
 * call; a submission is refused when the spend so far by the balance plus its reservation would pass
 * 172 credits, or when 16 jobs have been sent. Intent and the idempotency key are saved before each
 * submit and the job or request id right after; nothing failed or uncertain is ever sent again
 * (no automatic retry). Comfy Cloud is the only workflow target (COMFY_BASE_URL is not used).
 * @packageDocumentation
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { ComfyError, IdempotencyKeyReuse, comfy, type RunResult } from "@comfyorg/sdk";
import { applySlots, checkAgainstSchema, requestBodySchema, type WorkflowRecipe } from "@creator-lab/core/catalog";
import { BeatSchema } from "@creator-lab/core/domain/script";
import { CREDITS_PER_BALANCE_CENT, readAllowanceUsd, readCreditBalance } from "@creator-lab/executors/allowance";
import { fitImage } from "@creator-lab/executors/image-prep";
import { decodedAudioSeconds, extractAudioFlac } from "@creator-lab/executors/media";
import { transcriptFromWorkflow } from "@creator-lab/executors/transcript-output";
import { createBackendClient, planWorkflow } from "@creator-lab/executors/workflow";
import { defaultRecipes } from "@creator-lab/recipes/defaults";
import { clipPrompt } from "@creator-lab/recipes/prompts";
import { FISH_TRANSCRIBE_ID } from "@creator-lab/recipes/transcription";
import type { ApiGraph } from "./compare-audio";
import { CREDITS_PER_USD } from "./compare-plan";
import { loadEnvLocal } from "./env-local";
import { joinChain, measure } from "./voice-report";
import { decodeMono, frameByIndex, writeJson, writeSlice } from "./voice-media";
import { framesCovering, levelEnvelope, linePauses, lineSlices, quietRuns } from "./voice-measure";
import {
  A2V_NODES,
  ALL_LINES,
  type CallRecord,
  CallRecordSchema,
  LINES,
  LTX,
  LTX_SEED,
  type Ledger,
  LedgerSchema,
  type PlannedCall,
  SPIKE_CAP_CREDITS,
  MAX_JOBS,
  STILL,
  VOICE,
  WAN,
  WAN_SEED,
  admittedJobs,
  capDecision,
  creationMarkers,
  emptyLedger,
  environmentRefusal,
  jobsDecision,
  ltxA2vGraph,
  monthNotes,
  nextAction,
  objectInfoCheck,
  orderDecision,
  planCalls,
  planTable,
  readBody,
  readingsTable,
  selectCalls,
  spentByBalance,
} from "./voice-plan";

// The repository root (this file is apps/creator/scripts/spike/); outputs stay in this checkout.
const root = resolve(import.meta.dirname, "../../../..");
const outDir = resolve(root, ".data/spike/voice");
const workflowsDir = resolve(root, "packages/recipes/workflows");
const OBJECT_INFO = resolve(root, "tests/fixtures/spike/object-info-voice.json");
const FISH_SCHEMA = resolve(root, "tests/fixtures/router/schema-fishaudio__s3-pro.json");
const PRODUCT = { name: "Ridgeline bottle", appearance: "a matte dark green steel bottle with a black screw cap" };
const t0 = Date.now();
const log = (...parts: unknown[]) => console.log(`[${Math.round((Date.now() - t0) / 1000)}s]`, ...parts);

// ---------------------------------------------------------------------------------------------
// Shared preparation (free).

/** The app's speech-mode clip prompt for a talking beat whose sound is supplied (no quoted line). */
function speechPrompt(line: string): string {
  const beat = BeatSchema.parse({
    index: 1,
    type: "talking",
    purpose: "hook",
    spokenLine: line,
    onScreenText: "",
    visual: "Avery Lane at a bright kitchen counter with the Ridgeline bottle beside her, talking to the camera",
    setting: "a bright kitchen counter by a window",
    productVisible: true,
    durationSeconds: 5,
  });
  return clipPrompt(beat, { speech: true, product: PRODUCT });
}

function objectInfo(): Record<string, unknown> {
  return (JSON.parse(readFileSync(OBJECT_INFO, "utf8")) as { nodes: Record<string, unknown> }).nodes;
}

function fishBodyProblems(body: unknown): string[] {
  const document = (JSON.parse(readFileSync(FISH_SCHEMA, "utf8")) as { document: unknown }).document;
  const schema = requestBodySchema(document);
  return schema ? checkAgainstSchema(body, schema, document) : ["the saved Fish schema has no request body"];
}

async function catalogRecipe(id: string): Promise<WorkflowRecipe> {
  const recipe = (await defaultRecipes(workflowsDir, { mocks: false })).find((entry): entry is WorkflowRecipe => entry.id === id && entry.kind === "workflow");
  if (!recipe) throw new Error(`${id} is not in the catalog.`);
  return recipe;
}

function recipeGraph(recipe: WorkflowRecipe): ApiGraph {
  return JSON.parse(readFileSync(join(workflowsDir, recipe.file), "utf8")) as ApiGraph;
}

/** A plain object the slot helpers can write into, for checking a planned graph offline. */
function graphTarget(graph: ApiGraph): { setInput(node: string, input: string, value: unknown): void } {
  return {
    setInput(node, input, value) {
      graph[node].inputs[input] = typeof value === "object" && value !== null ? "uploaded-file" : value;
    },
  };
}

/** Words per second the app plans with, for the dry run's length estimate only. */
const ESTIMATE_WORDS_PER_SECOND = 2.5;
const estimateSeconds = (line: string) => line.split(/\s+/).length / ESTIMATE_WORDS_PER_SECOND + 0.4;

// ---------------------------------------------------------------------------------------------
// Dry run.

async function dryRun(): Promise<void> {
  globalThis.fetch = () => Promise.reject(new Error("The dry run blocks the network."));
  const dir = join(outDir, "dry-run");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const problems: string[] = [];
  const info = objectInfo();
  console.log(`Voice: ${VOICE.name}, Fish Audio stock voice ${VOICE.voiceId}, Router ${readBody("x").model}, mp3 at 44.1 kHz.`);
  console.log(`Lines (the brief's fallback; the repository does not record the example's spoken words):\n${LINES.map((line, index) => `  ${index + 1}. ${line}`).join("\n")}`);
  console.log(`First frame: ${STILL}, fitted to ${LTX.width}x${LTX.height} for LTX and ${WAN.width}x${WAN.height} for Wan.\n`);

  for (const text of [...LINES, ALL_LINES]) {
    const { body } = readBody(text);
    problems.push(...fishBodyProblems(body).map((problem) => `Fish body: ${problem}`));
  }
  const ltx = ltxA2vGraph({ prompt: speechPrompt(LINES[0]), frames: framesCovering(estimateSeconds(LINES[0]), LTX.fps, LTX.k, LTX.c), seed: LTX_SEED, prefix: "ai-creator-lab/spike-voice-dry" });
  const ltxCheck = objectInfoCheck(ltx, info);
  problems.push(...ltxCheck.errors.map((problem) => `LTX A2V graph: ${problem}`));
  writeJson(join(dir, "graphs", "ltx-a2v.json"), ltx);

  const wan = await catalogRecipe("wan-2.2-s2v");
  const wanGraph = structuredClone(recipeGraph(wan));
  const wanFrames = framesCovering(estimateSeconds(LINES[0]), WAN.fps, WAN.k, WAN.c, WAN.maxFrames);
  const wanPlan = planWorkflow(wan, { prompt: speechPrompt(LINES[0]), images: [resolve(root, STILL)], audio: "voice.mp3", width: WAN.width, height: WAN.height, length: wanFrames, seed: WAN_SEED }, wanGraph, 0);
  applySlots(graphTarget(wanGraph), wan.sidecar, { ...wanPlan.values, ...Object.fromEntries(wanPlan.images.map((image) => [image.slot, {}])), ...(wanPlan.audio ? { [wanPlan.audio.slot]: {} } : {}) });
  const wanCheck = objectInfoCheck(wanGraph, info);
  problems.push(...wanCheck.errors.map((problem) => `Wan S2V graph: ${problem}`));
  writeJson(join(dir, "graphs", "wan-s2v.json"), wanGraph);

  const stt = await catalogRecipe(FISH_TRANSCRIBE_ID);
  const sttCheck = objectInfoCheck(recipeGraph(stt), info);
  problems.push(...sttCheck.errors.map((problem) => `Fish transcription graph: ${problem}`));
  problems.push(...creationMarkers([ltx, wanGraph, recipeGraph(stt), ...[...LINES, ALL_LINES].map((text) => readBody(text))]).map((marker) => `voice creation marker ${marker} in a request`));

  console.log("Lengths (estimated from the words; a paid run sizes each clip to its read):");
  for (const [index, line] of LINES.entries()) {
    const seconds = estimateSeconds(line);
    console.log(`  line ${index + 1}: about ${seconds.toFixed(1)} s, LTX ${framesCovering(seconds, LTX.fps, LTX.k, LTX.c)} frames (8n+1 at 24 fps), Wan ${framesCovering(seconds, WAN.fps, WAN.k, WAN.c, WAN.maxFrames)} frames (4n+1 at 16 fps, at most 77)`);
  }
  console.log(`\nClip prompt (the app's speech mode, the same for every clip):\n  ${speechPrompt(LINES[0])}\n`);
  const calls = selectCalls(planCalls(), process.env.ONLY);
  console.log(planTable(calls));
  console.log(`\nCap: ${SPIKE_CAP_CREDITS} credits by the balance (start minus now), checked before every submission with that call's reservation; at most ${MAX_JOBS} jobs.`);
  console.log("Order: the three reads; then ltx-line1 alone; then, after a look at it and FIRST_CLIP_OK=1, the rest of steps 2 and 3, then step 4, then the transcriptions.");
  const warnings = [...ltxCheck.warnings, ...wanCheck.warnings, ...sttCheck.warnings];
  if (warnings.length) console.log(`\nWarnings (ComfyUI ignores these inputs):\n${warnings.map((warning) => `- ${warning}`).join("\n")}`);
  writeFileSync(join(dir, "plan.md"), `${planTable(calls)}\n`);
  if (problems.length) {
    console.log(`\nProblems:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
    process.exitCode = 2;
  } else console.log("\nEvery body matches Router's saved Fish schema and every graph passes the saved object_info check.");
  console.log("Dry run: nothing was sent and no key was read.");
}

// ---------------------------------------------------------------------------------------------
// Paid run.

interface CloudOutput {
  readonly contentType: string;
  toFile(path: string): Promise<string>;
}
interface CloudJob {
  readonly id: string;
  readonly status: string;
  readonly error: unknown;
  readonly metrics: unknown;
  wait(timeoutMs?: number): Promise<unknown>;
  getOutputs(nodeId: string): CloudOutput[];
}
interface WorkflowHandle {
  setInput(nodeId: string, field: string, value: unknown): void;
}
interface CloudClient {
  workflows: { fromJson(graph: Record<string, unknown>): WorkflowHandle };
  assets: { fromFile(path: string): unknown };
  submit(workflow: WorkflowHandle, options: { idempotencyKey: string; apiKey?: string }): Promise<CloudJob>;
  jobs: { get(jobId: string): Promise<CloudJob> };
}

class Run {
  readonly ledgerPath: string;
  ledger: Ledger;

  constructor(
    readonly name: string,
    readonly dir: string,
  ) {
    this.ledgerPath = join(dir, "ledger.json");
    this.ledger = existsSync(this.ledgerPath) ? LedgerSchema.parse(JSON.parse(readFileSync(this.ledgerPath, "utf8"))) : emptyLedger(name);
  }

  save(record?: CallRecord): void {
    if (record) this.ledger.calls[record.id] = record;
    writeJson(this.ledgerPath, this.ledger);
  }

  intent(call: PlannedCall, request: Record<string, unknown>): CallRecord {
    const record = CallRecordSchema.parse({ id: call.id, status: "submitting", idempotencyKey: `voice-${this.name}-${call.id}`, startedAt: Date.now(), request });
    this.save(record);
    return record;
  }

  /** A call refused before anything left the process: recorded, not a job, never sent. */
  notSent(call: PlannedCall, message: string): void {
    this.save(CallRecordSchema.parse({ id: call.id, status: "failed", idempotencyKey: `voice-${this.name}-${call.id}`, startedAt: Date.now(), finishedAt: Date.now(), message: `not sent: ${message}`, sent: false }));
  }

  finish(record: CallRecord, patch: Partial<CallRecord>): CallRecord {
    const next = { ...record, finishedAt: Date.now(), ...patch };
    this.save(next);
    return next;
  }

  output(id: string, index = 0): string {
    const record = this.ledger.calls[id];
    if (record?.status !== "done" || !record.outputs[index]) throw new Error(`${id} has no output.`);
    return join(this.dir, record.outputs[index]);
  }
}

function describe(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 400);
}

/** Whether an error proves the request was refused before anything ran (a 4xx other than a timeout). */
function refusedBeforeRun(error: unknown): boolean {
  if (error instanceof IdempotencyKeyReuse) return false;
  return error instanceof ComfyError && error.httpStatus !== undefined && error.httpStatus >= 400 && error.httpStatus < 500 && error.httpStatus !== 408;
}

async function balance(apiKey: string): Promise<number | null> {
  try {
    const { cents } = await readCreditBalance(apiKey);
    return Math.round(cents * CREDITS_PER_BALANCE_CENT * 100) / 100;
  } catch {
    return null;
  }
}

async function runRead(run: Run, call: PlannedCall, router: typeof comfy.models): Promise<void> {
  const text = call.line === "all" ? ALL_LINES : LINES[call.line as number];
  const { model, body } = readBody(text);
  const problems = [...fishBodyProblems(body), ...creationMarkers([body])];
  if (problems.length) return run.notSent(call, problems.join(" "));
  mkdirSync(join(run.dir, "reads"), { recursive: true });
  let record = run.intent(call, { model, body });
  let result: RunResult;
  try {
    // No SDK retry: a lost answer stays uncertain and is never resent by this script.
    result = await router.run(model, body, { idempotencyKey: record.idempotencyKey, retry: false, timeoutMs: 300_000 });
  } catch (error) {
    if (refusedBeforeRun(error)) run.finish(record, { status: "failed", message: `refused: ${describe(error)}` });
    else run.save({ ...record, message: `uncertain: ${describe(error)}` });
    return;
  }
  record = { ...record, status: "submitted", providerRef: result.requestId ?? null, creditsHeader: result.creditsUsed ? Number(result.creditsUsed) : null };
  run.save(record);
  if (result.kind !== "binary") return void run.finish(record, { status: "failed", message: `Router answered JSON, not audio: ${JSON.stringify(result.data).slice(0, 200)}` });
  const file = join("reads", `${call.id}${/mpeg|mp3/.test(result.contentType) ? ".mp3" : /wav/.test(result.contentType) ? ".wav" : ".bin"}`);
  writeFileSync(join(run.dir, file), result.data);
  run.finish(record, { status: "done", outputs: [file], message: `${result.contentType}, ${result.data.byteLength} bytes` });
}

interface Built {
  workflow: WorkflowHandle;
  request: Record<string, unknown>;
}

/** Submits a built graph (or collects the job a saved id names), waits, and saves the named outputs. */
async function runCloud(run: Run, call: PlannedCall, client: CloudClient, build: () => Promise<Built>, outputs: { node: string; file: string }[], partnerKey?: string): Promise<void> {
  let record = run.ledger.calls[call.id];
  let job: CloudJob;
  if (record?.providerRef) {
    job = await client.jobs.get(record.providerRef);
  } else {
    let built: Built;
    try {
      built = await build();
    } catch (error) {
      return run.notSent(call, describe(error));
    }
    record = run.intent(call, built.request);
    try {
      job = await client.submit(built.workflow, partnerKey ? { idempotencyKey: record.idempotencyKey, apiKey: partnerKey } : { idempotencyKey: record.idempotencyKey });
    } catch (error) {
      if (error instanceof IdempotencyKeyReuse) run.save({ ...record, message: "uncertain: Cloud has a job under this key, but its id was not saved" });
      else if (refusedBeforeRun(error)) run.finish(record, { status: "failed", sent: false, message: `refused at submit (no job): ${describe(error)}` });
      else run.save({ ...record, message: `uncertain: ${describe(error)}` });
      return;
    }
    record = { ...record, status: "submitted", providerRef: job.id };
    run.save(record);
  }
  log(`${call.id}: Comfy job ${job.id}`);
  try {
    await job.wait(40 * 60_000);
  } catch (error) {
    // Still running or unreachable: the saved id lets a later invocation collect it; nothing is resent.
    run.save({ ...record, message: `not finished yet: ${describe(error)}` });
    return;
  }
  writeJson(join(run.dir, "cloud", `${call.id}-job.json`), { id: job.id, status: job.status, metrics: job.metrics, error: job.error ?? null });
  if (!["succeeded", "completed"].includes(job.status)) return void run.finish(record, { status: "failed", message: `job ${job.id} ended ${job.status}: ${JSON.stringify(job.error ?? null).slice(0, 600)}` });
  const files: string[] = [];
  try {
    for (const output of outputs) {
      const [handle] = job.getOutputs(output.node);
      if (!handle) throw new Error(`no output on node ${output.node}`);
      mkdirSync(join(run.dir, output.file, ".."), { recursive: true });
      await handle.toFile(join(run.dir, output.file));
      files.push(output.file);
    }
  } catch (error) {
    return void run.finish(record, { status: "failed", outputs: files, message: `job ${job.id} finished, outputs not saved: ${describe(error)}` });
  }
  run.finish(record, { status: "done", outputs: files, message: `job ${job.id}` });
}

/** The still fitted to a canvas, once per run. */
async function still(run: Run, width: number, height: number): Promise<string> {
  const path = join(run.dir, "inputs", `still-${width}x${height}.png`);
  if (!existsSync(path)) {
    mkdirSync(join(run.dir, "inputs"), { recursive: true });
    await fitImage(resolve(root, STILL), width, height, path);
  }
  return path;
}

function ltxBuilder(run: Run, call: PlannedCall, client: CloudClient, inputs: { image: string; audio: string; seconds: number; frames: number }): () => Promise<Built> {
  return async () => {
    const prompt = speechPrompt(LINES[call.line as number]);
    const graph = ltxA2vGraph({ prompt, frames: inputs.frames, seed: LTX_SEED, prefix: `ai-creator-lab/spike-voice-${call.id}` });
    const { errors } = objectInfoCheck(graph, objectInfo());
    if (errors.length) throw new Error(`the graph fails the object_info check: ${errors.join("; ")}`);
    writeJson(join(run.dir, "graphs", `${call.id}.json`), graph);
    const workflow = client.workflows.fromJson(structuredClone(graph));
    workflow.setInput(A2V_NODES.image, "image", client.assets.fromFile(inputs.image));
    workflow.setInput(A2V_NODES.audio, "audio", client.assets.fromFile(inputs.audio));
    return { workflow, request: { graph: `graphs/${call.id}.json`, frames: inputs.frames, seconds: inputs.seconds, seed: LTX_SEED, image: basename(inputs.image), audio: basename(inputs.audio) } };
  };
}

function wanBuilder(run: Run, call: PlannedCall, client: CloudClient, audio: string, seconds: number): () => Promise<Built> {
  return async () => {
    const recipe = await catalogRecipe("wan-2.2-s2v");
    const graph = recipeGraph(recipe);
    const frames = framesCovering(seconds, WAN.fps, WAN.k, WAN.c, WAN.maxFrames);
    const image = await still(run, WAN.width, WAN.height);
    const prompt = speechPrompt(LINES[call.line as number]);
    const plan = planWorkflow(recipe, { prompt, images: [image], audio, width: WAN.width, height: WAN.height, length: frames, seed: WAN_SEED }, graph, 0);
    const checked = structuredClone(graph);
    applySlots(graphTarget(checked), recipe.sidecar, { ...plan.values, ...Object.fromEntries(plan.images.map((entry) => [entry.slot, {}])), ...(plan.audio ? { [plan.audio.slot]: {} } : {}) });
    const { errors } = objectInfoCheck(checked, objectInfo());
    if (errors.length) throw new Error(`the graph fails the object_info check: ${errors.join("; ")}`);
    writeJson(join(run.dir, "graphs", `${call.id}.json`), checked);
    const workflow = client.workflows.fromJson(structuredClone(graph));
    const values: Record<string, unknown> = { ...plan.values };
    for (const entry of plan.images) values[entry.slot] = client.assets.fromFile(entry.path);
    if (plan.audio) values[plan.audio.slot] = client.assets.fromFile(plan.audio.path);
    applySlots(workflow, recipe.sidecar, values as Parameters<typeof applySlots>[2]);
    return { workflow, request: { recipe: recipe.id, graph: `graphs/${call.id}.json`, frames, seconds, seed: WAN_SEED, width: WAN.width, height: WAN.height, audio: basename(audio) } };
  };
}

function sttBuilder(run: Run, call: PlannedCall, client: CloudClient, recording: string, entry: WorkflowRecipe): () => Promise<Built> {
  return async () => {
    const flac = join(run.dir, "words", `${call.id}.flac`);
    mkdirSync(join(run.dir, "words"), { recursive: true });
    await extractAudioFlac(recording, flac);
    const graph = recipeGraph(entry);
    const plan = planWorkflow(entry, { prompt: "transcribe", images: [], audio: flac }, graph, 0);
    const workflow = client.workflows.fromJson(structuredClone(graph));
    applySlots(workflow, entry.sidecar, { ...plan.values, ...(plan.audio ? { [plan.audio.slot]: client.assets.fromFile(plan.audio.path) as object } : {}) } as Parameters<typeof applySlots>[2]);
    return { workflow, request: { recipe: entry.id, recording: recording.replace(`${run.dir}/`, ""), flac: `words/${call.id}.flac`, seconds: await decodedAudioSeconds(flac) } };
  };
}

/** Cuts the four-line read into its lines at the pauses, on frame boundaries, and writes each slice. */
async function prepareChain(run: Run): Promise<void> {
  if (run.ledger.chain) return;
  const read = run.output("tts-all");
  const rate = 16_000;
  const samples = await decodeMono(read, rate);
  const levels = levelEnvelope(samples, rate, 0.01);
  const pauses = linePauses(quietRuns(levels, 0.01, { belowPeakDb: 35, minSeconds: 0.12 }), 3) ?? linePauses(quietRuns(levels, 0.01, { belowPeakDb: 30, minSeconds: 0.06 }), 3);
  if (!pauses) throw new Error("The four-line read has fewer than three pauses, so it cannot be cut into its lines.");
  const readSeconds = await decodedAudioSeconds(read);
  const slices = lineSlices(pauses, readSeconds, LTX.fps);
  const planned = [];
  for (const [index, slice] of slices.entries()) {
    const file = join("chain", `slice-${index + 1}.wav`);
    await writeSlice(read, slice.start, slice.end - slice.start, join(run.dir, file));
    planned.push({ ...slice, generateFrames: framesCovering(slice.end - slice.start, LTX.fps, LTX.k, LTX.c), file });
  }
  run.ledger.chain = { readSeconds, slices: planned };
  run.save();
  log(`chain: the read is ${readSeconds.toFixed(2)} s, cut at ${planned.slice(1).map((slice) => `${slice.start.toFixed(3)} s`).join(", ")}; segments of ${planned.map((slice) => `${slice.frames} frames kept of ${slice.generateFrames}`).join(", ")}`);
}

async function runCall(run: Run, call: PlannedCall, clients: { router: typeof comfy.models; cloud: CloudClient }, apiKey: string): Promise<void> {
  if (call.kind === "tts") return runRead(run, call, clients.router);
  if (call.kind === "ltx" || call.kind === "wan") {
    const read = run.output(call.needs[0]);
    const seconds = await decodedAudioSeconds(read);
    if (call.kind === "wan") return runCloud(run, call, clients.cloud, wanBuilder(run, call, clients.cloud, read, seconds), [{ node: "16", file: `clips/${call.id}.mp4` }]);
    const frames = framesCovering(seconds, LTX.fps, LTX.k, LTX.c);
    const image = await still(run, LTX.width, LTX.height);
    return runCloud(run, call, clients.cloud, ltxBuilder(run, call, clients.cloud, { image, audio: read, seconds, frames }), [{ node: A2V_NODES.save, file: `clips/${call.id}.mp4` }]);
  }
  if (call.kind === "chain") {
    await prepareChain(run);
    const slice = run.ledger.chain!.slices[call.segment! - 1];
    let image = await still(run, LTX.width, LTX.height);
    if (call.segment! > 1) {
      // The segment starts from the last frame the one before keeps (its picture ends there in the join).
      const previous = run.ledger.chain!.slices[call.segment! - 2];
      image = join(run.dir, "chain", `start-${call.segment}.png`);
      if (!existsSync(image)) writeFileSync(image, await frameByIndex(run.output(`chain-${call.segment! - 1}`), previous.frames - 1));
    }
    await runCloud(run, call, clients.cloud, ltxBuilder(run, call, clients.cloud, { image, audio: join(run.dir, slice.file), seconds: slice.end - slice.start, frames: slice.generateFrames }), [{ node: A2V_NODES.save, file: `chain/seg-${call.segment}.mp4` }]);
    if (call.segment === 4) await joinChain(run.dir, run.ledger);
    return;
  }
  // A transcription of a clip's sound, or of the chained recording's.
  const recording = call.id === "stt-chain" ? await joinChain(run.dir, run.ledger) : run.output(call.hears!);
  if (!recording) throw new Error("The chained recording could not be joined.");
  const entry = await catalogRecipe(FISH_TRANSCRIBE_ID);
  await runCloud(run, call, clients.cloud, sttBuilder(run, call, clients.cloud, recording, entry), [
    { node: entry.sidecar.outputNode, file: `words/${call.id}.words.json` },
    { node: entry.sidecar.textNode!, file: `words/${call.id}.txt` },
  ], apiKey);
  const record = run.ledger.calls[call.id];
  if (record?.status === "done") {
    const transcript = transcriptFromWorkflow(readFileSync(join(run.dir, record.outputs[0]), "utf8"), readFileSync(join(run.dir, record.outputs[1]), "utf8"), await decodedAudioSeconds(recording));
    writeJson(join(run.dir, "words", `${call.id}.transcript.json`), transcript);
  }
}

/** The one run folder of this spike: RUN, else the existing one, else a new timestamped folder. */
function runFolder(requested: string | undefined): string {
  const existing = existsSync(outDir) ? readdirSync(outDir).filter((entry) => existsSync(join(outDir, entry, "ledger.json"))) : [];
  if (requested) {
    if (!/^[\w-]+$/.test(requested) || requested === "dry-run") throw new Error("RUN names a folder under .data/spike/voice/.");
    const others = existing.filter((entry) => entry !== requested);
    if (others.length) throw new Error(`Another run folder already holds this spike's calls (${others.join(", ")}); the cap counts one folder. Nothing was sent.`);
    return requested;
  }
  if (existing.length > 1) throw new Error(`Several run folders exist (${existing.join(", ")}); name one with RUN. Nothing was sent.`);
  return existing[0] ?? new Date().toISOString().replace(/[:.]/g, "-");
}

async function paid(): Promise<void> {
  loadEnvLocal(root);
  const env = process.env;
  const apiKey = env.COMFY_API_KEY?.trim() ?? "";
  const allowanceUsd = readAllowanceUsd(env);
  const refusal = environmentRefusal({ allowanceUsd, apiKeyPresent: !!apiKey });
  if (refusal) throw new Error(refusal);
  const name = runFolder(env.RUN?.trim());
  const run = new Run(name, join(outDir, name));
  mkdirSync(run.dir, { recursive: true });
  run.save();
  log(`RUN=${name}  (${run.dir})`);
  const calls = selectCalls(planCalls(), env.ONLY);
  const firstClipOk = env.FIRST_CLIP_OK === "1";
  const settleMs = Number(env.BALANCE_SETTLE_MS ?? 65_000);
  const read = async (label: string) => {
    const credits = await balance(apiKey);
    run.ledger.readings.push({ at: Date.now(), label, credits });
    run.save();
    log(`balance ${label}: ${credits ?? "not read"}`);
    return credits;
  };

  comfy.config({ credentials: apiKey });
  const clients = { router: comfy.models, cloud: createBackendClient(null, apiKey) as unknown as CloudClient };
  const start = await read("invocation start");
  if (run.ledger.startBalance === null) {
    if (start === null) throw new Error("The balance could not be read, so the cap cannot be measured. Nothing was sent.");
    run.ledger.startBalance = start;
    run.save();
  }
  for (const call of calls) {
    const action = nextAction(call, run.ledger.calls[call.id]);
    if (action.kind === "skip") {
      log(`${call.id}: ${action.reason}`);
      continue;
    }
    if (action.kind === "uncertain") {
      log(`STOP at ${call.id}: ${action.reason}`);
      break;
    }
    const missing = call.needs.filter((id) => run.ledger.calls[id]?.status !== "done");
    if (missing.length) {
      log(`${call.id}: waits for ${missing.join(", ")}`);
      continue;
    }
    if (action.kind === "submit") {
      const order = orderDecision(call, run.ledger, firstClipOk);
      if (!order.ok) {
        log(`${call.id}: held. ${order.reason}`);
        continue;
      }
      const jobs = jobsDecision(admittedJobs(run.ledger));
      if (!jobs.ok) {
        log(`STOP: ${jobs.reason}`);
        break;
      }
      const spent = spentByBalance(run.ledger);
      if (spent === null) {
        log("STOP: no balance reading to measure the cap against.");
        break;
      }
      const cap = capDecision(spent, call.reserveCredits);
      if (!cap.ok) {
        log(`STOP: ${cap.reason}`);
        break;
      }
      log(`${call.id}: ${call.label}; reserved ${call.reserveCredits}, spent so far ${spent} of ${SPIKE_CAP_CREDITS}`);
    } else log(`${call.id}: collecting the saved job`);
    const started = Date.now();
    try {
      await runCall(run, call, clients, apiKey);
    } catch (error) {
      const record = run.ledger.calls[call.id];
      if (record?.status === "submitting") run.save({ ...record, message: `uncertain: ${describe(error)}` });
      log(`${call.id}: ${describe(error)}`);
    }
    const record = run.ledger.calls[call.id];
    log(`${call.id}: ${record?.status ?? "not recorded"}${record?.message ? ` (${record.message})` : ""}, ${((Date.now() - started) / 1000).toFixed(1)} s`);
    if (record?.sent && record.status !== "submitting") {
      await new Promise((done) => setTimeout(done, settleMs));
      await read(`after ${call.id}`);
    }
    if (record && record.status !== "done") {
      log(`STOP after ${call.id}: it did not finish; nothing more runs in this invocation.`);
      break;
    }
  }
  const spent = spentByBalance(run.ledger);
  console.log(`\n${readingsTable(run.ledger)}\n`);
  console.log(`Spent by the balance: ${spent ?? "?"} of ${SPIKE_CAP_CREDITS} credits; ${admittedJobs(run.ledger)} of ${MAX_JOBS} jobs sent.`);
  const month = monthNotes(spent ?? 0, allowanceUsd * CREDITS_PER_USD);
  console.log(`Month: about ${month.percent} percent of the operator ceiling by the balance${month.notes.length ? `; ${month.notes.join("; ")}` : ""}.`);
}

async function main(): Promise<void> {
  if (process.env.MEASURE === "1") {
    const name = process.env.RUN?.trim();
    if (!name) throw new Error("MEASURE=1 needs RUN=<run folder>.");
    await measure(root, join(outDir, name));
    return;
  }
  if (process.env.PAID === "1") return paid();
  return dryRun();
}

main().catch((error) => {
  // The message only: never an error object, which could carry request details.
  console.error("FAILED:", error instanceof Error ? error.message : String(error));
  process.exit(1);
});
