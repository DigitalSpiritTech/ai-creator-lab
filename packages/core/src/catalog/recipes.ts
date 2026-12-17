/**
 * Recipes: concrete ways to fulfill a capability, either a hosted Router model with a semantic
 * field map, an API-format workflow with a slot sidecar, or the credit-free mock.
 * @packageDocumentation
 */
import { z } from "zod";
import { AspectRatioSchema, CapabilitySchema } from "./capabilities";
import { PromptStyleSchema } from "./prompt-style";
import { SlotSidecarSchema } from "./slots";
import { RecipeLengthSchema } from "./length";
import { RecipeTagsSchema } from "./tags";

export const RecipeIdSchema = z.string().regex(/^[a-z0-9][a-z0-9.-]{1,79}$/);
export const RouterModelIdSchema = z.string().regex(/^[\w.-]+\/[\w.-]+$/).max(200);
/** A backend in Settings: `cloud`, `router`, `env` (from COMFY_BASE_URL), or one a person added. */
export const BackendIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{1,39}$/);

/** Dotted path into a JSON body; numeric segments index arrays, e.g. `contents.0.parts`. */
export const BodyPathSchema = z.string().regex(/^[A-Za-z_][\w-]*(\.(\d+|[A-Za-z_][\w-]*))*$/).max(200);

export const RecipeLimitsSchema = z
  .object({
    aspectRatios: z.array(AspectRatioSchema).optional(),
    sizes: z.array(z.tuple([z.number().int().positive(), z.number().int().positive()])).optional(),
    sizeTiers: z.array(z.string()).optional(),
    maxReferences: z.number().int().nonnegative().optional(),
    durations: z.array(z.number().positive()).optional(),
    fps: z.number().positive().optional(),
    /** The voice sample must be longer than this many seconds, not merely as long (see `./voice`). */
    voiceSampleOverSeconds: z.number().positive().max(30).optional(),
    /** The model needs the words spoken in the voice sample (the `refText` slot), not only its sound. */
    voiceSampleNeedsTranscript: z.boolean().optional(),
  })
  .default({});

export const RecipeDefaultsSchema = z
  .object({
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    length: z.number().int().positive(),
    durationSeconds: z.number().positive(),
    aspectRatio: AspectRatioSchema,
    sizeTier: z.string(),
  })
  .partial()
  .default({});

const commonFields = {
  id: RecipeIdSchema,
  title: z.string().min(1).max(120),
  capability: CapabilitySchema,
  openWeights: z.boolean(),
  /** ISO date of the last real run that passed, or null when untested. */
  verified: z.iso.date().nullable(),
  costHint: z.string().max(200),
  /** Most this recipe is expected to cost in USD; reserved against the allowance when no live quote exists. */
  ceilingUsd: z.number().nonnegative().optional(),
  limits: RecipeLimitsSchema,
  defaults: RecipeDefaultsSchema,
  notes: z.string().max(600).optional(),
  tags: RecipeTagsSchema.optional(),
  /** The prompt grammar the model reads; inferred from the id or model when absent (see `inferPromptStyle`). */
  promptStyle: PromptStyleSchema.optional(),
  /** How long one run can be and how a longer take is made (see `resolveLengthStrategy`). */
  length: RecipeLengthSchema.optional(),
  /**
   * The aspect ratios a logged real run has passed at (docs/VERIFICATION.md). A ratio the recipe
   * supports but has not been verified at is offered and marked, never hidden (see `./aspect`).
   */
  verifiedAspectRatios: z.array(AspectRatioSchema).max(9).optional(),
};

const FieldTargetSchema = z
  .object({
    path: BodyPathSchema,
    /** Optional lookup from the semantic value (for example "9:16") to the native value ("1080x1920"). */
    values: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
  })
  .strict();
export const FieldTargetsSchema = z.union([FieldTargetSchema, z.array(FieldTargetSchema).min(1).max(4)]);
export type FieldTargets = z.infer<typeof FieldTargetsSchema>;

