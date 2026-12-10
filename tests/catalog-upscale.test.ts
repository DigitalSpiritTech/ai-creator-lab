/**
 * Video upscaling (PRD F14 addendum): `video_upscale` is a capability whose output is video. Pruna
 * P-Video Upscale on Router is runnable and verified (TASKS B29); every other upscaler Comfy
 * documents today is listed as planned, never in the runnable catalog.
 */
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { capabilityMedia, CapabilitySchema, PlannedRecipeSchema, RecipeSchema, recipeAspectRatios, RouterRecipeSchema } from "@creator-lab/core/catalog";
import { ceilingFor } from "@creator-lab/executors/router";
import { defaultRecipes, recipesFor } from "@creator-lab/recipes/defaults";
import { PLANNED_UPSCALE_RECIPES, plannedUpscaleRecipe } from "@creator-lab/recipes/upscale";

const workflowsDir = fileURLToPath(new URL("../packages/recipes/workflows", import.meta.url));

test("video_upscale is a capability whose output is a video", () => {
  assert.equal(CapabilitySchema.parse("video_upscale"), "video_upscale");
  assert.equal(capabilityMedia("video_upscale"), "video");
});

test("the documented upscalers are planned, unverified, with a ceiling and what is pending", async () => {
  const ids = PLANNED_UPSCALE_RECIPES.map((recipe) => recipe.id);
  assert.deepEqual(ids, [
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
  assert.equal(plannedUpscaleRecipe("router-bfl-video-upscale-v1")?.kind, "router");
  assert.equal(plannedUpscaleRecipe("router-pruna-p-video-upscale"), undefined, "Pruna is a recipe now, not a plan");
  assert.equal(plannedUpscaleRecipe("nope"), undefined);
  const catalog = await defaultRecipes(workflowsDir, { mocks: true });
  assert.deepEqual(
    catalog.filter((recipe) => ids.includes(recipe.id)),
    [],
    "nothing planned is proposed or run",
  );
});

test("Pruna P-Video Upscale is the one runnable upscaler: queued on Router, verified, a 9:16 clip by URL, a ceiling by whole seconds", async () => {
  const catalog = await defaultRecipes(workflowsDir, { mocks: true });
  const upscalers = recipesFor(catalog, "video_upscale");
  assert.deepEqual(upscalers.map((recipe) => recipe.id), ["router-pruna-p-video-upscale", "mock-video-upscale"]);
  const pruna = upscalers[0];
  assert.ok(pruna.kind === "router");
  assert.equal(pruna.model, "pruna/p-video-upscale");
  assert.equal(pruna.delivery, "queued");
  assert.equal(pruna.verified, "2026-12-10", "the B29 run in docs/VERIFICATION.md");
  assert.deepEqual(pruna.verifiedAspectRatios, ["9:16"]);
  assert.deepEqual(pruna.fieldMap.video, { path: "input.video", encoding: "url" });
  assert.equal(pruna.fieldMap.prompt, undefined, "an upscaler takes no prompt");
  assert.equal(pruna.fieldMap.images, undefined);
  assert.deepEqual(pruna.fieldMap.template, { input: { target: "1080p" } });
  assert.deepEqual(recipeAspectRatios(pruna), ["9:16"]);
  assert.deepEqual(pruna.limits.sizes, [[1080, 1920]]);
  // 25.32 credits measured for 5.04 s, over 15 s at 210 credits per USD, then 1.5 times.
  const measured = ((25.32 / 5.04) * 15) / 210;
  assert.ok(Math.abs(pruna.ceilingUsd! / measured - 1.5) < 0.02, `ceiling ${pruna.ceilingUsd} is about 1.5 times ${measured.toFixed(3)}`);
  assert.equal(ceilingFor(pruna, { prompt: "p", images: [] }), 0.54, "no length: the 15 s ceiling");
  assert.equal(ceilingFor(pruna, { prompt: "p", images: [], durationSeconds: 15 }), 0.54);
  // Billed in whole seconds of output: a 5.04 s crop reserves for 6 s, which covers the documented 6 x 6.03 credits.
  const short = ceilingFor(pruna, { prompt: "p", images: [], durationSeconds: 5.04 })!;
  assert.equal(short, 0.22);
  assert.ok(short * 210 >= 6 * 6.03);
});

test("a Router recipe that sends its clip by URL must be queued, so a resend never rebuilds the body (QA L2)", async () => {
  const catalog = await defaultRecipes(workflowsDir, { mocks: true });
  const pruna = catalog.find((recipe) => recipe.id === "router-pruna-p-video-upscale");
  assert.ok(pruna?.kind === "router");
  assert.doesNotThrow(() => RouterRecipeSchema.parse(pruna), "Pruna is queued and takes the clip by URL");
  for (const delivery of [undefined, "sync"] as const) {
    const sync = RouterRecipeSchema.safeParse({ ...pruna, delivery });
    assert.equal(sync.success, false, `delivery ${delivery} with a URL clip is refused`);
    assert.deepEqual(sync.error!.issues.map((issue) => issue.path), [["delivery"]]);
    assert.match(sync.error!.issues[0].message, /sends its clip by URL .* must use delivery "queued"/);
    assert.equal(RecipeSchema.safeParse({ ...pruna, delivery }).success, false, "the catalog union refuses it too");
  }
  // An inline clip carries the same bytes on every replay, so a sync recipe may take one.
  for (const encoding of ["data_url", "base64"] as const) {
    const inline: unknown = { ...pruna, delivery: "sync", fieldMap: { ...pruna.fieldMap, video: { path: "input.video", encoding } } };
    assert.equal(RouterRecipeSchema.safeParse(inline).success, true, encoding);
  }
  for (const recipe of catalog) {
    if (recipe.kind === "router" && recipe.fieldMap.video?.encoding === "url") assert.equal(recipe.delivery, "queued", recipe.id);
  }
});
