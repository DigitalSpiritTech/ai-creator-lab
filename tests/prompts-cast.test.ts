/**
 * Prompts for a beat that names its cast (Microdrama, C21 and C22): two people in one still (which
 * reference image is which person, who stands where, who speaks and how the listener reacts, each
 * person's wardrobe, one frame), a reaction in silence, a single (one person talking to someone just
 * off camera, never into the lens; or into the lens when the visual asks, a confession to camera),
 * and the clips (only the speaker talks; supplied speech never names the words, so every segment of
 * a clip made from a read gets the same paragraph). All in a drama look, never a creator's phone.
 * In every still and clip style: house (Z-Image, Qwen, FLUX.2, LTX), Gemini, GPT Image, MiniMax H3.
 * Snapshots in `tests/fixtures/prompts/cast.json`. A spec without a cast is covered by the existing
 * snapshots (the Ad's, the Video's, the Short's, and C19's speech wording), which stay byte for byte.
 *
 * C23: the drama framing keys on the spec's episode marker (`episode: true`, A51), not on a cast. A
 * beat of an Ad or a Video that names a cast renders in that piece's own look: two in frame as a pair
 * (the speaker talks to the camera as the creator would, the other quiet beside them), one named
 * character as the piece's ordinary prompt. Snapshots in `tests/fixtures/prompts/cast-pieces.json`.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { type ShotSpec, ShotSpecSchema } from "@creator-lab/core/domain/shot-spec";
import { SETS_UP, SETS_UP_SCENE_TALKING, renderChain } from "@creator-lab/recipes/chain";
import { castShape, looksToCamera } from "@creator-lab/recipes/cast-roles";
import { H3_PROMPT_LIMIT } from "@creator-lab/recipes/prompts-minimax-h3";
import { PROMPT_LIMIT, clipPrompt } from "@creator-lab/recipes/prompts";
import { renderPrompt } from "@creator-lab/recipes/render";
import { castRenderCases, castSpecs, pieceCastRenderCases, pieceCastSpecs } from "./support/cast-cases";
import { renderSpecs, styleRecipe } from "./support/render-cases";

const SNAPSHOTS = JSON.parse(readFileSync(new URL("./fixtures/prompts/cast.json", import.meta.url), "utf8")) as Record<string, string>;
const PIECE_SNAPSHOTS = JSON.parse(readFileSync(new URL("./fixtures/prompts/cast-pieces.json", import.meta.url), "utf8")) as Record<string, string>;

/** C19's paragraph for supplied speech (tests/prompts-speech.test.ts), here without a product in the shot. */
const C19_SINGLE =
  "Use the provided start image as the first frame. The person in the start image looks into the phone camera and talks naturally, mouth and expression following the voice, with small natural head movement. Handheld phone framing with a subtle natural sway, no cuts, natural real-time speed.";

const STILL_STYLES = ["standard", "gemini-image", "gpt-image"] as const;

