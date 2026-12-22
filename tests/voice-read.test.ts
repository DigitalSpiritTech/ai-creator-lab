/**
 * A40: a read in the character's voice. With a hosted voice (A39) and Fish Audio S3 Pro runnable,
 * `generate_voice_over` reads in it by id with no voice sample; a per-run choice and the project's
 * preference keep their place; a hosted-voice recipe named for a character without one is refused
 * with the fix; a character without a hosted voice is voiced as before. With `read`, every line of
 * the Ad in beat order is one read, stored in the Ad's `read` slot and approved with kind `read`; a
 * read made from lines that have since changed is withdrawn, refused at approval, and refused by
 * `generate_take`.
 *
 * Real tools, gate, and run orchestration; Router is a fake `comfy.models` port that records each
 * body, and Comfy Cloud is never reached (the key is a placeholder and the network is blocked).
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { registerHooks } from "node:module";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, mock, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import type { RunResult } from "@comfyorg/sdk";
import { type Asset, AssetSchema } from "@creator-lab/core/domain/asset";
import { VOICE_ID_SLOT } from "@creator-lab/core/catalog";
import {
  type ContentPiece,
  ContentPieceSchema,
  addReadCandidates,
  approveRead,
  contentForStorage,
  planShots,
  syncShotsToScript,
} from "@creator-lab/core/domain/content";
import type { GenerationProposal } from "@creator-lab/core/domain/job";
import type { ProviderVoice } from "@creator-lab/core/domain/library";
import { beatList, readMismatch, readText, scriptReadLines, staleReadMessage } from "@creator-lab/core/domain/read";
import { type BeatInput, createScript, diffScripts, reviseScript } from "@creator-lab/core/domain/script";
import { blockingArchiveUsage, findAssetUsage, planDeleteEverywhere } from "@creator-lab/core/domain/usage";
import { RouterExecutor } from "@creator-lab/executors";
import { ffmpegPath } from "@creator-lab/executors/media";
import { renderMockWav } from "@creator-lab/executors/mock";
import type { RouterModelsPort } from "@creator-lab/executors/router";
import { FISH_S3_PRO_ID } from "@creator-lab/recipes/voices";
import { renderPrompt } from "@creator-lab/recipes/render";
import { importAudio } from "@/server/media/audio";
import { writeSecrets } from "@/server/secrets";
import { type ToolContext, callTool, createGenerationContext } from "@/server/tools";
import { proposalRequest } from "@/server/tools/proposals";
import { averyBible, clock, generateAssets, seedProject, tempStore } from "./support/domain-fixtures";

// Route modules import `server-only`, which throws outside the React server build.
const empty = pathToFileURL(resolve("node_modules/server-only/empty.js")).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "server-only") return { url: empty, shortCircuit: true, format: "commonjs" };
    return next(specifier, context);
  },
});

const run = promisify(execFile);
const KEY = "comfy-placeholder-key-not-real";
const workflowsDir = fileURLToPath(new URL("../packages/recipes/workflows", import.meta.url));
const SARAH: ProviderVoice = { provider: "fishaudio", id: "933563129e564b19a115bedd57b7406a", label: "Sarah" };
const CHATTERBOX = "chatterbox-turbo-tts";
const MOCK_TTS = "mock-text-to-speech";
const LINES = ["It was still cold at five", "And it fits the cup holder.", "Grab one before the weekend!"];

const cleanups: (() => unknown)[] = [];
const savedEnv = { ...process.env };

beforeEach(() => {
  for (const name of ["MOCK_RECIPES", "COMFY_API_KEY", "COMFY_BASE_URL", "GENERATION_ALLOWANCE_USD"]) delete process.env[name];
  mock.method(globalThis, "fetch", async () => {
    throw new TypeError("the network is blocked in this test");
  });
  mock.method(Socket.prototype, "connect", () => {
    throw new Error("the network is blocked in this test");
  });
});

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
  mock.restoreAll();
  process.env = { ...savedEnv };
});

const beats = (lines: readonly string[] = LINES): BeatInput[] => [
  { type: "talking", purpose: "hook", spokenLine: lines[0], visual: "Avery holds the bottle up.", setting: "a kitchen", durationSeconds: 4 },
  { type: "broll", purpose: "proof", spokenLine: lines[1], visual: "The bottle in a cup holder.", setting: "a car", durationSeconds: 4 },
  { type: "talking", purpose: "cta", spokenLine: lines[2], visual: "Avery smiles at the camera.", setting: "a kitchen", durationSeconds: 4 },
];

/**
 * A project with a linked character, a three-beat Ad, and a Router whose `comfy.models` is a fake
 * answering with MP3 bytes. `key` false leaves the Comfy key unset (Router cannot run).
 */
