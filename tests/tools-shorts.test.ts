/**
 * The F14 tools against a temp store and the mock executor (real MP4 mock clips): plan_shots by the
 * project's content type, per-type script limits, format-aware generation, derive_short on its three
 * paths (the attention focus, the local 9:16 crop and its upscale proposal, the recompose still),
 * the no-upscaler fallback, set_reframe, the project state summaries, the cutaway limit, and recipe
 * choice by aspect ratio.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, describe, test } from "node:test";
import type { Recipe } from "@creator-lab/core/catalog";
import { nextRevision } from "@creator-lab/core/domain/common";
import { type ContentPiece, ContentPieceSchema } from "@creator-lab/core/domain/content";
import type { GenerationProposal } from "@creator-lab/core/domain/job";
import { createProject } from "@creator-lab/core/domain/project";
import { type BeatInput, reviseScript } from "@creator-lab/core/domain/script";
import { MOCK_RECIPES } from "@creator-lab/recipes/defaults";
import type { ExecutorSet } from "@creator-lab/executors";
import { probeVideo } from "@creator-lab/executors/media";
import { resolveMediaPath } from "@/server/media/paths";
import type { ToolContext } from "@/server/tools";
import { callTool } from "@/server/tools";
import { pickRecipe } from "@/server/tools/proposals";
import { UPSCALE_PROMPT } from "@/server/tools/shorts";
import { type Harness, agentHarness, approveProposal } from "./support/agent-harness";
import { beatsWith } from "./support/assembly-fixtures";

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function studio(appId = "video-studio", options: { mockVideo?: "mp4" } = { mockVideo: "mp4" }): Harness {
  const harness = agentHarness(options);
  cleanups.push(harness.cleanup);
  const project = harness.store.projects.create(createProject({ name: "Carry-on video", appId }, randomUUID(), harness.now()));
  return { ...harness, project };
}

async function ok<T = Record<string, unknown>>(tools: ToolContext, name: string, input: unknown): Promise<T> {
  const result = await callTool(tools, name, input);
  if (!result.ok) assert.fail(`${name} failed: ${result.failure.code} ${result.failure.message}`);
  return result.output as T;
}

async function refused(tools: ToolContext, name: string, input: unknown): Promise<string> {
  const result = await callTool(tools, name, input);
  assert.equal(result.ok, false, `${name} should be refused`);
  return result.ok ? "" : result.failure.message;
}

/** A planned Video whose beats all have an approved mock still and clip. */
async function approvedVideo(harness: Harness, beats = beatsWith(["One.", "Two.", "Three."], [5, 5, 5])): Promise<ContentPiece> {
  const { tools, project } = harness;
  const { script } = await ok<{ script: { id: string } }>(tools, "save_script", { projectId: project.id, title: "Carry-on", beats });
  const video = await ok<ContentPiece>(tools, "plan_shots", { projectId: project.id, scriptId: script.id });
  for (let beatIndex = 1; beatIndex <= beats.length; beatIndex++) {
    const still = await ok<GenerationProposal>(tools, "compose_still", { contentId: video.id, beatIndex, count: 1 });
    const [stillId] = await approveProposal(tools, still);
    await ok(tools, "approve", { kind: "still", contentId: video.id, beatIndex, assetId: stillId });
    const clip = await ok<GenerationProposal>(tools, "generate_clip", { contentId: video.id, beatIndex });
    const [clipId] = await approveProposal(tools, clip);
    await ok(tools, "approve", { kind: "clip", contentId: video.id, beatIndex, assetId: clipId });
  }
  return harness.store.content.getRequired(video.id);
}

type Derived = {
  content: ContentPiece;
  script: { id: string; beats: { index: number; section: string }[] };
  picks: { beatIndex: number; sourceBeatIndex: number; path: string; focusX: number | null; focusSource: string | null; fellBack: boolean; cropAssetId: string | null }[];
  fellBack: number[];
  upscaleProposals: GenerationProposal[];
  upscale: { available: boolean; note: string | null };
};

