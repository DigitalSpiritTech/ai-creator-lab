/**
 * Video upscaling (PRD F14 addendum): `video_upscale` is a capability whose output is video, and
 * every upscaler Comfy documents today is listed as planned, never in the runnable catalog.
 */
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { capabilityMedia, CapabilitySchema, PlannedRecipeSchema } from "@creator-lab/core/catalog";
import { defaultRecipes } from "@creator-lab/recipes/defaults";
import { PLANNED_UPSCALE_RECIPES, plannedUpscaleRecipe } from "@creator-lab/recipes/upscale";

const workflowsDir = fileURLToPath(new URL("../packages/recipes/workflows", import.meta.url));

test("video_upscale is a capability whose output is a video", () => {
  assert.equal(CapabilitySchema.parse("video_upscale"), "video_upscale");
  assert.equal(capabilityMedia("video_upscale"), "video");
});

test("the documented upscalers are planned, unverified, with a ceiling and what is pending", async () => {
  const ids = PLANNED_UPSCALE_RECIPES.map((recipe) => recipe.id);
  assert.deepEqual(ids, [
    "router-pruna-p-video-upscale",
    "router-bfl-video-upscale-v1",
    "router-ltx-video-upscale",
    "router-fal-crystal-video-upscaler",
    "topaz-video-upscale-cloud",
    "seedvr2-video-upscale-cloud",
    "esrgan-video-upscale-cloud",
  ]);
  for (const recipe of PLANNED_UPSCALE_RECIPES) {
    assert.doesNotThrow(() => PlannedRecipeSchema.parse(recipe), recipe.id);
    assert.equal(recipe.capability, "video_upscale");
    assert.equal(recipe.verified, null);
    assert.ok(recipe.ceilingUsd > 0, `${recipe.id} has a ceiling`);
    assert.match(recipe.pending, /docs\/VERIFICATION\.md/, `${recipe.id} names the run that makes it real`);
  }
  assert.equal(plannedUpscaleRecipe("router-pruna-p-video-upscale")?.kind, "router");
  assert.equal(plannedUpscaleRecipe("nope"), undefined);
  const catalog = await defaultRecipes(workflowsDir, { mocks: true });
  assert.deepEqual(
    catalog.filter((recipe) => recipe.kind !== "mock" && (recipe.capability === "video_upscale" || ids.includes(recipe.id))),
    [],
    "nothing planned is proposed or run",
  );
});
