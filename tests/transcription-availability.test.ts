/**
 * A31: "can a recording be transcribed here?" answered once, by `transcriptionAvailability`, for
 * `transcribe_take` and the agent loop. Against a temp store and the real starter catalog: with a
 * Comfy key (Fish Audio on Comfy Cloud), with no key, with a self-hosted ComfyUI as the only
 * backend, on the mock catalog (`MOCK_RECIPES=1`), and with no transcription recipe at all. No
 * network: availability never estimates, and `transcribe_take` runs only where it refuses or on the mock.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterEach, describe, test } from "node:test";
import { addTakeCandidates } from "@creator-lab/core/domain/content";
import type { GenerationProposal } from "@creator-lab/core/domain/job";
import { MOCK_RECIPES } from "@creator-lab/recipes/defaults";
import { CLOUD_WHISPER_ID, FISH_TRANSCRIBE_ID } from "@creator-lab/recipes/transcription";
import { addBackend, updateBackend } from "@/server/catalog/backends";
import { writeSecrets } from "@/server/secrets";
import { type ToolContext, callTool, createGenerationContext, transcriptionAvailability } from "@/server/tools";
import { importClip } from "./support/assembly-fixtures";
import { CUTAWAY_BEATS } from "./support/cutaway-fixtures";
import { clock, seedProject, tempStore } from "./support/domain-fixtures";

const workflowsDir = fileURLToPath(new URL("../packages/recipes/workflows", import.meta.url));
const KEY = "comfy-placeholder-key-not-real";
const NO_KEY = "Transcription uses Fish Audio transcribe-2-pro on Comfy Cloud, which needs a Comfy API key in Settings and a Comfy plan with API access.";

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

type Catalog = "starter" | "mocks" | "none";

/**
 * A studio with an Ad planned from the four-beat script. `catalog` starter is the real catalog
 * without the mocks, mocks adds them (as `MOCK_RECIPES=1` does), none drops every speech-to-text recipe.
 */
async function studio(options: { key?: boolean; catalog?: Catalog; selfHosted?: boolean } = {}) {
  const { store, cleanup } = tempStore();
  cleanups.push(cleanup);
  if (options.key) writeSecrets(store.dataDir, { comfyApiKey: KEY });
  if (options.selfHosted) {
    const local = addBackend(store, { kind: "comfyui", label: "Studio PC", baseUrl: "http://127.0.0.1:8189" });
    updateBackend(store, local.id, { default: true });
  }
  const now = clock();
  const base = createGenerationContext(store, { workflowsDir });
  const catalog = options.catalog ?? "starter";
  const recipes = async () => {
    const all = await base.recipes();
    if (catalog === "mocks") return all;
    return all.filter((recipe) => recipe.kind !== "mock" && (catalog !== "none" || recipe.capability !== "speech_to_text"));
  };
  const tools: ToolContext = { store, now, newId: randomUUID, generation: { ...base, recipes } };
  const project = seedProject(store, now);
  // The Ad is planned on the mock catalog (save_script and plan_shots spend nothing either way).
  const result = await callTool(tools, "save_script", { projectId: project.id, title: "Cup holder", beats: CUTAWAY_BEATS });
  if (!result.ok) assert.fail(result.failure.message);
  const planned = await callTool(tools, "plan_shots", { projectId: project.id, scriptId: (result.output as { script: { id: string } }).script.id });
  if (!planned.ok) assert.fail(planned.failure.message);
  const ad = planned.output as { id: string };
  const scope = { projectId: project.id, contentId: ad.id };
  return { store, tools, project, ad, scope, now };
}

async function refusal(tools: ToolContext, input: unknown): Promise<string> {
  const result = await callTool(tools, "transcribe_take", input);
  assert.equal(result.ok, false, "transcribe_take should be refused");
  return result.ok ? "" : result.failure.message;
}

