/**
 * Workflow executor: runs an API-format ComfyUI workflow plus its slot sidecar through `@comfyorg/sdk`
 * against the backend its recipe snapshot is bound to (Comfy Cloud, a deployment, or a self-hosted
 * ComfyUI through the v2 proxy); jobs saved before backends existed use the COMFY_BASE_URL client
 * (blank means Comfy Cloud). Submits once with the job id as idempotency key,
 * saves the provider job id immediately, polls authoritatively, and copies verified outputs locally
 * before the signed URLs expire.
 * @packageDocumentation
 */
import {
  BlobNotFound,
  Comfy,
  ComfyError,
  Forbidden,
  HashMismatch,
  IdempotencyKeyReuse,
  InsufficientCredits,
  InvalidWorkflow,
  MissingAsset,
  MissingCredentials,
  NotFound,
  QueueFull,
  Unauthorized,
} from "@comfyorg/sdk";
import { access, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultWorkflowsDir } from "@creator-lab/recipes/workflows-dir";
import {
  applySlots,
  audioSlotNames,
  capabilityMedia,
  coveringLength,
  imageSlotNames,
  ratioValue,
  recipePartnerNodes,
  sidecarProblems,
  slotDefault,
  snapLength,
  WorkflowGraphSchema,
  type SlotValue,
  type WorkflowGraph,
  type WorkflowRecipe,
} from "@creator-lab/core/catalog";
import { MAX_TRANSCRIPT_SECONDS } from "@creator-lab/core/domain/transcript";
import { fitImage } from "./image-prep";
import {
  ExecutorFailure,
  absoluteInput,
  backoffMs,
  claimForSubmit,
  failJob,
  jobError,
  loadJob,
  patchJob,
  save,
  toJobError,
} from "./jobs";
import {
  commitOutput,
  decodedAudioSeconds,
  EMPTY_OUTPUT_NOTICE,
  extractAudioFlac,
  isEmptyOutput,
  outputLocation,
  sha256,
  tempBeside,
  type OutputExpectation,
} from "./media";
import { MAX_TRANSCRIPT_OUTPUT_BYTES, transcriptFromWorkflow } from "./transcript-output";
import type {
  CancelOutcome,
  EstimateOutcome,
  Executor,
  GenerationInput,
  GenerationRequest,
  Job,
  JobError,
  JobMetrics,
  JobStorePort,
  PollOutcome,
  RetrieveDestination,
  RetrieveOutcome,
  RetrievedFile,
  SubmitOutcome,
} from "./types";
import type { JobUpdate } from "@creator-lab/core/domain/job";
import { usdToCredits } from "./allowance";

/**
 * The slice of the SDK this executor uses; tests substitute a fake with recorded responses.
 * `apiKey` on submit authenticates partner (API) nodes inside the workflow (the SDK sends it once as
 * `extra_data.api_key_comfy_org` and never logs or keeps it); it is sent only to Comfy Cloud and only
 * for a graph that declares partner nodes.
 */
export interface WorkflowClient {
  workflows: { fromJson(graph: Record<string, unknown>): WorkflowHandle };
  assets: { fromFile(path: string): unknown };
  submit(workflow: WorkflowHandle, options: { idempotencyKey: string; apiKey?: string }): Promise<CloudJobHandle>;
  jobs: { get(jobId: string): Promise<CloudJobHandle> };
}

export interface WorkflowHandle {
  json: Record<string, unknown>;
  setInput(nodeId: string, field: string, value: unknown): void;
}

export interface CloudJobHandle {
  readonly id: string;
  readonly status: string;
  readonly error: unknown;
  readonly queuePosition: number | null;
  readonly metrics: unknown;
  getOutputs(nodeId: string): CloudOutputHandle[];
  cancel(): Promise<unknown>;
}

export interface CloudOutputHandle {
  readonly type: string;
  readonly contentType: string;
  toFile(path: string): Promise<string>;
}

/** The real SDK client; COMFY_BASE_URL decides Cloud, a deployment, or a local proxy. */
export function createWorkflowClient(apiKey: string | undefined): WorkflowClient {
  return new Comfy({ apiKey: apiKey || undefined, clientInfo: "ai-creator-lab" });
}

/**
 * An SDK client for one backend. The SDK takes its base URL from COMFY_BASE_URL at construction
 * only, so the variable is set for the synchronous constructor call and restored right after;
 * COMFY_API_KEY is hidden the same way so the key goes only where `apiKey` sends it. Pass no key for
 * a self-hosted ComfyUI. `baseUrl` null means Comfy Cloud.
 */
export function createBackendClient(baseUrl: string | null, apiKey: string | undefined): WorkflowClient {
  const saved = { base: process.env.COMFY_BASE_URL, key: process.env.COMFY_API_KEY };
  try {
    if (baseUrl) process.env.COMFY_BASE_URL = baseUrl;
    else delete process.env.COMFY_BASE_URL;
    delete process.env.COMFY_API_KEY;
    return new Comfy({ apiKey: apiKey || undefined, clientInfo: "ai-creator-lab" });
  } finally {
    if (saved.base === undefined) delete process.env.COMFY_BASE_URL;
    else process.env.COMFY_BASE_URL = saved.base;
    if (saved.key === undefined) delete process.env.COMFY_API_KEY;
    else process.env.COMFY_API_KEY = saved.key;
  }
}

