/**
 * Aspect ratio as a recipe capability (PRD F14, TASKS B28): the ratios every starter recipe offers,
 * checked against what its executor will actually send, and the ratios a logged real run verified.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  type AspectRatio,
  AspectRatioSchema,
  audioSlotNames,
  capabilityMedia,
  imageSlotNames,
  isAspectRatioVerified,
  MockRecipeSchema,
  namedAspectRatio,
  type Recipe,
  recipeAspectRatios,
  type RouterRecipe,
  supportsAspectRatio,
  WorkflowGraphSchema,
  type WorkflowRecipe,
  WorkflowRecipeSchema,
} from "@creator-lab/core/catalog";
import { defaultRecipes, MOCK_RECIPES, ROUTER_RECIPES, WORKFLOW_META } from "@creator-lab/recipes/defaults";
import { adapterFor, adapterRecipes } from "@creator-lab/recipes/router-adapters";
import { loadWorkflowRecipes } from "@creator-lab/recipes/workflows";
import { buildRouterBody } from "@creator-lab/executors/router-body";
import { planWorkflow } from "@creator-lab/executors/workflow";

const workflowsDir = fileURLToPath(new URL("../packages/recipes/workflows", import.meta.url));
const graphOf = (recipe: WorkflowRecipe) => WorkflowGraphSchema.parse(JSON.parse(readFileSync(join(workflowsDir, recipe.file), "utf8")));
const ALL = AspectRatioSchema.options;
const FOUR = ["9:16", "16:9", "1:1", "4:5"];
const GEMINI = ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "9:16", "16:9", "21:9"];
const OPENAI_CUSTOM = ["1:1", "2:3", "3:2", "9:16", "16:9", "4:5", "3:4", "4:3"];

/** What each starter recipe offers, from its sidecar sizes (2 percent) or its Router limits. */
const EXPECTED: Record<string, string[]> = {
  "z-image-turbo-t2i": ["1:1", "16:9", "9:16", "4:5"],
  "qwen-image-edit-2511-1ref": FOUR,
  "qwen-image-edit-2511-2ref": FOUR,
  "qwen-image-edit-2511-3ref": FOUR,
  "qwen-image-2512-t2i": FOUR,
  "flux-2-dev-t2i": FOUR,
  "flux-2-dev-edit-1ref": FOUR,
  "flux-2-dev-edit-2ref": FOUR,
  "flux-2-dev-edit-3ref": FOUR,
  "krea-2-turbo-t2i": FOUR,
  "krea-2-turbo-style-reference": FOUR,
  "minimax-h3-t2i": FOUR,
  "minimax-h3-t2v": FOUR,
  "minimax-h3-i2v": FOUR,
  "minimax-h3-flf2v": FOUR,
  "minimax-h3-multiframe": FOUR,
  // 480x832 and 832x480 are 2.6 percent off 9:16 and 16:9, so they count for no ratio.
  "wan-2.2-t2v": ["9:16", "16:9"],
  "wan-2.2-i2v": ["9:16", "16:9"],
  "wan-2.2-flf2v": ["9:16", "16:9"],
  "wan-2.2-s2v": ["9:16", "16:9"],
  // B41: 576x1024 only.
  "ltx-2.5-a2v": ["9:16"],
  "ltx-2.5-i2v": ["9:16", "16:9", "1:1"],
  "ltx-2.5-flf2v": ["9:16", "16:9", "1:1"],
  "chatterbox-turbo-tts": [],
  "qwen3-tts-voice-clone": [],
  "fish-audio-transcribe-2-pro": [],
  "router-nano-banana-2.1-edit": GEMINI,
  "router-nano-banana-pro-edit": GEMINI,
  "router-nano-banana-pro-t2i": GEMINI,
  "router-kling-3-omni-i2v": ["9:16", "16:9", "1:1"],
  "router-kling-3-omni-flf2v": ["9:16", "16:9", "1:1"],
  "router-ltx-2.5-fast": ["9:16", "16:9"],
  "router-wan-3-i2v": ["9:16", "16:9", "1:1"],
  "router-wan-3-flf2v": ["9:16", "16:9", "1:1"],
  // An upscaler keeps its clip's shape; this one takes the Short's 9:16 crop only.
  "router-pruna-p-video-upscale": ["9:16"],
  // A40: a hosted voice by its id; no picture.
  "router-fish-s3-pro": [],
  "router-nano-banana-pro-3-t2i": GEMINI,
  "router-nano-banana-pro-3-edit": GEMINI,
  "router-gpt-image-2.6-flare-t2i": OPENAI_CUSTOM,
  "router-gpt-image-2.6-flare-edit": OPENAI_CUSTOM,
  "router-gpt-image-2.6-sunburst-t2i": OPENAI_CUSTOM,
  "router-gpt-image-2.6-sunburst-edit": OPENAI_CUSTOM,
  "router-gpt-image-2-edit": OPENAI_CUSTOM,
};

