/**
 * A Quick Ad on credits alone (docs/QUICKSTART.md): only a Comfy key, no plan, no mocks, and the
 * network blocked. The assertions are on the proposals the tools really return, through the tab's
 * route, the assistant, and MCP, and on every level of the recipe precedence. The key is a
 * placeholder and nothing is submitted: finished generations are committed as local files.
 *
 * Also what must never happen quietly: a default that cannot be used is a refusal, not a run on
 * Comfy Cloud, and lines that do not fit a Quick Ad are a readable 400 with nothing saved.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, afterEach, beforeEach, describe, mock, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import sharp from "sharp";
import { QUICK_AD_RECIPES as HOSTED } from "@creator-lab/content-ugc-ad";
import { SOCIAL_POST_TOOLS } from "@creator-lab/content-social-post";
import { type Capability, type Recipe, ROUTER_BACKEND_ID, placeRecipe } from "@creator-lab/core/catalog";
import { type GenerationProposal, advanceJob, createJob } from "@creator-lab/core/domain/job";
import { createProject } from "@creator-lab/core/domain/project";
import { QUICK_AD } from "@creator-lab/core/domain/quick-ad";
import { say, scriptedModel, toolUse } from "@/server/agent";
import { addBackend, probeAndSave, updateBackend } from "@/server/catalog/backends";
import { createMcpServer } from "@/server/mcp/server";
import type { Store } from "@/server/store";
import { commitJobOutputs } from "@/server/media/commit";
import { importImage } from "@/server/media/images";
import { writeSecrets } from "@/server/secrets";
import { type ToolContext, callTool, createGenerationContext } from "@/server/tools";
import { proposalRequest } from "@/server/tools/proposals";
import { runTurn } from "./support/agent-harness";
import { averyBible, clock, ridgelineBeats, ridgelineProduct, seedProject, tempStore } from "./support/domain-fixtures";

// Route modules import `server-only`, which throws outside the React server build.
const empty = pathToFileURL(resolve("node_modules/server-only/empty.js")).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "server-only") return { url: empty, shortCircuit: true, format: "commonjs" };
    return next(specifier, context);
  },
});

const KEY = "comfy-placeholder-key-not-real";
const TWO_LINES = {
  productSummary: "Ridgeline 32 oz insulated bottle, keeps drinks cold 24 hours",
  audience: "Commuters who leave a drink in the car, on TikTok",
};
const workflowsDir = fileURLToPath(new URL("../packages/recipes/workflows", import.meta.url));

const cleanups: (() => unknown)[] = [];
const savedEnv = { ...process.env };
let requested: string[] = [];

beforeEach(() => {
  // The fixtures switch the mocks on; a real install with a key has none. Nothing else comes from this shell.
  for (const name of ["MOCK_RECIPES", "COMFY_API_KEY", "COMFY_BASE_URL", "GENERATION_ALLOWANCE_USD", "ANTHROPIC_API_KEY"]) delete process.env[name];
  requested = [];
  mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    requested.push(input instanceof Request ? input.url : String(input));
    throw new TypeError("the network is blocked in this test");
  });
  mock.method(Socket.prototype, "connect", () => {
    throw new Error("the network is blocked in this test");
  });
});

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
  mock.restoreAll();
  // A free price lookup on Router is the only request a proposal may attempt.
  for (const url of requested) assert.match(url, /^https:\/\/api\.comfy\.org\/v2\/models\/.+\/estimate$/);
});

after(() => {
  process.env = savedEnv;
});

function studio(options: { key?: boolean } = {}) {
  const { store, cleanup } = tempStore();
  cleanups.push(cleanup);
  if (options.key !== false) writeSecrets(store.dataDir, { comfyApiKey: KEY });
  const now = clock();
  const tools: ToolContext = { store, now, newId: randomUUID, generation: createGenerationContext(store, { workflowsDir }) };
  const project = seedProject(store, now);

  async function ok<T = GenerationProposal>(name: string, input: unknown): Promise<T> {
    const result = await callTool(tools, name, input);
    if (!result.ok) assert.fail(`${name} failed: ${result.failure.code} ${result.failure.message}`);
    return result.output as T;
  }

  async function png(): Promise<Buffer> {
    return sharp({ create: { width: 90, height: 160, channels: 3, background: "#2a4d6e" } }).png().toBuffer();
  }

  /** Commits what an approved proposal would have left behind, without submitting it. */
  async function finish(proposal: GenerationProposal): Promise<string> {
    const { recipe, input, inputs, spec } = await proposalRequest(tools, proposal);
    const request = { recipe, input, inputs, target: proposal.target, ...(spec ? { spec } : {}) };
    let job = store.jobs.add(createJob({ id: randomUUID(), requestId: randomUUID(), projectId: proposal.projectId, request }, now())).job;
    for (const status of ["submitting", "running", "retrieving"] as const) {
      const next = advanceJob(job, { status, providerRef: "offline-test" }, now());
      assert.ok(store.jobs.transition(job, next));
      job = next;
    }
    const bytes = await png();
    const output =
      proposal.capability === "image_to_video"
        ? {
            bytes: Buffer.from(`clip-${job.id}`),
            mime: "video/mp4" as const,
            kind: "video" as const,
            width: 1088,
            height: 1904,
            video: { durationSeconds: 4, frameRate: 24, frameCount: 96, hasAudio: true, posterPng: bytes },
          }
        : { bytes, mime: "image/png" as const, kind: "image" as const, width: 90, height: 160 };
    const { assets } = await commitJobOutputs(store, job, [output], { now: now(), newId: randomUUID });
    return assets[0].id;
  }

  /** A locked face and a product photo, so the frame is composed from two references. */
  async function cast(): Promise<void> {
    const saved = await ok<{ character: { id: string } }>("save_character_bible", { projectId: project.id, bible: averyBible() });
    const face = await importImage(store, { projectId: project.id, name: "face.png", bytes: await png() }, { now: now(), newId: randomUUID });
    await ok("select_reference", { characterId: saved.character.id, slot: "face", assetId: face.id });
    const photo = await importImage(store, { projectId: null, name: "ridgeline.png", bytes: await png() }, { now: now(), newId: randomUUID });
    await ok("save_product", { projectId: project.id, product: ridgelineProduct([photo.id]) });
  }

  async function quickAd(projectId = project.id) {
    return ok<{ content: { id: string; scriptId: string } }>("start_quick_ad", { projectId, brief: TWO_LINES });
  }

  async function assertOnRouter(proposal: GenerationProposal, recipeId: string): Promise<void> {
    assert.equal(proposal.recipeId, recipeId);
    const recipe = (await tools.generation!.recipes()).find((entry) => entry.id === proposal.recipeId)!;
    assert.equal(recipe.kind, "router");
    const placement = placeRecipe(recipe, tools.generation!.routing!());
    assert.equal(placement.ok && placement.backend?.id, ROUTER_BACKEND_ID);
    assert.equal(proposal.backendId, undefined, "bound to no workflow backend");
    assert.notEqual(proposal.estimate.kind, "rejected", proposal.estimate.note);
    assert.equal(proposal.aspectRatio, "9:16");
  }

  return { store, now, tools, project, ok, png, finish, cast, quickAd, assertOnRouter };
}

