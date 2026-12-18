/**
 * The model comparison (`./compare`, `npm run spike:compare`, B32): the dry run and the paid run,
 * with every outside effect passed in (`CompareDeps`): the Router and Cloud clients, the balance,
 * the generation context for images, the configuration values, and the output folder. `./compare`
 * wires the real ones; the end-to-end test wires fakes. Configuration is read only from
 * `deps.env`, and no value in it can swap a dependency or skip a check. See `./compare` for usage.
 * @packageDocumentation
 */
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { ComfyError, IdempotencyKeyReuse, type RunResult } from "@comfyorg/sdk";
import { RouterRecipeSchema, checkAgainstSchema, requestBodySchema, type Recipe, type RouterRecipe } from "@creator-lab/core/catalog";
import { type Asset, AssetSchema } from "@creator-lab/core/domain/asset";
import type { BeatInput } from "@creator-lab/core/domain/script";
import type { ContentPiece } from "@creator-lab/core/domain/content";
import { type GenerationProposal, GenerationProposalSchema, type Job } from "@creator-lab/core/domain/job";
import { createProject } from "@creator-lab/core/domain/project";
import { parseTranscript } from "@creator-lab/core/domain/transcript";
import { createExecutors } from "@creator-lab/executors";
import { readAllowanceUsd } from "@creator-lab/executors/allowance";
import { ffmpegPath, probeAudio } from "@creator-lab/executors/media";
import { childEnv } from "@creator-lab/executors/process";
import { buildRouterBody, prepareImages } from "@creator-lab/executors/router-body";
import type { SpendPolicy } from "@creator-lab/core/domain/spend";
import { currentSpendPolicy } from "@creator-lab/executors/spend";
import { defaultRecipes } from "@creator-lab/recipes/defaults";
import { importImage, normalizeImage } from "@/server/media/images";
import { writeAtomic } from "@/server/media/files";
import { resolveMediaPath, sha256 } from "@/server/media/paths";
import { DATABASE_FILE, openStore, type Store } from "@/server/store";
import { callTool, createToolContext, type GenerationContext, type ToolContext } from "@/server/tools";
import { candidateRequestId } from "@/server/tools/proposals";
import { averyBible } from "../../../../tests/support/domain-fixtures";
import { LOAD_NODE, STT_TEXT_NODE, STT_WORDS_NODE, graphProblems, sttGraph, ttsBody, type ApiGraph } from "./compare-audio";
import {
  CREDITS_PER_USD,
  type CallRecord,
  IMAGE_RECIPES,
  type Ledger,
  LedgerSchema,
  type MonthPolicy,
  PROVIDER_NAMES,
  type PlannedCall,
  SCRIPT_TEXT,
  STT_INPUTS,
  type StepId,
  VOICES,
  type VoiceProvider,
  budgetDecision,
  confirmDecision,
  SESSION_CAP_CREDITS,
  STEP_IDS,
  SPIKE_OUTPUT_LIMITS,
  selectCalls,
  sessionCapDecision,
  admitted,
  admittedCredits,
  repeatDecision,
  type RunLedger,
  environmentRefusal,
  ledgerCredits,
  monthShare,
  nextAction,
  planCalls,
  planTable,
  planTotals,
  shareNotes,
  utcMonthStart,
  wordErrors,
  wrapProviderWords,
} from "./compare-plan";
import { type ReportData, type ReportImage, type ReportTranscript, type ReportVoice, renderReport } from "./compare-report";

const execute = promisify(execFile);
// The repository root (this file is apps/creator/scripts/spike/); outputs stay in this checkout.
const root = resolve(import.meta.dirname, "../../../..");
const workflowsDir = resolve(root, "packages/recipes/workflows");
const fixturesDir = resolve(root, "tests/fixtures/router");
const AD_VIDEO = resolve(root, "docs/examples/07-ridgeline-ad.mp4");
export const REPOSITORY_ROOT = root;
export const WORKFLOWS_DIR = workflowsDir;
const t0 = Date.now();
const log = (...parts: unknown[]) => console.log(`[${Math.round((Date.now() - t0) / 1000)}s]`, ...parts);

/** The slice of `comfy.models` the speech calls use. */
export interface RouterPort {
  run(model: string, input: Record<string, unknown>, options: { idempotencyKey: string; retry: false; timeoutMs: number }): Promise<RunResult>;
}

export interface CloudOutputPort {
  readonly nodeId: string;
  readonly name: string;
  readonly type: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  toBytes(): Promise<Uint8Array>;
  toFile(path: string): Promise<string>;
}

export interface CloudJobPort {
  readonly id: string;
  readonly status: string;
  readonly error: unknown;
  readonly metrics: unknown;
  readonly outputs: readonly CloudOutputPort[];
  wait(timeoutMs?: number): Promise<unknown>;
  getOutputs(nodeId: string): CloudOutputPort[];
}

/** The slice of the SDK's `Comfy` class the transcription calls use. */
export interface CloudClientPort {
  workflows: { fromJson(graph: ApiGraph): { setInput(nodeId: string, field: string, value: unknown): void } };
  assets: { fromFile(path: string): unknown };
  submit(workflow: { setInput(nodeId: string, field: string, value: unknown): void }, options: { idempotencyKey: string; apiKey: string }): Promise<CloudJobPort>;
  jobs: { get(jobId: string): Promise<CloudJobPort> };
}

export interface CompareDeps {
  /** `.data/spike/compare` under the repository root in real use. */
  outDir: string;
  /** Configuration (`process.env` after .env.local in real use). */
  env: Record<string, string | undefined>;
  /** The app's data folder when APP_DATA_DIR is unset. */
  defaultDataDir: () => string;
  router: (apiKey: string) => RouterPort;
  cloud: (apiKey: string) => CloudClientPort;
  /** The Comfy credit balance in credits, or null when it cannot be read. */
  balance: (apiKey: string) => Promise<number | null>;
  /** The generation context the image calls run through (tools, gate, executors). */
  generation: (store: Store) => GenerationContext;
  sleep: (ms: number) => Promise<unknown>;
}

const PRODUCT_APPEARANCE = "a matte dark green insulated steel bottle with a brushed steel cap";
const WARDROBE = "Olive utility jacket over a white tee";
const BEAT: BeatInput = {
  type: "talking",
  purpose: "hook",
  spokenLine: "Honestly, it was still cold when I got home.",
  visual: "Avery Lane at a bright kitchen counter holding the Ridgeline bottle up to the camera, mid-sentence, natural window light",
  setting: "a bright kitchen with a light wooden counter by a window",
  productVisible: true,
  durationSeconds: 5,
};
/**
 * The same beat for the text-to-image project, with the persona's look in the visual: the still
 * renderers describe the person only from a sheet or a face, and that project has neither.
 */
const BEAT_T2I: BeatInput = {
  ...BEAT,
  visual: `${averyBible().visualCore.replace(/\.$/, "")}, in an ${WARDROBE.toLowerCase()}, at a bright kitchen counter holding the Ridgeline bottle up to the camera, mid-sentence, natural window light`,
};

