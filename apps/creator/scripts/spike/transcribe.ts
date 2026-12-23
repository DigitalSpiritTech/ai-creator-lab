/**
 * One Fish Audio transcribe-2-pro run for TASKS B32 (item 12), through the app's own tool path: a
 * throwaway studio, the finished ad `docs/examples/07-ridgeline-ad.mp4` imported as an Ad's talking
 * recording and approved, then `transcribe_take` and `submit_proposal` (the gate), then `save_edl`
 * drafting the edit list from the transcript. So the placement on Comfy Cloud, the partner key at
 * submit, the FLAC extraction, the SaveText retrieval, and the transcript asset are the ones the app uses.
 *
 * Usage:
 *   npm run spike:transcribe           offline: the studio, the take, the FLAC the run would upload, the
 *                                      planned graph, and the proposal (made with a placeholder key in the
 *                                      throwaway studio); the network is blocked and no real key is read
 *   PAID=1 npm run spike:transcribe    exactly one paid transcription
 *
 * SCRIPT_LINES names a text file (under .data/spike/ unless absolute) with the ad's spoken lines, one per beat;
 * they become the Ad's script, so the beats are aligned to the words (Fish Audio takes no vocabulary). Without
 * it the script is one placeholder line, the run still checks the transcription, and the alignment is
 * reported as estimated. TAKE overrides the recording (an MP4 with sound).
 *
 * PAID=1 needs COMFY_API_KEY and GENERATION_ALLOWANCE_USD above zero in .env.local, both set by the
 * maintainer; this script never writes either. TRANSCRIBE_CAP_USD (default 0.10) caps the run below the
 * allowance; a ceiling above the cap is not started. The Comfy credit balance is read before the run and
 * BALANCE_SETTLE_MS (default 65 s) after it, and the row for docs/VERIFICATION.md is printed and saved
 * under .data/spike/transcribe/<run>/ with the transcript. Each command is a new studio, so running it
 * again after a crash pays again (at most the cap); check the balance before rerunning.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { copyFile, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";
import { WorkflowGraphSchema, type WorkflowRecipe } from "@creator-lab/core/catalog";
import { type Asset, AssetSchema } from "@creator-lab/core/domain/asset";
import { addTakeCandidates } from "@creator-lab/core/domain/content";
import type { GenerationProposal } from "@creator-lab/core/domain/job";
import { createProject } from "@creator-lab/core/domain/project";
import { wordCount } from "@creator-lab/core/domain/common";
import type { BeatInput } from "@creator-lab/core/domain/script";
import { alignBeats, parseTranscript } from "@creator-lab/core/domain/transcript";
import { CREDITS_PER_BALANCE_CENT, CREDITS_PER_USD, readAllowanceUsd, readCreditBalance } from "@creator-lab/executors/allowance";
import { decodedAudioSeconds, extractAudioFlac } from "@creator-lab/executors/media";
import { planWorkflow, scaleByMinutes } from "@creator-lab/executors/workflow";
import { defaultRecipes } from "@creator-lab/recipes/defaults";
import { FISH_TRANSCRIBE_ID } from "@creator-lab/recipes/transcription";
import { defaultWorkflowsDir } from "@creator-lab/recipes/workflows-dir";
import { resolveMediaPath, sha256 } from "@/server/media/paths";
import { checkVideoTools, verifyVideo } from "@/server/media/video";
import { writeSecrets } from "@/server/secrets";
import { openStore, type Store } from "@/server/store";
import { type ToolContext, callTool, createGenerationContext } from "@/server/tools";

// The repository root (this file is apps/creator/scripts/spike/).
const root = resolve(import.meta.dirname, "../../../..");
const spikeDir = resolve(root, ".data/spike");
const transcribeDir = resolve(spikeDir, "transcribe");
const defaultTake = resolve(root, "docs/examples/07-ridgeline-ad.mp4");
const OFFLINE_KEY = "offline-placeholder-not-a-comfy-key";
const PLACEHOLDER_LINE = "The Ridgeline bottle keeps it cold all day.";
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

async function balanceCredits(apiKey: string): Promise<number> {
  const { cents } = await readCreditBalance(apiKey);
  return Math.round(cents * CREDITS_PER_BALANCE_CENT * 100) / 100;
}

/** The recording as an upload video asset in the spike project. */
async function importTake(store: Store, projectId: string, path: string): Promise<Asset> {
  const bytes = await readFile(path);
  const hash = sha256(bytes);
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

/**
 * The ad's lines as talking beats sharing the recording's length by their words: each beat gets its
 * line's share of the words, rounded up to a tenth of a second, within the script's 1 to 15 s. An
 * equal share squeezed a long line next to a short one under `save_script`'s words-per-second check
 * (B42, twice, nothing spent). When the recording holds every word at the check's brisk pace (three
 * words a second, `maxWords`), every line passes it: a line's share is then at least its words over
 * three. A shorter recording, or a line past 45 words, is still refused by `save_script`.
 */
export function beatsFor(lines: string[], seconds: number): BeatInput[] {
  const words = lines.map((line) => Math.max(1, wordCount(line)));
  const total = words.reduce((sum, count) => sum + count, 0);
  return lines.map((line, index) => ({
    type: "talking",
    purpose: index === 0 ? "hook" : index === lines.length - 1 && lines.length > 1 ? "cta" : "proof",
    spokenLine: line,
    onScreenText: "",
    visual: "Avery talking to the camera with the Ridgeline bottle.",
    setting: "a car interior",
    productVisible: true,
    durationSeconds: shareSeconds((seconds * words[index]) / total),
  }));
}

/**
 * A beat's share in seconds, rounded up to a tenth (so never below the share), within 1 to 15 s.
 * The beats can add up to a little more than the recording (up to a tenth a beat, more where the
 * 1 s floor applies); only the script's words-per-second check reads these lengths.
 */
function shareSeconds(share: number): number {
  const tenths = Math.ceil(Math.round(share * 1e6) / 1e5);
  return Math.min(150, Math.max(10, tenths)) / 10;
}

function readLines(): { lines: string[]; from: string } {
  const name = process.env.SCRIPT_LINES?.trim();
  if (!name) return { lines: [PLACEHOLDER_LINE], from: "one placeholder line (set SCRIPT_LINES to align the ad's beats)" };
  const path = isAbsolute(name) ? name : resolve(spikeDir, name);
  if (!existsSync(path)) throw new Error(`${path} does not exist.`);
  const lines = readFileSync(path, "utf8").split("\n").map((line) => line.trim()).filter(Boolean);
  if (!lines.length) throw new Error(`${path} has no lines.`);
  return { lines, from: basename(path) };
}

async function main(): Promise<void> {
  const paid = process.env.PAID === "1";
  const takeName = process.env.TAKE?.trim();
  const takePath = takeName ? (isAbsolute(takeName) ? takeName : resolve(spikeDir, takeName)) : defaultTake;
  if (!existsSync(takePath)) throw new Error(`${takePath} does not exist.`);
  const capUsd = Number(process.env.TRANSCRIBE_CAP_USD ?? 0.1);
  if (!(capUsd > 0)) throw new Error("TRANSCRIBE_CAP_USD must be above zero.");
  await checkVideoTools();
  const workflowsDir = defaultWorkflowsDir();
  const recipe = (await defaultRecipes(workflowsDir)).find((entry): entry is WorkflowRecipe => entry.id === FISH_TRANSCRIBE_ID && entry.kind === "workflow");
  if (!recipe) throw new Error(`${FISH_TRANSCRIBE_ID} is not in the catalog.`);

  let apiKey = OFFLINE_KEY;
  let cap = capUsd;
  let allowanceUsd = 0;
  if (paid) {
    if (!loadEnvLocal()) throw new Error("No .env.local. The maintainer sets COMFY_API_KEY and GENERATION_ALLOWANCE_USD there; this script never creates it.");
    allowanceUsd = readAllowanceUsd();
    if (allowanceUsd <= 0) throw new Error("GENERATION_ALLOWANCE_USD is not above zero in .env.local, so paid runs are off. Only the maintainer sets it.");
    apiKey = process.env.COMFY_API_KEY?.trim() ?? "";
    if (!apiKey) throw new Error("COMFY_API_KEY is missing from .env.local.");
    if (process.env.COMFY_BASE_URL?.trim()) log(`note: COMFY_BASE_URL is set; Fish runs on Comfy Cloud regardless (a partner node), and the studio's backend list decides that.`);
    cap = Math.min(capUsd, allowanceUsd);
  } else {
    // Offline: nothing leaves the process, and no real key is read or used.
    for (const name of ["COMFY_API_KEY", "COMFY_BASE_URL", "GENERATION_ALLOWANCE_USD"]) delete process.env[name];
    globalThis.fetch = async () => {
      throw new Error("offline: the network is blocked");
    };
  }

  const runDir = resolve(transcribeDir, new Date().toISOString().replace(/[:.]/g, "-"));
  mkdirSync(runDir, { recursive: true });
  const studio = join(runDir, "studio");
  const store = openStore(studio);
  const scratch = await mkdtemp(join(runDir, "scratch-"));
  try {
    // Offline, a placeholder goes in the throwaway studio's Settings, so placement sees a Comfy key. A paid
    // run reads COMFY_API_KEY from the environment, as the app does, and never copies it into the run folder.
    if (!paid) writeSecrets(store.dataDir, { comfyApiKey: OFFLINE_KEY });
    const now = () => Date.now();
    const project = store.projects.create(createProject({ name: "transcription spike" }, randomUUID(), now()));
    const take = await importTake(store, project.id, takePath);
    const seconds = take.video?.durationSeconds ?? 0;
    log(`recording ${basename(takePath)}: ${take.width}x${take.height}, ${seconds.toFixed(2)} s, ${take.video?.hasAudio ? "with sound" : "silent"}`);
    if (!take.video?.hasAudio) throw new Error("The recording has no sound to transcribe.");

    const flac = join(scratch, "recording.flac");
    await extractAudioFlac(resolveMediaPath(store.dataDir, take.relativePath), flac);
    const heard = await decodedAudioSeconds(flac);
    log(`the upload would be mono 44.1 kHz FLAC, ${heard.toFixed(2)} s of sound, ${(readFileSync(flac).length / 1024).toFixed(0)} KiB`);
    const graph = WorkflowGraphSchema.parse(JSON.parse(readFileSync(join(workflowsDir, recipe.file), "utf8")));
    const plan = planWorkflow(recipe, { prompt: "", images: [], audio: flac }, graph, 0);
    log(`graph: ${Object.entries(graph).map(([id, node]) => `${id} ${node.class_type}`).join(", ")}; recording on slot ${plan.audio?.slot}; words from node ${recipe.sidecar.outputNode}, text from node ${recipe.sidecar.textNode}`);
    log(`ceiling ${scaleByMinutes(recipe.ceilingUsd ?? 0, heard)} USD for ${Math.max(1, Math.ceil(heard / 60))} started minute(s); Fish lists 0.8 credits a minute (about 0.30 until January 1, 2027)`);

    const generation = createGenerationContext(store, { workflowsDir });
    const tools: ToolContext = { store, now, newId: randomUUID, generation: { ...generation, allowanceUsd: () => cap } };
    const call = async <T>(name: string, input: unknown): Promise<T> => {
      const result = await callTool(tools, name, input);
      if (!result.ok) throw new Error(`${name}: ${result.failure.code}: ${result.failure.message}`);
      return result.output as T;
    };
    const { lines, from } = readLines();
    const { script } = await call<{ script: { id: string } }>("save_script", { projectId: project.id, title: "Ridgeline ad", beats: beatsFor(lines, seconds) });
    const ad = await call<{ id: string }>("plan_shots", { projectId: project.id, scriptId: script.id });
    store.content.update(addTakeCandidates(store.content.getRequired(ad.id), [take.id], now()));
    await call("approve", { kind: "take", contentId: ad.id, assetId: take.id });
    log(`script: ${lines.length} line(s) from ${from}; the recording is the Ad's approved take`);

    const proposal = await call<GenerationProposal>("transcribe_take", { contentId: ad.id });
    const quoted = proposal.estimate.kind === "quoted" ? proposal.estimate : undefined;
    log(`proposal: ${proposal.recipeId} on ${proposal.backendId ?? "no backend"}, ${quoted ? `ceiling ${quoted.usd} USD (${quoted.credits} credits)` : `estimate ${proposal.estimate.kind}`}${proposal.estimate.note ? `; ${proposal.estimate.note}` : ""}`);
    if (proposal.recipeId !== FISH_TRANSCRIBE_ID || proposal.backendId !== "cloud") throw new Error("transcribe_take did not propose Fish Audio on Comfy Cloud.");
    if (!paid) {
      console.log(`\nNothing was sent and no real key was read (the studio in ${studio.replace(`${root}/`, "")} holds a placeholder). PAID=1 runs exactly one transcription.`);
      return;
    }
    const ceilingUsd = quoted?.usd ?? Number.POSITIVE_INFINITY;
    if (ceilingUsd > cap) throw new Error(`The ceiling (${ceilingUsd} USD) is above the cap (${cap} USD, the lower of TRANSCRIBE_CAP_USD and GENERATION_ALLOWANCE_USD); nothing was sent.`);

    const before = await balanceCredits(apiKey);
    log(`balance before: ${before.toFixed(2)} credits`);
    const started = Date.now();
    const { results } = await call<{ results: { outcome: string; assetIds: string[]; message: string | null; job: { id: string; providerRef: string | null; reservedUsd: number | null } | null }[] }>("submit_proposal", { proposal, wait: true, confirmUnquoted: false });
    const durationMs = Date.now() - started;
    const [result] = results;
    log(`outcome ${result.outcome}${result.message ? `: ${result.message}` : ""}; Comfy job ${result.job?.providerRef ?? "none"}`);
    const settleMs = Number(process.env.BALANCE_SETTLE_MS ?? 65_000);
    log(`waiting ${Math.round(settleMs / 1000)} s for the balance to settle`);
    await new Promise((done) => setTimeout(done, settleMs));
    const after = await balanceCredits(apiKey);
    const delta = Math.round((before - after) * 100) / 100;
    log(`balance after: ${after.toFixed(2)} credits (delta ${delta}); ${Math.round((delta / CREDITS_PER_USD / allowanceUsd) * 1000) / 10} percent of GENERATION_ALLOWANCE_USD`);

    let outcome = result.outcome === "completed" ? "" : `${result.outcome}: ${result.message ?? "no message"}`;
    let checked = "";
    if (result.outcome === "completed") {
      const asset = store.assets.getRequired(result.assetIds[0]);
      const transcript = parseTranscript(JSON.parse(readFileSync(resolveMediaPath(store.dataDir, asset.relativePath), "utf8")));
      await copyFile(resolveMediaPath(store.dataDir, asset.relativePath), join(runDir, "transcript.json"));
      const { spans } = alignBeats(lines.map((spokenLine, index) => ({ index: index + 1, spokenLine })), transcript);
      const placed = spans.filter((span) => !span.estimated).length;
      const draft = await call<{ version: number; estimated: number[] }>("save_edl", { contentId: ad.id });
      log(`transcript: ${transcript.words.length} words over ${transcript.durationSeconds?.toFixed(2) ?? "?"} s, last word ends ${transcript.words.at(-1)?.end ?? "?"} s`);
      log(`alignment: ${placed} of ${lines.length} line(s) placed by their words; save_edl drafted version ${draft.version}, estimated beats [${draft.estimated.join(", ")}]`);
      outcome = `pass: ${join(runDir, "transcript.json").replace(`${root}/`, "")}`;
      checked = `checked: ${transcript.words.length} words with times, ${placed} of ${lines.length} lines aligned by words, save_edl drafted`;
    }
    const minutes = Math.max(1, Math.ceil(heard / 60));
    const perMinute = Math.round((delta / minutes) * 100) / 100;
    const row = `| ${chicagoTime()} | spike transcribe | cloud | ${recipe.id} (FishAudioSpeechToText transcribe-2-pro, partner node) | transcribe_take on the audio of ${basename(takePath)} (${heard.toFixed(1)} s, mono FLAC) | ${outcome.replaceAll("|", "/")} | ${delta} (${before.toFixed(2)} to ${after.toFixed(2)}; ${perMinute} a started minute) | ${Math.round(durationMs / 100) / 10} s | job ${result.job?.id ?? "none"}, Comfy job ${result.job?.providerRef ?? "none"}; ceiling ${quoted?.credits ?? "?"} credits; ${checked} |`;
    writeFileSync(join(runDir, "verification-row.md"), `${row}\n`);
    console.log(`\nRow for docs/VERIFICATION.md (re-read the balance a few minutes later if it was still moving):\n${row}`);
    if (result.outcome !== "completed") process.exitCode = 2;
  } finally {
    store.close();
    await rm(scratch, { recursive: true, force: true });
  }
}

/** Whether this file is the command being run, not a module a test imported for `beatsFor`. */
function isEntry(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(resolve(entry)) === realpathSync(import.meta.filename);
  } catch {
    return false;
  }
}

if (isEntry()) {
  main().catch((error) => {
    console.error("FAILED:", error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