/** What a drama shot never says: a creator talking into their own phone. */
const CREATOR_LOOK = /phone camera|phone framing|handheld phone|held at arm's length|UGC|video ad|phone-video|creator/i;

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

  test("a single (Jonah answering Avery) is his own drama shot in every style: just off camera, never into the lens, no creator look", () => {
    const specs = castSpecs();
    for (const style of STILL_STYLES) {
      for (const name of ["stillReverseShot", "stillReverseShotFaceBody", "stillReverseShotHorizontal"]) {
        const prompt = render(specs[name], style);
        assert.match(prompt, /Jonah Pike, a man in his late 30s/, `${style} ${name}`);
        assert.doesNotMatch(prompt, /Avery/, `${style} ${name}: only Jonah`);
        assert.match(prompt, /just (off camera|to one side of the (camera|lens))/, `${style} ${name}: eyes just off camera`);
        assert.match(prompt, /never (looking )?into the (lens|camera)|rather than on the lens/, `${style} ${name}: not into the lens`);
        assert.match(prompt, /live-action/, `${style} ${name}: the drama look`);
        assert.doesNotMatch(prompt, CREATOR_LOOK, `${style} ${name}: no creator look`);
        assert.notEqual(prompt, render(withoutCast(specs[name]), style), `${style} ${name}: not the Ad's single-person prompt`);
      }
    }
    assert.match(render(specs.stillReverseShotFaceBody, "standard"), /^Reference image 1 is Jonah Pike's face; reference image 2 is Jonah Pike's full body\./);
    for (const name of ["clipReverseShot", "clipReverseShotHorizontal"]) {
      for (const style of ["standard", "minimax-h3"]) {
        const prompt = render(specs[name], style, "image_to_video");
        assert.match(prompt, /looks just off camera at the person they are talking to/, `${style} ${name}`);
        assert.match(prompt, /never (look |looking )?into the lens/, `${style} ${name}`);
        assert.doesNotMatch(prompt, CREATOR_LOOK, `${style} ${name}`);
      }
    }
    assert.equal(
      render(specs.clipReverseShot, "standard", "image_to_video"),
      'Use the provided start image as the first frame. The person in the start image looks just off camera at the person they are talking to and says in a natural, conversational voice, "Not mine either." A short pause follows the last word; they never look into the lens. A handheld camera at eye level keeps the framing of the start image with a subtle natural sway, no cuts, natural real-time speed. Quiet ambient sound of apartment hallway, no music.',
    );
    const h3 = render(specs.clipReverseShot, "minimax-h3", "image_to_video");
    assert.match(h3, /Live-action, candid vertical drama style, a medium close-up/);
    assert.match(h3, /The camera holds a static shot at eye level/);
    assert.match(h3, /Jonah \(S1\)/);
  });

  test("a confession to camera: a single whose visual asks for the lens looks straight into it, in the same drama look", () => {
    const specs = castSpecs();
    for (const style of STILL_STYLES) {
      const prompt = render(specs.stillConfession, style);
      assert.match(prompt, /straight (into|on) the (lens|camera)/, style);
      assert.doesNotMatch(prompt, /just off camera|to one side/, style);
      assert.doesNotMatch(prompt, CREATOR_LOOK, style);
    }
    assert.match(render(specs.clipConfession, "standard", "image_to_video"), /The person in the start image looks straight into the lens and says in a natural, conversational voice, "I lied about the key\."/);
    assert.match(render(specs.clipConfession, "minimax-h3", "image_to_video"), /Avery looks straight into the lens and talks/);
    assert.equal(
      render(specs.clipConfessionSpeech, "standard", "speech_to_video"),
      "Use the provided start image as the first frame. The person in the start image looks straight into the lens and talks naturally, mouth and expression following the voice, with small natural head movement. A handheld camera at eye level keeps the framing of the start image with a subtle natural sway, no cuts, natural real-time speed.",
    );
    assert.equal(looksToCamera("Avery alone at her kitchen table at night, speaking straight into the camera."), true);
    for (const visual of ["She looks into the lens.", "Jonah talks to camera.", "Avery addresses the viewer.", "He stares straight at the camera."]) assert.equal(looksToCamera(visual), true, visual);
    for (const visual of ["Avery holds the key up to the camera.", "Jonah leaning in his doorway across the hall.", "The camera pushes in on the lock."]) assert.equal(looksToCamera(visual), false, visual);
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

  test("supplied speech: the single and the two-shot never name the words, so every segment of a clip made from a read gets one paragraph; H3 refuses", () => {
    const specs = castSpecs();
    const single = render(specs.clipReverseShotSpeech, "standard", "speech_to_video");
    assert.equal(
      single,
      "Use the provided start image as the first frame. The person in the start image looks just off camera at the person they are talking to and talks naturally, mouth and expression following the voice, with small natural head movement, never looking into the lens. A handheld camera at eye level keeps the framing of the start image with a subtle natural sway, no cuts, natural real-time speed.",
    );
    assert.notEqual(single, C19_SINGLE, "an episode's single is not the creator's look into the phone");
    assert.equal(render(withoutCast(specs.clipReverseShotSpeech), "standard", "speech_to_video"), C19_SINGLE, "the same spec with no cast is C19's paragraph, word for word");
    const two = render(specs.clipTwoShotSpeech, "standard", "speech_to_video");
    assert.equal(
      two,
      [
        "Use the provided start image as the first frame.",
        "The person on the left of the start image turns to the person on the right and talks naturally, mouth and expression following the voice, with small natural head movement.",
        "The person on the right listens in silence with a closed mouth, reacting only with the eyes and a small nod.",
        "A handheld camera at eye level keeps the framing of the start image with a subtle natural sway, no cuts, natural real-time speed.",
      ].join(" "),
    );
    assert.doesNotMatch(two, /Then whose door/, "the words are never sent");
    // A clip made from a read renders each segment from the whole spec with its own share of the words and its own length.
    for (const name of ["clipReverseShotSpeech", "clipTwoShotSpeech", "clipConfessionSpeech"]) {
      const spec = specs[name] as Extract<ShotSpec, { kind: "clip" }>;
      const whole = render(spec, "standard", "speech_to_video");
      for (const [spokenLine, seconds] of [["Not", 1.2], ["mine either.", 2.6], ["Then whose door does it open, and why mine?", 4]] as const) {
        const segment = ShotSpecSchema.parse({ ...spec, durationSeconds: seconds, beat: { ...spec.beat, spokenLine, durationSeconds: seconds } });
        assert.equal(render(segment, "standard", "speech_to_video"), whole, `${name}: every segment, one paragraph`);
      }
    }
    const minimax = renderPrompt(specs.clipTwoShotSpeech, styleRecipe("minimax-h3", "speech_to_video"));
    assert.equal(minimax.ok, false, "H3 does not lip-sync to a recording, with or without a cast");
  });

  test("a chained clip with a named cast never glances back to the lens; one without a cast keeps the Ad's set-up", () => {
    const specs = castSpecs();
    const plan = { totalSeconds: 12, overlapSeconds: 0.5, segments: [{ index: 1, startSeconds: 0, durationSeconds: 6.25 }, { index: 2, startSeconds: 5.75, durationSeconds: 6.25 }] };
    for (const name of ["clipReverseShot", "clipTwoShot", "clipConfession"]) {
      const spec = specs[name] as Extract<ShotSpec, { kind: "clip" }>;
      const long = ShotSpecSchema.parse({ ...spec, durationSeconds: 12, beat: { ...spec.beat, spokenLine: "Then whose door does it open, and why is it in my mailbox?", durationSeconds: 12 } });
      const chain = renderChain(long as Extract<ShotSpec, { kind: "clip" }>, plan, styleRecipe("standard", "image_to_video"));
      assert.ok(chain.ok, chain.ok ? "" : chain.error);
      assert.ok(chain.segments[0].prompt.endsWith(` ${SETS_UP_SCENE_TALKING}`), name);
      for (const segment of chain.segments) assert.doesNotMatch(segment.prompt, /lens mid-thought|glances back/, name);
      const ad = renderChain(withoutCast(long) as Extract<ShotSpec, { kind: "clip" }>, plan, styleRecipe("standard", "image_to_video"));
      assert.ok(ad.ok && ad.segments[0].prompt.endsWith(` ${SETS_UP.talking}`), `${name} without a cast`);
    }
  });

  test("the drama framing keys on the episode marker: an episode's cast is a drama shot; elsewhere two are a pair and one is the plain prompt", () => {
    const specs = renderSpecs();
    for (const [name, spec] of Object.entries(specs)) {
      if (spec.kind !== "still" && spec.kind !== "clip") continue;
      assert.equal(castShape(spec as { cast?: [] }), "plain", name);
    }
    for (const [name, spec] of Object.entries(castSpecs())) assert.equal(castShape(spec as { cast?: []; episode?: boolean }), "drama", name);
    assert.equal(castShape({}), "plain");
    assert.equal(castShape({ episode: true }), "plain", "an episode's insert with no one named is the plain prompt");
    assert.equal(castShape({ cast: [] }), "plain");
    assert.equal(castShape({ cast: [{ name: "Avery Lane", speaks: true }] }), "plain");
    assert.equal(castShape({ cast: [{ name: "Avery Lane" }, { name: "Jonah Pike" }] }), "pair");
    assert.equal(castShape({ cast: [{ name: "Avery Lane", speaks: true }], episode: true }), "drama");
    // The pure template with no cast key is what it was.
    const { beat } = castSpecs().clipTwoShot as Extract<ShotSpec, { kind: "clip" }>;
    assert.equal(clipPrompt(beat, {}), clipPrompt(beat, { cast: undefined }));
  });
});

