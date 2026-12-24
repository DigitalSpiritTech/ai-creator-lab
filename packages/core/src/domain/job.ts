/**
 * Generation jobs: the one durable record shared by the executors, the run orchestration, and the
 * store. Also the generation target and the proposal that spending tools return before anything runs.
 * @packageDocumentation
 */
import { z } from "zod";
import { AspectRatioSchema, BackendIdSchema, PromptStyleSchema, RecipeSchema } from "../catalog";
import { TranscriptionMetadataSchema } from "./asset";
import { CapabilitySchema } from "./capability";
import { IdSchema, RecipeIdSchema, RevisionSchema, Sha256Schema, TimestampSchema, text } from "./common";
import { SlotKindSchema } from "./content";
import { FailureCodeSchema, fail } from "./failure";
import { ShotSpecSchema } from "./shot-spec";
import { SlotKeySchema } from "./piece";
import { DEFAULT_OWNER_ID, OwnerIdSchema, ownerField } from "./owner";

export const ExecutorKindSchema = z.enum(["router", "workflow", "mock"]);
export type ExecutorKind = z.infer<typeof ExecutorKindSchema>;

/** Where a job's outputs land once committed. */
export const GenerationTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("character_reference"), characterId: IdSchema, slot: z.enum(["face", "body"]) }).strict(),
  z.object({ kind: z.literal("reference_sheet"), characterId: IdSchema }).strict(),
  /** Product photo candidates; an approved one is added to the product card's images. */
  z.object({ kind: z.literal("product_image"), productId: IdSchema }).strict(),
  z
    .object({ kind: z.literal("shot"), contentId: IdSchema, beatIndex: z.number().int().positive(), slot: SlotKindSchema })
    .strict(),
  /** A named slot of a plugin content piece (such as its 4:5 still). */
  z.object({ kind: z.literal("piece"), contentId: IdSchema, slot: SlotKeySchema }).strict(),
  /**
   * An Ad's take-then-cutaways inputs: `clip` is a candidate for its full talking take,
   * `transcript` the approved take's words with their times, which the EDL is drafted from, and
   * `read` a candidate for the recording's read (every line in one voice, A40), which a recording
   * made from it follows (A41).
   */
  z.object({ kind: z.literal("take"), contentId: IdSchema, slot: z.enum(["clip", "transcript", "read"]) }).strict(),
  z.object({ kind: z.literal("loose") }).strict(),
]);
export type GenerationTarget = z.infer<typeof GenerationTargetSchema>;

/** Semantic inputs any recipe understands; executors map them to native fields or workflow slots. */
export const GenerationInputSchema = z
  .object({
    prompt: z.string().min(1).max(10_000),
    /**
     * Reference images in the order the recipe expects. Paths relative to the data directory
     * (for example `references/<id>.png`) or absolute; executors resolve them against their media root.
     */
    images: z.array(z.string().min(1).max(4096)).max(16).default([]),
    aspectRatio: AspectRatioSchema.optional(),
    width: z.number().int().min(64).max(4096).optional(),
    height: z.number().int().min(64).max(4096).optional(),
    /** A voice sample for text to speech recipes with an audio slot, as a path like `images`. */
    audio: z.string().min(1).max(4096).optional(),
    /**
     * The one clip a `video_upscale` recipe enlarges, as a path like `images`. Its pin in the job's
     * `inputs` has the role `video`.
     */
    video: z.string().min(1).max(4096).optional(),
    /** Frame count for workflow video recipes; derived from durationSeconds when absent. */
    length: z.number().int().positive().max(2000).optional(),
    durationSeconds: z.number().positive().max(60).optional(),
    sizeTier: z.string().max(16).optional(),
    seed: z.number().int().min(0).max(4_294_967_295).optional(),
    /** Extra named workflow slots such as `imageStrength`. */
    slots: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  })
  .strict();
export type GenerationInput = z.infer<typeof GenerationInputSchema>;

/** One input image pinned by hash, so provenance and retries refer to exactly the same pixels. */
export const JobInputSchema = z
  .object({
    role: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
    assetId: IdSchema,
    sha256: Sha256Schema,
  })
  .strict();
