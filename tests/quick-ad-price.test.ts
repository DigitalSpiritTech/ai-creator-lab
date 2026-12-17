/**
 * What a Quick Ad reserves, and what it is likely to cost, with Router's live answers of
 * December 17, 2026 replayed by a fake `/estimate`. The real tools, `quoteRouter`, the Router
 * executor, and the spend gate (`submit_proposal`) run; only Router itself is fake. Nothing leaves
 * the process and the key is a placeholder.
 *
 * Two different numbers. Reserved is what the gate sets aside before each run: the top of a live
 * estimate, else the recipe's ceiling. Spent is what the run settles at: the credits Router
 * reports, else the whole reservation. A budget has to fit the first, one run after another.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Socket } from "node:net";
import { afterEach, beforeEach, describe, mock, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { RunResult } from "@comfyorg/sdk";
import sharp from "sharp";
import { QUICK_AD_RECIPES } from "@creator-lab/content-ugc-ad";
import { type Capability, AspectRatioSchema, recipeAspectRatios } from "@creator-lab/core/catalog";
import type { GenerationProposal } from "@creator-lab/core/domain/job";
import { QUICK_AD } from "@creator-lab/core/domain/quick-ad";
import { readEstimateNote } from "@creator-lab/core/domain/spend";
import { quoteRouter } from "@creator-lab/executors/allowance";
import { RouterExecutor, type RouterModelsPort } from "@creator-lab/executors/router";
import { currentSpendPolicy } from "@creator-lab/executors/spend";
import { importImage } from "@/server/media/images";
import { writeSecrets } from "@/server/secrets";
import { type ToolContext, callTool, createGenerationContext } from "@/server/tools";
import { averyBible, ridgelineProduct, seedProject, tempStore } from "./support/domain-fixtures";

const KEY = "comfy-placeholder-key-not-real";
const workflowsDir = fileURLToPath(new URL("../packages/recipes/workflows", import.meta.url));
const TWO_LINES = {
  productSummary: "Ridgeline 32 oz insulated bottle, keeps drinks cold 24 hours",
  audience: "Commuters who leave a drink in the car, on TikTok",
};

const SUNBURST = "openai/gpt-image-2.6-sunburst";
const KLING = "kling/kling-v3-omni";
const NANO_PRO = "vertexai/gemini-3-pro-image";
const NANO_21 = "vertexai/gemini-nano-banana-2.1";

/** Router's live answers, December 17, 2026. The gate reads only the top of a range. */
const LIVE = {
  sunburstText: { min: "0.02867", max: "0.0334" },
  nanoProTextTop: "3.633570",
  nano21EditTop: "1.233619",
  nano21RefineTop: "1.231801",
  klingFourSeconds: "0.56",
};
/** What those answers make the gate reserve, and the ceilings where Router has no estimate. */
const RESERVE = { textFrame: 0.0334, edit: 0.4, clip: 0.56, clipUnquoted: 0.64, textFrameUnquoted: 0.11 };
/** The credits Router reported on December 17 (docs/VERIFICATION.md). */
const MEASURED = { text: "6.12", edit: "8.98" };

/** The defaults these replaced. */
const OLD = { text: "router-nano-banana-pro-t2i", edit: "router-nano-banana-2.1-edit" };