describe("pieces by content type", () => {
  test("plan_shots makes a 16:9 Video in Video Studio and an Ad in UGC Creator; save_script applies each type's limits", async () => {
    const video = studio("video-studio", {});
    const sixtyFour = beatsWith(Array.from({ length: 64 }, (_, index) => `Beat ${index + 1}`), Array.from({ length: 64 }, () => 5));
    const saved = await ok<{ script: { id: string } }>(video.tools, "save_script", { projectId: video.project.id, title: "Long", beats: sixtyFour });
    const piece = await ok<ContentPiece>(video.tools, "plan_shots", { projectId: video.project.id, scriptId: saved.script.id });
    assert.deepEqual([piece.type, piece.format, piece.shots.length], ["video", "16:9", 64]);
    const tooLong = beatsWith(Array.from({ length: 41 }, () => "Beat"), Array.from({ length: 41 }, () => 15));
    assert.match(await refused(video.tools, "save_script", { projectId: video.project.id, title: "Too long", beats: tooLong }), /A Video runs at most 600 s; these beats add up to 615 s/);

    const ad = studio("ugc-creator", {});
    const nine = beatsWith(Array.from({ length: 9 }, () => "Beat"), Array.from({ length: 9 }, () => 5));
    assert.match(await refused(ad.tools, "save_script", { projectId: ad.project.id, title: "Nine", beats: nine }), /^An Ad holds at most 8 beats; this script has 9\./);
    const eight = await ok<{ script: { id: string } }>(ad.tools, "save_script", { projectId: ad.project.id, title: "Eight", beats: nine.slice(0, 8) });
    const planned = await ok<ContentPiece>(ad.tools, "plan_shots", { projectId: ad.project.id, scriptId: eight.script.id });
    assert.deepEqual([planned.type, planned.format], ["ad", "9:16"]);
  });

  test("a Video's stills and clips are proposed at 16:9, and a recording with cutaways is refused past 60 s", async () => {
    const harness = studio("video-studio", {});
    const beats = beatsWith(Array.from({ length: 9 }, (_, index) => `Beat ${index + 1}`), Array.from({ length: 9 }, () => 5));
    const { script } = await ok<{ script: { id: string } }>(harness.tools, "save_script", { projectId: harness.project.id, title: "Nine", beats });
    const video = await ok<ContentPiece>(harness.tools, "plan_shots", { projectId: harness.project.id, scriptId: script.id });
    const still = await ok<GenerationProposal>(harness.tools, "compose_still", { contentId: video.id, beatIndex: 1, count: 1 });
    assert.equal(still.aspectRatio, "16:9");
    assert.equal(still.spec?.kind === "still" && still.spec.format, "16:9");
    const [stillId] = await approveProposal(harness.tools, still);
    assert.equal(harness.store.assets.getRequired(stillId).width > harness.store.assets.getRequired(stillId).height, true, "the mock still is horizontal");
    await ok(harness.tools, "approve", { kind: "still", contentId: video.id, beatIndex: 1, assetId: stillId });
    const clip = await ok<GenerationProposal>(harness.tools, "generate_clip", { contentId: video.id, beatIndex: 1 });
    assert.equal(clip.aspectRatio, "16:9");
    assert.equal(clip.spec?.kind === "clip" && clip.spec.format, "16:9");
    assert.match(await refused(harness.tools, "generate_take", { contentId: video.id }), /covers at most 60 s and 8 beats; this Video has 9 beats and 45 s\. Export it with the component export/);
    assert.match(await refused(harness.tools, "assemble_ad", { contentId: video.id, strategy: "take_cutaways" }), /covers at most 60 s and 8 beats/);
  });
});