/** The ratios docs/VERIFICATION.md records a passing run at, per verified starter recipe. */
const VERIFIED: Record<string, string[]> = {
  // 9:16 from December 23, 2026 (TASKS B42): an episode's b-roll still through the app, 576x1024.
  "z-image-turbo-t2i": ["1:1", "4:5", "9:16"],
  "qwen-image-edit-2511-1ref": ["9:16"],
  "qwen-image-edit-2511-2ref": ["9:16", "16:9"],
  "qwen-image-edit-2511-3ref": ["9:16"],
  "qwen-image-2512-t2i": ["9:16"],
  "flux-2-dev-t2i": ["9:16"],
  "flux-2-dev-edit-1ref": ["9:16"],
  "flux-2-dev-edit-3ref": ["9:16"],
  "krea-2-turbo-t2i": ["9:16"],
  "krea-2-turbo-style-reference": ["9:16"],
  "minimax-h3-t2i": ["9:16"],
  "minimax-h3-t2v": ["9:16"],
  "minimax-h3-i2v": ["9:16"],
  "minimax-h3-flf2v": ["9:16"],
  "wan-2.2-t2v": ["9:16"],
  "wan-2.2-i2v": ["9:16"],
  "wan-2.2-flf2v": ["9:16"],
  "wan-2.2-s2v": ["9:16"],
  // December 22, 2026, the first run through the app (TASKS B41): a recording from a read at 576x1024.
  "ltx-2.5-a2v": ["9:16"],
  "ltx-2.5-i2v": ["9:16", "16:9"],
  "ltx-2.5-flf2v": ["9:16"],
  "router-nano-banana-2.1-edit": ["9:16"],
  "router-nano-banana-pro-edit": ["9:16"],
  "router-kling-3-omni-i2v": ["9:16"],
  "router-pruna-p-video-upscale": ["9:16"],
  // spike compare, December 17, 2026: 864x1536.
  "router-gpt-image-2.6-flare-t2i": ["9:16"],
  "router-gpt-image-2.6-flare-edit": ["9:16"],
  "router-gpt-image-2.6-sunburst-t2i": ["9:16"],
  "router-gpt-image-2.6-sunburst-edit": ["9:16"],
  "router-gpt-image-2-edit": ["9:16"],
  "router-nano-banana-pro-3-t2i": ["9:16"],
  "router-nano-banana-pro-3-edit": ["9:16"],
};

const STARTERS_BY_MODEL = new Map<string, RouterRecipe[]>();
for (const recipe of ROUTER_RECIPES) STARTERS_BY_MODEL.set(recipe.model, [...(STARTERS_BY_MODEL.get(recipe.model) ?? []), recipe]);

async function starterCatalog(): Promise<Recipe[]> {
  return defaultRecipes(workflowsDir, { mocks: true });
}

/** Every Router model id in the recorded catalog (October 26) that has an adapter. */
function adaptedModels(): string[] {
  const catalog = JSON.parse(readFileSync(fileURLToPath(new URL("./fixtures/router/catalog.json", import.meta.url)), "utf8")) as { data: { id: string }[] };
  return catalog.data.map((model) => model.id).filter((id) => adapterFor(id));
}

/** A minimal valid request for a workflow recipe at `ratio`: as many images as it has image slots. */
function workflowInput(recipe: WorkflowRecipe, ratio: AspectRatio) {
  return {
    prompt: "A test prompt.",
    images: imageSlotNames(recipe.sidecar).map((slot) => `${slot}.png`),
    ...(audioSlotNames(recipe.sidecar).length ? { audio: "voice.flac" } : {}),
    aspectRatio: ratio,
  };
}