describe("transcriptionAvailability", () => {
  test("with a Comfy key: Fish Audio on Comfy Cloud, the recipe transcribe_take proposes", async () => {
    const { tools, scope } = await studio({ key: true, catalog: "mocks" });
    const availability = await transcriptionAvailability(tools, scope);
    assert.ok(availability.runnable, availability.runnable ? "" : availability.reason);
    assert.equal(availability.recipe.id, FISH_TRANSCRIBE_ID, "the starter default, ahead of the mock");
    assert.equal(availability.recipe.kind === "workflow" && availability.recipe.backendId, "cloud");
    assert.equal(availability.recipeTitle, "Fish Audio transcribe-2-pro (partner node) on Comfy Cloud");
  });

  test("with a Comfy key and a self-hosted ComfyUI as the default: still runnable, on Comfy Cloud", async () => {
    const { tools, scope } = await studio({ key: true, selfHosted: true });
    const availability = await transcriptionAvailability(tools, scope);
    assert.ok(availability.runnable && availability.recipe.kind === "workflow" && availability.recipe.backendId === "cloud");
  });

  test("with no Comfy key: not runnable, and the sentence says what Fish Audio needs", async () => {
    const { tools, scope, ad } = await studio();
    assert.deepEqual(await transcriptionAvailability(tools, scope), { runnable: false, reason: NO_KEY });
    // transcribe_take refuses with the same sentence, before asking for an approved recording.
    assert.equal(await refusal(tools, { contentId: ad.id }), NO_KEY);
  });

  test("with a self-hosted ComfyUI as the only backend and no Cloud key: not runnable, and why the server cannot run it", async () => {
    const { tools, scope, ad } = await studio({ selfHosted: true });
    const availability = await transcriptionAvailability(tools, scope);
    assert.equal(availability.runnable, false);
    const reason = availability.runnable ? "" : availability.reason;
    assert.equal(reason, `${NO_KEY.slice(0, -1)}; Studio PC cannot run it, because a partner node runs on Comfy Cloud only.`);
    assert.equal(await refusal(tools, { contentId: ad.id }), reason);
  });

  test("on the mock catalog (MOCK_RECIPES=1) with no key: runnable on the mock, as transcribe_take proposes", async () => {
    const { tools, scope } = await studio({ catalog: "mocks" });
    const availability = await transcriptionAvailability(tools, scope);
    assert.ok(availability.runnable);
    assert.equal(availability.recipe.id, "mock-speech-to-text");
    // The agent harness's catalog, the mocks alone with no routing, says the same.
    const { executors } = tools.generation!;
    const mocksOnly: ToolContext = { ...tools, generation: { executors, recipes: async () => MOCK_RECIPES } };
    const bare = await transcriptionAvailability(mocksOnly, scope);
    assert.ok(bare.runnable && bare.recipe.id === "mock-speech-to-text");
  });

  test("the proposal transcribe_take makes uses the recipe availability named", async () => {
    const { store, tools, scope, ad, project, now } = await studio({ catalog: "mocks" });
    const clip = await importClip(store, project.id, { color: "blue", width: 360, height: 640, rate: 24, seconds: 2, audio: true }, now());
    store.content.update(addTakeCandidates(store.content.getRequired(ad.id), [clip.id], now()));
    const approved = await callTool(tools, "approve", { kind: "take", contentId: ad.id, assetId: clip.id });
    assert.ok(approved.ok);
    const availability = await transcriptionAvailability(tools, scope);
    const proposal = await callTool(tools, "transcribe_take", { contentId: ad.id });
    assert.ok(proposal.ok && availability.runnable);
    assert.equal((proposal.output as GenerationProposal).recipeId, availability.recipe.id);
  });

  test("with no transcription recipe in the catalog: what each planned one is waiting for", async () => {
    const { tools, scope, ad } = await studio({ catalog: "none" });
    const availability = await transcriptionAvailability(tools, scope);
    assert.equal(availability.runnable, false);
    assert.match(availability.runnable ? "" : availability.reason, /^No transcription recipe can run here\. Whisper \(open weights\) on Comfy Cloud is not ready yet \(The node choice is pending verification/);
    assert.match(await refusal(tools, { contentId: ad.id }), /^No transcription recipe can run here\./);
  });

  test("a recipe named by id: a planned one says what it waits for, a real one keeps its placement's reason, an unknown one is not found", async () => {
    const { tools, scope } = await studio();
    const planned = await transcriptionAvailability(tools, { ...scope, recipeId: CLOUD_WHISPER_ID });
    assert.match(planned.runnable ? "" : planned.reason, /^Whisper \(open weights\) on Comfy Cloud cannot run yet: The node choice is pending verification/);
    const fish = await transcriptionAvailability(tools, { ...scope, recipeId: FISH_TRANSCRIBE_ID });
    assert.match(fish.runnable ? "" : fish.reason, /Fish Audio transcribe-2-pro \(partner node\) on Comfy Cloud cannot run on Comfy Cloud: needs a Comfy API key in Settings\./);
    await assert.rejects(transcriptionAvailability(tools, { ...scope, recipeId: "no-such-recipe" }), /There is no recipe no-such-recipe/);
    const result = await callTool(tools, "transcribe_take", { contentId: scope.contentId, recipeId: "no-such-recipe" });
    assert.ok(!result.ok && result.failure.code === "not_found");
  });
});
