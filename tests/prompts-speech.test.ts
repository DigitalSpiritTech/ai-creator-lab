/**
 * The clip prompt for supplied speech (C18, C19). The B40 spike sent the speech-mode `clipPrompt`
 * unchanged to LTX 2.5 audio to video and the lips followed the speech (docs/VERIFICATION.md,
 * 2026-12-21 12:41); that paragraph is pinned here word for word, and it is what every speech to
 * video recipe gets. A recording made from a read (a chain joined with hard cuts) sends it on every
 * segment with nothing added: no words, no continuity sentences. A chain joined with crossfades
 * keeps its continuity sentences. Offline: a placeholder key, the network blocked, the mock voice.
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
import { clipPrompt } from "@creator-lab/recipes/prompts";
import { renderPrompt } from "@creator-lab/recipes/render";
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

/** The same paragraph for a horizontal piece: the steady eye-level camera in place of the phone. */
const SPIKE_PROMPT_16_9 =
  "Use the provided start image as the first frame. The person in the start image looks into the camera and talks naturally, mouth and expression following the voice, with small natural head movement. The product keeps the shape and proportions it has in the start image, its front toward the camera. A steady eye-level camera on a tripod keeps the framing of the start image, no cuts, natural real-time speed.";

const LINE = "Three things I love about this Ridgeline bottle.";

function speechSpec(line: string, format?: "9:16" | "16:9"): ClipSpec {
  return ShotSpecSchema.parse({ kind: "clip", mode: "speech", beat: spikeBeat(line), durationSeconds: 5, product: SPIKE_PRODUCT, ...(format ? { format } : {}) }) as ClipSpec;
}

async function catalog(): Promise<Recipe[]> {
  return defaultRecipes(workflowsDir, { mocks: true });
}