describe("derive_short", () => {
  test("reframe finds the subject, upscale crops locally and proposes the upscale, regenerate recomposes the Video's still", async () => {
    const harness = studio();
    const { tools, project, store } = harness;
    const video = await approvedVideo(harness);
    const derived = await ok<Derived>(tools, "derive_short", {
      projectId: project.id,
      sourceContentId: video.id,
      title: "Zip test",
      picks: [
        { beatIndex: 3, path: "reframe" },
        { beatIndex: 1, path: "upscale", focusX: 0.25 },
        { beatIndex: 2, path: "regenerate" },
      ],
    });
    const short = derived.content;
    assert.deepEqual([short.type, short.format], ["short", "9:16"]);
    assert.deepEqual(short.derivedFrom, { contentId: video.id, scriptVersion: 1, beats: [3, 1, 2], paths: ["reframe", "upscale", "regenerate"] });
    assert.deepEqual(derived.script.beats.map((beat) => beat.index), [1, 2, 3]);

    // Reframe: the attention crop of the mock still (its bright sun sits right of center).
    const [reframe, upscale, regenerate] = derived.picks;
    assert.equal(reframe.focusSource, "attention");
    assert.equal(reframe.fellBack, false);
    assert.ok(reframe.focusX! > 0.5, `the subject is right of center (${reframe.focusX})`);
    assert.deepEqual(short.shots[0].reframe, { focusX: reframe.focusX, source: "attention" });

    // Upscale: a 9:16 crop of the Video's clip, committed with provenance, waits in the clip slot.
    const crop = store.assets.getRequired(upscale.cropAssetId!);
    const sourceClip = video.shots[0].clip.state === "approved" ? video.shots[0].clip.assetId : "";
    assert.equal(crop.kind, "video");
    assert.deepEqual(crop.provenance, { source: "derived", fromAssetId: sourceClip, method: "crop_9x16", crop: { focusX: 0.25, x: 118, y: 0, width: 404, height: 720 } });
    const probed = await probeVideo(resolveMediaPath(store.dataDir, crop.relativePath));
    assert.deepEqual([probed.width, probed.height], [404, 720]);
    assert.deepEqual(short.shots[1].clip, { state: "open", candidateIds: [crop.id], selectedId: null });
    assert.equal(derived.upscale.available, true);
    assert.equal(derived.upscaleProposals.length, 1);
    const proposal = derived.upscaleProposals[0];
    assert.equal(proposal.capability, "video_upscale");
    assert.equal(proposal.recipeId, "mock-video-upscale");
    assert.deepEqual(proposal.references, [{ role: "video", assetId: crop.id }]);
    assert.deepEqual(proposal.target, { kind: "shot", contentId: short.id, beatIndex: 2, slot: "clip" });
    assert.equal(proposal.prompt, UPSCALE_PROMPT);
    const [upscaledId] = await approveProposal(tools, proposal);
    const upscaled = store.assets.getRequired(upscaledId);
    assert.deepEqual([upscaled.kind, upscaled.width, upscaled.height], ["video", 1080, 1920]);
    assert.ok(Math.abs(upscaled.video!.durationSeconds - crop.video!.durationSeconds) < 0.1, "the upscale keeps the crop's length");
    const job = store.jobs.get(upscaled.provenance.source === "generated" ? upscaled.provenance.jobId : "")!;
    assert.deepEqual(job.request.inputs.map((pin) => [pin.role, pin.assetId]), [["video", crop.id]], "the job pins the crop as its video input");
    assert.equal(job.request.input.video, crop.relativePath);
    assert.deepEqual(job.request.input.images, []);
    const approved = await ok<{ content: ContentPiece }>(tools, "approve", { kind: "clip", contentId: short.id, beatIndex: 2, assetId: upscaledId });
    assert.equal(approved.content.shots[1].clip.state, "approved");

    // Regenerate: the vertical still is recomposed from the Video's still (reference image 1).
    assert.equal(regenerate.focusX, null);
    const recompose = await ok<GenerationProposal>(tools, "compose_still", { contentId: short.id, beatIndex: 3, count: 1 });
    const sourceStill = video.shots[1].still.state === "approved" ? video.shots[1].still.assetId : "";
    assert.deepEqual(recompose.references[0], { role: "image1", assetId: sourceStill });
    assert.equal(recompose.aspectRatio, "9:16");
    assert.equal(recompose.spec?.kind === "still" && recompose.spec.recompose, "16:9->9:16");
    assert.equal(recompose.spec?.kind === "still" && recompose.spec.format, "9:16");

    // The project state summarizes both pieces.
    const state = await ok<{ summaries: { contentId: string; type: string; format: string; beatCount: number; totalSeconds: number; source: { contentId: string } | null; picks: unknown[] }[] }>(tools, "get_project_state", { projectId: project.id });
    const summary = state.summaries.find((entry) => entry.contentId === short.id)!;
    assert.deepEqual([summary.type, summary.format, summary.beatCount, summary.totalSeconds, summary.source?.contentId], ["short", "9:16", 3, 15, video.id]);
    assert.deepEqual(summary.picks, [
      { beatIndex: 1, sourceBeatIndex: 3, path: "reframe" },
      { beatIndex: 2, sourceBeatIndex: 1, path: "upscale" },
      { beatIndex: 3, sourceBeatIndex: 2, path: "regenerate" },
    ]);
    const videoSummary = state.summaries.find((entry) => entry.contentId === video.id)!;
    assert.deepEqual([videoSummary.type, videoSummary.format, videoSummary.picks], ["video", "16:9", []]);

    // set_reframe moves the reframed beat only.
    const moved = await ok<ContentPiece>(tools, "set_reframe", { contentId: short.id, beatIndex: 1, focusX: 0.3 });
    assert.deepEqual(moved.shots[0].reframe, { focusX: 0.3, source: "person" });
    assert.match(await refused(tools, "set_reframe", { contentId: short.id, beatIndex: 2, focusX: 0.3 }), /^Beat 2 is not reframed/);
    // A Short's script cannot be planned as a new piece, and keeps the Short's limits.
    assert.match(await refused(tools, "plan_shots", { projectId: project.id, scriptId: short.scriptId }), /This script belongs to a Short/);
  });

  test("an upscale proposed again from the crop counts the crop as no image when its recipe is changed", async () => {
    const base = studio();
    // Like a Router upscaler, this one takes the clip but no image references.
    const noImages = MOCK_RECIPES.map((recipe): Recipe => (recipe.id === "mock-video-upscale" ? { ...recipe, limits: { ...recipe.limits, maxReferences: 0 } } : recipe));
    const harness: Harness = { ...base, tools: { ...base.tools, generation: { ...base.tools.generation!, recipes: async () => noImages } } };
    const { tools, project, store } = harness;
    const video = await approvedVideo(harness);
    const derived = await ok<Derived>(tools, "derive_short", { projectId: project.id, sourceContentId: video.id, title: "Again", picks: [{ beatIndex: 1, path: "upscale" }] });
    const cropId = derived.picks[0].cropAssetId!;
    // The Shorts tab's "Upscale this crop" goes through the generic tool, which pins the clip as image1.
    const proposal = await ok<GenerationProposal>(tools, "propose_candidates", {
      projectId: project.id,
      capability: "video_upscale",
      prompt: UPSCALE_PROMPT,
      referenceAssetIds: [cropId],
      count: 1,
      target: { kind: "shot", contentId: derived.content.id, beatIndex: 1, slot: "clip" },
      aspectRatio: "9:16",
    });
    const [upscaledId] = await approveProposal(tools, proposal);
    assert.equal(store.assets.getRequired(upscaledId).height, 1920);
    const options = await ok<{ options: { id: string; fits: boolean }[] }>(tools, "recipe_options", { projectId: project.id, assetId: upscaledId });
    const mock = options.options.find((option) => option.id === "mock-video-upscale");
    assert.ok(mock, "the mock upscaler is offered for Regenerate with");
    assert.equal(mock.fits, true, "an upscaler that takes no images fits an upscaled candidate");
  });

  test("with no upscaler the pick is still made: the crop waits in the clip slot and can be approved as is", async () => {
    const harness = studio();
    const video = await approvedVideo(harness);
    const tools: ToolContext = { ...harness.tools, generation: { ...harness.tools.generation!, recipes: async () => MOCK_RECIPES.filter((recipe) => recipe.capability !== "video_upscale") } };
    const derived = await ok<Derived>(tools, "derive_short", { projectId: harness.project.id, sourceContentId: video.id, title: "Hook", picks: [{ beatIndex: 1, path: "upscale" }] });
    assert.deepEqual(derived.upscaleProposals, []);
    assert.equal(derived.upscale.available, false);
    assert.match(derived.upscale.note!, /No video upscaler is verified yet/);
    const crop = derived.picks[0].cropAssetId!;
    assert.equal(derived.picks[0].focusSource, "attention");
    const approved = await ok<{ content: ContentPiece }>(tools, "approve", { kind: "clip", contentId: derived.content.id, beatIndex: 1, assetId: crop });
    assert.equal(approved.content.shots[0].clip.state === "approved" && approved.content.shots[0].clip.assetId, crop);
  });

  test("refuses a source that is not a Video, and a pick whose clip is not approved, before cropping anything", async () => {
    const harness = studio();
    const { tools, project, store } = harness;
    const beats = beatsWith(["One.", "Two."], [5, 5]);
    const { script } = await ok<{ script: { id: string } }>(tools, "save_script", { projectId: project.id, title: "Two", beats });
    const video = await ok<ContentPiece>(tools, "plan_shots", { projectId: project.id, scriptId: script.id });
    const still = await ok<GenerationProposal>(tools, "compose_still", { contentId: video.id, beatIndex: 1, count: 1 });
    const [stillId] = await approveProposal(tools, still);
    await ok(tools, "approve", { kind: "still", contentId: video.id, beatIndex: 1, assetId: stillId });
    const before = store.assets.list({ projectId: project.id }).length;
    assert.match(await refused(tools, "derive_short", { projectId: project.id, sourceContentId: video.id, title: "S", picks: [{ beatIndex: 1, path: "regenerate" }, { beatIndex: 1, path: "upscale" }] }), /^Beat 1 has no approved clip in the Video, so it cannot be upscaled/);
    assert.equal(store.assets.list({ projectId: project.id }).length, before, "nothing was cropped");
    const derived = await ok<Derived>(tools, "derive_short", { projectId: project.id, sourceContentId: video.id, title: "S", picks: [{ beatIndex: 1, path: "regenerate" }] });
    assert.match(await refused(tools, "derive_short", { projectId: project.id, sourceContentId: derived.content.id, title: "S2", picks: [{ beatIndex: 1, path: "regenerate" }] }), /A Short is cut from a Video/);
  });
});