async function studio(options: { key?: boolean; mocks?: boolean } = {}) {
  if (options.mocks) process.env.MOCK_RECIPES = "1";
  const { store, cleanup } = tempStore();
  const media = await mkdtemp(join(tmpdir(), "acl-voice-read-"));
  cleanups.push(cleanup, () => rm(media, { recursive: true, force: true }));
  if (options.key !== false) writeSecrets(store.dataDir, { comfyApiKey: KEY });
  const now = clock();

  const mp3 = join(media, "fish.mp3");
  await run(ffmpegPath(), ["-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=44100:duration=2.5", "-ar", "44100", mp3]);
  const bytes = new Uint8Array(await readFile(mp3));
  const calls: { model: string; body: Record<string, unknown> }[] = [];
  const models: RouterModelsPort = {
    async run(model, body) {
      calls.push({ model, body });
      return { kind: "binary", data: bytes, contentType: "audio/mpeg", requestId: `req-${calls.length}`, servingProvider: null, droppedParams: null, replayed: false, creditsUsed: "0.02" } as RunResult;
    },
  };
  const router = new RouterExecutor({ jobs: store.jobs, models, mediaRoot: store.dataDir, now });
  const base = createGenerationContext(store, { workflowsDir });
  const tools: ToolContext = {
    store,
    now,
    newId: randomUUID,
    generation: {
      ...base,
      executors: {
        ...base.executors,
        router: options.key === false ? undefined : router,
        forRecipe: (recipe) => (recipe.kind === "router" ? (options.key === false ? undefined : router) : base.executors.forRecipe(recipe)),
      },
      // A flat test cap, injected; GENERATION_ALLOWANCE_USD itself is never set.
      allowanceUsd: () => 5,
      sleep: () => delay(1),
    },
  };
  const project = seedProject(store, now);

  async function ok<T = GenerationProposal>(name: string, input: unknown): Promise<T> {
    const result = await callTool(tools, name, input);
    if (!result.ok) assert.fail(`${name} failed: ${result.failure.code} ${result.failure.message}`);
    return result.output as T;
  }
  async function refused(name: string, input: unknown): Promise<{ code: string; message: string }> {
    const before = [calls.length, store.jobs.listByProject(project.id).length];
    const result = await callTool(tools, name, input);
    if (result.ok) assert.fail(`${name} was not refused: ${JSON.stringify(result.output).slice(0, 300)}`);
    assert.deepEqual([calls.length, store.jobs.listByProject(project.id).length], before, "refused before any spend");
    return result.failure;
  }

  const { character } = await ok<{ character: { id: string } }>("save_character_bible", { projectId: project.id, bible: averyBible() });
  const { script } = await ok<{ script: { id: string; version: number } }>("save_script", { projectId: project.id, title: "Cold all day", beats: beats() });
  const contentId = (await ok<{ id: string }>("plan_shots", { projectId: project.id, scriptId: script.id })).id;

  const setVoice = (voice: ProviderVoice | null) => ok("set_character_voice", { characterId: character.id, voice });
  /** An uploaded recording set as the character's voice sample (6 s, so Chatterbox can use it). */
  async function uploadSample(): Promise<string> {
    const path = join(media, "sample.flac");
    await run(ffmpegPath(), ["-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=44100:duration=6", path]);
    const asset = await importAudio(store, { projectId: project.id, name: "sample.flac", bytes: await readFile(path) }, { now: now(), newId: randomUUID });
    await ok("select_reference", { characterId: character.id, slot: "voice", assetId: asset.id, archiveSiblings: false });
    return asset.id;
  }
  async function submit(proposal: GenerationProposal) {
    const result = (await ok<{ results: { outcome: string; assetIds: string[]; message: string | null }[] }>("submit_proposal", { proposal, wait: true, confirmUnquoted: true })).results;
    for (const entry of result) assert.equal(entry.outcome, "completed", JSON.stringify(entry));
    return result.flatMap((entry) => entry.assetIds);
  }
  async function revise(lines: readonly string[]) {
    const current = store.scripts.getRequired(script.id);
    await ok("save_script", { projectId: project.id, scriptId: script.id, baseVersion: current.version, title: current.title, beats: beats(lines) });
  }
  const content = () => store.content.getRequired(contentId);

  return { store, tools, project, character, contentId, calls, ok, refused, setVoice, uploadSample, submit, revise, content, now };
}

