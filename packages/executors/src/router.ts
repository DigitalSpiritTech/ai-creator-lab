/**
 * Router executor: runs hosted partner models through `comfy.models.run` with the job id as idempotency
 * key. The body is built from the recipe's semantic field map and checked against the model's published
 * schema; results are parsed per model family and downloaded immediately (Router keeps outputs for 24
 * hours). A lost response is collected again under the same key, which Router replays without charging twice.
 * Images, video, and speech are retrieved; a speech model's answer is the audio's bytes (Fish Audio,
 * B35), committed as an audio output the way the workflow executor commits one. Text and
 * transcription models are not run here.
 *
 * Queued-only models (`delivery: "queued"`, see `./router-queue`) are submitted with
 * `comfy.models.submit` under the same key, their request id saved as the job's `providerRef` at once,
 * and polled with `comfy.models.handle(model, requestId).status()` until Router reports them finished;
 * then `.get()` collects the result. Polling after a restart reads the saved request id, so a queued
 * job is never sent twice.
 * @packageDocumentation
 */
import { comfy, ComfyError, type RunResult } from "@comfyorg/sdk";
import { rm, writeFile } from "node:fs/promises";
import { capabilityMedia, checkAgainstSchema, namedAspectRatio, ratioValue, requestBodySchema, type AspectRatio, type RouterRecipe } from "@creator-lab/core/catalog";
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
import { commitOutput, EMPTY_OUTPUT_NOTICE, isEmptyOutput, outputLocation, probeVideo, tempBeside, type OutputExpectation, type VideoInfo } from "./media";
import { buildRouterBody, lengthSubject, prepareImages, prepareVideo } from "./router-body";
import { downloadMedia, productionMediaPorts, type MediaPorts } from "./router-download";
import { extractRouterMedia, routerFamily, type RouterMedia } from "./router-output";
import {
  classifyQueueError,
  fileSentBodies,
  isQueueBusy,
  isQueueOverloaded,
  queueErrorFor,
  queueNotice,
  queuePollDelay,
  SENT_BODY_MAX_AGE_MS,
  type RouterRequestPort,
  type SentBodyStore,
} from "./router-queue";
import type { UploadFile } from "./router-upload";
import type {
  EstimateOutcome,
  Executor,
  GenerationInput,
  GenerationRequest,
  Job,
  JobError,
  JobStorePort,
  PollOutcome,
  RetrieveDestination,
  RetrieveOutcome,
  SubmitOutcome,
} from "./types";
import { isTerminal, type JobUpdate } from "@creator-lab/core/domain/job";
import { expectedReservationNote } from "@creator-lab/core/domain/spend";
import { expectedCostFor } from "@creator-lab/recipes/router-fieldmaps";

/** The slice of `comfy.models` this executor uses; tests substitute a fake with recorded responses. */
export interface RouterModelsPort {
  run(model: string, input: Record<string, unknown>, options?: { idempotencyKey?: string; maxBytes?: number | null }): Promise<RunResult>;
  /** Queued delivery: resolves as soon as Router has admitted the run, with its request id. */
  submit?(model: string, input: Record<string, unknown>, options?: { idempotencyKey?: string }): Promise<{ requestId: string }>;
  /** Rebuilds a queued request from the model id and its request id; makes no request. */
  handle?(model: string, requestId: string): RouterRequestPort;
}

/** The real Router namespace. Credentials are process-global in the SDK, which suits this single-user app. */
export function createRouterModels(apiKey: string): RouterModelsPort {
  comfy.config({ credentials: apiKey });
  return comfy.models;
}

const RECOVERY_WINDOW_MS = 23 * 60 * 60 * 1000;
const RETENTION_MS = 24 * 60 * 60 * 1000;
const MAX_RESULT_BYTES = 256 * 1024 * 1024;

type Classified = { outcome: "failed"; error: JobError } | { outcome: "uncertain"; notice: string };

