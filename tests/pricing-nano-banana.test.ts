/**
 * B34: Nano Banana's Router estimates are ranges whose top assumes the model's whole output
 * allowance ($1.23 to $3.64 for one 1K image), while measured runs cost 8 to 36 credits. The job
 * still reserves the top (`reservedUsd`, the most the run can cost), which the operator ceiling,
 * every script cap, and every build before B34 count; the monthly budget counts the recipe's
 * measured expected reservation, which the gate records on the job's recipe snapshot at admission
 * (`admission`), a key older builds strip. The card, the assistant, and the tool summary read the
 * expected figure from the estimate's note, never calling a top "about". Real ranges go through the
 * real quote reader, Router executor, gate, and store; nothing touches the network. Records this
 * branch writes are checked against the keys 9db97bc's strict schemas allow on every persisted path
 * (fixtures/strict-keys-9db97bc.json, generated from its schemas).
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import type { RunResult } from "@comfyorg/sdk";
import sharp from "sharp";
import { type RouterRecipe, withAdmission, withoutAdmission } from "@creator-lab/core/catalog";
import { EstimateSummarySchema, JobSchema, createJob, type GenerationProposal, type Job } from "@creator-lab/core/domain/job";
import { budgetPeriod, composeSpendPolicy, expectedReservationNote, readEstimateNote } from "@creator-lab/core/domain/spend";
import { ROUTER_RECIPES } from "@creator-lab/recipes/defaults";
import { adapterRecipes } from "@creator-lab/recipes/router-adapters";
import { MockExecutor } from "@creator-lab/executors";
import { budgetReservationUsd, ceilingAdmits, checkSpend, quoteRouter, spendCrossing } from "@creator-lab/executors/allowance";
import { RouterExecutor, type RouterModelsPort } from "@creator-lab/executors/router";
import { budgetChargedUsd, chargedUsd, currentSpendPolicy, windowTotals } from "@creator-lab/executors/spend";
import type { EstimateOutcome } from "@creator-lab/executors/types";
import { describeEstimate } from "@/lib/client/format";
import { summarizeTool } from "@/lib/client/tool-summary";
import { estimateText } from "@/server/agent/loop";
import { startGeneration } from "@/server/generation/run";
import { openStore } from "@/server/store";
import { callTool } from "@/server/tools";
import { buildProposal } from "@/server/tools/proposals";
import type { ToolContext } from "@/server/tools/registry";
import { withLead } from "@/server/tools/proposals";
import { readFileSync } from "node:fs";
import { seedProject, tempStore } from "./support/domain-fixtures";

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

const recipe = (id: string): RouterRecipe => ROUTER_RECIPES.find((entry) => entry.id === id)!;

/**
 * The keys each strict object allowed at 9db97bc, by path (`job.request.input`, `proposal.estimate`,
 * `message.content[]`), generated from its Zod schemas: a key outside the list is "Unrecognized key"
 * there. Non-strict objects (a recipe snapshot) have no entry, so their extra keys are stripped.
 */
const STRICT_9DB97BC = JSON.parse(readFileSync(new URL("./fixtures/strict-keys-9db97bc.json", import.meta.url), "utf8")) as Record<string, string[]>;

/** Every key in a record that 9db97bc would refuse, as "path.key". */
function refusedBy9db97bc(root: "job" | "proposal" | "crossing" | "message", value: unknown): string[] {
  const problems: string[] = [];
  const walk = (node: unknown, path: string) => {
    if (Array.isArray(node)) return node.forEach((item) => walk(item, `${path}[]`));
    if (!node || typeof node !== "object") return;
    const allowed = STRICT_9DB97BC[path];
    for (const [key, child] of Object.entries(node)) {
      if (allowed && !allowed.includes(key)) problems.push(`${path}.${key}`);
      walk(child, `${path}.${key}`);
    }
  };
  walk(JSON.parse(JSON.stringify(value)), root);
  return problems;
}

