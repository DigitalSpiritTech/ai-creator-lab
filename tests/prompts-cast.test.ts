/**
 * Prompts for a beat that names its cast (Microdrama, C21): two people in one still (which reference
 * image is which person, who stands where, who speaks and how the listener reacts, each person's
 * wardrobe, one frame), a reaction in silence, a reverse shot of the speaker alone, and the clips
 * (only the speaker talks; supplied speech keeps C19's paragraph and adds only the listener). In
 * every still and clip style: house (Z-Image, Qwen, FLUX.2, LTX), Gemini, GPT Image, MiniMax H3.
 * Snapshots in `tests/fixtures/prompts/cast.json`. A spec without a cast is covered by the existing
 * snapshots, which this task leaves untouched.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { type ShotSpec, ShotSpecSchema } from "@creator-lab/core/domain/shot-spec";
import { castShapesPrompt } from "@creator-lab/recipes/cast-roles";
import { H3_PROMPT_LIMIT } from "@creator-lab/recipes/prompts-minimax-h3";
import { PROMPT_LIMIT, clipPrompt } from "@creator-lab/recipes/prompts";
import { renderPrompt } from "@creator-lab/recipes/render";
import { castRenderCases, castSpecs } from "./support/cast-cases";
import { renderSpecs, styleRecipe } from "./support/render-cases";

const SNAPSHOTS = JSON.parse(readFileSync(new URL("./fixtures/prompts/cast.json", import.meta.url), "utf8")) as Record<string, string>;

/** C19's paragraph for supplied speech (tests/prompts-speech.test.ts), here without a product in the shot. */
const C19_SINGLE =
  "Use the provided start image as the first frame. The person in the start image looks into the phone camera and talks naturally, mouth and expression following the voice, with small natural head movement. Handheld phone framing with a subtle natural sway, no cuts, natural real-time speed.";

const STILL_STYLES = ["standard", "gemini-image", "gpt-image"] as const;

function render(spec: ShotSpec, style: string, capability = "image_edit"): string {
  const rendered = renderPrompt(spec, styleRecipe(style as never, capability));
  assert.ok(rendered.ok, rendered.ok ? "" : rendered.error);
  return rendered.prompt;
}

/** The same spec with the cast removed, as a beat with no named cast would make it. */
function withoutCast(spec: ShotSpec): ShotSpec {
  const { cast: _cast, ...rest } = spec as ShotSpec & { cast?: unknown };
  void _cast;
  return ShotSpecSchema.parse(rest);
}

