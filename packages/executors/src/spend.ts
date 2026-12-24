/**
 * The spend policy in force, settled from the job ledger: what each job has cost (`chargedUsd`),
 * which period that cost falls in (when it was captured), this period's extensions, and the
 * operator ceiling from GENERATION_ALLOWANCE_USD. The run gate, Settings, and the extend route all
 * read the policy from here, so they never disagree.
 * @packageDocumentation
 */
import type { Job } from "@creator-lab/core/domain/job";
import {
  type BudgetExtension,
  type BudgetPeriod,
  type ExtendBudgetRequest,
  type SpendPolicy,
  type SpendTotals,
  budgetPeriod,
  ceilingPeriod,
  composeSpendPolicy,
  extendBudget,
  inPeriod,
  periodExtensionUsd,
} from "@creator-lab/core/domain/spend";
import type { WorkspaceSettings } from "@creator-lab/core/domain/workspace";
import { readAllowanceUsd, settleUsd } from "./allowance";

/** How long a provider will still answer for a request under the same idempotency key. */
export const COLLECTION_WINDOW_MS = 23 * 60 * 60 * 1000;

/**
 * The part of the app's store the spend policy reads and writes: workspace settings (budget and
 * reset day), the job ledger, and budget extensions. The app's SQLite store satisfies it.
 */
export interface SpendStore {
  workspace: { get(): WorkspaceSettings };
  jobs: { listAll(): Job[] };
  /**
   * Money held for runs not admitted as jobs yet: the later segments of a chained recording,
   * reserved up front when the chain is admitted. Counted as reserved in every period, like an
   * unfinished job. `except` leaves out the hold of one run (by its request id).
   */
  holds?: { outstandingUsd(except?: string): number };
  budget: {
    get(id: string): BudgetExtension | undefined;
    listForPeriod(periodKey: string): BudgetExtension[];
    add(extension: BudgetExtension): { extension: BudgetExtension; created: boolean };
  };
  transaction<T>(run: () => T): T;
}

/** What the spend policy needs: the store, a clock, and optional overrides for tests and scripts. */
export interface SpendDeps {
  store: SpendStore;
  now?: () => number;
  /**
   * A flat cap in USD that replaces the monthly budget, extension, and operator ceiling (tests and
   * spike scripts that hold their own cap). Periods still apply.
   */
  allowanceUsd?: () => number;
  /** The operator ceiling; defaults to GENERATION_ALLOWANCE_USD read on every call. */
  operatorCeilingUsd?: () => number;
}

/**
 * What a job counts against the budget. Reported credits win. A failure before anything reached
 * a provider (no provider reference, error not from the provider) costs nothing; other failures and
 * completions without a report keep their reservation. Unfinished jobs hold their reservation,
 * except uncertain ones past the collection window, which are settled at zero. Unpriced mock runs
 * are free.
 */
export function chargedUsd(job: Job, now: number): { spentUsd: number; reservedUsd: number } {
  const reserved = job.reservedUsd ?? 0;
  if (job.executor === "mock" && job.reservedUsd === null) return { spentUsd: 0, reservedUsd: 0 };
  if (job.status === "completed") return { spentUsd: settleUsd(job.creditsUsed, reserved), reservedUsd: 0 };
  if (job.status === "failed") {
    if (job.creditsUsed !== null) return { spentUsd: settleUsd(job.creditsUsed, reserved), reservedUsd: 0 };
    const local = job.providerRef === null && job.error.code !== "provider";
    return { spentUsd: local ? 0 : reserved, reservedUsd: 0 };
  }
  if (job.status === "uncertain" && now - job.createdAt > COLLECTION_WINDOW_MS) return { spentUsd: 0, reservedUsd: 0 };
  return { spentUsd: 0, reservedUsd: reserved };
}

/** B34: the expected reservation the gate recorded on a job's recipe snapshot at admission, if any. */
export function admittedBudgetReserveUsd(job: Pick<Job, "request">): number | undefined {
  const recipe = job.request.recipe;
  return recipe.kind === "router" ? recipe.admission?.budgetReservedUsd : undefined;
}

/**
 * B34: what a job counts against the monthly budget. The same rules as `chargedUsd`, with the
 * expected reservation the gate recorded at admission (never above the job's own reservation) in
 * place of `reservedUsd`: held while it is unfinished, and charged when it ends without reported
 * credits. Reported credits settle both sides the same, above or below it. `chargedUsd` itself is
 * unchanged and is what the operator ceiling counts: `reservedUsd` is still the most a run can cost.
 */