type Studio = ReturnType<typeof studio>;

const STEPS = ["text frame", "composed frame", "refine", "clip"] as const;
type StepName = (typeof STEPS)[number];

/** A Quick Ad standing at one step, with the call that step's button makes (no recipeId). */
async function standingAt(context: Studio, step: StepName) {
  const { ok, finish, cast, quickAd } = context;
  if (step === "composed frame") await cast();
  const { content } = await quickAd();
  const frame = { contentId: content.id, beatIndex: 1 };
  if (step === "text frame" || step === "composed frame") return { tool: "compose_still", input: { ...frame, count: 1 } };
  const assetId = await finish(await ok("compose_still", frame));
  if (step === "refine") return { tool: "refine_still", input: { assetId, instruction: "Warmer light, label to the camera" } };
  await ok("approve", { kind: "still", ...frame, assetId });
  return { tool: "generate_clip", input: frame };
}

describe("a Quick Ad with only a Comfy key", () => {
  // With the network blocked Router quotes nothing, so these totals are the ceilings. What the live
  // estimates reserve is tests/quick-ad-price.test.ts.
  for (const { name, composed, total } of [
    { name: "from the two lines", composed: false, total: 0.75 },
    { name: "composed from a face and a product photo", composed: true, total: 1.04 },
  ]) {
    test(`${name}: frame and clip are proposed on Router, reserving ${total} with no live price`, async () => {
      const { ok, cast, quickAd, finish, assertOnRouter } = studio();
      if (composed) await cast();
      const contentId = (await quickAd()).content.id;

      const frame = await ok("compose_still", { contentId, beatIndex: 1 });
      await assertOnRouter(frame, composed ? HOSTED.image_edit : HOSTED.text_to_image);
      await ok("approve", { kind: "still", contentId, beatIndex: 1, assetId: await finish(frame) });

      const clip = await ok("generate_clip", { contentId, beatIndex: 1 });
      await assertOnRouter(clip, HOSTED.image_to_video);
      assert.equal(clip.durationSeconds, QUICK_AD.durationSeconds);
      await ok("approve", { kind: "clip", contentId, beatIndex: 1, assetId: await finish(clip) });

      const reserved = [frame, clip].reduce((sum, proposal) => sum + proposal.estimate.usd! * proposal.count, 0);
      assert.equal(Math.round(reserved * 100) / 100, total);
    });
  }

  for (const composed of [false, true]) {
    test(`Refine on a frame ${composed ? "composed from references" : "from text"}, and on a refined frame, stays on Router`, async () => {
      const { ok, cast, quickAd, finish, assertOnRouter } = studio();
      if (composed) await cast();
      const contentId = (await quickAd()).content.id;
      const frame = await finish(await ok("compose_still", { contentId, beatIndex: 1 }));
      const refined = await ok("refine_still", { assetId: frame, instruction: "Warmer light" });
      await assertOnRouter(refined, HOSTED.image_edit);
      await assertOnRouter(await ok("refine_still", { assetId: await finish(refined), instruction: "Label to the camera" }), HOSTED.image_edit);
    });
  }

  test("a frame made on Comfy Cloud by choice is still refined on Router", async () => {
    const { ok, quickAd, finish, assertOnRouter } = studio();
    const contentId = (await quickAd()).content.id;
    const frame = await finish(await ok("compose_still", { contentId, beatIndex: 1, recipeId: "z-image-turbo-t2i" }));
    await assertOnRouter(await ok("refine_still", { assetId: frame, instruction: "Warmer light" }), HOSTED.image_edit);
  });

  test("a linked character with no locked face, as the gallery example starts, still gets a Router frame", async () => {
    const { ok, project, quickAd, assertOnRouter } = studio();
    await ok("save_character_bible", { projectId: project.id, bible: averyBible() });
    const contentId = (await quickAd()).content.id;
    await assertOnRouter(await ok("compose_still", { contentId, beatIndex: 1 }), HOSTED.text_to_image);
  });

  test("with a bible and no locked face, the frame's prompt describes the creator from the visual core and the project wardrobe (C14)", async () => {
    // As the gallery's ridgeline-quick-ad starts: the character's bible and wardrobe, a product card with no photo.
    const { ok, project, quickAd, assertOnRouter } = studio();
    const bible = averyBible();
    await ok("save_character_bible", { projectId: project.id, wardrobe: "Olive utility jacket over a white tee", bible });
    await ok("save_product", { projectId: project.id, product: ridgelineProduct() });
    const frame = await ok("compose_still", { contentId: (await quickAd()).content.id, beatIndex: 1 });
    await assertOnRouter(frame, HOSTED.text_to_image);
    assert.deepEqual(frame.references, [], "no image of the creator or the product exists yet");
    assert.ok(frame.prompt.includes(`Subject: ${bible.visualCore} The only person in the frame, wearing olive utility jacket over a white tee;`), frame.prompt);
    assert.match(frame.prompt, /^Action: The creator holds the product up beside their face/m);
    assert.match(frame.prompt, /^Product: a matte dark green 32 oz insulated steel bottle with a black screw cap, clearly visible/m);
    assert.doesNotMatch(frame.prompt, /no faces in frame|Ridgeline/i);
  });

  test("a script edit leaves it a Quick Ad on Router", async () => {
    const { ok, project, store, quickAd, assertOnRouter } = studio();
    const { content } = await quickAd();
    const script = store.scripts.getRequired(content.scriptId);
    const beats = [{ ...ridgelineBeats().find((beat) => beat.type === "talking")!, durationSeconds: 5 }];
    await ok("save_script", { projectId: project.id, scriptId: script.id, baseVersion: script.version, title: script.title, beats });
    await assertOnRouter(await ok("compose_still", { contentId: content.id, beatIndex: 1 }), HOSTED.text_to_image);
  });

  test("a talking recording of a Quick Ad takes the same clip model", async () => {
    const { ok, quickAd, finish, assertOnRouter } = studio();
    const contentId = (await quickAd()).content.id;
    await ok("approve", { kind: "still", contentId, beatIndex: 1, assetId: await finish(await ok("compose_still", { contentId, beatIndex: 1 })) });
    await assertOnRouter(await ok("generate_take", { contentId }), HOSTED.image_to_video);
  });

  for (const verified of [null, "2026-12-17"]) {
    test(`the card ${verified ? "says nothing once the default has" : "says when the default has no"} verified run`, async () => {
      const { ok, tools, quickAd } = studio();
      const generation = tools.generation!;
      tools.generation = { ...generation, recipes: async () => (await generation.recipes()).map((recipe) => (recipe.id === HOSTED.text_to_image ? { ...recipe, verified } : recipe)) };
      const frame = await ok("compose_still", { contentId: (await quickAd()).content.id, beatIndex: 1 });
      if (verified) assert.doesNotMatch(frame.estimate.note, /Not verified on a real account yet/);
      else assert.match(frame.estimate.note, /^Not verified on a real account yet\./);
    });
  }
});