describe("a derived Short's script and reframe", () => {
  const SHORT_BEATS_FIXED = "A Short's beats come from its Video; derive a new Short to change which beats it has.";
  type SavedScript = { script: { id: string; version: number; beats: (BeatInput & { index: number })[] }; updatedContentIds: string[] };
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const inputs = (beats: (BeatInput & { index: number })[]) => beats.map(({ index, ...beat }) => beat);

  async function shortOf(harness: Harness, picks: { beatIndex: number; path: "reframe" | "upscale" | "regenerate"; focusX?: number }[]) {
    const video = await approvedVideo(harness);
    const derived = await ok<Derived>(harness.tools, "derive_short", { projectId: harness.project.id, sourceContentId: video.id, title: "Zip test", picks });
    return { video, derived, script: harness.store.scripts.getRequired(derived.content.scriptId) };
  }

  test("save_script refuses to add or drop a Short's beat before writing anything; a same-count edit syncs the shots", async () => {
    const harness = studio();
    const { tools, project, store } = harness;
    const { derived, script } = await shortOf(harness, [{ beatIndex: 2, path: "reframe" }, { beatIndex: 3, path: "regenerate" }]);
    const beats = inputs(script.beats);
    const save = (next: BeatInput[]) => ({ projectId: project.id, scriptId: script.id, baseVersion: script.version, title: script.title, beats: next });
    assert.equal(await refused(tools, "save_script", save([...beats, beats[0]])), SHORT_BEATS_FIXED, "adding a beat");
    assert.equal(await refused(tools, "save_script", save(beats.slice(0, 1))), SHORT_BEATS_FIXED, "dropping a beat");
    assert.equal(store.scripts.getRequired(script.id).version, script.version, "no version was written");
    assert.equal(store.content.getRequired(derived.content.id).revision, derived.content.revision, "the Short is unchanged");

    // Edits that keep the count (the on-screen text, a line, a length): the Short moves to the new
    // version, and the timed beat's clip is withdrawn while its still stays approved.
    const edited = await ok<SavedScript>(tools, "save_script", save(beats.map((beat, index) => (index === 1 ? { ...beat, onScreenText: "Zip it" } : index === 0 ? { ...beat, spokenLine: "It all fits.", durationSeconds: 4 } : beat))));
    assert.equal(edited.script.version, script.version + 1);
    assert.deepEqual(edited.updatedContentIds, [derived.content.id]);
    const short = store.content.getRequired(derived.content.id);
    assert.equal(short.scriptVersion, edited.script.version);
    assert.deepEqual([short.shots[0].still.state, short.shots[0].clip.state], ["approved", "open"]);
  });

  test("plan_shots with a Short's contentId refuses a script version with another number of beats", async () => {
    const harness = studio();
    const { tools, project, store } = harness;
    const { derived, script } = await shortOf(harness, [{ beatIndex: 1, path: "regenerate" }]);
    // A version written around save_script (as an older build could): two beats for a one-beat Short.
    const beats = inputs(script.beats);
    store.scripts.saveVersion(reviseScript(script, script.title, [...beats, beats[0]], harness.now()).script);
    assert.equal(await refused(tools, "plan_shots", { projectId: project.id, scriptId: script.id, contentId: derived.content.id }), SHORT_BEATS_FIXED);
    assert.equal(store.content.getRequired(derived.content.id).scriptVersion, script.version);
  });

  test("a visual edit withdraws a reframed beat; approving the Video's still and clip again puts the reframe back", async () => {
    const harness = studio();
    const { tools, project, store } = harness;
    const { derived, script } = await shortOf(harness, [{ beatIndex: 3, path: "reframe" }]);
    const found = derived.picks[0].focusX!;
    const reframed = derived.content.shots[0];
    assert.deepEqual(reframed.reframe, { focusX: found, source: "attention" });
    const [stillId, clipId] = [reframed.still, reframed.clip].map((slot) => (slot.state === "approved" ? slot.assetId : ""));
    // A person moved the crop before editing.
    await ok(tools, "set_reframe", { contentId: derived.content.id, beatIndex: 1, focusX: 0.2 });

    const beats = inputs(script.beats).map((beat) => ({ ...beat, visual: `${beat.visual} From a lower angle.` }));
    await ok(tools, "save_script", { projectId: project.id, scriptId: script.id, baseVersion: script.version, title: script.title, beats });
    const edited = store.content.getRequired(derived.content.id).shots[0];
    assert.deepEqual([edited.still.state, edited.clip.state, edited.reframe], ["open", "open", null]);

    const afterStill = await ok<{ content: ContentPiece }>(tools, "approve", { kind: "still", contentId: derived.content.id, beatIndex: 1, assetId: stillId });
    assert.equal(afterStill.content.shots[0].reframe, null);
    const afterClip = await ok<{ content: ContentPiece }>(tools, "approve", { kind: "clip", contentId: derived.content.id, beatIndex: 1, assetId: clipId });
    assert.deepEqual(afterClip.content.shots[0].reframe, { focusX: found, source: "attention" }, "back at the subject in the still");
    const moved = await ok<ContentPiece>(tools, "set_reframe", { contentId: derived.content.id, beatIndex: 1, focusX: 0.2 });
    assert.deepEqual(moved.shots[0].reframe, { focusX: 0.2, source: "person" }, "and the person's focus can be set again");
  });

  test("set_reframe sets a focus on a Short beat whose approved clip is horizontal and has none", async () => {
    const harness = studio();
    const { tools, store } = harness;
    const { derived } = await shortOf(harness, [{ beatIndex: 1, path: "reframe" }]);
    // As if an older build had cleared the reframe while the Video's horizontal clip stayed approved.
    const current = store.content.getRequired(derived.content.id);
    store.content.update(ContentPieceSchema.parse({ ...nextRevision(current, harness.now()), shots: current.shots.map((shot) => ({ ...shot, reframe: null })) }));
    const set = await ok<ContentPiece>(tools, "set_reframe", { contentId: derived.content.id, beatIndex: 1, focusX: 0.45 });
    assert.deepEqual(set.shots[0].reframe, { focusX: 0.45, source: "person" });
  });
});

