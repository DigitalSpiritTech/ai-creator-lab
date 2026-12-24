/**
 * Social Post (F13), the first content type added purely as a plugin: it exists only in its
 * package and the app's composition files, appears in the shell with no shell change, brings its
 * own tools, panels, and assistant, and runs brief, copy, a 4:5 still through the gate with the mock
 * executor, approval, and export.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import {
  SOCIAL_POST_APP,
  SOCIAL_POST_CONTENT_TYPE,
  SOCIAL_POST_PANELS,
  SOCIAL_POST_TOOLS,
  socialPostPlugin,
} from "@creator-lab/content-social-post";
import { copyText, normalizeCopy } from "@creator-lab/content-social-post/copy";
import { SOCIAL_POST_PANEL_COMPONENTS } from "@creator-lab/content-social-post/panels";
import { socialPostServerPlugin, socialPostStage, stillPrompt } from "@creator-lab/content-social-post/server";
import type { GenerationProposal } from "@creator-lab/core/domain/job";
import type { PluginPiece } from "@creator-lab/core/domain/piece";
import { createProject } from "@creator-lab/core/domain/project";
import type { PanelHost } from "@creator-lab/core/registry";
import { proposalAutoApproves } from "@/components/project/chat-panel";
import { WorkspacePanels } from "@/components/project/workspace-panels";
import { appPlugins } from "@/plugins/panels";
import { appChoices } from "@/plugins/registry";
import { serverDefinitions, serverPlugins } from "@/plugins/server";
import { AGENT_TOOLS, PLUGIN_TOOLS, TOOLS, type ToolContext, agentToolsFor, callTool, createGenerationContext, pluginScope } from "@/server/tools";
import { pluginPort } from "@/server/tools/plugins";
import { importImage } from "@/server/media/images";
import { startProject } from "@/server/tools/project";
import { scriptedModel, say } from "@/server/agent";
import { averyBible, generateAssets, ridgelineProduct, clock, tempStore } from "./support/domain-fixtures";
import { runTurn } from "./support/agent-harness";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const workflowsDir = fileURLToPath(new URL("../packages/recipes/workflows", import.meta.url));
const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function setup() {
  const context = tempStore();
  cleanups.push(context.cleanup);
  const now = clock();
  const tools: ToolContext = { store: context.store, now, newId: randomUUID, generation: createGenerationContext(context.store, { workflowsDir }) };
  return { ...context, now, tools };
}

async function run<T>(tools: ToolContext, name: string, input: Record<string, unknown>): Promise<T> {
  const result = await callTool(tools, name, input);
  if (!result.ok) throw new Error(`${name}: ${result.failure.code}: ${result.failure.message}`);
  return result.output as T;
}

const BRIEF = { productSummary: "Ridgeline 32 oz insulated bottle", audience: "Commuters who drive to work", platforms: ["Instagram"], tone: "Warm and direct" };
const COPY = {
  caption: "It fits my cup holder and it was still cold at five.",
  hashtags: ["#commute", "hydration", "#Commute"],
  callToAction: "Link in bio.",
  visual: "The bottle in a car cup holder, morning light through the windshield.",
};

describe("Social Post exists only as a plugin", () => {
  test("its id appears nowhere outside its package, the app's composition files, package manifests, docs, gallery examples, and tests", () => {
    const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean);
    const allowed = (file: string) =>
      file.startsWith("packages/content-social-post/") ||
      file.startsWith("tests/") ||
      file.startsWith("docs/") ||
      // A gallery example made in the Social Post App names its appId; an example.json is data the Gallery reads, not shell code.
      /^examples\/[^/]+\/example\.json$/.test(file) ||
      file.endsWith(".md") ||
      file.endsWith("package.json") ||
      file === "package-lock.json" ||
      [
        "apps/creator/src/plugins/installed.ts",
        "apps/creator/src/plugins/panels.tsx",
        "apps/creator/src/plugins/server.ts",
        "apps/creator/next.config.ts",
        // The acceptance smoke is a test: it drives a Social Post project over HTTP.
        "apps/creator/scripts/acceptance-smoke.ts",
      ].includes(file);
    const pattern = /social[-_]post|socialPost|SOCIAL_POST|Social Post/;
    const offenders = files.filter((file) => /\.(ts|tsx|mjs|cjs|js|json|css|sql)$/.test(file) && !allowed(file)).filter((file) => pattern.test(readFileSync(`${ROOT}/${file}`, "utf8")));
    assert.deepEqual(offenders, [], "the core shell, store, tools, and agent never name Social Post");
    // And the composition files do name it, so the check above is looking at the right repository.
    assert.match(readFileSync(`${ROOT}/apps/creator/src/plugins/installed.ts`, "utf8"), /socialPostPlugin/);
  });

  test("it appears in the shell: an App on the Projects page and its three panels, each drawn by the plugin", () => {
    assert.ok(appChoices().some((app) => app.id === SOCIAL_POST_APP.id && app.label === "Social Post"));
    const type = appPlugins.contentTypeForApp(SOCIAL_POST_APP.id);
    assert.equal(type?.id, SOCIAL_POST_CONTENT_TYPE);
    const panels = appPlugins.resolvePanels(SOCIAL_POST_CONTENT_TYPE);
    assert.deepEqual(panels.map(({ panel }) => panel.title), ["Post", "Stills", "Export"]);
    assert.deepEqual(panels.map(({ component }) => component), [SOCIAL_POST_PANEL_COMPONENTS[SOCIAL_POST_PANELS.post], SOCIAL_POST_PANEL_COMPONENTS[SOCIAL_POST_PANELS.stills], SOCIAL_POST_PANEL_COMPONENTS[SOCIAL_POST_PANELS.export]]);
    const host: PanelHost = { projectId: randomUUID(), contentTypeId: SOCIAL_POST_CONTENT_TYPE, openPanel: () => undefined, refresh: async () => undefined, notify: () => undefined, callTool: () => new Promise(() => undefined), assetUrl: (id) => `/api/assets/${id}` };
    const html = renderToStaticMarkup(createElement(WorkspacePanels, { contentTypeId: SOCIAL_POST_CONTENT_TYPE, active: null, onSelect: () => undefined, host }));
    assert.match(html, /aria-selected="true"[^>]*>Post<\/button>.*>Stills<\/button>.*>Export<\/button>/);
  });

  test("a proposal a plugin panel raises always waits for a click, even with auto-approve on", () => {
    assert.equal(proposalAutoApproves(true, "panel"), false);
    assert.equal(proposalAutoApproves(true, "history"), false);
    assert.equal(proposalAutoApproves(true, "assistant"), true);
    assert.equal(proposalAutoApproves(false, "workspace"), false);
  });

  test("the server registers the same manifest with its tools, copy schema, and assistant", () => {
    assert.equal(serverDefinitions().find((definition) => definition.id === socialPostPlugin.id), socialPostServerPlugin);
    assert.deepEqual(serverPlugins.contentType(SOCIAL_POST_CONTENT_TYPE), appPlugins.contentType(SOCIAL_POST_CONTENT_TYPE));
    assert.deepEqual(serverPlugins.tools(SOCIAL_POST_CONTENT_TYPE).map((tool) => tool.name), Object.values(SOCIAL_POST_TOOLS));
    assert.ok(serverPlugins.pieceType(socialPostPlugin.contentTypes[0].pieceType));
    assert.ok(serverPlugins.assistant(SOCIAL_POST_CONTENT_TYPE)?.systemPrompt.includes("no video"));
    assert.equal(TOOLS.length, 40, "the core roster: the 33 tools, start_quick_ad (F11), generate_take, transcribe_take, save_edl (F5), derive_short, set_reframe (F14), and set_character_voice (A39)");
    // The installed plugins' tools, in install order: Social Post's, then Microdrama's (A47, A49).
    assert.deepEqual(PLUGIN_TOOLS.map((tool) => tool.name), [...Object.values(SOCIAL_POST_TOOLS), "microdrama_save_series", "microdrama_add_episode", "microdrama_link_script"]);
  });

  test("the assistant is offered the Ad's roster in an Ad project, and the post's tools (no Ad tools) in a post project", () => {
    // An Ad project gets the whole roster but the Shorts tools, which only a Video's steps name.
    const shorts = ["derive_short", "set_reframe"];
    assert.deepEqual(agentToolsFor("ad").map((tool) => tool.name), AGENT_TOOLS.map((tool) => tool.name).filter((name) => !shorts.includes(name)));
    const post = agentToolsFor(SOCIAL_POST_CONTENT_TYPE).map((tool) => tool.name);
    for (const name of ["get_project_state", "save_brief", "link_library_item", "set_character_voice", "propose_candidates", "approve", "archive_asset", "list_document_versions", "restore_document_version", ...Object.values(SOCIAL_POST_TOOLS)]) {
      assert.ok(post.includes(name), `${name} is offered`);
    }
    for (const name of ["save_script", "plan_shots", "compose_still", "generate_clip", "assemble_ad", "delete_asset_everywhere", "submit_proposal"]) {
      assert.ok(!post.includes(name), `${name} is not offered`);
    }
  });
});

describe("Social Post copy and stage", () => {
  test("copy is normalized and exported as one block of text", () => {
    const copy = normalizeCopy(COPY);
    assert.deepEqual(copy.hashtags, ["commute", "hydration"]);
    assert.equal(copyText(copy), "It fits my cup holder and it was still cold at five.\n\nLink in bio.\n\n#commute #hydration");
    assert.throws(() => normalizeCopy({ ...COPY, hashtags: ["two words"] }));
  });

  test("the still prompt names the references by position, frames the ratio, and keeps text out of the image", () => {
    const prompt = stillPrompt("The bottle on a gym bench", "4:5", { product: { image: 1, appearance: "a matte dark green steel bottle" } });
    assert.equal(
      prompt,
      "The bottle on a gym bench. The product is a matte dark green steel bottle, exactly as shown in image 1. Portrait 4:5 feed composition, the subject filling the upper two thirds. Natural light, photographic, no text, captions, watermarks, or logos in the image.",
    );
    assert.doesNotMatch(prompt, /Ridgeline/, "the prompt never uses the product's name");
  });

  test("the stage moves from brief to copy to stills to export", () => {
    const now = clock();
    const project = createProject({ name: "Cup holder post", appId: SOCIAL_POST_APP.id }, randomUUID(), now());
    const view = (overrides: Partial<Parameters<typeof socialPostStage>[0]> = {}) => ({ project, pieces: [], linked: [], ...overrides });
    assert.equal(socialPostStage(view()).stepId, "brief");
    const briefed = { ...project, brief: BRIEF };
    assert.equal(socialPostStage(view({ project: briefed })).stepId, "copy");
    const piece = { id: randomUUID(), projectId: project.id, ownerId: "local", type: "social-post", title: "Cup holder", body: normalizeCopy(COPY), brokenAssetIds: [], revision: 0, createdAt: 1, updatedAt: 1, slots: { "1:1": { state: "empty" as const }, "4:5": { state: "empty" as const }, "9:16": { state: "empty" as const }, "16:9": { state: "empty" as const } } } satisfies PluginPiece;
    const stills = socialPostStage(view({ project: briefed, pieces: [piece] }));
    assert.equal(stills.stepId, "stills");
    assert.match(stills.guidance, /aspectRatio 4:5/);
    const assetId = randomUUID();
    const done = socialPostStage(view({ project: briefed, pieces: [{ ...piece, slots: { ...piece.slots, "4:5": { state: "approved", candidateIds: [assetId], assetId, approvedAt: 2 } } }] }));
    assert.equal(done.stepId, "export");
    assert.match(done.state.join("\n"), /4:5 approved/);
  });
});

describe("Social Post flow with the mock executor", () => {
  test("brief, a linked product, copy, a 4:5 still through the gate, approval, and export", async () => {
    const { store, tools } = setup();
    const { project } = startProject(tools, { name: "Cup holder post", appId: SOCIAL_POST_APP.id });
    await run(tools, "save_brief", { projectId: project.id, brief: BRIEF });
    const saved = await run<{ product: { id: string } }>(tools, "save_product", { product: ridgelineProduct(), projectId: project.id });

    const first = await run<{ post: PluginPiece; created: boolean }>(tools, SOCIAL_POST_TOOLS.saveCopy, { projectId: project.id, copy: COPY });
    assert.equal(first.created, true);
    assert.deepEqual(Object.keys(first.post.slots), ["1:1", "4:5", "9:16", "16:9"]);
    const revised = await run<{ post: PluginPiece; created: boolean; copyText: string }>(tools, SOCIAL_POST_TOOLS.saveCopy, { projectId: project.id, copy: { ...COPY, callToAction: "Tap the link." }, revision: first.post.revision });
    assert.equal(revised.created, false);
    assert.equal(revised.post.id, first.post.id, "saving again revises the same post");
    const history = await run<{ versions: unknown[]; current: number }>(tools, "list_document_versions", { kind: "piece", subjectId: first.post.id });
    assert.equal(history.versions.length, 2);
    assert.equal(history.current, 2);

    const proposal = await run<GenerationProposal>(tools, SOCIAL_POST_TOOLS.proposeStill, { contentId: first.post.id, aspectRatio: "4:5", recipeId: "mock-text-to-image", count: 2 });
    assert.deepEqual(proposal.target, { kind: "piece", contentId: first.post.id, slot: "4:5" });
    assert.equal(proposal.aspectRatio, "4:5");
    assert.equal(proposal.capability, "text_to_image", "no product photo yet, so text to image");
    assert.match(proposal.prompt, /matte dark green/);
    assert.equal(store.jobs.listByProject(project.id).length, 0, "a proposal runs nothing");

    const submitted = await run<{ results: { outcome: string; assetIds: string[] }[] }>(tools, "submit_proposal", { proposal, wait: true });
    assert.deepEqual(submitted.results.map((result) => result.outcome), ["completed", "completed"]);
    const candidates = submitted.results.flatMap((result) => result.assetIds);
    const slot = store.pieces.getRequired(first.post.id).slots["4:5"];
    assert.deepEqual(slot.state === "open" && slot.candidateIds, candidates);

    const approved = await run<{ piece: PluginPiece; archivedAssetIds: string[] }>(tools, "approve", { kind: "slot", contentId: first.post.id, slot: "4:5", assetId: candidates[0] });
    assert.deepEqual(approved.archivedAssetIds, [candidates[1]]);

    const exported = await run<{ copyText: string; stills: { aspectRatio: string; assetId: string }[]; missing: string[] }>(tools, SOCIAL_POST_TOOLS.export, { contentId: first.post.id });
    assert.deepEqual(exported.stills.map((still) => [still.aspectRatio, still.assetId]), [["4:5", candidates[0]]]);
    assert.deepEqual(exported.missing, ["1:1", "9:16", "16:9"]);
    assert.match(exported.copyText, /Tap the link\.\n\n#commute #hydration$/);

    // With a product photo on the card, the next still uses it as image 1.
    const photo = store.assets.getRequired(candidates[0]);
    await run(tools, "save_product", { productId: saved.product.id, product: ridgelineProduct([photo.id]) });
    const square = await run<GenerationProposal>(tools, SOCIAL_POST_TOOLS.proposeStill, { contentId: first.post.id, aspectRatio: "1:1", recipeId: "mock-image-edit", count: 1 });
    assert.equal(square.capability, "image_edit");
    assert.deepEqual(square.references, [{ role: "image1", assetId: photo.id }]);
    assert.match(square.prompt, /exactly as shown in image 1\. Square composition/);
  });

  test("posts live only in Social Post projects; a still needs a visual line; an export needs an approved still", async () => {
    const { tools } = setup();
    const ad = startProject(tools, { name: "Cup holder ad" }).project;
    const refused = await callTool(tools, SOCIAL_POST_TOOLS.saveCopy, { projectId: ad.id, copy: COPY });
    assert.ok(!refused.ok && /another App/.test(refused.failure.message));
    const { project } = startProject(tools, { name: "Post", appId: SOCIAL_POST_APP.id });
    const { post } = await run<{ post: PluginPiece }>(tools, SOCIAL_POST_TOOLS.saveCopy, { projectId: project.id, copy: { caption: "Cold at five." } });
    const noVisual = await callTool(tools, SOCIAL_POST_TOOLS.proposeStill, { contentId: post.id, aspectRatio: "4:5" });
    assert.ok(!noVisual.ok && /visual line/.test(noVisual.failure.message));
    const noStill = await callTool(tools, SOCIAL_POST_TOOLS.export, { contentId: post.id });
    assert.ok(!noStill.ok && /Approve a still/.test(noStill.failure.message));
    const badRatio = await callTool(tools, SOCIAL_POST_TOOLS.proposeStill, { contentId: post.id, aspectRatio: "3:2", prompt: "A bottle" });
    assert.equal(badRatio.ok, false);
  });

  test("the assistant in a post project gets the plugin's prompt, its state, and its tools", async () => {
    const { store, now, tools } = setup();
    const project = store.projects.create(createProject({ name: "Cup holder post", appId: SOCIAL_POST_APP.id }, randomUUID(), now()));
    const model = scriptedModel([say("What does the post promote?")]);
    const result = await runTurn({ tools, project }, "Let's make a post about the bottle.", model);
    assert.equal(result.error, undefined);
    const [call] = model.calls;
    assert.match(JSON.stringify(call.system), /Social Post assistant/);
    const offered = call.tools.map((tool) => tool.name);
    assert.ok(offered.includes(SOCIAL_POST_TOOLS.saveCopy));
    assert.ok(!offered.includes("assemble_ad"));
    const lastUser = JSON.stringify(call.messages.at(-1));
    assert.match(lastUser, /Next step: 1\. Brief/);
    assert.match(lastUser, /Social post: none yet/);
  });
});

describe("A Library character from another App in a Social Post (A33)", () => {
  /** Avery with her face locked in a UGC Creator project, an unrelated image there, and a post project with copy. */
  async function averyFromUgc() {
    const { store, now, tools } = setup();
    const ugc = startProject(tools, { name: "Cup holder ad" }).project;
    assert.notEqual(ugc.appId, SOCIAL_POST_APP.id);
    const { character } = await run<{ character: { id: string } }>(tools, "save_character_bible", { projectId: ugc.id, bible: averyBible() });
    const faces = await generateAssets(store, now, { projectId: ugc.id, target: { kind: "character_reference", characterId: character.id, slot: "face" }, count: 2 });
    const face = faces.assetIds[0];
    await run(tools, "select_reference", { characterId: character.id, slot: "face", assetId: face });
    const unrelated = (await generateAssets(store, now, { projectId: ugc.id })).assetIds[0];
    const { project } = startProject(tools, { name: "Cup holder post", appId: SOCIAL_POST_APP.id });
    const { post } = await run<{ post: PluginPiece }>(tools, SOCIAL_POST_TOOLS.saveCopy, { projectId: project.id, copy: COPY });
    return { store, now, tools, ugc, characterId: character.id, face, unrelated, project, post };
  }

  test("a post project that links the character proposes a still with her face, and the candidates land only in the post", async () => {
    const { store, tools, ugc, characterId, face, project, post } = await averyFromUgc();
    await run(tools, "link_library_item", { projectId: project.id, itemId: characterId });
    const proposal = await run<GenerationProposal>(tools, SOCIAL_POST_TOOLS.proposeStill, { contentId: post.id, aspectRatio: "4:5", recipeId: "mock-image-edit", count: 1 });
    assert.equal(proposal.projectId, project.id);
    assert.equal(proposal.capability, "image_edit");
    assert.deepEqual(proposal.references, [{ role: "image1", assetId: face }], "the linked character's face, made in the UGC Creator project, is the reference");
    assert.deepEqual(proposal.target, { kind: "piece", contentId: post.id, slot: "4:5" });
    assert.match(proposal.prompt, /The person is the one in image 1/);
    // Passing the face explicitly works the same way.
    const explicit = await run<GenerationProposal>(tools, SOCIAL_POST_TOOLS.proposeStill, { contentId: post.id, aspectRatio: "1:1", recipeId: "mock-image-edit", referenceAssetIds: [face], count: 1 });
    assert.deepEqual(explicit.references, [{ role: "image1", assetId: face }]);

    const ugcJobs = store.jobs.listByProject(ugc.id).length;
    const submitted = await run<{ results: { outcome: string; assetIds: string[] }[] }>(tools, "submit_proposal", { proposal, wait: true });
    const [made] = submitted.results.flatMap((result) => result.assetIds);
    const slot = store.pieces.getRequired(post.id).slots["4:5"];
    assert.deepEqual(slot.state === "open" && slot.candidateIds, [made], "the still lands in the post's own slot");
    assert.equal(store.assets.getRequired(made).projectId, project.id);
    assert.equal(store.jobs.listByProject(ugc.id).length, ugcJobs, "nothing ran in the UGC Creator project");
    const avery = store.library.get(characterId);
    assert.equal(avery?.kind === "character" && avery.bible.references.faceAssetId, face, "the face lock is unchanged");
  });

  test("the face is refused when the character is not linked; an unrelated UGC image and another owner's image are refused even when it is", async () => {
    const { store, now, tools, characterId, face, unrelated, project, post } = await averyFromUgc();
    const propose = (referenceAssetIds: string[]) => callTool(tools, SOCIAL_POST_TOOLS.proposeStill, { contentId: post.id, aspectRatio: "4:5", recipeId: "mock-image-edit", referenceAssetIds, count: 1 });
    const unlinked = await propose([face]);
    assert.ok(!unlinked.ok && unlinked.failure.code === "invalid" && /another App's project.*Link the item first/.test(unlinked.failure.message), JSON.stringify(unlinked));
    // Without the link, the post's own default references leave Avery out entirely.
    const plain = await run<GenerationProposal>(tools, SOCIAL_POST_TOOLS.proposeStill, { contentId: post.id, aspectRatio: "4:5", recipeId: "mock-text-to-image", count: 1 });
    assert.deepEqual(plain.references, []);

    await run(tools, "link_library_item", { projectId: project.id, itemId: characterId });
    const stray = await propose([unrelated]);
    assert.ok(!stray.ok && /another App's project/.test(stray.failure.message), "an image of the UGC project that no linked item holds");
    const theirs = store.projects.create(createProject({ name: "Their post", appId: SOCIAL_POST_APP.id }, randomUUID(), now(), { ownerId: "team-a" }));
    const image = (background: string) => sharp({ create: { width: 48, height: 64, channels: 3, background } }).png().toBuffer();
    const inTheirProject = await importImage(store, { projectId: theirs.id, name: "their-still.png", bytes: await image("#4a5a6a") }, { now: now(), newId: randomUUID });
    const inTheirLibrary = await importImage(store, { projectId: null, ownerId: "team-a", name: "their-face.png", bytes: await image("#8a6f5a") }, { now: now(), newId: randomUUID });
    for (const foreign of [inTheirProject, inTheirLibrary]) {
      assert.equal(foreign.ownerId, "team-a");
      const other = await propose([foreign.id]);
      assert.ok(!other.ok && other.failure.code === "not_found", "another owner's image does not exist for this owner, in a project or in the Library");
    }
    const mixed = await propose([face, unrelated]);
    assert.equal(mixed.ok, false, "one stray reference refuses the whole call");
    assert.equal(store.jobs.listByProject(project.id).length, 0);
  });

  test("through the port a linked image is only a reference: never a target, nor an asset to refine, redo, approve, archive, or file in a set or product", async () => {
    const { store, now, tools, ugc, characterId, face, project, post } = await averyFromUgc();
    await run(tools, "link_library_item", { projectId: project.id, itemId: characterId });
    const port = pluginPort(tools, pluginScope(socialPostPlugin.id), callTool);
    const refused = (name: string, input: Record<string, unknown>, pattern: RegExp) =>
      assert.rejects(port.callTool(name, input), (error: unknown) => error instanceof Error && pattern.test(error.message), `${name} is refused`);
    const base = { projectId: project.id, capability: "image_edit", recipeId: "mock-image-edit", prompt: "Avery holding the bottle", referenceAssetIds: [face], count: 1 };
    await refused("propose_candidates", { ...base, target: { kind: "character_reference", characterId, slot: "face" } }, /only at its own content pieces/);
    // With no project named, a reference falls back to the strict rule.
    await refused("propose_candidates", { ...base, target: { kind: "loose" }, projectId: undefined }, /another App/);
    await refused("refine_still", { assetId: face, projectId: project.id, instruction: "Warmer light" }, /another App/);
    await refused("regenerate_with", { assetId: face, recipeId: "mock-image-edit" }, /another App/);
    await refused("approve", { kind: "slot", contentId: post.id, slot: "4:5", assetId: face }, /another App/);
    await refused("archive_asset", { assetId: face }, /another App/);
    await refused("create_set", { projectId: project.id, set: { name: "Avery's car", imageAssetIds: [face] } }, /another App/);
    assert.equal(store.assets.getRequired(face).state.state, "active", "the face was not archived");
    // A product made in the UGC project keeps its own photo when the post re-saves it, and gains no other image.
    const { product } = await run<{ product: { id: string } }>(tools, "save_product", { product: ridgelineProduct(), projectId: ugc.id });
    const [photo] = (await generateAssets(store, now, { projectId: ugc.id, target: { kind: "product_image", productId: product.id } })).assetIds;
    await run(tools, "save_product", { productId: product.id, product: ridgelineProduct([photo]) });
    await run(tools, "link_library_item", { projectId: project.id, itemId: product.id });
    await port.callTool("save_product", { productId: product.id, product: { ...ridgelineProduct([photo]), appearance: "a matte dark green 32 oz steel bottle" } });
    await refused("save_product", { productId: product.id, product: ridgelineProduct([photo, face]) }, /another App/);
    const stored = store.library.get(product.id);
    assert.deepEqual(stored?.kind === "product" && stored.imageAssetIds, [photo]);

    const own = await port.callTool<GenerationProposal>("propose_candidates", { ...base, target: { kind: "piece", contentId: post.id, slot: "9:16" } });
    assert.deepEqual(own.target, { kind: "piece", contentId: post.id, slot: "9:16" });
    assert.deepEqual(own.references, [{ role: "image1", assetId: face }]);
  });
});
