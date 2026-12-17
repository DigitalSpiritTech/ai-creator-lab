/**
 * The premium hosted image recipes (Nano Banana Pro 3, GPT Image 2.6 Flare and Sunburst, GPT Image 2
 * edit): every body fits the model's published Router schema (saved under fixtures/router), the
 * recipe selector lists them with a Comfy key and without a Settings switch, a model that is both a
 * starter and switched on is listed once, and none is ever picked over a verified recipe or in place
 * of a default. The Router executor runs a GPT Image edit end to end against a fake port.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import type { RunResult } from "@comfyorg/sdk";
import sharp from "sharp";
import { AspectRatioSchema, checkAgainstSchema, recipeAspectRatios, requestBodySchema, type Capability, type Recipe, type RouterRecipe } from "@creator-lab/core/catalog";
import { inferPromptStyle } from "@creator-lab/core/catalog";
import { DEFAULT_RECIPE_IDS, PREMIUM_IMAGE_RECIPES, ROUTER_RECIPES, defaultRecipes, recipesFor } from "@creator-lab/recipes/defaults";
import { adapterRecipes } from "@creator-lab/recipes/router-adapters";
import { availableRecipes } from "@creator-lab/executors/availability";
import type { ExecutorSet } from "@creator-lab/executors";
import { buildRouterBody, prepareImages, type PreparedImage } from "@creator-lab/executors/router-body";
import { RouterExecutor, type RouterModelsPort } from "@creator-lab/executors/router";
import { pickRecipe } from "@/server/tools/proposals";
import { MemoryJobStore, admitJob } from "./support/memory-job-store";

const workflowsDir = fileURLToPath(new URL("../packages/recipes/workflows/", import.meta.url));
const schemaDocument = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/router/${name}`, import.meta.url), "utf8")).document;
const SCHEMAS: Record<string, unknown> = {
  "vertexai/gemini-nano-banana-pro-3": schemaDocument("schema-vertexai__gemini-nano-banana-pro-3.json"),
  "vertexai/gemini-3-pro-image": schemaDocument("schema-vertexai__gemini-3-pro-image.json"),
  "openai/gpt-image-2": schemaDocument("schema-openai__gpt-image-2.json"),
  "openai/gpt-image-2.6-flare": schemaDocument("schema-openai__gpt-image-2.6-flare.json"),
  "openai/gpt-image-2.6-sunburst": schemaDocument("schema-openai__gpt-image-2.6-sunburst.json"),
  "openai/gpt-image-1.5": schemaDocument("schema-openai__gpt-image-1.5.json"),
};
/** The 1x1 PNG Router's own edit example uses; the checker validates shape, not pixels. */
const ONE_PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const image: PreparedImage = { base64: ONE_PIXEL, mime: "image/png" };
const NEW_IDS = PREMIUM_IMAGE_RECIPES.map((recipe) => recipe.id);
const everything = { forRecipe: () => ({}) } as unknown as ExecutorSet;

function problems(recipe: RouterRecipe, body: unknown): string[] {
  const document = SCHEMAS[recipe.model];
  assert.ok(document, `a saved schema for ${recipe.model}`);
  return checkAgainstSchema(body, requestBodySchema(document)!, document);
}

function bodyFor(recipe: RouterRecipe, ratio: string, references: number): Record<string, unknown> {
  const images = Array.from({ length: references }, () => image);
  return buildRouterBody(recipe, { prompt: "A woman in her thirties holds a ceramic mug.", images: images.map(() => "x"), aspectRatio: ratio as never }, images);
}

test("the premium recipes are the seven asked for, each verified at 9:16 on December 17", () => {
  assert.deepEqual(NEW_IDS, [
    "router-nano-banana-pro-3-t2i",
    "router-nano-banana-pro-3-edit",
    "router-gpt-image-2.6-flare-t2i",
    "router-gpt-image-2.6-flare-edit",
    "router-gpt-image-2.6-sunburst-t2i",
    "router-gpt-image-2.6-sunburst-edit",
    "router-gpt-image-2-edit",
  ]);
  for (const recipe of PREMIUM_IMAGE_RECIPES) {
    assert.equal(recipe.verified, "2026-12-17", recipe.id);
    assert.deepEqual(recipe.verifiedAspectRatios, ["9:16"], recipe.id);
    assert.match(recipe.costHint, /measured December 17, 2026/, recipe.id);
    assert.equal(recipe.tags, undefined, `${recipe.id}: verified, so listed without the offered tag`);
    assert.ok(recipe.ceilingUsd && recipe.ceilingUsd > 0, recipe.id);
    assert.equal(inferPromptStyle(recipe), recipe.provider === "openai" ? "gpt-image" : "gemini-image", recipe.id);
  }
  assert.ok(ROUTER_RECIPES.some((recipe) => recipe.id === "router-nano-banana-pro-edit" && recipe.model === "vertexai/gemini-3-pro-image"), "the existing Pro stays");
  assert.deepEqual(ROUTER_RECIPES.slice(-PREMIUM_IMAGE_RECIPES.length).map((recipe) => recipe.id), NEW_IDS, "they come after every other Router recipe");
});

