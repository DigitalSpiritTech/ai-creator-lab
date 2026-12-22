/**
 * The clip prompt for supplied speech (C18). The B40 spike sent the speech-mode `clipPrompt` unchanged
 * to LTX 2.5 audio to video and the lips followed the speech (docs/VERIFICATION.md, 2026-12-21
 * 12:41); that paragraph is pinned here word for word. On LTX audio to video one sentence is added
 * that names the words the recording says, quoted as LTX reads dialogue; Wan 2.2 S2V and the mock
 * keep the spike's paragraph. A recording made from a read gives each segment its own words, never
 * the whole script. Offline: a placeholder key, the network blocked, the mock voice.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Recipe } from "@creator-lab/core/catalog";
import type { GenerationProposal } from "@creator-lab/core/domain/job";
import type { BeatInput } from "@creator-lab/core/domain/script";
import { BeatSchema } from "@creator-lab/core/domain/script";
import { type ClipSpec, ShotSpecSchema } from "@creator-lab/core/domain/shot-spec";
import { CONTINUES_FROM, SETS_UP } from "@creator-lab/recipes/chain";
import { defaultRecipes } from "@creator-lab/recipes/defaults";
import { PROMPT_LIMIT, clipPrompt } from "@creator-lab/recipes/prompts";
import { quotesHeardWords, renderPrompt } from "@creator-lab/recipes/render";
import { FISH_STOCK_VOICES } from "@creator-lab/recipes/voices";
import { writeSecrets } from "@/server/secrets";
import { type ToolContext, callTool, createGenerationContext } from "@/server/tools";
import { averyBible, clock, generateAssets, seedProject, tempStore } from "./support/domain-fixtures";

const workflowsDir = fileURLToPath(new URL("../packages/recipes/workflows", import.meta.url));

/** The spike's beat and product (`apps/creator/scripts/spike/voice.ts`, `speechPrompt`). */
const SPIKE_PRODUCT = { name: "Ridgeline bottle", appearance: "a matte dark green steel bottle with a black screw cap" };
function spikeBeat(line: string) {
  return BeatSchema.parse({
    index: 1,
    type: "talking",
    purpose: "hook",
    spokenLine: line,
    onScreenText: "",
    visual: "Avery Lane at a bright kitchen counter with the Ridgeline bottle beside her, talking to the camera",
    setting: "a bright kitchen counter by a window",
    productVisible: true,
    durationSeconds: 5,
  });
}

/** The prompt the B40 spike sent to every LTX audio-to-video and Wan S2V clip, word for word. */
const SPIKE_PROMPT =
  "Use the provided start image as the first frame. The person in the start image looks into the phone camera and talks naturally, mouth and expression following the voice, with small natural head movement. The product keeps the shape and proportions it has in the start image, its front toward the camera. Handheld phone framing with a subtle natural sway, no cuts, natural real-time speed.";

const LINE = "Three things I love about this Ridgeline bottle.";

function speechSpec(line: string, format?: "9:16" | "16:9"): ClipSpec {
  return ShotSpecSchema.parse({ kind: "clip", mode: "speech", beat: spikeBeat(line), durationSeconds: 5, product: SPIKE_PRODUCT, ...(format ? { format } : {}) }) as ClipSpec;
}

async function catalog(): Promise<Recipe[]> {
  return defaultRecipes(workflowsDir, { mocks: true });
}