describe("prompts for a beat's named cast", () => {
  test("match their snapshots", () => {
    const cases = castRenderCases();
    assert.deepEqual(Object.keys(cases), Object.keys(SNAPSHOTS));
    for (const [name, prompt] of Object.entries(cases)) assert.equal(prompt, SNAPSHOTS[name], name);
  });

  test("render without errors and stay within each style's limit, with two visual cores of 60 words", () => {
    for (const [name, prompt] of Object.entries(castRenderCases())) {
      assert.doesNotMatch(prompt, /^ERROR/, name);
      assert.ok(prompt.length < (name.startsWith("minimax-h3:") ? H3_PROMPT_LIMIT : PROMPT_LIMIT), `${name} is ${prompt.length} characters`);
    }
    // The bible asks for a visual core under 60 words; two of that length still fit every still style.
    const filler = "with a warm open face, light freckles, hazel eyes, dark wavy hair tied back, a small scar above one brow, silver hoop earrings, a narrow nose, full eyebrows, a few laugh lines, a calm watchful look, sun-browned skin, strong cheekbones, a slight gap in the teeth, a thin silver chain at the neck, and short clean nails";
    const long = (name: string) => `${name}, a person in their early 30s ${filler}.`;
    const spec = castSpecs().stillTwoShotFaceBodySet as Extract<ShotSpec, { kind: "still" }>;
    const longer = ShotSpecSchema.parse({ ...spec, visualCore: long("Avery Lane"), cast: spec.cast!.map((member) => ({ ...member, visualCore: long(member.name) })) });
    for (const style of STILL_STYLES) {
      const rendered = renderPrompt(longer, styleRecipe(style));
      assert.ok(rendered.ok, `${style}: ${rendered.ok ? "" : rendered.error}`);
    }
  });

  test("two in one still: each reference image named in the order sent, left then right, who speaks, the listener's closed mouth, each wardrobe, one frame", () => {
    const specs = castSpecs();
    for (const style of STILL_STYLES) {
      const prompt = render(specs.stillTwoShotSheets, style);
      const averyAt = prompt.indexOf("Avery Lane");
      const jonahAt = prompt.indexOf("Jonah Pike");
      assert.ok(averyAt >= 0 && averyAt < jonahAt, `${style}: Avery (image 1) is named before Jonah (image 2)`);
      assert.match(prompt, /[Ll]eft[^.]*Avery Lane/, `${style}: Avery on the left`);
      assert.match(prompt, /[Rr]ight[^.]*Jonah Pike/, `${style}: Jonah on the right`);
      assert.match(prompt, /Avery Lane is speaking to Jonah Pike/, style);
      assert.match(prompt, /Jonah Pike listens(,| with) (mouth|lips) closed/, style);
      assert.match(prompt, /wearing oatmeal knit sweater and jeans/, style);
      assert.match(prompt, /wearing faded green field jacket over a gray henley/, style);
      assert.match(prompt, /one (single )?photograph of one moment/i, style);
      assert.doesNotMatch(prompt, /phone camera held at arm's length|UGC/, `${style}: a scene, not a creator talking to the lens`);
    }
    assert.match(render(specs.stillTwoShotSheets, "standard"), /Reference image 1 is Avery Lane's character reference sheet; reference image 2 is Jonah Pike's character reference sheet\./);
    assert.match(render(specs.stillTwoShotSheets, "gpt-image"), /- Image 1: Avery Lane's character reference sheet\n- Image 2: Jonah Pike's character reference sheet/);
    assert.match(render(specs.stillTwoShotSheets, "gemini-image"), /The first image is Avery Lane's character reference sheet, and the second image is Jonah Pike's character reference sheet\./);
    assert.match(render(specs.stillTwoShotFaceBodySet, "standard"), /reference image 2 is Jonah Pike's face; reference image 3 is Jonah Pike's full body\. .*Setting: the location in reference image 4/);
    assert.match(render(specs.stillTwoShotOneDescribed, "standard"), /Jonah Pike has no reference image and is described in words only\./);
    // The speaker on the right: Jonah talks, Avery listens.
    assert.match(render(specs.stillTwoShotRightSpeaks, "standard"), /Jonah Pike is speaking to Avery Lane[^.]*\. Avery Lane listens, mouth closed/);
    assert.match(render(specs.stillTwoShotHorizontal, "standard"), /^Two people in one horizontal frame\..*Horizontal 16:9 video frame/);
  });

  test("a reverse shot is its one named character, rendered as a single-person still and clip, never the project's first", () => {
    const specs = castSpecs();
    for (const style of STILL_STYLES) {
      const prompt = render(specs.stillReverseShot, style);
      assert.match(prompt, /Jonah Pike, a man in his late 30s/, style);
      assert.doesNotMatch(prompt, /Avery/, `${style}: only Jonah`);
      assert.equal(prompt, render(withoutCast(specs.stillReverseShot), style), `${style}: the single-person prompt, from the fields that hold Jonah`);
    }
    assert.equal(render(specs.clipReverseShot, "standard", "image_to_video"), render(withoutCast(specs.clipReverseShot), "standard", "image_to_video"));
    assert.equal(render(specs.clipReverseShot, "minimax-h3", "image_to_video"), render(withoutCast(specs.clipReverseShot), "minimax-h3", "image_to_video"));
    assert.match(render(specs.clipReverseShot, "minimax-h3", "image_to_video"), /Jonah \(S1\)/);
  });

  test("a reaction in silence: the person in frame keeps a closed mouth, in stills and clips", () => {
    const specs = castSpecs();
    assert.match(render(specs.stillReaction, "standard"), /^Reference image 1 is Jonah Pike's character reference sheet\. Jonah Pike, a man .*the only person in the frame\. A close-up reaction shot\. Jonah Pike is not speaking: mouth closed/);
    assert.match(render(specs.stillTwoShotSilent, "gpt-image"), /Neither is speaking; both have their mouths closed/);
    assert.match(render(specs.clipReaction, "standard", "image_to_video"), /The person in the start image stays silent with a closed mouth, reacting only with the face and eyes\./);
    assert.match(render(specs.clipSilentTwoShot, "standard", "image_to_video"), /Both people stay silent with their mouths closed/);
    assert.match(render(specs.clipReaction, "minimax-h3", "image_to_video"), /Jonah's lips remain closed throughout\./);
    for (const name of ["clipReaction", "clipSilentTwoShot", "clipTextcardReaction"]) {
      assert.doesNotMatch(render(specs[name], "standard", "image_to_video"), /"/, `${name}: no line is spoken on camera`);
    }
  });

  test("a talking clip with two in frame: only the speaker talks, by side; the listener stays in frame, listens, and keeps a closed mouth; no names or looks", () => {
    const specs = castSpecs();
    const left = render(specs.clipTwoShot, "standard", "image_to_video");
    assert.match(left, /The person on the left of the start image turns slightly toward the person on the right and says in a natural, conversational voice, "Then whose door does it open\?"/);
    assert.match(left, /The person on the right listens without speaking, mouth closed and eyes on the speaker, with a small natural reaction; only the person on the left speaks\./);
    assert.equal((left.match(/"/g) ?? []).length, 2, "one quoted line");
    const right = render(specs.clipTwoShotRightSpeaks, "standard", "image_to_video");
    assert.match(right, /The person on the right of the start image turns slightly toward the person on the left/);
    for (const prompt of [left, right]) assert.doesNotMatch(prompt, /Avery|Jonah|freckles|beard|jacket|sweater/, "the start image carries who they are");
    const h3 = render(specs.clipTwoShot, "minimax-h3", "image_to_video");
    assert.match(h3, /Avery shown in <Picture 1> keeps the face, hair, clothing, and position exactly as in <Picture 1>\. Jonah shown in <Picture 1> keeps/);
    assert.match(h3, /Avery turns to Jonah and talks with small natural head movement while Jonah listens/);
    assert.match(h3, /Jonah's lips remain closed throughout\./);
    assert.equal((h3.match(/<d>/g) ?? []).length, 1, "one line, Avery's");
    assert.doesNotMatch(h3, /a man in his late 30s/, "the listener is pointed at in the image, not restated");
  });

  test("supplied speech: C19's paragraph for the speaker alone, and with a listener in frame only the side, the turn, and the listener's sentence are added", () => {
    const specs = castSpecs();
    assert.equal(render(specs.clipReverseShotSpeech, "standard", "speech_to_video"), C19_SINGLE);
    const two = render(specs.clipTwoShotSpeech, "standard", "speech_to_video");
    assert.equal(
      two,
      [
        "Use the provided start image as the first frame.",
        "The person on the left of the start image turns to the person on the right and talks naturally, mouth and expression following the voice, with small natural head movement.",
        "The person on the right listens in silence with a closed mouth, reacting only with the eyes and a small nod.",
        "Handheld phone framing with a subtle natural sway, no cuts, natural real-time speed.",
      ].join(" "),
    );
    assert.doesNotMatch(two, /Then whose door/, "the words are never sent");
    const minimax = renderPrompt(specs.clipTwoShotSpeech, styleRecipe("minimax-h3", "speech_to_video"));
    assert.equal(minimax.ok, false, "H3 does not lip-sync to a recording, with or without a cast");
  });

  test("a spec without a cast is the single-person prompt in every style, and one speaker alone on a talking beat never takes the cast prompt", () => {
    const specs = renderSpecs();
    for (const [name, spec] of Object.entries(specs)) {
      if (spec.kind !== "still" && spec.kind !== "clip") continue;
      assert.equal(castShapesPrompt((spec as { cast?: [] }).cast, spec.beat.type), false, name);
    }
    assert.equal(castShapesPrompt([{ name: "Avery Lane", speaks: true }], "talking"), false);
    assert.equal(castShapesPrompt([{ name: "Avery Lane" }], "broll"), true);
    assert.equal(castShapesPrompt([{ name: "Avery Lane" }, { name: "Jonah Pike" }], "talking"), true);
    // The pure template with no cast key is what it was.
    const { beat } = castSpecs().clipTwoShot as Extract<ShotSpec, { kind: "clip" }>;
    assert.equal(clipPrompt(beat, {}), clipPrompt(beat, { cast: undefined }));
  });
});
