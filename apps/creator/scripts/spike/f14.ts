/**
 * The F14 verification runs (TASKS B29): a 16:9 still, a 16:9 LTX clip from it, and a 9:16 recompose
 * of it, through the real tools (a Video Studio project, `compose_still`, `generate_clip`,
 * `derive_short`, the gate, the executor). The Pruna upscale that follows is `npm run spike:upscale`.
 *
 * Usage:
 *   DRY_RUN=1 npm run spike:f14                 offline: every step proposed and priced on its real
 *                                               recipe, then run on the free mock to feed the next;
 *                                               the network is blocked and no key is read
 *   STEP=still npm run spike:f14                one paid run in a new folder; prints its RUN name
 *   RUN=<name> STEP=clip npm run spike:f14      the next one, in the same project
 *   RUN=<name> STEP=recompose npm run spike:f14
 *
 * One step per command, so a person looks at each output first; starting `clip` or `recompose`
 * approves the still. Each step has one saved proposal, so running a step again resumes its job and
 * never pays twice, and the automatic black-output retry is refused (`oneAdmission`).
 *
 * Paid steps need COMFY_API_KEY and GENERATION_ALLOWANCE_USD above zero in .env.local, both set by
 * the maintainer; this script never writes or prints either. What is left of the month comes from the
 * app's own spend policy, read from a copy of its database, and must cover every ceiling still to
 * run, the upscale included. The session's ceilings are capped too (`SESSION_CAP_CREDITS`). The
 * credit balance is read before a run and BALANCE_SETTLE_MS (default 65 s) after it. Inputs are the
 * published images of the invented persona in docs/examples. Everything is written under
 * .data/spike/f14/.
 */
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { z } from "zod";
import { type Asset, AssetSchema } from "@creator-lab/core/domain/asset";
import type { ContentPiece } from "@creator-lab/core/domain/content";
import { type GenerationProposal, GenerationProposalSchema, type Job } from "@creator-lab/core/domain/job";
import { createProject } from "@creator-lab/core/domain/project";
import { createExecutors } from "@creator-lab/executors";
import { CREDITS_PER_BALANCE_CENT, CREDITS_PER_USD, creditsToUsd, readAllowanceUsd, readCreditBalance } from "@creator-lab/executors/allowance";
import { currentSpendPolicy } from "@creator-lab/executors/spend";
import { defaultRecipes } from "@creator-lab/recipes/defaults";
import { normalizeImage, importImage } from "@/server/media/images";
import { writeAtomic } from "@/server/media/files";
import { resolveMediaPath, sha256 } from "@/server/media/paths";
import { checkVideoTools } from "@/server/media/video";
import { dataDirectory } from "@/server/runtime";
import { DATABASE_FILE, openStore, type Store } from "@/server/store";
import { callTool, createGenerationContext, createToolContext, type ToolContext } from "@/server/tools";
import { candidateRequestId } from "@/server/tools/proposals";
import { averyBible } from "../../../../tests/support/domain-fixtures";
import { BEAT, EXPECTED, PRODUCT_APPEARANCE, STEPS_CAP_CREDITS, STEP_IDS, type StepId, UPSCALE_RESERVE_CREDITS, WARDROBE, oneAdmission, outputProblems, parseStep } from "./f14-plan";

// The repository root (this file is apps/creator/scripts/spike/).
const root = resolve(import.meta.dirname, "../../../..");
const workflowsDir = resolve(root, "packages/recipes/workflows");
const f14Dir = resolve(root, ".data/spike/f14");
const ledgerPath = join(f14Dir, "ledger.json");
const t0 = Date.now();
const log = (...parts: unknown[]) => console.log(`[${Math.round((Date.now() - t0) / 1000)}s]`, ...parts);

const PlannedRunSchema = z.object({ proposal: GenerationProposalSchema, ceilingCredits: z.number(), before: z.number(), startedAt: z.number() });
const LedgerSchema = z.object({
  /** Ceilings of every run admitted, and what the balance says they cost, across invocations. */
  runs: z.record(z.string(), z.object({ ceilingCredits: z.number(), deltaCredits: z.number().nullable() })),
});
type Ledger = z.infer<typeof LedgerSchema>;

