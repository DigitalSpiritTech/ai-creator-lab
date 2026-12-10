/**
 * One Pruna P-Video Upscale run for TASKS B29 (F14's Shorts upscale path). A horizontal clip is
 * cropped to 9:16 the way `derive_short` crops an upscale pick (`commitCrop`), and the crop goes
 * through the app's run path: `startGeneration` and `runToCompletion`, so the Router executor's
 * queued route, the clip upload, and the retrieval check (length, 9:16, sound) are the ones the app uses.
 *
 * Usage:
 *   SOURCE=clip-16x9.mp4 npm run spike:upscale           offline: crop, probe, price, and check the request
 *                                                        body against the recorded schema; nothing is sent
 *                                                        and no key is read
 *   PAID=1 SOURCE=clip-16x9.mp4 npm run spike:upscale    exactly one paid upscale
 *
 * SOURCE is a horizontal clip (H.264, AAC if it has sound) under .data/spike/ unless absolute; FOCUS_X
 * (0 to 1, default 0.5) centers the crop. Everything lives in its own store, .data/spike/upscale/studio,
 * and the run's request id comes from the crop's hash and the recipe, so running the same command
 * again after a crash resumes that job (its saved Router request id, or its saved body under the same
 * key) instead of paying again, and a finished one prints its row and sends nothing.
 *
 * PAID=1 needs COMFY_API_KEY and GENERATION_ALLOWANCE_USD above zero in .env.local, both set by the
 * maintainer; this script never writes either. UPSCALE_CAP_USD (default 1) caps the run below the
 * allowance; a ceiling above the cap is not started. The Comfy credit balance is read before the run
 * and BALANCE_SETTLE_MS (default 65 s) after it, and the row for docs/VERIFICATION.md is printed and
 * saved under .data/spike/upscale/<run>/ with copies of the crop and the upscale.
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { copyFile, readFile, rename } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";
import { checkAgainstSchema, requestBodySchema, type RouterRecipe } from "@creator-lab/core/catalog";
import { type Asset, AssetSchema } from "@creator-lab/core/domain/asset";
import { createProject } from "@creator-lab/core/domain/project";
import { createExecutors } from "@creator-lab/executors";
import { CREDITS_PER_BALANCE_CENT, CREDITS_PER_USD, readAllowanceUsd, readCreditBalance } from "@creator-lab/executors/allowance";
import { ceilingFor } from "@creator-lab/executors/router";
import { buildRouterBody } from "@creator-lab/executors/router-body";
import { ROUTER_RECIPES } from "@creator-lab/recipes/defaults";
import { reframeBox } from "@/server/assembly/reframe";
import { type RunDeps, runToCompletion, startGeneration } from "@/server/generation/run";
import { commitCrop } from "@/server/media/crop";
import { resolveMediaPath, sha256 } from "@/server/media/paths";
import { checkVideoTools, verifyVideo } from "@/server/media/video";
import { openStore, type Store } from "@/server/store";
import { UPSCALE_PROMPT } from "@/server/tools/shorts";

const RECIPE_ID = "router-pruna-p-video-upscale";
// The repository root (this file is apps/creator/scripts/spike/).
const root = resolve(import.meta.dirname, "../../../..");
const spikeDir = resolve(root, ".data/spike");
const upscaleDir = resolve(spikeDir, "upscale");
const schemaFixture = resolve(root, "tests/fixtures/router/schema-pruna__p-video-upscale.json");
const t0 = Date.now();
const log = (...parts: unknown[]) => console.log(`[${Math.round((Date.now() - t0) / 1000)}s]`, ...parts);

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

function chicagoTime(ms = Date.now()): string {
  return new Date(ms).toLocaleString("sv-SE", { timeZone: "America/Chicago", hour12: false }).slice(0, 16);
}

/** A stable UUID from a text, so the same crop on the same recipe is always the same request. */
function stableId(text: string): string {
  const hex = createHash("sha256").update(text).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

async function balanceCredits(apiKey: string): Promise<number> {
  const { cents } = await readCreditBalance(apiKey);
  return Math.round(cents * CREDITS_PER_BALANCE_CENT * 100) / 100;
}

/** The source clip as an upload asset in the spike project, reused when the same bytes were imported before. */
async function importClip(store: Store, projectId: string, path: string): Promise<Asset> {
  const bytes = await readFile(path);
  const hash = sha256(bytes);
  const existing = store.assets
    .list({ projectId, kind: "video", state: "active" })
    .find((asset) => asset.provenance.source === "upload" && asset.provenance.originalSha256 === hash);
  if (existing) return existing;
  const id = randomUUID();
  const relativePath = `media/${id}.mp4`;
  const posterPath = `media/${id}-poster.png`;
  const target = resolveMediaPath(store.dataDir, relativePath);
  mkdirSync(join(store.dataDir, "media"), { recursive: true });
  await copyFile(path, `${target}.tmp`);
  const probed = await verifyVideo(`${target}.tmp`, resolveMediaPath(store.dataDir, posterPath));
  await rename(`${target}.tmp`, target);
  return store.assets.insert(
    AssetSchema.parse({
      id,
      projectId,
      kind: "video",
      mime: "video/mp4",
      relativePath,
      width: probed.width,
      height: probed.height,
      sha256: hash,
      provenance: { source: "upload", name: basename(path).slice(0, 255), originalSha256: hash },
      state: { state: "active" },
      video: { durationSeconds: probed.durationSeconds, frameRate: probed.frameRate, frameCount: probed.frameCount, hasAudio: probed.hasAudio, posterPath },
      revision: 0,
      createdAt: Date.now(),
    }),
  );
}

function describeClip(asset: Asset): string {
  const video = asset.video;
  return `${asset.width}x${asset.height}, ${video ? `${video.durationSeconds.toFixed(2)} s at ${video.frameRate.toFixed(2)} fps, ${video.hasAudio ? "with sound" : "silent"}` : "no video metadata"}`;
}

async function main(): Promise<void> {
  const paid = process.env.PAID === "1";
  const sourceName = process.env.SOURCE?.trim();
  if (!sourceName) throw new Error("Set SOURCE to a horizontal clip under .data/spike/ (or an absolute path).");
  const source = isAbsolute(sourceName) ? sourceName : resolve(spikeDir, sourceName);
  if (!existsSync(source)) throw new Error(`${source} does not exist.`);
  const focusX = Number(process.env.FOCUS_X ?? 0.5);
  if (!(focusX >= 0 && focusX <= 1)) throw new Error("FOCUS_X must be between 0 and 1.");
  const capUsd = Number(process.env.UPSCALE_CAP_USD ?? 1);
  if (!(capUsd > 0)) throw new Error("UPSCALE_CAP_USD must be above zero.");
  const recipe = ROUTER_RECIPES.find((entry): entry is RouterRecipe => entry.id === RECIPE_ID);
  if (!recipe) throw new Error(`${RECIPE_ID} is not in the catalog.`);
  await checkVideoTools();

  mkdirSync(upscaleDir, { recursive: true });
  const store = openStore(join(upscaleDir, "studio"));
  try {
    const now = Date.now();
    const project = store.projects.list().find((entry) => entry.name === "upscale spike") ?? store.projects.create(createProject({ name: "upscale spike" }, randomUUID(), now));
    const clip = await importClip(store, project.id, source);
    log(`source ${basename(source)}: ${describeClip(clip)}`);
    if (clip.width <= clip.height) throw new Error("SOURCE must be a horizontal clip; the crop takes a 9:16 box out of it.");
    const box = reframeBox(clip.width, clip.height, focusX);
    const crop = await commitCrop(store, clip, focusX, { now, newId: randomUUID });
    log(`crop at focusX ${focusX}: x ${box.x}, ${describeClip(crop)} (${crop.relativePath})`);
    if (crop.width < 480) log(`note: the crop's short side is ${crop.width} px; Pruna documents no smallest input (its examples upscale 320x240), so this run is also the small-crop check.`);

    const input = {
      prompt: UPSCALE_PROMPT,
      images: [],
      video: crop.relativePath,
      aspectRatio: "9:16" as const,
      ...(crop.video ? { durationSeconds: Math.min(60, Math.round(crop.video.durationSeconds * 100) / 100) } : {}),
    };
    const ceilingUsd = ceilingFor(recipe, input) ?? recipe.ceilingUsd ?? 0;
    const ceilingCredits = Math.ceil(ceilingUsd * CREDITS_PER_USD);
    const document = (JSON.parse(readFileSync(schemaFixture, "utf8")) as { document: unknown }).document;
    const placeholder = buildRouterBody(recipe, { ...input, video: resolveMediaPath(store.dataDir, crop.relativePath) }, [], "this beat", { mime: "video/mp4", url: "https://storage.googleapis.com/placeholder/crop.mp4" });
    const problems = checkAgainstSchema(placeholder, requestBodySchema(document)!, document);
    log(`request body ${JSON.stringify(placeholder)} (the URL is a placeholder until the upload) ${problems.length ? `does not fit the recorded schema: ${problems.join(" ")}` : "fits the recorded schema"}`);
    log(`ceiling ${ceilingUsd.toFixed(2)} USD (${ceilingCredits} credits) for ${input.durationSeconds ?? "an unknown"} s; documented price 6.03 credits a second at 1080p, billed in whole seconds`);
    const requestId = stableId(`${crop.sha256}\n${recipe.id}\n${recipe.model}`);
    const existing = store.jobs.getByRequest(requestId);
    if (existing) log(`this crop already has job ${existing.id} (${existing.status}); a paid run resumes it and sends nothing new`);
    if (problems.length) throw new Error("The request body does not fit the schema; fix the recipe before spending.");
    if (!paid) {
      console.log("\nNothing was sent and no key was read. PAID=1 runs exactly one upscale of this crop.");
      return;
    }

    if (!loadEnvLocal()) throw new Error("No .env.local. The maintainer sets COMFY_API_KEY and GENERATION_ALLOWANCE_USD there; this script never creates it.");
    const allowanceUsd = readAllowanceUsd();
    if (allowanceUsd <= 0) throw new Error("GENERATION_ALLOWANCE_USD is not above zero in .env.local, so paid runs are off. Only the maintainer sets it.");
    const apiKey = process.env.COMFY_API_KEY?.trim() ?? "";
    if (!apiKey) throw new Error("COMFY_API_KEY is missing from .env.local.");
    const cap = Math.min(capUsd, allowanceUsd);
    if (ceilingUsd > cap) throw new Error(`The ceiling (${ceilingUsd} USD) is above the cap (${cap} USD, the lower of UPSCALE_CAP_USD and GENERATION_ALLOWANCE_USD); nothing was sent.`);

    const runDir = resolve(upscaleDir, new Date().toISOString().replace(/[:.]/g, "-"));
    mkdirSync(runDir, { recursive: true });
    const before = await balanceCredits(apiKey);
    log(`balance before: ${before.toFixed(2)} credits`);
    const deps: RunDeps = {
      store,
      executors: createExecutors({ jobs: store.jobs, mediaRoot: store.dataDir, apiKey, schemaFor: async () => document }),
      allowanceUsd: () => cap,
    };
    const started = Date.now();
    const start = await startGeneration(
      deps,
      {
        requestId,
        projectId: project.id,
        recipe,
        input,
        inputs: [{ role: "video", assetId: crop.id, sha256: crop.sha256 }],
        target: { kind: "loose" },
      },
      { confirmUnquoted: true },
    );
    if (start.kind === "blocked" || start.kind === "failed" || start.kind === "needs_confirmation") {
      throw new Error(`Not started: ${start.kind === "needs_confirmation" ? start.reason : start.error.message}`);
    }
    log(`job ${start.job.id} ${start.kind === "existing" ? "resumed" : "submitted"} (reserved ${start.job.reservedUsd ?? 0} USD)`);
    const outcome = await runToCompletion(deps, start.job.id, { timeoutMs: 30 * 60_000 });
    const durationMs = Date.now() - started;
    const job = store.jobs.getRequired(start.job.id);
    log(`outcome ${outcome.kind}${outcome.kind === "failed" ? `: ${outcome.error.message}` : ""}; Router request ${job.providerRef ?? "none"}`);
    const settleMs = Number(process.env.BALANCE_SETTLE_MS ?? 65_000);
    log(`waiting ${Math.round(settleMs / 1000)} s for the balance to settle`);
    await new Promise((done) => setTimeout(done, settleMs));
    const after = await balanceCredits(apiKey);
    const delta = Math.round((before - after) * 100) / 100;
    log(`balance after: ${after.toFixed(2)} credits (delta ${delta}); that is ${Math.round(((delta / CREDITS_PER_USD) / allowanceUsd) * 1000) / 10} percent of GENERATION_ALLOWANCE_USD`);

    let result = outcome.kind === "waiting" ? `still ${outcome.job.status} after 30 min; run the same command again to resume` : outcome.kind === "failed" ? `failed: ${outcome.error.message}` : "";
    if (outcome.kind === "completed") {
      const output = outcome.assets[0];
      await copyFile(resolveMediaPath(store.dataDir, crop.relativePath), join(runDir, "crop.mp4"));
      await copyFile(resolveMediaPath(store.dataDir, output.relativePath), join(runDir, "upscaled.mp4"));
      result = `${output.relativePath} (copied to ${join(runDir, "upscaled.mp4").replace(`${root}/`, "")}), ${describeClip(output)}`;
    }
    const credits = job.creditsUsed === null ? "Router reported no credits figure; the ledger settled it at the reservation" : `Router reported ${job.creditsUsed} credits`;
    const row = `| ${chicagoTime()} | spike upscale | router | ${recipe.id} (${recipe.model}, queued) | ${basename(source)} ${clip.width}x${clip.height} cropped at focusX ${focusX} to ${describeClip(crop)} | ${result.replaceAll("|", "/")} | ${delta} (${before.toFixed(0)} to ${after.toFixed(0)}) | ${Math.round(durationMs / 1000)} s | job ${job.id}, request ${job.providerRef ?? "none"}; ceiling ${ceilingCredits} credits; ${credits} |`;
    writeFileSync(join(runDir, "verification-row.md"), `${row}\n`);
    console.log(`\nRow for docs/VERIFICATION.md (re-read the balance a few minutes later if it was still moving):\n${row}`);
    if (outcome.kind !== "completed") process.exitCode = 2;
  } finally {
    store.close();
  }
}

main().catch((error) => {
  console.error("FAILED:", error instanceof Error ? error.message : error);
  process.exit(1);
});