function routerBody(recipe: RouterRecipe, ratio: AspectRatio) {
  const count = recipe.fieldMap.images?.min ?? 0;
  const png = { base64: "AAAA", mime: "image/png" };
  const clip = recipe.fieldMap.video ? { mime: "video/mp4" as const, url: "https://storage.googleapis.com/fixture/crop.mp4", base64: "AAAA" } : undefined;
  return buildRouterBody(recipe, { prompt: "p", images: Array(count).fill("a.png"), aspectRatio: ratio, ...(clip ? { video: "crop.mp4" } : {}) }, Array(count).fill(png), "this beat", clip);
}

test("a width and height count as a named ratio only within 2 percent, the workflow executor's rule", () => {
  assert.equal(namedAspectRatio(576, 1024), "9:16");
  assert.equal(namedAspectRatio(768, 1344), "9:16", "1.6 percent off");
  assert.equal(namedAspectRatio(1088, 1904), "9:16", "Kling's 9:16 output");
  assert.equal(namedAspectRatio(1344, 768), "16:9");
  assert.equal(namedAspectRatio(928, 1152), "4:5");
  assert.equal(namedAspectRatio(1024, 1024), "1:1");
  assert.equal(namedAspectRatio(480, 832), undefined, "2.6 percent off 9:16");
  assert.equal(namedAspectRatio(896, 1152), undefined, "7:9 is 2.8 percent off 4:5");
  assert.equal(namedAspectRatio(1120, 896), undefined, "5:4 is not a named ratio");
});

test("every starter recipe offers exactly the ratios its sidecar sizes or Router limits declare", async () => {
  const recipes = (await starterCatalog()).filter((recipe) => recipe.kind !== "mock");
  assert.deepEqual(recipes.map((recipe) => recipe.id).sort(), Object.keys(EXPECTED).sort(), "every starter recipe has an expected row");
  for (const recipe of recipes) assert.deepEqual(recipeAspectRatios(recipe), EXPECTED[recipe.id], recipe.id);
});

test("every ratio a workflow recipe offers finds a preset size of that ratio, and no other ratio does", async () => {
  const workflows = (await starterCatalog()).filter((recipe): recipe is WorkflowRecipe => recipe.kind === "workflow");
  for (const recipe of workflows) {
    const graph = graphOf(recipe);
    const offered = recipeAspectRatios(recipe);
    for (const ratio of ALL) {
      if (!recipe.sidecar.slots.width) continue;
      const run = () => planWorkflow(recipe, workflowInput(recipe, ratio), graph, 1);
      if (offered.includes(ratio)) {
        const plan = run();
        assert.equal(namedAspectRatio(plan.width!, plan.height!), ratio, `${recipe.id} at ${ratio}`);
      } else {
        assert.throws(run, /no preset size/, `${recipe.id} refuses ${ratio}`);
      }
    }
  }
});

test("every sidecar size satisfies the sidecar's own multipleOf, so an offered ratio can run", async () => {
  const workflows = (await starterCatalog()).filter((recipe): recipe is WorkflowRecipe => recipe.kind === "workflow");
  for (const recipe of workflows) {
    const multiple = recipe.sidecar.limits.multipleOf;
    if (!multiple) continue;
    for (const [width, height] of recipe.sidecar.limits.sizes ?? []) {
      assert.ok(width % multiple === 0 && height % multiple === 0, `${recipe.id} ${width}x${height} is not a multiple of ${multiple}`);
    }
  }
});

test("every ratio a Router recipe offers builds a body, and every other ratio is refused before any spend", async () => {
  const starters = (await starterCatalog()).filter((recipe): recipe is RouterRecipe => recipe.kind === "router");
  const models = adaptedModels();
  assert.ok(models.length > 20, "the recorded catalog has adapted models");
  for (const recipe of [...starters, ...adapterRecipes(models)]) {
    const offered = recipeAspectRatios(recipe);
    // A recipe without a picture (the hosted voice, A40) declares no ratio; the test below covers it.
    if (capabilityMedia(recipe.capability) === "audio") {
      assert.deepEqual(offered, [], recipe.id);
      continue;
    }
    assert.ok(offered.length > 0, `${recipe.id} offers a ratio`);
    if (recipe.defaults.aspectRatio) assert.ok(offered.includes(recipe.defaults.aspectRatio), `${recipe.id}'s default ratio is one it offers`);
    for (const ratio of ALL) {
      if (offered.includes(ratio)) assert.doesNotThrow(() => routerBody(recipe, ratio), `${recipe.id} at ${ratio}`);
      else assert.throws(() => routerBody(recipe, ratio), /does not offer/, `${recipe.id} refuses ${ratio}`);
    }
    // A native size table must name every offered ratio and nothing else.
    for (const target of [recipe.fieldMap.aspectRatio ?? []].flat()) {
      if (target.values) assert.deepEqual(Object.keys(target.values).sort(), [...offered].sort(), `${recipe.id} ${target.path}`);
    }
  }
});