/** A job as 9db97bc reads it: the recipe snapshot is not strict there, so the admission record is stripped. */
function as9db97bc(job: Job): Job {
  return JobSchema.parse({ ...job, request: { ...job.request, recipe: withoutAdmission(job.request.recipe) } });
}

/** Router's real ranges for one 1K image (docs/VERIFICATION.md, the B32 quote probe), and the expected maxima. */
const CASES = [
  { id: "router-nano-banana-pro-3-t2i", refs: 0, min: "0.000347", max: "1.229355", expected: 0.06 },
  { id: "router-nano-banana-pro-3-edit", refs: 2, min: "0.002795", max: "1.232916", expected: 0.1 },
  { id: "router-nano-banana-pro-t2i", refs: 0, min: "0.000388", max: "3.633937", expected: 0.26 },
  { id: "router-nano-banana-pro-edit", refs: 3, min: "0.00313", max: "3.637926", expected: 0.28 },
  { id: "router-nano-banana-2.1-edit", refs: 2, min: "0.0028", max: "1.233", expected: 0.12 },
] as const;

/** api.comfy.org's estimate route answering a range, as the probe recorded it. */
function rangeFetch(min: string, max: string): typeof fetch {
  return (async () => Response.json({ source: "estimated", min_amount: min, max_amount: max, currency: "USD" })) as unknown as typeof fetch;
}

let PNG = "";
function geminiResult(credits: string | null): RunResult {
  return { kind: "json", data: { candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: PNG } }] } }] }, requestId: "req", servingProvider: null, droppedParams: null, replayed: false, creditsUsed: credits } as RunResult;
}

async function images(dir: string, count: number): Promise<string[]> {
  const paths: string[] = [];
  for (let index = 0; index < count; index++) {
    const path = join(dir, `ref-${index}.png`);
    await sharp({ create: { width: 64, height: 64, channels: 3, background: "#406080" } }).png().toFile(path);
    paths.push(path);
  }
  return paths;
}

function routerFor(dir: string, store: ReturnType<typeof tempStore>["store"], fetcher: typeof fetch, models: RouterModelsPort = { run: async () => geminiResult(null) }) {
  return new RouterExecutor({ jobs: store.jobs, mediaRoot: dir, models, quote: (model, body) => quoteRouter("k", model, body, fetcher) });
}