const schema = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/router/schema-${name}.json`, import.meta.url), "utf8")).document as unknown;
const SCHEMAS: Record<string, unknown> = {
  [SUNBURST]: schema("openai__gpt-image-2.6-sunburst"),
  [NANO_PRO]: schema("vertexai__gemini-3-pro-image"),
  [NANO_21]: schema("vertexai__gemini-nano-banana-2.1"),
};

interface Conditions {
  /** Whether Router prices the clip; when it cannot, the 0.64 USD ceiling is reserved. */
  clipQuote?: boolean;
  /** Router prices nothing at all: every step reserves its ceiling. */
  noQuotes?: boolean;
  /** Whether a finished image reports its credits; without them it settles at the whole reservation. */
  reportsCredits?: boolean;
}

type Body = Record<string, unknown>;

function liveEstimate(model: string, body: Body, { clipQuote = true, noQuotes = false }: Conditions): unknown {
  const unknown = { source: "unknown", reason: "not_enabled" };
  const range = (min: string, max: string) => ({ source: "estimated", min_amount: min, max_amount: max, currency: "USD" });
  if (noQuotes) return unknown;
  if (model === SUNBURST) return "image" in body ? unknown : range(LIVE.sunburstText.min, LIVE.sunburstText.max);
  if (model === KLING) {
    assert.equal(body.duration, "4", "the live answer is for a four-second clip");
    return clipQuote ? { source: "exact", amount: LIVE.klingFourSeconds, currency: "USD" } : unknown;
  }
  // The low end of Nano Banana's ranges plays no part in a reservation.
  if (model === NANO_PRO) return range("0", LIVE.nanoProTextTop);
  if (model === NANO_21) {
    const images = (body as { contents: { parts: unknown[] }[] }).contents[0].parts.length - 1;
    return range("0", images === 1 ? LIVE.nano21RefineTop : LIVE.nano21EditTop);
  }
  return assert.fail(`no live answer recorded for ${model}`);
}

const cleanups: (() => void)[] = [];
const savedEnv = { ...process.env };

beforeEach(() => {
  for (const name of ["MOCK_RECIPES", "COMFY_API_KEY", "COMFY_BASE_URL", "GENERATION_ALLOWANCE_USD"]) delete process.env[name];
  mock.method(Socket.prototype, "connect", () => {
    throw new Error("the network is blocked in this test");
  });
});

afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  mock.restoreAll();
  process.env = { ...savedEnv };
});

const usd = (value: number) => Math.round(value * 1e6) / 1e6;

interface Submitted {
  outcome: string;
  reserveUsd: number | null;
  assetIds: string[];
  budget: { costUsd: number; remainingUsd: number } | null;
  /** The gate asked for Reserve and generate first. */
  confirmed: boolean;
}

async function studio(conditions: Conditions = {}) {
  const { store, cleanup } = tempStore();
  cleanups.push(cleanup);
  let time = 1_760_000_000_000;
  const now = () => (time += 1);
  writeSecrets(store.dataDir, { comfyApiKey: KEY });
  store.workspace.update({ monthlyBudgetUsd: 1, revision: store.workspace.get().revision }, now());

  const priced: { model: string; body: Body }[] = [];
  mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const model = /^https:\/\/api\.comfy\.org\/v2\/models\/(.+)\/estimate$/.exec(url)?.[1];
    if (!model || init?.method !== "POST") throw new Error(`only /estimate may be called, not ${url}`);
    const body = JSON.parse(String(init.body)) as Body;
    priced.push({ model, body });
    return Response.json(liveEstimate(model, body, conditions));
  });

  const picture = await sharp({ create: { width: 216, height: 384, channels: 3, background: "#000", noise: { type: "gaussian", mean: 128, sigma: 40 } } }).png().toBuffer();
  let clipSent = false;
  const models: RouterModelsPort = {
    async run(model, body) {
      // The clip is the last admission under test; it stays in flight, holding its reservation.
      if (model === KLING) {
        clipSent = true;
        return new Promise<RunResult>(() => undefined);
      }
      const measured = "image" in (body as Body) ? MEASURED.edit : MEASURED.text;
      return {
        kind: "json",
        data: { data: [{ b64_json: picture.toString("base64") }], usage: { output_tokens: 1400 } },
        requestId: randomUUID(),
        servingProvider: null,
        droppedParams: null,
        replayed: false,
        creditsUsed: conditions.reportsCredits ? measured : null,
      } as RunResult;
    },
  };

  const base = createGenerationContext(store, { workflowsDir });
  const router = new RouterExecutor({
    jobs: store.jobs,
    mediaRoot: store.dataDir,
    models,
    now,
    schemaFor: async (model) => SCHEMAS[model],
    quote: (model, body) => quoteRouter(KEY, model, body),
  });
  const tools: ToolContext = {
    store,
    now,
    newId: randomUUID,
    generation: {
      ...base,
      executors: { ...base.executors, router, forRecipe: (recipe) => (recipe.kind === "router" ? router : base.executors.forRecipe(recipe)) },
      // Injected, as the spend policy tests do: GENERATION_ALLOWANCE_USD itself is never set.
      operatorCeilingUsd: () => 1,
      sleep: () => (clipSent ? new Promise(() => undefined) : delay(5)),
    },
  };
  const project = seedProject(store, now);

  async function ok<T = GenerationProposal>(name: string, input: unknown): Promise<T> {
    const result = await callTool(tools, name, input);
    if (!result.ok) assert.fail(`${name} failed: ${result.failure.code} ${result.failure.message}`);
    return result.output as T;
  }

  async function photo(): Promise<string> {
    return (await importImage(store, { projectId: project.id, name: "photo.png", bytes: picture }, { now: now(), newId: randomUUID })).id;
  }

  async function quickAd(composed: boolean): Promise<string> {
    if (composed) {
      const { character } = await ok<{ character: { id: string } }>("save_character_bible", { projectId: project.id, bible: averyBible() });
      await ok("select_reference", { characterId: character.id, slot: "face", assetId: await photo() });
      await ok("save_product", { projectId: project.id, product: ridgelineProduct([await photo()]) });
    }
    return (await ok<{ content: { id: string } }>("start_quick_ad", { projectId: project.id, brief: TWO_LINES })).content.id;
  }

  /** The card's click, and its second one (Reserve and generate) when the gate asks for it. */
  async function generate(proposal: GenerationProposal, wait = true): Promise<Submitted> {
    const submit = async (confirmUnquoted: boolean) => (await ok<{ results: Omit<Submitted, "confirmed">[] }>("submit_proposal", { proposal, wait, confirmUnquoted })).results[0];
    const first = await submit(false);
    if (first.outcome !== "needs_confirmation") return { ...first, confirmed: false };
    const second = await submit(true);
    return { ...second, confirmed: true };
  }

  /** The whole path through the gate: the frame, a Refine when asked, and the clip's admission. */
  async function path(options: { composed: boolean; refine?: boolean }) {
    const contentId = await quickAd(options.composed);
    const beat = { contentId, beatIndex: 1 };
    const frameProposal = await ok("compose_still", beat);
    const frame = await generate(frameProposal);
    assert.equal(frame.outcome, "completed", JSON.stringify(frame));
    const steps = [frame];
    let approved = frame.assetIds[0];
    if (options.refine) {
      const refined = await generate(await ok("refine_still", { assetId: approved, instruction: "Warmer light" }));
      assert.equal(refined.outcome, "completed", JSON.stringify(refined));
      steps.push(refined);
      approved = refined.assetIds[0];
    }
    await ok("approve", { kind: "still", ...beat, assetId: approved });
    const clipProposal = await ok("generate_clip", beat);
    const clip = await generate(clipProposal, false);
    return {
      steps,
      clip,
      /** Every reservation the path asks for, whether or not the budget admitted it. */
      reserved: usd(steps.reduce((sum, step) => sum + step.reserveUsd!, 0) + clipProposal.estimate.usd!),
      /** Spent so far plus what is still held. */
      committed: () => {
        const policy = currentSpendPolicy({ store, now, operatorCeilingUsd: () => 1 });
        return usd(policy.spentUsd + policy.reservedUsd);
      },
    };
  }

  return { store, tools, project, priced, ok, photo, quickAd, generate, path };
}

describe("a Quick Ad's reservations from Router's live answers, on a 1 USD monthly budget", () => {
  test("from text: 0.0334 and 0.56, about 0.59 in all, admitted with no second click", async () => {
    const run = await (await studio()).path({ composed: false });
    assert.deepEqual([run.steps[0].reserveUsd, run.steps[0].confirmed], [RESERVE.textFrame, false], "the top of the range");
    assert.deepEqual([run.clip.outcome, run.clip.reserveUsd, run.clip.confirmed], ["started", RESERVE.clip, false]);
    assert.equal(run.reserved, 0.5934);
    assert.equal(run.committed(), 0.5934);
    assert.ok(run.reserved < QUICK_AD.routerBudgetUsd);
  });

  test("composed: 0.40 (no estimate, so the ceiling, confirmed) and 0.56, 0.96 in all, admitted", async () => {
    const run = await (await studio()).path({ composed: true });
    assert.deepEqual([run.steps[0].reserveUsd, run.steps[0].confirmed], [RESERVE.edit, true]);
    assert.deepEqual([run.clip.outcome, run.clip.reserveUsd], ["started", RESERVE.clip]);
    assert.equal(run.reserved, 0.96);
    assert.equal(run.committed(), 0.96);
    assert.ok(run.reserved < QUICK_AD.routerBudgetUsd);
  });

  test("a Refine adds 0.40: from text still fits (0.9934)", async () => {
    const run = await (await studio()).path({ composed: false, refine: true });
    assert.deepEqual([run.steps[1].reserveUsd, run.steps[1].confirmed], [RESERVE.edit, true]);
    assert.equal(run.reserved, 0.9934);
    assert.equal(run.clip.outcome, "started");
  });

  test("a Refine adds 0.40: composed is 1.36, so the clip is refused when nothing settles lower", async () => {
    const run = await (await studio()).path({ composed: true, refine: true });
    assert.equal(run.reserved, 1.36);
    assert.equal(run.clip.outcome, "blocked");
    assert.equal(run.clip.budget?.costUsd, RESERVE.clip);
    assert.equal(usd(run.clip.budget!.remainingUsd), 0.2);
  });

  test("Router cannot quote the clip: composed is 1.04, over 1 USD, and the clip is refused when the frame settles at its reservation", async () => {
    const run = await (await studio({ clipQuote: false })).path({ composed: true });
    assert.equal(run.reserved, 1.04);
    assert.ok(run.reserved > QUICK_AD.routerBudgetUsd);
    assert.equal(run.clip.outcome, "blocked");
    assert.equal(run.clip.budget?.costUsd, RESERVE.clipUnquoted);
  });

  test("Router cannot quote the clip: from text is 0.6734, admitted after a confirmation", async () => {
    const run = await (await studio({ clipQuote: false })).path({ composed: false });
    assert.equal(run.reserved, 0.6734);
    assert.deepEqual([run.clip.outcome, run.clip.confirmed], ["started", true]);
  });

  test("Router quotes nothing: the ceilings, 0.75 from text and 1.04 composed", async () => {
    const text = await (await studio({ noQuotes: true })).path({ composed: false });
    assert.deepEqual([text.reserved, text.steps[0].reserveUsd, text.clip.outcome], [0.75, RESERVE.textFrameUnquoted, "started"]);
    mock.restoreAll();
    const composed = await (await studio({ noQuotes: true })).path({ composed: true });
    assert.deepEqual([composed.reserved, composed.clip.outcome], [1.04, "blocked"]);
  });
});

describe("what a Quick Ad is likely to cost: a finished image settles at the credits Router reports", () => {
  const settled = (credits: string) => Number(credits) / 210;
  const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.001, `${actual}, expected about ${expected}`);

  test("from text: reserves 0.5934, likely about 0.59", async () => {
    const run = await (await studio({ reportsCredits: true })).path({ composed: false });
    assert.equal(run.reserved, 0.5934);
    near(run.committed(), settled(MEASURED.text) + RESERVE.clip);
  });

  test("composed: reserves 0.96, likely about 0.60", async () => {
    const run = await (await studio({ reportsCredits: true })).path({ composed: true });
    assert.equal(run.reserved, 0.96);
    near(run.committed(), settled(MEASURED.edit) + RESERVE.clip);
  });

  test("composed with a Refine: reserves 1.36 over the path, yet fits because each image settles first", async () => {
    const run = await (await studio({ reportsCredits: true })).path({ composed: true, refine: true });
    assert.equal(run.reserved, 1.36);
    assert.equal(run.clip.outcome, "started");
    // No one-reference Refine has been measured; the two-reference edit's credits stand in.
    near(run.committed(), settled(MEASURED.edit) * 2 + RESERVE.clip);
  });

  test("composed with an unquoted clip: reserves 1.04 over the path, yet fits once the frame has settled", async () => {
    const run = await (await studio({ reportsCredits: true, clipQuote: false })).path({ composed: true });
    assert.equal(run.reserved, 1.04);
    assert.equal(run.clip.outcome, "started");
  });
});

/**
 * B34: the Nano Banana defaults these replaced now reserve their measured expected cost against the
 * budget (Pro from text $0.26, 2.1 edit $0.12), so their path would fit a $1 monthly budget; but the
 * operator ceiling holds Router's worst case (the range top) until a run reports its cost, and this
 * studio's ceiling is $1, so each frame is still refused, on the ceiling, and says so.
 */
describe("the Nano Banana defaults these replaced: refused on the operator ceiling's worst case, not the budget", () => {
  for (const { name, composed, recipeId, top, expected, total } of [
    { name: "from text", composed: false, recipeId: OLD.text, top: LIVE.nanoProTextTop, expected: 0.26, total: 0.82 },
    { name: "composed", composed: true, recipeId: OLD.edit, top: LIVE.nano21EditTop, expected: 0.12, total: 0.68 },
  ]) {
    test(`${name}: reserves ${expected} against the budget (path ${total}), and the $1 ceiling refuses Router's ${top} worst case`, async () => {
      const { ok, quickAd, generate, store, project } = await studio();
      const frame = await ok("compose_still", { contentId: await quickAd(composed), beatIndex: 1, recipeId });
      // The estimate's usd is the worst case; the expected reservation is in its note (readEstimateNote).
      const reading = readEstimateNote(frame.estimate.note);
      assert.deepEqual([frame.estimate.usd, reading?.kind === "expected" ? reading.expectedUsd : null], [Number(top), expected]);
      assert.equal(usd(expected + RESERVE.clip), total);
      assert.ok(total <= QUICK_AD.routerBudgetUsd, "the expected path fits the budget");
      const refused = await generate(frame);
      assert.equal(refused.outcome, "blocked");
      // The crossing keeps the shape every build reads: its cost is the worst case the ceiling refused.
      assert.equal(refused.budget?.costUsd, Number(top));
      assert.equal(store.jobs.listByProject(project.id).length, 0, "nothing ran");
    });
  }

  test("a Refine alone is refused on the ceiling's worst case", async () => {
    const { ok, project, photo, generate } = await studio();
    const proposal = await ok("refine_still", { assetId: await photo(), projectId: project.id, instruction: "Warmer light", recipeId: OLD.edit });
    const reading = readEstimateNote(proposal.estimate.note);
    assert.deepEqual([proposal.estimate.usd, reading?.kind === "expected" ? reading.expectedUsd : null], [Number(LIVE.nano21RefineTop), 0.12]);
    assert.equal((await generate(proposal)).outcome, "blocked");
  });
});