/** Loads .env.local into the environment without printing it; never creates it. */
function loadEnvLocal(): boolean {
  const path = resolve(root, ".env.local");
  if (!existsSync(path)) return false;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const match = line.match(/^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || process.env[match[1]]) continue;
    const quoted = match[2].match(/^(["'])(.*)\1$/);
    process.env[match[1]] = quoted ? quoted[2] : match[2];
  }
  return true;
}

function chicagoTime(ms: number): string {
  return new Date(ms).toLocaleString("sv-SE", { timeZone: "America/Chicago", hour12: false }).slice(0, 16);
}

async function balanceCredits(apiKey: string): Promise<number> {
  const { cents } = await readCreditBalance(apiKey);
  return Math.round(cents * CREDITS_PER_BALANCE_CENT * 100) / 100;
}

function readLedger(): Ledger {
  return existsSync(ledgerPath) ? LedgerSchema.parse(JSON.parse(readFileSync(ledgerPath, "utf8"))) : { runs: {} };
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

async function tool<T>(context: ToolContext, name: string, input: unknown): Promise<T> {
  const result = await callTool(context, name, input);
  if (!result.ok) throw new Error(`${name}: ${result.failure.code} ${result.failure.message}`);
  return result.output as T;
}

/** The app's spend policy for this month, read from a copy of its database so the app's own is never opened. */
function appPolicy() {
  const source = dataDirectory();
  const copy = mkdtempSync(join(tmpdir(), "f14-policy-"));
  try {
    for (const suffix of ["", "-wal"]) {
      const file = join(source, `${DATABASE_FILE}${suffix}`);
      if (existsSync(file)) copyFileSync(file, join(copy, `${DATABASE_FILE}${suffix}`));
    }
    const store = openStore(copy);
    try {
      return currentSpendPolicy({ store });
    } finally {
      store.close();
    }
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

/** A published image as this project's reference sheet. `importImage` makes plain images only. */
async function importSheet(store: Store, projectId: string, path: string): Promise<Asset> {
  const bytes = readFileSync(path);
  const { png, width, height } = await normalizeImage(bytes);
  const id = randomUUID();
  const asset = AssetSchema.parse({
    id,
    projectId,
    kind: "sheet",
    mime: "image/png",
    relativePath: `references/${id}.png`,
    width,
    height,
    sha256: sha256(png),
    provenance: { source: "upload", name: basename(path), originalSha256: sha256(bytes) },
    state: { state: "active" },
    revision: 0,
    createdAt: Date.now(),
  });
  await writeAtomic(resolveMediaPath(store.dataDir, asset.relativePath), png);
  return store.assets.insert(asset);
}

/** The Video Studio project with its sheet, product, and one-beat Video; made once per run folder. */
async function setUpVideo(context: ToolContext): Promise<ContentPiece> {
  const { store } = context;
  const existing = store.projects.list().find((project) => project.name === "F14 spike");
  const planned = existing && store.content.listByProject(existing.id).find((piece) => piece.type === "video");
  if (planned) return planned;
  const project = store.projects.create(createProject({ name: "F14 spike", appId: "video-studio" }, randomUUID(), Date.now()));
  const { character } = await tool<{ character: { id: string } }>(context, "save_character_bible", { projectId: project.id, wardrobe: WARDROBE, bible: averyBible() });
  const sheet = await importSheet(store, project.id, resolve(root, "docs/examples/03-reference-sheet.jpg"));
  await tool(context, "approve", { kind: "sheet", projectId: project.id, characterId: character.id, assetId: sheet.id });
  const photo = await importImage(store, { projectId: project.id, name: "04-product.jpg", bytes: readFileSync(resolve(root, "docs/examples/04-product.jpg")) }, { now: Date.now(), newId: randomUUID });
  await tool(context, "save_product", { projectId: project.id, product: { name: "Ridgeline bottle", appearance: PRODUCT_APPEARANCE, allowedClaims: [], imageAssetIds: [photo.id] } });
  const { script } = await tool<{ script: { id: string } }>(context, "save_script", { projectId: project.id, title: "F14 spike", beats: [BEAT] });
  return tool<ContentPiece>(context, "plan_shots", { projectId: project.id, scriptId: script.id });
}

/** The still a later step builds on, approved now: starting that step is the person's yes to it. */
async function approveStill(context: ToolContext, video: ContentPiece): Promise<void> {
  const still = context.store.content.getRequired(video.id).shots[0].still;
  if (still.state === "approved") return;
  const assetId = still.state === "open" ? still.candidateIds[0] : undefined;
  if (!assetId) throw new Error("There is no finished still yet; run STEP=still first.");
  await tool(context, "approve", { kind: "still", contentId: video.id, beatIndex: 1, assetId });
}

async function propose(context: ToolContext, video: ContentPiece, step: StepId): Promise<GenerationProposal> {
  if (step === "still") return tool(context, "compose_still", { contentId: video.id, beatIndex: 1, count: 1 });
  await approveStill(context, video);
  if (step === "clip") return tool(context, "generate_clip", { contentId: video.id, beatIndex: 1 });
  const short =
    context.store.content.listByProject(video.projectId).find((piece) => piece.type === "short") ??
    (await tool<{ content: ContentPiece }>(context, "derive_short", { projectId: video.projectId, sourceContentId: video.id, title: "F14 Short", picks: [{ beatIndex: 1, path: "regenerate" }] })).content;
  return tool(context, "compose_still", { contentId: short.id, beatIndex: 1, count: 1 });
}

/** Refuses a proposal that is not the run B29 asks for, before anything is sent; returns its ceiling in credits. */
function checkProposal(step: StepId, proposal: GenerationProposal): number {
  const expected = EXPECTED[step];
  const usd = proposal.estimate.kind === "quoted" ? proposal.estimate.usd : null;
  if (proposal.recipeId !== expected.recipeId) throw new Error(`${step} would run on ${proposal.recipeId}, not ${expected.recipeId}.`);
  if (proposal.references.length !== expected.references) throw new Error(`${step} has ${proposal.references.length} references, not ${expected.references}.`);
  if (proposal.count !== 1) throw new Error(`${step} proposes ${proposal.count} runs, not one.`);
  if (!usd) throw new Error(`${step} has no price to reserve.`);
  return Math.ceil(usd * CREDITS_PER_USD);
}

type SubmitResult = { outcome: string; message: string | null; assetIds: string[]; job: Job | null };

async function submit(context: ToolContext, proposal: GenerationProposal): Promise<SubmitResult> {
  const { results } = await tool<{ results: SubmitResult[] }>(context, "submit_proposal", { proposal, wait: true, confirmUnquoted: true });
  return results[0];
}

function describe(asset: Asset): string {
  const { video } = asset;
  return `${asset.width}x${asset.height}${video ? `, ${video.frameCount} frames, ${video.durationSeconds.toFixed(2)} s at ${video.frameRate} fps, ${video.hasAudio ? "with sound" : "silent"}` : " still"}`;
}

function problemsOf(step: StepId, asset: Asset): string[] {
  return outputProblems(EXPECTED[step], { width: asset.width, height: asset.height, durationSeconds: asset.video?.durationSeconds, hasAudio: asset.video?.hasAudio });
}

/** Every step proposed on its real recipe and run on the mock, in a throwaway store with the network blocked. */
async function dryRun(): Promise<void> {
  globalThis.fetch = () => Promise.reject(new Error("DRY_RUN blocks the network."));
  const dir = mkdtempSync(join(tmpdir(), "f14-dry-"));
  const store = openStore(dir);
  try {
    const recipes = await defaultRecipes(workflowsDir, { mocks: true });
    // A placeholder key makes the real recipes resolve and price; only mock proposals are submitted.
    const executors = createExecutors({ jobs: store.jobs, mediaRoot: dir, apiKey: "dry-run", workflowsDir, mockVideo: "mp4" });
    const context = createToolContext(store, { executors, recipes: async () => recipes, allowanceUsd: () => 0 });
    const video = await setUpVideo(context);
    let total = 0;
    for (const step of STEP_IDS) {
      const proposal = await propose(context, video, step);
      const ceiling = checkProposal(step, proposal);
      total += ceiling;
      console.log(`\n${step}: ${proposal.recipeId}, ${proposal.aspectRatio}, ${proposal.references.length} reference(s), ceiling ${ceiling} credits\n${proposal.prompt}`);
      const recipeId = step === "clip" ? "mock-image-to-video" : "mock-image-edit";
      const result = await submit(context, { ...proposal, recipeId, backendId: undefined });
      if (result.outcome !== "completed") throw new Error(`the mock ${step} ended ${result.outcome}: ${result.message}`);
    }
    console.log(`\nceilings: ${total} credits for these steps (cap ${STEPS_CAP_CREDITS}), ${UPSCALE_RESERVE_CREDITS} kept for the upscale.`);
    if (total > STEPS_CAP_CREDITS) throw new Error("The plan does not fit the cap.");
    console.log("DRY_RUN=1: nothing was sent and no key was read.");
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function paidStep(step: StepId): Promise<void> {
  if (!loadEnvLocal()) throw new Error("No .env.local. The maintainer sets COMFY_API_KEY and GENERATION_ALLOWANCE_USD there; this script never creates it.");
  if (readAllowanceUsd() <= 0) throw new Error("GENERATION_ALLOWANCE_USD is not above zero in .env.local, so paid runs are off. Only the maintainer sets it.");
  const apiKey = process.env.COMFY_API_KEY?.trim() ?? "";
  if (!apiKey) throw new Error("COMFY_API_KEY is missing from .env.local.");
  if (process.env.COMFY_BASE_URL?.trim()) throw new Error("This spike measures cost from the Comfy Cloud balance; leave COMFY_BASE_URL blank for it.");
  await checkVideoTools();

  const runName = process.env.RUN?.trim() || new Date().toISOString().replace(/[:.]/g, "-");
  if (!/^[\w-]+$/.test(runName)) throw new Error("RUN is the name of a folder under .data/spike/f14/.");
  const runDir = join(f14Dir, runName);
  if (process.env.RUN?.trim() ? !existsSync(runDir) : step !== "still") throw new Error("Set RUN to the folder STEP=still printed.");
  mkdirSync(runDir, { recursive: true });
  log(`RUN=${runName}`);

  const store = openStore(join(runDir, "studio"));
  try {
    const planPath = join(runDir, `${step}-plan.json`);
    const generation = createGenerationContext(store, { workflowsDir });
    const proposing = createToolContext(store, { ...generation, allowanceUsd: () => 0 });
    const video = await setUpVideo(proposing);
    const ledger = readLedger();
    const ledgerKey = `${runName}/${step}`;

    let plan = existsSync(planPath) ? PlannedRunSchema.parse(JSON.parse(readFileSync(planPath, "utf8"))) : undefined;
    if (plan) {
      log(`${step} was already planned; resuming it, nothing new is paid for if it was sent`);
    } else {
      const proposal = await propose(proposing, video, step);
      plan = { proposal, ceilingCredits: checkProposal(step, proposal), before: await balanceCredits(apiKey), startedAt: Date.now() };
    }
    const { proposal, ceilingCredits, before, startedAt } = plan;
    const requestId = candidateRequestId(proposal.id, 0);
    const policy = appPolicy();
    const measured = () => Object.values(ledger.runs).reduce((sum, run) => sum + (run.deltaCredits ?? run.ceilingCredits), 0);
    const monthShare = () => Math.round(((policy.spentUsd + policy.reservedUsd + creditsToUsd(measured())) / policy.effectiveLimitUsd) * 100);
    if (!store.jobs.getByRequest(requestId)) {
      const admitted = Object.entries(ledger.runs).filter(([key]) => key !== ledgerKey).reduce((sum, [, run]) => sum + run.ceilingCredits, 0);
      if (admitted + ceilingCredits > STEPS_CAP_CREDITS) throw new Error(`${step} would cross the session cap: ${admitted} credits of ceilings admitted, ${ceilingCredits} more, cap ${STEPS_CAP_CREDITS}.`);
      const needed = creditsToUsd(measured() + ceilingCredits + UPSCALE_RESERVE_CREDITS);
      if (needed > policy.remainingUsd) throw new Error("The app's spend policy does not leave room for this run and the upscale this month. Nothing was sent.");
      // Saved before sending, so a crash resumes this proposal instead of making another.
      writeJson(planPath, plan);
      ledger.runs[ledgerKey] = { ceilingCredits, deltaCredits: null };
      writeJson(ledgerPath, ledger);
    }
    log(`${step}: ${proposal.recipeId}, ${proposal.aspectRatio}, ceiling ${ceilingCredits} credits, balance before ${before.toFixed(2)}`);

    // The app's remaining budget was checked above; this flat cap holds the session's, and admits one job.
    const allowanceUsd = oneAdmission(creditsToUsd(STEPS_CAP_CREDITS), () => !!store.jobs.getByRequest(requestId));
    const result = await submit(createToolContext(store, { ...generation, allowanceUsd }), proposal);
    const finishedAt = Date.now();
    log(`outcome ${result.outcome}${result.message ? `: ${result.message}` : ""}; waiting for the balance to settle`);
    await new Promise((done) => setTimeout(done, Number(process.env.BALANCE_SETTLE_MS ?? 65_000)));
    const after = await balanceCredits(apiKey);
    const delta = Math.round((before - after) * 100) / 100;
    ledger.runs[ledgerKey] = { ceilingCredits, deltaCredits: delta > 0 ? delta : null };
    writeJson(ledgerPath, ledger);

    const asset = result.assetIds[0] ? store.assets.getRequired(result.assetIds[0]) : undefined;
    const problems = asset ? problemsOf(step, asset) : [`no output (${result.outcome}${result.message ? `: ${result.message}` : ""})`];
    let output = problems.join("; ");
    if (asset) {
      const target = join(runDir, `${step}.${asset.kind === "video" ? "mp4" : "png"}`);
      copyFileSync(resolveMediaPath(store.dataDir, asset.relativePath), target);
      output = `${target.replace(`${root}/`, "")}, ${describe(asset)}${problems.length ? `; ${problems.join("; ")}` : ""}`;
    }
    const total = Math.round(measured() * 100) / 100;
    const inputs = { still: "the published Avery Lane sheet and Ridgeline bottle (docs/examples)", clip: "the still step's 16:9 still", recompose: "the still step's 16:9 still as image 1, then the sheet and the bottle" }[step];
    const row = `| ${chicagoTime(finishedAt)} | spike f14 (${step}) | cloud | ${proposal.recipeId} | ${inputs} | ${problems.length ? "fail" : "pass"}: ${output.replaceAll("|", "/")} | ${before.toFixed(2)} / ${after.toFixed(2)} / ${delta} | ${Math.round((finishedAt - startedAt) / 1000)} s | job ${result.job && "providerRef" in result.job ? result.job.providerRef : "none"}; ceiling ${ceilingCredits} credits; session total ${total} |`;
    writeFileSync(join(runDir, `${step}-row.md`), `${row}\n`);
    console.log(`\n${row}\n`);
    if (delta <= 0) log("the balance has not moved yet; the ledger counts this run at its ceiling until it is read again");
    const share = monthShare();
    log(`session total ${total} credits; about ${share} percent of this month's budget is used`);
    for (const notice of [80, 50]) {
      if (share < notice) continue;
      log(`NOTE: past ${notice} percent of this month's budget.`);
      break;
    }
    if (problems.length) process.exitCode = 2;
  } finally {
    store.close();
  }
}

async function main(): Promise<void> {
  if (process.env.DRY_RUN === "1") return dryRun();
  await paidStep(parseStep(process.env.STEP));
}

main().catch((error) => {
  console.error("FAILED:", error instanceof Error ? error.message : error);
  process.exit(1);
});