describe("the clip prompt for supplied speech (pure)", () => {
  test("speech mode is the spike's prompt, word for word", () => {
    assert.equal(clipPrompt(spikeBeat(LINE), { speech: true, product: SPIKE_PRODUCT }), SPIKE_PROMPT);
  });

  test("every speech to video recipe gets the spike's prompt: LTX 2.5 audio to video, Wan 2.2 S2V, and the mock; the words are never sent", async () => {
    const recipes = await catalog();
    for (const id of ["ltx-2.5-a2v", "wan-2.2-s2v", "mock-speech-to-video"]) {
      const recipe = recipes.find((entry) => entry.id === id);
      assert.ok(recipe, `${id} is in the catalog`);
      const rendered = renderPrompt(speechSpec(LINE), recipe);
      assert.ok(rendered.ok, id);
      assert.equal(rendered.prompt, SPIKE_PROMPT, id);
      assert.ok(!rendered.prompt.includes("Three things"), `${id}: the line is not in the prompt`);
    }
  });

  test("horizontal: the spike's paragraph with the 16:9 camera line", async () => {
    const ltx = (await catalog()).find((recipe) => recipe.id === "ltx-2.5-a2v")!;
    const rendered = renderPrompt(speechSpec(LINE, "16:9"), ltx);
    assert.ok(rendered.ok);
    assert.equal(rendered.prompt, SPIKE_PROMPT_16_9);
  });

  test("a start-mode talking clip on the same recipe still speaks its line as before", async () => {
    const ltx = (await catalog()).find((recipe) => recipe.id === "ltx-2.5-a2v")!;
    const spec = { ...speechSpec(LINE), mode: "start" as const };
    const rendered = renderPrompt(spec, ltx);
    assert.ok(rendered.ok);
    assert.equal(rendered.prompt, clipPrompt(spec.beat, { product: SPIKE_PRODUCT }));
    assert.match(rendered.prompt, /says in a relaxed, natural voice, "Three things I love/);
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

  /** A proposal's prompt as its segments' prompts, each without its "[Segment n of m, ...]" heading. */
  function segmentPrompts(prompt: string): string[] {
    return prompt.split(/\n\n(?=\[Segment )/).map((block) => block.replace(/^\[Segment \d+ of \d+, [^\]]+\]\n/, ""));
  }

  test("every segment, first, middle, and last, is the spike's prompt word for word; the crossfade chain keeps its continuity sentences", async () => {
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
    // A product on the card, so the spike's product clause is in every segment.
    await ok("save_product", { projectId: project.id, product: { name: "Ridgeline 32 oz bottle", appearance: SPIKE_PRODUCT.appearance, allowedClaims: ["Keeps drinks cold 24 hours"] } });
    const { script } = await ok<{ script: { id: string } }>("save_script", { projectId: project.id, title: "Cold all day", beats: THREE });
    const contentId = (await ok<{ id: string }>("plan_shots", { projectId: project.id, scriptId: script.id })).id;
    const still = await generateAssets(store, now, { projectId: project.id, target: { kind: "shot", contentId, beatIndex: 1, slot: "still" } });
    await ok("approve", { kind: "still", contentId, beatIndex: 1, assetId: still.assetIds[0] });

    // The old path, with no read: a chain joined with crossfades keeps its continuity sentences as they were.
    const crossfade = await ok("generate_take", { contentId, recipeId: "mock-image-to-video" });
    assert.match(crossfade.estimate.note ?? "", /Chained recording: 3 segments of [\d.]+ s with [\d.]+ s crossfades/);
    const faded = segmentPrompts(crossfade.prompt);
    assert.equal(faded.length, 3);
    assert.equal(CONTINUES_FROM, "Use the provided start image as the first frame; it is the last moment of the previous shot, so the motion carries on from it without a reset.");
    assert.equal(SETS_UP.talking, "In the last second the person keeps the same framing and pose and glances back to the lens mid-thought, ready to go on.");
    assert.ok(faded[0].startsWith("Use the provided start image as the first frame. "));
    assert.ok(faded[1].startsWith(`${CONTINUES_FROM} `) && faded[2].startsWith(`${CONTINUES_FROM} `));
    assert.ok(faded[0].endsWith(` ${SETS_UP.talking}`) && faded[1].endsWith(` ${SETS_UP.talking}`));
    assert.ok(!faded[2].includes(SETS_UP.talking));

    // The read, approved; then the recording made from it on LTX 2.5 audio to video.
    const read = await ok("generate_voice_over", { projectId: project.id, contentId, read: true, recipeId: "mock-text-to-speech" });
    const submitted = await ok<{ results: { assetIds: string[] }[] }>("submit_proposal", { proposal: read, wait: true, confirmUnquoted: true });
    await ok("approve", { kind: "read", contentId, assetId: submitted.results[0].assetIds[0] });
    // Any speech to video recipe: without a key the mock follows the read, with the same segments.
    const mock = await ok("generate_take", { contentId });
    assert.equal(mock.recipeId, "mock-speech-to-video");
    assert.deepEqual(segmentPrompts(mock.prompt), [SPIKE_PROMPT, SPIKE_PROMPT, SPIKE_PROMPT]);
    writeSecrets(store.dataDir, { comfyApiKey: "comfy-placeholder-key-not-real" });
    const keyed: ToolContext = { ...tools, generation: { ...createGenerationContext(store, { workflowsDir }), allowanceUsd: () => 5 } };
    const result = await callTool(keyed, "generate_take", { contentId });
    assert.ok(result.ok, result.ok ? "" : result.failure.message);
    const proposal = result.output as GenerationProposal;
    assert.equal(proposal.recipeId, "ltx-2.5-a2v");
    assert.match(proposal.estimate.note ?? "", /Recording from the approved read: 3 segments/);
    const segments = segmentPrompts(proposal.prompt);
    assert.equal(segments.length, 3, proposal.prompt);
    for (const [index, prompt] of segments.entries()) assert.equal(prompt, SPIKE_PROMPT, `segment ${index + 1} of 3`);
    for (const line of THREE.map((beat) => beat.spokenLine ?? "")) assert.ok(!proposal.prompt.includes(line), "no words are sent");
  });
});