/** One backend a bound recipe runs on. */
export interface WorkflowTarget {
  client: WorkflowClient;
  label: string;
  /**
   * Whether this recipe runs here for no Comfy credits: a self-hosted ComfyUI whose last probe
   * cleared it (no partner node). Anything else reserves the recipe's ceiling.
   */
  freeFor(recipeId: string): boolean;
  /**
   * The Comfy key for partner nodes in a graph, on Comfy Cloud only; absent on every other backend,
   * where a graph with partner nodes is refused. A function, so the key is never a field of a value
   * that could be logged or serialized.
   */
  partnerKey?: () => string | undefined;
}

/** "Partner node X" / "partner nodes X, Y", for refusals. */
function partnerList(nodes: readonly string[]): string {
  return `partner node${nodes.length === 1 ? "" : "s"} ${nodes.join(", ")}`;
}

/** Text with every occurrence of a secret replaced, for error messages built from a provider's words. */
export function withoutSecret(text: string, secret: string | undefined): string {
  return secret && secret.length >= 8 ? text.split(secret).join("[redacted]") : text;
}

const RECOVERY_WINDOW_MS = 23 * 60 * 60 * 1000;

/** Deterministic default seed so a recovered submission sends exactly the same graph. */
export function seedFromId(id: string): number {
  return Number.parseInt(id.replaceAll("-", "").slice(0, 8), 16);
}

/**
 * What a run must deliver: a picture, a clip, or speech checked by `commitOutput`, or a transcript
 * (a word list with times, read by `transcriptFromWorkflow`).
 */
export type WorkflowExpectation = OutputExpectation | { media: "transcript" };

export interface WorkflowPlan {
  values: Record<string, SlotValue>;
  images: { slot: string; path: string }[];
  /**
   * The recording on the sidecar's audio slot: the voice sample for text to speech, or the recording
   * a transcription listens to (a take's MP4 is sent as its sound, in FLAC).
   */
  audio?: { slot: string; path: string };
  width?: number;
  height?: number;
  length?: number;
  expectation: WorkflowExpectation;
}

function invalid(message: string): ExecutorFailure {
  return new ExecutorFailure(jobError("invalid", message));
}

