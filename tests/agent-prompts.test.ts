import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, describe, test } from "node:test";
import { CREATIVE_DIRECTOR_PROMPT, agentTools, loadSnapshot, nextStage, systemPrompt } from "@/server/agent";
import { AGENT_TOOL_DESCRIPTIONS } from "@/server/agent/tools";
import { stagePrompt } from "@/server/agent/prompts/creative-director";
import { AGENT_TOOLS, INTERNAL_TOOLS, TOOLS, type ToolContext, callTool, toolsToJsonSchema } from "@/server/tools";
import { PROMPT_LIMIT, backdropFor, backdropOf, facePrompt, onlyDescribedObjects, withoutProductName } from "@creator-lab/recipes/prompts";
import { FISH_STOCK_VOICES } from "@creator-lab/recipes/voices";
import { averyBible, clock, seedProject, tempStore } from "./support/domain-fixtures";
import { fixtureBible, promptCases } from "./support/prompt-cases";

/** Snapshots of every template for the Avery Lane bible and the Ridgeline script. */
const EXPECTED: Record<string, string> = {
  face:
    "Avery Lane, a woman in her early 30s with a warm oval face, light freckles, hazel eyes, dark shoulder-length hair tied back, and small silver hoop earrings. Portrait, head and shoulders, wearing a plain fitted navy crew-neck top, head turned about thirty degrees to the left so the far cheek narrows and the near ear shows, eyes toward the camera, neutral expression with a hint of a smile, soft natural window light, a deep neutral gray (#3a3a3c) seamless background, no accessories beyond those described, photographic, 85mm look. The outfit must contrast clearly with the background so the silhouette reads. No text, captions, logos, or watermarks in the image.",
  faceDarkGarment:
    "Avery Lane, a woman in her early 30s with a warm oval face, light freckles, hazel eyes, dark shoulder-length hair tied back, and small silver hoop earrings. Portrait, head and shoulders, wearing a heather gray hoodie, head turned about thirty degrees to the left so the far cheek narrows and the near ear shows, eyes toward the camera, neutral expression with a hint of a smile, soft natural window light, a light warm neutral seamless background (light greige, roughly #d8d2c8), no accessories beyond those described, photographic, 85mm look. The outfit must contrast clearly with the background so the silhouette reads. No text, captions, logos, or watermarks in the image.",
  body:
    "Same person as the reference image, identical face and hair. Build: Average height, athletic and relaxed. Three-quarter view full-body standing pose, body turned about thirty degrees from the camera, relaxed, arms at sides, fitted navy athleticwear (plain fitted tee and leggings or shorts), simple trainers, head to toe inside the frame, a deep neutral gray (#3a3a3c) seamless background, even soft light, photographic. The outfit must contrast clearly with the background so the silhouette reads. No text, captions, logos, or watermarks in the image.",
  bodyLightBackdrop:
    "Same person as the reference image, identical face and hair. Build: Average height, athletic and relaxed. Three-quarter view full-body standing pose, body turned about thirty degrees from the camera, relaxed, arms at sides, fitted charcoal athleticwear (plain fitted tee and leggings or shorts), simple trainers, head to toe inside the frame, a light warm neutral seamless background (light greige, roughly #d8d2c8), even soft light, photographic. The outfit must contrast clearly with the background so the silhouette reads. No text, captions, logos, or watermarks in the image.",
  sheet:
    "Character reference sheet of one consistent person, on a deep neutral gray (#3a3a3c) seamless studio background, clean editorial layout in three vertical columns read left to right, identical identity, lighting, and color grading in every panel.\nColumn 1, largest, about a third of the width: chest-up portrait turned slightly off frontal, sharp focus on the eyes, iris color clearly visible, soft catchlights in both eyes, natural skin texture with subtle imperfections, no mirror symmetry.\nColumn 2: full-body front view, relaxed standing pose, arms slightly away from the body, head to toe inside the frame with even margins.\nColumn 3: full-body back view, same pose mirrored, showing hair fall, posture, and garment fit.\nThe person is the person in reference image 1 (face, hair, skin, eyes) with the build of reference image 2. Avery Lane, a woman in her early 30s with a warm oval face, light freckles, hazel eyes, dark shoulder-length hair tied back, and small silver hoop earrings. Wardrobe in every panel: Olive utility jacket over a white tee. The outfit must contrast clearly with the background so the silhouette reads.\nSoft even studio light, large diffused key with gentle fill, neutral white balance, true-to-life skin, 85mm look, tack-sharp detail. No text, no labels, no logos, no colored rim light, no 3D render look.",
  sheetDarkWardrobe:
    "Character reference sheet of one consistent person, on a light warm neutral seamless studio background (light greige, roughly #d8d2c8), clean editorial layout in three vertical columns read left to right, identical identity, lighting, and color grading in every panel.\nColumn 1, largest, about a third of the width: chest-up portrait turned slightly off frontal, sharp focus on the eyes, iris color clearly visible, soft catchlights in both eyes, natural skin texture with subtle imperfections, no mirror symmetry.\nColumn 2: full-body front view, relaxed standing pose, arms slightly away from the body, head to toe inside the frame with even margins.\nColumn 3: full-body back view, same pose mirrored, showing hair fall, posture, and garment fit.\nThe person is the person in reference image 1 (face, hair, skin, eyes) with the build of reference image 2. Avery Lane, a woman in her early 30s with a warm oval face, light freckles, hazel eyes, dark shoulder-length hair tied back, and small silver hoop earrings. Wardrobe in every panel: Heather gray hoodie and black leggings. The outfit must contrast clearly with the background so the silhouette reads.\nSoft even studio light, large diffused key with gentle fill, neutral white balance, true-to-life skin, 85mm look, tack-sharp detail. No text, no labels, no logos, no colored rim light, no 3D render look.",
  stillTalkingSheet:
    "Avery Lane, a woman in her early 30s with a warm oval face, light freckles, hazel eyes, dark shoulder-length hair tied back, and small silver hoop earrings. The person shown in the character reference sheet, reference image 1, wearing olive utility jacket over a white tee. Mid-sentence, talking to a phone camera held at arm's length, relaxed natural expression, mouth slightly open as if speaking. Avery in the driver's seat holding the bottle, morning light. Setting: a car interior. The product in reference image 2 is a 32 oz insulated bottle, clearly visible, true to its shape, color, and materials, no text, lettering, or logo on the product. Only the objects described; no additional phones or props, and no bottles beyond those described. Vertical 9:16 phone photo, natural light, candid UGC look. The photo itself, full frame, not a screenshot: no camera app interface, buttons, icons, or phone frame. No text, captions, logos, or watermarks in the image. Preserve the person's identity, face, hair, build, and wardrobe exactly as in the sheet.",
  stillTalkingFaceBody:
    "Avery Lane, a woman in her early 30s with a warm oval face, light freckles, hazel eyes, dark shoulder-length hair tied back, and small silver hoop earrings. The person in reference image 1 with the build of reference image 2, wearing olive utility jacket over a white tee. Mid-sentence, talking to a phone camera held at arm's length, relaxed natural expression, mouth slightly open as if speaking. Avery at a kitchen counter, bottle open, condensation. Setting: a bright kitchen counter by a window. The product in reference image 3 is a 32 oz insulated bottle, clearly visible, true to its shape, color, and materials, no text, lettering, or logo on the product. Only the objects described; no additional phones or props, and no bottles beyond those described. Vertical 9:16 phone photo, natural light, candid UGC look. The photo itself, full frame, not a screenshot: no camera app interface, buttons, icons, or phone frame. No text, captions, logos, or watermarks in the image. Preserve the person's identity, face, and hair exactly as in reference image 1.",
  stillPhotographedWithSetPhoto:
    "Avery Lane, a woman in her early 30s with a warm oval face, light freckles, hazel eyes, dark shoulder-length hair tied back, and small silver hoop earrings. The person in reference image 1, wearing olive utility jacket over a white tee. Mid-sentence, talking to a phone camera held at arm's length, relaxed natural expression, mouth slightly open as if speaking. Avery at the head of the boardroom table, bottle open beside her. Setting: the place in reference image 3 (our boardroom), matching its layout, furniture, and lighting. The product in reference image 2 is a 32 oz insulated bottle, clearly visible, true to its shape, color, and materials, no text, lettering, or logo on the product. Only the objects described; no additional phones or props, and no bottles beyond those described. Vertical 9:16 phone photo, natural light, candid UGC look. The photo itself, full frame, not a screenshot: no camera app interface, buttons, icons, or phone frame. No text, captions, logos, or watermarks in the image. Preserve the person's identity, face, and hair exactly as in reference image 1. Match the real person's features exactly as photographed.",
  stillSheetPhotographed:
    "Avery Lane, a woman in her early 30s with a warm oval face, light freckles, hazel eyes, dark shoulder-length hair tied back, and small silver hoop earrings. The person shown in the character reference sheet, reference image 1, wearing olive utility jacket over a white tee. Mid-sentence, talking to a phone camera held at arm's length, relaxed natural expression, mouth slightly open as if speaking. Avery in the driver's seat holding the bottle, morning light. Setting: a car interior. The product in reference image 2 is a 32 oz insulated bottle, clearly visible, true to its shape, color, and materials, no text, lettering, or logo on the product. Only the objects described; no additional phones or props, and no bottles beyond those described. Vertical 9:16 phone photo, natural light, candid UGC look. The photo itself, full frame, not a screenshot: no camera app interface, buttons, icons, or phone frame. No text, captions, logos, or watermarks in the image. Preserve the person's identity, face, hair, build, and wardrobe exactly as in the sheet. Match the real person's features exactly as photographed.",
  bodyFromPhoto:
    "Same person as the reference image, identical face and hair. Match the real person's features exactly as photographed. Build: Average height, athletic and relaxed. Three-quarter view full-body standing pose, body turned about thirty degrees from the camera, relaxed, arms at sides, fitted navy athleticwear (plain fitted tee and leggings or shorts), simple trainers, head to toe inside the frame, a deep neutral gray (#3a3a3c) seamless background, even soft light, photographic. The outfit must contrast clearly with the background so the silhouette reads. No text, captions, logos, or watermarks in the image.",
  sheetFromPhoto:
    "Character reference sheet of one consistent person, on a deep neutral gray (#3a3a3c) seamless studio background, clean editorial layout in three vertical columns read left to right, identical identity, lighting, and color grading in every panel.\nColumn 1, largest, about a third of the width: chest-up portrait turned slightly off frontal, sharp focus on the eyes, iris color clearly visible, soft catchlights in both eyes, natural skin texture with subtle imperfections, no mirror symmetry.\nColumn 2: full-body front view, relaxed standing pose, arms slightly away from the body, head to toe inside the frame with even margins.\nColumn 3: full-body back view, same pose mirrored, showing hair fall, posture, and garment fit.\nThe person is the person in reference image 1 (face, hair, skin, eyes) with the build of reference image 2. Avery Lane, a woman in her early 30s with a warm oval face, light freckles, hazel eyes, dark shoulder-length hair tied back, and small silver hoop earrings. Wardrobe in every panel: Olive utility jacket over a white tee. The outfit must contrast clearly with the background so the silhouette reads. Match the real person's features exactly as photographed.\nSoft even studio light, large diffused key with gentle fill, neutral white balance, true-to-life skin, 85mm look, tack-sharp detail. No text, no labels, no logos, no colored rim light, no 3D render look.",
  stillBroll:
    "Close detail shot. Hands pulling a warm plastic bottle from a hot car console. Setting: a car interior. The product in reference image 1 stays out of this shot. Only the objects described; no additional phones or props, and no bottles beyond those described. No faces in frame. Vertical 9:16 phone photo, natural light, candid UGC look. The photo itself, full frame, not a screenshot: no camera app interface, buttons, icons, or phone frame. No text, captions, logos, or watermarks in the image.",
  stillTextcardWithSet:
    "Simple uncluttered composition with calm empty space in the upper third for a caption added later. The bottle on the kitchen counter in soft window light. Setting: the location in reference image 2, bright kitchen counter by a window. The product in reference image 1 is a 32 oz insulated bottle, clearly visible, true to its shape, color, and materials, no text, lettering, or logo on the product. Only the objects described; no additional phones or props, and no bottles beyond those described. No faces in frame. Vertical 9:16 phone photo, natural light, candid UGC look. The photo itself, full frame, not a screenshot: no camera app interface, buttons, icons, or phone frame. No text, captions, logos, or watermarks in the image.",
  stillTalkingDescribed:
    "Avery Lane, a woman in her early 30s with a warm oval face, light freckles, hazel eyes, dark shoulder-length hair tied back, and small silver hoop earrings. The only person in the frame, wearing olive utility jacket over a white tee. Mid-sentence, talking to a phone camera held at arm's length, relaxed natural expression, mouth slightly open as if speaking. Avery in the driver's seat holding the bottle, morning light. Setting: a car interior. The product is a 32 oz insulated bottle, clearly visible, true to its shape, color, and materials, no text, lettering, or logo on the product. Only the objects described; no additional phones or props, and no bottles beyond those described. Vertical 9:16 phone photo, natural light, candid UGC look. The photo itself, full frame, not a screenshot: no camera app interface, buttons, icons, or phone frame. No text, captions, logos, or watermarks in the image.",
  stillTalkingDescribedProductPhoto:
    "Avery Lane, a woman in her early 30s with a warm oval face, light freckles, hazel eyes, dark shoulder-length hair tied back, and small silver hoop earrings. The only person in the frame. Mid-sentence, talking to a phone camera held at arm's length, relaxed natural expression, mouth slightly open as if speaking. Avery at a kitchen counter, bottle open, condensation. Setting: a bright kitchen counter by a window. The product in reference image 1 is a 32 oz insulated bottle, clearly visible, true to its shape, color, and materials, no text, lettering, or logo on the product. Only the objects described; no additional phones or props, and no bottles beyond those described. Vertical 9:16 phone photo, natural light, candid UGC look. The photo itself, full frame, not a screenshot: no camera app interface, buttons, icons, or phone frame. No text, captions, logos, or watermarks in the image.",
  clipTalking:
    "Use the provided start image as the first frame. The person in the start image looks into the phone camera, smiles easily, and says in a relaxed, natural voice, \"I stopped buying bottled water the day this fit my cup holder.\" A small nod follows the last word. The product keeps the shape and proportions it has in the start image, its front toward the camera. Handheld phone framing with a subtle natural sway, no cuts, natural real-time speed. Quiet ambient sound of a car interior, no music.",
  clipBroll:
    "Use the provided start image as the first frame. Hands pulling a warm plastic bottle from a hot car console. One simple motion, no cuts, natural real-time speed. The camera pushes in slowly and stops on a steady close-up. Ambient sound of a car interior, no dialogue, no music.",
  clipTextcard:
    "Use the provided start image as the first frame. The scene stays almost still with very subtle natural motion. The product keeps the shape and proportions it has in the start image, its front toward the camera. The camera holds a static shot, no cuts, natural real-time speed. Soft ambient sound of a bright kitchen counter by a window, no dialogue, no music.",
  productPhoto:
    "Product photograph of a matte dark green steel bottle with a black screw cap, standing upright on a light wooden kitchen counter by a window, soft morning light, plain uncluttered background, true to its shape, color, and materials, no text, lettering, or logo on the product. Only the product; no additional bottles, phones, or props. No text, captions, logos, or watermarks in the image.",
  refineStill:
    "Make the morning light warmer. Change only that. Keep the person, product, composition, lighting, and background otherwise identical. No text, captions, logos, or watermarks in the image.",
  refineSheet:
    "Clean the grime from the background. Change only that. Keep the three-panel layout, the same person in every panel, the wardrobe, and the clean seamless background otherwise identical. No text, captions, logos, or watermarks in the image.",
};

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