describe("estimates for the measured Nano Banana recipes", () => {
  test("a range at 1K keeps Router's top as usd (the most it can cost) and carries the expected reservation beside it and in the note", async () => {
    const dir = mkdtempSync(join(tmpdir(), "b34-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const { store, cleanup } = tempStore();
    cleanups.push(cleanup);
    for (const item of CASES) {
      const estimate = await routerFor(dir, store, rangeFetch(item.min, item.max)).estimate({ requestId: randomUUID(), projectId: randomUUID(), recipe: recipe(item.id), input: { prompt: "p", images: await images(dir, item.refs), aspectRatio: "9:16" } });
      assert.equal(estimate.kind, "quoted", item.id);
      if (estimate.kind !== "quoted") continue;
      assert.deepEqual([estimate.usd, estimate.expectedUsd], [Number(item.max), item.expected], item.id);
      assert.equal(budgetReservationUsd(estimate, recipe(item.id)), item.expected);
      const reading = readEstimateNote(estimate.note);
      assert.deepEqual(reading?.kind === "expected" ? [reading.expectedUsd, reading.worstUsd] : null, [item.expected, Number(item.max)], item.id);
    }
  });

  test("2K and 4K, exact quotes, unknown prices, unmeasured capabilities, and every other model keep today's estimate", async () => {
    const dir = mkdtempSync(join(tmpdir(), "b34-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const { store, cleanup } = tempStore();
    cleanups.push(cleanup);
    const pro = recipe("router-nano-banana-pro-t2i");
    const input = (sizeTier?: string) => ({ prompt: "p", images: [], aspectRatio: "9:16" as const, ...(sizeTier ? { sizeTier } : {}) });
    const expectedOf = (estimate: EstimateOutcome) => (estimate.kind === "quoted" ? [estimate.usd, estimate.expectedUsd] : estimate.kind);
    for (const sizeTier of ["2K", "4K"]) {
      assert.deepEqual(expectedOf(await routerFor(dir, store, rangeFetch("0.0004", "3.633937")).estimate({ requestId: randomUUID(), projectId: randomUUID(), recipe: pro, input: input(sizeTier) })), [3.633937, undefined], sizeTier);
    }
    const exact = (async () => Response.json({ source: "exact", amount: "0.05", currency: "USD" })) as unknown as typeof fetch;
    assert.deepEqual(expectedOf(await routerFor(dir, store, exact).estimate({ requestId: randomUUID(), projectId: randomUUID(), recipe: pro, input: input() })), [0.05, undefined]);
    const unknown = (async () => Response.json({ source: "unknown", reason: "no price" })) as unknown as typeof fetch;
    assert.equal(expectedOf(await routerFor(dir, store, unknown).estimate({ requestId: randomUUID(), projectId: randomUUID(), recipe: pro, input: input() })), "unquoted");
    for (const other of [adapterRecipes(["vertexai/gemini-nano-banana-2.1"]).find((entry) => entry.capability === "text_to_image")!, recipe("router-gpt-image-2.6-sunburst-t2i")]) {
      assert.deepEqual(expectedOf(await routerFor(dir, store, rangeFetch("0.001", "1.25")).estimate({ requestId: randomUUID(), projectId: randomUUID(), recipe: other, input: input() })), [1.25, undefined], other.id);
    }
    // Adapter recipes of exactly the measured model ids opt in like the starters.
    const adapted = adapterRecipes(["vertexai/gemini-3-pro-image"]).find((entry) => entry.capability === "text_to_image")!;
    assert.deepEqual(expectedOf(await routerFor(dir, store, rangeFetch("0.0004", "3.633937")).estimate({ requestId: randomUUID(), projectId: randomUUID(), recipe: adapted, input: input() })), [3.633937, 0.26]);
  });
});

/** A tool context over a temporary store with the real Router executor, the real quote reader, and a fake Router. */
function gate(options: { budget: number; ceiling: number; credits?: string | null }) {
  const { store, cleanup, dir } = tempStore();
  cleanups.push(cleanup);
  let credits = options.credits ?? null;
  const calls: string[] = [];
  const router = routerFor(dir, store, rangeFetch("0.000388", "3.633937"), {
    async run(model) {
      calls.push(model);
      return geminiResult(credits);
    },
  });
  const mock = new MockExecutor({ jobs: store.jobs });
  let ceiling = options.ceiling;
  const context: ToolContext = {
    store,
    now: Date.now,
    newId: randomUUID,
    generation: { executors: { mock, router, forRecipe: (entry) => (entry.kind === "router" ? router : mock) }, recipes: async () => ROUTER_RECIPES, operatorCeilingUsd: () => ceiling, sleep: async () => undefined },
  };
  store.workspace.update({ monthlyBudgetUsd: options.budget }, Date.now());
  const project = seedProject(store, Date.now);
  return {
    store,
    calls,
    router,
    projectId: project.id,
    deps: { store, operatorCeilingUsd: () => ceiling },
    setCredits: (next: string | null) => void (credits = next),
    setCeiling: (next: number) => void (ceiling = next),
    propose: (count = 1): Promise<GenerationProposal> =>
      buildProposal(context, { projectId: project.id, capability: "text_to_image", recipeId: "router-nano-banana-pro-t2i", prompt: "Avery Lane at a kitchen counter", references: [], count, target: { kind: "loose" }, aspectRatio: "9:16" }),
    async submit(proposal: GenerationProposal) {
      const result = await callTool(context, "submit_proposal", { proposal, wait: true });
      assert.ok(result.ok, result.ok ? "" : result.failure.message);
      return result.output as { results: { outcome: string; job: Job | null; message: string | null; budget: unknown }[] };
    },
  };
}

describe("the gate", () => {
  test("a $1 monthly budget admits Nano Banana Pro at its expected reservation; the job reserves the worst case and records the budget figure", async () => {
    PNG = (await sharp({ create: { width: 768, height: 1376, channels: 3, background: "#000", noise: { type: "gaussian", mean: 128, sigma: 30 } } }).png().toBuffer()).toString("base64");
    const run = gate({ budget: 1, ceiling: 10, credits: "24.8" });
    const proposal = await run.propose();
    assert.equal(proposal.estimate.usd, 3.633937, "the estimate's usd is the most the run can cost");
    const submitted = await run.submit(proposal);
    assert.equal(submitted.results[0].outcome, "completed", submitted.results[0].message ?? "");
    const job = submitted.results[0].job!;
    assert.equal(job.reservedUsd, 3.633937);
    assert.deepEqual(job.request.recipe.kind === "router" ? job.request.recipe.admission : null, { budgetReservedUsd: 0.26 });
    assert.equal(currentSpendPolicy(run.deps).spentUsd, 0.118095, "settled at the reported 24.8 credits");
  });

  test("the operator ceiling blocks on Router's worst case and says so", async () => {
    const run = gate({ budget: 10, ceiling: 3 });
    const blocked = await run.submit(await run.propose());
    assert.equal(blocked.results[0].outcome, "blocked");
    assert.match(blocked.results[0].message ?? "", /Router's worst case for this run is \$3\.63 \(it is expected to cost at most \$0\.26\).*operator ceiling/);
    assert.equal(run.calls.length, 0);
  });

  test("several candidates: the budget counts their expected reservations, the ceiling their worst cases", async () => {
    const run = gate({ budget: 1, ceiling: 8 });
    const three = await run.submit(await run.propose(3));
    assert.deepEqual(three.results.map((result) => result.outcome), ["blocked"]);
    assert.match(three.results[0].message ?? "", /worst case for this run is \$10\.90/);
    assert.equal(run.calls.length, 0);
    run.setCeiling(11);
    const ran = await run.submit(await run.propose(3));
    assert.deepEqual(ran.results.map((result) => result.outcome), ["completed", "completed", "completed"]);
  });

  test("an admission record that arrives with a request is dropped; the gate sets its own from the server's estimate", async () => {
    const run = gate({ budget: 10, ceiling: 10, credits: "20" });
    const proposal = await run.propose();
    await run.submit(proposal);
    assert.deepEqual(run.store.jobs.listAll().map((job) => (job.request.recipe.kind === "router" ? job.request.recipe.admission : null)), [{ budgetReservedUsd: 0.26 }]);
    // Submitting the same proposal again finds the same job: the record does not break idempotency.
    await run.submit(proposal);
    assert.equal(run.store.jobs.listAll().length, 1);
    assert.equal(run.calls.length, 1);
    // A request forged with a tiny budget figure (or a retry copying an old snapshot) gets the server's own.
    const forged = await startGeneration(
      { store: run.store, executors: { mock: new MockExecutor({ jobs: run.store.jobs }), router: run.router, forRecipe: () => run.router }, operatorCeilingUsd: () => 10 },
      { requestId: randomUUID(), projectId: run.projectId, recipe: withAdmission(recipe("router-nano-banana-pro-t2i"), 0.000001), input: { prompt: "p", images: [], aspectRatio: "9:16" } },
    );
    assert.equal(forged.kind, "started");
    const forgedJob = forged.kind === "started" ? forged.job : null;
    assert.deepEqual(forgedJob?.request.recipe.kind === "router" ? forgedJob.request.recipe.admission : null, { budgetReservedUsd: 0.26 });
    assert.equal(forgedJob?.reservedUsd, 3.633937, "the job reserves the worst case");
  });
});

describe("wording: the card, the assistant, and the tool summary never call a top \"about\"", () => {
  test("a measured recipe, another range, and an exact quote", async () => {
    const run = gate({ budget: 10, ceiling: 10 });
    const proposal = await run.propose();
    assert.equal(describeEstimate(proposal.estimate, 1), "Up to $0.26 reserved · usually about $0.12 · Router's worst case $3.63");
    assert.match(estimateText(proposal), /^up to \$0\.26 per candidate reserved against the budget \(usually about \$0\.12; Router's worst case \$3\.63 is held against the operator ceiling/);
    assert.match(summarizeTool("compose_still", {}, proposal, "ok").detail, /up to \$0\.26 reserved \(worst case \$3\.63\)/);
    const range = EstimateSummarySchema.parse({ kind: "quoted", usd: 1.25, credits: 262.5, source: "live", note: "Router estimates $0.001 to $1.25; the upper bound is reserved." });
    assert.equal(describeEstimate(range, 2), "Up to $2.50 (525 credits) reserved (Router's range top)");
    assert.match(estimateText({ ...proposal, estimate: range }), /^up to \$1\.250 per candidate \(the top of Router's range/);
    assert.match(summarizeTool("compose_still", {}, { ...proposal, estimate: range }, "ok").detail, /up to 263 credits/);
    const exact = EstimateSummarySchema.parse({ kind: "quoted", usd: 0.56, credits: 117.6, source: "live", note: "Live Router quote." });
    assert.equal(describeEstimate(exact, 1), "About $0.56 (118 credits)");
    assert.match(estimateText({ ...proposal, estimate: exact }), /^about \$0\.560/);
    assert.match(summarizeTool("compose_still", {}, { ...proposal, estimate: exact }, "ok").detail, /about 118 credits/);
  });
});

describe("compatibility with 9db97bc (the build before B34) on the same data folder", () => {
  test("its strict schemas allow every key of the job, proposal, crossing, and conversation this branch writes, and it counts the worst case", async () => {
    const run = gate({ budget: 1, ceiling: 10, credits: null });
    const proposal = await run.propose();
    const submitted = await run.submit(proposal);
    const job = run.store.jobs.listAll()[0];
    assert.deepEqual(refusedBy9db97bc("job", job), []);
    assert.equal("job.request.recipe" in STRICT_9DB97BC, false, "the recipe snapshot is not strict there, so the admission record is stripped");
    assert.equal(as9db97bc(job).reservedUsd, 3.633937, "an older build reserves the worst case on both sides: never looser");
    assert.deepEqual(refusedBy9db97bc("proposal", proposal), []);
    run.setCeiling(1);
    const blocked = await run.submit(await run.propose());
    assert.deepEqual(refusedBy9db97bc("crossing", blocked.results[0].budget), []);
    for (const output of [proposal, submitted, blocked]) {
      const message = { id: randomUUID(), projectId: proposal.projectId, role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: JSON.stringify(output) }], createdAt: Date.now() };
      assert.deepEqual(refusedBy9db97bc("message", message), []);
      for (const result of (output as { results?: { job: unknown }[] }).results ?? []) if (result.job) assert.deepEqual(refusedBy9db97bc("job", result.job), []);
    }
  });

  test("the check catches what the first B34 version persisted: a job's ceilingReservedUsd and an estimate's range, worstUsd, and typicalUsd", async () => {
    const run = gate({ budget: 10, ceiling: 10, credits: "20" });
    const proposal = await run.propose();
    await run.submit(proposal);
    const job = run.store.jobs.listAll()[0];
    assert.deepEqual(refusedBy9db97bc("job", { ...job, ceilingReservedUsd: 3.633937 }), ["job.ceilingReservedUsd"]);
    assert.deepEqual(refusedBy9db97bc("proposal", { ...proposal, estimate: { ...proposal.estimate, range: true, worstUsd: 3.63, typicalUsd: 0.12 } }), ["proposal.estimate.range", "proposal.estimate.worstUsd", "proposal.estimate.typicalUsd"]);
    assert.deepEqual(refusedBy9db97bc("crossing", { ...(await run.submit(await run.propose(8))).results[0].budget as object, worstCaseUsd: 1 }), ["crossing.worstCaseUsd"]);
  });
});

describe("a proposal's lead note never hides the estimate's phrase", () => {
  const leads = [
    "Runs on Comfy Cloud because Studio GPU cannot run it (missing node FooBar).",
    "Runs on Studio GPU.",
    "Not verified on a real account yet.",
    "Runs on Comfy Cloud because Studio GPU cannot run it (missing node FooBar). Not verified on a real account yet.",
    "x".repeat(700),
  ];
  test("a range and an expected reservation read the same after every lead, within 600 characters", () => {
    const range = "Router estimates $0.001 to $1.25; the upper bound is reserved.";
    const expected = expectedReservationNote({ minUsd: 0.000388, worstUsd: 3.633937, expectedUsd: 0.26, typicalUsd: 0.12 });
    for (const lead of leads) {
      for (const note of [range, expected]) {
        const combined = withLead(lead, note);
        assert.ok(combined.length <= 600 && combined.endsWith(note), `${lead.slice(0, 20)}: the estimate's note stays whole`);
        EstimateSummarySchema.parse({ kind: "quoted", usd: 1, credits: 210, source: "live", note: combined });
      }
      const rangeCard = describeEstimate({ kind: "quoted", usd: 1.25, credits: 262.5, source: "live", note: withLead(lead, range) }, 1);
      assert.equal(rangeCard, "Up to $1.25 (263 credits) reserved (Router's range top)", lead.slice(0, 20));
      const expectedCard = describeEstimate({ kind: "quoted", usd: 3.633937, credits: 763.13, source: "live", note: withLead(lead, expected) }, 1);
      assert.equal(expectedCard, "Up to $0.26 reserved · usually about $0.12 · Router's worst case $3.63", lead.slice(0, 20));
    }
  });
});

describe("two racing submits of one request id", () => {
  test("pricing differently (a range, then no live price) gets the saved job, not a conflict", () => {
    const { store, cleanup } = tempStore();
    cleanups.push(cleanup);
    const project = seedProject(store, Date.now);
    const requestId = randomUUID();
    const request = (snapshot: RouterRecipe) => ({ recipe: snapshot, input: { prompt: "p", images: [] }, inputs: [], target: { kind: "loose" as const } });
    const first = store.jobs.add(createJob({ id: randomUUID(), requestId, projectId: project.id, request: request(withAdmission(recipe("router-nano-banana-pro-t2i"), 0.26)), reservedUsd: 3.633937 }, Date.now()));
    const second = store.jobs.add(createJob({ id: randomUUID(), requestId, projectId: project.id, request: request(recipe("router-nano-banana-pro-t2i")), reservedUsd: 0.25 }, Date.now()));
    assert.deepEqual([first.created, second.created, second.job.id], [true, false, first.job.id]);
    // A different generation under the same id is still a conflict.
    assert.throws(() => store.jobs.add(createJob({ id: randomUUID(), requestId, projectId: project.id, request: { ...request(recipe("router-nano-banana-pro-t2i")), input: { prompt: "other", images: [] } }, reservedUsd: 0.25 }, Date.now())), /already used for a different generation/);
  });
});

describe("settlement", () => {
  const job = (status: "completed" | "failed" | "running", credits: number | null): Job => {
    const created = createJob({ id: randomUUID(), requestId: randomUUID(), projectId: randomUUID(), request: { recipe: withAdmission(recipe("router-nano-banana-pro-t2i"), 0.26), input: { prompt: "p", images: [] }, inputs: [], target: { kind: "loose" } }, reservedUsd: 3.633937 }, 1);
    const base = { ...created, creditsUsed: credits, providerRef: "req" };
    if (status === "completed") return JobSchema.parse({ ...base, status, outputs: [randomUUID()], completedAt: 2 });
    if (status === "failed") return JobSchema.parse({ ...base, status, error: { code: "provider", message: "x", retryable: false }, failedAt: 2 });
    return JobSchema.parse({ ...base, status });
  };
  test("reported credits settle both sides, above or below the expected reservation; without a report the budget keeps the expected figure and the ceiling the worst case", () => {
    assert.deepEqual(budgetChargedUsd(job("completed", 25.23), 3), { spentUsd: 0.120143, reservedUsd: 0 });
    assert.deepEqual(chargedUsd(job("completed", 25.23), 3), { spentUsd: 0.120143, reservedUsd: 0 });
    assert.deepEqual(budgetChargedUsd(job("completed", 100), 3), { spentUsd: 0.47619, reservedUsd: 0 }, "above expected: the real cost, so the budget can be overshot by this run");
    assert.deepEqual(budgetChargedUsd(job("completed", null), 3), { spentUsd: 0.26, reservedUsd: 0 });
    assert.deepEqual(chargedUsd(job("completed", null), 3), { spentUsd: 3.633937, reservedUsd: 0 });
    assert.deepEqual(chargedUsd(job("failed", null), 3), { spentUsd: 3.633937, reservedUsd: 0 });
    assert.deepEqual(chargedUsd(job("running", null), 3), { spentUsd: 0, reservedUsd: 3.633937 });
    assert.deepEqual(budgetChargedUsd(job("running", null), 3), { spentUsd: 0, reservedUsd: 0.26 });
  });

  test("restart: a reopened store reads the admission record back", () => {
    const dir = mkdtempSync(join(tmpdir(), "b34-store-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const first = openStore(dir);
    const project = seedProject(first, Date.now);
    first.jobs.add(createJob({ id: randomUUID(), requestId: randomUUID(), projectId: project.id, request: { recipe: withAdmission(recipe("router-nano-banana-pro-t2i"), 0.26), input: { prompt: "p", images: [] }, inputs: [], target: { kind: "loose" } }, reservedUsd: 3.633937 }, Date.now()));
    first.close();
    const reopened = openStore(dir);
    cleanups.push(() => reopened.close());
    reopened.workspace.update({ monthlyBudgetUsd: 1 }, Date.now());
    const policy = currentSpendPolicy({ store: reopened, operatorCeilingUsd: () => 5 });
    assert.deepEqual([policy.reservedUsd, policy.ceilingReservedUsd], [0.26, 3.633937]);
  });
});

/**
 * The invariant: for any sequence of admissions and settlements, the operator ceiling's totals and
 * decisions are exactly 9db97bc's, where every job held Router's top. Random sequences, seeded.
 */
describe("the operator ceiling is never looser than before", () => {
  function rng(seed: number) {
    let state = seed >>> 0;
    return () => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state / 2 ** 32;
    };
  }
  test("random admissions, completions with and without credits, failures, uncertain jobs, several candidates, restarts", () => {
    const period = budgetPeriod(Date.UTC(2026, 11, 17), 1);
    const now = Date.UTC(2026, 11, 17, 12);
    const stats = { checked: 0, admitted: 0, refusedOnCeiling: 0, budgetOnlyAdmits: 0 };
    const pro = recipe("router-nano-banana-pro-t2i");
    for (let seed = 1; seed <= 300; seed++) {
      const random = rng(seed);
      const ceilingUsd = 1 + Math.round(random() * 20 * 100) / 100;
      const budgetUsd = Math.round(random() * 10 * 100) / 100;
      const jobs: Job[] = [];
      for (let step = 0; step < 30; step++) {
        const optIn = random() < 0.7;
        const worst = Math.round((0.1 + random() * 4) * 1e6) / 1e6;
        const expected = optIn ? Math.min(worst, Math.round((0.01 + random() * 0.4) * 100) / 100) : undefined;
        const estimate: EstimateOutcome = { kind: "quoted", usd: worst, credits: worst * 210, source: "live", note: "range", range: { minUsd: 0, maxUsd: worst }, ...(expected !== undefined && expected < worst ? { expectedUsd: expected } : {}) };
        const policy = composeSpendPolicy({ period, ceilingPeriod: period, limitUsd: budgetUsd, ceilingUsd, extensionUsd: 0, totals: windowTotals(jobs, period, now, budgetChargedUsd), ceilingTotals: windowTotals(jobs, period, now), periodWorstTotals: windowTotals(jobs, period, now) });
        // 9db97bc: the same jobs without the admission record, every total and check on the top.
        const old = jobs.map(as9db97bc);
        const oldTotals = windowTotals(old, period, now, budgetChargedUsd);
        const oldCeiling = windowTotals(old, period, now);
        const oldPolicy = composeSpendPolicy({ period, ceilingPeriod: period, limitUsd: budgetUsd, ceilingUsd, extensionUsd: 0, totals: oldTotals, ceilingTotals: oldCeiling, periodWorstTotals: oldCeiling });
        assert.deepEqual([policy.ceilingSpentUsd, policy.ceilingReservedUsd], [oldPolicy.ceilingSpentUsd, oldPolicy.ceilingReservedUsd], `seed ${seed} step ${step}: ceiling totals`);
        const oldLeft = oldPolicy.ceilingUsd - oldPolicy.ceilingSpentUsd - oldPolicy.ceilingReservedUsd;
        assert.equal(ceilingAdmits(policy, estimate), worst <= oldLeft + 1e-9, `seed ${seed} step ${step}: same ceiling decision`);
        const count = 1 + Math.floor(random() * 4);
        if (worst * count > oldLeft + 1e-9) assert.ok(spendCrossing(policy, estimate, {}, count) !== null, `seed ${seed} step ${step}: ${count} candidates admitted where 9db97bc refused on the ceiling`);
        stats.checked += 1;
        const decision = checkSpend(policy, estimate, { title: "t", ceilingUsd: undefined });
        if (worst > oldLeft + 1e-9) {
          assert.equal(decision.kind, "blocked", `seed ${seed} step ${step}`);
          stats.refusedOnCeiling += 1;
          continue;
        }
        if (decision.kind === "blocked") continue;
        stats.admitted += 1;
        if (worst > oldPolicy.effectiveLimitUsd - oldPolicy.spentUsd - oldPolicy.reservedUsd + 1e-9) stats.budgetOnlyAdmits += 1;
        const snapshot = decision.budgetReserveUsd !== undefined ? withAdmission(pro, decision.budgetReserveUsd) : pro;
        let entry = createJob({ id: randomUUID(), requestId: randomUUID(), projectId: randomUUID(), request: { recipe: snapshot, input: { prompt: "p", images: [] }, inputs: [], target: { kind: "loose" } }, reservedUsd: decision.reserveUsd }, now - 1000);
        const fate = random();
        if (fate < 0.3) entry = JobSchema.parse({ ...entry, status: "completed", outputs: [randomUUID()], completedAt: now - 10, creditsUsed: Math.round(random() * 1000) / 10, providerRef: "r" });
        else if (fate < 0.45) entry = JobSchema.parse({ ...entry, status: "completed", outputs: [randomUUID()], completedAt: now - 10, providerRef: "r" });
        else if (fate < 0.6) entry = JobSchema.parse({ ...entry, status: "failed", error: { code: "provider", message: "x", retryable: false }, failedAt: now - 10, providerRef: "r" });
        else if (fate < 0.7) entry = JobSchema.parse({ ...entry, status: "uncertain" });
        else entry = JobSchema.parse({ ...entry, status: "running", providerRef: "r" });
        // A restart rereads the ledger: every job round-trips through its schema.
        jobs.push(JobSchema.parse(JSON.parse(JSON.stringify(entry))));
      }
    }
    assert.ok(stats.checked > 5000 && stats.admitted > 500 && stats.refusedOnCeiling > 500 && stats.budgetOnlyAdmits > 50, JSON.stringify(stats));
  });
});
