/**
 * Recipe tags: what a recipe is meant for beyond its capability, shared by recipes and sidecars.
 * @packageDocumentation
 */
import { z } from "zod";

/**
 * `character_start` marks a text-to-image recipe suited to a character's first face lock. A tag on
 * its own never makes a recipe the default; see `DEFAULT_PURPOSE_RECIPE_IDS` in the server catalog.
 *
 * `offered` marks an unverified starter recipe the recipe selector lists whenever it can be placed
 * (for a Router recipe, whenever a Comfy key is set), without its model being switched on in
 * Settings. It changes what is listed, never what is picked: an unverified recipe still ranks after
 * every verified one and never replaces a capability's default.
 */
export const RecipeTagSchema = z.enum(["character_start", "offered"]);
export type RecipeTag = z.infer<typeof RecipeTagSchema>;

export const RecipeTagsSchema = z.array(RecipeTagSchema).max(8);