test("every premium body fits its model's published schema at every offered ratio, from text and with 1 to 16 images", () => {
  for (const recipe of PREMIUM_IMAGE_RECIPES) {
    const counts = recipe.capability === "image_edit" ? [1, 3, recipe.limits.maxReferences!] : [0];
    for (const ratio of recipeAspectRatios(recipe)) {
      for (const count of counts) {
        const body = bodyFor(recipe, ratio, count);
        assert.deepEqual(problems(recipe, body), [], `${recipe.id} at ${ratio} with ${count} images`);
        if (recipe.provider === "openai") {
          // Presence of `image` selects the edit; generation must not carry it.
          assert.equal("image" in body, recipe.capability === "image_edit", recipe.id);
          if (count) assert.deepEqual(body.image, Array(count).fill(`data:image/png;base64,${ONE_PIXEL}`));
        }
      }
    }
  }
});

test("the schema check stays meaningful: it refuses what Router refuses for these models", () => {
  const flare = PREMIUM_IMAGE_RECIPES.find((recipe) => recipe.id === "router-gpt-image-2.6-flare-edit")!;
  const edit = bodyFor(flare, "9:16", 2);
  assert.match(problems(flare, { ...edit, image: Array(17).fill(edit.image as string[]).flat().slice(0, 17) }).join(" "), /body\.image matches none of the allowed shapes/, "17 images fit neither one image nor an array of up to 16");
  assert.match(problems(flare, { ...edit, quality: "ultra" }).join(" "), /quality must be one of/);
  assert.match(problems(flare, { ...edit, n: 11 }).join(" "), /at most 10/);
  assert.match(problems(flare, { size: "864x1536" }).join(" "), /prompt is required/);
  const pro3 = PREMIUM_IMAGE_RECIPES.find((recipe) => recipe.id === "router-nano-banana-pro-3-edit")!;
  const gemini = bodyFor(pro3, "9:16", 1) as { generationConfig: { imageConfig: Record<string, unknown> } };
  const badRatio = structuredClone(gemini);
  badRatio.generationConfig.imageConfig.aspectRatio = "5:7";
  assert.match(problems(pro3, badRatio).join(" "), /aspectRatio must be one of/);
  const badSize = structuredClone(gemini);
  // The checker reads no `pattern`, so a malformed "WIDTHxHEIGHT" string is Router's to refuse; a
  // number fits neither the named sizes nor the exact-size string.
  badSize.generationConfig.imageConfig.imageSize = 2048;
  assert.match(problems(pro3, badSize).join(" "), /imageSize matches none of the allowed shapes/);
});

test("adapter bodies for GPT Image 2 and 1.5 (Settings) fit their schemas; 1.5 keeps its three standard sizes", () => {
  for (const model of ["openai/gpt-image-2", "openai/gpt-image-1.5"]) {
    for (const recipe of adapterRecipes([model])) {
      for (const ratio of recipeAspectRatios(recipe)) {
        const count = recipe.capability === "image_edit" ? 2 : 0;
        assert.deepEqual(problems(recipe, bodyFor(recipe, ratio, count)), [], `${recipe.id} ${ratio}`);
      }
    }
  }
  const sizes = adapterRecipes(["openai/gpt-image-1.5"]).map((recipe) => [recipe.fieldMap.aspectRatio].flat()[0]?.values);
  for (const values of sizes) assert.deepEqual(values, { "1:1": "1024x1024", "2:3": "1024x1536", "3:2": "1536x1024" });
});