export const ImageFieldSchema = z
  .object({
    path: BodyPathSchema,
    /** `append` pushes one item per image into the array at path; `set` writes the first image at path; `indexed` writes each image to its own path from `paths`. */
    mode: z.enum(["append", "set", "indexed"]),
    /** With mode `indexed`: the body path for each image position, for example input_image, input_image_2. */
    paths: z.array(BodyPathSchema).max(16).optional(),
    /** How the bytes travel: raw base64, a `data:` URL, or a short-lived uploaded asset URL. */
    encoding: z.enum(["base64", "data_url", "url"]),
    /** JSON template per image; the strings "{data}", "{mime}", and "{role}" are replaced. */
    item: z.unknown(),
    /** Role per position for `{role}`, the last one repeating, e.g. ["first_frame", "last_frame"]. */
    roles: z.array(z.string()).optional(),
    min: z.number().int().nonnegative().default(0),
    max: z.number().int().positive(),
  })
  .strict();
export type ImageField = z.infer<typeof ImageFieldSchema>;

/**
 * Where the one input clip goes (`GenerationInput.video`, a video upscale's source). `url` uploads
 * it to Comfy's short-lived storage first and sends the download URL; `data_url` and `base64` send
 * the bytes inline, which counts against Router's 100 MiB body cap.
 */
export const VideoFieldSchema = z
  .object({
    path: BodyPathSchema,
    encoding: z.enum(["url", "data_url", "base64"]),
  })
  .strict();
export type VideoField = z.infer<typeof VideoFieldSchema>;

export const RouterOutputFamilySchema = z.enum(["gemini", "flux", "minimax", "wan", "kling", "seedance", "ltx", "openai", "pruna", "binary"]);
export type RouterOutputFamily = z.infer<typeof RouterOutputFamilySchema>;

export const RouterFieldMapSchema = z
  .object({
    template: z.record(z.string(), z.unknown()).default({}),
    /** Absent for models that take no prompt (an upscaler); the semantic prompt is then not sent. */
    prompt: FieldTargetsSchema.optional(),
    images: ImageFieldSchema.optional(),
    video: VideoFieldSchema.optional(),
    aspectRatio: FieldTargetsSchema.optional(),
    sizeTier: FieldTargetsSchema.optional(),
    duration: FieldTargetsSchema.optional(),
    seed: FieldTargetsSchema.optional(),
    output: RouterOutputFamilySchema.optional(),
  })
  .strict();
export type RouterFieldMap = z.infer<typeof RouterFieldMapSchema>;

export const RouterRecipeSchema = z.object({
  ...commonFields,
  kind: z.literal("router"),
  provider: z.string().min(1).max(80),
  model: RouterModelIdSchema,
  fieldMap: RouterFieldMapSchema,
  /**
   * How Router delivers the result. Absent or `sync`: `POST /v2/models/{provider}/{model}` holds the
   * connection until the model finishes (bounded at 10 minutes). `queued`: the model is queued-only,
   * so the job is submitted to `POST .../requests`, its request id saved, and the result collected
   * by polling (https://docs.comfy.org/development/comfy-router/queue).
   */
  delivery: z.enum(["sync", "queued"]).optional(),
  /**
   * B34: a measured recipe's expected cost, used when Router answers an estimated range at this size
   * tier: the run reserves min(range top, `maxUsd`) against the monthly budget and shows it, and
   * the range top still counts against the operator ceiling. `maxUsd` is at least 1.5 times the
   * highest measured cost plus room for the maximum reference count; `typicalUsd` is what a measured
   * run usually costs. Exact quotes, unknown prices, and other size tiers are unchanged.
   */
  expectedCost: z
    .object({ maxUsd: z.number().positive(), typicalUsd: z.number().positive(), sizeTier: z.string().min(1).max(8) })
    .strict()
    .optional(),
  /**
   * B34: set only on a job's recipe snapshot, at admission, when the expected reservation applied to
   * that run (a range at `expectedCost.sizeTier`): what the monthly budget counts for it. The job's
   * own `reservedUsd` stays Router's worst case, which the operator ceiling counts. Never in the
   * catalog and never taken from a client: the gate strips any it receives and sets it from the
   * server's own estimate. A build before B34 strips the key (this schema is not strict) and counts
   * the worst case on both sides. Reading is safe, but resubmitting across builds conflicts (TASKS B37).
   */
  admission: z.object({ budgetReservedUsd: z.number().nonnegative() }).strict().optional(),
}).refine((recipe) => recipe.fieldMap.video?.encoding !== "url" || recipe.delivery === "queued", {
  // A sync replay rebuilds the body, and a new upload is a new signed URL under the same idempotency
  // key, which Router refuses (409), so a lost response would never converge. Only the queued path
  // resends the body it saved.
  message: 'A Router recipe that sends its clip by URL (fieldMap.video.encoding "url") must use delivery "queued", so a resend reuses the saved body and its signed URL.',
  path: ["delivery"],
});