describe("prompt templates", () => {
  test("match their snapshots", () => {
    const cases = promptCases();
    assert.deepEqual(Object.keys(cases), Object.keys(EXPECTED));
    for (const [name, prompt] of Object.entries(cases)) assert.equal(prompt, EXPECTED[name], name);
  });

  test("stay under the recipe prompt limit", () => {
    assert.equal(PROMPT_LIMIT, 2000);
    for (const [name, prompt] of Object.entries(promptCases())) assert.ok(prompt.length < PROMPT_LIMIT, `${name} is ${prompt.length} characters`);
  });

  test("face lock spells out the thirty-degree turn and never relies on 'three-quarter view' alone", () => {
    const { face, body } = promptCases();
    assert.match(face, /head turned about thirty degrees/);
    assert.doesNotMatch(face, /three-quarter view/i);
    assert.ok(face.startsWith(averyBible().visualCore));
    assert.match(body, /thirty degrees/);
    assert.match(body, /athleticwear/);
  });

  test("reference backgrounds contrast with the outfit: deep gray by default, light warm for gray or dark clothing", () => {
    const cases = promptCases();
    for (const name of ["face", "body", "sheet"]) {
      assert.match(cases[name], /deep neutral gray \(#3a3a3c\) seamless/, name);
      assert.equal(backdropOf(cases[name]), "gray", name);
    }
    for (const name of ["faceDarkGarment", "bodyLightBackdrop", "sheetDarkWardrobe"]) {
      assert.match(cases[name], /light warm neutral seamless (studio )?background \(light greige, roughly #d8d2c8\)/, name);
      assert.equal(backdropOf(cases[name]), "light", name);
    }
    for (const name of ["face", "faceDarkGarment", "body", "bodyLightBackdrop", "sheet", "sheetDarkWardrobe"]) {
      assert.match(cases[name], /The outfit must contrast clearly with the background so the silhouette reads\./, name);
      assert.doesNotMatch(cases[name], /(white|black) (seamless |studio )*background/i, name);
    }
    assert.match(cases.body, /fitted navy athleticwear/);
    assert.match(cases.bodyLightBackdrop, /fitted charcoal athleticwear/);
    assert.doesNotMatch(cases.body, /neutral athleticwear/);
    for (const garment of ["gray tee", "Grey hoodie", "charcoal jacket", "black leggings", "dark denim"]) assert.equal(backdropFor(garment), "light", garment);
    for (const garment of ["Olive utility jacket over a white tee", "Oatmeal knit sweater and jeans", "navy athleticwear"]) assert.equal(backdropFor(garment), "gray", garment);
  });

  test("uploaded photos keep the identity wording, add the real-person match, and anchor a photographed place", () => {
    const cases = promptCases();
    const match = "Match the real person's features exactly as photographed.";
    assert.match(cases.stillPhotographedWithSetPhoto, /The person in reference image 1, wearing olive utility jacket/);
    assert.match(cases.stillPhotographedWithSetPhoto, /Preserve the person's identity, face, and hair exactly as in reference image 1\. Match the real person's features exactly as photographed\.$/);
    assert.match(cases.stillPhotographedWithSetPhoto, /Setting: the place in reference image 3 \(our boardroom\), matching its layout, furniture, and lighting\./);
    assert.match(cases.stillSheetPhotographed, /character reference sheet, reference image 1[\s\S]*exactly as in the sheet\. Match the real person's/);
    for (const name of ["bodyFromPhoto", "sheetFromPhoto"]) assert.ok(cases[name].includes(match), name);
    for (const name of ["stillTalkingSheet", "stillTalkingFaceBody", "body", "sheet"]) assert.equal(cases[name].includes(match), false, `${name} is generated, not photographed`);
    assert.match(cases.stillTextcardWithSet, /Setting: the location in reference image 2, bright kitchen counter/, "a set image not marked as a photo keeps the location wording");
  });

  test("stills reference the sheet when approved and face plus body otherwise", () => {
    const cases = promptCases();
    assert.match(cases.stillTalkingSheet, /character reference sheet, reference image 1, wearing olive utility jacket/);
    assert.match(cases.stillTalkingSheet, /The product in reference image 2 is a 32 oz insulated bottle/);
    assert.match(cases.stillTalkingFaceBody, /reference image 1 with the build of reference image 2/);
    assert.match(cases.stillTalkingFaceBody, /The product in reference image 3/);
    assert.match(cases.stillBroll, /No faces in frame/);
    for (const name of ["stillTalkingSheet", "stillTalkingFaceBody", "stillBroll", "stillTextcardWithSet"]) {
      assert.match(cases[name], /No text, captions, logos, or watermarks/, name);
    }
  });

  test("image and video prompts describe the product by look, never by name, and forbid text on it", () => {
    const cases = promptCases();
    for (const [name, prompt] of Object.entries(cases)) assert.doesNotMatch(prompt, /Ridgeline/, name);
    for (const name of ["stillTalkingSheet", "stillTalkingFaceBody", "stillTextcardWithSet", "productPhoto"]) {
      assert.match(cases[name], /(is|of) (a|an) [^.]*, no text, lettering, or logo on the product\./, name);
    }
    for (const name of ["clipTalking", "clipTextcard"]) assert.match(cases[name], /The product keeps the shape and proportions it has in the start image/, `${name} holds the product by reference to the still`);
    assert.match(cases.stillBroll, /The product in reference image 1 stays out of this shot\./, "a beat without the product does not invite it in");
    assert.match(cases.productPhoto, /^Product photograph of a matte dark green steel bottle with a black screw cap,/);
    assert.equal(withoutProductName("Avery holding the Ridgeline bottle", { name: "Ridgeline 32 oz insulated bottle" }), "Avery holding the bottle");
    assert.equal(withoutProductName("Hands on the Ridgeline 32 oz insulated bottle.", { name: "Ridgeline 32 oz insulated bottle" }), "Hands on the 32 oz insulated bottle.");
    assert.equal(withoutProductName("A bottle by the window", { name: "Bottle" }), "A product by the window", "a name with no generic part is replaced only as a whole word");
  });

  test("stills allow only the described objects without contradicting the beat", () => {
    const cases = promptCases();
    for (const name of ["stillTalkingSheet", "stillTalkingFaceBody", "stillBroll", "stillTextcardWithSet"]) assert.match(cases[name], /Only the objects described;/, name);
    assert.equal(onlyDescribedObjects("Avery at a desk, laptop open."), "Only the objects described; no additional bottles, phones, or props.");
    assert.equal(onlyDescribedObjects("Hands lifting the bottle from the cup holder."), "Only the objects described; no additional phones or props, and no bottles beyond those described.");
    assert.equal(onlyDescribedObjects("A phone and a bottle on the dashboard, a few props."), "Only the objects described; no bottles, phones, or props beyond those described.");
  });

  test("clips anchor to the start image and carry only change: action, camera, line, ambience", () => {
    const cases = promptCases();
    assert.match(cases.clipTalking, /says in a relaxed, natural voice, "I stopped buying bottled water the day this fit my cup holder\."/, "a delivery cue before the quoted line");
    assert.match(cases.clipBroll, /no dialogue, no music\.$/);
    assert.match(cases.clipTextcard, /no dialogue, no music\.$/);
    const bible = fixtureBible();
    for (const name of ["clipTalking", "clipBroll", "clipTextcard"]) {
      const prompt = cases[name];
      assert.ok(prompt.startsWith("Use the provided start image as the first frame. "), name);
      assert.match(prompt, /no cuts, natural real-time speed/, name);
      assert.doesNotMatch(prompt, /\b(freckles?|hazel|earrings?|jacket|tee|wearing|Avery)\b/i, `${name} restates nothing the still shows`);
      assert.doesNotMatch(prompt, /No text|stay consistent|No faces/, `${name} has no negatives: they do nothing at CFG 1`);
      assert.ok(!prompt.includes(bible.visualCore), name);
      const words = prompt.split(/\s+/).length;
      assert.ok(words <= 110, `${name} is ${words} words; LTX first-frame prompts stay at or under 110`);
    }
  });
});

describe("creative director prompt", () => {
  test("carries the role, the flow, and every rule", () => {
    for (const phrase of [
      "creative director",
      "never generate anything",
      "Never say an image, sheet, clip, or ad was generated",
      "Never invent or change identity details",
      "Product claims come only from the product card",
      "safe for work",
      "at most one consequential question",
      "offer a default",
      "user's own words",
      "Keep replies short",
      "Never refuse because a step is out of order",
      "what to look for",
      "12. Voice-overs",
      "14. Next piece",
      "A recording with cutaways",
      "do not retry, and offer the clip-per-beat build",
      "set_recipe_preference",
      "regenerate_with",
      "never needs a re-brief",
      "the read comes first",
      "Never offer the recording as a way around a read waiting for approval",
      "carries the video model's own voice: say so plainly",
      "never make up a voice id",
      "do not offer cloning",
    ]) {
      assert.ok(CREATIVE_DIRECTOR_PROMPT.includes(phrase), phrase);
    }
    // The model-override rules (F3) added about 650 characters to the cached prompt, the Quick Ad (F11) about 900,
    // the recording with cutaways (C13) about 1,200, one voice (C18) about 620; their step-by-step guidance travels in
    // the project state instead.
    assert.ok(CREATIVE_DIRECTOR_PROMPT.length < 16_400, `${CREATIVE_DIRECTOR_PROMPT.length} characters`);
  });

  test("stage guidance follows project state and points the face lock at the tool that renders its prompt", async () => {
    const { store, cleanup } = tempStore();
    cleanups.push(cleanup);
    const now = clock();
    const project = seedProject(store, now);
    const tools: ToolContext = { store, now, newId: randomUUID };

    assert.equal(nextStage(loadSnapshot(store, project.id)!).id, "brief");
    assert.deepEqual(systemPrompt(), [{ text: CREATIVE_DIRECTOR_PROMPT, cache: true }], "the system prompt holds no project state");
    const state = stagePrompt(loadSnapshot(store, project.id)!);
    assert.ok(state.startsWith("<project_state>") && state.endsWith("</project_state>"));
    assert.match(state, /Next step: 3\. Brief/);
    assert.match(state, new RegExp(`projectId ${project.id}`));

    await callTool(tools, "save_brief", {
      projectId: project.id,
      brief: { productSummary: "Ridgeline 32 oz insulated bottle", audience: "Commuters", platforms: ["TikTok"], tone: "Warm, direct" },
    });
    assert.equal(nextStage(loadSnapshot(store, project.id)!).id, "character");
    const saved = await callTool(tools, "save_character_bible", { projectId: project.id, bible: averyBible() });
    assert.ok(saved.ok);
    const stage = nextStage(loadSnapshot(store, project.id)!);
    assert.equal(stage.id, "face");
    assert.match(stage.guidance, new RegExp(`generate_face_candidates with projectId ${project.id} and characterId [0-9a-f-]{36}`));
    assert.ok(!stage.guidance.includes(facePrompt(averyBible())), "the model never copies a model-specific prompt");
    assert.match(stagePrompt(loadSnapshot(store, project.id)!, { omittedTurns: 3 }), /3 older turn\(s\) are not shown/);
  });
});

describe("tool descriptions", () => {
  test("every roster tool has a model-facing description with an example, and schemas are unchanged", () => {
    const offered = agentTools();
    const registry = new Map(toolsToJsonSchema().map((tool) => [tool.name, tool]));
    assert.deepEqual(offered.map((tool) => tool.name), AGENT_TOOLS.map((tool) => tool.name));
    // derive_short and set_reframe are described ahead of their tools (A20); once those land, every key is a roster tool.
    const names = TOOLS.map((tool) => tool.name);
    const pending = ["derive_short", "set_reframe"].filter((name) => !names.includes(name));
    assert.deepEqual(Object.keys(AGENT_TOOL_DESCRIPTIONS).sort(), [...names, ...pending].sort());
    for (const tool of offered) {
      assert.equal(tool.description, AGENT_TOOL_DESCRIPTIONS[tool.name]);
      assert.match(tool.description!, /Example/, tool.name);
      assert.ok(tool.description!.length < 1000, tool.name);
      assert.deepEqual(tool.input_schema, registry.get(tool.name)!.input_schema, tool.name);
    }
  });

  test("one voice (C18): the stock voices with their ids, the read before the recording, and the model's own voice on purpose", () => {
    const voice = AGENT_TOOL_DESCRIPTIONS.set_character_voice;
    for (const stock of FISH_STOCK_VOICES) assert.ok(voice.includes(`${stock.label} (id ${stock.id})`), stock.label);
    assert.match(voice, /Any other id must be a Fish Audio voice id the user gave you, copied exactly/);
    assert.match(voice, /Never make up, guess, or alter an id\./);
    assert.match(AGENT_TOOL_DESCRIPTIONS.generate_voice_over, /with read true \(and contentId\) the read: every line of the Ad in beat order as one recording/);
    assert.match(AGENT_TOOL_DESCRIPTIONS.generate_voice_over, /an approved read drives generate_take/);
    assert.match(AGENT_TOOL_DESCRIPTIONS.approve, /the read \(kind read, contentId, assetId; refused when a line changed since it was read/);
    assert.match(AGENT_TOOL_DESCRIPTIONS.approve, /only for the candidate the user chose/);
    const take = AGENT_TOOL_DESCRIPTIONS.generate_take;
    assert.match(take, /With an approved read it follows the read: speech to video as long as the read, cut at its pauses, the read itself as its sound/);
    assert.match(take, /Without one it carries the video model's own voice/);
    assert.match(take, /A recipeId naming an image_to_video recipe makes it in the model's own voice even with a read approved: the card says the read is not used, and the read stays approved\./);
  });

  test("internal tools such as submit_proposal, and permanent deletion, are never offered to the assistant", () => {
    const names = agentTools().map((tool) => tool.name);
    for (const internal of INTERNAL_TOOLS) assert.equal(names.includes(internal.name), false, internal.name);
    assert.equal(names.includes("submit_proposal"), false);
    assert.equal(names.includes("delete_asset_everywhere"), false);
    assert.ok(TOOLS.some((tool) => tool.name === "delete_asset_everywhere"), "the UI and MCP still have it");
  });
});