describe("the read's lines and text (pure)", () => {
  test("every spoken line in beat order, each its own sentence and paragraph", () => {
    const script = createScript(randomUUID(), randomUUID(), "Cold all day", [...beats(), { type: "textcard" as const, purpose: "cta" as const, spokenLine: "", visual: "The logo.", setting: "white", durationSeconds: 2 }], 1);
    const lines = scriptReadLines(script);
    assert.deepEqual(lines, [
      { beatIndex: 1, text: LINES[0] },
      { beatIndex: 2, text: LINES[1] },
      { beatIndex: 3, text: LINES[2] },
    ]);
    assert.equal(readText(lines), "It was still cold at five.\n\nAnd it fits the cup holder.\n\nGrab one before the weekend!");
    assert.deepEqual(renderPrompt({ kind: "read", lines }, { promptStyle: "standard" } as never), { ok: true, prompt: readText(lines), style: "standard" }, "the standard renderer reads the same text");
    assert.equal(readText([{ text: "  Two   spaces  " }]), "Two spaces.");
  });

  test("a mismatch names the beats whose line changed, was added, or was removed", () => {
    const read = [
      { beatIndex: 1, text: "One." },
      { beatIndex: 2, text: "Two." },
    ];
    assert.deepEqual(readMismatch(read, [{ beatIndex: 1, text: " One. " }, { beatIndex: 2, text: "Two." }]), []);
    assert.deepEqual(readMismatch(read, [{ beatIndex: 1, text: "One!" }, { beatIndex: 2, text: "Two." }, { beatIndex: 3, text: "Three." }]), [1, 3]);
    assert.deepEqual(readMismatch(read, [{ beatIndex: 1, text: "One." }]), [2]);
    assert.equal(beatList([2]), "beat 2");
    assert.equal(beatList([1, 3]), "beats 1 and 3");
    assert.equal(beatList([1, 3, 5]), "beats 1, 3, and 5");
    assert.equal(staleReadMessage(read, read), null);
    assert.match(staleReadMessage(read, [{ beatIndex: 1, text: "One." }])!, /before beat 2 changed, so it no longer matches the script\. Make a new read/);
  });

  test("candidates, approval, the script's change, and the stored form", () => {
    const now = 1_760_000_000_000;
    const script = createScript(randomUUID(), randomUUID(), "Cold all day", beats(), now);
    const planned = planShots(randomUUID(), script, "Cold all day", now, randomUUID);
    assert.deepEqual(planned.read, { state: "empty" });
    assert.equal("read" in contentForStorage(planned), false, "a piece with no read is stored as before");
    assert.deepEqual(ContentPieceSchema.parse(JSON.parse(JSON.stringify(contentForStorage(planned)))), planned, "and reads back the same");
    const [a, b] = [randomUUID(), randomUUID()];
    const open = addReadCandidates(planned, [a, b], now + 1);
    assert.deepEqual(open.read, { state: "open", candidateIds: [a, b], selectedId: null });
    assert.equal(addReadCandidates(open, [a], now + 2), open, "a known candidate changes nothing");
    const { content: approved, siblingIds } = approveRead(open, b, now + 3);
    assert.deepEqual(approved.read, { state: "approved", candidateIds: [a, b], assetId: b, approvedAt: now + 3 });
    assert.deepEqual(siblingIds, [a]);
    assert.equal(contentForStorage(approved).read !== undefined, true, "a read is stored once there is one");
    assert.throws(() => approveRead(approved, randomUUID(), now + 4), /Choose one of this piece's reads/);
    // A new visual keeps the read; a changed line withdraws it, as the take's approval is.
    const visual = reviseScript(script, script.title, beats().map((beat, index) => (index === 1 ? { ...beat, visual: "The bottle on a desk." } : beat)), now + 5);
    assert.equal(syncShotsToScript(approved, visual.script, visual.change, now + 5, randomUUID, script).read.state, "approved");
    const line = reviseScript(script, script.title, beats([LINES[0], "It fits every cup holder.", LINES[2]]), now + 6);
    assert.deepEqual(diffScripts(script, line.script).voiceInvalidated, [2]);
    assert.deepEqual(syncShotsToScript(approved, line.script, line.change, now + 6, randomUUID, script).read, { state: "open", candidateIds: [a, b], selectedId: null });
  });

  test("usage: an approved read blocks archiving, and delete everywhere drops it from the slot", () => {
    const now = 1_760_000_000_000;
    const script = createScript(randomUUID(), randomUUID(), "Cold all day", beats(), now);
    const audio = (): Asset =>
      AssetSchema.parse({
        id: randomUUID(),
        projectId: script.projectId,
        kind: "audio",
        mime: "audio/mpeg",
        relativePath: `media/${randomUUID()}.mp3`,
        width: 0,
        height: 0,
        sha256: "a".repeat(64),
        audio: { durationSeconds: 9, codec: "mp3" },
        provenance: { source: "generated", recipeId: FISH_S3_PRO_ID, jobId: randomUUID(), prompt: "p", inputs: [], mock: false },
        state: { state: "active" },
        revision: 0,
        createdAt: now,
      });
    const [a, b] = [audio(), audio()];
    const content: ContentPiece = approveRead(addReadCandidates(planShots(randomUUID(), script, "t", now, randomUUID), [a.id, b.id], now), b.id, now).content;
    const graph = { libraryItems: [], links: [], contents: [content], exports: [], assets: [a, b] };
    assert.deepEqual(findAssetUsage(graph, b.id), [{ kind: "read_approval", contentId: content.id }]);
    assert.deepEqual(findAssetUsage(graph, a.id), [{ kind: "read_candidate", contentId: content.id }]);
    assert.equal(blockingArchiveUsage(findAssetUsage(graph, b.id)).length, 1);
    assert.equal(blockingArchiveUsage(findAssetUsage(graph, a.id)).length, 0);
    const plan = planDeleteEverywhere(graph, b, { force: false, now: now + 1 });
    const after = plan.contents.find((entry) => entry.id === content.id)!;
    assert.deepEqual(after.read, { state: "open", candidateIds: [a.id], selectedId: null });
  });

  test("the mock voice pauses between a read's paragraphs and reads one line as before", () => {
    assert.equal(renderMockWav("five words in one line").durationSeconds, 2);
    assert.equal(renderMockWav("five words in one line.\n\nand five more right here.").durationSeconds, 4.5);
  });
});

describe("generate_voice_over in a hosted voice", () => {
  test("with a hosted voice and a Comfy key, a beat is read by Fish with the voice id and no sample", async () => {
    const s = await studio();
    await s.setVoice(SARAH);
    const proposal = await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, beatIndex: 2 });
    assert.equal(proposal.recipeId, FISH_S3_PRO_ID);
    assert.deepEqual(proposal.references, [], "no voice sample is sent");
    assert.deepEqual(proposal.slots, { [VOICE_ID_SLOT]: SARAH.id });
    // Verified December 22, 2026 (B35), so the card no longer says it is not.
    assert.match(proposal.estimate.note, /^Read in Sarah, Avery Lane's hosted voice; no voice sample is used\. 0\.47 credits for an 11 s four-line read through the app \(December 22, 2026\)/);
    assert.doesNotMatch(proposal.estimate.note, /not verified/i);
    const request = await proposalRequest(s.tools, proposal);
    assert.equal(request.input.audio, undefined);
    assert.deepEqual(request.inputs, []);
    assert.equal(request.input.slots?.[VOICE_ID_SLOT], SARAH.id);
    const [assetId] = await s.submit(proposal);
    assert.equal(s.calls.length, 1, "one Router call");
    assert.equal(s.calls[0].model, "fishaudio/s3-pro");
    assert.equal(s.calls[0].body.reference_id, SARAH.id);
    assert.equal(s.calls[0].body.text, LINES[1]);
    const shot = s.content().shots[1];
    assert.ok(shot.voice.state !== "empty" && shot.voice.candidateIds.includes(assetId));
    // The card's selector and a regeneration know the step reads in a hosted voice.
    const options = await s.ok<{ options: { id: string; fits: boolean; reason: string | null }[] }>("recipe_options", { projectId: s.project.id, assetId });
    assert.equal(options.options.find((option) => option.id === FISH_S3_PRO_ID)?.fits, true);
    const chatterbox = options.options.find((option) => option.id === CHATTERBOX)!;
    assert.equal(chatterbox.fits, false);
    assert.match(chatterbox.reason!, /clones the character's voice sample, and this step reads in the character's hosted voice/);
    assert.match((await s.refused("regenerate_with", { assetId, recipeId: CHATTERBOX })).message, /clones the character's voice sample/);
    // The character has no voice sample, and none was taken.
    assert.equal(s.store.library.getRequired(s.character.id).kind === "character" && (s.store.library.getRequired(s.character.id) as { bible: { references: { voiceAssetId: string | null } } }).bible.references.voiceAssetId, null);
  });

  test("without a hosted voice the same call clones the sample, as before", async () => {
    const s = await studio();
    const noSample = await s.refused("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, beatIndex: 2 });
    assert.match(noSample.message, /Avery Lane has no voice sample yet/);
    const sampleId = await s.uploadSample();
    const proposal = await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, beatIndex: 2 });
    assert.equal(proposal.recipeId, CHATTERBOX);
    assert.deepEqual(proposal.references, [{ role: "voice", assetId: sampleId }]);
    assert.equal(proposal.slots?.[VOICE_ID_SLOT], undefined);
    assert.doesNotMatch(proposal.estimate.note, /hosted voice|Fish/);
  });

  test("a per-run choice and the project's preference come before the hosted voice", async () => {
    const s = await studio();
    const sampleId = await s.uploadSample();
    await s.setVoice(SARAH);
    const chosen = await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, beatIndex: 2, recipeId: CHATTERBOX });
    assert.equal(chosen.recipeId, CHATTERBOX);
    assert.deepEqual(chosen.references, [{ role: "voice", assetId: sampleId }]);
    assert.equal(chosen.slots?.[VOICE_ID_SLOT], undefined, "a cloning recipe is never sent the voice id");
    await s.ok("set_recipe_preference", { projectId: s.project.id, capability: "text_to_speech", recipeId: CHATTERBOX });
    const preferred = await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, beatIndex: 2 });
    assert.equal(preferred.recipeId, CHATTERBOX);
    // A Fish preference with the voice cleared is passed over, not refused.
    await s.ok("set_recipe_preference", { projectId: s.project.id, capability: "text_to_speech", recipeId: FISH_S3_PRO_ID });
    assert.equal((await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, beatIndex: 2 })).recipeId, FISH_S3_PRO_ID);
    await s.setVoice(null);
    assert.equal((await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, beatIndex: 2 })).recipeId, CHATTERBOX);
  });

  test("Fish named for a character without a hosted voice is refused in plain words naming the fix", async () => {
    const s = await studio();
    await s.uploadSample();
    const refusal = await s.refused("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, beatIndex: 2, recipeId: FISH_S3_PRO_ID });
    assert.equal(refusal.code, "invalid");
    assert.match(refusal.message, /Fish Audio S3 Pro voice on Comfy Router reads in a hosted voice chosen by its id, and Avery Lane has none\. Set Avery Lane's voice first \(set_character_voice/);
  });

  test("a hosted voice that cannot run here (no Comfy key) is said, and the sample is cloned", async () => {
    const s = await studio({ key: false, mocks: true });
    await s.uploadSample();
    await s.setVoice(SARAH);
    const proposal = await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, beatIndex: 2 });
    assert.equal(proposal.recipeId, MOCK_TTS);
    assert.match(proposal.estimate.note, /Avery Lane's voice is Sarah, a hosted voice, but Fish Audio S3 Pro voice on Comfy Router cannot run here \(it needs a Comfy API key\), so this clones Avery Lane's voice sample instead\./);
  });

  /** A43: what a person reads when the hosted voice cannot run here and there is no sample to clone. */
  const NO_KEY_NO_SAMPLE =
    "Sarah, Avery Lane's hosted voice, needs a Comfy API key to run (Fish Audio S3 Pro voice on Comfy Router reads it), and Avery Lane has no voice sample to clone instead. Either set a Comfy API key in Settings to read in Sarah, or give Avery Lane a voice sample to clone: approve a talking clip (its audio becomes the sample), or upload a recording of the creator's voice on the Assets tab.";

  for (const [what, input] of [
    ["a single line", { beatIndex: 2 }],
    ["the read", { read: true }],
  ] as const) {
    test(`a hosted voice with no Comfy key and no voice sample: ${what} is refused naming the voice, the missing key, and both ways out (A43)`, async () => {
      const s = await studio({ key: false, mocks: true });
      await s.setVoice(SARAH);
      const refusal = await s.refused("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, ...input });
      assert.equal(refusal.code, "invalid");
      assert.equal(refusal.message, NO_KEY_NO_SAMPLE);
      assert.doesNotMatch(refusal.message, /has no voice sample yet/);
      // With a sample the fallback is as before: the card says the hosted voice cannot run, and the sample is cloned.
      const sampleId = await s.uploadSample();
      const proposal = await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, ...input });
      assert.deepEqual(proposal.references, [{ role: "voice", assetId: sampleId }]);
      assert.match(proposal.estimate.note, /Avery Lane's voice is Sarah, a hosted voice, but Fish Audio S3 Pro voice on Comfy Router cannot run here \(it needs a Comfy API key\), so this clones Avery Lane's voice sample instead\./);
    });
  }

  test("without a hosted voice, no Comfy key and no voice sample keep today's message, for a line and the read (A43)", async () => {
    const s = await studio({ key: false, mocks: true });
    const today = "Avery Lane has no voice sample yet. Approve a talking clip (its audio becomes the sample), or upload a recording of the creator's voice on the Assets tab.";
    assert.equal((await s.refused("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, beatIndex: 2 })).message, today);
    assert.equal((await s.refused("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, read: true })).message, today);
  });
});

describe("the recording's read", () => {
  test("every line in beat order as one read, landing in the Ad's read slot, approved with kind read", async () => {
    const s = await studio();
    await s.setVoice(SARAH);
    const proposal = await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, read: true, count: 2 });
    assert.deepEqual(proposal.spec, { kind: "read", lines: LINES.map((text, index) => ({ beatIndex: index + 1, text })) });
    assert.equal(proposal.prompt, "It was still cold at five.\n\nAnd it fits the cup holder.\n\nGrab one before the weekend!");
    assert.deepEqual(proposal.target, { kind: "take", contentId: s.contentId, slot: "read" });
    assert.equal(proposal.durationSeconds, 12);
    assert.equal(proposal.recipeId, FISH_S3_PRO_ID);
    const [first, second] = await s.submit(proposal);
    assert.equal(s.calls.length, 2);
    assert.equal(s.calls[0].body.text, proposal.prompt);
    assert.deepEqual(s.content().read, { state: "open", candidateIds: [first, second], selectedId: null });
    const approved = await s.ok<{ content: ContentPiece; archivedAssetIds: string[] }>("approve", { kind: "read", contentId: s.contentId, assetId: second });
    assert.equal(approved.content.read.state, "approved");
    assert.deepEqual(approved.archivedAssetIds, [first]);
    assert.equal(s.store.assets.getRequired(first).state.state, "archived");
    // An approved read is in use: archiving it is refused until another is approved.
    assert.equal((await callTool(s.tools, "archive_asset", { assetId: second })).ok, false);
  });

  test("beatIndex and read are one or the other", async () => {
    const s = await studio();
    await s.setVoice(SARAH);
    assert.match((await s.refused("generate_voice_over", { projectId: s.project.id, read: true, beatIndex: 1 })).message, /leave beatIndex out with read true/);
    assert.match((await s.refused("generate_voice_over", { projectId: s.project.id })).message, /beatIndex is required unless read is true/);
  });

  test("a read made from lines that changed is withdrawn, refused at approval, and refused by generate_take", async () => {
    const s = await studio();
    await s.setVoice(SARAH);
    const [readId] = await s.submit(await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, read: true }));
    await s.ok("approve", { kind: "read", contentId: s.contentId, assetId: readId });
    // A new visual is not a new line: the read stays approved.
    const current = s.store.scripts.getRequired(s.content().scriptId);
    await s.ok("save_script", { projectId: s.project.id, scriptId: current.id, baseVersion: current.version, title: current.title, beats: beats().map((beat, index) => (index === 0 ? { ...beat, visual: "Avery lifts the bottle." } : beat)) });
    assert.equal(s.content().read.state, "approved");
    await s.revise([LINES[0], "It fits every cup holder.", LINES[2]]);
    assert.equal(s.content().read.state, "open", "the approval is withdrawn with the changed line");
    const refusal = await s.refused("approve", { kind: "read", contentId: s.contentId, assetId: readId });
    assert.equal(refusal.code, "conflict");
    assert.equal(refusal.message, "The read says the lines as they were before beat 2 changed, so it no longer matches the script. Make a new read (generate_voice_over with read true) and approve it.");
    // A stale read held approved (written before the check, or by hand) is refused by generate_take.
    const still = await generateAssets(s.store, s.now, { projectId: s.project.id, target: { kind: "shot", contentId: s.contentId, beatIndex: 1, slot: "still" } });
    await s.ok("approve", { kind: "still", contentId: s.contentId, beatIndex: 1, assetId: still.assetIds[0] });
    const piece = s.content();
    s.store.content.update(ContentPieceSchema.parse({ ...piece, revision: piece.revision + 1, read: { state: "approved", candidateIds: [readId], assetId: readId, approvedAt: s.now() } }));
    const take = await s.refused("generate_take", { contentId: s.contentId });
    assert.equal(take.code, "conflict");
    assert.match(take.message, /before beat 2 changed/);
    // A new read of the new lines is approved and taken.
    const [fresh] = await s.submit(await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.contentId, read: true }));
    await s.ok("approve", { kind: "read", contentId: s.contentId, assetId: fresh });
    assert.equal((s.content().read as { assetId: string }).assetId, fresh);
  });

  test("a stored piece with no read has no read key, so older builds read it unchanged", async () => {
    const s = await studio();
    const row = s.store.database.prepare("SELECT data FROM content_pieces WHERE id = ?").get(s.contentId) as { data: string } | undefined;
    assert.ok(row, "the content table");
    assert.equal(JSON.parse(row.data).read, undefined);
  });
});