test("GPT Image 1.5 offers only the ratios its three standard sizes are, so no 16:9 or 9:16", () => {
  for (const gpt of adapterRecipes(["openai/gpt-image-1.5"])) {
    assert.deepEqual(recipeAspectRatios(gpt), ["1:1", "2:3", "3:2"], gpt.id);
    assert.equal(supportsAspectRatio(gpt, "16:9"), false);
    assert.equal(supportsAspectRatio(gpt, "9:16"), false);
  }
  const [t2i] = adapterRecipes(["openai/gpt-image-1.5"]);
  assert.deepEqual(routerBody(t2i, "2:3"), { n: 1, quality: "medium", output_format: "png", prompt: "p", size: "1024x1536" });
  for (const [ratio, size] of Object.entries({ "1:1": "1024x1024", "2:3": "1024x1536", "3:2": "1536x1024" })) {
    const [width, height] = size.split("x").map(Number);
    assert.equal(namedAspectRatio(width, height), ratio, "each size is the ratio it is offered as");
  }
});

test("GPT Image 2, 2.5 and 2.6 take custom sizes: each offered size is a legal custom size and exactly its ratio", () => {
  for (const model of ["openai/gpt-image-2", "openai/gpt-image-2.5-flare", "openai/gpt-image-2.6-flare", "openai/gpt-image-2.6-sunburst"]) {
    const recipes = [...adapterRecipes([model]), ...(STARTERS_BY_MODEL.get(model) ?? [])];
    assert.ok(recipes.length >= 2, model);
    for (const recipe of recipes) {
      assert.deepEqual(recipeAspectRatios(recipe), OPENAI_CUSTOM, recipe.id);
      for (const ratio of ["9:16", "16:9", "4:5"] as const) assert.equal(supportsAspectRatio(recipe, ratio), true, `${recipe.id} ${ratio}`);
      const target = [recipe.fieldMap.aspectRatio ?? []].flat()[0];
      for (const [ratio, size] of Object.entries(target.values ?? {})) {
        const [width, height] = String(size).split("x").map(Number);
        assert.ok(width % 16 === 0 && height % 16 === 0, `${recipe.id} ${size} sides are multiples of 16`);
        assert.ok(Math.max(width, height) / Math.min(width, height) <= 3, `${recipe.id} ${size} is at most 3:1`);
        assert.ok(width * height >= 655_360 && width * height <= 8_294_400, `${recipe.id} ${size} pixel count`);
        const [w, h] = ratio.split(":").map(Number);
        assert.ok(Math.abs(width / height - w / h) / (w / h) < 1e-9, `${recipe.id} ${size} is exactly ${ratio}`);
        assert.equal(namedAspectRatio(width, height), ratio);
      }
    }
  }
});

test("a recipe without 16:9 is identified, and every starter picture recipe but LTX audio to video and the 9:16 upscaler makes 16:9", async () => {
  const recipes = await starterCatalog();
  const pictures = recipes.filter((recipe) => ["image", "video"].includes(capabilityMedia(recipe.capability)));
  // An upscaler is never chosen by ratio (it keeps the shape of the clip it enlarges); the Shorts one takes 9:16 crops.
  assert.deepEqual(
    pictures.filter((recipe) => !supportsAspectRatio(recipe, "16:9")).map((recipe) => recipe.id),
    ["ltx-2.5-a2v", "router-pruna-p-video-upscale"],
  );
  const portraitOnly = workflowRecipe({ sizes: [[576, 1024], [720, 1280]] });
  assert.equal(supportsAspectRatio(portraitOnly, "16:9"), false);
  assert.equal(supportsAspectRatio(portraitOnly, "9:16"), true);
  const gemini = ROUTER_RECIPES.find((recipe) => recipe.id === "router-nano-banana-2.1-edit")!;
  const squareOnly: Recipe = { ...gemini, limits: { ...gemini.limits, aspectRatios: ["1:1"] } };
  assert.equal(supportsAspectRatio(squareOnly, "16:9"), false);
});