// ---------------------------------------------------------------------------------------------
// Shared setup: the two projects the image calls compose stills in.

async function tool<T>(context: ToolContext, name: string, input: unknown): Promise<T> {
  const result = await callTool(context, name, input);
  if (!result.ok) throw new Error(`${name}: ${result.failure.code} ${result.failure.message}`);
  return result.output as T;
}

/** A published image as a project's reference sheet. `importImage` makes plain images only. */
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

/**
 * One Ad (9:16) with the persona's bible and the product. "from text" has no sheet and no product
 * photo, so `compose_still` proposes text to image from the bible and the product's appearance;
 * "edit" has the published sheet and product photo, so it proposes a two-reference edit.
 */
async function setUpAd(context: ToolContext, kind: "t2i" | "edit"): Promise<ContentPiece> {
  const { store } = context;
  const name = kind === "t2i" ? "Compare from text" : "Compare edit";
  const existing = store.projects.list().find((project) => project.name === name);
  const planned = existing && store.content.listByProject(existing.id).find((piece) => piece.type === "ad");
  if (planned) return planned;
  const project = store.projects.create(createProject({ name, appId: "ugc-creator" }, randomUUID(), Date.now()));
  const { character } = await tool<{ character: { id: string } }>(context, "save_character_bible", { projectId: project.id, wardrobe: WARDROBE, bible: averyBible() });
  const imageAssetIds: string[] = [];
  if (kind === "edit") {
    const sheet = await importSheet(store, project.id, resolve(root, "docs/examples/03-reference-sheet.jpg"));
    await tool(context, "approve", { kind: "sheet", projectId: project.id, characterId: character.id, assetId: sheet.id });
    const photo = await importImage(store, { projectId: project.id, name: "04-product.jpg", bytes: readFileSync(resolve(root, "docs/examples/04-product.jpg")) }, { now: Date.now(), newId: randomUUID });
    imageAssetIds.push(photo.id);
  }
  await tool(context, "save_product", { projectId: project.id, product: { name: "Ridgeline bottle", appearance: PRODUCT_APPEARANCE, allowedClaims: [], imageAssetIds } });
  const { script } = await tool<{ script: { id: string } }>(context, "save_script", { projectId: project.id, title: name, beats: [kind === "t2i" ? BEAT_T2I : BEAT] });
  return tool<ContentPiece>(context, "plan_shots", { projectId: project.id, scriptId: script.id });
}

function imageGroup(recipeId: string): "t2i" | "edit" {
  return (IMAGE_RECIPES.image_edit as readonly string[]).includes(recipeId) ? "edit" : "t2i";
}

async function proposeImage(context: ToolContext, pieces: Record<"t2i" | "edit", ContentPiece>, recipeId: string): Promise<GenerationProposal> {
  return tool<GenerationProposal>(context, "compose_still", { contentId: pieces[imageGroup(recipeId)].id, beatIndex: 1, recipeId, count: 1 });
}

/** Refuses a proposal that is not the comparison's run; returns what it reserves in USD. */
function checkImageProposal(recipeId: string, proposal: GenerationProposal, recipe: Recipe | undefined): number {
  const references = imageGroup(recipeId) === "edit" ? 2 : 0;
  if (proposal.recipeId !== recipeId) throw new Error(`${recipeId}: the proposal runs ${proposal.recipeId}.`);
  if (proposal.aspectRatio !== "9:16") throw new Error(`${recipeId}: the proposal is ${proposal.aspectRatio}, not 9:16.`);
  if (proposal.references.length !== references) throw new Error(`${recipeId}: ${proposal.references.length} references, not ${references}.`);
  if (proposal.count !== 1) throw new Error(`${recipeId}: ${proposal.count} runs, not one.`);
  const estimate = proposal.estimate;
  if (estimate.kind === "rejected") throw new Error(`${recipeId}: ${estimate.note}`);
  // A quote, or for an unquoted run the ceiling the proposal reserves.
  const usd = estimate.kind === "free" ? 0 : (estimate.usd ?? recipe?.ceilingUsd);
  if (usd === undefined || usd === null) throw new Error(`${recipeId}: no price or ceiling to reserve.`);
  return usd;
}

function schemaFixture(model: string): unknown | undefined {
  const [provider, name] = model.split("/");
  const path = join(fixturesDir, `schema-${provider}__${name}.json`);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")).document : undefined;
}

/** Problems of a Router body against the model's published schema saved under tests/fixtures/router. */
function bodyProblems(model: string, body: unknown): string[] {
  const document = schemaFixture(model);
  if (!document) return [`no saved schema for ${model}`];
  const schema = requestBodySchema(document);
  return schema ? checkAgainstSchema(body, schema, document) : [`the saved schema for ${model} has no request body`];
}

/** The native body an image proposal sends, built offline from its references, and its schema problems. */
async function imageBodyProblems(store: Store, proposal: GenerationProposal, recipe: Recipe | undefined): Promise<string[]> {
  if (!recipe || recipe.kind !== "router") return [];
  const paths = proposal.references.map((reference) => resolveMediaPath(store.dataDir, store.assets.getRequired(reference.assetId).relativePath));
  const images = await prepareImages(paths, recipe);
  const body = buildRouterBody(recipe, { prompt: proposal.prompt, images: paths, aspectRatio: proposal.aspectRatio ?? undefined }, images);
  return bodyProblems(recipe.model, body).map((problem) => `${recipe.id}: ${problem}`);
}

