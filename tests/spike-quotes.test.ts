/**
 * The free Router price probe (`npm run spike:quotes`, B31) offline: the fetch guard lets only
 * `POST https://api.comfy.org/v2/models/<id>/estimate` through, so no run route, queue route, other
 * host or method can be reached; the cases are built by the real body builder; an estimate's range
 * is read as min and max; and the key is never in what the probe prints.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkAgainstSchema, requestBodySchema } from "@creator-lab/core/catalog";
import { ROUTER_RECIPES } from "@creator-lab/recipes/defaults";
import { adapterRecipes } from "@creator-lab/recipes/router-adapters";
import { CANDIDATE_LIMITS, estimateOnlyFetch, estimateOnlyRefusal, quoteCases, quoteLine, quoteOne } from "../apps/creator/scripts/spike/quotes-plan";

const KEY = "comfyui-PLACEHOLDER-quote-key";
const png = { base64: "AAAA", mime: "image/png" };
const recipes = [...ROUTER_RECIPES, ...adapterRecipes(["vertexai/gemini-nano-banana-2.1"])];
const cases = quoteCases({
  recipe: (id) => recipes.find((recipe) => recipe.id === id)!,
  images: { two: [png, png], one: [png] },
  prompts: { frame: "frame", refine: "refine", clip: "clip" },
});

test("only POST to an estimate route on api.comfy.org passes the guard", async () => {
  assert.equal(estimateOnlyRefusal("https://api.comfy.org/v2/models/vertexai/gemini-3-pro-image/estimate", "POST"), null);
  const refused: [string, string | undefined][] = [
    ["https://api.comfy.org/v2/models/vertexai/gemini-3-pro-image", "POST"],
    ["https://api.comfy.org/v2/models/pruna/p-video-upscale/requests", "POST"],
    ["https://api.comfy.org/v2/models/pruna/p-video-upscale/requests/abc/status", "GET"],
    ["https://api.comfy.org/v2/models/vertexai/gemini-3-pro-image/estimate", "GET"],
    ["https://api.comfy.org/v2/models/vertexai/gemini-3-pro-image/estimate", undefined],
    ["https://api.comfy.org/v2/models/vertexai/gemini-3-pro-image/estimate?x=1", "POST"],
    ["https://api.comfy.org/v2/models/a/b/estimate/../../run", "POST"],
    ["http://api.comfy.org/v2/models/vertexai/gemini-3-pro-image/estimate", "POST"],
    ["https://cloud.comfy.org/api/billing/balance", "GET"],
    ["https://api.comfy.org/customers/storage", "POST"],
    ["https://evil.example/v2/models/a/b/estimate", "POST"],
  ];
  for (const [url, method] of refused) assert.notEqual(estimateOnlyRefusal(url, method), null, `${method} ${url}`);
  let sent = 0;
  const guarded = estimateOnlyFetch((async () => {
    sent += 1;
    return new Response("{}");
  }) as typeof fetch);
  await assert.rejects(guarded("https://api.comfy.org/v2/models/vertexai/gemini-3-pro-image", { method: "POST" }), /refused a request \(not an estimate route\)/);
  await assert.rejects(guarded(new Request("https://api.comfy.org/v2/models/a/b/requests", { method: "POST" })), /refused/);
  assert.equal(sent, 0, "a refused request never reaches the network");
});

test("the cases cover the three Gemini models from text and edit at 1K, 2K and 4K, with and without each limit, plus the Quick Ad (Sunburst) and its former defaults", () => {
  assert.equal(cases.length, 3 * 2 * 3 * (1 + CANDIDATE_LIMITS.length) + 6);
  const sunburst = JSON.parse(readFileSync(new URL("./fixtures/router/schema-openai__gpt-image-2.6-sunburst.json", import.meta.url), "utf8")).document;
  const quick = (id: string) => cases.find((item) => item.id === id)!;
  assert.deepEqual([quick("quick-ad|sunburst-frame-t2i").body.size, "image" in quick("quick-ad|sunburst-frame-t2i").body], ["864x1536", false]);
  assert.equal((quick("quick-ad|sunburst-frame-edit").body.image as unknown[]).length, 2);
  assert.equal((quick("quick-ad|sunburst-refine").body.image as unknown[]).length, 1);
  for (const id of ["quick-ad|sunburst-frame-t2i", "quick-ad|sunburst-frame-edit", "quick-ad|sunburst-refine"]) {
    assert.equal(quick(id).model, "openai/gpt-image-2.6-sunburst");
    assert.deepEqual(checkAgainstSchema(quick(id).body, requestBodySchema(sunburst)!, sunburst), [], id);
  }
  assert.match(quick("quick-ad|frame-edit").label, /^Former Quick Ad frame: Nano Banana 2\.1/);
  assert.match(quick("quick-ad|refine").label, /^Former Quick Ad refine: Nano Banana 2\.1/);
  const pro = cases.find((item) => item.id === "router-nano-banana-pro-edit|4K|8192")!;
  const config = (pro.body as { generationConfig: Record<string, unknown> }).generationConfig;
  assert.equal(config.maxOutputTokens, 8192);
  assert.equal((config.imageConfig as Record<string, unknown>).imageSize, "4K");
  assert.equal((pro.body as { contents: { parts: unknown[] }[] }).contents[0].parts.length, 3, "prompt and two references");
  const none = cases.find((item) => item.id === "router-nano-banana-pro-t2i|1K|none")!;
  assert.equal("maxOutputTokens" in (none.body as { generationConfig: object }).generationConfig, false, "no limit means the body as sent today");
  for (const model of ["vertexai/gemini-3-pro-image", "vertexai/gemini-nano-banana-pro-3", "vertexai/gemini-nano-banana-2.1"]) {
    const name = model.split("/")[1];
    const document = JSON.parse(readFileSync(new URL(`./fixtures/router/schema-vertexai__${name}.json`, import.meta.url), "utf8")).document;
    for (const item of cases.filter((entry) => entry.model === model)) assert.deepEqual(checkAgainstSchema(item.body, requestBodySchema(document)!, document), [], item.label);
  }
  const clip = cases.find((item) => item.id === "quick-ad|clip")!;
  assert.deepEqual([clip.model, clip.body.duration, clip.body.aspect_ratio], ["kling/kling-v3-omni", "4", "9:16"]);
  assert.equal((cases.find((item) => item.id === "quick-ad|refine")!.body as { contents: { parts: unknown[] }[] }).contents[0].parts.length, 2, "a refine sends the frame");
});

test("a live probe makes only estimate requests, reads min and max, and never prints the key", async () => {
  const seen: { url: string; method: string | undefined; key: string | null }[] = [];
  const fake = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    seen.push({ url, method: init?.method, key: new Headers(init?.headers).get("X-API-Key") });
    return Response.json(url.includes("kling") ? { source: "exact", amount: "0.56", currency: "USD" } : { source: "estimated", min_amount: "0.000388", max_amount: "3.633937", currency: "USD" });
  }) as typeof fetch;
  const lines: string[] = [];
  for (const item of cases) lines.push(quoteLine(item, await quoteOne(KEY, item, fake)));
  assert.equal(seen.length, cases.length);
  for (const request of seen) {
    assert.equal(request.method, "POST");
    assert.match(request.url, /^https:\/\/api\.comfy\.org\/v2\/models\/[\w.-]+\/[\w.-]+\/estimate$/);
    assert.equal(request.key, KEY, "the key goes in the header only");
  }
  assert.match(lines[0], /\| range \| 0\.000388 to 3\.633937 USD \| 0\.08 to 763\.13 credits \|/);
  assert.match(lines.at(-1)!, /\| exact \| 0\.56 to 0\.56 USD/);
  assert.ok(!lines.join("\n").includes(KEY));
  const failing = (async () => {
    throw new Error(`connect failed with header X-API-Key: ${KEY}`);
  }) as typeof fetch;
  const failed = await quoteOne(KEY, cases[0], failing);
  assert.deepEqual(failed, { kind: "none", reason: "request failed (Error)" }, "a raw error message is never printed");
  assert.ok(!quoteLine(cases[0], failed).includes(KEY));
  const refused = await quoteOne(KEY, { ...cases[0], model: "vertexai/x/../../run" }, fake);
  assert.match(refused.kind === "none" ? refused.reason : "", /refused a request/);
});