describe("recipe precedence in a Quick Ad", () => {
  const CHOICES: Record<StepName, { capability: Capability; perRun: string; project: string; settings: string; hosted: string; starterMock: string }> = {
    "text frame": { capability: "text_to_image", perRun: "flux-2-dev-t2i", project: "krea-2-turbo-t2i", settings: "z-image-turbo-t2i", hosted: HOSTED.text_to_image, starterMock: "mock-text-to-image" },
    "composed frame": { capability: "image_edit", perRun: "flux-2-dev-edit-2ref", project: "router-nano-banana-pro-edit", settings: "qwen-image-edit-2511-2ref", hosted: HOSTED.image_edit, starterMock: "mock-image-edit" },
    refine: { capability: "image_edit", perRun: "flux-2-dev-edit-1ref", project: "router-nano-banana-pro-edit", settings: "qwen-image-edit-2511-1ref", hosted: HOSTED.image_edit, starterMock: "mock-image-edit" },
    clip: { capability: "image_to_video", perRun: "minimax-h3-i2v", project: "wan-2.2-i2v", settings: "ltx-2.5-i2v", hosted: HOSTED.image_to_video, starterMock: "mock-image-to-video" },
  };

  for (const step of STEPS) {
    test(`${step}: per run, project, Settings, the hosted default, then the existing chain`, async () => {
      const context = studio();
      const { store, tools, project, ok, now } = context;
      const { tool, input } = await standingAt(context, step);
      const choice = CHOICES[step];
      const picked = async (recipeId?: string) => (await ok(tool, { ...input, ...(recipeId ? { recipeId } : {}) })).recipeId;

      store.workspace.update({ defaultRecipes: { [choice.capability]: choice.settings }, revision: store.workspace.get().revision }, now());
      await ok("set_recipe_preference", { projectId: project.id, capability: choice.capability, recipeId: choice.project });
      assert.equal(await picked(choice.perRun), choice.perRun, "1: the per-run choice");
      assert.equal(await picked(), choice.project, "2: the project preference");

      await ok("set_recipe_preference", { projectId: project.id, capability: choice.capability, recipeId: null });
      assert.equal(await picked(), choice.settings, "3: the Settings default");

      store.workspace.update({ defaultRecipes: {}, revision: store.workspace.get().revision }, now());
      assert.equal(await picked(), choice.hosted, "4: the Quick Ad's hosted default");

      writeSecrets(store.dataDir, { comfyApiKey: null });
      process.env.MOCK_RECIPES = "1";
      tools.generation = createGenerationContext(store, { workflowsDir });
      assert.equal(await picked(), choice.starterMock, "5: with no key, the existing chain");
    });
  }

  test("a preference or Settings default that cannot take the references falls to the next level, not to Cloud", async () => {
    const context = studio();
    const { ok, store, now, project } = context;
    const { tool, input } = await standingAt(context, "composed frame");
    store.workspace.update({ defaultRecipes: { image_edit: "qwen-image-edit-2511-1ref" }, revision: store.workspace.get().revision }, now());
    assert.equal((await ok(tool, input)).recipeId, HOSTED.image_edit);
    await ok("set_recipe_preference", { projectId: project.id, capability: "image_edit", recipeId: "qwen-image-edit-2511-3ref" });
    assert.equal((await ok(tool, input)).recipeId, HOSTED.image_edit);
  });

  test("with mock recipes listed and a key saved, the hosted default still wins", async () => {
    process.env.MOCK_RECIPES = "1";
    const context = studio();
    const { tool, input } = await standingAt(context, "text frame");
    assert.equal((await context.ok(tool, input)).recipeId, HOSTED.text_to_image);
  });

  test("a self-hosted backend with no key keeps every step on that backend", async () => {
    const { ok, store, quickAd, finish } = studio({ key: false });
    const local = addBackend(store, { kind: "comfyui", label: "Studio PC", baseUrl: "http://127.0.0.1:8189" }, { env: {} });
    updateBackend(store, local.id, { default: true }, { env: {} });
    const contentId = (await quickAd()).content.id;
    const frame = await ok("compose_still", { contentId, beatIndex: 1 });
    assert.deepEqual([frame.recipeId, frame.backendId], ["z-image-turbo-t2i", local.id]);
    const assetId = await finish(frame);
    const refined = await ok("refine_still", { assetId, instruction: "Warmer light" });
    assert.deepEqual([refined.recipeId, refined.backendId], ["qwen-image-edit-2511-1ref", local.id]);
    await ok("approve", { kind: "still", contentId, beatIndex: 1, assetId });
    const clip = await ok("generate_clip", { contentId, beatIndex: 1 });
    assert.deepEqual([clip.recipeId, clip.backendId], ["ltx-2.5-i2v", local.id]);
  });

  test("a per-run choice that cannot run is refused, never swapped", async () => {
    const { tools, quickAd } = studio({ key: false });
    const contentId = (await quickAd()).content.id;
    const refused = await callTool(tools, "compose_still", { contentId, beatIndex: 1, recipeId: HOSTED.text_to_image });
    assert.equal(refused.ok, false);
    assert.match(!refused.ok ? refused.failure.message : "", /needs a Comfy API key/);
  });

  test("Regenerate with and the card's rerender keep an explicit choice, over a project preference too", async () => {
    const { ok, project, quickAd, finish } = studio();
    const contentId = (await quickAd()).content.id;
    const frame = await ok("compose_still", { contentId, beatIndex: 1 });
    const assetId = await finish(frame);
    await ok("set_recipe_preference", { projectId: project.id, capability: "text_to_image", recipeId: "z-image-turbo-t2i" });
    for (const recipeId of ["flux-2-dev-t2i", HOSTED.text_to_image]) {
      assert.equal((await ok("regenerate_with", { assetId, recipeId })).recipeId, recipeId);
      assert.equal((await ok("rerender_proposal", { proposal: frame, recipeId })).recipeId, recipeId);
    }
  });
});