test("a recipe without a picture declares no ratio and is never limited by one", async () => {
  const recipes = await starterCatalog();
  for (const id of ["chatterbox-turbo-tts", "qwen3-tts-voice-clone", "router-fish-s3-pro", "mock-text-to-speech", "mock-speech-to-text"]) {
    const recipe = recipes.find((entry) => entry.id === id)!;
    assert.deepEqual(recipeAspectRatios(recipe), [], id);
    assert.equal(supportsAspectRatio(recipe, "16:9"), true, id);
    // A verified recipe without a picture counts as verified at every ratio: Fish Audio S3 Pro since December 22, 2026.
    assert.equal(isAspectRatioVerified(recipe, "16:9"), recipe.kind !== "mock" && recipe.verified !== null, id);
  }
});

function workflowRecipe(options: { sizes?: [number, number][]; sizeSlots?: boolean; defaults?: WorkflowRecipe["defaults"] }): WorkflowRecipe {
  const slots = options.sizeSlots === false ? { prompt: { node: "1", input: "text" } } : { prompt: { node: "1", input: "text" }, width: { node: "2", input: "width" }, height: { node: "2", input: "height" } };
  return WorkflowRecipeSchema.parse({
    id: "test-workflow",
    kind: "workflow",
    title: "Test workflow",
    capability: "text_to_image",
    openWeights: true,
    verified: null,
    costHint: "Free in tests.",
    limits: {},
    defaults: options.defaults ?? {},
    file: "test.api.json",
    target: "cloud",
    sidecar: { workflow: "test.api.json", capability: "text_to_image", outputNode: "3", slots, limits: options.sizes ? { sizes: options.sizes } : {} },
  });
}

test("edge cases: duplicate sizes, no sizes with a default ratio, a fixed-size graph, and the mock", () => {
  // Two 9:16 sizes and a 1.6-percent-off one still offer 9:16 once, in declaration order.
  assert.deepEqual(recipeAspectRatios(workflowRecipe({ sizes: [[576, 1024], [1024, 576], [720, 1280], [768, 1344], [1280, 720]] })), ["9:16", "16:9"]);
  // Size slots but no preset sizes: the executor refuses every requested ratio, so none is offered,
  // whatever the default ratio says.
  const unsized = workflowRecipe({ defaults: { aspectRatio: "9:16", width: 576, height: 1024 } });
  assert.deepEqual(recipeAspectRatios(unsized), []);
  const graph = WorkflowGraphSchema.parse({
    "1": { class_type: "CLIPTextEncode", inputs: { text: "" } },
    "2": { class_type: "EmptyLatentImage", inputs: { width: 576, height: 1024 } },
    "3": { class_type: "SaveImage", inputs: {} },
  });
  assert.throws(() => planWorkflow(unsized, { prompt: "p", images: [], aspectRatio: "9:16" }, graph, 1), /no preset size for 9:16/);
  // No size slots: the graph fixes the size, so the default ratio (or the default size's) is the one.
  assert.deepEqual(recipeAspectRatios(workflowRecipe({ sizeSlots: false, defaults: { aspectRatio: "16:9" } })), ["16:9"]);
  assert.deepEqual(recipeAspectRatios(workflowRecipe({ sizeSlots: false, defaults: { width: 1024, height: 576 } })), ["16:9"]);
  assert.deepEqual(recipeAspectRatios(workflowRecipe({ sizeSlots: false })), []);
  // A Router recipe with no list makes only its default ratio.
  const gemini = ROUTER_RECIPES.find((recipe) => recipe.id === "router-nano-banana-2.1-edit")!;
  assert.deepEqual(recipeAspectRatios({ ...gemini, limits: { ...gemini.limits, aspectRatios: undefined } }), ["9:16"]);
  // The mock makes every ratio and is never verified at any.
  const mock = MOCK_RECIPES.find((recipe) => recipe.id === "mock-image-to-video")!;
  assert.deepEqual(recipeAspectRatios(mock), [...ALL]);
  assert.equal(supportsAspectRatio(mock, "16:9"), true);
  assert.equal(isAspectRatioVerified(mock, "9:16"), false);
  const verifiedMock = MockRecipeSchema.parse({ ...mock, verified: "2026-10-26", verifiedAspectRatios: ["9:16"] });
  assert.equal(isAspectRatioVerified(verifiedMock, "9:16"), false);
});