export type JobInput = z.infer<typeof JobInputSchema>;

/** The immutable request snapshot; recovery rebuilds exactly the same provider request from it. */
export const JobRequestSchema = z
  .object({
    recipe: RecipeSchema,
    input: GenerationInputSchema,
    /** Asset pins for `input.images`, in the same order. Empty for images that are not assets (tests, imports). */
    inputs: z.array(JobInputSchema).max(16).default([]),
    target: GenerationTargetSchema.default({ kind: "loose" }),
    /** What the creative step asked for, model-independent; "Regenerate with..." renders it for another recipe. */
    spec: ShotSpecSchema.optional(),
  })
  .strict();
export type JobRequest = z.infer<typeof JobRequestSchema>;

export const JobErrorSchema = z
  .object({
    code: FailureCodeSchema,
    message: text(1000),
    retryable: z.boolean(),
    /** Provider bucket such as `content_policy_violation`, when one was reported. */
    providerCode: z.string().max(80).optional(),
  })
  .strict();
export type JobError = z.infer<typeof JobErrorSchema>;

/** A verified file the executor copied into managed storage, waiting for the output commit. */
export const RetrievedFileSchema = z
  .object({
    relativePath: z.string().regex(/^[\w-]+(\/[\w-]+)*\/[\w.-]+\.(png|jpg|webp|svg|mp4|flac|mp3|wav|json)$/),
    mime: z.enum(["image/png", "image/jpeg", "image/webp", "image/svg+xml", "video/mp4", "audio/flac", "audio/mpeg", "audio/wav", "application/json"]),
    /** Pixels; 0 for audio. */
    width: z.number().int().nonnegative(),
    height: z.number().int().nonnegative(),
    sha256: Sha256Schema,
    video: z
      .object({
        frames: z.number().int().positive(),
        fps: z.number().positive(),
        durationSeconds: z.number().positive(),
        hasAudio: z.boolean(),
      })
      .strict()
      .optional(),
    audio: z.object({ durationSeconds: z.number().positive(), codec: z.string().min(1).max(32) }).strict().optional(),
    /** A transcript (JSON in the app's transcript shape): what it holds. */
    transcription: TranscriptionMetadataSchema.optional(),
  })
  .strict();
export type RetrievedFile = z.infer<typeof RetrievedFileSchema>;

const jobBase = {
  /** Also the idempotency key sent to the provider. */
  id: IdSchema,
  requestId: IdSchema,
  projectId: IdSchema,
  /** The project's owner; the outputs inherit it. */
  ...ownerField,
  recipeId: RecipeIdSchema,
  capability: CapabilitySchema,
  executor: ExecutorKindSchema,
  /** The provider's id for this run (Router request id, Cloud job id); saved the moment it is known. */
  providerRef: z.string().min(1).max(256).nullable(),
  request: JobRequestSchema,
  /** Files retrieved and verified but not yet committed as assets. */
  retrieved: z.array(RetrievedFileSchema).max(16).default([]),
  /** Why a job is waiting or uncertain, in words the user can act on. */
  notice: z.string().max(600).nullable(),
  progress: z.number().min(0).max(1).nullable(),
  /** USD held against the allowance until the job settles. */
  reservedUsd: z.number().nonnegative().nullable(),
  /** Credits the provider reported for this run; null means not reported, never free. */
  creditsUsed: z.number().nonnegative().nullable(),
  revision: RevisionSchema,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
};

const matchesRecipe = (job: { recipeId: string; capability: string; executor: string; request: JobRequest }) =>
  job.request.recipe.id === job.recipeId &&
  job.request.recipe.capability === job.capability &&
  job.request.recipe.kind === job.executor;
const RECIPE_MISMATCH = "A job's recipe id, capability, and executor must match its request recipe.";