describe("prompts for an Ad's or a Video's beat that names a cast (C23)", () => {
  test("match their snapshots, render without errors, and stay within each style's limit", () => {
    const cases = pieceCastRenderCases();
    assert.deepEqual(Object.keys(cases), Object.keys(PIECE_SNAPSHOTS));
    for (const [name, prompt] of Object.entries(cases)) {
      assert.equal(prompt, PIECE_SNAPSHOTS[name], name);
      assert.doesNotMatch(prompt, /^ERROR/, name);
      assert.ok(prompt.length < (name.startsWith("minimax-h3:") ? H3_PROMPT_LIMIT : PROMPT_LIMIT), `${name} is ${prompt.length} characters`);
    }
  });

  test("no drama framing: never just off camera, never a live-action drama look", () => {
    for (const [name, prompt] of Object.entries(pieceCastRenderCases())) {
      assert.doesNotMatch(prompt, /just off camera|never into the lens|never looking into the lens|candid vertical drama|horizontal 16:9 drama|a candid live-action look|two people talking in one scene|dialogue beat|a single in a dialogue scene/, name);
    }
  });

  test("one named character is the piece's ordinary prompt, byte for byte, in every style", () => {
    const specs = pieceCastSpecs();
    for (const name of ["adStillOne", "videoStillOne"]) {
      for (const style of STILL_STYLES) assert.equal(render(specs[name], style), render(withoutCast(specs[name]), style), `${style}:${name}`);
    }
    assert.equal(render(specs.adClipOne, "standard", "image_to_video"), render(withoutCast(specs.adClipOne), "standard", "image_to_video"));
    assert.equal(render(specs.adClipOne, "minimax-h3", "image_to_video"), render(withoutCast(specs.adClipOne), "minimax-h3", "image_to_video"));
    assert.equal(render(specs.adClipOneSpeech, "standard", "speech_to_video"), C19_SINGLE, "C19's paragraph, unchanged");
  });

  test("two in frame: each placed left or right from their own image, the speaker talks to the camera in the piece's look, the other quiet beside them", () => {
    const specs = pieceCastSpecs();
    for (const style of STILL_STYLES) {
      const ad = render(specs.adStillTwo, style);
      assert.match(ad, /[Ll]eft[^.]*Avery Lane/, style);
      assert.match(ad, /[Rr]ight[^.]*Jonah Pike/, style);
      assert.match(ad, /Avery Lane is mid-sentence, talking to a phone camera held at arm's length/, style);
      assert.match(ad, /Jonah Pike is beside Avery Lane/, style);
      assert.match(ad, /UGC/, `${style}: the Ad's look`);
      assert.match(render(specs.videoStillTwo, style), /talking to a camera at eye level[^]*creator/, `${style}: the Video's look`);
      assert.match(render(specs.adStillTwoSilent, style), /Neither is speaking|Both are quiet/, style);
    }
    const clip = render(specs.adClipTwo, "standard", "image_to_video");
    assert.match(clip, /The person on the left of the start image looks into the phone camera/);
    assert.match(clip, /Handheld phone framing with a subtle natural sway/);
    assert.match(render(specs.videoClipTwo, "standard", "image_to_video"), /A steady eye-level camera on a tripod/);
    // A chained pair keeps the piece's set-up (the speaker talks to the lens).
    const plan = { totalSeconds: 12, overlapSeconds: 0.5, segments: [{ index: 1, startSeconds: 0, durationSeconds: 6.25 }, { index: 2, startSeconds: 5.75, durationSeconds: 6.25 }] };
    const spec = specs.adClipTwo as Extract<ShotSpec, { kind: "clip" }>;
    const long = ShotSpecSchema.parse({ ...spec, durationSeconds: 12, beat: { ...spec.beat, spokenLine: "Then whose door does it open, and why is it in my mailbox?", durationSeconds: 12 } });
    const chain = renderChain(long as Extract<ShotSpec, { kind: "clip" }>, plan, styleRecipe("standard", "image_to_video"));
    assert.ok(chain.ok && chain.segments[0].prompt.endsWith(` ${SETS_UP.talking}`));
  });
});