describe("everything that is not a Quick Ad is unchanged", () => {
  test("a full Ad, and a face lock, beside a Quick Ad in the same project", async () => {
    const { ok, project, quickAd, finish } = studio();
    await quickAd();
    const { script } = await ok<{ script: { id: string } }>("save_script", { projectId: project.id, title: "Full", beats: ridgelineBeats() });
    const ad = await ok<{ id: string }>("plan_shots", { projectId: project.id, scriptId: script.id });
    const still = await ok("compose_still", { contentId: ad.id, beatIndex: 1 });
    assert.equal(still.recipeId, "z-image-turbo-t2i");
    const assetId = await finish(still);
    assert.equal((await ok("refine_still", { assetId, instruction: "Warmer light" })).recipeId, "qwen-image-edit-2511-1ref");
    await ok("approve", { kind: "still", contentId: ad.id, beatIndex: 1, assetId });
    assert.equal((await ok("generate_clip", { contentId: ad.id, beatIndex: 1 })).recipeId, "ltx-2.5-i2v");
    const { character } = await ok<{ character: { id: string } }>("save_character_bible", { projectId: project.id, bible: averyBible() });
    assert.equal((await ok("generate_face_candidates", { projectId: project.id, characterId: character.id })).recipeId, "z-image-turbo-t2i");
  });

  test("a Video", async () => {
    const { ok, store, now, tools } = studio();
    const project = store.projects.create(createProject({ name: "Carry-on", appId: "video-studio" }, randomUUID(), now()));
    const { script } = await ok<{ script: { id: string } }>("save_script", { projectId: project.id, title: "Carry-on", beats: ridgelineBeats() });
    const video = await ok<{ id: string }>("plan_shots", { projectId: project.id, scriptId: script.id });
    const still = await ok("compose_still", { contentId: video.id, beatIndex: 1 });
    assert.equal((await tools.generation!.recipes()).find((recipe) => recipe.id === still.recipeId)?.kind, "workflow");
  });

  test("a Social post", async () => {
    const { ok, store, now, tools } = studio();
    const project = store.projects.create(createProject({ name: "Cup holder", appId: "social-post" }, randomUUID(), now()));
    const copy = { caption: "Still cold at five.", hashtags: ["#commute"], callToAction: "Link in bio.", visual: "The bottle in a car cup holder." };
    const { post } = await ok<{ post: { id: string } }>(SOCIAL_POST_TOOLS.saveCopy, { projectId: project.id, copy });
    const still = await ok(SOCIAL_POST_TOOLS.proposeStill, { contentId: post.id, aspectRatio: "9:16" });
    assert.equal((await tools.generation!.recipes()).find((recipe) => recipe.id === still.recipeId)?.kind, "workflow");
  });
});