/** Maps a `comfy.models.run` failure to a terminal failure or an uncertain submission. */
export function classifyRouterError(cause: unknown): Classified {
  if (!(cause instanceof ComfyError)) {
    return { outcome: "uncertain", notice: "Router did not answer. The request will be collected with the same idempotency key; it is never charged twice." };
  }
  const code = cause.code ?? "";
  const reason = cause.message.slice(0, 300);
  const failed = (error: JobError): Classified => ({ outcome: "failed", error });
  if (isRouterBusy(cause)) {
    return failed(jobError("provider", "Router is busy: this account has too many hosted requests open. The job waited its turn and Router still refused; try again in a minute.", true, code || "rate_limited"));
  }
  switch (code) {
    case "content_policy_violation":
      return failed(jobError("provider", `The provider declined this request: ${reason}`, false, code));
    case "invalid_input":
      return failed(jobError("invalid", `Router rejected these settings: ${reason}`, false, code));
    case "insufficient_credits":
      return failed(jobError("budget", "Your Comfy account needs more credits before this model can run.", false, code));
    case "unauthorized":
    case "forbidden":
      return failed(jobError("provider", "Comfy rejected the API key, or it is not allowed to use this model.", false, code));
    case "not_enabled":
      return failed(jobError("provider", "Comfy Router is not enabled for this account yet.", false, code));
    case "model_not_found":
    case "not_found":
      return failed(jobError("provider", "Router does not list this model any more. Pick another recipe.", false, code));
    case "provider_error":
      return failed(jobError("provider", `The provider reported an error: ${reason}`, true, code));
    case "rate_limited":
      return failed(jobError("provider", "Router is rate limiting this account. Try again shortly.", true, code));
    default:
      break;
  }
  if (cause.httpStatus !== undefined && cause.httpStatus >= 400 && cause.httpStatus < 500 && cause.httpStatus !== 408 && cause.httpStatus !== 409) {
    return failed(jobError("provider", `Router refused the request: ${reason}`, false, code || undefined));
  }
  return { outcome: "uncertain", notice: "Router's answer is not confirmed yet. The request will be collected with the same idempotency key; it is never charged twice." };
}

/** Parses `X-Comfy-Credits-Used`; null means not reported, never free. */
export function parseCredits(value: string | null | undefined): number | null {
  if (value === null || value === undefined || !/^\d+(\.\d+)?$/.test(value.trim())) return null;
  const credits = Number(value);
  return Number.isFinite(credits) && credits >= 0 ? credits : null;
}

/**
 * The file type of a speech model's bytes, by their signature, else by the media type Router sent:
 * MP3, WAV, or FLAC, the containers an audio asset may be. Anything else (Opus, raw PCM) is refused
 * as the provider's failure, not saved under a wrong name.
 */
