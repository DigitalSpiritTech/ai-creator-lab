/**
 * LTX 2.5 audio to video as a recipe (TASKS B41), offline: the workflow against Comfy Cloud's saved
 * object_info and against the B40 spike graph it came from, the sidecar's slots, the catalog entry
 * (listed for speech to video, verified at 9:16 by the December 22, 2026 run through the app, 9:16
 * only, not the capability default), the frames that cover a recording, and the audio-driven chain.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";
import {
  audioSlotNames,
  chainDrive,
  coveringLength,
  coversRecording,
  imageSlotNames,
  isAspectRatioVerified,
  nativeMaxSeconds,
  objectInfoCheck,
  recipeAspectRatios,
  resolveLengthStrategy,
  sidecarProblems,
  slotBindings,
  SlotSidecarSchema,
  snapLength,
  supportsAspectRatio,
  WorkflowGraphSchema,
  type WorkflowRecipe,
} from "@creator-lab/core/catalog";
import { DEFAULT_RECIPE_IDS, defaultRecipes, purposeRecipe, purposeRecipeId, recipesFor } from "@creator-lab/recipes/defaults";
import { planWorkflow } from "@creator-lab/executors/workflow";
import { A2V_NODES, ltxA2vGraph } from "../apps/creator/scripts/spike/voice-plan";

const workflowsDir = fileURLToPath(new URL("../packages/recipes/workflows", import.meta.url));
const read = (name: string) => JSON.parse(readFileSync(join(workflowsDir, name), "utf8"));
const objectInfo = (JSON.parse(readFileSync("tests/fixtures/spike/object-info-voice.json", "utf8")) as { nodes: Record<string, unknown> }).nodes;

const sidecar = SlotSidecarSchema.parse(read("ltx-2.5-a2v.slots.json"));
const graph = WorkflowGraphSchema.parse(read("ltx-2.5-a2v.api.json"));

type InputSpecs = Record<string, unknown>;
const declaredInputs = (classType: string): InputSpecs => {
  const entry = objectInfo[classType] as { input?: { required?: InputSpecs; optional?: InputSpecs } } | undefined;
  return { ...(entry?.input?.required ?? {}), ...(entry?.input?.optional ?? {}) };
};

async function recipe(): Promise<WorkflowRecipe> {
  const found = (await defaultRecipes(workflowsDir, { mocks: true })).find((entry) => entry.id === "ltx-2.5-a2v");
  assert.ok(found?.kind === "workflow");
  return found;
}

const speechInput = (durationSeconds: number) => ({ prompt: "Talk.", images: ["still.png"], audio: "voice.wav", aspectRatio: "9:16" as const, durationSeconds });

describe("the workflow", () => {
  test("every node and input checks against Comfy Cloud's object_info, with nothing ignored", () => {
    const { errors, warnings } = objectInfoCheck(graph, objectInfo);
    assert.deepEqual(errors, []);
    assert.deepEqual(warnings, []);
    // The same checker catches a broken copy of this file.
    const broken = structuredClone(graph);
    broken["11"].inputs.audio_latent = ["30", 0];
    broken["1"].inputs.unet_name = "ltx-9.safetensors";
    delete broken["31"].inputs.audio_vae;
    const found = objectInfoCheck(broken, objectInfo).errors.join("\n");
    assert.match(found, /node 11.audio_latent: takes LATENT, gets AUDIO from LoadAudio/);
    assert.match(found, /"ltx-9.safetensors" is not available/);
    assert.match(found, /node 31 \(LTXVAudioVAEEncode\): missing required audio_vae/);
  });

  test("it is the B40 spike graph: the i2v graph, the speech encoded and frozen under a zero mask, its waveform in the clip", () => {
    const prompt = graph["5"].inputs.text as string;
    const spike = ltxA2vGraph({ prompt, frames: 121, seed: 42, prefix: "ai-creator-lab/ltx-a2v" });
    spike[A2V_NODES.audio].inputs.audio = graph["30"].inputs.audio;
    assert.deepEqual(graph, spike);
    // The parts the i2v graph shares, unchanged.
    const i2v = WorkflowGraphSchema.parse(read("ltx-2.5-i2v.api.json"));
    for (const id of ["1", "2", "3", "4", "6", "7", "8", "12", "13", "14", "15", "16", "17", "18", "22", "23", "24"]) assert.deepEqual(graph[id], i2v[id], `node ${id}`);
    assert.ok(!Object.values(graph).some((node) => node.class_type === "LTXVEmptyLatentAudio" || node.class_type === "LTXVAudioVAEDecode"), "no generated sound, nothing decoded from the audio latent");
    assert.deepEqual(graph["11"].inputs.audio_latent, ["33", 0]);
    assert.deepEqual(graph["33"], { class_type: "SetLatentNoiseMask", inputs: { samples: ["31", 0], mask: ["32", 0] } });
    assert.deepEqual(graph["32"].inputs, { value: 0, width: 1024, height: 1024 });
    assert.deepEqual(graph["31"].inputs, { audio: ["30", 0], audio_vae: ["4", 0] });
    assert.deepEqual(graph["21"].inputs.audio, ["30", 0]);
    assert.equal(graph["9"].class_type, "SaveVideo");
    assert.equal(graph["9"].inputs.filename_prefix, "ai-creator-lab/ltx-a2v");
  });
});

describe("the sidecar", () => {
  test("every slot resolves to a node input the graph has and Comfy Cloud declares", () => {
    assert.deepEqual(sidecarProblems(sidecar, graph), []);
    assert.deepEqual(Object.keys(sidecar.slots), ["prompt", "image", "voice", "width", "height", "length", "seed", "imageStrength", "imgCompression"]);
    for (const [name, slot] of Object.entries(sidecar.slots)) {
      for (const binding of slotBindings(slot)) {
        const node = graph[binding.node];
        assert.ok(binding.input in declaredInputs(node.class_type), `${name}: ${node.class_type} declares ${binding.input}`);
      }
    }
    assert.deepEqual(imageSlotNames(sidecar), ["image"]);
    assert.deepEqual(audioSlotNames(sidecar), ["voice"]);
    assert.equal(graph[sidecar.outputNode].class_type, "SaveVideo");
    assert.equal(sidecar.capability, "speech_to_video");
    assert.deepEqual(sidecar.limits.sizes, [[576, 1024]]);
    assert.deepEqual(sidecar.limits.length, { default: 121, rule: "8n+1", max: 121, cover: true });
    assert.equal(sidecar.limits.fps, 24);
  });
});

describe("the recipe", () => {
  test("listed for speech to video beside Wan S2V, which stays the capability default", async () => {
    const recipes = await defaultRecipes(workflowsDir, { mocks: true });
    // Both verified now, so they keep catalog order (the sidecars load by file name), mocks last.
    assert.deepEqual(recipesFor(recipes, "speech_to_video").map((entry) => entry.id), ["ltx-2.5-a2v", "wan-2.2-s2v", "mock-speech-to-video"]);
    assert.deepEqual(DEFAULT_RECIPE_IDS.speech_to_video, { primary: "wan-2.2-s2v", mock: "mock-speech-to-video" });
    const ltx = await recipe();
    assert.equal(ltx.title, "LTX 2.5 audio to video on Comfy Cloud");
    assert.ok(ltx.openWeights && ltx.fitImages);
    assert.equal(ltx.ceilingUsd, 0.09);
    // Never picked over Wan S2V for a clip; A41 makes it the default for a recording made from a read only.
    assert.deepEqual(ltx.tags, ["offered", "read_recording"]);
    assert.equal(purposeRecipe(recipes, "read_recording")?.id, "ltx-2.5-a2v");
  });

  test("verified by the December 22, 2026 run through the app: its first date kept, 9:16 verified, the December 23 runs' cost in its hint", async () => {
    const ltx = await recipe();
    // docs/VERIFICATION.md, 2026-12-22 13:01: a recording from a read, three segments at 576x1024.
    assert.equal(ltx.verified, "2026-12-22");
    assert.deepEqual(ltx.verifiedAspectRatios, ["9:16"]);
    assert.equal(isAspectRatioVerified(ltx, "9:16"), true);
    assert.equal(isAspectRatioVerified(ltx, "16:9"), false);
    assert.ok(ltx.costHint.length <= 200, `${ltx.costHint.length} characters`);
    // docs/VERIFICATION.md, 2026-12-23 13:01 (B42): beat clips from their reads, in one run and in two.
    assert.match(ltx.costHint, /^About 8 credits for a 71-frame clip and 10 for three runs of 61, 61, and 121 frames at 576x1024 \(December 23, 2026\); 13 for three on December 22\./);
    // The ceiling set from the B40 spike's dearest run per frame stays: 8 for 71 frames scales to
    // about 13.6 for 121, under its 18.9 credits.
    assert.equal(ltx.ceilingUsd, 0.09);
    assert.match(ltx.costHint, /Reserves up to 0\.09 USD \(18\.9 credits\) a run\.$/);
    assert.doesNotMatch(`${ltx.costHint} ${ltx.notes}`, /not (yet )?(verified|run)|unverified|expected/i);
  });

  test("the read recording's default counts only while its recipe is verified", async () => {
    const recipes = await defaultRecipes(workflowsDir, { mocks: true });
    const unverified = recipes.map((entry) => (entry.id === "ltx-2.5-a2v" ? { ...entry, verified: null } : entry));
    assert.equal(purposeRecipe(unverified, "read_recording"), undefined, "no purpose counts before its recipe's logged run");
    assert.equal(purposeRecipeId("read_recording"), "ltx-2.5-a2v");
  });

  test("9:16 at 576x1024 only", async () => {
    const ltx = await recipe();
    assert.deepEqual(recipeAspectRatios(ltx), ["9:16"]);
    assert.equal(supportsAspectRatio(ltx, "16:9"), false);
    const plan = planWorkflow(ltx, speechInput(2.6), graph, 1);
    assert.deepEqual([plan.width, plan.height], [576, 1024]);
    assert.throws(() => planWorkflow(ltx, { ...speechInput(2.6), aspectRatio: "16:9" }, graph, 1), /no preset size for 16:9/);
    assert.throws(() => planWorkflow(ltx, { ...speechInput(2.6), audio: undefined }, graph, 1), /needs a voice sample/);
  });
});

describe("frames from the recording's length", () => {
  test("8n+1 at 24 fps, rounded up so the speech never outlasts the video", async () => {
    const ltx = await recipe();
    const frames = (seconds: number) => planWorkflow(ltx, speechInput(seconds), graph, 1).length;
    // The spike's clips: 73 frames for line 1, 65 for line 2 and every chain segment.
    assert.equal(frames(73 / 24), 73);
    assert.equal(frames(65 / 24), 65);
    assert.equal(frames(2.6), 65);
    assert.equal(frames(3.0), 73);
    assert.equal(frames(1), 25);
    assert.equal(frames(4.5), 113, "108 frames of speech; snapping to the nearest would give 105 and cut it");
    assert.equal(snapLength(4.5 * 24, "8n+1", 121), 105);
    assert.equal(frames(5.04), 121, "the most one run makes");
    for (const seconds of [0.4, 1.7, 2.01, 3.33, 4.04, 4.99]) {
      const count = frames(seconds)!;
      assert.equal((count - 1) % 8, 0, `${seconds} s`);
      assert.ok(count / 24 >= seconds && (count - 8) / 24 < seconds, `${seconds} s in ${count} frames`);
    }
    const plan = planWorkflow(ltx, speechInput(2.6), graph, 1);
    assert.deepEqual(plan.audio, { slot: "voice", path: "voice.wav" });
    assert.deepEqual(plan.expectation, { media: "video", width: 576, height: 1024, frames: 65, fps: 24 });
  });

  test("over the per-run limit it is refused, never cut: a longer recording is chained", async () => {
    const ltx = await recipe();
    assert.throws(() => planWorkflow(ltx, speechInput(5.1), graph, 1), /5.1 s needs 129 frames; LTX 2.5 audio to video on Comfy Cloud makes at most 121 \(5.04 s\)/);
    assert.equal(planWorkflow(ltx, { ...speechInput(9), length: 97 }, graph, 1).length, 97, "an explicit length is the caller's");
    assert.throws(() => planWorkflow(ltx, { ...speechInput(9), length: 98 }, graph, 1), /breaks the 8n\+1 rule/);
  });

  test("coveringLength", () => {
    assert.equal(coveringLength(2.6, 24, "8n+1"), 65);
    assert.equal(coveringLength(65 / 24, 24, "8n+1"), 65);
    assert.equal(coveringLength(5, 24, "8n+1"), 121);
    assert.equal(coveringLength(3, 16, "4n+1"), 49);
    assert.equal(coveringLength(0.01, 24, "8n+1"), 1);
    assert.equal(coveringLength(2.5, 24), 60);
  });
});

describe("the audio-driven chain", () => {
  test("chain drive is the audio; one run up to 5.04 s with no slack, then segments that each fit one run", async () => {
    const ltx = await recipe();
    assert.equal(chainDrive(ltx), "audio");
    assert.equal(coversRecording(ltx), true);
    assert.equal(nativeMaxSeconds(ltx), 5.04);
    assert.equal(resolveLengthStrategy(ltx, 5.04).kind, "native");
    const over = resolveLengthStrategy(ltx, 5.05);
    assert.ok(over.kind === "chained" && over.drive === "audio" && over.plan.segments.length === 2);
    for (let seconds = 5.05; seconds <= 60; seconds += 0.73) {
      const strategy = resolveLengthStrategy(ltx, seconds);
      assert.ok(strategy.kind === "chained" && strategy.drive === "audio", `${seconds} s`);
      for (const segment of strategy.plan.segments) {
        const plan = planWorkflow(ltx, speechInput(segment.durationSeconds), graph, 1);
        assert.ok(plan.length! <= 121 && plan.length! / 24 >= segment.durationSeconds, `${seconds} s, segment ${segment.index}`);
      }
    }
    assert.equal(resolveLengthStrategy(ltx, 60).kind, "chained", "a 60 s recording fits 13 segments");
  });

  test("Wan 2.2 S2V covers its recording too (B43); recipes without the rule keep their half second of slack", async () => {
    const recipes = await defaultRecipes(workflowsDir, { mocks: true });
    const byId = (id: string) => recipes.find((entry) => entry.id === id)!;
    const wan = byId("wan-2.2-s2v");
    assert.equal(coversRecording(wan), true);
    assert.equal(resolveLengthStrategy(wan, 4.81).kind, "native", "77 frames at 16 fps");
    assert.equal(resolveLengthStrategy(wan, 5).kind, "chained", "past 77 frames the speech would run past the last frame");
    // A single speech-mode clip rounds up to the next 4n+1 instead of to the nearest: 3.1 s is 53 frames (49 before).
    assert.ok(wan.kind === "workflow");
    const wanGraph = WorkflowGraphSchema.parse(read("wan-2.2-s2v.api.json"));
    const wanFrames = (seconds: number) => planWorkflow(wan, speechInput(seconds), wanGraph, 1).length;
    assert.equal(wanFrames(3.1), 53);
    assert.equal(snapLength(3.1 * 16, "4n+1", 77), 49);
    assert.equal(wanFrames(4.81), 77);
    assert.throws(() => planWorkflow(wan, speechInput(4.9), wanGraph, 1), /4\.9 s needs 81 frames; Wan 2\.2 S2V speech to video on Comfy Cloud makes at most 77 \(4\.81 s\)/);
    for (const id of ["ltx-2.5-i2v", "wan-2.2-i2v", "minimax-h3-i2v"]) {
      assert.equal(coversRecording(byId(id)), false, id);
      assert.equal(resolveLengthStrategy(byId(id), nativeMaxSeconds(byId(id))! + 0.4).kind, "native", id);
    }
  });
});