export const JobSchema = z
  .discriminatedUnion("status", [
    z.object({ ...jobBase, status: z.literal("queued") }).strict(),
    z.object({ ...jobBase, status: z.literal("submitting") }).strict(),
    /** Submission may or may not have reached the provider; recover by asking it under the same key. */
    z.object({ ...jobBase, status: z.literal("uncertain") }).strict(),
    z.object({ ...jobBase, status: z.literal("running") }).strict(),
    z.object({ ...jobBase, status: z.literal("retrieving") }).strict(),
    z
      .object({
        ...jobBase,
        status: z.literal("completed"),
        outputs: z.array(IdSchema).min(1).max(16),
        completedAt: TimestampSchema,
      })
      .strict(),
    z.object({ ...jobBase, status: z.literal("failed"), error: JobErrorSchema, failedAt: TimestampSchema }).strict(),
  ])
  .refine(matchesRecipe, RECIPE_MISMATCH);
export type Job = z.infer<typeof JobSchema>;
export type JobStatus = Job["status"];

export const TERMINAL_JOB_STATUSES = ["completed", "failed"] as const satisfies readonly JobStatus[];

export function isTerminal(job: Pick<Job, "status">): boolean {
  return job.status === "completed" || job.status === "failed";
}

/**
 * Allowed status moves. `queued` is both "admitted, not sent" and "queued at the provider"; a null
 * providerRef tells them apart. Self-moves refresh a notice, provider reference, or retrieved files.
 * Terminal states never change, and `completed` is reached only through the output commit.
 */
export const JOB_TRANSITIONS: Record<JobStatus, readonly JobStatus[]> = {
  queued: ["queued", "submitting", "running", "retrieving", "uncertain", "failed"],
  submitting: ["submitting", "queued", "running", "retrieving", "uncertain", "failed"],
  uncertain: ["uncertain", "submitting", "queued", "running", "retrieving", "failed"],
  running: ["running", "retrieving", "uncertain", "failed"],
  retrieving: ["retrieving", "completed", "failed"],
  completed: [],
  failed: [],
};

export const NewJobSchema = z
  .object({
    id: IdSchema,
    requestId: IdSchema,
    projectId: IdSchema,
    ownerId: OwnerIdSchema.default(DEFAULT_OWNER_ID),
    request: JobRequestSchema,
    reservedUsd: z.number().nonnegative().nullable().default(null),
  })
  .strict();
export type NewJob = z.input<typeof NewJobSchema>;

/** A new job in `queued`. Recipe id, capability, and executor come from the request's recipe. */
export function createJob(input: NewJob, now: number): Job {
  const data = NewJobSchema.parse(input);
  return JobSchema.parse({
    id: data.id,
    requestId: data.requestId,
    projectId: data.projectId,
    ownerId: data.ownerId,
    recipeId: data.request.recipe.id,
    capability: data.request.recipe.capability,
    executor: data.request.recipe.kind,
    providerRef: null,
    request: data.request,
    retrieved: [],
    notice: null,
    progress: null,
    reservedUsd: data.reservedUsd,
    creditsUsed: null,
    revision: 0,
    createdAt: now,
    updatedAt: now,
    status: "queued",
  });
}

/** Fields any update may set; `undefined` keeps the current value, `null` clears it. */
export interface JobPatch {
  providerRef?: string | null;
  notice?: string | null;
  progress?: number | null;
  creditsUsed?: number | null;
  reservedUsd?: number | null;
  retrieved?: RetrievedFile[];
}

type ProgressStatus = Exclude<JobStatus, "completed" | "failed">;

export type JobUpdate =
  | ({ status: ProgressStatus } & JobPatch)
  | ({ status: "failed"; error: JobError } & JobPatch)
  | ({ status: "completed"; outputs: string[] } & JobPatch);

/** Whether two requests ask for exactly the same generation. */
export function sameRequest(a: JobRequest, b: JobRequest): boolean {
  return JSON.stringify(JobRequestSchema.parse(a)) === JSON.stringify(JobRequestSchema.parse(b));
}

/**
 * Returns the next job record for an update, with the revision bumped. Throws a conflict for a
 * move the state machine does not allow. Persist with the store's optimistic transition.
 */