/** A fresh studio behind the Quick Ad tab's routes, with the key saved in Settings. */
async function tab() {
  const dir = mkdtempSync(join(tmpdir(), "creator-lab-quick-router-"));
  process.env.STUDIO_DATA_DIR = dir;
  const runtime = await import("@/server/runtime");
  cleanups.push(() => {
    runtime.closeStore();
    delete process.env.STUDIO_DATA_DIR;
    rmSync(dir, { recursive: true, force: true });
  });
  const projects = await import("@/app/api/projects/route");
  const route = await import("@/app/api/projects/[id]/tools/[name]/route");
  const store = runtime.getStore();
  writeSecrets(store.dataDir, { comfyApiKey: KEY });
  const post = (path: string, body: unknown) =>
    new Request(`http://localhost:3000${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const created = await projects.POST(post("/api/projects", { name: "Ridgeline bottle, quick" }));
  const { project } = (await created.json()) as { project: { id: string } };
  const request = async (name: string, body: unknown) => {
    const response = await route.POST(post(`/api/projects/${project.id}/tools/${name}`, body), { params: Promise.resolve({ id: project.id, name }) });
    return { status: response.status, text: await response.text() };
  };
  const call = async <T>(name: string, body: unknown): Promise<T> => {
    const { status, text } = await request(name, body);
    assert.equal(status, 200, text);
    return JSON.parse(text) as T;
  };
  return { store, project, request, call };
}

describe("the tab, the assistant, and MCP agree", () => {
  test("the Quick Ad tab's route", async () => {
    const { project, call } = await tab();
    const { content } = await call<{ content: { id: string } }>("start_quick_ad", { projectId: project.id, brief: TWO_LINES });
    const proposal = await call<GenerationProposal>("compose_still", { contentId: content.id, beatIndex: 1, count: 1 });
    assert.equal(proposal.recipeId, HOSTED.text_to_image);
  });

  test("the assistant", async () => {
    const { tools, project, quickAd } = studio();
    const contentId = (await quickAd()).content.id;
    const turn = await runTurn({ tools, project }, "Propose the frame.", scriptedModel([[toolUse("compose_still", { contentId, beatIndex: 1, count: 1 })], say("The card is ready.")]));
    assert.equal(turn.error, undefined);
    assert.deepEqual(turn.proposals.map((proposal) => proposal.recipeId), [HOSTED.text_to_image]);
  });

  test("MCP", async () => {
    const { tools, quickAd } = studio();
    const contentId = (await quickAd()).content.id;
    const server = createMcpServer(tools, { log: () => undefined, permissions: { spend: false, delete: false } });
    const client = new Client({ name: "quick-ad-test", version: "1.0.0" });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    cleanups.push(async () => {
      await client.close();
      await server.close();
    });
    const result = await client.callTool({ name: "compose_still", arguments: { contentId, beatIndex: 1 } });
    const [first] = (result as { content: { text: string }[] }).content;
    assert.equal((JSON.parse(first.text) as GenerationProposal).recipeId, HOSTED.text_to_image);
  });
});

describe("lines that do not fit a Quick Ad, through the route", () => {
  const words = (count: number) => Array.from({ length: count }, () => "cold").join(" ");
  const LINE = /What the creator says \(spokenLine\) is at most 12 words and 300 characters/;
  const CAPTION = /On-screen text \(onScreenText\) is at most six words a line, two lines, and 80 characters/;
  const cases: { name: string; input: Record<string, unknown>; says: RegExp[] }[] = [
    { name: "a 13-word line", input: { spokenLine: words(13) }, says: [LINE] },
    { name: "a line over 300 characters", input: { spokenLine: "x".repeat(301) }, says: [LINE] },
    { name: "a seven-word caption", input: { onScreenText: words(7) }, says: [CAPTION] },
    { name: "a caption on three lines", input: { onScreenText: "Cold\nall\nday" }, says: [CAPTION] },
    { name: "a caption over 80 characters", input: { onScreenText: "x".repeat(81) }, says: [CAPTION] },
    { name: "both too long", input: { spokenLine: words(13), onScreenText: words(7) }, says: [LINE, CAPTION] },
    { name: "a first line whose default caption is over 80 characters", input: { brief: { ...TWO_LINES, productSummary: "x".repeat(81) } }, says: [CAPTION] },
    { name: "a first line whose default spoken line is over 300 characters", input: { brief: { ...TWO_LINES, productSummary: "x".repeat(300) }, onScreenText: "" }, says: [LINE] },
  ];

  for (const { name, input, says } of cases) {
    test(`${name} is a 400 naming the field and its limit, with nothing saved`, async () => {
      const { store, project, request } = await tab();
      const { status, text } = await request("start_quick_ad", { projectId: project.id, brief: TWO_LINES, ...input });
      assert.equal(status, 400, text);
      for (const pattern of says) assert.match((JSON.parse(text) as { error: string }).error, pattern);
      const saved = store.projects.getRequired(project.id);
      assert.deepEqual([saved.brief, saved.revision], [null, 0], "the project is untouched");
      assert.equal(store.documents.list("brief", project.id).length, 0, "no document version");
      assert.equal(store.scripts.listByProject(project.id).length, 0, "no script");
      assert.equal(store.content.listByProject(project.id).length, 0, "no Ad");
    });
  }

  test("exactly at the limits is saved", async () => {
    const { project, call } = await tab();
    await call("start_quick_ad", { projectId: project.id, brief: TWO_LINES, spokenLine: words(12), onScreenText: `${words(6)}\n${words(6)}` });
  });
});

describe("a Quick Ad default that cannot be used is refused, never run on Comfy Cloud", () => {
  const PICK_ANOTHER = /It is the Quick Ad default for this step, so nothing else was picked for you\. Pick another model on this step or in Settings\./;

  /** Settings' free Router check, with a model list that lacks the Quick Ad's three models. */
  async function delist(store: Store): Promise<void> {
    const recipes = await createGenerationContext(store, { workflowsDir }).recipes();
    const defaults: string[] = Object.values(HOSTED);
    const gone = new Set(recipes.flatMap((recipe) => (recipe.kind === "router" && defaults.includes(recipe.id) ? [recipe.model] : [])));
    const listed = recipes.flatMap((recipe) => (recipe.kind === "router" && !gone.has(recipe.model) ? [recipe.model] : []));
    await probeAndSave(store, ROUTER_BACKEND_ID, recipes, { apiKey: KEY, workflowsDir, routerModels: async () => listed, env: {} });
  }

  /** The catalog with changes, standing in for a catalog edit or a default pointed at another model. */
  function catalog({ tools }: Studio, change: (recipes: Recipe[]) => Recipe[]): void {
    const generation = tools.generation!;
    tools.generation = { ...generation, recipes: async () => change(await generation.recipes()) };
  }

  async function refusal({ tools, store, project }: Studio, tool: string, input: unknown, ...says: RegExp[]): Promise<void> {
    const jobs = store.jobs.listByProject(project.id).length;
    const result = await callTool(tools, tool, input);
    if (result.ok) assert.fail(`proposed ${(result.output as GenerationProposal).recipeId} instead of refusing`);
    assert.equal(result.failure.code, "invalid");
    for (const pattern of says) assert.match(result.failure.message, pattern);
    assert.equal(store.jobs.listByProject(project.id).length, jobs, "no job");
  }

  const CASES: Record<StepName, { capability: Capability; title: RegExp; chosen: [string, string, string]; keyless: string }> = {
    "text frame": { capability: "text_to_image", title: /GPT Image 2\.6 Sunburst from text on Comfy Router/, chosen: ["flux-2-dev-t2i", "krea-2-turbo-t2i", "z-image-turbo-t2i"], keyless: "mock-text-to-image" },
    "composed frame": { capability: "image_edit", title: /GPT Image 2\.6 Sunburst edit on Comfy Router/, chosen: ["flux-2-dev-edit-2ref", "qwen-image-edit-2511-2ref", "flux-2-dev-edit-2ref"], keyless: "mock-image-edit" },
    refine: { capability: "image_edit", title: /GPT Image 2\.6 Sunburst edit on Comfy Router/, chosen: ["flux-2-dev-edit-1ref", "qwen-image-edit-2511-1ref", "flux-2-dev-edit-1ref"], keyless: "mock-image-edit" },
    clip: { capability: "image_to_video", title: /Kling 3\.0 Omni image to video on Comfy Router/, chosen: ["minimax-h3-i2v", "wan-2.2-i2v", "ltx-2.5-i2v"], keyless: "mock-image-to-video" },
  };

  for (const step of STEPS) {
    test(`${step}: delisted by the Router probe is refused, even with mocks listed; every choice still wins; no key keeps the chain`, async () => {
      process.env.MOCK_RECIPES = "1";
      const context = studio();
      const { store, tools, project, ok, now } = context;
      const { tool, input } = await standingAt(context, step);
      const { capability, title, chosen, keyless } = CASES[step];
      const [perRun, preferred, settings] = chosen;
      await delist(store);
      await refusal(context, tool, input, title, /cannot run on Comfy Router: missing model/, PICK_ANOTHER);

      assert.equal((await ok(tool, { ...input, recipeId: perRun })).recipeId, perRun, "a per-run choice wins");
      await ok("set_recipe_preference", { projectId: project.id, capability, recipeId: preferred });
      assert.equal((await ok(tool, input)).recipeId, preferred, "the project's choice wins");
      await ok("set_recipe_preference", { projectId: project.id, capability, recipeId: null });
      store.workspace.update({ defaultRecipes: { [capability]: settings }, revision: store.workspace.get().revision }, now());
      assert.equal((await ok(tool, input)).recipeId, settings, "the Settings default wins");

      store.workspace.update({ defaultRecipes: {}, revision: store.workspace.get().revision }, now());
      writeSecrets(store.dataDir, { comfyApiKey: null });
      tools.generation = createGenerationContext(store, { workflowsDir });
      assert.equal((await ok(tool, input)).recipeId, keyless, "no key: the existing chain");
    });
  }

  test("the same default saved as the project's choice does not hide a Settings choice", async () => {
    const context = studio();
    const { store, project, ok, now } = context;
    const { tool, input } = await standingAt(context, "text frame");
    await ok("set_recipe_preference", { projectId: project.id, capability: "text_to_image", recipeId: HOSTED.text_to_image });
    await delist(store);
    await refusal(context, tool, input, PICK_ANOTHER);
    store.workspace.update({ defaultRecipes: { text_to_image: "flux-2-dev-t2i" }, revision: store.workspace.get().revision }, now());
    assert.equal((await ok(tool, input)).recipeId, "flux-2-dev-t2i");
  });

  test("no key and a self-hosted backend: a delisted default changes nothing", async () => {
    const context = studio({ key: false });
    const { store, ok } = context;
    const local = addBackend(store, { kind: "comfyui", label: "Studio PC", baseUrl: "http://127.0.0.1:8189" }, { env: {} });
    updateBackend(store, local.id, { default: true }, { env: {} });
    const { tool, input } = await standingAt(context, "text frame");
    await delist(store);
    const proposal = await ok(tool, input);
    assert.deepEqual([proposal.recipeId, proposal.backendId], ["z-image-turbo-t2i", local.id]);
  });

  test("a key and a self-hosted default backend: refused, not moved there either", async () => {
    const context = studio();
    const local = addBackend(context.store, { kind: "comfyui", label: "Studio PC", baseUrl: "http://127.0.0.1:8189" }, { env: {} });
    updateBackend(context.store, local.id, { default: true }, { env: {} });
    const { tool, input } = await standingAt(context, "text frame");
    await delist(context.store);
    await refusal(context, tool, input, PICK_ANOTHER);
  });

  test("a default that cannot take the step's reference count", async () => {
    const context = studio();
    const { tool, input } = await standingAt(context, "composed frame");
    catalog(context, (recipes) =>
      recipes.map((recipe) => (recipe.kind === "router" && recipe.id === HOSTED.image_edit ? { ...recipe, fieldMap: { ...recipe.fieldMap, images: { ...recipe.fieldMap.images!, max: 1 } } } : recipe)),
    );
    await refusal(context, tool, input, /GPT Image 2\.6 Sunburst edit on Comfy Router takes 1 to 1 reference images; this step has 2/, PICK_ANOTHER);
    assert.equal((await context.ok(tool, { ...input, recipeId: "qwen-image-edit-2511-2ref" })).recipeId, "qwen-image-edit-2511-2ref");
  });

  test("the one skip the real catalog can reach: a 4:5 clip, which a Cloud workflow makes and Kling does not", async () => {
    const context = studio();
    const { project, store, now, png, quickAd, ok } = context;
    const contentId = (await quickAd()).content.id;
    const image = await importImage(store, { projectId: project.id, name: "frame.png", bytes: await png() }, { now: now(), newId: randomUUID });
    const input = { projectId: project.id, capability: "image_to_video", prompt: "She lifts the bottle.", referenceAssetIds: [image.id], aspectRatio: "4:5", target: { kind: "shot", contentId, beatIndex: 1, slot: "clip" } };
    await refusal(context, "propose_candidates", input, /Kling 3\.0 Omni image to video on Comfy Router does not make 4:5 output/, PICK_ANOTHER);
    assert.equal((await ok("propose_candidates", { ...input, recipeId: "minimax-h3-i2v" })).recipeId, "minimax-h3-i2v");
  });

  test("a default that cannot make the step's ratio", async () => {
    const context = studio();
    const { tool, input } = await standingAt(context, "text frame");
    catalog(context, (recipes) => recipes.map((recipe) => (recipe.id === HOSTED.text_to_image ? { ...recipe, limits: { ...recipe.limits, aspectRatios: ["4:5"] } } : recipe)));
    await refusal(context, tool, input, /GPT Image 2\.6 Sunburst from text on Comfy Router does not make 9:16 output/, PICK_ANOTHER);
    assert.equal((await context.ok(tool, { ...input, recipeId: "flux-2-dev-t2i" })).recipeId, "flux-2-dev-t2i");
  });

  test("a default that is no longer in the catalog", async () => {
    const context = studio();
    const { tool, input } = await standingAt(context, "text frame");
    catalog(context, (recipes) => recipes.filter((recipe) => recipe.id !== HOSTED.text_to_image));
    await refusal(context, tool, input, new RegExp(`There is no recipe ${HOSTED.text_to_image}`), PICK_ANOTHER);
  });

  test("a default id that names a recipe of another capability", async () => {
    const context = studio();
    const { tool, input } = await standingAt(context, "text frame");
    catalog(context, (recipes) => recipes.map((recipe) => (recipe.id === HOSTED.text_to_image ? { ...recipe, capability: "image_edit" } : recipe)));
    await refusal(context, tool, input, /does image edit, not text to image/, PICK_ANOTHER);
  });

  test("generate_take does not swap the refusal for a Cloud recipe", async () => {
    const context = studio();
    const { input } = await standingAt(context, "clip");
    await delist(context.store);
    await refusal(context, "generate_take", { contentId: (input as { contentId: string }).contentId }, /Kling 3\.0 Omni image to video on Comfy Router/, PICK_ANOTHER);
  });

  test("generate_take does not swap a project choice that cannot reach the length for a Cloud recipe", async () => {
    const context = studio();
    const { store, project, ok } = context;
    const { input } = await standingAt(context, "clip");
    const short = "router-short-clip-test";
    catalog(context, (recipes) => [
      ...recipes,
      ...recipes.flatMap((recipe) =>
        recipe.id === HOSTED.image_to_video ? [{ ...recipe, id: short, title: "Short clip model", length: { longer: "none" as const }, limits: { ...recipe.limits, durations: [3] } }] : [],
      ),
    ]);
    await ok("set_recipe_preference", { projectId: project.id, capability: "image_to_video", recipeId: short });
    assert.equal(store.preferences.get(project.id).recipes.image_to_video, short);
    await refusal(context, "generate_take", { contentId: (input as { contentId: string }).contentId }, /Short clip model/);
  });

  test("the tab's route shows the refusal as a 400", async () => {
    const { store, project, request, call } = await tab();
    const { content } = await call<{ content: { id: string } }>("start_quick_ad", { projectId: project.id, brief: TWO_LINES });
    await delist(store);
    const { status, text } = await request("compose_still", { contentId: content.id, beatIndex: 1, count: 1 });
    assert.equal(status, 400, text);
    assert.match((JSON.parse(text) as { error: string }).error, PICK_ANOTHER);
  });

  test("a full Ad keeps its chain when those models are delisted", async () => {
    const { ok, project, store } = studio();
    await delist(store);
    const { script } = await ok<{ script: { id: string } }>("save_script", { projectId: project.id, title: "Full", beats: ridgelineBeats() });
    const ad = await ok<{ id: string }>("plan_shots", { projectId: project.id, scriptId: script.id });
    assert.equal((await ok("compose_still", { contentId: ad.id, beatIndex: 1 })).recipeId, "z-image-turbo-t2i");
  });
});