describe("recipe choice by aspect ratio", () => {
  const everything = { forRecipe: () => ({}) } as unknown as ExecutorSet;
  const verticalOnly = { ...MOCK_RECIPES.find((recipe) => recipe.capability === "image_edit")!, id: "vertical-only-edit", title: "Vertical only", kind: "router" } as unknown as Recipe;

  test("a default skips a recipe without the ratio; an explicit one is refused by name", () => {
    const declared = { ...verticalOnly, limits: { aspectRatios: ["9:16"] }, provider: "test", model: "test/vertical", fieldMap: { prompt: { path: "prompt" } }, verified: "2026-12-10", openWeights: true } as unknown as Recipe;
    const recipes = [declared, ...MOCK_RECIPES];
    assert.equal(pickRecipe(recipes, everything, "image_edit", 0, [undefined, declared.id], undefined, "16:9").id, "mock-image-edit", "a project preference without 16:9 is passed over");
    assert.equal(pickRecipe(recipes, everything, "image_edit", 0, [undefined, declared.id], undefined, "9:16").id, declared.id);
    assert.throws(() => pickRecipe(recipes, everything, "image_edit", 0, [declared.id], undefined, "16:9"), /Vertical only does not make 16:9 output\./);
    assert.equal(pickRecipe(recipes, everything, "text_to_speech", 1, [undefined], undefined, "16:9").id, "mock-text-to-speech", "a voice-over is never filtered by ratio");
  });

  test("recipe_options reports, per option, whether it makes the proposal's ratio and whether that was verified", async () => {
    const harness = studio("video-studio", {});
    const options = await ok<{ aspectRatio: string | null; options: { id: string; supportsRatio: boolean | null; ratioVerified: boolean | null; fits: boolean }[] }>(harness.tools, "recipe_options", {
      projectId: harness.project.id,
      capability: "image_edit",
      references: 1,
      aspectRatio: "16:9",
    });
    assert.equal(options.aspectRatio, "16:9");
    const mock = options.options.find((option) => option.id === "mock-image-edit")!;
    assert.deepEqual([mock.supportsRatio, mock.ratioVerified, mock.fits], [true, false, true], "the mock makes any ratio and is never verified");
    const voice = await ok<{ aspectRatio: string | null; options: { supportsRatio: boolean | null }[] }>(harness.tools, "recipe_options", { projectId: harness.project.id, capability: "text_to_speech", aspectRatio: "16:9" });
    assert.equal(voice.aspectRatio, null);
    assert.ok(voice.options.every((option) => option.supportsRatio === null));
  });
});

