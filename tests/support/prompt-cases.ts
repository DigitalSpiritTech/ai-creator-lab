/**
 * Every prompt template applied to the Avery Lane bible and the Ridgeline script, for the
 * snapshot tests in agent-prompts.test.ts.
 * @packageDocumentation
 */
import { type CharacterBible, CharacterBibleSchema } from "@creator-lab/core/domain/library";
import { type Beat, BeatSchema } from "@creator-lab/core/domain/script";
import { bodyPrompt, clipPrompt, facePrompt, productPhotoPrompt, referenceSheetPrompt, refinePrompt, stillPrompt } from "@creator-lab/recipes/prompts";
import { averyBible, ridgelineBeats } from "./domain-fixtures";

export const WARDROBE = "Olive utility jacket over a white tee";
export const PRODUCT = "Ridgeline 32 oz insulated bottle";
/** A wardrobe that needs the light background (gray and black clothing). */
export const DARK_WARDROBE = "Heather gray hoodie and black leggings";

export function fixtureBible(): CharacterBible {
  return CharacterBibleSchema.parse({ ...averyBible(), references: { faceAssetId: null, bodyAssetId: null }, version: 1 });
}

export function fixtureBeats(): Beat[] {
  const beats = ridgelineBeats().map((beat, position) => BeatSchema.parse({ ...beat, index: position + 1 }));
  const textcard = BeatSchema.parse({
    index: beats.length + 1,
    type: "textcard",
    purpose: "cta",
    onScreenText: "Link in bio.",
    visual: "The Ridgeline bottle on the kitchen counter in soft window light.",
    setting: "a bright kitchen counter by a window",
    productVisible: true,
  });
  return [...beats, textcard];
}

export function promptCases(): Record<string, string> {
  const bible = fixtureBible();
  const [hook, problem, proof, , cta] = fixtureBeats();
  return {
    face: facePrompt(bible),
    faceDarkGarment: facePrompt(bible, "a heather gray hoodie"),
    body: bodyPrompt(bible),
    bodyLightBackdrop: bodyPrompt(bible, "light"),
    sheet: referenceSheetPrompt(bible, WARDROBE),
    sheetDarkWardrobe: referenceSheetPrompt(bible, DARK_WARDROBE),
    stillTalkingSheet: stillPrompt({ beat: hook, bible, wardrobe: WARDROBE, character: { mode: "sheet", image: 1 }, product: { name: PRODUCT, image: 2 } }),
    stillTalkingFaceBody: stillPrompt({ beat: proof, bible, wardrobe: WARDROBE, character: { mode: "face", face: 1, body: 2 }, product: { name: PRODUCT, image: 3 } }),
    stillPhotographedWithSetPhoto: stillPrompt({
      beat: { ...proof, visual: "Avery at the head of the boardroom table, bottle open beside her.", setting: "Our boardroom" },
      bible,
      wardrobe: WARDROBE,
      character: { mode: "face", face: 1, photographed: true },
      product: { name: PRODUCT, image: 2 },
      set: { name: "Our boardroom", image: 3, photo: true },
    }),
    stillSheetPhotographed: stillPrompt({ beat: hook, bible, wardrobe: WARDROBE, character: { mode: "sheet", image: 1, photographed: true }, product: { name: PRODUCT, image: 2 } }),
    bodyFromPhoto: bodyPrompt(bible, "gray", { photographed: true }),
    sheetFromPhoto: referenceSheetPrompt(bible, WARDROBE, { photographed: true }),
    stillBroll: stillPrompt({ beat: problem, product: { name: PRODUCT, image: 1 } }),
    stillTextcardWithSet: stillPrompt({ beat: cta, product: { name: PRODUCT, image: 1 }, set: { name: "Bright kitchen counter by a window", image: 2 } }),
    stillTalkingDescribed: stillPrompt({ beat: hook, bible, wardrobe: WARDROBE, product: { name: PRODUCT } }),
    stillTalkingDescribedProductPhoto: stillPrompt({ beat: proof, bible, product: { name: PRODUCT, image: 1 } }),
    clipTalking: clipPrompt(hook, { product: { name: PRODUCT } }),
    clipBroll: clipPrompt(problem, { product: { name: PRODUCT } }),
    clipTextcard: clipPrompt(cta, { product: { name: PRODUCT } }),
    productPhoto: productPhotoPrompt({ name: PRODUCT, appearance: "a matte dark green steel bottle with a black screw cap" }),
    refineStill: refinePrompt("Make the morning light warmer."),
    refineSheet: refinePrompt("Clean the grime from the background", "sheet"),
  };
}

/**
 * The house still and clip templates for a horizontal 16:9 Video, and a Short's still recomposed
 * from the source video's still (reference image 1), for prompts-format.test.ts.
 */
export function horizontalPromptCases(): Record<string, string> {
  const bible = fixtureBible();
  const [hook, problem, proof, , cta] = fixtureBeats();
  const format = "16:9" as const;
  const recompose = "16:9->9:16" as const;
  return {
    stillTalkingSheet: stillPrompt({ beat: hook, bible, wardrobe: WARDROBE, character: { mode: "sheet", image: 1 }, product: { name: PRODUCT, image: 2 }, format }),
    stillTalkingFaceBody: stillPrompt({ beat: proof, bible, wardrobe: WARDROBE, character: { mode: "face", face: 1, body: 2 }, product: { name: PRODUCT, image: 3 }, format }),
    stillBroll: stillPrompt({ beat: problem, product: { name: PRODUCT, image: 1 }, format }),
    stillTextcardWithSet: stillPrompt({ beat: cta, product: { name: PRODUCT, image: 1 }, set: { name: "Bright kitchen counter by a window", image: 2 }, format }),
    stillTalkingDescribed: stillPrompt({ beat: hook, bible, wardrobe: WARDROBE, product: { name: PRODUCT }, format }),
    stillTalkingDescribedProductPhoto: stillPrompt({ beat: proof, bible, product: { name: PRODUCT, image: 1 }, format }),
    clipTalking: clipPrompt(hook, { product: { name: PRODUCT }, format }),
    clipTalkingSpeech: clipPrompt(hook, { product: { name: PRODUCT }, speech: true, format }),
    clipBroll: clipPrompt(problem, { product: { name: PRODUCT }, format }),
    clipTextcard: clipPrompt(cta, { product: { name: PRODUCT }, format }),
    recomposeTalkingSheet: stillPrompt({ beat: hook, bible, wardrobe: WARDROBE, character: { mode: "sheet", image: 2 }, product: { name: PRODUCT, image: 3 }, recompose }),
    recomposeTalkingFaceBody: stillPrompt({ beat: proof, bible, wardrobe: WARDROBE, character: { mode: "face", face: 2, body: 3 }, product: { name: PRODUCT, image: 4 }, recompose }),
    recomposeBroll: stillPrompt({ beat: problem, product: { name: PRODUCT, image: 2 }, recompose }),
  };
}