export function routerAudioExtension(bytes: Uint8Array, mime: string): "mp3" | "wav" | "flac" {
  const head = Buffer.from(bytes.subarray(0, 12));
  if (head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WAVE") return "wav";
  if (head.toString("latin1", 0, 4) === "fLaC") return "flac";
  if (head.toString("latin1", 0, 3) === "ID3" || (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0)) return "mp3";
  const type = mime.split(";")[0].trim().toLowerCase();
  if (type === "audio/mpeg" || type === "audio/mp3") return "mp3";
  if (type === "audio/wav" || type === "audio/x-wav" || type === "audio/wave") return "wav";
  if (type === "audio/flac" || type === "audio/x-flac") return "flac";
  throw new ExecutorFailure(jobError("provider", "The provider's audio is not MP3, WAV, or FLAC, so it cannot be saved as a voice recording.", false, "unexpected_response"));
}

function extensionFor(bytes: Uint8Array, media: "image" | "video"): string {
  if (media === "video") return "mp4";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "jpg";
  if (Buffer.from(bytes.subarray(8, 12)).toString("latin1") === "WEBP") return "webp";
  return "png";
}

export interface RouterExecutorOptions {
  jobs: JobStorePort;
  models: RouterModelsPort;
  mediaPorts?: MediaPorts;
  /** Live price check; without one, estimates fall back to the recipe ceiling. */
  quote?: (model: string, body: Record<string, unknown>) => Promise<EstimateOutcome>;
  /** The model's published OpenAPI document, from the catalog cache, used to validate bodies. */
  schemaFor?: (model: string) => Promise<unknown | undefined>;
  /** Uploads a local file and returns a short-lived URL, for models that take images by URL. */
  assetUrl?: (path: string) => Promise<string>;
  /** Uploads an input clip for models that take it by URL (`fieldMap.video.encoding: "url"`); see `./router-upload`. */
  upload?: UploadFile;
  /** Where queued jobs keep the body they sent; defaults to files under the media root. */
  sentBodies?: SentBodyStore;
  /** Relative reference image paths resolve against this folder (the data directory). */
  mediaRoot?: string;
  now?: () => number;
  staleSubmitMs?: number;
  /** How often a pending Router call refreshes the job so its age reflects reality; default 30 s. */
  heartbeatMs?: number;
  /** Router calls this executor keeps open at once; the rest wait their turn. Default `ROUTER_CONCURRENCY` or 2. */
  concurrency?: number;
  /** Wait between retries after Router refuses for too many concurrent partner requests; default 15 s. */
  busyRetryMs?: number;
  /** How long a job keeps retrying that refusal before failing; default 15 minutes. */
  busyRetryWindowMs?: number;
}

const IN_FLIGHT_NOTICE = "Router is generating. The request stays open until it answers; it is never sent twice.";
const WAITING_NOTICE = "Waiting for a Router slot: this account runs a few hosted requests at a time, and the rest go in turn.";

/** Router's refusal when the account has too many partner requests open; the job waits and tries again. */
export function isRouterBusy(cause: unknown): boolean {
  if (isQueueBusy(cause)) return true;
  if (!(cause instanceof ComfyError)) return false;
  return cause.httpStatus === 429 || cause.code === "rate_limited" || /too many concurrent/i.test(cause.message);
}

/** A small turnstile: `limit` callers run at once, the rest wait in order. */
export class Turnstile {
  private active = 0;
  private readonly waiting: (() => void)[] = [];
  constructor(readonly limit: number) {}
  async run<T>(work: () => Promise<T>, onWait?: () => void): Promise<T> {
    if (this.active >= this.limit) {
      onWait?.();
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    this.active += 1;
    try {
      return await work();
    } finally {
      this.active -= 1;
      this.waiting.shift()?.();
    }
  }
}

function defaultConcurrency(): number {
  const value = Number(process.env.ROUTER_CONCURRENCY);
  return Number.isInteger(value) && value > 0 ? value : 2;
}

/**
 * The recipe's ceiling scaled by clip length: a ceiling is stated for the default duration, so a clip
 * twice as long reserves twice as much. A fractional length counts as the next whole second, because
 * Router models bill whole seconds (Pruna rounds the returned video up to a whole second). Recipes
 * without a duration keep the ceiling as stated.
 */
export function ceilingFor(recipe: RouterRecipe, input: GenerationInput): number | null {
  if (recipe.ceilingUsd === undefined) return null;
  const base = recipe.defaults.durationSeconds;
  const asked = input.durationSeconds === undefined ? undefined : Math.ceil(input.durationSeconds - 1e-6);
  if (!base || !asked || asked === base) return recipe.ceilingUsd;
  return Math.round(recipe.ceilingUsd * (asked / base) * 100) / 100;
}

/**
 * B34: the expected reservation for a measured recipe. When Router answers an estimated range at the
 * size tier measured for the recipe's model and capability (`expectedCostFor`, looked up here so the
 * recipe snapshot does not change), the monthly budget counts min(range top, the measured `maxUsd`)
 * (`expectedUsd`), while `usd` stays the range top: the worst case the job reserves and the operator
 * ceiling holds.
 * Exact quotes, other size tiers, and unmeasured models are returned unchanged. The numbers come from
 * the server's table and Router's answer, never from a client.
 */
export function expectedReservation(recipe: RouterRecipe, input: Pick<GenerationInput, "sizeTier">, quote: EstimateOutcome): EstimateOutcome {
  const expected = expectedCostFor(recipe.model, recipe.capability);
  if (!expected || quote.kind !== "quoted" || !quote.range) return quote;
  const tier = input.sizeTier ?? recipe.defaults.sizeTier;
  if (tier !== expected.sizeTier) return quote;
  const top = quote.range.maxUsd;
  const expectedUsd = Math.min(top, expected.maxUsd);
  if (expectedUsd >= top) return quote;
  const typicalUsd = Math.min(expected.typicalUsd, expectedUsd);
  // `usd` stays the worst case: the job reserves it, the operator ceiling counts it, and so does every
  // script cap that reads `estimate.usd` as the most a run can cost.
  return { ...quote, expectedUsd, typicalUsd, note: expectedReservationNote({ minUsd: quote.range.minUsd, worstUsd: top, expectedUsd, typicalUsd }) };
}

/** The named ratio of a clip's frame, for the input check of a recipe that takes a clip. */
function clipRatio(info: Pick<VideoInfo, "width" | "height">): AspectRatio | undefined {
  return namedAspectRatio(info.width, info.height);
}

export class RouterExecutor implements Executor {
  readonly kind = "router" as const;
  private readonly jobs: JobStorePort;
  private readonly models: RouterModelsPort;
  private readonly mediaPorts: MediaPorts;
  private readonly options: RouterExecutorOptions;
  private readonly mediaRoot: string;
  private readonly now: () => number;
  private readonly staleSubmitMs: number;
  /** Parsed results awaiting download; rebuilt by a same-key replay after a restart. */
  private readonly pending = new Map<string, RouterMedia>();
  private readonly attempts = new Map<string, number>();
  /**
   * Jobs with a `models.run` call pending in this process. Polls never resend these, whatever their
   * age. The set is empty after a restart, so an abandoned call is re-collected under the same key.
   */
  private readonly inFlight = new Set<string>();
  private readonly heartbeatMs: number;
  private readonly turnstile: Turnstile;
  private readonly busyRetryMs: number;
  private readonly busyRetryWindowMs: number;
  private readonly sentBodies: SentBodyStore;
  /**
   * The sweep started at construction: saved bodies older than 24 hours whose job is not live (gone,
   * completed, or failed) are removed, with the job ids it removed. It never rejects.
   */
  readonly sweptBodies: Promise<string[]>;

  constructor(options: RouterExecutorOptions) {
    this.sentBodies = options.sentBodies ?? fileSentBodies(options.mediaRoot ?? process.cwd());
    this.heartbeatMs = options.heartbeatMs ?? 30_000;
    this.turnstile = new Turnstile(options.concurrency ?? defaultConcurrency());
    this.busyRetryMs = options.busyRetryMs ?? 15_000;
    this.busyRetryWindowMs = options.busyRetryWindowMs ?? 15 * 60_000;
    this.options = options;
    this.jobs = options.jobs;
    this.models = options.models;
    this.mediaPorts = options.mediaPorts ?? productionMediaPorts;
    this.mediaRoot = options.mediaRoot ?? process.cwd();
    this.now = options.now ?? Date.now;
    this.staleSubmitMs = options.staleSubmitMs ?? 120_000;
    this.sweptBodies = this.sweepBodies();
  }

  /**
   * A body left behind (a crash before its job ended, or a job removed since) holds a signed clip URL
   * that dies after 24 hours, and its job is then past the recovery window, so it is never resent. A
   * job the store cannot read counts as not live: the sweep then goes by age alone.
   */
  private async sweepBodies(): Promise<string[]> {
    if (!this.sentBodies.sweep) return [];
    const isLive = (jobId: string) => {
      try {
        const job = this.jobs.get(jobId);
        return job !== undefined && !isTerminal(job);
      } catch {
        return false;
      }
    };
    return this.sentBodies.sweep({ now: this.now(), olderThanMs: SENT_BODY_MAX_AGE_MS, isLive }).catch(() => []);
  }

  async estimate(request: GenerationRequest): Promise<EstimateOutcome> {
    try {
      const recipe = this.recipeOf(request);
      const ceiling = ceilingFor(recipe, request.input);
      if (recipe.fieldMap.video) {
        // No upload just to price: Router has no pre-flight price for these models (limitations page,
        // "Models without a pre-flight estimate"), so the ceiling for this length is reserved.
        await this.checkClip(recipe, absoluteInput(request.input, this.mediaRoot).video);
        return { kind: "unquoted", ceilingUsd: ceiling, note: recipe.costHint };
      }
      const body = await this.body(recipe, request.input, request.spec?.kind);
      if (!this.options.quote) return { kind: "unquoted", ceilingUsd: ceiling, note: recipe.costHint };
      const quote = await this.options.quote(recipe.model, body);
      if (quote.kind === "unquoted") return { ...quote, ceilingUsd: quote.ceilingUsd ?? ceiling };
      return expectedReservation(recipe, request.input, quote);
    } catch (cause) {
      return { kind: "rejected", error: toJobError(cause) };
    }
  }

  /**
   * Long-running: Router answers when the generation is done. The job is `submitting` from the first
   * line, so a caller may leave this promise running and poll; a stale `submitting` job is collected
   * again under the same key.
   */
  async submit(job: Job): Promise<SubmitOutcome> {
    let claimed: Job | undefined;
    try {
      const recipe = this.recipeOf(job.request);
      claimed = claimForSubmit(this.jobs, job, this.now());
      if (!claimed || this.inFlight.has(job.id)) return { kind: "existing", job: loadJob(this.jobs, job.id) };
      const sending = claimed;
      if (recipe.delivery === "queued") return await this.track(job.id, () => this.enqueue(sending, recipe));
      return await this.track(job.id, async () => this.collect(sending, await this.body(recipe, sending.request.input, sending.request.spec?.kind)));
    } catch (cause) {
      const error = toJobError(cause);
      const current = this.jobs.get(job.id);
      if (claimed && current && current.status === "submitting" && error.code !== "conflict") {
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
    if (this.inFlight.has(job.id)) return { kind: "pending", job, retryAfterMs: 5000, queuePosition: null };
    if (job.status === "submitting" && this.now() - job.updatedAt < this.staleSubmitMs) {
      return { kind: "pending", job, retryAfterMs: 5000, queuePosition: null };
    }
    const recipe = this.recipeOf(job.request);
    if (recipe.delivery === "queued" && job.providerRef) return this.observe(job, recipe);
    if (this.now() - job.createdAt > RECOVERY_WINDOW_MS) {
      const notice = "This request could not be confirmed within a day. It will not be sent again; check your Comfy usage before generating again.";
      // Never resent, so its saved body (with a signed URL that is about to die) has no further use.
      await this.forgetBody(job.id);
      const saved = job.status === "uncertain" && job.notice === notice ? job : this.save(job, { status: "uncertain", notice });
      return { kind: "uncertain", job: saved, retryAfterMs: 60 * 60_000 };
    }
    const claimed = this.save(job, { status: "submitting" });
    // Never confirmed: a queued job resends its saved body under the same key, which returns the
    // original request if Router admitted it and queues nothing new.
    const outcome = recipe.delivery === "queued" ? await this.track(job.id, () => this.enqueue(claimed, recipe)) : await this.execute(claimed);
    if (outcome.kind === "accepted" && outcome.job.status === "running") return { kind: "pending", job: outcome.job, retryAfterMs: 2000, queuePosition: null };
    if (outcome.kind === "failed") return { kind: "failed", job: outcome.job ?? loadJob(this.jobs, jobId), error: outcome.error };
    if (outcome.kind === "uncertain") return { kind: "uncertain", job: outcome.job, retryAfterMs: this.delay(jobId) };
    return outcome.job.status === "retrieving" ? { kind: "ready", job: outcome.job } : { kind: "pending", job: outcome.job, retryAfterMs: this.delay(jobId), queuePosition: null };
  }

  async retrieve(jobId: string, destination: RetrieveDestination): Promise<RetrieveOutcome> {
    const job = loadJob(this.jobs, jobId);
    if (job.status === "failed") return { kind: "failed", job, error: job.error };
    if (job.status === "completed" || (job.status === "retrieving" && job.retrieved.length > 0)) return { kind: "completed", job, metrics: null };
    if (job.status !== "retrieving") return { kind: "not_ready", job };
    const recipe = this.recipeOf(job.request);
    const media = capabilityMedia(recipe.capability);
    if (media === "text" || media === "transcript") {
      return this.retrieveFailed(job, jobError("invalid", `${media === "text" ? "Text" : "Transcription"} models are not retrieved from Router.`));
    }
    try {
      const found = this.pending.get(job.id) ?? (recipe.delivery === "queued" ? await this.replayQueued(job, recipe) : await this.replay(job));
      const bytes = found.kind === "inline" ? found.bytes : await downloadMedia(found.url, this.mediaPorts);
      // Speech is committed as the workflow executor commits it: decoded, long enough to be a word,
      // and not silent (`commitOutput`); it has no shape to check.
      const extension = media === "audio" ? routerAudioExtension(bytes, found.kind === "inline" ? found.mime : "") : extensionFor(bytes, media);
      const { absolute, relative } = outputLocation(destination, `${job.id}-0.${extension}`);
      const temporary = await tempBeside(absolute);
      const aspect = job.request.input.aspectRatio ?? recipe.defaults.aspectRatio;
      const expectation: OutputExpectation =
        media === "audio" ? { media } : { media, ratio: aspect ? ratioValue(aspect) : undefined, ...(await this.clipExpectation(job)) };
      try {
        await writeFile(temporary, bytes);
      } catch (cause) {
        await rm(temporary, { force: true });
        throw cause;
      }
      const output = await commitOutput(temporary, absolute, relative, expectation);
      const saved = patchJob(this.jobs, loadJob(this.jobs, job.id), { retrieved: [output], notice: null }, this.now());
      this.pending.delete(job.id);
      this.attempts.delete(job.id);
      await this.forgetBody(job.id);
      return { kind: "completed", job: saved, metrics: null };
    } catch (cause) {
      const error = toJobError(cause, "The output could not be saved. Retrieval will retry without generating again.");
      if (error.retryable && !isEmptyOutput(error) && this.now() - job.createdAt > RETENTION_MS) {
        await this.forgetBody(job.id);
        return this.retrieveFailed(job, jobError("provider", "Router's 24-hour output retention has passed; this output can no longer be downloaded.", false, "expired"));
      }
      if (!error.retryable || isEmptyOutput(error)) await this.forgetBody(job.id);
      return this.retrieveFailed(job, error);
    }
  }

  private recipeOf(request: Pick<GenerationRequest, "recipe">): RouterRecipe {
    if (request.recipe.kind !== "router") throw new ExecutorFailure(jobError("invalid", "The Router executor runs Router recipes only."));
    return request.recipe;
  }

  /** Builds the native body and checks it against the model's published schema when one is cached. */
  private async body(recipe: RouterRecipe, semantic: GenerationInput, specKind?: string): Promise<Record<string, unknown>> {
    const input = absoluteInput(semantic, this.mediaRoot);
    const images = await prepareImages(input.images, recipe, this.options.assetUrl);
    if (recipe.fieldMap.video) await this.checkClip(recipe, input.video);
    const video = await prepareVideo(input.video, recipe, this.options.upload);
    const body = buildRouterBody(recipe, input, images, lengthSubject(specKind), video);
    const document = await this.options.schemaFor?.(recipe.model).catch(() => undefined);
    const schema = document ? requestBodySchema(document) : undefined;
    if (schema) {
      const problems = checkAgainstSchema(body, schema, document);
      if (problems.length) throw new ExecutorFailure(jobError("invalid", `The request does not fit ${recipe.model}: ${problems.slice(0, 3).join(" ")}`));
    }
    return body;
  }

  /**
   * Checks the clip a recipe with `fieldMap.video` works on before anything is uploaded or paid for:
   * it must be a readable video, and its frame one of the recipe's `limits.aspectRatios` when it names
   * any (P-Video Upscale here takes the 9:16 crop and keeps its shape).
   */
  private async checkClip(recipe: RouterRecipe, path: string | undefined): Promise<VideoInfo> {
    if (!path) throw new ExecutorFailure(jobError("invalid", `${recipe.title} needs the clip it works on.`));
    const info = await probeVideo(path).catch(() => {
      throw new ExecutorFailure(jobError("invalid", "The clip could not be read. Check that it exists and that ffmpeg and ffprobe are installed."));
    });
    const allowed = recipe.limits.aspectRatios;
    const ratio = clipRatio(info);
    if (allowed?.length && (!ratio || !allowed.includes(ratio))) {
      throw new ExecutorFailure(jobError("invalid", `${recipe.title} takes a ${allowed.join(" or ")} clip; this one is ${info.width}x${info.height}.`));
    }
    return info;
  }

  /**
   * What an upscale's output must match besides its shape: the length of the clip sent, and its sound
   * when that clip had sound. Nothing extra when the clip can no longer be read.
   */
  private async clipExpectation(job: Job): Promise<Partial<OutputExpectation>> {
    if (job.capability !== "video_upscale" || !job.request.input.video) return {};
    const source = await probeVideo(absoluteInput(job.request.input, this.mediaRoot).video!).catch(() => undefined);
    if (!source) return {};
    return { durationSeconds: source.durationSeconds, requireAudio: source.hasAudio, ratio: source.width / source.height };
  }

  /** Drops a finished queued job's saved body; a failure to delete only leaves a small file behind. */
  private async forgetBody(jobId: string): Promise<void> {
    const job = this.jobs.get(jobId);
    if (!job || job.request.recipe.kind !== "router" || job.request.recipe.delivery !== "queued") return;
    await this.sentBodies.remove(jobId).catch(() => undefined);
  }

  /**
   * Submits a queued job (or resends it after an unconfirmed submit): the body saved for this job when
   * there is one, else a new body saved before it is sent, under the job id as idempotency key. Router
   * answers with the request id once it has admitted the run, and the job becomes `running` with it.
   */
  private async enqueue(job: Job, recipe: RouterRecipe): Promise<SubmitOutcome> {
    let body: Record<string, unknown>;
    try {
      const saved = await this.sentBodies.get(job.id);
      if (saved) {
        body = saved;
      } else {
        body = await this.body(recipe, job.request.input, job.request.spec?.kind);
        await this.sentBodies.put(job.id, body);
      }
    } catch (cause) {
      const error = toJobError(cause);
      return { kind: "failed", job: failJob(this.jobs, loadJob(this.jobs, job.id), error, this.now()), error };
    }
    let requestId: string;
    try {
      requestId = await this.sendQueued(job, recipe, body);
    } catch (cause) {
      const current = loadJob(this.jobs, job.id);
      // Still refused for load after the waiting window: nothing was queued (a key still being
      // admitted, `concurrency_limit_exceeded`, stays uncertain instead, because it may have been).
      const classified = isQueueOverloaded(cause)
        ? { outcome: "failed" as const, error: jobError("provider", "Router is busy: its queue kept refusing this request for load. Nothing was queued; try again in a few minutes.", true, "rate_limited") }
        : classifyQueueError(cause);
      if (classified.outcome === "failed") {
        await this.forgetBody(job.id);
        return { kind: "failed", job: failJob(this.jobs, current, classified.error, this.now()), error: classified.error };
      }
      const notice = "Router's answer to this submission is not confirmed yet. It will be sent again with the same idempotency key and the same body, which never queues it twice.";
      return { kind: "uncertain", job: this.save(current, { status: "uncertain", notice }) };
    }
    const current = loadJob(this.jobs, job.id);
    return { kind: "accepted", job: this.save(current, { status: "running", providerRef: requestId, notice: queueNotice({ status: "IN_QUEUE", queuePosition: null }) }) };
  }

  /** `comfy.models.submit` under the job id; a busy refusal waits and resends the same key, as `run` does. */
  private async sendQueued(job: Job, recipe: RouterRecipe, body: Record<string, unknown>): Promise<string> {
    if (!this.models.submit || !this.models.handle) {
      throw new ExecutorFailure(jobError("invalid", `${recipe.title} runs on Router's queue, which this Router client does not offer.`));
    }
    const started = this.now();
    for (;;) {
      try {
        const handle = await this.models.submit(recipe.model, body, { idempotencyKey: job.id });
        return handle.requestId;
      } catch (cause) {
        if (!isRouterBusy(cause) || this.now() - started > this.busyRetryWindowMs) throw cause;
        try {
          const current = this.jobs.get(job.id);
          if (current && current.status === "submitting") patchJob(this.jobs, current, { notice: WAITING_NOTICE }, this.now());
        } catch {
          // A lost race only skips a notice.
        }
        await new Promise((resolve) => setTimeout(resolve, this.busyRetryMs));
      }
    }
  }

  private requestOf(recipe: RouterRecipe, requestId: string): RouterRequestPort {
    if (!this.models.handle) throw new ExecutorFailure(jobError("invalid", `${recipe.title} runs on Router's queue, which this Router client does not offer.`));
    return this.models.handle(recipe.model, requestId);
  }

  /**
   * One status read of a queued job: still waiting (pending, paced by Router's Retry-After), failed
   * (the completion's error bucket), or finished, in which case the result is collected and the job
   * moves to `retrieving`. A read that fails for a passing reason leaves the job as it is.
   */
  private async observe(job: Job, recipe: RouterRecipe): Promise<PollOutcome> {
    const request = this.requestOf(recipe, job.providerRef!);
    let update;
    try {
      update = await request.status({ timeoutMs: 30_000 });
    } catch (cause) {
      return this.queueTrouble(job, cause);
    }
    if (!update.completed) {
      const notice = queueNotice(update);
      const saved = job.status === "running" && job.notice === notice ? job : this.save(job, { status: "running", notice });
      this.attempts.set(job.id, (this.attempts.get(job.id) ?? 0) + 1);
      return { kind: "pending", job: saved, retryAfterMs: queuePollDelay(update.retryAfterMs, backoffMs(this.attempts.get(job.id) ?? 0)), queuePosition: update.queuePosition };
    }
    if (update.errorType) {
      const classified = queueErrorFor(update.errorType);
      const error = classified.outcome === "failed" ? classified.error : jobError("provider", `Router reported ${update.errorType.slice(0, 80)} for this request.`, false, update.errorType.slice(0, 80));
      await this.forgetBody(job.id);
      return { kind: "failed", job: failJob(this.jobs, job, error, this.now()), error };
    }
    let result: RunResult;
    try {
      result = await request.get({ timeoutMs: 120_000 });
    } catch (cause) {
      return this.queueTrouble(job, cause);
    }
    const creditsUsed = parseCredits(result.creditsUsed) ?? job.creditsUsed;
    let media: RouterMedia;
    try {
      media = extractRouterMedia(routerFamily(recipe), result);
    } catch (cause) {
      const error = toJobError(cause);
      await this.forgetBody(job.id);
      return { kind: "failed", job: this.save(job, { status: "failed", error, creditsUsed, notice: null }), error };
    }
    this.pending.set(job.id, media);
    return { kind: "ready", job: this.save(job, { status: "retrieving", creditsUsed, notice: null }) };
  }

  /** A status or result read that failed: terminal (expired, not found, refused) or checked again later. */
  private async queueTrouble(job: Job, cause: unknown): Promise<PollOutcome> {
    const classified = classifyQueueError(cause);
    if (classified.outcome === "failed") {
      await this.forgetBody(job.id);
      return { kind: "failed", job: failJob(this.jobs, job, classified.error, this.now()), error: classified.error };
    }
    const saved = job.notice === classified.notice ? job : patchJob(this.jobs, job, { notice: classified.notice }, this.now());
    return { kind: "pending", job: saved, retryAfterMs: this.delay(job.id), queuePosition: null };
  }

  /** After a restart the parsed result is gone; collecting a finished queued request again is free. */
  private async replayQueued(job: Job, recipe: RouterRecipe): Promise<RouterMedia> {
    if (!job.providerRef) throw new ExecutorFailure(jobError("conflict", "This queued request has no Router request id yet.", true));
    let result: RunResult;
    try {
      result = await this.requestOf(recipe, job.providerRef).get({ timeoutMs: 120_000 });
    } catch (cause) {
      const classified = classifyQueueError(cause);
      throw new ExecutorFailure(classified.outcome === "failed" ? classified.error : jobError("provider", classified.notice, true));
    }
    return extractRouterMedia(routerFamily(recipe), result);
  }

  private async run(job: Job, body?: Record<string, unknown>): Promise<RunResult> {
    const recipe = this.recipeOf(job.request);
    const native = body ?? (await this.body(recipe, job.request.input, job.request.spec?.kind));
    const note = (notice: string) => {
      try {
        const current = this.jobs.get(job.id);
        if (current && current.status === "submitting") patchJob(this.jobs, current, { notice }, this.now());
      } catch {
        // A lost race only skips a notice.
      }
    };
    // Router allows a few hosted (partner) requests per account at once: hold the rest here, and
    // when Router still says it is busy, wait and send the same key again rather than failing.
    return this.turnstile.run(async () => {
      const started = this.now();
      for (;;) {
        try {
          return await this.models.run(recipe.model, native, { idempotencyKey: job.id, maxBytes: MAX_RESULT_BYTES });
        } catch (cause) {
          if (!isRouterBusy(cause) || this.now() - started > this.busyRetryWindowMs) throw cause;
          note(WAITING_NOTICE);
          await new Promise((resolve) => setTimeout(resolve, this.busyRetryMs));
        }
      }
    }, () => note(WAITING_NOTICE));
  }

  /** Whether a `models.run` call for this job is pending in this process. */
  isInFlight(jobId: string): boolean {
    return this.inFlight.has(jobId);
  }

  /** Re-collects the request under the same key, unless a call for it is already pending here. */
  private async execute(job: Job): Promise<SubmitOutcome> {
    if (this.inFlight.has(job.id)) return { kind: "existing", job: loadJob(this.jobs, job.id) };
    return this.track(job.id, () => this.collect(job));
  }

  /**
   * Marks a job in flight from before its body is built until Router answers, refreshing the job
   * every `heartbeatMs` meanwhile so its age reflects reality.
   */
  private async track(jobId: string, work: () => Promise<SubmitOutcome>): Promise<SubmitOutcome> {
    this.inFlight.add(jobId);
    const heartbeat = setInterval(() => {
      try {
        const current = this.jobs.get(jobId);
        if (current && current.status === "submitting") patchJob(this.jobs, current, { notice: IN_FLIGHT_NOTICE }, this.now());
      } catch {
        // A lost race just skips one heartbeat.
      }
    }, this.heartbeatMs);
    heartbeat.unref?.();
    try {
      return await work();
    } finally {
      clearInterval(heartbeat);
      this.inFlight.delete(jobId);
    }
  }

  /** Sends (or re-collects) the request and records what came back. */
  private async collect(job: Job, body?: Record<string, unknown>): Promise<SubmitOutcome> {
    const recipe = this.recipeOf(job.request);
    let result: RunResult;
    try {
      result = await this.run(job, body);
    } catch (cause) {
      const current = loadJob(this.jobs, job.id);
      if (cause instanceof ExecutorFailure) {
        return { kind: "failed", job: failJob(this.jobs, current, cause.failure, this.now()), error: cause.failure };
      }
      const classified = classifyRouterError(cause);
      if (classified.outcome === "failed") return { kind: "failed", job: failJob(this.jobs, current, classified.error, this.now()), error: classified.error };
      return { kind: "uncertain", job: this.save(current, { status: "uncertain", notice: classified.notice }) };
    }
    const current = loadJob(this.jobs, job.id);
    const creditsUsed = parseCredits(result.creditsUsed) ?? current.creditsUsed;
    const providerRef = result.requestId ?? current.providerRef;
    let media: RouterMedia;
    try {
      media = extractRouterMedia(routerFamily(recipe), result);
    } catch (cause) {
      const error = toJobError(cause);
      const failed = this.save(current, { status: "failed", error, providerRef, creditsUsed, notice: null });
      return { kind: "failed", job: failed, error };
    }
    this.pending.set(job.id, media);
    return { kind: "accepted", job: this.save(current, { status: "retrieving", providerRef, creditsUsed, notice: null }) };
  }

  /** After a restart the parsed result is gone; the same key returns the stored result at no extra charge. */
  private async replay(job: Job): Promise<RouterMedia> {
    let result: RunResult;
    try {
      result = await this.run(job);
    } catch (cause) {
      if (cause instanceof ExecutorFailure) throw cause;
      const classified = classifyRouterError(cause);
      throw new ExecutorFailure(classified.outcome === "failed" ? classified.error : jobError("provider", classified.notice, true));
    }
    return extractRouterMedia(routerFamily(this.recipeOf(job.request)), result);
  }

  private delay(jobId: string): number {
    const attempt = this.attempts.get(jobId) ?? 0;
    this.attempts.set(jobId, attempt + 1);
    return backoffMs(attempt);
  }

  private save(job: Job, update: JobUpdate): Job {
    return save(this.jobs, job, update, this.now());
  }

  private retrieveFailed(job: Job, error: JobError): RetrieveOutcome {
    const current = loadJob(this.jobs, job.id);
    if (isEmptyOutput(error)) return { kind: "failed", job: failJob(this.jobs, current, error, this.now(), EMPTY_OUTPUT_NOTICE), error };
    if (error.retryable) {
      const saved = this.save(current, { status: "retrieving", notice: error.message });
      return { kind: "retry", job: saved, retryAfterMs: this.delay(job.id), error };
    }
    return { kind: "failed", job: failJob(this.jobs, current, error, this.now()), error };
  }
}
