/**
 * The two B34 release blockers. B36: the operator ceiling's amount also bounds each budget period at
 * worst case, as before B34, so a reset day other than the 1st is not looser. B37: recipe snapshots
 * are what 9db97bc (the build before B34) saved, so a card admitted by either build resubmits as the
 * same generation; the measured expected costs live on the server, not on the recipe.
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { RecipeSchema, type RouterRecipe, withAdmission } from "@creator-lab/core/catalog";
import { type Job, JobSchema, createJob } from "@creator-lab/core/domain/job";
import { budgetPeriod, ceilingPeriod, inPeriod } from "@creator-lab/core/domain/spend";
import { ROUTER_RECIPES, defaultRecipes } from "@creator-lab/recipes/defaults";
import { adapterRecipes } from "@creator-lab/recipes/router-adapters";
import { checkSpend } from "@creator-lab/executors/allowance";
import { type SpendDeps, budgetChargedUsd, chargedUsd, currentSpendPolicy } from "@creator-lab/executors/spend";
import type { EstimateOutcome } from "@creator-lab/executors/types";

const pro3 = ROUTER_RECIPES.find((entry) => entry.id === "router-nano-banana-pro-3-t2i")!;

/** A Router range as the gate sees it; `expected` is set for a measured recipe. */
function range(worst: number, expected?: number): EstimateOutcome {
  return { kind: "quoted", usd: worst, credits: worst * 210, source: "live", note: "range", range: { minUsd: 0, maxUsd: worst }, ...(expected !== undefined && expected < worst ? { expectedUsd: expected } : {}) };
}

/** A job admitted at `at`; `settled` completes it then without reported credits. */
function job(at: number, worst: number, expected: number | undefined, settled: boolean): Job {
  const recipe: RouterRecipe = expected !== undefined && expected < worst ? withAdmission(pro3, expected) : pro3;
  const created = createJob({ id: randomUUID(), requestId: randomUUID(), projectId: randomUUID(), request: { recipe, input: { prompt: "p", images: [] }, inputs: [], target: { kind: "loose" } }, reservedUsd: worst }, at);
  return settled ? JobSchema.parse({ ...created, status: "completed", outputs: [randomUUID()], completedAt: at, providerRef: "r" }) : created;
}

function deps(options: { now: number; resetDay: number; budget: number; ceiling: number; jobs: Job[]; extension?: number }): SpendDeps {
  const periodKey = budgetPeriod(options.now, options.resetDay).key;
  return {
    now: () => options.now,
    operatorCeilingUsd: () => options.ceiling,
    store: {
      workspace: { get: () => ({ monthlyBudgetUsd: options.budget, budgetResetDay: options.resetDay }) as never },
      jobs: { listAll: () => options.jobs },
      budget: {
        get: () => undefined,
        listForPeriod: () => (options.extension ? [{ id: randomUUID(), periodKey, amountUsd: options.extension, createdAt: options.now }] : []),
        add: () => assert.fail("nothing is added here"),
      },
      transaction: (run) => run(),
    },
  };
}

const admits = (spend: SpendDeps, estimate: EstimateOutcome) => checkSpend(currentSpendPolicy(spend), estimate, { title: "t", ceilingUsd: undefined }).kind !== "blocked";

