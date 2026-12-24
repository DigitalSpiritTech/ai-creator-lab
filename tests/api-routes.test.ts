/**
 * API route handlers against a temporary workspace: projects, settings (keys never echoed), the
 * tool route, the spending gate with the mock recipe, jobs polling, asset streaming with ranges,
 * delete-everywhere usage, and the chat stream. No network: no keys are configured.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { createSseParser } from "@/lib/client/sse";
import type { Asset } from "@creator-lab/core/domain/asset";
import { addCandidates, approveCandidate, planShots } from "@creator-lab/core/domain/content";
import { createScript } from "@creator-lab/core/domain/script";
import { deriveShort } from "@creator-lab/core/domain/short";
import type { SpendPolicy } from "@creator-lab/core/domain/spend";
import { MOCK_RECIPES } from "@creator-lab/recipes/defaults";
import { candidateRequestId } from "@/server/tools/proposals";
import { averyBible, ridgelineBeats } from "./support/domain-fixtures";

// Route modules import `server-only`; outside the React server build it would throw on import.
const empty = pathToFileURL(resolve("node_modules/server-only/empty.js")).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "server-only") return { url: empty, shortCircuit: true, format: "commonjs" };
    return next(specifier, context);
  },
});

const FAKE_COMFY = "comfy-test-key-7f3a9c1e5b";
const FAKE_ANTHROPIC = "anthropic-test-key-2d8e4b6a0c";
const dataDir = mkdtempSync(join(tmpdir(), "creator-lab-api-"));
const savedEnv = { ...process.env };

type Params<T> = { params: Promise<T> };
const params = <T>(value: T): Params<T> => ({ params: Promise.resolve(value) });
const url = (path: string) => `http://localhost:3000${path}`;
const json = (path: string, body: unknown, method = "POST") =>
  new Request(url(path), { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

let routes: Awaited<ReturnType<typeof loadRoutes>>;

type SettingsBody = { workspace: { autoApprove: boolean }; spend: SpendPolicy; creditsPerUsd: number };

async function loadRoutes() {
  return {
    projects: await import("@/app/api/projects/route"),
    project: await import("@/app/api/projects/[id]/route"),
    tools: await import("@/app/api/projects/[id]/tools/[name]/route"),
    workspaceTools: await import("@/app/api/tools/[name]/route"),
    submit: await import("@/app/api/projects/[id]/proposals/submit/route"),
    rerender: await import("@/app/api/projects/[id]/proposals/rerender/route"),
    recipeOptions: await import("@/app/api/projects/[id]/recipe-options/route"),
    jobs: await import("@/app/api/projects/[id]/jobs/route"),
    asset: await import("@/app/api/assets/[id]/route"),
    usage: await import("@/app/api/assets/[id]/usage/route"),
    assets: await import("@/app/api/assets/route"),
    settings: await import("@/app/api/settings/route"),
    keys: await import("@/app/api/settings/keys/route"),
    budget: await import("@/app/api/settings/budget/route"),
    recipes: await import("@/app/api/recipes/route"),
    library: await import("@/app/api/library/route"),
    chat: await import("@/app/api/projects/[id]/chat/route"),
    runtime: await import("@/server/runtime"),
  };
}

before(async () => {
  process.env.STUDIO_DATA_DIR = dataDir;
  for (const name of ["COMFY_API_KEY", "ANTHROPIC_API_KEY", "LLM_MODEL", "GENERATION_ALLOWANCE_USD", "COMFY_BASE_URL"]) delete process.env[name];
  process.env.MOCK_RECIPES = "1";
  routes = await loadRoutes();
});

after(() => {
  routes?.runtime.closeStore();
  process.env = savedEnv;
  rmSync(dataDir, { recursive: true, force: true });
});

async function createProject(name = "Ridgeline bottle, October"): Promise<string> {
  const response = await routes.projects.POST(json("/api/projects", { name }));
  assert.equal(response.status, 201);
  return ((await response.json()) as { project: { id: string } }).project.id;
}

describe("settings", () => {
  test("keys are written to a 0600 file and never appear in any settings response", async () => {
    const saved = await routes.keys.POST(json("/api/settings/keys", { comfyApiKey: FAKE_COMFY, anthropicApiKey: FAKE_ANTHROPIC, llmModel: "claude-opus-5-5" }));
    assert.equal(saved.status, 200);
    const savedText = await saved.text();
    assert.ok(!savedText.includes(FAKE_COMFY) && !savedText.includes(FAKE_ANTHROPIC), "keys POST echoed a key");

    const mode = statSync(join(dataDir, "secrets.json")).mode & 0o777;
    assert.equal(mode, 0o600);

    const response = await routes.settings.GET();
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.ok(!text.includes(FAKE_COMFY), "settings GET contains the Comfy key");
    assert.ok(!text.includes(FAKE_ANTHROPIC), "settings GET contains the Anthropic key");
    const body = JSON.parse(text) as { keys: { comfyApiKey: { present: boolean; source: string }; anthropicApiKey: { present: boolean }; llmModel: { value: string } } };
    assert.deepEqual(body.keys.comfyApiKey, { present: true, source: "settings" });
    assert.equal(body.keys.anthropicApiKey.present, true);
    assert.equal(body.keys.llmModel.value, "claude-opus-5-5");

    const updated = await routes.settings.PUT(json("/api/settings", { autoApprove: true, monthlyBudgetUsd: 2, budgetResetDay: 15 }, "PUT"));
    const updatedText = await updated.text();
    assert.equal(updated.status, 200);
    assert.ok(!updatedText.includes(FAKE_COMFY) && !updatedText.includes(FAKE_ANTHROPIC));
    const settings = JSON.parse(updatedText) as SettingsBody;
    assert.equal(settings.workspace.autoApprove, true);
    assert.equal(settings.spend.limitUsd, 2);
    assert.equal(settings.spend.period.resetDay, 15);
    assert.equal(settings.spend.effectiveLimitUsd, 0, "no operator ceiling means no paid runs");
    assert.equal(settings.creditsPerUsd, 210);

    // Clear the keys so the rest of the suite runs offline on the mock executor.
    const cleared = await routes.keys.POST(json("/api/settings/keys", { comfyApiKey: null, anthropicApiKey: "" }));
    const status = (await cleared.json()) as { keys: { comfyApiKey: { present: boolean }; anthropicApiKey: { present: boolean } } };
    assert.equal(status.keys.comfyApiKey.present, false);
    assert.equal(status.keys.anthropicApiKey.present, false);
  });

  test("rejects non-JSON writes and unknown fields", async () => {
    const plain = await routes.keys.POST(new Request(url("/api/settings/keys"), { method: "POST", body: "x" }));
    assert.equal(plain.status, 415);
    const extra = await routes.settings.PUT(json("/api/settings", { theme: "dark" }, "PUT"));
    assert.equal(extra.status, 400);
    const ceiling = await routes.settings.PUT(json("/api/settings", { budgetResetDay: 31 }, "PUT"));
    assert.equal(ceiling.status, 400, "the reset day is 1 to 28");
    const operator = await routes.settings.PUT(json("/api/settings", { ceilingUsd: 100 }, "PUT"));
    assert.equal(operator.status, 400, "the operator ceiling is not a setting");
  });

  test("add to this month raises only this period, once per id, never past the operator ceiling", async () => {
    const before = (await (await routes.settings.GET()).json()) as SettingsBody;
    const periodKey = before.spend.period.key;
    const off = await routes.budget.POST(json("/api/settings/budget", { id: randomUUID(), periodKey, amountUsd: 1 }));
    assert.equal(off.status, 400, "a zero operator ceiling refuses every extension");
    process.env.GENERATION_ALLOWANCE_USD = "3";
    try {
      const id = randomUUID();
      const added = await routes.budget.POST(json("/api/settings/budget", { id, periodKey, amountUsd: 0.5 }));
      assert.equal(added.status, 201);
      const view = (await added.json()) as SettingsBody;
      assert.equal(view.spend.extensionUsd, 0.5);
      assert.equal(view.spend.effectiveLimitUsd, 2.5);
      assert.equal(view.spend.ceilingUsd, 3);
      const again = await routes.budget.POST(json("/api/settings/budget", { id, periodKey, amountUsd: 0.5 }));
      assert.equal(again.status, 200);
      assert.equal(((await again.json()) as SettingsBody).spend.extensionUsd, 0.5, "a repeated click adds once");
      const over = await routes.budget.POST(json("/api/settings/budget", { id: randomUUID(), periodKey, amountUsd: 1 }));
      assert.equal(over.status, 400);
      assert.match(((await over.json()) as { error: string }).error, /At most \$0\.50/);
      const stale = await routes.budget.POST(json("/api/settings/budget", { id: randomUUID(), periodKey: "2001-01-01", amountUsd: 0.1 }));
      assert.equal(stale.status, 409);
      const tiny = await routes.budget.POST(json("/api/settings/budget", { id: randomUUID(), periodKey, amountUsd: 1e-9 }));
      assert.equal(tiny.status, 400);
      assert.deepEqual(await tiny.json(), { error: "Enter at least $0.01 to add to this month." });
      const crossSite = await routes.budget.POST(
        new Request(url("/api/settings/budget"), {
          method: "POST",
          headers: { "content-type": "application/json", origin: "https://example.com", "sec-fetch-site": "cross-site" },
          body: JSON.stringify({ id: randomUUID(), periodKey, amountUsd: 0.1 }),
        }),
      );
      assert.equal(crossSite.status, 403);
    } finally {
      delete process.env.GENERATION_ALLOWANCE_USD;
    }
    const ceilingOff = (await (await routes.settings.GET()).json()) as SettingsBody;
    assert.equal(ceilingOff.spend.effectiveLimitUsd, 0, "the extension never outlives a zero ceiling");
    const tool = await routes.workspaceTools.POST(json("/api/tools/extend_budget", {}), params({ name: "extend_budget" }));
    assert.equal(tool.status, 404, "extending is not a tool");
  });
});

describe("projects and tools", () => {
  test("creates, lists, and reads a project with its state", async () => {
    const id = await createProject();
    const list = (await (await routes.projects.GET()).json()) as { projects: { id: string; assetCount: number }[] };
    assert.ok(list.projects.some((project) => project.id === id));
    const state = await routes.project.GET(new Request(url(`/api/projects/${id}`)), params({ id }));
    assert.equal(state.status, 200);
    const body = (await state.json()) as { project: { name: string }; targets: object; exports: unknown[]; autoApprove: boolean };
    assert.equal(body.project.name, "Ridgeline bottle, October");
    assert.deepEqual(body.targets, {});
    assert.deepEqual(body.exports, []);

    const missing = await routes.project.GET(new Request(url("/api/projects/x")), params({ id: "not-an-id" }));
    assert.equal(missing.status, 404);
    const unknown = randomUUID();
    assert.equal((await routes.project.GET(new Request(url(`/api/projects/${unknown}`)), params({ id: unknown }))).status, 404);
    const invalid = await routes.projects.POST(json("/api/projects", { name: "" }));
    assert.equal(invalid.status, 400);
  });

  test("creates projects only in an installed App, under a valid parent, and seeds one from an inbound context", async () => {
    const unknownApp = await routes.projects.POST(json("/api/projects", { name: "Jingle", appId: "jingle-maker" }));
    assert.equal(unknownApp.status, 400);
    assert.match(((await unknownApp.json()) as { error: string }).error, /no installed App "jingle-maker"/);

    const parentId = await createProject("Autumn campaign");
    const child = await routes.projects.POST(json("/api/projects", { name: "Cup holder ad", parentProjectId: parentId }));
    assert.equal(child.status, 201);
    const { project } = (await child.json()) as { project: { id: string; ownerId: string; parentProjectId: string } };
    assert.equal(project.parentProjectId, parentId);
    assert.equal(project.ownerId, "local");
    const orphan = await routes.projects.POST(json("/api/projects", { name: "Orphan", parentProjectId: randomUUID() }));
    assert.equal(orphan.status, 404);

    const cycle = await routes.project.PATCH(json(`/api/projects/${parentId}`, { parentProjectId: project.id }, "PATCH"), params({ id: parentId }));
    assert.equal(cycle.status, 400);
    const moved = await routes.project.PATCH(json(`/api/projects/${project.id}`, { parentProjectId: null }, "PATCH"), params({ id: project.id }));
    assert.equal(moved.status, 200);
    assert.equal(((await moved.json()) as { project: { parentProjectId: string | null } }).project.parentProjectId, null);

    const brief = { productSummary: "Ridgeline 32 oz insulated bottle", audience: "Commuters", platforms: ["TikTok"], tone: "Warm and direct" };
    const seeded = await routes.projects.POST(json("/api/projects", { name: "From example", inbound: { brief, source: { kind: "gallery", ref: "ridgeline-bottle-launch" } } }));
    assert.equal(seeded.status, 201);
    const body = (await seeded.json()) as { project: { brief: { tone: string }; origin: { kind: string } }; links: unknown[] };
    assert.equal(body.project.brief.tone, "Warm and direct");
    assert.equal(body.project.origin.kind, "gallery");
    assert.deepEqual(body.links, []);
  });

  test("a tool that names only a content piece is held to the piece's project on a project route", async () => {
    const post = async (name: string) => {
      const response = await routes.projects.POST(json("/api/projects", { name, appId: "social-post" }));
      assert.equal(response.status, 201);
      return ((await response.json()) as { project: { id: string } }).project.id;
    };
    const mine = await post("My post");
    const theirs = await post("Another post");
    const tool = (projectId: string, name: string, input: Record<string, unknown>) =>
      routes.tools.POST(json(`/api/projects/${projectId}/tools/${name}`, input), params({ id: projectId, name }));
    const saved = await tool(theirs, "social_post_save_copy", { projectId: theirs, copy: { caption: "Cold at five.", visual: "A bottle on a desk." } });
    assert.equal(saved.status, 200);
    const contentId = ((await saved.json()) as { post: { id: string } }).post.id;
    for (const [name, input] of [
      ["social_post_export", { contentId }],
      ["social_post_propose_still", { contentId, aspectRatio: "4:5" }],
      ["approve", { kind: "slot", contentId, slot: "4:5", assetId: randomUUID() }],
      ["list_document_versions", { kind: "piece", subjectId: contentId }],
    ] as const) {
      const refused = await tool(mine, name, input);
      assert.equal(refused.status, 400, name);
      assert.match(((await refused.json()) as { error: string }).error, /belongs to another project/, name);
    }
    const own = await tool(theirs, "list_document_versions", { kind: "piece", subjectId: contentId });
    assert.equal(own.status, 200);
  });

  test("runs roster tools, refuses the gate tool and other projects' input", async () => {
    const id = await createProject("Avery tests");
    const brief = { productSummary: "Ridgeline 32 oz insulated bottle", audience: "Commuters", platforms: ["TikTok"], tone: "Warm and direct" };
    const saved = await routes.tools.POST(json(`/api/projects/${id}/tools/save_brief`, { projectId: id, brief }), params({ id, name: "save_brief" }));
    assert.equal(saved.status, 200);
    assert.equal(((await saved.json()) as { brief: { tone: string } }).brief.tone, "Warm and direct");

    const gate = await routes.tools.POST(json(`/api/projects/${id}/tools/submit_proposal`, {}), params({ id, name: "submit_proposal" }));
    assert.equal(gate.status, 404);
    const nope = await routes.workspaceTools.POST(json("/api/tools/nope", {}), params({ name: "nope" }));
    assert.equal(nope.status, 404);
    const other = await routes.tools.POST(json(`/api/projects/${id}/tools/save_brief`, { projectId: randomUUID(), brief }), params({ id, name: "save_brief" }));
    assert.equal(other.status, 400);
    const bad = await routes.tools.POST(json(`/api/projects/${id}/tools/save_brief`, { projectId: id }), params({ id, name: "save_brief" }));
    assert.equal(bad.status, 400);

    const recipes = (await (await routes.recipes.GET(new Request(url("/api/recipes?capability=text_to_image")))).json()) as { recipes: { id: string; available: boolean }[] };
    assert.ok(recipes.recipes.some((recipe) => recipe.id === "mock-text-to-image" && recipe.available));
    const library = (await (await routes.library.GET(new Request(url("/api/library")))).json()) as { items: unknown[] };
    assert.deepEqual(library.items, []);
  });

  test("a character's provider voice is set and cleared through the tool routes, and the project view carries it", async () => {
    const id = await createProject("Avery's voice");
    const call = async (name: string, input: unknown, projectId?: string) =>
      projectId
        ? routes.tools.POST(json(`/api/projects/${projectId}/tools/${name}`, input), params({ id: projectId, name }))
        : routes.workspaceTools.POST(json(`/api/tools/${name}`, input), params({ name }));
    const saved = await call("save_character_bible", { projectId: id, bible: averyBible() }, id);
    assert.equal(saved.status, 200);
    const characterId = ((await saved.json()) as { character: { id: string } }).character.id;
    const voice = { provider: "fishaudio", id: "933563129e564b19a115bedd57b7406a", label: "Sarah" };
    const view = async () =>
      ((await (await routes.project.GET(new Request(url(`/api/projects/${id}`)), params({ id }))).json()) as {
        characters: { item: { bible: { references: { providerVoice: unknown } } } }[];
      }).characters[0].item.bible.references.providerVoice;

    assert.equal(await view(), null);
    assert.equal((await call("set_character_voice", { characterId, voice }, id)).status, 200);
    assert.deepEqual(await view(), voice);
    const bad = await call("set_character_voice", { characterId, voice: { ...voice, id: "not an id" } });
    assert.equal(bad.status, 400);
    assert.match(JSON.stringify(await bad.json()), /A voice id is 1 to 64 letters, digits, underscores, or hyphens/);
    assert.deepEqual(await view(), voice);
    assert.equal((await call("set_character_voice", { characterId, voice: null })).status, 200);
    assert.equal(await view(), null);
  });
});

describe("generation gate, jobs, and assets", () => {
  test("the card's recipe selector: options, a server re-render, and the project preference over HTTP", async () => {
    const id = await createProject("Selector check");
    const proposed = await routes.tools.POST(
      json(`/api/projects/${id}/tools/propose_candidates`, { projectId: id, capability: "text_to_image", prompt: "A bottle on a gym bench", count: 1 }),
      params({ id, name: "propose_candidates" }),
    );
    const proposal = (await proposed.json()) as { id: string; recipeId: string; spec: { kind: string }; prompt: string };
    assert.equal(proposal.spec.kind, "free");

    const listed = await routes.recipeOptions.GET(new Request(url(`/api/projects/${id}/recipe-options?capability=text_to_image&references=0`)), params({ id }));
    assert.equal(listed.status, 200);
    const options = (await listed.json()) as { options: { id: string; fits: boolean }[]; preference: string | null };
    assert.ok(options.options.some((option) => option.id === "mock-text-to-image" && option.fits), "no key: only the mock is offered");
    assert.ok(options.options.every((option) => option.id.startsWith("mock-")), "nothing needing a key is offered");
    assert.equal(options.preference, null);

    const rerendered = await routes.rerender.POST(json(`/api/projects/${id}/proposals/rerender`, { proposal, recipeId: "mock-text-to-image", count: 2 }), params({ id }));
    assert.equal(rerendered.status, 200);
    const next = (await rerendered.json()) as { id: string; count: number; prompt: string };
    assert.notEqual(next.id, proposal.id);
    assert.equal(next.count, 2);
    assert.equal(next.prompt, proposal.prompt);
    const wrongProject = await routes.rerender.POST(json(`/api/projects/${randomUUID()}/proposals/rerender`, { proposal, recipeId: "mock-text-to-image" }), params({ id: randomUUID() }));
    assert.equal(wrongProject.status, 400);
    const keyed = await routes.rerender.POST(json(`/api/projects/${id}/proposals/rerender`, { proposal, recipeId: "z-image-turbo-t2i" }), params({ id }));
    assert.equal(keyed.status, 400, "a recipe that needs a key is refused");
    assert.equal((await routes.tools.POST(json(`/api/projects/${id}/tools/rerender_proposal`, { proposal, recipeId: "mock-text-to-image" }), params({ id, name: "rerender_proposal" }))).status, 404, "internal tools have their own routes");

    const preferred = await routes.tools.POST(
      json(`/api/projects/${id}/tools/set_recipe_preference`, { projectId: id, capability: "text_to_image", recipeId: "mock-text-to-image" }),
      params({ id, name: "set_recipe_preference" }),
    );
    assert.equal(preferred.status, 200);
    const after = (await (await routes.recipeOptions.GET(new Request(url(`/api/projects/${id}/recipe-options?capability=text_to_image`)), params({ id }))).json()) as { preference: string | null };
    assert.equal(after.preference, "mock-text-to-image");
  });

  test("cancel on the gate refuses a proposal moved to another project: a chain in project A is not reachable from B", async () => {
    const victim = await createProject("Chain owner");
    const attacker = await createProject("Other project");
    const proposed = await routes.tools.POST(
      json(`/api/projects/${attacker}/tools/propose_candidates`, { projectId: attacker, capability: "text_to_image", recipeId: "mock-text-to-image", prompt: "A bottle on a counter.", count: 1 }),
      params({ id: attacker, name: "propose_candidates" }),
    );
    const proposal = (await proposed.json()) as { id: string; projectId: string };
    // A's chain was started by a candidate of this proposal id (the body is what an attacker copies).
    const store = routes.runtime.getStore();
    const now = Date.now();
    const segment = (index: number) => ({ index, requestId: randomUUID(), retryRequestId: randomUUID(), startSeconds: (index - 1) * 4.917, durationSeconds: 5, line: "", prompt: "A bottle on a counter.", reserveUsd: 0 });
    const chain = store.chains.add({
      id: randomUUID(),
      requestId: candidateRequestId(proposal.id, 0),
      projectId: victim,
      ownerId: "local",
      recipe: MOCK_RECIPES.find((recipe) => recipe.capability === "image_to_video")!,
      drive: "first_frame",
      totalSeconds: 9.92,
      overlapSeconds: 0.083,
      inputs: [{ role: "image1", assetId: randomUUID(), sha256: "a".repeat(64) }],
      images: ["media/missing.png"],
      spine: null,
      target: { kind: "loose" },
      spec: { kind: "free", prompt: "A bottle on a counter." },
      segments: [segment(1), segment(2)],
      status: "paused",
      notice: "Paused before segment 1 of 2.",
      error: null,
      outputAssetId: null,
      revision: 0,
      createdAt: now,
      updatedAt: now,
    }).chain;
    const refused = await routes.submit.POST(json(`/api/projects/${attacker}/proposals/submit`, { proposal, cancel: true }), params({ id: attacker }));
    assert.equal(refused.status, 409, await refused.clone().text());
    const after = store.chains.getRequired(chain.id);
    assert.equal(after.status, "paused", "A's chain was not canceled");
    assert.equal(after.error, null);
  });

  test("a mock proposal goes through the gate, jobs finish, and the asset streams with ranges", async () => {
    const id = await createProject("Gate check");
    const proposed = await routes.tools.POST(
      json(`/api/projects/${id}/tools/propose_candidates`, {
        projectId: id,
        capability: "text_to_image",
        recipeId: "mock-text-to-image",
        prompt: "3/4 view headshot of Avery Lane, early 30s, light freckles, soft window light",
        count: 2,
      }),
      params({ id, name: "propose_candidates" }),
    );
    assert.equal(proposed.status, 200);
    const proposal = (await proposed.json()) as { id: string; projectId: string; estimate: { kind: string }; count: number };
    assert.equal(proposal.estimate.kind, "free");

    const otherProject = await createProject("Other");
    const wrong = await routes.submit.POST(json(`/api/projects/${otherProject}/proposals/submit`, { proposal }), params({ id: otherProject }));
    assert.equal(wrong.status, 400);

    const submitted = await routes.submit.POST(json(`/api/projects/${id}/proposals/submit`, { proposal }), params({ id }));
    assert.equal(submitted.status, 200);
    const results = ((await submitted.json()) as { results: { outcome: string }[] }).results;
    assert.equal(results.length, 2);
    assert.ok(results.every((result) => ["started", "existing", "completed"].includes(result.outcome)));

    let assetIds: string[] = [];
    for (let attempt = 0; attempt < 60; attempt++) {
      const jobs = (await (await routes.jobs.GET(new Request(url(`/api/projects/${id}/jobs`)), params({ id }))).json()) as {
        unfinished: unknown[];
        recent: { status: string; outputs?: string[] }[];
      };
      if (jobs.unfinished.length === 0 && jobs.recent.length === 2) {
        assert.ok(jobs.recent.every((job) => job.status === "completed"));
        assetIds = jobs.recent.flatMap((job) => job.outputs ?? []);
        break;
      }
      await new Promise((done) => setTimeout(done, 250));
    }
    assert.equal(assetIds.length, 2, "mock jobs did not finish");

    // Regenerate with (F3) finds its project from the asset: another project's route refuses it.
    const regenerate = (project: string, input: Record<string, unknown>) =>
      routes.tools.POST(json(`/api/projects/${project}/tools/regenerate_with`, { assetId: assetIds[0], recipeId: "mock-text-to-image", ...input }), params({ id: project, name: "regenerate_with" }));
    assert.equal((await regenerate(otherProject, {})).status, 400, "no projectId in the input: the output's project is checked");
    assert.equal((await regenerate(otherProject, { projectId: otherProject })).status, 400, "a projectId that is not the asset's is refused");
    const own = await regenerate(id, { projectId: id });
    assert.equal(own.status, 200);
    assert.equal(((await own.json()) as { projectId: string }).projectId, id);

    // Submitting the same proposal again never runs it twice.
    const again = await routes.submit.POST(json(`/api/projects/${id}/proposals/submit`, { proposal }), params({ id }));
    const repeat = ((await again.json()) as { results: { outcome: string }[] }).results;
    assert.ok(repeat.every((result) => result.outcome === "existing"));

    const assetId = assetIds[0];
    const full = await routes.asset.GET(new Request(url(`/api/assets/${assetId}`)), params({ id: assetId }));
    assert.equal(full.status, 200);
    assert.equal(full.headers.get("accept-ranges"), "bytes");
    const size = (await full.arrayBuffer()).byteLength;
    assert.ok(size > 10);
    const partial = await routes.asset.GET(new Request(url(`/api/assets/${assetId}`), { headers: { range: "bytes=0-9" } }), params({ id: assetId }));
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get("content-range"), `bytes 0-9/${size}`);
    assert.equal((await partial.arrayBuffer()).byteLength, 10);
    const head = await routes.asset.HEAD(new Request(url(`/api/assets/${assetId}`), { method: "HEAD" }), params({ id: assetId }));
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("content-length"), String(size));
    const poster = await routes.asset.GET(new Request(url(`/api/assets/${assetId}?poster`)), params({ id: assetId }));
    assert.equal(poster.status, 404, "stills have no poster");

    const state = (await (await routes.project.GET(new Request(url(`/api/projects/${id}`)), params({ id }))).json()) as {
      targets: Record<string, { kind: string }>;
      recipes: Record<string, string>;
    };
    assert.equal(state.targets[assetId].kind, "loose");
    assert.equal(state.recipes[assetId], "mock-text-to-image");

    const listed = (await (await routes.assets.GET(new Request(url(`/api/assets?projectId=${id}&kind=image`)))).json()) as { assets: { id: string }[] };
    assert.equal(listed.assets.length, 2);

    const archived = await routes.workspaceTools.POST(json("/api/tools/archive_asset", { assetId }), params({ name: "archive_asset" }));
    assert.equal(archived.status, 200);
    const inArchive = (await (await routes.assets.GET(new Request(url("/api/assets?state=archived")))).json()) as { assets: { id: string }[] };
    assert.deepEqual(inArchive.assets.map((asset) => asset.id), [assetId]);

    const usage = await routes.usage.GET(new Request(url(`/api/assets/${assetId}/usage`)), params({ id: assetId }));
    assert.equal(usage.status, 200);
    const usageBody = (await usage.json()) as { usage: unknown[]; affected: string[] };
    assert.equal(usageBody.affected.length, usageBody.usage.length);

    const deleted = await routes.workspaceTools.POST(json("/api/tools/delete_asset_everywhere", { assetId, confirm: true }), params({ name: "delete_asset_everywhere" }));
    assert.equal(deleted.status, 200);
    const gone = await routes.asset.GET(new Request(url(`/api/assets/${assetId}`)), params({ id: assetId }));
    assert.equal(gone.status, 404);
  });
});

describe("chat", () => {
  test("streams assistant events as server-sent events and stores nothing secret", async () => {
    const id = await createProject("Chat check");
    const response = await routes.chat.POST(json(`/api/projects/${id}/chat`, { message: "Hi, I sell the Ridgeline 32 oz bottle." }), params({ id }));
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /^text\/event-stream/);
    const parser = createSseParser();
    const messages = [...parser.push(await response.text()), ...parser.flush()];
    assert.ok(messages.length >= 1);
    const last = JSON.parse(messages.at(-1)!.data) as { type: string; message?: string };
    assert.equal(messages.at(-1)!.event, last.type);
    // No Anthropic key is configured in this workspace, so the turn ends with an error event.
    assert.equal(last.type, "error");

    const history = await routes.chat.GET(new Request(url(`/api/projects/${id}/chat`)), params({ id }));
    assert.equal(history.status, 200);
    const empty = await routes.chat.POST(json(`/api/projects/${id}/chat`, { message: "  " }), params({ id }));
    assert.equal(empty.status, 400);
  });
});

describe("connection check", () => {
  const key = "comfy-fake-key-9b2c";
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  test("reports status and credits (cents times 2.11) and never the key", async () => {
    const { checkComfyConnection } = await import("@/app/api/_lib/connection");
    const seen: string[] = [];
    const fake = (async (input: string | URL | Request, init?: RequestInit) => {
      seen.push(`${String(input)} ${new Headers(init?.headers).get("x-api-key") === key}`);
      return String(input).endsWith("/billing/balance")
        ? reply(200, { effective_balance_cents: 1000, cloud_credit_balance_cents: 600, prepaid_balance_cents: 400 })
        : reply(200, { status: "active", email: "avery@example.com" });
    }) as typeof fetch;
    const result = await checkComfyConnection(key, fake, 1);
    assert.deepEqual(seen.sort(), ["https://cloud.comfy.org/api/billing/balance true", "https://cloud.comfy.org/api/user true"]);
    assert.equal(result.ok, true);
    assert.equal(result.status, "active");
    assert.equal(result.credits, 2110);
    assert.equal(result.cloudCredits, 1266);
    assert.equal(result.prepaidCredits, 844);
    assert.match(result.message, /2,110 credits/);
    assert.ok(!JSON.stringify(result).includes(key));
  });

  test("failures become readable messages", async () => {
    const { checkComfyConnection } = await import("@/app/api/_lib/connection");
    const denied = await checkComfyConnection(key, (async () => reply(401, { error: "nope" })) as typeof fetch);
    assert.equal(denied.ok, false);
    assert.match(denied.message, /did not accept this API key/);
    const offline = await checkComfyConnection(key, (async () => { throw new Error(`boom ${key}`); }) as typeof fetch);
    assert.match(offline.message, /could not be reached/);
    assert.ok(!JSON.stringify(offline).includes(key));
    const garbled = await checkComfyConnection(key, (async () => reply(200, { nothing: true })) as typeof fetch);
    assert.match(garbled.message, /not understood/);
    const none = await checkComfyConnection(undefined, (async () => assert.fail("no request without a key")) as typeof fetch);
    assert.equal(none.configured, false);
  });

  test("the route answers without a key and without a network call", async () => {
    const route = await import("@/app/api/settings/connection/route");
    const response = await route.GET();
    assert.equal(response.status, 200);
    const body = (await response.json()) as { configured: boolean; ok: boolean };
    assert.deepEqual([body.configured, body.ok], [false, false]);
  });
});

describe("cut order", () => {
  test("set_cut_order reorders the cut and refuses shots from elsewhere", async () => {
    const id = await createProject("Order check");
    const beat = (visual: string) => ({ type: "broll", purpose: "proof", visual, productVisible: true });
    const script = await routes.tools.POST(
      json(`/api/projects/${id}/tools/save_script`, { projectId: id, title: "Ridgeline order", beats: [beat("Bottle on the counter"), beat("Bottle in a cup holder"), beat("Bottle on a gym bench")] }),
      params({ id, name: "save_script" }),
    );
    const scriptId = ((await script.json()) as { script: { id: string } }).script.id;
    const planned = await routes.tools.POST(json(`/api/projects/${id}/tools/plan_shots`, { projectId: id, scriptId }), params({ id, name: "plan_shots" }));
    const content = (await planned.json()) as { id: string; cut: { order: string[] } };
    const reversed = [...content.cut.order].reverse();
    const ordered = await routes.tools.POST(json(`/api/projects/${id}/tools/set_cut_order`, { contentId: content.id, shotIds: reversed }), params({ id, name: "set_cut_order" }));
    assert.equal(ordered.status, 200);
    assert.deepEqual(((await ordered.json()) as { cut: { order: string[] } }).cut.order, reversed);
    const foreign = await routes.tools.POST(json(`/api/projects/${id}/tools/set_cut_order`, { contentId: content.id, shotIds: [randomUUID(), ...reversed.slice(1)] }), params({ id, name: "set_cut_order" }));
    assert.equal(foreign.status, 400);
    const partial = await routes.tools.POST(json(`/api/projects/${id}/tools/set_cut_order`, { contentId: content.id, shotIds: reversed.slice(1) }), params({ id, name: "set_cut_order" }));
    assert.equal(partial.status, 400);
  });
});

describe("partial script saves", () => {
  test("save_script appends over the route and refuses append without a scriptId as a 400", async () => {
    const id = await createProject("Append check");
    const beat = (visual: string) => ({ type: "broll", purpose: "proof", visual });
    const save = (input: Record<string, unknown>) => routes.tools.POST(json(`/api/projects/${id}/tools/save_script`, { projectId: id, title: "Ridgeline chapters", ...input }), params({ id, name: "save_script" }));
    const first = (await (await save({ beats: [beat("Bottle on the counter")] })).json()) as { script: { id: string; version: number } };
    const appended = await save({ mode: "append", scriptId: first.script.id, baseVersion: first.script.version, beats: [beat("Bottle in a cup holder")] });
    assert.equal(appended.status, 200);
    const body = (await appended.json()) as { script: { version: number; beats: { index: number; visual: string }[] } };
    assert.deepEqual([body.script.version, body.script.beats.map((entry) => entry.visual)], [2, ["Bottle on the counter", "Bottle in a cup holder"]]);
    const orphan = await save({ mode: "append", beats: [beat("Bottle on a gym bench")] });
    assert.equal(orphan.status, 400);
    assert.match(((await orphan.json()) as { error: string }).error, /^Mode "append" changes a saved script/);
  });
});

describe("a Short's script", () => {
  test("adding a beat to a derived Short's script is a 400 with a clear message, not a 500", async () => {
    const id = await createProject("Short script check");
    const store = routes.runtime.getStore();
    const now = Date.now();
    const beats = ridgelineBeats().slice(0, 3).map((beat) => ({ ...beat, durationSeconds: 5 }));
    const videoScript = store.scripts.create(createScript(randomUUID(), id, "Carry-on", beats, now));
    let video = planShots(randomUUID(), videoScript, videoScript.title, now, randomUUID, "full", "video");
    for (const beat of videoScript.beats) {
      const stillId = randomUUID();
      video = approveCandidate(addCandidates(video, beat.index, "still", [stillId], now), beat.index, "still", stillId, now).content;
    }
    store.content.create(video);
    // A regenerate pick only needs the Video's approved still to be active.
    const findAsset = () => ({ state: { state: "active" } }) as Asset;
    const derived = deriveShort({ id: randomUUID(), scriptId: randomUUID(), source: video, sourceScript: videoScript, picks: [{ beatIndex: 2, path: "regenerate" }], title: "Hook", now, newId: randomUUID, findAsset });
    const script = store.scripts.create(derived.script);
    store.content.create(derived.content);

    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const shortBeats = script.beats.map(({ index, ...beat }) => beat);
    const save = (next: unknown[]) =>
      routes.tools.POST(json(`/api/projects/${id}/tools/save_script`, { projectId: id, scriptId: script.id, baseVersion: script.version, title: script.title, beats: next }), params({ id, name: "save_script" }));
    const added = await save([...shortBeats, shortBeats[0]]);
    assert.equal(added.status, 400);
    assert.deepEqual(await added.json(), { error: "A Short's beats come from its Video; derive a new Short to change which beats it has." });
    const kept = await save(shortBeats.map((beat) => ({ ...beat, onScreenText: "Pack it once" })));
    assert.equal(kept.status, 200);
    assert.deepEqual(((await kept.json()) as { updatedContentIds: string[] }).updatedContentIds, [derived.content.id]);
  });
});

describe("regenerate from here", () => {
  test("reset_shots withdraws approvals from a beat on and keeps candidates", async () => {
    const id = await createProject("Regenerate check");
    const beat = (visual: string) => ({ type: "broll", purpose: "proof", visual, productVisible: false });
    const script = await routes.tools.POST(
      json(`/api/projects/${id}/tools/save_script`, { projectId: id, title: "Ridgeline regenerate", beats: [beat("A bright kitchen counter by a window"), beat("A car interior at dusk")] }),
      params({ id, name: "save_script" }),
    );
    const scriptId = ((await script.json()) as { script: { id: string } }).script.id;
    const content = (await (await routes.tools.POST(json(`/api/projects/${id}/tools/plan_shots`, { projectId: id, scriptId }), params({ id, name: "plan_shots" }))).json()) as { id: string };
    const proposal = await (await routes.tools.POST(json(`/api/projects/${id}/tools/compose_still`, { contentId: content.id, beatIndex: 2, count: 1 }), params({ id, name: "compose_still" }))).json();
    await routes.submit.POST(json(`/api/projects/${id}/proposals/submit`, { proposal }), params({ id }));
    let stillId: string | undefined;
    for (let attempt = 0; attempt < 60 && !stillId; attempt++) {
      const jobs = (await (await routes.jobs.GET(new Request(url(`/api/projects/${id}/jobs`)), params({ id }))).json()) as { unfinished: unknown[]; recent: { outputs?: string[] }[] };
      if (jobs.unfinished.length === 0) stillId = jobs.recent[0]?.outputs?.[0];
      else await new Promise((done) => setTimeout(done, 250));
    }
    assert.ok(stillId, "mock still did not finish");
    const approved = await routes.tools.POST(json(`/api/projects/${id}/tools/approve`, { kind: "still", assetId: stillId, contentId: content.id, beatIndex: 2 }), params({ id, name: "approve" }));
    assert.equal(approved.status, 200);

    const reset = await routes.tools.POST(json(`/api/projects/${id}/tools/reset_shots`, { contentId: content.id, fromBeatIndex: 1 }), params({ id, name: "reset_shots" }));
    assert.equal(reset.status, 200);
    const body = (await reset.json()) as { resetBeats: number[]; content: { shots: { still: { state: string; candidateIds?: string[] } }[] } };
    assert.deepEqual(body.resetBeats, [2]);
    assert.equal(body.content.shots[1].still.state, "open");
    assert.deepEqual(body.content.shots[1].still.candidateIds, [stillId]);
    const missing = await routes.tools.POST(json(`/api/projects/${id}/tools/reset_shots`, { contentId: content.id, fromBeatIndex: 9 }), params({ id, name: "reset_shots" }));
    assert.equal(missing.status, 404);
  });
});

describe("real photos as references", () => {
  async function upload(projectId: string, name: string, as?: "sheet", size = { width: 600, height: 900 }) {
    const sharp = (await import("sharp")).default;
    const png = await sharp({ create: { ...size, channels: 3, background: { r: 180, g: 140, b: 120 } } }).png().toBuffer();
    const form = new FormData();
    form.set("image", new File([new Uint8Array(png)], name, { type: "image/png" }));
    form.set("projectId", projectId);
    const uploads = await import("@/app/api/uploads/route");
    return uploads.POST(new Request(url(`/api/uploads${as ? `?as=${as}` : ""}`), { method: "POST", body: form }));
  }

  test("an uploaded photo locks as the face and feeds compose_still; an uploaded sheet is approved", async () => {
    const { averyBible, ridgelineBeats } = await import("./support/domain-fixtures");
    const id = await createProject("Founder photos");
    const saved = await routes.tools.POST(
      json(`/api/projects/${id}/tools/save_character_bible`, { projectId: id, wardrobe: "Navy blazer over a white tee", bible: averyBible() }),
      params({ id, name: "save_character_bible" }),
    );
    assert.equal(saved.status, 200);
    const characterId = ((await saved.json()) as { character: { id: string } }).character.id;

    const photo = await upload(id, "founder-portrait.png");
    assert.equal(photo.status, 201);
    const asset = ((await photo.json()) as { asset: { id: string; kind: string; provenance: { source: string; name: string } } }).asset;
    assert.deepEqual([asset.kind, asset.provenance.source, asset.provenance.name], ["image", "upload", "founder-portrait.png"]);

    const locked = await routes.tools.POST(json(`/api/projects/${id}/tools/select_reference`, { characterId, slot: "face", assetId: asset.id }), params({ id, name: "select_reference" }));
    assert.equal(locked.status, 200);
    assert.equal(((await locked.json()) as { character: { bible: { references: { faceAssetId: string } } } }).character.bible.references.faceAssetId, asset.id);

    const script = await routes.tools.POST(json(`/api/projects/${id}/tools/save_script`, { projectId: id, title: "Founder ad", beats: ridgelineBeats() }), params({ id, name: "save_script" }));
    const scriptId = ((await script.json()) as { script: { id: string; beats: { type: string; index: number }[] } }).script;
    const content = (await (await routes.tools.POST(json(`/api/projects/${id}/tools/plan_shots`, { projectId: id, scriptId: scriptId.id }), params({ id, name: "plan_shots" }))).json()) as { id: string };
    const talking = scriptId.beats.find((beat) => beat.type === "talking")!;
    const proposed = await routes.tools.POST(json(`/api/projects/${id}/tools/compose_still`, { contentId: content.id, beatIndex: talking.index, count: 1 }), params({ id, name: "compose_still" }));
    assert.equal(proposed.status, 200);
    const proposal = (await proposed.json()) as { references: { assetId: string }[]; recipeId: string };
    assert.ok(proposal.references.some((reference) => reference.assetId === asset.id), "the uploaded face is a reference");
    assert.match(proposal.recipeId, /^mock-/);
    const submitted = await routes.submit.POST(json(`/api/projects/${id}/proposals/submit`, { proposal }), params({ id }));
    assert.equal(submitted.status, 200);

    const sheetUpload = await upload(id, "own-sheet.png", "sheet", { width: 1600, height: 900 });
    assert.equal(sheetUpload.status, 201);
    const sheet = ((await sheetUpload.json()) as { asset: { id: string; kind: string } }).asset;
    assert.equal(sheet.kind, "sheet");
    const approved = await routes.tools.POST(json(`/api/projects/${id}/tools/approve`, { kind: "sheet", assetId: sheet.id, projectId: id, characterId }), params({ id, name: "approve" }));
    assert.equal(approved.status, 200);
    assert.equal(((await approved.json()) as { link: { sheetAssetId: string } }).link.sheetAssetId, sheet.id);

    // The same bytes as the locked face cannot be repurposed as a sheet.
    const reused = await upload(id, "founder-portrait.png", "sheet");
    assert.equal(reused.status, 409);
  });
});