/** The ad's soundtrack as mono FLAC, and its length. Local and free. */
async function extractAdAudio(target: string): Promise<number> {
  mkdirSync(resolve(target, ".."), { recursive: true });
  await execute(ffmpegPath(), ["-nostdin", "-v", "error", "-y", "-i", AD_VIDEO, "-vn", "-ac", "1", "-ar", "44100", "-c:a", "flac", target], { env: childEnv(), timeout: 120_000 });
  return (await probeAudio(target)).durationSeconds;
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(resolve(path, ".."), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function chicagoTime(ms: number): string {
  return new Date(ms).toLocaleString("sv-SE", { timeZone: "America/Chicago", hour12: false }).slice(0, 16);
}

// ---------------------------------------------------------------------------------------------
// Dry run.

/** A labeled placeholder still for the sample report. */
async function placeholderImage(path: string, label: string): Promise<void> {
  const safe = label.replace(/[<>&"']/g, "");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="432" height="768"><rect width="100%" height="100%" fill="#d9d4c7"/><text x="50%" y="45%" font-family="sans-serif" font-size="34" font-weight="700" text-anchor="middle" fill="#7a2e00">PLACEHOLDER</text><text x="50%" y="52%" font-family="sans-serif" font-size="18" text-anchor="middle" fill="#333">${safe}</text><text x="50%" y="57%" font-family="sans-serif" font-size="16" text-anchor="middle" fill="#555">not a model output</text></svg>`;
  mkdirSync(resolve(path, ".."), { recursive: true });
  await sharp(Buffer.from(svg)).png().toFile(path);
}

/** A silent mono WAV, so the sample report's players and word highlighting can be tried. */
function silentWav(path: string, seconds: number): void {
  const rate = 8000;
  const samples = Math.round(seconds * rate);
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write("RIFF", 0, "latin1");
  buffer.writeUInt32LE(36 + samples * 2, 4);
  buffer.write("WAVEfmt ", 8, "latin1");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, "latin1");
  buffer.writeUInt32LE(samples * 2, 40);
  mkdirSync(resolve(path, ".."), { recursive: true });
  writeFileSync(path, buffer);
}

/** Evenly spaced word times over a recording, clearly not a transcript. */
function placeholderWords(text: string, seconds: number): { text: string; start: number; end: number }[] {
  const words = text.split(/\s+/).filter(Boolean);
  const step = seconds / words.length;
  return words.map((word, index) => ({ text: word, start: Math.round(index * step * 100) / 100, end: Math.round((index + 0.9) * step * 100) / 100 }));
}

export async function dryRun(steps: StepId[], deps: Pick<CompareDeps, "outDir" | "env">): Promise<void> {
  globalThis.fetch = () => Promise.reject(new Error("The dry run blocks the network."));
  const runDir = join(deps.outDir, "dry-run");
  rmSync(runDir, { recursive: true, force: true });
  mkdirSync(runDir, { recursive: true });
  const problems: string[] = [];
  const ceilings = new Map<string, number>();
  const prompts = new Map<string, string>();
  if (steps.includes("images")) {
    const dir = mkdtempSync(join(tmpdir(), "compare-dry-"));
    const store = openStore(dir);
    try {
      const recipes = await defaultRecipes(workflowsDir, { mocks: false });
      // A placeholder key makes the real recipes resolve and price; nothing is submitted.
      const executors = createExecutors({ jobs: store.jobs, mediaRoot: dir, apiKey: "dry-run", workflowsDir });
      const context = createToolContext(store, { executors, recipes: async () => recipes, allowanceUsd: () => 0 });
      const pieces = { t2i: await setUpAd(context, "t2i"), edit: await setUpAd(context, "edit") };
      for (const recipeId of [...IMAGE_RECIPES.text_to_image, ...IMAGE_RECIPES.image_edit]) {
        const recipe = recipes.find((entry) => entry.id === recipeId);
        try {
          const proposal = await proposeImage(context, pieces, recipeId);
          ceilings.set(recipeId, checkImageProposal(recipeId, proposal, recipe));
          prompts.set(recipeId, proposal.prompt);
          problems.push(...(await imageBodyProblems(store, proposal, recipe)));
        } catch (error) {
          problems.push(error instanceof Error ? error.message : String(error));
          ceilings.set(recipeId, recipe?.ceilingUsd ?? 0);
        }
      }
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }
  let adSeconds = 18;
  if (steps.includes("voices")) {
    try {
      adSeconds = await extractAdAudio(join(runDir, "inputs", "ad.flac"));
    } catch (error) {
      problems.push(`the ad's audio could not be extracted locally: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (steps.includes("voices")) {
    for (const voice of VOICES) {
      const { model, body } = ttsBody(voice, SCRIPT_TEXT);
      problems.push(...bodyProblems(model, body).map((problem) => `${model} ${voice.name}: ${problem}`));
    }
    for (const provider of ["fish", "elevenlabs"] as const) problems.push(...graphProblems(sttGraph(provider, "dry")).map((problem) => `stt ${provider}: ${problem}`));
  }
  const calls = selectCalls(planCalls({ steps, imageCeilingUsd: (id) => ceilings.get(id) ?? 0, adSeconds }), deps.env.ONLY);
  console.log(`\nSteps: ${steps.join(", ")}. The ad's audio is ${adSeconds.toFixed(2)} s.\n`);
  console.log(planTable(calls));
  const cap = sessionCapDecision(admittedCredits(allLedgers(deps.outDir)), planTotals(calls).total);
  console.log(cap.ok ? `\nWithin the session cap of ${SESSION_CAP_CREDITS} credits.` : `\nSESSION CAP: ${cap.reason.replace("Nothing was sent. ", "The paid run would refuse this plan. ")}`);
  if (prompts.size) {
    console.log("\nPrompts as each model would receive them:");
    for (const [recipeId, prompt] of prompts) console.log(`\n${recipeId}:\n${prompt}`);
  }
  const report = await placeholderReport(runDir, steps, calls, prompts);
  writeFileSync(join(runDir, "index.html"), renderReport(report));
  writeFileSync(join(runDir, "plan.md"), `${planTable(calls)}\n`);
  console.log(`\nPlaceholder report: ${join(runDir, "index.html")}`);
  if (problems.length) {
    console.log(`\nProblems:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
    process.exitCode = 2;
  }
  console.log("\nDry run: nothing was sent and no key was read.");
}

async function placeholderReport(runDir: string, steps: StepId[], calls: PlannedCall[], prompts: Map<string, string>): Promise<ReportData> {
  const seconds = 14;
  silentWav(join(runDir, "placeholder", "silence.wav"), seconds);
  const audio = "placeholder/silence.wav";
  const ceiling = (id: string) => ({ credits: calls.find((call) => call.id === id)?.ceilingCredits ?? null, kind: "ceiling" as const });
  const images: ReportImage[] = [];
  for (const call of calls.filter((entry) => entry.step === "images")) {
    const path = `placeholder/${call.id}.png`;
    await placeholderImage(join(runDir, path), call.model);
    images.push({ callId: call.id, group: imageGroup(call.model), recipeId: call.model, model: call.model, path, width: 432, height: 768, status: "placeholder", wallSeconds: null, cost: ceiling(call.id) });
  }
  const voices: ReportVoice[] = steps.includes("voices")
    ? VOICES.map((voice) => ({ callId: `tts-${voice.provider}-${voice.gender}`, provider: PROVIDER_NAMES[voice.provider], voiceName: voice.name, gender: voice.gender, model: ttsBody(voice, SCRIPT_TEXT).model, audio, durationSeconds: seconds, status: "placeholder", wallSeconds: null, cost: ceiling(`tts-${voice.provider}-${voice.gender}`) }))
    : [];
  const transcripts: ReportTranscript[] = [];
  if (steps.includes("voices")) {
    for (const stt of ["fish", "elevenlabs"] as const) {
      for (const input of STT_INPUTS) {
        const id = `stt-${stt}-${input.id}`;
        // The second model's sample drops a word, so the placeholder shows how errors are counted.
        const text = input.id === "ad" ? "Placeholder words for the ad recording." : stt === "fish" ? SCRIPT_TEXT : SCRIPT_TEXT.replace("honestly, ", "");
        transcripts.push({
          callId: id,
          sttProvider: PROVIDER_NAMES[stt],
          sttModel: stt === "fish" ? "transcribe-2-pro" : "scribe_v2",
          ...transcriptInput(input.id),
          audio,
          text,
          words: placeholderWords(text, seconds),
          reference: input.id === "ad" ? null : SCRIPT_TEXT,
          errors: input.id === "ad" ? null : wordErrors(SCRIPT_TEXT, text),
          rawPath: null,
          status: "placeholder",
          wallSeconds: null,
          cost: ceiling(id),
        });
      }
    }
  }
  return {
    run: "dry-run",
    generatedAt: new Date().toISOString(),
    placeholder: true,
    script: SCRIPT_TEXT,
    imagePrompt: imagePromptNote(prompts),
    images,
    voices,
    transcripts,
    balance: null,
    notes: [`Ceilings in all: ${planTotals(calls).total} credits.`],
  };
}

function imagePromptNote(prompts: Map<string, string>): string {
  return `From text: ${BEAT_T2I.visual}. Edit: ${BEAT.visual}, with the sheet and the product photo. Setting: ${BEAT.setting}. Each model receives the beat rendered in its own prompt style (${prompts.size} prompts).`;
}

function transcriptInput(id: (typeof STT_INPUTS)[number]["id"]): Pick<ReportTranscript, "inputLabel" | "inputProvider"> {
  if (id === "fish-female") return { inputProvider: PROVIDER_NAMES.fish, inputLabel: "female read of the script" };
  if (id === "elevenlabs-female") return { inputProvider: PROVIDER_NAMES.elevenlabs, inputLabel: "female read of the script" };
  return { inputProvider: null, inputLabel: "the audio of docs/examples/07-ridgeline-ad.mp4 (the invented persona's synthetic speech)" };
}

// ---------------------------------------------------------------------------------------------
// Paid run.

/** The app's spend policy for this month, from a copy of its database; the app's own file is never opened. */
function appPolicy(appDataDir: string, env: Record<string, string | undefined>): SpendPolicy {
  const copy = mkdtempSync(join(tmpdir(), "compare-policy-"));
  try {
    for (const suffix of ["", "-wal", "-shm"]) {
      const file = join(appDataDir, `${DATABASE_FILE}${suffix}`);
      if (existsSync(file)) copyFileSync(file, join(copy, `${DATABASE_FILE}${suffix}`));
    }
    const store = openStore(copy);
    try {
      const policy = currentSpendPolicy({ store, operatorCeilingUsd: () => readAllowanceUsd(env) });
      return policy;
    } finally {
      store.close();
    }
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

/** This spike's calls this month across every run folder, measured where known, else at their ceilings. */
/** Every run folder's ledger in this checkout, the dry run's folder aside (it has none). */
function allLedgers(outDir: string): RunLedger[] {
  if (!existsSync(outDir)) return [];
  return readdirSync(outDir)
    .filter((entry) => existsSync(join(outDir, entry, "ledger.json")))
    .map((folder) => ({ folder, ledger: LedgerSchema.parse(JSON.parse(readFileSync(join(outDir, folder, "ledger.json"), "utf8"))) }));
}

function spikeCreditsThisMonth(outDir: string, now: number): number {
  if (!existsSync(outDir)) return 0;
  let total = 0;
  for (const entry of readdirSync(outDir)) {
    const path = join(outDir, entry, "ledger.json");
    if (!existsSync(path)) continue;
    total += ledgerCredits(LedgerSchema.parse(JSON.parse(readFileSync(path, "utf8"))), utcMonthStart(now));
  }
  return Math.round(total * 100) / 100;
}

class Run {
  readonly ledgerPath: string;
  ledger: Ledger;

  constructor(
    readonly name: string,
    readonly dir: string,
  ) {
    this.ledgerPath = join(dir, "ledger.json");
    this.ledger = existsSync(this.ledgerPath) ? LedgerSchema.parse(JSON.parse(readFileSync(this.ledgerPath, "utf8"))) : { run: name, calls: {}, balance: { before: null, after: null }, invocations: [] };
  }

  /** Writes the ledger now; every state change is saved before the next request leaves. */
  save(record?: CallRecord): void {
    if (record) this.ledger.calls[record.id] = record;
    writeJson(this.ledgerPath, this.ledger);
  }

  key(call: PlannedCall): string {
    return `compare-${this.name}-${call.id}`;
  }

  intent(call: PlannedCall, extra: Partial<CallRecord> = {}): CallRecord {
    const existing = this.ledger.calls[call.id];
    const record: CallRecord = {
      id: call.id,
      step: call.step,
      target: call.target,
      model: call.model,
      ceilingCredits: call.ceilingCredits,
      status: "submitting",
      idempotencyKey: existing?.idempotencyKey ?? this.key(call),
      providerRef: existing?.providerRef ?? null,
      creditsUsed: null,
      startedAt: existing?.startedAt ?? Date.now(),
      finishedAt: null,
      outputs: [],
      message: null,
      sent: true,
      ...extra,
    };
    this.save(record);
    return record;
  }

  /** Records a call that was not sent (stopped at the budget, or its input is missing); a later invocation may run it. */
  skip(call: PlannedCall, message: string): void {
    const existing = this.ledger.calls[call.id];
    this.save({
      id: call.id,
      step: call.step,
      target: call.target,
      model: call.model,
      ceilingCredits: call.ceilingCredits,
      status: "skipped",
      idempotencyKey: existing?.idempotencyKey ?? this.key(call),
      providerRef: null,
      creditsUsed: null,
      startedAt: Date.now(),
      finishedAt: Date.now(),
      outputs: [],
      message,
      sent: false,
    });
  }

  finish(record: CallRecord, patch: Partial<CallRecord>): CallRecord {
    const next = { ...record, finishedAt: Date.now(), ...patch };
    this.save(next);
    return next;
  }
}

/** Whether a Router or Cloud error means the request was refused before anything was charged. */
function refusedBeforeCharge(error: unknown): boolean {
  if (error instanceof IdempotencyKeyReuse) return false;
  return error instanceof ComfyError && error.httpStatus !== undefined && error.httpStatus >= 400 && error.httpStatus < 500 && error.httpStatus !== 408;
}

function describeError(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300);
}

function extensionFor(contentType: string, fallback: string): string {
  if (/mpeg|mp3/.test(contentType)) return ".mp3";
  if (/wav/.test(contentType)) return ".wav";
  if (/flac/.test(contentType)) return ".flac";
  if (/ogg|opus/.test(contentType)) return ".ogg";
  if (/json/.test(contentType)) return ".json";
  if (/text/.test(contentType)) return ".txt";
  return fallback;
}

async function runRouterTts(run: Run, call: PlannedCall, router: RouterPort): Promise<void> {
  const voice = VOICES.find((entry) => `tts-${entry.provider}-${entry.gender}` === call.id)!;
  const { model, body } = ttsBody(voice, SCRIPT_TEXT);
  const problems = bodyProblems(model, body);
  if (problems.length) {
    run.finish(run.intent(call), { status: "failed", sent: false, message: `not sent: ${problems.join(" ")}` });
    return;
  }
  // The folder exists before anything is sent, so a local write can never lose a paid answer.
  mkdirSync(join(run.dir, "voices"), { recursive: true });
  let record = run.intent(call);
  const started = Date.now();
  let result: RunResult;
  try {
    // No SDK retry: a lost answer stays uncertain and is resent only when the maintainer names it.
    result = await router.run(model, body, { idempotencyKey: record.idempotencyKey, retry: false, timeoutMs: 300_000 });
  } catch (error) {
    if (error instanceof IdempotencyKeyReuse) {
      // Router refused the saved key (used before with a different body); whether the first request ran is not known.
      run.save({ ...record, message: "uncertain: Router refused the saved idempotency key; check the Comfy usage page before sending this call again" });
    } else if (refusedBeforeCharge(error)) run.finish(record, { status: "failed", creditsUsed: 0, message: `refused: ${describeError(error)}` });
    else run.save({ ...record, message: `uncertain: ${describeError(error)}` });
    return;
  }
  // The answer is recorded before any disk write: from here on the call is known to have run.
  record = { ...record, status: "submitted", providerRef: result.requestId, creditsUsed: result.creditsUsed ? Number(result.creditsUsed) : null };
  run.save(record);
  if (result.kind !== "binary") {
    run.finish(record, { status: "failed", message: `Router answered JSON, not audio: ${JSON.stringify(result.data).slice(0, 200)}` });
    return;
  }
  const file = join("voices", `${call.id}${extensionFor(result.contentType, ".mp3")}`);
  try {
    writeFileSync(join(run.dir, file), result.data);
  } catch (error) {
    run.finish(record, { status: "failed", message: `answered (request ${result.requestId ?? "without id"}) but not saved locally: ${describeError(error)}` });
    return;
  }
  run.finish(record, { status: "done", outputs: [file], message: `${((Date.now() - started) / 1000).toFixed(1)} s` });
}

/** Submits a Cloud graph (or collects the job a saved id names) and returns the finished job. */
async function cloudJob(run: Run, call: PlannedCall, graph: ApiGraph, input: string, client: CloudClientPort, apiKey: string): Promise<{ record: CallRecord; job: CloudJobPort } | null> {
  let record = run.ledger.calls[call.id];
  let job: CloudJobPort | undefined;
  if (record?.providerRef) {
    job = await client.jobs.get(record.providerRef);
  } else {
    const workflow = client.workflows.fromJson(graph);
    workflow.setInput(LOAD_NODE, "audio", client.assets.fromFile(input));
    record = run.intent(call);
    try {
      // Partner nodes authenticate with the key sent per submit (SDK README, "Partner (API) node auth").
      job = await client.submit(workflow, { idempotencyKey: record.idempotencyKey, apiKey });
    } catch (error) {
      if (error instanceof IdempotencyKeyReuse) run.save({ ...record, message: "uncertain: Cloud has a job under this key, but its id was not saved" });
      else if (refusedBeforeCharge(error)) run.finish(record, { status: "failed", creditsUsed: 0, message: `refused: ${describeError(error)}` });
      else run.save({ ...record, message: `uncertain: ${describeError(error)}` });
      return null;
    }
    record = { ...record, status: "submitted", providerRef: job.id };
    run.save(record);
  }
  try {
    await job.wait(30 * 60_000);
  } catch (error) {
    run.finish(record, { status: "failed", message: `job ${job.id}: ${describeError(error)}` });
    return null;
  }
  writeJson(join(run.dir, "cloud", `${call.id}-job.json`), { id: job.id, status: job.status, metrics: job.metrics, outputs: job.outputs.map((output) => ({ nodeId: output.nodeId, name: output.name, type: output.type, contentType: output.contentType, sizeBytes: output.sizeBytes })) });
  if (!["succeeded", "completed"].includes(job.status)) {
    run.finish(record, { status: "failed", message: `job ${job.id} ended ${job.status}: ${JSON.stringify(job.error ?? null).slice(0, 200)}` });
    return null;
  }
  return { record, job };
}

async function runStt(run: Run, call: PlannedCall, input: string, client: CloudClientPort, apiKey: string): Promise<void> {
  const provider: VoiceProvider = call.id.startsWith("stt-fish") ? "fish" : "elevenlabs";
  const graph = sttGraph(provider, `compare-${call.id}`);
  const finished = await cloudJob(run, call, graph, input, client, apiKey);
  if (!finished) return;
  const { record, job } = finished;
  try {
    const [textOutput] = job.getOutputs(STT_TEXT_NODE);
    const [wordsOutput] = job.getOutputs(STT_WORDS_NODE);
    if (!textOutput || !wordsOutput) throw new Error(`no SaveText outputs on nodes ${STT_TEXT_NODE} and ${STT_WORDS_NODE}; see cloud/${call.id}-job.json`);
    const text = Buffer.from(await textOutput.toBytes()).toString("utf8");
    const words = Buffer.from(await wordsOutput.toBytes()).toString("utf8");
    const textFile = join("transcripts", `${call.id}.txt`);
    const wordsFile = join("transcripts", `${call.id}.raw.json`);
    mkdirSync(join(run.dir, "transcripts"), { recursive: true });
    writeFileSync(join(run.dir, textFile), text);
    writeFileSync(join(run.dir, wordsFile), words);
    run.finish(record, { status: "done", outputs: [textFile, wordsFile], message: `job ${job.id}` });
  } catch (error) {
    run.finish(record, { status: "failed", message: `job ${job.id} finished, outputs not read: ${describeError(error)}` });
  }
}

async function runImage(run: Run, call: PlannedCall, store: Store, proposal: GenerationProposal, context: (allowanceUsd: () => number) => ToolContext): Promise<void> {
  const requestId = candidateRequestId(proposal.id, 0);
  const record = run.intent(call, { proposal, providerRef: requestId });
  const started = Date.now();
  try {
    // One admission, for this call's ceiling on top of what the spike's own store already holds
    // (its earlier image runs count against the flat cap it is given). The comparison-wide checks
    // (the session cap and the month) ran before this call. The cap closes once this proposal's
    // one job exists, so the automatic black-output retry and a resumed run find no budget.
    // Held at worst cases (the ceiling side, B34), and this call's ceiling is its estimate's worst case.
    const held = currentSpendPolicy({ store, allowanceUsd: () => Number.MAX_SAFE_INTEGER });
    const capUsd = held.ceilingSpentUsd + held.ceilingReservedUsd + call.ceilingCredits / CREDITS_PER_USD;
    const allowanceUsd = () => (store.jobs.getByRequest(requestId) ? 0 : capUsd);
    const { results } = await tool<{ results: { outcome: string; message: string | null; assetIds: string[]; job: Job | null }[] }>(context(allowanceUsd), "submit_proposal", { proposal, wait: true, confirmUnquoted: true });
    const result = results[0];
    const credits = result.job?.creditsUsed ?? null;
    const assetId = result.assetIds[0];
    if (result.outcome !== "completed" || !assetId) {
      const sent = !!store.jobs.getByRequest(requestId);
      // A truncated or empty answer (MAX_TOKENS, no image part) lands here: failed, counted, never retried.
      const empty = /recognizable output/.test(result.message ?? "") ? " (no image: a truncated or empty answer; counted, not retried)" : "";
      run.finish(record, { status: "failed", creditsUsed: credits, sent, message: `${result.outcome}${result.message ? `: ${result.message}` : ""}${empty}` });
      return;
    }
    const asset = store.assets.getRequired(assetId);
    const file = join("images", `${call.id}.png`);
    mkdirSync(join(run.dir, "images"), { recursive: true });
    copyFileSync(resolveMediaPath(store.dataDir, asset.relativePath), join(run.dir, file));
    run.finish(record, { status: "done", creditsUsed: credits, outputs: [file], message: `${asset.width}x${asset.height}, ${((Date.now() - started) / 1000).toFixed(1)} s` });
  } catch (error) {
    run.finish(record, { status: "failed", sent: !!store.jobs.getByRequest(requestId), message: describeError(error) });
  }
}

/** A recipe as this spike sends it: the product recipe, with the spike's output-token limit for its model when one is set. */
export function spikeVariant(recipe: Recipe): Recipe {
  const limit = recipe.kind === "router" ? SPIKE_OUTPUT_LIMITS[recipe.model] : undefined;
  if (recipe.kind !== "router" || limit === undefined) return recipe;
  const template = structuredClone(recipe.fieldMap.template) as { generationConfig?: Record<string, unknown> };
  template.generationConfig = { ...(template.generationConfig ?? {}), maxOutputTokens: limit };
  return RouterRecipeSchema.parse({ ...recipe, fieldMap: { ...recipe.fieldMap, template } });
}

/** Where a proposal is saved: a variant's key names its limit, so a proposal priced on another body is never reused. */
function proposalKey(recipe: Recipe | undefined, recipeId: string): string {
  const limit = recipe?.kind === "router" ? SPIKE_OUTPUT_LIMITS[recipe.model] : undefined;
  return limit === undefined ? recipeId : `${recipeId}@maxOutputTokens=${limit}`;
}

const usd = (value: number) => `${value.toFixed(2)} USD (${Math.round(value * CREDITS_PER_USD)} credits)`;

export async function paid(steps: StepId[], deps: CompareDeps): Promise<void> {
  const { env } = deps;
  const appDataDir = env.APP_DATA_DIR?.trim() || deps.defaultDataDir();
  const apiKey = env.COMFY_API_KEY?.trim() ?? "";
  const refusal = environmentRefusal({
    allowanceUsd: readAllowanceUsd(env),
    appDataDir,
    appDatabaseFound: existsSync(join(appDataDir, DATABASE_FILE)),
    apiKeyPresent: !!apiKey,
    baseUrl: env.COMFY_BASE_URL,
  });
  if (refusal) throw new Error(refusal);
  const resend = (env.RESEND_UNCERTAIN ?? "").split(",").map((id) => id.trim()).filter(Boolean);
  // One folder per UTC day by default, so the preflight and the confirmed run share their plan.
  const name = env.RUN?.trim() || `run-${new Date().toISOString().slice(0, 10)}`;
  if (!/^[\w-]+$/.test(name) || name === "dry-run") throw new Error("RUN is the name of a folder under .data/spike/compare/ (not dry-run).");
  const dir = join(deps.outDir, name);
  mkdirSync(dir, { recursive: true });
  const run = new Run(name, dir);
  log(`RUN=${name}  (${dir})`);

  const adAudio = join(dir, "inputs", "ad.flac");
  const adSeconds = existsSync(adAudio) ? (await probeAudio(adAudio)).durationSeconds : await extractAdAudio(adAudio);
  const proposalsPath = join(dir, "proposals.json");
  const savedProposals: Record<string, unknown> = existsSync(proposalsPath) ? JSON.parse(readFileSync(proposalsPath, "utf8")) : {};

  // Image proposals are built first (free: a price is read, nothing is generated) so their ceilings are known.
  const store = openStore(join(dir, "studio"));
  try {
    // Proposals and submissions both read recipes here, so what is quoted is what is sent.
    const base = deps.generation(store);
    const generation = { ...base, recipes: async () => (await base.recipes()).map(spikeVariant) };
    const context = (allowanceUsd: () => number) => createToolContext(store, { ...generation, allowanceUsd });
    const recipes = await generation.recipes();
    const proposals = new Map<string, GenerationProposal>();
    const ceilings = new Map<string, number>();
    if (steps.includes("images")) {
      const pieces = { t2i: await setUpAd(context(() => 0), "t2i"), edit: await setUpAd(context(() => 0), "edit") };
      for (const recipeId of [...IMAGE_RECIPES.text_to_image, ...IMAGE_RECIPES.image_edit]) {
        const id = `image-${imageGroup(recipeId)}-${recipeId}`;
        const recipe = recipes.find((entry) => entry.id === recipeId);
        const key = proposalKey(recipe, recipeId);
        const prior = run.ledger.calls[id];
        // An admitted call resumes its own proposal; otherwise the one saved for this exact body.
        const saved = prior && admitted(prior) ? prior.proposal : savedProposals[key];
        try {
          const proposal = saved ? GenerationProposalSchema.parse(saved) : await proposeImage(context(() => 0), pieces, recipeId);
          ceilings.set(recipeId, checkImageProposal(recipeId, proposal, recipe));
          const problems = await imageBodyProblems(store, proposal, recipe);
          if (problems.length) throw new Error(problems.join(" "));
          proposals.set(recipeId, proposal);
          savedProposals[key] = proposal;
        } catch (error) {
          log(`${recipeId}: not run (${describeError(error)})`);
          ceilings.set(recipeId, (recipe as RouterRecipe | undefined)?.ceilingUsd ?? 0);
        }
      }
    }
    // Saved so the confirmed run sends exactly what the preflight priced.
    writeJson(proposalsPath, savedProposals);
    const calls = selectCalls(planCalls({ steps, imageCeilingUsd: (id) => ceilings.get(id) ?? 0, adSeconds }), deps.env.ONLY);
    const actions = new Map(calls.map((call) => [call.id, nextAction(run.ledger.calls[call.id], resend)]));
    for (const [id, action] of actions) if (action.kind === "uncertain" || action.kind === "skip") log(`${id}: ${action.kind}, ${action.reason}`);
    const toRun = calls.filter((call) => ["submit", "collect"].includes(actions.get(call.id)!.kind) && (call.step !== "images" || proposals.has(call.model)));
    // A call counts exactly once: one already admitted (it may have reached a provider) is in the
    // admitted total, so resuming it (an image collect, a Cloud collect, a named Router resend) adds
    // nothing here; only calls never admitted add their ceilings.
    const isAdmitted = (call: PlannedCall) => !!run.ledger.calls[call.id] && admitted(run.ledger.calls[call.id]);
    const fresh = toRun.filter((call) => !isAdmitted(call));
    const resumed = toRun.filter(isAdmitted);
    const remainingCeilingCredits = Math.round(fresh.reduce((sum, call) => sum + call.ceilingCredits, 0) * 100) / 100;

    const policy = appPolicy(appDataDir, env);
    const earlier = spikeCreditsThisMonth(deps.outDir, Date.now());
    console.log(`\n${planTable(toRun)}\n`);
    console.log("This month, from the app's spend policy (a copy of its database):");
    console.log(`  spent      ${usd(policy.spentUsd)}`);
    console.log(`  reserved   ${usd(policy.reservedUsd)}`);
    console.log(`  remaining  ${usd(policy.remainingUsd)}`);
    console.log(`  operator ceiling ${usd(policy.ceilingUsd)}: spent ${usd(policy.ceilingSpentUsd)}, reserved ${usd(policy.ceilingReservedUsd)} (worst case, this calendar month)`);
    console.log(`This spike's earlier calls this month: ${earlier} credits (not in the app's database).`);
    if (resumed.length) console.log(`Resumed calls, already counted as admitted: ${resumed.map((call) => call.id).join(", ")}.`);
    console.log(`This run's ceiling total: ${remainingCeilingCredits} credits.\n`);
    const ledgers = allLedgers(deps.outDir);
    const repeat = repeatDecision(name, toRun.map((call) => call.id), ledgers);
    if (!repeat.ok) throw new Error(repeat.reason);
    const admittedBefore = admittedCredits(ledgers);
    const cap = sessionCapDecision(admittedBefore, remainingCeilingCredits);
    if (!cap.ok) throw new Error(cap.reason);
    const decision = budgetDecision({ policy, earlierCredits: earlier, remainingCeilingCredits });
    if (!decision.ok) throw new Error(decision.reason);
    for (const note of shareNotes(monthShare(policy, earlier))) log(note);
    const confirmed = confirmDecision(env.CONFIRM_CREDITS, remainingCeilingCredits);
    if (!confirmed.ok) {
      console.log(confirmed.reason);
      if (env.CONFIRM_CREDITS?.trim()) process.exitCode = 1;
      return;
    }

    // What this invocation may spend: the month's room and the session cap, whichever is smaller.
    const room = Math.min(decision.budgetCredits, SESSION_CAP_CREDITS - admittedBefore);
    const before = await deps.balance(apiKey);
    // The first invocation's balances stay as they were; each later one keeps its own.
    const first = run.ledger.balance.before === null;
    if (first) run.ledger.balance.before = before;
    const invocation = { startedAt: Date.now(), calls: toRun.map((call) => call.id), before, after: null as number | null };
    if (!first) run.ledger.invocations.push(invocation);
    run.save();
    log(`balance before: ${before ?? "not read"}`);

    const router = deps.router(apiKey);
    const cloud = deps.cloud(apiKey);
    let used = 0;
    let stopped = false;
    for (const call of toRun) {
      const action = actions.get(call.id)!;
      // Collecting a saved job is free; only a new submission can cross the budget.
      if (action.kind === "submit" && (stopped || used + call.ceilingCredits > room)) {
        if (!stopped) log(`STOP: ${call.id} would cross the budget (${used} + ${call.ceilingCredits} > ${room}). Nothing more is sent.`);
        stopped = true;
        run.skip(call, "stopped at the budget");
        continue;
      }
      const missing = call.needs.filter((id) => run.ledger.calls[id]?.status !== "done");
      if (missing.length) {
        run.skip(call, `no input: ${missing.join(", ")} did not finish`);
        log(`${call.id}: skipped, ${missing.join(", ")} has no output`);
        continue;
      }
      log(`${call.id}: ${call.model}, ceiling ${call.ceilingCredits} credits`);
      try {
        if (call.step === "images") await runImage(run, call, store, proposals.get(call.model)!, context);
        else if (call.target === "router") await runRouterTts(run, call, router);
        else if (call.step === "voices") {
          const input = call.needs[0] ? join(dir, run.ledger.calls[call.needs[0]].outputs[0]) : adAudio;
          await runStt(run, call, input, cloud, apiKey);
        }
      } catch (error) {
        // One model's failure never stops the others; the record says what happened.
        const record = run.ledger.calls[call.id];
        if (record && record.status === "submitting") run.save({ ...record, message: `uncertain: ${describeError(error)}` });
        log(`${call.id}: ${describeError(error)}`);
      }
      const record = run.ledger.calls[call.id];
      if (fresh.includes(call)) used += record?.creditsUsed ?? call.ceilingCredits;
      log(`${call.id}: ${record?.status ?? "not recorded"}${record?.message ? ` (${record.message})` : ""}`);
    }

    log("waiting for the balance to settle");
    await deps.sleep(Number(env.BALANCE_SETTLE_MS ?? 65_000));
    const after = await deps.balance(apiKey);
    if (first) run.ledger.balance.after = after;
    else invocation.after = after;
    run.save();
    // The report covers every call in the ledger; the rows cover only this invocation's calls.
    const everyCall = planCalls({ steps: STEP_IDS, imageCeilingUsd: (id) => ceilings.get(id) ?? 0, adSeconds });
    const reported = everyCall.filter((call) => run.ledger.calls[call.id] || calls.includes(call));
    const report = await paidReport(run, reported, adSeconds, env);
    writeFileSync(join(dir, "index.html"), renderReport(report));
    const rows = verificationRows(run, toRun, policy, deps.outDir, { before, after });
    writeFileSync(join(dir, "verification-rows.md"), `${rows.join("\n")}\n`);
    console.log(`\nReady-to-paste rows for docs/VERIFICATION.md (also in ${join(dir, "verification-rows.md")}):\n\n${rows.join("\n")}\n`);
    console.log(`Report: ${resolve(dir, "index.html")}`);
    for (const note of shareNotes(monthShare(policy, spikeCreditsThisMonth(deps.outDir, Date.now())))) log(note);
    const unfinished = calls.filter((call) => run.ledger.calls[call.id]?.status !== "done");
    if (unfinished.length) {
      log(`not done: ${unfinished.map((call) => `${call.id} (${run.ledger.calls[call.id]?.status ?? "not run"})`).join(", ")}`);
      process.exitCode = 2;
    }
  } finally {
    store.close();
  }
}

async function durationOf(path: string): Promise<number | null> {
  return probeAudio(path)
    .then((info) => Math.round(info.durationSeconds * 100) / 100)
    .catch(() => null);
}

function wallSeconds(record: CallRecord | undefined): number | null {
  return record?.finishedAt ? Math.round((record.finishedAt - record.startedAt) / 100) / 10 : null;
}

function costOf(record: CallRecord | undefined, call: PlannedCall): ReportData["images"][number]["cost"] {
  return record?.creditsUsed !== null && record?.creditsUsed !== undefined ? { credits: record.creditsUsed, kind: "measured" } : { credits: call.ceilingCredits, kind: "ceiling" };
}

async function paidReport(run: Run, calls: PlannedCall[], adSeconds: number, env: Record<string, string | undefined>): Promise<ReportData> {
  const records = run.ledger.calls;
  const status = (record: CallRecord | undefined) => (record ? `${record.status}${record.message ? `: ${record.message}` : ""}` : "not run");
  const images: ReportImage[] = [];
  for (const call of calls.filter((entry) => entry.step === "images")) {
    const record = records[call.id];
    const file = record?.outputs[0] ?? null;
    const meta = file ? await sharp(join(run.dir, file)).metadata().catch(() => undefined) : undefined;
    images.push({ callId: call.id, group: imageGroup(call.model), recipeId: call.model, model: call.model, path: file, width: meta?.width ?? null, height: meta?.height ?? null, status: status(record), wallSeconds: wallSeconds(record), cost: costOf(record, call) });
  }
  const voices: ReportVoice[] = [];
  for (const voice of VOICES) {
    const call = calls.find((entry) => entry.id === `tts-${voice.provider}-${voice.gender}`);
    if (!call) continue;
    const record = records[call.id];
    const file = record?.outputs[0] ?? null;
    voices.push({ callId: call.id, provider: PROVIDER_NAMES[voice.provider], voiceName: voice.name, gender: voice.gender, model: call.model, audio: file, durationSeconds: file ? await durationOf(join(run.dir, file)) : null, status: status(record), wallSeconds: wallSeconds(record), cost: costOf(record, call) });
  }
  const adScript = env.AD_SCRIPT?.trim() ? readFileSync(resolve(env.AD_SCRIPT.trim()), "utf8") : null;
  const transcripts: ReportTranscript[] = [];
  for (const call of calls.filter((entry) => entry.id.startsWith("stt-"))) {
    const record = records[call.id];
    const provider: VoiceProvider = call.id.startsWith("stt-fish") ? "fish" : "elevenlabs";
    const inputId = STT_INPUTS.find((input) => call.id === `stt-${provider}-${input.id}`)!.id;
    const audioFile = inputId === "ad" ? join("inputs", "ad.flac") : (records[`tts-${inputId.replace("-female", "")}-female`]?.outputs[0] ?? null);
    const reference = inputId === "ad" ? adScript : SCRIPT_TEXT;
    let text = "";
    let words: ReportTranscript["words"] = [];
    let problem = "";
    if (record?.status === "done") {
      text = readFileSync(join(run.dir, record.outputs[0]), "utf8").trim();
      try {
        const duration = (audioFile ? await durationOf(join(run.dir, audioFile)) : null) ?? (inputId === "ad" ? adSeconds : undefined);
        const parsed = parseTranscript(wrapProviderWords(provider, readFileSync(join(run.dir, record.outputs[1]), "utf8"), text), duration ?? undefined);
        words = parsed.words.map((word) => ({ text: word.text, start: word.start, end: word.end }));
      } catch (error) {
        problem = `; word times not read: ${describeError(error)}`;
      }
    }
    transcripts.push({
      callId: call.id,
      sttProvider: PROVIDER_NAMES[provider],
      sttModel: provider === "fish" ? "transcribe-2-pro" : "scribe_v2",
      ...transcriptInput(inputId),
      audio: audioFile,
      text,
      words,
      reference,
      errors: reference && record?.status === "done" ? wordErrors(reference, text) : null,
      rawPath: record?.outputs[1] ?? null,
      status: `${status(record)}${problem}`,
      wallSeconds: wallSeconds(record),
      cost: costOf(record, call),
    });
  }
  const prompts = new Map<string, string>();
  for (const call of calls.filter((entry) => entry.step === "images")) {
    const proposal = records[call.id]?.proposal as { prompt?: string } | undefined;
    if (proposal?.prompt) prompts.set(call.model, proposal.prompt);
  }
  writeJson(join(run.dir, "prompts.json"), Object.fromEntries(prompts));
  return {
    run: run.name,
    generatedAt: new Date().toISOString(),
    placeholder: false,
    script: SCRIPT_TEXT,
    imagePrompt: `${imagePromptNote(prompts)} The exact prompts are in prompts.json.`,
    images,
    voices,
    transcripts,
    balance: run.ledger.balance,
    notes: [
      "Seconds are wall-clock from submit to saved output. A cost marked measured is Router's credits header; Cloud jobs report no cost, so theirs is the ceiling. The balance above is the first invocation's; each later one is listed with its own.",
      ...run.ledger.invocations.map(
        (entry) =>
          `Later invocation ${new Date(entry.startedAt).toISOString()} (${entry.calls.join(", ") || "no calls"}): balance before ${entry.before ?? "not read"}, after ${entry.after ?? "not read"}${entry.before !== null && entry.after !== null ? `, delta ${Math.round((entry.before - entry.after) * 100) / 100}` : ""}.`,
      ),
    ],
  };
}

/** One row per call and a closing row with the balance, in docs/VERIFICATION.md's column order. */
function verificationRows(run: Run, calls: PlannedCall[], policy: MonthPolicy, outDir: string, balance: { before: number | null; after: number | null }): string[] {
  const cell = (value: string) => value.replaceAll("|", "/").replaceAll("\n", " ");
  const rows: string[] = [];
  for (const call of calls) {
    const record = run.ledger.calls[call.id];
    if (!record || record.status === "skipped") continue;
    const credits = record.creditsUsed !== null ? `- / - / ${record.creditsUsed} (Router header)` : `- / - / up to ${call.ceilingCredits} (ceiling, not measured)`;
    const result = record.status === "done" ? `pass: ${record.outputs.map((file) => `.data/spike/compare/${run.name}/${file}`).join(", ")}` : `${record.status}: ${record.message ?? ""}`;
    rows.push(
      `| ${chicagoTime(record.finishedAt ?? record.startedAt)} | spike compare (${call.id}) | ${call.target === "tools" ? (call.model.startsWith("router-") ? "router" : "cloud") : call.target} | ${cell(call.model)} | ${cell(call.label)} | ${cell(result)} | ${credits} | ${wallSeconds(record) ?? "-"} s | key ${record.idempotencyKey}; ref ${record.providerRef ?? "none"}; ceiling ${call.ceilingCredits} credits; listened to and looked at: pending |`,
    );
  }
  const { before, after } = balance;
  const delta = before !== null && after !== null ? Math.round((before - after) * 100) / 100 : null;
  const share = monthShare(policy, spikeCreditsThisMonth(outDir, Date.now()));
  rows.push(
    `| ${chicagoTime(Date.now())} | spike compare (run ${run.name}, this invocation) | router + cloud | ${calls.map((call) => call.id).join(", ") || "no calls"} | see the rows above | report .data/spike/compare/${run.name}/index.html | ${before ?? "?"} / ${after ?? "?"} / ${delta ?? "?"} | - | ceilings ${planTotals(calls).total} credits; spike this month ${spikeCreditsThisMonth(outDir, Date.now())} credits; about ${share} percent of this month's operator ceiling used |`,
  );
  return rows;
}