/** B34: a recipe without an admission record (the gate sets its own at admission; see `admission`). */
export function withoutAdmission<T extends { kind: string }>(recipe: T): T {
  if (recipe.kind !== "router" || !("admission" in recipe)) return recipe;
  const { admission: _admission, ...rest } = recipe as T & { admission?: unknown };
  void _admission;
  return rest as T;
}

/** B34: a Router recipe snapshot recording what the monthly budget counts for this run. */
export function withAdmission<T extends { kind: string }>(recipe: T, budgetReservedUsd: number): T {
  return recipe.kind === "router" ? { ...recipe, admission: { budgetReservedUsd } } : recipe;
}

export const WorkflowRecipeSchema = z.object({
  ...commonFields,
  kind: z.literal("workflow"),
  /** File name under `workflows/`. */
  file: z.string().regex(/^[\w.-]+\.api\.json$/),
  /**
   * Legacy: written as "cloud" by the catalog and kept so job snapshots saved before backends parse
   * unchanged. Nothing reads it; where a run goes is `backendId` (see `@/lib/catalog/availability`).
   */
  target: z.enum(["cloud", "any"]),
  /**
   * The backend this run is bound to, set on the snapshot a proposal and its jobs carry (never in the
   * catalog), so polling and retrieval after a restart reach the same server. Absent on jobs saved
   * before backends existed; those use the COMFY_BASE_URL client as before.
   */
  backendId: BackendIdSchema.optional(),
  sidecar: SlotSidecarSchema,
  /** Center-crop and Lanczos-scale image inputs to the output size before upload (the LTX graph needs this). */
  fitImages: z.boolean().default(false),
});

export const MockRecipeSchema = z.object({ ...commonFields, kind: z.literal("mock") });

export const RecipeSchema = z.discriminatedUnion("kind", [RouterRecipeSchema, WorkflowRecipeSchema, MockRecipeSchema]);
export type Recipe = z.infer<typeof RecipeSchema>;
export type RouterRecipe = z.infer<typeof RouterRecipeSchema>;
export type WorkflowRecipe = z.infer<typeof WorkflowRecipeSchema>;
export type MockRecipe = z.infer<typeof MockRecipeSchema>;
export type RecipeKind = Recipe["kind"];

/**
 * A recipe the catalog names but cannot run yet, because its request body or its workflow node is
 * not verified. It is listed (unverified, with its ceiling and what is pending) so the choice is
 * visible, and it is never proposed, placed, or submitted. It becomes a `Recipe` once the pending
 * piece is written and one real run passes (docs/VERIFICATION.md).
 */
export const PlannedRecipeSchema = z
  .object({
    id: RecipeIdSchema,
    title: z.string().min(1).max(120),
    capability: CapabilitySchema,
    kind: z.enum(["router", "workflow"]),
    openWeights: z.boolean(),
    verified: z.null(),
    costHint: z.string().max(200),
    ceilingUsd: z.number().nonnegative(),
    /** The Router model id, or the workflow node it is expected to use. */
    candidate: z.string().min(1).max(200),
    /** What must be written and verified before it can run. */
    pending: z.string().min(1).max(800),
  })
  .strict();
export type PlannedRecipe = z.infer<typeof PlannedRecipeSchema>;