test("verified ratios are the ones docs/VERIFICATION.md records, and only on verified recipes", async () => {
  const recipes = (await starterCatalog()).filter((recipe) => recipe.kind !== "mock");
  for (const recipe of recipes) {
    const declared = recipe.verifiedAspectRatios ?? [];
    assert.deepEqual(declared, VERIFIED[recipe.id] ?? [], recipe.id);
    if (recipe.verified === null) assert.deepEqual(declared, [], `${recipe.id} is unverified`);
    for (const ratio of declared) assert.ok(supportsAspectRatio(recipe, ratio), `${recipe.id} verified at ${ratio}, which it offers`);
    if (recipe.verified && recipeAspectRatios(recipe).length > 0) assert.ok(declared.length > 0, `${recipe.id} is verified at some ratio`);
  }
  const byId = (id: string) => recipes.find((recipe) => recipe.id === id)!;
  assert.equal(isAspectRatioVerified(byId("ltx-2.5-i2v"), "9:16"), true);
  assert.equal(isAspectRatioVerified(byId("ltx-2.5-i2v"), "16:9"), true, "the F14 clip");
  assert.equal(isAspectRatioVerified(byId("qwen-image-edit-2511-2ref"), "16:9"), true, "the F14 still");
  assert.equal(isAspectRatioVerified(byId("qwen-image-edit-2511-3ref"), "16:9"), false, "supported, not verified yet");
  assert.equal(supportsAspectRatio(byId("qwen-image-edit-2511-3ref"), "16:9"), true);
  assert.equal(isAspectRatioVerified(byId("z-image-turbo-t2i"), "1:1"), true, "the face lock");
  assert.equal(isAspectRatioVerified(byId("z-image-turbo-t2i"), "9:16"), true, "the December 23 b-roll still, through the app");
  assert.equal(isAspectRatioVerified(byId("z-image-turbo-t2i"), "16:9"), false, "offered, not verified yet");
  assert.equal(isAspectRatioVerified(byId("flux-2-dev-edit-2ref"), "9:16"), false, "never run");
  assert.equal(isAspectRatioVerified(byId("ltx-2.5-a2v"), "9:16"), true, "the December 22 recording from a read, through the app");
  assert.equal(isAspectRatioVerified(byId("ltx-2.5-a2v"), "16:9"), false, "not a ratio it makes");
  assert.ok(Object.keys(VERIFIED).every((id) => id in WORKFLOW_META || ROUTER_RECIPES.some((recipe) => recipe.id === id)));
});

test("a sidecar can carry its own verified ratios, and the catalog table replaces them", async () => {
  const dir = await mkdtemp(join(tmpdir(), "aspect-sidecar-"));
  try {
    await copyFile(join(workflowsDir, "z-image-turbo-t2i.api.json"), join(dir, "mine.api.json"));
    const sidecar = JSON.parse(readFileSync(join(workflowsDir, "z-image-turbo-t2i.slots.json"), "utf8"));
    await writeFile(join(dir, "mine.slots.json"), JSON.stringify({ ...sidecar, workflow: "mine.api.json", verified: "2026-12-01", verifiedAspectRatios: ["16:9"] }));
    const own = await loadWorkflowRecipes(dir);
    assert.deepEqual(own.problems, []);
    assert.deepEqual(own.recipes[0].verifiedAspectRatios, ["16:9"]);
    assert.equal(isAspectRatioVerified(own.recipes[0], "16:9"), true);
    const curated = await loadWorkflowRecipes(dir, { mine: { title: "Mine", verified: "2026-12-02", costHint: "Free.", verifiedAspectRatios: ["1:1"] } });
    assert.deepEqual(curated.recipes[0].verifiedAspectRatios, ["1:1"]);
    await writeFile(join(dir, "mine.slots.json"), JSON.stringify({ ...sidecar, workflow: "mine.api.json", verifiedAspectRatios: ["7:5"] }));
    const bad = await loadWorkflowRecipes(dir);
    assert.equal(bad.recipes.length, 0, "an unknown ratio is a sidecar problem");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