test("the selector lists the premium recipes with a Comfy key and no Settings switch, and never without a runnable executor", async () => {
  const recipes = await defaultRecipes(workflowsDir, { mocks: false });
  for (const capability of ["text_to_image", "image_edit"] as const) {
    const offered = availableRecipes(recipes, capability, { executors: everything, routerModels: [] }).map(({ recipe }) => recipe.id);
    for (const recipe of PREMIUM_IMAGE_RECIPES.filter((entry) => entry.capability === capability)) assert.ok(offered.includes(recipe.id), `${recipe.id} offered`);
    // The ranked list (what routing offers) puts every verified recipe first.
    const ranked = recipesFor(recipes, capability).map((recipe) => recipe.id);
    const firstUnverified = ranked.findIndex((id) => !recipes.find((recipe) => recipe.id === id)?.verified);
    const lastVerified = ranked.findLastIndex((id) => recipes.find((recipe) => recipe.id === id)?.verified);
    assert.ok(firstUnverified > lastVerified, `${capability}: verified recipes are listed first`);
    // Other unverified starters keep their rule: listed only once switched on.
    if (capability === "text_to_image") assert.ok(!offered.includes("router-nano-banana-pro-t2i"));
    const noKey = { forRecipe: (recipe: Recipe) => (recipe.kind === "router" ? undefined : {}) } as unknown as ExecutorSet;
    const withoutKey = availableRecipes(recipes, capability, { executors: noKey, routerModels: [] }).map(({ recipe }) => recipe.id);
    assert.ok(!withoutKey.some((id) => NEW_IDS.includes(id)), "nothing hosted is offered without a key");
  }
});

test("a model that is a starter and also switched on in Settings is listed once, and both ids still resolve", async () => {
  const models = ["vertexai/gemini-nano-banana-pro-3", "openai/gpt-image-2.6-flare", "openai/gpt-image-2.6-sunburst", "openai/gpt-image-2", "vertexai/gemini-3-pro-image"];
  const adapted = adapterRecipes(models);
  for (const id of ["router-openai-gpt-image-2.6-flare-image-edit", "router-vertexai-gemini-nano-banana-pro-3-text-to-image", "router-vertexai-gemini-3-pro-image-image-edit"]) {
    assert.ok(adapted.some((recipe) => recipe.id === id), `${id} resolves`);
  }
  const recipes = [...(await defaultRecipes(workflowsDir, { mocks: false })), ...adapted];
  for (const capability of ["text_to_image", "image_edit"] as const) {
    const offered = availableRecipes(recipes, capability, { executors: everything, routerModels: models }).map(({ recipe }) => recipe);
    const keys = offered.filter((recipe): recipe is RouterRecipe => recipe.kind === "router").map((recipe) => `${recipe.model} ${recipe.capability}`);
    assert.equal(new Set(keys).size, keys.length, `${capability}: no model twice (${keys.join(", ")})`);
    for (const starter of PREMIUM_IMAGE_RECIPES.filter((recipe) => recipe.capability === capability)) assert.ok(offered.some((recipe) => recipe.id === starter.id), `${starter.id} is the one listed`);
  }
  // GPT Image 2 from text has no starter, so its adapter recipe is listed.
  const t2i = availableRecipes(recipes, "text_to_image", { executors: everything, routerModels: models }).map(({ recipe }) => recipe.id);
  assert.ok(t2i.includes("router-openai-gpt-image-2-text-to-image"));
});