describe("B36: the reset-day window holds worst cases to the ceiling amount", () => {
  const june30 = Date.UTC(2027, 5, 30, 12);
  const july1 = Date.UTC(2027, 6, 1, 12);
  const base = { resetDay: 28, ceiling: 2, budget: 10_000 };

  test("a worst case left from June blocks another on July 1, measured or not", () => {
    const jobs = [job(june30, 1.23, 0.06, true)];
    for (const estimate of [range(1.23, 0.06), range(1.23)]) {
      assert.equal(admits(deps({ ...base, now: july1, jobs }), estimate), false);
    }
    const policy = currentSpendPolicy(deps({ ...base, now: july1, jobs }));
    assert.equal(policy.remainingUsd, 0.77);
    assert.equal(policy.ceilingSpentUsd, 0, "July's calendar month itself has spent nothing");
  });

  test("the next budget period starts clear", () => {
    assert.equal(admits(deps({ ...base, now: Date.UTC(2027, 6, 28, 12), jobs: [job(june30, 1.23, 0.06, true)] }), range(1.23, 0.06)), true);
  });

  test("fuzz over reset days 1 to 28 and month boundaries: never over the ceiling amount, and 9db97bc's decision when the budget reaches it", () => {
    let state = 7;
    const random = () => (state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32;
    const money = (max: number) => Math.round(random() * max * 100) / 100;
    const stats = { same: 0, refused: 0, below: 0 };
    for (let run = 0; run < 20_000; run++) {
      const resetDay = 1 + (run % 28);
      // Within three days of a month boundary, or anywhere in the month.
      const now = run % 2 ? Date.UTC(2027, 1 + Math.floor(random() * 10), 1) + Math.floor((random() * 6 - 3) * 86_400_000) : Date.UTC(2027, 0, 1) + Math.floor(random() * 365 * 86_400_000);
      const ceiling = 0.5 + money(8);
      const budget = money(12);
      const extension = random() < 0.2 ? money(3) : 0;
      const jobs = Array.from({ length: Math.floor(random() * 6) }, () => {
        const worst = 0.1 + money(3);
        return job(now - Math.floor(random() * 45 * 86_400_000), worst, random() < 0.7 ? 0.01 + money(0.4) : undefined, random() < 0.7);
      });
      const worst = 0.1 + money(3);
      const expected = random() < 0.7 ? Math.min(worst, 0.01 + money(0.4)) : undefined;

      const total = (window: { startsAt: number; endsAt: number }, charged: typeof chargedUsd) =>
        jobs.reduce((sum, entry) => {
          const charge = charged(entry, now);
          return sum + charge.reservedUsd + (entry.status === "completed" && inPeriod(window, entry.completedAt) ? charge.spentUsd : 0);
        }, 0);
      const period = budgetPeriod(now, resetDay);
      const room = Math.min(ceiling - total(ceilingPeriod(now), chargedUsd), ceiling - total(period, chargedUsd));
      const effective = Math.min(budget + extension, ceiling);
      const got = admits(deps({ now, resetDay, budget, ceiling, extension, jobs }), range(worst, expected));
      const where = `run ${run}, reset day ${resetDay}`;
      if (budget + extension >= ceiling) {
        assert.equal(got, worst <= room + 1e-9, where);
        stats.same += 1;
      } else {
        const want = worst <= room + 1e-9 && (expected ?? worst) <= effective - total(period, budgetChargedUsd) + 1e-9;
        assert.equal(got, want, where);
        stats.below += 1;
      }
      if (!got) stats.refused += 1;
    }
    assert.ok(stats.same > 3000 && stats.below > 3000 && stats.refused > 3000, JSON.stringify(stats));
  });
});

/** 9db97bc's snapshot hashes, generated from its own catalog and schema. */
const SNAPSHOTS = JSON.parse(readFileSync(new URL("./fixtures/recipe-snapshots-9db97bc.json", import.meta.url), "utf8")) as Record<string, string>;
/** A28 gave these two `limits.voiceSample*` after 9db97bc, on purpose. */
const CHANGED_BY_A28 = ["starter:chatterbox-turbo-tts", "starter:qwen3-tts-voice-clone"];
/** B43 gave Wan 2.2 S2V's sidecar the cover rule (`limits.length.cover`) and a note to match, on purpose. */
const CHANGED_BY_B43 = ["starter:wan-2.2-s2v"];
/**
 * B45 recorded the December 23 run (B42) on purpose: Z-Image Turbo's verified ratios take 9:16, and the
 * two Qwen Image Edit cost hints take the measured figures. A card for one of them saved by an earlier
 * build resubmits as a conflict, as Wan S2V's does after B43.
 */
const CHANGED_BY_B45 = ["starter:qwen-image-edit-2511-1ref", "starter:qwen-image-edit-2511-2ref", "starter:z-image-turbo-t2i"];

/** The Router models 9db97bc's fixture was generated with. */
const ADAPTER_MODELS = [
  "vertexai/gemini-3-pro-image",
  "vertexai/gemini-nano-banana-pro-3",
  "vertexai/gemini-nano-banana-2.1",
  "openai/gpt-image-1.5",
  "openai/gpt-image-2",
  "openai/gpt-image-2.6-flare",
  "openai/gpt-image-2.6-sunburst",
  "byteplus/dreamina-seedance-2-5-260628",
  "kling/kling-v3-omni",
  "alibaba/wan3.0-i2v",
];

describe("B37: recipe snapshots match the build before B34", () => {
  test("every catalog recipe it had saves the same snapshot, so a resubmit is the same generation on either build", async () => {
    const starters = await defaultRecipes(join(process.cwd(), "packages/recipes/workflows"), { mocks: true });
    const models = ADAPTER_MODELS;
    const now = new Map<string, string>();
    for (const [from, list] of [["starter", starters], ["adapter", adapterRecipes(models)]] as const) {
      for (const recipe of list) now.set(`${from}:${recipe.id}`, createHash("sha256").update(JSON.stringify(RecipeSchema.parse(recipe))).digest("hex").slice(0, 16));
    }
    const changed = Object.entries(SNAPSHOTS).filter(([key, hash]) => now.get(key) !== hash).map(([key]) => key);
    assert.deepEqual(changed.sort(), [...CHANGED_BY_A28, ...CHANGED_BY_B43, ...CHANGED_BY_B45].sort());
  });
});