function numeric(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function pickSize(recipe: WorkflowRecipe, input: GenerationInput, graph: WorkflowGraph): { width?: number; height?: number } {
  const { sidecar } = recipe;
  if (!sidecar.slots.width || !sidecar.slots.height) return {};
  if (input.width !== undefined || input.height !== undefined) {
    if (input.width === undefined || input.height === undefined) throw invalid("Give both width and height.");
    return { width: input.width, height: input.height };
  }
  const sizes = sidecar.limits.sizes ?? recipe.limits.sizes ?? [];
  if (input.aspectRatio) {
    const ratio = ratioValue(input.aspectRatio);
    const match = sizes.find(([width, height]) => Math.abs(width / height - ratio) < ratio * 0.02);
    if (!match) throw invalid(`${recipe.title} has no preset size for ${input.aspectRatio}.`);
    return { width: match[0], height: match[1] };
  }
  return {
    width: recipe.defaults.width ?? numeric(slotDefault(sidecar, graph, "width")),
    height: recipe.defaults.height ?? numeric(slotDefault(sidecar, graph, "height")),
  };
}

/**
 * Resolves semantic inputs into slot values for one recipe, validating counts, sizes, and lengths.
 * Image slots carry local paths here; the executor swaps them for uploaded asset handles.
 */
export function planWorkflow(recipe: WorkflowRecipe, input: GenerationInput, graph: WorkflowGraph, fallbackSeed: number): WorkflowPlan {
  const { sidecar } = recipe;
  const media = capabilityMedia(recipe.capability);
  if (media === "text") throw invalid("Text workflows are not supported by this executor yet.");
  const transcribes = media === "transcript";
  const values: Record<string, SlotValue> = {};
  // A transcription node takes no prompt; the script's lines (the request's prompt) are kept only
  // when the graph has somewhere to put them.
  if (sidecar.slots.prompt) values.prompt = input.prompt;
  else if (!transcribes) throw invalid(`${recipe.title} has no prompt slot.`);

  const imageSlots = imageSlotNames(sidecar);
  if (input.images.length !== imageSlots.length) {
    throw invalid(`${recipe.title} takes ${imageSlots.length} reference image${imageSlots.length === 1 ? "" : "s"}; ${input.images.length} given.`);
  }
  const images = imageSlots.map((slot, index) => ({ slot, path: input.images[index] }));

  const audioSlots = audioSlotNames(sidecar);
  if (audioSlots.length > 1) throw invalid(`${recipe.title} has more than one audio slot.`);
  if (transcribes && audioSlots.length !== 1) throw invalid(`${recipe.title} has no audio slot for the recording to transcribe.`);
  if (audioSlots.length === 1 && !input.audio) throw invalid(transcribes ? `${recipe.title} needs the recording to transcribe.` : `${recipe.title} needs a voice sample (an audio reference).`);
  const audio = audioSlots.length === 1 && input.audio ? { slot: audioSlots[0], path: input.audio } : undefined;

  const { width, height } = pickSize(recipe, input, graph);
  if (width !== undefined && height !== undefined) {
    const multiple = sidecar.limits.multipleOf;
    const sizes = sidecar.limits.sizes;
    if (multiple ? width % multiple !== 0 || height % multiple !== 0 : sizes && !sizes.some(([w, h]) => w === width && h === height)) {
      throw invalid(`${width}x${height} is not a size ${recipe.title} supports.`);
    }
    values.width = width;
    values.height = height;
  }

  let length: number | undefined;
  if (sidecar.slots.length) {
    const rule = sidecar.limits.length?.rule;
    const max = sidecar.limits.length?.max;
    const fps = sidecar.limits.fps ?? recipe.limits.fps;
    if (input.length !== undefined) {
      if (snapLength(input.length, rule, max) !== input.length) throw invalid(`A length of ${input.length} frames breaks the ${rule} rule${max ? ` or the ${max}-frame limit` : ""}.`);
      length = input.length;
    } else if (input.durationSeconds !== undefined && fps && sidecar.limits.length?.cover) {
      // The supplied recording sets the length: cover it, and refuse rather than cut it.
      length = coveringLength(input.durationSeconds, fps, rule);
      if (max !== undefined && length > max) {
        throw invalid(`${input.durationSeconds} s needs ${length} frames; ${recipe.title} makes at most ${max} (${(max / fps).toFixed(2)} s) in one run, so a longer recording is made as a chained recording.`);
      }
    } else if (input.durationSeconds !== undefined && fps) {
      length = snapLength(input.durationSeconds * fps, rule, max);
    } else {
      length = recipe.defaults.length ?? sidecar.limits.length?.default ?? numeric(slotDefault(sidecar, graph, "length"));
    }
    if (length !== undefined) values.length = length;
  }

  if (sidecar.slots.seed) values.seed = input.seed ?? fallbackSeed;

  const reserved = new Set(["prompt", "width", "height", "length", "seed", ...imageSlots, ...audioSlots]);
  for (const [name, value] of Object.entries(input.slots ?? {})) {
    if (reserved.has(name)) throw invalid(`Set ${name} through its own field, not as an extra slot.`);
    if (!sidecar.slots[name]) throw invalid(`${recipe.title} has no slot named ${name}.`);
    values[name] = value;
  }

  const expectation: WorkflowExpectation =
    media === "image"
      ? { media, width, height }
      : media === "audio" || media === "transcript"
        ? { media }
        : { media, width, height, frames: length, fps: sidecar.limits.fps ?? recipe.limits.fps };
  return { values, images, audio, width, height, length, expectation };
}

/** The file extension a save node writes: SaveAudioMP3 makes MP3, SaveAudio FLAC. */
export function audioExtension(graph: WorkflowGraph, outputNode: string): "flac" | "mp3" | "wav" {
  const classType = graph[outputNode]?.class_type ?? "";
  if (classType === "SaveAudioMP3") return "mp3";
  if (classType === "SaveAudioAdvanced") {
    const format = graph[outputNode]?.inputs.format;
    if (format === "mp3") return "mp3";
    if (format === "wav") return "wav";
  }
  return "flac";
}

/** Maps a Cloud job status to the job record's status. */
export function cloudStatus(status: string): "queued" | "running" | "retrieving" | "failed" {
  if (status === "succeeded" || status === "completed") return "retrieving";
  if (status === "queued" || status === "pending") return "queued";
  if (["failed", "canceled", "cancelled", "expired", "error"].includes(status)) return "failed";
  return "running";
}

function cloudJobError(status: string, error: unknown): JobError {
  const detail = error && typeof error === "object" ? (error as Record<string, unknown>) : {};
  const where = typeof detail.class_type === "string" ? ` in ${detail.class_type}${typeof detail.node_id === "string" ? ` (node ${detail.node_id})` : ""}` : "";
  const message = typeof detail.message === "string" ? `: ${detail.message.slice(0, 300)}` : ".";
  if (status === "expired") return jobError("provider", "Comfy expired this job before it finished.", true, "expired");
  if (status === "canceled" || status === "cancelled") return jobError("provider", "This job was canceled in Comfy.", false, "canceled");
  return jobError("provider", `Comfy could not run the workflow${where}${message}`, false, typeof detail.code === "string" ? detail.code : undefined);
}

type Classified = { outcome: "failed"; error: JobError } | { outcome: "uncertain"; notice: string };

/** Decides whether a submit error proves nothing ran (failed) or leaves the outcome unknown (uncertain). */
export function classifySubmitError(cause: unknown): Classified {
  if (cause instanceof InsufficientCredits) return { outcome: "failed", error: jobError("budget", "Your Comfy account needs more credits before this workflow can run.") };
  if (cause instanceof Unauthorized || cause instanceof Forbidden || cause instanceof MissingCredentials) {
    return { outcome: "failed", error: jobError("provider", "Comfy rejected the API key, or this account cannot run workflows (API access needs a paid Cloud plan).") };
  }
  if (cause instanceof InvalidWorkflow || cause instanceof MissingAsset || cause instanceof HashMismatch || cause instanceof BlobNotFound) {
    return { outcome: "failed", error: jobError("invalid", `Comfy rejected the workflow: ${cause.message.slice(0, 300)}`) };
  }
  if (cause instanceof QueueFull) return { outcome: "failed", error: jobError("provider", "Comfy's queue is full. Try again in a minute.", true, "queue_full") };
  if (cause instanceof ComfyError && cause.httpStatus !== undefined && cause.httpStatus >= 400 && cause.httpStatus < 500) {
    return { outcome: "failed", error: jobError("provider", `Comfy refused the submission: ${cause.message.slice(0, 300)}`, false, cause.code) };
  }
  return {
    outcome: "uncertain",
    notice: "The submission's result is unknown. It will be checked with the same idempotency key before anything is sent again.",
  };
}

export interface WorkflowExecutorOptions {
  jobs: JobStorePort;
  /** Relative reference image paths resolve against this folder (the data directory). */
  mediaRoot?: string;
  /** The COMFY_BASE_URL client, for recipes not bound to a backend (jobs saved before backends existed, tests). */
  client?: WorkflowClient;
  /** The partner-node key for `client`, set only when that client is Comfy Cloud (see `WorkflowTarget.partnerKey`). */
  partnerKey?: () => string | undefined;
  /** The client for a recipe snapshot's `backendId`; undefined when that backend is gone or unusable. */
  targets?: (backendId: string) => WorkflowTarget | undefined;
  /** Folder holding `*.api.json` files; defaults to `<cwd>/workflows`. */
  workflowsDir?: string;
  now?: () => number;
  /** How long a `submitting` job may sit before poll treats it as abandoned. */
  staleSubmitMs?: number;
}

/**
 * A video ceiling stated for the default frame count, scaled to the frames asked for: a 10 s LTX clip
 * reserves twice the 5 s ceiling. Image recipes and recipes with no length keep the ceiling as stated.
 */
export function scaleByLength(ceilingUsd: number, length: SlotValue | undefined, defaultLength: number | undefined): number {
  if (typeof length !== "number" || !defaultLength || length === defaultLength) return ceilingUsd;
  return Math.round(ceilingUsd * (length / defaultLength) * 100) / 100;
}

/**
 * A transcription ceiling stated per minute of audio, for every started minute of the recording
 * (the safe reading of a per-minute price): a take of up to 60 s reserves it once. Kept to a hundredth
 * of a cent, so a sub-cent ceiling is never rounded away.
 */
export function scaleByMinutes(ceilingUsd: number, seconds: number): number {
  return Math.round(ceilingUsd * Math.max(1, Math.ceil(seconds / 60 - 1e-9)) * 10_000) / 10_000;
}

/** The decoded length of the recording a transcription listens to, refusing one past a transcript's limit. */
async function recordingSeconds(path: string): Promise<number> {
  const seconds = await decodedAudioSeconds(path).catch(() => {
    throw invalid("The recording to transcribe has no sound that can be read. Check that it has an audio track and that ffmpeg is installed.");
  });
  if (!(seconds > 0)) throw invalid("The recording to transcribe has no sound.");
  if (seconds > MAX_TRANSCRIPT_SECONDS) throw invalid(`The recording is ${Math.round(seconds)} s; a transcription takes up to ${MAX_TRANSCRIPT_SECONDS} s.`);
  return seconds;
}

export class WorkflowExecutor implements Executor {
  readonly kind = "workflow" as const;
  private readonly jobs: JobStorePort;
  private readonly mediaRoot: string;
  private readonly client: WorkflowClient | undefined;
  private readonly defaultPartnerKey: (() => string | undefined) | undefined;
  private readonly targets: ((backendId: string) => WorkflowTarget | undefined) | undefined;
  private readonly workflowsDir: string;
  private readonly now: () => number;
  private readonly staleSubmitMs: number;
  private readonly pollCounts = new Map<string, number>();

  constructor(options: WorkflowExecutorOptions) {
    this.jobs = options.jobs;
    this.mediaRoot = options.mediaRoot ?? process.cwd();
    this.client = options.client;
    this.defaultPartnerKey = options.partnerKey;
    this.targets = options.targets;
    this.workflowsDir = options.workflowsDir ?? defaultWorkflowsDir();
    this.now = options.now ?? Date.now;
    this.staleSubmitMs = options.staleSubmitMs ?? 120_000;
  }

  /** Whether a recipe snapshot can run here: its bound backend is usable, or the default client exists. */
  canRun(recipe: { backendId?: string }): boolean {
    return recipe.backendId ? !!this.targets?.(recipe.backendId) : !!this.client;
  }

  async estimate(request: GenerationRequest): Promise<EstimateOutcome> {
    try {
      const recipe = this.recipeOf(request);
      const input = absoluteInput(request.input, this.mediaRoot);
      const plan = planWorkflow(recipe, input, await this.loadGraph(recipe), 0);
      this.partnerKeyFor(recipe);
      const target = recipe.backendId ? this.targets?.(recipe.backendId) : undefined;
      if (target?.freeFor(recipe.id) && !recipePartnerNodes(recipe).length) return { kind: "free", note: "Your own ComfyUI: no Comfy credits." };
      if (recipe.ceilingUsd === undefined) return { kind: "unquoted", ceilingUsd: null, note: recipe.costHint };
      const usd =
        plan.expectation.media === "transcript" && plan.audio
          ? scaleByMinutes(recipe.ceilingUsd, await recordingSeconds(plan.audio.path))
          : scaleByLength(recipe.ceilingUsd, plan.values.length, recipe.defaults.length ?? recipe.sidecar.limits.length?.default);
      return { kind: "quoted", usd, credits: usdToCredits(usd), source: "hint", note: recipe.costHint };
    } catch (cause) {
      return { kind: "rejected", error: toJobError(cause) };
    }
  }

  async submit(job: Job): Promise<SubmitOutcome> {
    let claimed: Job | undefined;
    try {
      const recipe = this.recipeOf(job.request);
      const graph = await this.loadGraph(recipe);
      const input = absoluteInput(job.request.input, this.mediaRoot);
      planWorkflow(recipe, input, graph, 0);
      // A graph with partner nodes goes to Comfy Cloud only, with the key; refused before any claim.
      this.partnerKeyFor(recipe);
      for (const path of input.images) {
        await access(path).catch(() => {
          throw invalid("A reference image file is missing.");
        });
      }
      if (input.audio) {
        await access(input.audio).catch(() => {
          throw invalid(capabilityMedia(recipe.capability) === "transcript" ? "The recording to transcribe is missing." : "The voice sample file is missing.");
        });
      }
      claimed = claimForSubmit(this.jobs, job, this.now());
      if (!claimed) return { kind: "existing", job: loadJob(this.jobs, job.id) };
      return await this.dispatch(claimed, graph);
    } catch (cause) {
      const error = toJobError(cause);
      const current = this.jobs.get(job.id);
      if (current && error.code !== "conflict" && (current.status === "submitting" || (!claimed && current.status === "queued"))) {
        return { kind: "failed", job: failJob(this.jobs, current, error, this.now()), error };
      }
      return { kind: "failed", job: current ?? null, error };
    }
  }

  async poll(jobId: string): Promise<PollOutcome> {
    const job = loadJob(this.jobs, jobId);
    if (job.status === "completed") return { kind: "completed", job };
    if (job.status === "failed") return { kind: "failed", job, error: job.error };
    if (job.status === "retrieving") return { kind: "ready", job };
    if (job.status === "submitting" && this.now() - job.updatedAt < this.staleSubmitMs) {
      return { kind: "pending", job, retryAfterMs: 5000, queuePosition: null };
    }
    if (job.providerRef) return this.observe(job);
    return this.recover(job);
  }

  async retrieve(jobId: string, destination: RetrieveDestination): Promise<RetrieveOutcome> {
    const job = loadJob(this.jobs, jobId);
    if (job.status === "failed") return { kind: "failed", job, error: job.error };
    if (job.status === "completed" || (job.status === "retrieving" && job.retrieved.length > 0)) return { kind: "completed", job, metrics: null };
    if (job.status !== "retrieving" || !job.providerRef) return { kind: "not_ready", job };
    const recipe = this.recipeOf(job.request);
    let handle: CloudJobHandle;
    try {
      handle = await this.clientOf(recipe).jobs.get(job.providerRef);
    } catch (cause) {
      if (cause instanceof NotFound) return this.retrieveFailed(job, jobError("provider", "Comfy no longer has this job's outputs; they expire after a few hours.", false, "expired"));
      return this.retrieveFailed(job, jobError("provider", "Comfy could not be reached to collect the outputs. Retrieval will retry.", true));
    }
    const outputs = handle.getOutputs(recipe.sidecar.outputNode);
    if (!outputs.length) {
      return this.retrieveFailed(job, jobError("provider", `The workflow finished without an output on node ${recipe.sidecar.outputNode}.`));
    }
    try {
      const graph = await this.loadGraph(recipe);
      const plan = planWorkflow(recipe, absoluteInput(job.request.input, this.mediaRoot), graph, seedFromId(job.id));
      const { expectation } = plan;
      if (expectation.media === "transcript") {
        const file = await this.collectTranscript(job, recipe, handle, outputs[0], destination, plan.audio?.path);
        const recorded = patchJob(this.jobs, loadJob(this.jobs, job.id), { retrieved: [file], notice: null }, this.now());
        this.pollCounts.delete(job.id);
        return { kind: "completed", job: recorded, metrics: readMetrics(handle.metrics) };
      }
      const extension = expectation.media === "video" ? "mp4" : expectation.media === "audio" ? audioExtension(graph, recipe.sidecar.outputNode) : "png";
      const saved: RetrievedFile[] = [];
      for (const [index, output] of outputs.entries()) {
        const { absolute, relative } = outputLocation(destination, `${job.id}-${index}.${extension}`);
        const temporary = await tempBeside(absolute);
        try {
          await output.toFile(temporary);
        } catch {
          await rm(temporary, { force: true });
          throw new ExecutorFailure(jobError("provider", "An output download from Comfy did not finish. Retrieval will retry.", true));
        }
        saved.push(await commitOutput(temporary, absolute, relative, expectation));
      }
      const recorded = patchJob(this.jobs, loadJob(this.jobs, job.id), { retrieved: saved, notice: null }, this.now());
      this.pollCounts.delete(job.id);
      return { kind: "completed", job: recorded, metrics: readMetrics(handle.metrics) };
    } catch (cause) {
      return this.retrieveFailed(job, toJobError(cause));
    }
  }

  async cancel(jobId: string): Promise<CancelOutcome> {
    try {
      const job = loadJob(this.jobs, jobId);
      if (job.status === "completed" || job.status === "failed" || job.status === "retrieving") return { kind: "too_late", job };
      if (!job.providerRef) return { kind: "failed", error: jobError("conflict", "This submission is not confirmed yet, so it cannot be canceled. Check again shortly.", true) };
      const handle = await this.clientOf(this.recipeOf(job.request)).jobs.get(job.providerRef);
      await handle.cancel();
      const error = jobError("invalid", "Canceled before it finished.", false, "canceled");
      return { kind: "canceled", job: failJob(this.jobs, job, error, this.now()) };
    } catch (cause) {
      return { kind: "failed", error: toJobError(cause, "The cancel request did not reach Comfy.") };
    }
  }

  private recipeOf(request: Pick<GenerationRequest, "recipe">): WorkflowRecipe {
    if (request.recipe.kind !== "workflow") throw invalid("The workflow executor runs workflow recipes only.");
    return request.recipe;
  }

  /** The client for a recipe snapshot: its bound backend's, else the COMFY_BASE_URL client. */
  private clientOf(recipe: WorkflowRecipe): WorkflowClient {
    if (recipe.backendId) {
      const target = this.targets?.(recipe.backendId);
      if (!target) throw new ExecutorFailure(jobError("invalid", "The backend this generation was made for is no longer usable. Check Backends in Settings.", true));
      return target.client;
    }
    if (!this.client) throw new ExecutorFailure(jobError("invalid", "No Comfy client is configured. Add a Comfy API key in Settings."));
    return this.client;
  }

  /**
   * The key a graph's partner nodes need, or undefined for a graph without them. A graph with
   * partner nodes runs on Comfy Cloud only (TASKS B26): on any other backend, or without a key, it
   * is refused here, before anything is sent.
   */
  private partnerKeyFor(recipe: WorkflowRecipe): string | undefined {
    const partners = recipePartnerNodes(recipe);
    if (!partners.length) return undefined;
    const source = recipe.backendId ? this.targets?.(recipe.backendId)?.partnerKey : this.defaultPartnerKey;
    const key = source?.()?.trim();
    if (!key) {
      throw invalid(`${recipe.title} uses ${partnerList(partners)}, so it runs on Comfy Cloud only, with a Comfy API key; on any other server it would bill the Comfy account signed in there.`);
    }
    return key;
  }

  /**
   * Reads a transcription's word list (`words`, on the output node) and plain text (the sidecar's
   * `textNode`, when it has one) and writes them as this app's transcript JSON, the same kind of
   * file the mock makes. A download that did not finish is retried; a result without word
   * timestamps or without words fails for good (`transcriptFromWorkflow`).
   */
  private async collectTranscript(job: Job, recipe: WorkflowRecipe, handle: CloudJobHandle, words: CloudOutputHandle, destination: RetrieveDestination, recording: string | undefined): Promise<RetrievedFile> {
    const scratch = await mkdtemp(join(tmpdir(), "acl-transcript-"));
    try {
      const wordsJson = await readTextOutput(words, join(scratch, "words.json"));
      const [textOutput] = recipe.sidecar.textNode ? handle.getOutputs(recipe.sidecar.textNode) : [];
      const text = textOutput ? await readTextOutput(textOutput, join(scratch, "text.txt")) : undefined;
      // The recording was read at submit; should it be unreadable now, the last word's end stands in.
      const seconds = recording ? await recordingSeconds(recording).catch(() => undefined) : undefined;
      const transcript = transcriptFromWorkflow(wordsJson, text, seconds);
      const bytes = Buffer.from(JSON.stringify(transcript, null, 2), "utf8");
      const { absolute, relative } = outputLocation(destination, `${job.id}-0.json`);
      const temporary = await tempBeside(absolute);
      try {
        await writeFile(temporary, bytes);
        await rename(temporary, absolute);
      } finally {
        await rm(temporary, { force: true });
      }
      return {
        relativePath: relative,
        mime: "application/json",
        width: 0,
        height: 0,
        sha256: sha256(bytes),
        transcription: { durationSeconds: transcript.durationSeconds, wordCount: transcript.words.length, language: transcript.language },
      };
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }

  private async loadGraph(recipe: WorkflowRecipe): Promise<WorkflowGraph> {
    let raw: string;
    try {
      raw = await readFile(join(this.workflowsDir, recipe.file), "utf8");
    } catch {
      throw invalid(`The workflow file ${recipe.file} is missing.`);
    }
    const graph = WorkflowGraphSchema.parse(JSON.parse(raw));
    const problems = sidecarProblems(recipe.sidecar, graph);
    if (problems.length) throw invalid(`The ${recipe.file} sidecar does not match the workflow. ${problems.join(" ")}`);
    return graph;
  }

  /** Builds the graph, uploads images lazily through the SDK, and submits with the job id as key. */
  private async dispatch(job: Job, graph?: WorkflowGraph): Promise<SubmitOutcome> {
    const recipe = this.recipeOf(job.request);
    const workflowGraph = graph ?? (await this.loadGraph(recipe));
    const plan = planWorkflow(recipe, absoluteInput(job.request.input, this.mediaRoot), workflowGraph, seedFromId(job.id));
    const client = this.clientOf(recipe);
    const partnerKey = this.partnerKeyFor(recipe);
    const transcribes = plan.expectation.media === "transcript";
    const scratch = (recipe.fitImages && plan.images.length) || (transcribes && plan.audio) ? await mkdtemp(join(tmpdir(), "acl-fit-")) : undefined;
    try {
      const workflow = client.workflows.fromJson(structuredClone(workflowGraph));
      const values: Record<string, SlotValue> = { ...plan.values };
      for (const image of plan.images) {
        let path = image.path;
        if (scratch && recipe.fitImages && plan.width && plan.height) {
          path = join(scratch, `${image.slot}.png`);
          await fitImage(image.path, plan.width, plan.height, path).catch(() => {
            throw invalid("A reference image could not be read as an image.");
          });
        }
        values[image.slot] = client.assets.fromFile(path) as object;
      }
      if (plan.audio) {
        let path = plan.audio.path;
        // A transcription hears the recording's sound only: a take's MP4 (H.264 with AAC) goes to
        // LoadAudio as mono FLAC, as the December 17 runs sent it, never as the video file.
        if (scratch && transcribes) {
          path = join(scratch, "recording.flac");
          await extractAudioFlac(plan.audio.path, path).catch(() => {
            throw invalid("The recording's sound could not be read for transcription. Check that it has an audio track and that ffmpeg is installed.");
          });
        }
        values[plan.audio.slot] = client.assets.fromFile(path) as object;
      }
      applySlots(workflow, recipe.sidecar, values);
      let handle: CloudJobHandle;
      try {
        handle = await client.submit(workflow, partnerKey ? { idempotencyKey: job.id, apiKey: partnerKey } : { idempotencyKey: job.id });
      } catch (cause) {
        return await this.submitFailed(job, cause, partnerKey);
      }
      let saved: Job;
      try {
        saved = this.saveObservation(loadJob(this.jobs, job.id), handle);
      } catch {
        // Comfy accepted the job but it could not be recorded; leave it for poll to resolve with the same key.
        return { kind: "uncertain", job: this.jobs.get(job.id) ?? job };
      }
      return saved.status === "failed" ? { kind: "failed", job: saved, error: saved.error } : { kind: "accepted", job: saved };
    } finally {
      if (scratch) await rm(scratch, { recursive: true, force: true });
    }
  }

  private async submitFailed(job: Job, cause: unknown, partnerKey?: string): Promise<SubmitOutcome> {
    if (cause instanceof IdempotencyKeyReuse) {
      const fresh = loadJob(this.jobs, job.id);
      if (fresh.providerRef) {
        const handle = await this.clientOf(this.recipeOf(fresh.request)).jobs.get(fresh.providerRef);
        const saved = this.saveObservation(fresh, handle);
        return saved.status === "failed" ? { kind: "failed", job: saved, error: saved.error } : { kind: "accepted", job: saved };
      }
      const notice = "Comfy already received this submission, but its job id was not saved. It will not be sent again; check your Comfy job history.";
      return { kind: "uncertain", job: this.save(fresh, { status: "uncertain", notice }) };
    }
    const classified = classifySubmitError(cause);
    const current = loadJob(this.jobs, job.id);
    if (classified.outcome === "failed") {
      // The provider's words go into the job record; the partner key never does, even if echoed back.
      const error = { ...classified.error, message: withoutSecret(classified.error.message, partnerKey) };
      return { kind: "failed", job: failJob(this.jobs, current, error, this.now()), error };
    }
    return { kind: "uncertain", job: this.save(current, { status: "uncertain", notice: classified.notice }) };
  }

  /** Resolves a submission with no saved provider id: resend under the same key, which Comfy never runs twice. */
  private async recover(job: Job): Promise<PollOutcome> {
    if (this.now() - job.createdAt > RECOVERY_WINDOW_MS) {
      const notice = "This submission could not be confirmed within a day and its idempotency key has expired. Check your Comfy job history before generating again.";
      const saved = job.notice === notice && job.status === "uncertain" ? job : this.save(job, { status: "uncertain", notice });
      return { kind: "uncertain", job: saved, retryAfterMs: 60 * 60_000 };
    }
    const claimed = this.save(job, { status: "submitting", notice: null });
    const outcome = await this.dispatch(claimed).catch(async (cause: unknown): Promise<SubmitOutcome> => {
      const error = toJobError(cause);
      const current = loadJob(this.jobs, job.id);
      return { kind: "failed", job: failJob(this.jobs, current, error, this.now()), error };
    });
    if (outcome.kind === "failed") return { kind: "failed", job: outcome.job ?? (loadJob(this.jobs, job.id)), error: outcome.error };
    if (outcome.kind === "uncertain") return { kind: "uncertain", job: outcome.job, retryAfterMs: this.nextDelay(job.id) };
    return this.toPoll(outcome.job);
  }

  private async observe(job: Job): Promise<PollOutcome> {
    let handle: CloudJobHandle;
    try {
      handle = await this.clientOf(this.recipeOf(job.request)).jobs.get(job.providerRef!);
    } catch (cause) {
      if (cause instanceof NotFound) {
        const error = jobError("provider", "Comfy no longer knows this job; it may have expired.", false, "not_found");
        return { kind: "failed", job: failJob(this.jobs, job, error, this.now()), error };
      }
      return { kind: "pending", job, retryAfterMs: this.nextDelay(job.id), queuePosition: null };
    }
    const saved = this.saveObservation(job, handle);
    return this.toPoll(saved, handle.queuePosition);
  }

  private toPoll(job: Job, queuePosition: number | null = null): PollOutcome {
    if (job.status === "retrieving") return { kind: "ready", job };
    if (job.status === "failed") return { kind: "failed", job, error: job.error };
    if (job.status === "completed") return { kind: "completed", job };
    if (job.status === "uncertain") return { kind: "uncertain", job, retryAfterMs: this.nextDelay(job.id) };
    return { kind: "pending", job, retryAfterMs: this.nextDelay(job.id), queuePosition };
  }

  private nextDelay(jobId: string): number {
    const attempt = this.pollCounts.get(jobId) ?? 0;
    this.pollCounts.set(jobId, attempt + 1);
    return backoffMs(attempt);
  }

  /** The partner key this job's submission carried, if any, without refusing (for redaction only). */
  private sentPartnerKey(job: Job): string | undefined {
    try {
      return this.partnerKeyFor(this.recipeOf(job.request));
    } catch {
      return undefined;
    }
  }

  /** Saves the provider id and the observed state together, the moment they are known. */
  private saveObservation(job: Job, handle: CloudJobHandle): Job {
    const status = cloudStatus(handle.status);
    if (status === job.status && handle.id === job.providerRef) return job;
    if (status === "failed") {
      const error = cloudJobError(handle.status, handle.error);
      return this.save(job, { status: "failed", error: { ...error, message: withoutSecret(error.message, this.sentPartnerKey(job)) }, providerRef: handle.id, notice: null });
    }
    return this.save(job, { status, providerRef: handle.id, notice: null });
  }

  /** Transition with a re-read on a lost race, so a provider id is never dropped. */
  private save(job: Job, update: JobUpdate): Job {
    return save(this.jobs, job, update, this.now());
  }

  private retrieveFailed(job: Job, error: JobError): RetrieveOutcome {
    const current = loadJob(this.jobs, job.id);
    if (isEmptyOutput(error)) return { kind: "failed", job: failJob(this.jobs, current, error, this.now(), EMPTY_OUTPUT_NOTICE), error };
    if (error.retryable) {
      const saved = this.save(current, { status: "retrieving", notice: error.message });
      return { kind: "retry", job: saved, retryAfterMs: this.nextDelay(job.id), error };
    }
    return { kind: "failed", job: failJob(this.jobs, current, error, this.now()), error };
  }
}

/** One SaveText output as text, through a temp file; a download that did not finish is retried. */
async function readTextOutput(output: CloudOutputHandle, path: string): Promise<string> {
  try {
    await output.toFile(path);
  } catch {
    throw new ExecutorFailure(jobError("provider", "An output download from Comfy did not finish. Retrieval will retry.", true));
  }
  const { size } = await stat(path);
  if (size > MAX_TRANSCRIPT_OUTPUT_BYTES) throw new ExecutorFailure(jobError("provider", "The transcription output is larger than a transcript can be.", false));
  return readFile(path, "utf8");
}

function readMetrics(value: unknown): JobMetrics | null {
  if (!value || typeof value !== "object") return null;
  const metrics: JobMetrics = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "number" || entry === null) metrics[key] = entry;
  }
  return metrics;
}