describe("the three image steps on the defaults", () => {
  test("text frame, composed frame, and Refine render in the gpt-image style as 864x1536 requests", async () => {
    const text = await studio();
    const frame = await text.ok("compose_still", { contentId: await text.quickAd(false), beatIndex: 1 });
    assert.deepEqual([frame.recipeId, frame.promptStyle, frame.references.length], ["router-gpt-image-2.6-sunburst-t2i", "gpt-image", 0]);
    assert.match(frame.prompt, /^Intended use: the start frame of one beat in a vertical 9:16/);
    assert.match(frame.prompt, /\nConstraints: /);
    assert.deepEqual([text.priced[0].model, text.priced[0].body.size, "image" in text.priced[0].body], [SUNBURST, "864x1536", false]);
    const made = await text.generate(frame);
    text.priced.length = 0;
    const refine = await text.ok("refine_still", { assetId: made.assetIds[0], instruction: "Warmer light" });
    assert.deepEqual([refine.recipeId, refine.promptStyle, refine.references.length], ["router-gpt-image-2.6-sunburst-edit", "gpt-image", 1]);
    assert.match(refine.prompt, /^Edit Image 1: Warmer light\.\nChange only this\./);
    assert.deepEqual([text.priced[0].body.size, (text.priced[0].body.image as string[]).length], ["864x1536", 1]);

    mock.restoreAll();
    const composed = await studio();
    const edit = await composed.ok("compose_still", { contentId: await composed.quickAd(true), beatIndex: 1 });
    assert.deepEqual([edit.recipeId, edit.promptStyle, edit.references.length], ["router-gpt-image-2.6-sunburst-edit", "gpt-image", 2]);
    assert.match(edit.prompt, /- Image 1: the person's face \(identity\)\n- Image 2: product photo; reproduce this exact product/);
    assert.doesNotMatch(edit.prompt, /Ridgeline/, "the product by appearance, never by name");
    assert.deepEqual([composed.priced[0].body.size, (composed.priced[0].body.image as string[]).length], ["864x1536", 2]);
  });

  test("the fullest frame a Quick Ad composes, four references and the longest bible line, still renders", async () => {
    const { ok, project, photo } = await studio();
    const visualCore = `${averyBible().visualCore} ${"freckled ".repeat(30)}`.trim().split(" ").slice(0, 59).join(" ");
    const { character } = await ok<{ character: { id: string } }>("save_character_bible", { projectId: project.id, bible: { ...averyBible(), visualCore } });
    await ok("select_reference", { characterId: character.id, slot: "face", assetId: await photo() });
    await ok("select_reference", { characterId: character.id, slot: "body", assetId: await photo() });
    await ok("save_product", { projectId: project.id, product: ridgelineProduct([await photo()]) });
    await ok("create_set", { projectId: project.id, set: { name: "car interior", notes: "", imageAssetIds: [await photo()] } });
    const { content } = await ok<{ content: { id: string } }>("start_quick_ad", { projectId: project.id, brief: TWO_LINES, setting: "car interior" });
    const frame = await ok("compose_still", { contentId: content.id, beatIndex: 1 });
    assert.deepEqual([frame.recipeId, frame.promptStyle, frame.references.length], [QUICK_AD_RECIPES.image_edit, "gpt-image", 4]);
    assert.notEqual(frame.estimate.kind, "rejected", frame.estimate.note);
    assert.match(frame.prompt, /- Image 4: /);
  });

  test("every offered ratio, from text and with one to eight references, is a schema-valid Sunburst request", async () => {
    const { ok, project, photo, quickAd, tools, priced } = await studio();
    const contentId = await quickAd(false);
    const target = { kind: "shot", contentId, beatIndex: 1, slot: "still" };
    const photos: string[] = [];
    for (let index = 0; index < 8; index++) photos.push(await photo());
    const recipes = await tools.generation!.recipes();
    for (const { capability, counts } of [
      { capability: "text_to_image" as const, counts: [0] },
      { capability: "image_edit" as const, counts: [1, 2, 4, 8] },
    ] satisfies { capability: Capability; counts: number[] }[]) {
      const id = QUICK_AD_RECIPES[capability];
      const offered = recipeAspectRatios(recipes.find((recipe) => recipe.id === id)!);
      assert.deepEqual(AspectRatioSchema.options.filter((ratio) => !offered.includes(ratio)), ["21:9"], "every ratio but 21:9");
      for (const count of counts) {
        const input = { projectId: project.id, capability, prompt: "A woman holds up a bottle.", referenceAssetIds: photos.slice(0, count), count: 1, target };
        for (const aspectRatio of offered) {
          const proposal = await ok("propose_candidates", { ...input, aspectRatio });
          assert.equal(proposal.recipeId, id);
          assert.notEqual(proposal.estimate.kind, "rejected", `${id} ${aspectRatio} ${count}: ${proposal.estimate.note}`);
        }
        const refused = await callTool(tools, "propose_candidates", { ...input, aspectRatio: "21:9" });
        assert.match(refused.ok ? "" : refused.failure.message, /does not make 21:9 output\..*Pick another model/, "refused, not moved to Comfy Cloud");
      }
    }
    assert.ok(priced.every((request) => request.model === SUNBURST));
  });
});
