/**
 * Format-aware prompts (PRD F14, C11): every still and clip renderer family in horizontal 16:9 for a
 * Video, and the image_edit families' recompose of a horizontal still into a vertical Short frame.
 * Snapshots live in `tests/fixtures/prompts/`; the vertical 9:16 snapshots in prompts-renderers and
 * agent-prompts are untouched, and a spec that says 9:16 renders exactly what a spec without a
 * format did.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import type { PromptStyle } from "@creator-lab/core/catalog";
import { ShotSpecSchema } from "@creator-lab/core/domain/shot-spec";
import { H3_PROMPT_LIMIT } from "@creator-lab/recipes/prompts-minimax-h3";
import { PROMPT_LIMIT, RECOMPOSE, clipPrompt, stillPrompt } from "@creator-lab/recipes/prompts";
import { renderPrompt } from "@creator-lab/recipes/render";
import { RIDGELINE_APPEARANCE } from "./support/domain-fixtures";
import { PRODUCT, WARDROBE, fixtureBeats, fixtureBible, horizontalPromptCases } from "./support/prompt-cases";
import { CLIP_CASES, IMAGE_CASES, RECOMPOSE_CASES, horizontalRenderCases, renderSpecs, styleRecipe } from "./support/render-cases";

function snapshots(name: string): Record<string, string> {
  return JSON.parse(readFileSync(new URL(`./fixtures/prompts/${name}`, import.meta.url), "utf8")) as Record<string, string>;
}

const HOUSE = snapshots("format-house.json");
const RENDERERS = snapshots("format-renderers.json");

describe("horizontal and recompose prompts", () => {
  test("the house templates match their snapshots", () => {
    const cases = horizontalPromptCases();
    assert.deepEqual(Object.keys(cases), Object.keys(HOUSE));
    for (const [name, prompt] of Object.entries(cases)) assert.equal(prompt, HOUSE[name], name);
  });

  test("every renderer family matches its snapshots", () => {
    const cases = horizontalRenderCases();
    assert.deepEqual(Object.keys(cases), Object.keys(RENDERERS));
    for (const [name, prompt] of Object.entries(cases)) assert.equal(prompt, RENDERERS[name], name);
  });

  test("render without errors and stay within each style's limit", () => {
    for (const [name, prompt] of Object.entries({ ...horizontalPromptCases(), ...horizontalRenderCases() })) {
      assert.doesNotMatch(prompt, /^ERROR/, name);
      const limit = name.startsWith("minimax-h3:") ? H3_PROMPT_LIMIT : PROMPT_LIMIT;
      assert.ok(prompt.length < limit, `${name} is ${prompt.length} characters`);
    }
  });

  test("a spec that says 9:16 renders byte for byte what the vertical snapshots hold", () => {
    const specs = renderSpecs();
    for (const style of ["standard", "gemini-image", "gpt-image", "minimax-h3"] as PromptStyle[]) {
      for (const name of [...IMAGE_CASES, ...CLIP_CASES]) {
        const spec = specs[name];
        if (spec.kind !== "still" && spec.kind !== "clip") continue;
        assert.equal(spec.format, "9:16", `${name} defaults to vertical`);
        const capability = spec.kind === "clip" ? "image_to_video" : "image_edit";
        const vertical = renderPrompt(ShotSpecSchema.parse({ ...spec, format: "9:16" }), styleRecipe(style, capability));
        const unset = renderPrompt(spec, styleRecipe(style, capability));
        assert.deepEqual(vertical, unset, `${style}:${name}`);
      }
    }
    const [hook] = fixtureBeats();
    const bible = fixtureBible();
    const parts = { beat: hook, bible, wardrobe: WARDROBE, character: { mode: "sheet" as const, image: 1 }, product: { name: PRODUCT, image: 2 } };
    assert.equal(stillPrompt({ ...parts, format: "9:16" }), stillPrompt(parts));
    assert.equal(clipPrompt(hook, { product: { name: PRODUCT }, format: "9:16" }), clipPrompt(hook, { product: { name: PRODUCT } }));
  });

  test("16:9 stills say horizontal in the same candid creator look, with no phone or vertical wording", () => {
    const house = horizontalPromptCases();
    for (const name of ["stillTalkingSheet", "stillTalkingFaceBody", "stillBroll", "stillTextcardWithSet"]) {
      assert.match(house[name], /Horizontal 16:9 video frame, natural light, candid creator look\./, name);
    }
    const rendered = horizontalRenderCases();
    for (const [name, prompt] of Object.entries(rendered)) {
      if (!name.includes(":16:9:still")) continue;
      assert.match(prompt, /horizontal 16:9/i, name);
      assert.doesNotMatch(prompt, /\bvertical\b|9:16|phone (photo|camera|frame|border)|held at arm/i, name);
      assert.doesNotMatch(prompt, /Ridgeline/, name);
    }
    assert.match(house.stillTextcardWithSet, /empty space across the lower third/, "captions sit in the lower third of a horizontal export");
    assert.match(house.stillTalkingSheet, /talking to a camera at eye level, framed from the chest up near the center of the frame/);
  });

  test("16:9 clips frame for a steady camera in every clip family and keep the LTX rules", () => {
    const house = horizontalPromptCases();
    for (const name of ["clipTalking", "clipTalkingSpeech"]) {
      assert.match(house[name], /looks into the camera/, name);
      assert.match(house[name], /A steady eye-level camera on a tripod keeps the framing of the start image, no cuts, natural real-time speed\./, name);
    }
    for (const name of ["clipTalking", "clipTalkingSpeech", "clipBroll", "clipTextcard"]) {
      const prompt = house[name];
      assert.ok(prompt.startsWith("Use the provided start image as the first frame. "), name);
      assert.doesNotMatch(prompt, /phone|vertical/i, name);
      assert.ok(prompt.split(/\s+/).length <= 110, `${name} stays at or under 110 words`);
    }
    const rendered = horizontalRenderCases();
    assert.match(rendered["minimax-h3:16:9:clipTalking"], /Live-action, candid horizontal 16:9 creator-video style/);
    assert.match(rendered["minimax-h3:16:9:clipTalking"], /looks into the camera and talks/);
    assert.match(rendered["minimax-h3:16:9:clipTalking"], /The camera holds a static shot at eye level, keeping the framing of <Picture 1>\./);
    for (const name of CLIP_CASES) {
      assert.doesNotMatch(rendered[`minimax-h3:16:9:${name}`], /phone|vertical|["“”]/, name);
      assert.doesNotMatch(rendered[`standard:16:9:${name}`], /phone|vertical/, name);
    }
  });

  test("a recompose keeps image 1's moment, extends the scene instead of stretching it, and holds identity and product", () => {
    const house = horizontalPromptCases();
    for (const name of ["recomposeTalkingSheet", "recomposeTalkingFaceBody", "recomposeBroll"]) assert.ok(house[name].startsWith(RECOMPOSE), name);
    assert.match(RECOMPOSE, /same person, product, set, light, and moment as image 1/);
    assert.match(RECOMPOSE, /subject centered and nothing cut off at the head/);
    assert.match(RECOMPOSE, /Extend the scene .*do not stretch/);
    assert.match(house.recomposeTalkingSheet, /character reference sheet, reference image 2/);
    assert.match(house.recomposeTalkingSheet, /The product in reference image 3 is/);
    assert.match(house.recomposeTalkingSheet, /Vertical 9:16 phone photo/);
    assert.doesNotMatch(house.recomposeTalkingSheet, /talking to a phone camera/, "the moment comes from image 1, not a new pose");
    const rendered = horizontalRenderCases();
    for (const name of RECOMPOSE_CASES) {
      assert.match(rendered[`gemini-image:${name}`], /^Using the first image as the moment to keep, recompose it as a candid vertical 9:16 phone photo/, name);
      assert.match(rendered[`gemini-image:${name}`], /rather than stretching it/, name);
      assert.match(rendered[`gpt-image:${name}`], /^- Image 1: the source frame \(horizontal\); keep this moment, person, product, set, and light$/m, name);
      assert.match(rendered[`gpt-image:${name}`], /^Constraints: .*do not stretch or squash the scene or the person/m, name);
      assert.ok(rendered[`standard:${name}`].startsWith(RECOMPOSE), name);
    }
    for (const name of ["recomposeTalkingSheet", "recomposeTalkingFaceBodySetPhoto", "recomposeBrollProduct", "recomposeTextcard"]) {
      for (const style of ["standard", "gemini-image", "gpt-image"]) assert.ok(rendered[`${style}:${name}`].includes(RIDGELINE_APPEARANCE), `${style}:${name}`);
    }
  });
});
