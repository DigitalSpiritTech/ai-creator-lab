/**
 * Router adapters: a model id becomes one recipe per capability with a body the provider's schema
 * shape expects, and unknown providers get no adapter.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkAgainstSchema, recipeAspectRatios, requestBodySchema } from "@creator-lab/core/catalog";
import { adapterFor, adapterRecipes } from "@creator-lab/recipes/router-adapters";
import { buildRouterBody } from "@creator-lab/executors/router-body";

const png = { base64: "AAAA", mime: "image/png" };

test("families are matched by provider and name; unknown providers have no adapter", () => {
  assert.equal(adapterFor("bfl/flux-2-pro")?.info.family, "FLUX (BFL)");
  assert.equal(adapterFor("kling/kling-v3-omni")?.info.family, "Kling omni video");
  assert.equal(adapterFor("kling/kling-v3")?.info.family, "Kling text video");
  assert.equal(adapterFor("byteplus/seedance-1-5-pro-251215")?.info.family, "Seedance");
  assert.equal(adapterFor("minimax/minimax-h3")?.info.family, "MiniMax video");
  assert.equal(adapterFor("openai/gpt-image-2")?.info.family, "OpenAI image");
  assert.equal(adapterFor("vertexai/gemini-3-pro-image")?.info.family, "Gemini image");
  assert.equal(adapterFor("veo/veo-3.1-generate-001"), null);
  assert.equal(adapterFor("openai/gpt-5"), null);
  assert.equal(adapterFor("bfl/flux-3-video"), null);
  assert.equal(adapterFor("bfl/vto-v1"), null, "virtual try-on has its own request shape");
});

test("enabled models expand to recipes with stable ids, and the bodies follow each provider's shape", () => {
  const recipes = adapterRecipes(["bfl/flux-2-pro", "byteplus/seedance-1-5-pro-251215", "kling/kling-image-o1", "nope/unknown"]);
  assert.deepEqual(
    recipes.map((recipe) => recipe.id),
    ["router-bfl-flux-2-pro-text-to-image", "router-bfl-flux-2-pro-image-edit", "router-byteplus-seedance-1-5-pro-251215-text-to-video", "router-byteplus-seedance-1-5-pro-251215-image-to-video", "router-byteplus-seedance-1-5-pro-251215-first-last-to-video", "router-kling-kling-image-o1-text-to-image", "router-kling-kling-image-o1-image-edit"],
  );
  const flux = recipes.find((recipe) => recipe.id === "router-bfl-flux-2-pro-image-edit")!;
  const fluxBody = buildRouterBody(flux, { prompt: "p", images: ["a", "b"], aspectRatio: "9:16", seed: 7 }, [png, png]);
  assert.deepEqual(fluxBody, { output_format: "png", prompt_upsampling: false, prompt: "p", input_image: "AAAA", input_image_2: "AAAA", width: 768, height: 1376, seed: 7 });
  const seedance = recipes.find((recipe) => recipe.id === "router-byteplus-seedance-1-5-pro-251215-first-last-to-video")!;
  const seedanceBody = buildRouterBody(seedance, { prompt: "p", images: ["a", "b"], aspectRatio: "9:16", durationSeconds: 5 }, [png, png]) as { content: unknown[] };
  assert.deepEqual(seedanceBody.content, [
    { type: "text", text: "p" },
    { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" }, role: "first_frame" },
    { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" }, role: "last_frame" },
  ]);
  assert.equal((seedanceBody as unknown as { duration: number }).duration, 5);
  const klingImage = recipes.find((recipe) => recipe.id === "router-kling-kling-image-o1-text-to-image")!;
  assert.deepEqual(buildRouterBody(klingImage, { prompt: "p", images: [], aspectRatio: "3:4" }, []), { resolution: "1k", n: 1, result_type: "single", prompt: "p", aspect_ratio: "3:4" });
  assert.throws(() => buildRouterBody(flux, { prompt: "p", images: Array(10).fill("x"), aspectRatio: "1:1" }, Array(10).fill(png)), /at most 9 reference images/);
});

test("Seedance 2.5 sends ratio adaptive from a first frame (a concrete ratio is a 400); text to video and older Seedance keep the ratio", () => {
  const fixture = JSON.parse(readFileSync(new URL("./fixtures/router/schema-byteplus__dreamina-seedance-2-5-260628.json", import.meta.url), "utf8"));
  const schema = requestBodySchema(fixture.document)!;
  for (const model of ["byteplus/dreamina-seedance-2-5-260628", "byteplus/dreamina-seedance-2-5-flash-261115"]) {
    const recipes = adapterRecipes([model]);
    const byCapability = (capability: string) => recipes.find((recipe) => recipe.capability === capability)!;
    const i2v = byCapability("image_to_video");
    const flf = byCapability("first_last_to_video");
    const t2v = byCapability("text_to_video");
    for (const ratio of ["9:16", "16:9", "1:1"] as const) {
      const one = buildRouterBody(i2v, { prompt: "p", images: ["a"], aspectRatio: ratio, durationSeconds: 5 }, [png]);
      const two = buildRouterBody(flf, { prompt: "p", images: ["a", "b"], aspectRatio: ratio, durationSeconds: 5 }, [png, png]);
      assert.equal(one.ratio, "adaptive", `${model} image to video at ${ratio}`);
      assert.equal(two.ratio, "adaptive", `${model} first and last frame at ${ratio}`);
      assert.equal(buildRouterBody(t2v, { prompt: "p", images: [], aspectRatio: ratio, durationSeconds: 5 }, []).ratio, ratio, `${model} text to video keeps ${ratio}`);
      for (const body of [one, two]) assert.deepEqual(checkAgainstSchema(body, schema, fixture.document), []);
    }
    // The recipe still declares what it makes and refuses the rest before anything is paid for; the
    // retrieval check reads the requested ratio from the job input, which is unchanged.
    assert.deepEqual(recipeAspectRatios(i2v), recipeAspectRatios(t2v));
    assert.throws(() => buildRouterBody(i2v, { prompt: "p", images: ["a"], aspectRatio: "2:3", durationSeconds: 5 }, [png]), /does not offer 2:3/);
    assert.match(i2v.notes ?? "", /first frame/);
  }
  for (const model of ["byteplus/dreamina-seedance-2-0-260128", "byteplus/seedance-1-5-pro-251215"]) {
    const i2v = adapterRecipes([model]).find((recipe) => recipe.capability === "image_to_video")!;
    assert.equal(buildRouterBody(i2v, { prompt: "p", images: ["a"], aspectRatio: "9:16", durationSeconds: 5 }, [png]).ratio, "9:16", model);
  }
});

test("every recipe id the Settings adapters produced before 0.3.1 still resolves to the same model and capability, even when a starter covers the model", () => {
  // Saved defaults, project preferences, proposals and regenerations name these ids (08601d0).
  const before: [string, string, string][] = [
    ["router-vertexai-gemini-3-pro-image-text-to-image", "vertexai/gemini-3-pro-image", "text_to_image"],
    ["router-vertexai-gemini-3-pro-image-image-edit", "vertexai/gemini-3-pro-image", "image_edit"],
    ["router-vertexai-gemini-nano-banana-2.1-image-edit", "vertexai/gemini-nano-banana-2.1", "image_edit"],
    ["router-kling-kling-v3-omni-image-to-video", "kling/kling-v3-omni", "image_to_video"],
    ["router-kling-kling-v3-omni-first-last-to-video", "kling/kling-v3-omni", "first_last_to_video"],
    ["router-wan-wan3.0-video-image-to-video", "wan/wan3.0-video", "image_to_video"],
    ["router-ltx-ltx-2-5-fast-text-to-video", "ltx/ltx-2-5-fast", "text_to_video"],
    ["router-openai-gpt-image-2-text-to-image", "openai/gpt-image-2", "text_to_image"],
    ["router-openai-gpt-image-2.6-flare-text-to-image", "openai/gpt-image-2.6-flare", "text_to_image"],
    ["router-vertexai-gemini-nano-banana-pro-3-text-to-image", "vertexai/gemini-nano-banana-pro-3", "text_to_image"],
  ];
  const recipes = adapterRecipes([...new Set(before.map(([, model]) => model))]);
  for (const [id, model, capability] of before) {
    const recipe = recipes.find((entry) => entry.id === id);
    assert.ok(recipe, `${id} still resolves`);
    assert.deepEqual([recipe.model, recipe.capability], [model, capability], id);
  }
});
