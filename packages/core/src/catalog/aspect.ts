/**
 * Aspect ratio as a capability a recipe declares (PRD F14).
 *
 * - A Router recipe names its ratios in `limits.aspectRatios`; the request body builder refuses any
 *   other ratio, so that list is the whole answer.
 * - A workflow recipe with width and height slots makes the named ratios of its preset sizes (the
 *   sidecar's, else the recipe's), each counted as the named ratio it is within 2 percent of. That is
 *   the rule the workflow executor's `pickSize` uses to turn a requested ratio into a size, so a
 *   ratio listed here always finds a size there, and a size no named ratio is within 2 percent of
 *   (Wan's 480x832, for example) is offered to no ratio.
 * - A workflow without size slots makes whatever size its graph fixes: its default ratio when the
 *   catalog names one, or the named ratio of its default width and height, else none.
 * - The mock makes any ratio.
 * - A recipe whose output has no picture (speech, transcripts, text) declares no ratio and is never
 *   limited by one: `supportsAspectRatio` is true for any ratio, so a voice-over for a 16:9 piece
 *   still finds its speech recipe.
 *
 * `verifiedAspectRatios` records which of those a logged real run passed at (docs/VERIFICATION.md);
 * the rest are offered and marked unverified, never hidden.
 * @packageDocumentation
 */
import { type AspectRatio, AspectRatioSchema, capabilityMedia, ratioValue } from "./capabilities";
import type { Recipe, WorkflowRecipe } from "./recipes";

const RATIO_TOLERANCE = 0.02;

/** The named ratio a width and height match within 2 percent, if any. */
export function namedAspectRatio(width: number, height: number): AspectRatio | undefined {
  const value = width / height;
  return AspectRatioSchema.options.find((ratio) => Math.abs(value - ratioValue(ratio)) < ratioValue(ratio) * RATIO_TOLERANCE);
}

function hasPicture(recipe: Recipe): boolean {
  const media = capabilityMedia(recipe.capability);
  return media === "image" || media === "video";
}

function namedRatios(sizes: readonly (readonly [number, number])[]): AspectRatio[] {
  const named = sizes.flatMap(([width, height]) => {
    const ratio = namedAspectRatio(width, height);
    return ratio ? [ratio] : [];
  });
  return [...new Set(named)];
}

/** The ratio a recipe makes when nothing sets its size: its default ratio, or that of its default size. */
function defaultRatio(recipe: Recipe): AspectRatio[] {
  if (recipe.defaults.aspectRatio) return [recipe.defaults.aspectRatio];
  const { width, height } = recipe.defaults;
  const ratio = width && height ? namedAspectRatio(width, height) : undefined;
  return ratio ? [ratio] : [];
}

function workflowAspectRatios(recipe: WorkflowRecipe): AspectRatio[] {
  const { sidecar } = recipe;
  if (!sidecar.slots.width || !sidecar.slots.height) return defaultRatio(recipe);
  // The same list, with the same precedence, as `pickSize` in packages/executors/src/workflow.ts.
  return namedRatios(sidecar.limits.sizes ?? recipe.limits.sizes ?? []);
}

/** The aspect ratios a recipe can make, in the order it declares them, without repeats. */
export function recipeAspectRatios(recipe: Recipe): AspectRatio[] {
  if (!hasPicture(recipe)) return [];
  if (recipe.kind === "mock") return [...AspectRatioSchema.options];
  if (recipe.kind === "workflow") return workflowAspectRatios(recipe);
  if (recipe.limits.aspectRatios?.length) return [...new Set(recipe.limits.aspectRatios)];
  const sized = namedRatios(recipe.limits.sizes ?? []);
  return sized.length > 0 ? sized : defaultRatio(recipe);
}

/** Whether a recipe can make output at `ratio`; always true for a recipe whose output has no picture. */
export function supportsAspectRatio(recipe: Recipe, ratio: AspectRatio): boolean {
  if (!hasPicture(recipe)) return true;
  return recipeAspectRatios(recipe).includes(ratio);
}

/**
 * Whether a logged real run passed at `ratio`. The mock never counts as verified; a recipe whose
 * output has no picture counts as verified at every ratio once it is verified at all.
 */
export function isAspectRatioVerified(recipe: Recipe, ratio: AspectRatio): boolean {
  if (recipe.kind === "mock" || recipe.verified === null) return false;
  if (!hasPicture(recipe)) return true;
  return (recipe.verifiedAspectRatios ?? []).includes(ratio) && supportsAspectRatio(recipe, ratio);
}
