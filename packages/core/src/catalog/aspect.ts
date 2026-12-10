/**
 * Aspect ratio as a capability a recipe declares (PRD F14). A Router recipe names its ratios in
 * `limits.aspectRatios`; a workflow recipe has preset sizes (its sidecar's, else the recipe's), each
 * counted as the named ratio it is within 2 percent of, the same tolerance the workflow executor
 * uses to pick a size. The mock makes any ratio. A recipe that declares nothing makes its defaults
 * only: the default ratio when it has one, else no named ratio at all.
 *
 * `verifiedAspectRatios` records which of those a logged real run passed at; the rest are offered
 * and marked unverified.
 * @packageDocumentation
 */
import { type AspectRatio, AspectRatioSchema, ratioValue } from "./capabilities";
import type { Recipe } from "./recipes";

const RATIO_TOLERANCE = 0.02;

/** The named ratio a width and height match within 2 percent, if any. */
export function namedAspectRatio(width: number, height: number): AspectRatio | undefined {
  const value = width / height;
  return AspectRatioSchema.options.find((ratio) => Math.abs(value - ratioValue(ratio)) < ratioValue(ratio) * RATIO_TOLERANCE);
}

/** The aspect ratios a recipe can make, in the order it declares them. */
export function recipeAspectRatios(recipe: Recipe): AspectRatio[] {
  if (recipe.kind === "mock") return [...AspectRatioSchema.options];
  if (recipe.limits.aspectRatios?.length) return [...new Set(recipe.limits.aspectRatios)];
  const sizes = (recipe.kind === "workflow" ? recipe.sidecar.limits.sizes : undefined) ?? recipe.limits.sizes ?? [];
  const named = sizes.flatMap(([width, height]) => {
    const ratio = namedAspectRatio(width, height);
    return ratio ? [ratio] : [];
  });
  if (named.length > 0) return [...new Set(named)];
  return recipe.defaults.aspectRatio ? [recipe.defaults.aspectRatio] : [];
}

/** Whether a recipe can make output at `ratio`. */
export function supportsAspectRatio(recipe: Recipe, ratio: AspectRatio): boolean {
  return recipeAspectRatios(recipe).includes(ratio);
}

/** Whether a logged real run passed at `ratio` (the mock never counts as verified). */
export function isAspectRatioVerified(recipe: Recipe, ratio: AspectRatio): boolean {
  return recipe.kind !== "mock" && recipe.verified !== null && (recipe.verifiedAspectRatios ?? []).includes(ratio);
}
