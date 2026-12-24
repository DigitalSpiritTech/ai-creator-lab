/**
 * Free Router price probe (B31): what `POST /v2/models/<id>/estimate` quotes for the Gemini image
 * models (Nano Banana Pro, Pro 3, 2.1; from text and edit; 1K, 2K, 4K; no output-token limit and each
 * candidate limit) and for the Quick Ad as it is sent: GPT Image 2.6 Sunburst from text, its edit with two
 * references and its refine with one, and Kling 3.0 Omni image to video at 4 s, beside the former
 * Nano Banana defaults (Pro from text, 2.1 edit and refine). Nothing is generated.
 *
 * Usage, from the repository root:
 *   npm run spike:quotes            dry run: builds and checks every body and prints the cases; no
 *                                   network, no env file, no key
 *   LIVE=1 npm run spike:quotes     loads the local env file as compare.ts does (never printed) and
 *                                   prices each body; every request in the process goes through
 *                                   `estimateOnlyFetch`, so only POST .../estimate can leave it
 * @packageDocumentation
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { checkAgainstSchema, requestBodySchema, type RouterRecipe } from "@creator-lab/core/catalog";
import { prepareImages } from "@creator-lab/executors/router-body";
import { ROUTER_RECIPES } from "@creator-lab/recipes/defaults";
import { adapterRecipes } from "@creator-lab/recipes/router-adapters";
import { REPOSITORY_ROOT } from "./compare-run";
import { loadEnvLocal } from "./env-local";
import { estimateOnlyFetch, quoteCases, quoteLine, quoteOne } from "./quotes-plan";

function fixture(model: string): unknown | undefined {
  const [provider, name] = model.split("/");
  try {
    return JSON.parse(readFileSync(resolve(REPOSITORY_ROOT, `tests/fixtures/router/schema-${provider}__${name}.json`), "utf8")).document;
  } catch {
    return undefined;
  }
}

// Representative prompts of the length the renderers write; prompt tokens move a quote by well under a cent.
const PROMPTS = {
  frame:
    "A candid vertical phone photo for a UGC video ad, the start frame of a talking moment. The person is the one in the first image, holding the product from the second image up to the camera at a bright kitchen counter by a window, mid-sentence, relaxed natural expression. Natural light, real-world textures, like an unedited phone photo. No text, captions, logos, or watermarks.",
  refine: "Change only the background light to warm late-afternoon sun; keep the person, the product, the framing, and everything else exactly as in the image.",
  clip: 'She holds the bottle up to the camera and says: "Honestly, it was still cold when I got home." Natural handheld phone footage, small natural movements, the camera stays still.',
};

async function main(): Promise<void> {
  const live = process.env.LIVE === "1";
  if (!live) globalThis.fetch = () => Promise.reject(new Error("The dry run blocks the network."));
  const recipes = [...ROUTER_RECIPES, ...adapterRecipes(["vertexai/gemini-nano-banana-2.1"])];
  const recipe = (id: string): RouterRecipe => {
    const found = recipes.find((entry) => entry.id === id);
    if (!found) throw new Error(`No recipe ${id}.`);
    return found;
  };
  const inline = recipe("router-nano-banana-pro-edit");
  const images = {
    two: await prepareImages([resolve(REPOSITORY_ROOT, "docs/examples/03-reference-sheet.jpg"), resolve(REPOSITORY_ROOT, "docs/examples/04-product.jpg")], inline),
    one: await prepareImages([resolve(REPOSITORY_ROOT, "docs/examples/05-still-beat-1.jpg")], inline),
  };
  const cases = quoteCases({ recipe, images, prompts: PROMPTS });
  const problems: string[] = [];
  for (const item of cases) {
    const document = fixture(item.model);
    const schema = document ? requestBodySchema(document) : undefined;
    if (schema) problems.push(...checkAgainstSchema(item.body, schema, document).map((problem) => `${item.label}: ${problem}`));
  }
  let apiKey = "";
  if (live) {
    loadEnvLocal(REPOSITORY_ROOT);
    apiKey = process.env.COMFY_API_KEY?.trim() ?? "";
    if (!apiKey) throw new Error("COMFY_API_KEY is not set. Nothing was sent.");
    // Every request in this process goes through the guard, not only the probe's own.
    globalThis.fetch = estimateOnlyFetch(globalThis.fetch);
  }
  console.log("| Case | Model | Kind | USD | Credits |\n| --- | --- | --- | --- | --- |");
  for (const item of cases) console.log(quoteLine(item, live ? await quoteOne(apiKey, item, globalThis.fetch) : null));
  if (problems.length) {
    console.log(`\nSchema problems:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
    process.exitCode = 2;
  }
  console.log(`\n${cases.length} cases. ${live ? "Estimates only: nothing was generated." : "Dry run: nothing was sent and no key was read."}`);
}

main().catch((error) => {
  console.error("FAILED:", error instanceof Error ? error.message : String(error));
  process.exit(1);
});