export function budgetChargedUsd(job: Job, now: number): { spentUsd: number; reservedUsd: number } {
  const expected = admittedBudgetReserveUsd(job);
  if (expected === undefined || job.reservedUsd === null) return chargedUsd(job, now);
  return chargedUsd({ ...job, reservedUsd: Math.min(job.reservedUsd, expected) }, now);
}

/** When a settled job's cost was captured: completion or failure. Null while it is unfinished. */
export function settledAt(job: Job): number | null {
  if (job.status === "completed") return job.completedAt;
  if (job.status === "failed") return job.failedAt;
  return null;
}

/**
 * Spend in a window that contains `now`: settled costs captured inside it, plus every outstanding
 * reservation (an unfinished job will settle now or later, never in a past period).
 */
export function windowTotals(
  jobs: readonly Job[],
  window: Pick<BudgetPeriod, "startsAt" | "endsAt">,
  now: number,
  /** `chargedUsd` (the most each run can cost) for the operator ceiling, `budgetChargedUsd` for the monthly budget (B34). */
  charged: (job: Job, now: number) => { spentUsd: number; reservedUsd: number } = chargedUsd,
): SpendTotals {
  let spentUsd = 0;
  let reservedUsd = 0;
  for (const job of jobs) {
    const charge = charged(job, now);
    reservedUsd += charge.reservedUsd;
    const at = settledAt(job);
    if (charge.spentUsd > 0 && at !== null && inPeriod(window, at)) spentUsd += charge.spentUsd;
  }
  return { spentUsd, reservedUsd };
}

/** Adds outstanding holds to a window's reservations. */
function withHolds(totals: SpendTotals, holdsUsd: number): SpendTotals {
  return { spentUsd: totals.spentUsd, reservedUsd: Math.max(0, totals.reservedUsd + holdsUsd) };
}

/**
 * The policy in force now: this period's budget, extension, spend, and the operator ceiling.
 * `heldFor` is the request id of a run whose hold is about to become its job's own reservation (a
 * chain admitting its next segment): only that run's hold is left out, so the admission checks its
 * cost once, not twice, and every other hold still counts.
 */
export function currentSpendPolicy(deps: SpendDeps, options: { heldFor?: string } = {}): SpendPolicy {
  const now = (deps.now ?? Date.now)();
  const settings = deps.store.workspace.get();
  const period = budgetPeriod(now, settings.budgetResetDay);
  const jobs = deps.store.jobs.listAll();
  const holds = Math.max(0, deps.store.holds?.outstandingUsd(options.heldFor) ?? 0);
  const totals = withHolds(windowTotals(jobs, period, now, budgetChargedUsd), holds);
  // The operator ceiling counts every job at its worst case until its credits are reported (B34), over
  // the calendar month and, for its amount, over this budget period too (B36).
  const periodWorstTotals = withHolds(windowTotals(jobs, period, now), holds);
  if (deps.allowanceUsd) {
    const cap = deps.allowanceUsd();
    return composeSpendPolicy({ period, ceilingPeriod: period, limitUsd: cap, ceilingUsd: cap, extensionUsd: 0, totals, ceilingTotals: periodWorstTotals, periodWorstTotals });
  }
  const ceiling = ceilingPeriod(now);
  const ceilingTotals = withHolds(windowTotals(jobs, ceiling, now), holds);
  return composeSpendPolicy({
    period,
    ceilingPeriod: ceiling,
    limitUsd: settings.monthlyBudgetUsd,
    ceilingUsd: (deps.operatorCeilingUsd ?? readAllowanceUsd)(),
    extensionUsd: periodExtensionUsd(deps.store.budget.listForPeriod(period.key), period.key),
    totals,
    ceilingTotals,
    periodWorstTotals,
  });
}

/**
 * "Add to this month": saves an extension for the current period after checking it against the
 * policy in force. A repeated request id returns the saved extension without adding again. Only a
 * person's click reaches this (the Settings and approve-step route); it is not a tool, so neither
 * the assistant nor the MCP server can raise the budget.
 */
export function addBudgetExtension(deps: SpendDeps, request: ExtendBudgetRequest): { extension: BudgetExtension; created: boolean; policy: SpendPolicy } {
  return deps.store.transaction(() => {
    const existing = deps.store.budget.get(request.id);
    if (existing) return { extension: existing, created: false, policy: currentSpendPolicy(deps) };
    const extension = extendBudget(currentSpendPolicy(deps), request, (deps.now ?? Date.now)());
    const saved = deps.store.budget.add(extension);
    return { ...saved, policy: currentSpendPolicy(deps) };
  });
}