test("the premium recipes never displace a default and are never picked over a verified recipe that fits", async () => {
  const all = await defaultRecipes(workflowsDir, { mocks: true });
  const without = all.filter((recipe) => !NEW_IDS.includes(recipe.id));
  const ratios = AspectRatioSchema.options;
  type Preferred = Parameters<typeof pickRecipe>[4];
  const preferences: Preferred[] = [[undefined], [undefined, "router-nano-banana-pro-edit"], [undefined, "z-image-turbo-t2i"]];
  // Also the flow where no workflow can run (Cloud removed, the self-hosted default lacks the graph):
  // only Router recipes are runnable, so the ranked fallback decides.
  const routerOnly = { forRecipe: (recipe: Recipe) => (recipe.kind === "workflow" ? undefined : {}) } as unknown as ExecutorSet;
  let executors = everything;
  const attempt = (recipes: Recipe[], capability: Capability, references: number, ratio: (typeof ratios)[number], preferred: Preferred) => {
    try {
      return pickRecipe(recipes, executors, capability, references, preferred, undefined, ratio).id;
    } catch {
      return null;
    }
  };
  let compared = 0;
  for (const scenario of [everything, routerOnly]) {
  executors = scenario;
  for (const capability of ["text_to_image", "image_edit"] as const) {
    const counts = capability === "text_to_image" ? [0] : Array.from({ length: 16 }, (_, i) => i + 1);
    for (const references of counts) {
      for (const ratio of ratios) {
        for (const preferred of preferences) {
          const before = attempt(without, capability, references, ratio, preferred);
          const after = attempt(all, capability, references, ratio, preferred);
          if (before !== null && !before.startsWith("mock-")) {
            assert.equal(after, before, `${capability}, ${references} refs, ${ratio}, preferring ${preferred[1] ?? "nothing"}`);
            compared += 1;
          } else if (after !== null && after !== before) {
            // Only where nothing real can run at all (15 or 16 references; the mock does not count) may one be chosen.
            assert.ok(NEW_IDS.includes(after), after);
            assert.ok(references > 14, `${after} chosen at ${references} references, ${ratio}`);
          }
        }
      }
    }
  }
  }
  assert.ok(compared > 100, `compared ${compared} choices`);
  // 08601d0's pick in the no-workflow flow, from text: its ranked fallback's first runnable recipe,
  // Nano Banana Pro from text (every hosted recipe was then unverified, so catalog order decided).
  executors = routerOnly;
  for (const ratio of ratios) assert.equal(attempt(all, "text_to_image", 0, ratio, [undefined]), "router-nano-banana-pro-t2i", ratio);
  for (const references of [1, 2, 3, 14]) assert.equal(attempt(all, "image_edit", references, "9:16", [undefined]), "router-nano-banana-2.1-edit", `${references} refs`);
  for (const capability of ["text_to_image", "image_edit"] as const) assert.ok(!NEW_IDS.includes(DEFAULT_RECIPE_IDS[capability]!.primary));
  // Named explicitly (the selector, or the assistant passing a recipe id), each one runs.
  for (const recipe of PREMIUM_IMAGE_RECIPES) {
    assert.equal(pickRecipe(all, everything, recipe.capability, recipe.capability === "image_edit" ? 2 : 0, [recipe.id], undefined, "9:16").id, recipe.id);
  }
});

function inline(data: unknown): RunResult {
  return { kind: "json", data, requestId: "req-gpt", servingProvider: null, droppedParams: null, replayed: false, creditsUsed: "16.4" } as RunResult;
}

test("a GPT Image 2.6 edit runs through the Router executor: schema-checked body, inline result, exact 9:16 kept; a 2:3 output is refused", async () => {
  const directory = await mkdtemp(join(tmpdir(), "acl-premium-"));
  try {
    const recipe = PREMIUM_IMAGE_RECIPES.find((entry) => entry.id === "router-gpt-image-2.6-flare-edit")!;
    const sheet = join(directory, "sheet.png");
    await sharp({ create: { width: 96, height: 64, channels: 3, background: "#406080" } }).png().toFile(sheet);
    for (const [width, height, expected] of [
      [864, 1536, "completed"],
      [1024, 1536, "failed"],
    ] as const) {
      const output = await sharp({ create: { width, height, channels: 3, background: "#000", noise: { type: "gaussian", mean: 128, sigma: 40 } } }).png().toBuffer();
      const calls: { model: string; body: Record<string, unknown>; key?: string }[] = [];
      const models: RouterModelsPort = {
        async run(model, body, options) {
          calls.push({ model, body, key: options?.idempotencyKey });
          return inline({ data: [{ b64_json: output.toString("base64") }], usage: { output_tokens: 1400 } });
        },
      };
      const jobs = new MemoryJobStore();
      const executor = new RouterExecutor({ jobs, models, schemaFor: async (model) => SCHEMAS[model] });
      const job = admitJob(jobs, { recipe, input: { prompt: "Change only the background to a sunlit kitchen.", images: [sheet], aspectRatio: "9:16" } });
      const submitted = await executor.submit(job);
      assert.equal(submitted.kind, "accepted");
      assert.equal(calls.length, 1);
      assert.equal(calls[0].model, "openai/gpt-image-2.6-flare");
      assert.equal(calls[0].key, job.id);
      assert.equal(calls[0].body.size, "864x1536");
      const [prepared] = await prepareImages([sheet], recipe);
      assert.deepEqual(calls[0].body.image, [`data:image/png;base64,${prepared.base64}`]);
      const retrieved = await executor.retrieve(job.id, { root: directory, folder: "media" });
      assert.equal(retrieved.kind, expected, `${width}x${height}`);
      if (retrieved.kind === "failed") assert.match(retrieved.error.message, /does not match the requested aspect ratio/);
      assert.equal(calls.length, 1, "never sent twice");
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