export function advanceJob(job: Job, update: JobUpdate, now: number): Job {
  if (!JOB_TRANSITIONS[job.status].includes(update.status)) {
    fail("conflict", `A ${job.status} job cannot become ${update.status}.`);
  }
  const keep = <T>(next: T | undefined, current: T): T => (next === undefined ? current : next);
  // Only non-terminal jobs reach this point, so the record carries no outputs or error to drop.
  const common = {
    ...job,
    providerRef: keep(update.providerRef, job.providerRef),
    notice: keep(update.notice, job.notice),
    progress: keep(update.progress, job.progress),
    creditsUsed: keep(update.creditsUsed, job.creditsUsed),
    reservedUsd: keep(update.reservedUsd, job.reservedUsd),
    retrieved: keep(update.retrieved, job.retrieved),
    revision: job.revision + 1,
    updatedAt: now,
  };
  if (update.status === "completed") {
    return JobSchema.parse({ ...common, status: "completed", outputs: update.outputs, completedAt: now, progress: 1 });
  }
  if (update.status === "failed") {
    return JobSchema.parse({ ...common, status: "failed", error: update.error, failedAt: now, notice: keep(update.notice, null) });
  }
  return JobSchema.parse({ ...common, status: update.status });
}

/** The persistence port executors and the run orchestration use. `store.jobs` implements it on SQLite. */
export interface JobStorePort {
  /** Inserts once per requestId; a repeat returns the saved job with `created: false`. */
  add(job: Job): { job: Job; created: boolean };
  get(id: string): Job | undefined;
  getByRequest(requestId: string): Job | undefined;
  /** Every job not completed or failed, oldest first, for restart recovery. */
  listUnfinished(): Job[];
  /** Saves `next` only if the stored job is still `previous` and not terminal. Never completes a job. */
  transition(previous: Job, next: Job): boolean;
}

export const EstimateSummarySchema = z
  .object({
    kind: z.enum(["free", "quoted", "unquoted", "rejected"]),
    usd: z.number().nonnegative().nullable(),
    credits: z.number().nonnegative().nullable(),
    /** `live` is the provider's quote; `hint` is the recipe's ceiling, reserved until the run settles. */
    source: z.enum(["live", "hint"]).optional(),
    note: z.string().max(600),
  })
  .strict();
export type EstimateSummary = z.infer<typeof EstimateSummarySchema>;

/**
 * What a spending tool returns instead of submitting: the UI gate (or auto-approve under the
 * allowance) passes an accepted proposal to `submit_proposal`, which turns it into jobs.
 */
export const GenerationProposalSchema = z
  .object({
    id: IdSchema,
    projectId: IdSchema,
    capability: CapabilitySchema,
    recipeId: RecipeIdSchema,
    recipeTitle: z.string().max(120),
    /**
     * The backend a workflow proposal runs on (Settings, Backends). Submitting runs it there or
     * refuses; it never moves to another backend without a new proposal saying so.
     */
    backendId: BackendIdSchema.optional(),
    prompt: z.string().min(1).max(10_000),
    /**
     * The model-independent shot spec the prompt was rendered from. Changing the recipe re-renders
     * it on the server; absent on proposals saved before shot specs (their prompt is kept as is).
     */
    spec: ShotSpecSchema.optional(),
    /** The prompt grammar the recipe's renderer used. */
    promptStyle: PromptStyleSchema.optional(),
    /** The person edited the rendered prompt on the card; the edit is what runs. */
    promptEdited: z.boolean().optional(),
    references: z.array(z.object({ role: JobInputSchema.shape.role, assetId: IdSchema }).strict()).max(16),
    aspectRatio: AspectRatioSchema.optional(),
    durationSeconds: z.number().positive().max(60).optional(),
    /** Extra named workflow slots the recipe accepts, such as a voice sample's transcript. */
    slots: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
    /** A fixed workflow seed; absent means one seed per job. */
    seed: z.number().int().min(0).max(4_294_967_295).optional(),
    count: z.number().int().min(1).max(8),
    target: GenerationTargetSchema,
    /** Estimate for one run; the total is this times `count`. */
    estimate: EstimateSummarySchema,
  })
  .strict();
export type GenerationProposal = z.infer<typeof GenerationProposalSchema>;