describe("the clip prompt for supplied speech (pure)", () => {
  test("speech mode without words is the spike's prompt, word for word", () => {
    assert.equal(clipPrompt(spikeBeat(LINE), { speech: true, product: SPIKE_PRODUCT }), SPIKE_PROMPT);
  });

  test("on LTX 2.5 audio to video the words the recording says are named after the action, and nothing else changes", async () => {
    const recipes = await catalog();
    const ltx = recipes.find((recipe) => recipe.id === "ltx-2.5-a2v")!;
    assert.ok(ltx, "ltx-2.5-a2v is in the catalog");
    const rendered = renderPrompt(speechSpec(LINE), ltx);
    assert.ok(rendered.ok);
    assert.equal(
      rendered.prompt,
      "Use the provided start image as the first frame. The person in the start image looks into the phone camera and talks naturally, mouth and expression following the voice, with small natural head movement. The words the person says are \"Three things I love about this Ridgeline bottle.\" The product keeps the shape and proportions it has in the start image, its front toward the camera. Handheld phone framing with a subtle natural sway, no cuts, natural real-time speed.",
    );
    // The only difference from the spike's prompt is that one sentence.
    assert.equal(rendered.prompt.replace(` The words the person says are "${LINE}"`, ""), SPIKE_PROMPT);
    // It describes the sound; it never asks for a line to be said, written, or changed.
    assert.doesNotMatch(rendered.prompt, /\b(says in|say|write|rewrite|repeat|change|voice-over|narrator)\b/i);
    assert.doesNotMatch(rendered.prompt, /Quiet ambient sound|no music/, "no ambience line: the sound is the recording");
    // A line without end punctuation gets a period inside the quotes, as the spoken prompt does.
    const bare = renderPrompt(speechSpec("Cold at five, still"), ltx);
    assert.ok(bare.ok && bare.prompt.includes('The words the person says are "Cold at five, still."'));
  });

  test("horizontal: the steady eye-level camera, with the words", async () => {
    const ltx = (await catalog()).find((recipe) => recipe.id === "ltx-2.5-a2v")!;
    const rendered = renderPrompt(speechSpec(LINE, "16:9"), ltx);
    assert.ok(rendered.ok);
    assert.match(rendered.prompt, /looks into the camera and talks naturally/);
    assert.match(rendered.prompt, /The words the person says are "Three things I love about this Ridgeline bottle\." /);
    assert.match(rendered.prompt, /A steady eye-level camera on a tripod keeps the framing of the start image, no cuts, natural real-time speed\.$/);
  });

  test("Wan 2.2 S2V and the mock keep the spike's wordless prompt; only LTX audio to video quotes the words", async () => {
    const recipes = await catalog();
    const byId = (id: string) => recipes.find((recipe) => recipe.id === id)!;
    for (const id of ["wan-2.2-s2v", "mock-speech-to-video"]) {
      const rendered = renderPrompt(speechSpec(LINE), byId(id));
      assert.ok(rendered.ok, id);
      assert.equal(rendered.prompt, SPIKE_PROMPT, id);
      assert.equal(quotesHeardWords(byId(id)), false, id);
    }
    assert.equal(quotesHeardWords(byId("ltx-2.5-a2v")), true);
    // An LTX recipe of another capability never takes the speech sentence.
    assert.equal(quotesHeardWords(byId("ltx-2.5-i2v")), false);
    assert.equal(quotesHeardWords({ id: "router-ltx-a2v", kind: "router", capability: "speech_to_video", model: "ltx/ltx-2-5-a2v" }), true);
    assert.equal(quotesHeardWords({ id: "router-other", kind: "router", capability: "speech_to_video", model: "other/model" }), false);
  });

  test("a start-mode talking clip on the same recipe still speaks its line as before", async () => {
    const ltx = (await catalog()).find((recipe) => recipe.id === "ltx-2.5-a2v")!;
    const spec = { ...speechSpec(LINE), mode: "start" as const };
    const rendered = renderPrompt(spec, ltx);
    assert.ok(rendered.ok);
    assert.equal(rendered.prompt, clipPrompt(spec.beat, { product: SPIKE_PRODUCT }));
    assert.match(rendered.prompt, /says in a relaxed, natural voice, "Three things I love/);
  });

  test("a whole Ad's lines in one run stay within the prompt limit", async () => {
    const ltx = (await catalog()).find((recipe) => recipe.id === "ltx-2.5-a2v")!;
    const words = Array.from({ length: 8 }, () => "It was still cold at five in the morning, and it fits the cup holder.").join(" ");
    const spec = speechSpec(LINE);
    const rendered = renderPrompt({ ...spec, beat: { ...spec.beat, spokenLine: words.slice(0, 300) } }, ltx);
    assert.ok(rendered.ok);
    assert.ok(rendered.prompt.length < PROMPT_LIMIT);
  });
});

describe("a recording made from a read on LTX 2.5 audio to video", () => {
  const cleanups: (() => unknown)[] = [];
  const realFetch = globalThis.fetch;
  afterEach(async () => {
    globalThis.fetch = realFetch;
    while (cleanups.length) await cleanups.pop()!();
  });

  const THREE: BeatInput[] = [
    { type: "talking", purpose: "hook", spokenLine: "It was still cold at five in the morning.", visual: "Avery holds the bottle up.", setting: "a kitchen", durationSeconds: 4 },
    { type: "broll", purpose: "proof", spokenLine: "And it fits the cup holder in my car.", visual: "The bottle in a cup holder.", setting: "a car", durationSeconds: 4 },
    { type: "talking", purpose: "cta", spokenLine: "Grab one before the weekend sale ends tonight.", visual: "Avery smiles at the camera.", setting: "a kitchen", durationSeconds: 4 },
  ];

  test("each segment's prompt carries that segment's words and no other segment's", async () => {
    // Nothing here may reach a provider: the key is a placeholder and the network is closed.
    globalThis.fetch = () => Promise.reject(new Error("This test blocks the network."));
    const { store, cleanup } = tempStore();
    cleanups.push(cleanup);
    const now = clock();
    const tools: ToolContext = { store, now, newId: randomUUID, generation: { ...createGenerationContext(store, { workflowsDir }), allowanceUsd: () => 5, sleep: async () => undefined } };
    const project = seedProject(store, now);
    const ok = async <T = GenerationProposal>(name: string, input: unknown): Promise<T> => {
      const result = await callTool(tools, name, input);
      if (!result.ok) assert.fail(`${name} failed: ${result.failure.code} ${result.failure.message}`);
      return result.output as T;
    };
    const { character } = await ok<{ character: { id: string } }>("save_character_bible", { projectId: project.id, bible: averyBible() });
    await ok("set_character_voice", { characterId: character.id, voice: FISH_STOCK_VOICES[0] });
    const { script } = await ok<{ script: { id: string } }>("save_script", { projectId: project.id, title: "Cold all day", beats: THREE });
    const contentId = (await ok<{ id: string }>("plan_shots", { projectId: project.id, scriptId: script.id })).id;
    const still = await generateAssets(store, now, { projectId: project.id, target: { kind: "shot", contentId, beatIndex: 1, slot: "still" } });
    await ok("approve", { kind: "still", contentId, beatIndex: 1, assetId: still.assetIds[0] });
    const read = await ok("generate_voice_over", { projectId: project.id, contentId, read: true, recipeId: "mock-text-to-speech" });
    const submitted = await ok<{ results: { assetIds: string[] }[] }>("submit_proposal", { proposal: read, wait: true, confirmUnquoted: true });
    const readId = submitted.results[0].assetIds[0];
    await ok("approve", { kind: "read", contentId, assetId: readId });

    writeSecrets(store.dataDir, { comfyApiKey: "comfy-placeholder-key-not-real" });
    const keyed: ToolContext = { ...tools, generation: { ...createGenerationContext(store, { workflowsDir }), allowanceUsd: () => 5 } };
    const result = await callTool(keyed, "generate_take", { contentId });
    assert.ok(result.ok, result.ok ? "" : result.failure.message);
    const proposal = result.output as GenerationProposal;
    assert.equal(proposal.recipeId, "ltx-2.5-a2v");
    const blocks = proposal.prompt.split(/\n\n(?=\[Segment )/);
    assert.equal(blocks.length, 3, proposal.prompt);
    const lines = THREE.map((beat) => beat.spokenLine ?? "");
    blocks.forEach((block, index) => {
      assert.match(block, new RegExp(`^\\[Segment ${index + 1} of 3, `));
      assert.ok(block.includes(`The words the person says are "${lines[index]}"`), `segment ${index + 1} names its own line:\n${block}`);
      for (const [other, line] of lines.entries()) {
        if (other !== index) assert.ok(!block.includes(line), `segment ${index + 1} does not carry line ${other + 1}`);
      }
      // The spike's paragraph, with the continuity A41's chain writes in around it.
      assert.match(block, /talks naturally, mouth and expression following the voice, with small natural head movement\./);
      if (index > 0) assert.ok(block.includes(CONTINUES_FROM), `segment ${index + 1} carries on from the frame before`);
      if (index < 2) assert.ok(block.endsWith(SETS_UP.talking), `segment ${index + 1} sets up the next`);
    });
  });
});
