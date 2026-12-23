/**
 * D31, from the third review of the Microdrama branch:
 * 1. The two-voices warning counts clones of one voice sample as one voice, as the assistant does
 *    (a plain clone and a stand-in of the same sample are one sound); the documented corner (Sarah on
 *    one beat, stand-ins for Sarah on others) still warns, and the model's own voice on purpose still
 *    counts as its own voice.
 * 2. `plain()` says the tools' forms outside parentheses for a person: the episode's door sentences,
 *    "Make one with generate_voice_over and beatIndex N.", and the script's field names; the
 *    reviewer's 40 refusals and this task's sweep leave no tool name in a sentence a person meets,
 *    except the ones listed for the server.
 *
 * Real server states on mock recipes, "The Spare Key" with Avery Lane (Sarah) and Jonah Pike, the
 * invented people in docs/PRODUCT.md.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import type { GenerationProposal } from "@creator-lab/core/domain/job";
import type { BeatVoice } from "@/lib/client/beat-voice";
import { mixedVoiceSentence, mixedVoices } from "@/lib/client/heard-voices";
import { plain } from "@/lib/client/plain";
import type { ProjectView } from "@/lib/client/types";
import { voiceOversOf } from "@/lib/client/voice-over";
import { SARAH, spareKey } from "./support/spare-key";

const hallway = { onScreenText: "", setting: "apartment hallway", productVisible: false };
/** Beats 1 and 3 Avery's talking lines, beat 2 Jonah's, beat 4 a b-roll line Avery reads off screen. */
const fourBeats = (avery: string) => [
  { ...hallway, type: "talking", purpose: "conflict", spokenLine: "I kept it anyway.", visual: "Avery pockets the key.", durationSeconds: 3, inFrame: [avery], speakerId: avery },
  { ...hallway, type: "broll", purpose: "cliffhanger", spokenLine: "Whose door is it?", visual: "The key turning slowly in an unmarked lock.", durationSeconds: 3, speakerId: avery },
];
type Spare = Awaited<ReturnType<typeof spareKey>>;
const mixedOf = async (s: Spare) => {
  const v = await s.ok<ProjectView>("get_project_state", { projectId: s.project.id });
  return mixedVoices(v.summaries.find((entry) => entry.contentId === s.content.id)?.beatVoices, voiceOversOf(v, s.content.id)).map(mixedVoiceSentence);
};

describe("clones of one voice sample are one voice (D31 point 1)", () => {
  test("plain clones on beats 1 and 3 and a stand-in of the same sample on beat 4, the hosted voice cleared: no warning", async () => {
    const s = await spareKey(fourBeats);
    await s.approveRead(2, await s.read(2));
    await s.approveClip(2, await s.clip(2));
    await s.setVoice(s.avery, null);
    await s.approveClip(1, await s.clip(1, "mock-image-to-video"));
    await s.ok("extract_voice_sample", { projectId: s.project.id, characterId: s.avery });
    await s.approveRead(1, await s.read(1));
    await s.approveClip(1, await s.clip(1));
    await s.approveRead(3, await s.read(3));
    await s.approveClip(3, await s.clip(3));
    await s.setVoice(s.avery, SARAH);
    const card = await s.ok<GenerationProposal>("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 4 });
    await s.approveRead(4, (await s.submit(card))[0]);
    await s.setVoice(s.avery, null);
    const beats = await s.beatVoices();
    assert.deepEqual(beats.filter((beat) => beat.speaker?.characterId === s.avery).map((beat) => [beat.beatIndex, beat.read.state]), [[1, "approved"], [3, "approved"]], "all three match");
    assert.equal((await s.summary()).voiceOvers![0].state, "approved");
    assert.deepEqual(await mixedOf(s), [], "one sound, as the assistant says");
  });

  test("the documented corner still warns: Sarah on beat 1, stand-ins for Sarah on beats 3 and 4", async () => {
    const s = await spareKey(fourBeats);
    await s.setVoice(s.avery, null);
    await s.approveClip(1, await s.clip(1, "mock-image-to-video"));
    await s.ok("extract_voice_sample", { projectId: s.project.id, characterId: s.avery });
    await s.setVoice(s.avery, SARAH);
    await s.approveRead(1, await s.read(1));
    await s.approveClip(1, await s.clip(1));
    for (const beatIndex of [3, 4]) {
      const card = await s.ok<GenerationProposal>("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex });
      await s.approveRead(beatIndex, (await s.submit(card))[0]);
    }
    assert.deepEqual(await mixedOf(s), ["Avery Lane is heard in two voices in this episode (Sarah on beat 1; a clone of Avery Lane's voice sample in place of Sarah on beats 3 and 4), and the export will still run."]);
  });

  test("a merged group's label: 'in place of Sarah' only when every clone in it stood in for Sarah; the model's own voice on purpose is still its own", () => {
    const avery = { characterId: "avery", name: "Avery Lane" };
    const sarah = { provider: "fishaudio", id: "sarah", label: "Sarah" };
    const beat = (beatIndex: number, voiceMadeIn: unknown, clip: Partial<BeatVoice["clip"]> = {}): BeatVoice =>
      ({
        beatIndex,
        speaker: avery,
        voice: { source: "hosted" },
        read: { state: "approved", voiceMadeIn, speaker: avery },
        clip: { state: "approved", fromRead: true, problem: null, ...clip },
      }) as unknown as BeatVoice;
    const plainClone = { kind: "sample", assetId: "s1" };
    const standIn = { kind: "sample", assetId: "s1", standsInFor: sarah };
    const hosted = { kind: "hosted", ...sarah };
    // A plain clone and a stand-in of one sample, with Sarah: two voices, the clones labelled without "in place of".
    assert.deepEqual(mixedVoices([beat(1, hosted), beat(2, plainClone), beat(3, standIn)], []).map(mixedVoiceSentence), [
      "Avery Lane is heard in two voices in this episode (Sarah on beat 1; a clone of Avery Lane's voice sample on beats 2 and 3), and the export will still run.",
    ]);
    // The model's own voice on purpose on beat 3, the clones of one sample on beats 1 and 2.
    assert.deepEqual(mixedVoices([beat(1, plainClone), beat(2, standIn), beat(3, hosted, { fromRead: false })], []).map(mixedVoiceSentence), [
      "Avery Lane is heard in two voices in this episode (a clone of Avery Lane's voice sample on beats 1 and 2; the video model's own voice on beat 3), and the export will still run.",
    ]);
    // Clones of two different samples are two sounds.
    assert.equal(mixedVoices([beat(1, plainClone), beat(2, { kind: "sample", assetId: "s2" })], []).length, 1);
  });
});

/** Tool names and camelCase parameters a sentence for a person must not show. */
const TOOLISH = /\b[a-z]+_[a-z_]+\b|\b[a-z]{2,}[A-Z][A-Za-z]*\b/;
/** Sentences that still name a parameter after plain(), listed for the server (A56): a person does not meet them through the UI's own controls. */
const FOR_THE_SERVER = [/Pass its contentId/, /Leave episodeNumber out/, /Leave mode out/, /name a clip with clipAssetId/, /Name the episode with contentId/];

describe("plain() on the tools' forms outside parentheses (D31 point 2)", () => {
  test("the door sentences read as the Shots tab's buttons", () => {
    assert.equal(
      plain("A talking clip for beat 1 of an episode is made only from the beat's approved read. Use generate_clip with beatIndex 1 instead."),
      "A talking clip for beat 1 of an episode is made only from the beat's approved read. Make beat 1's clip on the Shots tab instead.",
    );
    assert.equal(
      plain("A voice for beat 3 of an episode is made only from its line in its speaker's voice. Use generate_voice_over with beatIndex 3 instead."),
      "A voice for beat 3 of an episode is made only from its line in its speaker's voice. Make beat 3's read or voice-over on the Shots tab instead.",
    );
    assert.equal(
      plain("Beat 3 of an episode is b-roll, so its clip is made from its still and never driven by audio: its sound is the clip's own, with a line read as a voice-over mixed in at export. Use generate_clip with beatIndex 3 instead."),
      "Beat 3 of an episode is b-roll, so its clip is made from its still and never driven by audio: its sound is the clip's own, with a line read as a voice-over mixed in at export. Make beat 3's clip on the Shots tab instead.",
    );
  });

  test("'Make one' says for which beat, in each of its three sentences", () => {
    assert.equal(plain("This audio is not a read of beat 3's line. Make one with generate_voice_over and beatIndex 3."), "This audio is not a read of beat 3's line. Make one for beat 3 on the Shots tab.");
    assert.equal(plain("This audio is beat 1's read, not beat 2's. Make one with generate_voice_over and beatIndex 2."), "This audio is beat 1's read, not beat 2's. Make one for beat 2 on the Shots tab.");
    assert.equal(plain("This audio is beat 2's voice-over, not beat 3's. Make one with generate_voice_over and beatIndex 3."), "This audio is beat 2's voice-over, not beat 3's. Make one for beat 3 on the Shots tab.");
  });

  test("the script's field names and a tool call with words beside it", () => {
    assert.equal(plain("Beat 1's speaker, Avery Lane, is not in frame. Add Avery Lane to beat 1's inFrame, or make a character in frame the speaker."), "Beat 1's speaker, Avery Lane, is not in frame. Add Avery Lane to beat 1's characters in frame, or make a character in frame the speaker.");
    assert.equal(
      plain("Beat 1 is a talking beat with no speaker. In an episode every talking beat names who speaks: set its speakerId to one of the linked characters (Avery Lane, Jonah Pike)."),
      "Beat 1 is a talking beat with no speaker. In an episode every talking beat names who speaks: set who speaks to one of the linked characters (Avery Lane, Jonah Pike).",
    );
    assert.equal(
      plain("This read of beat 2 is archived. Restore it first (archive_asset with restore true, or on the Archive page), then approve it, or make a new read (generate_voice_over with beatIndex 2)."),
      "This read of beat 2 is archived. Restore it first (on the Archive page), then approve it, or make a new read.",
    );
    assert.equal(
      plain("Sonic Voice reads in a hosted voice chosen by its id, and Avery Lane has none. Set Avery Lane's voice first (set_character_voice, or the voice on the character in the Library), or leave the recipe out to clone Avery Lane's voice sample."),
      "Sonic Voice reads in a hosted voice chosen by its id, and Avery Lane has none. Set Avery Lane's voice first (the voice on the character in the Library), or leave the recipe out to clone Avery Lane's voice sample.",
    );
  });

  test("the reviewer's 40 refusals: no tool or parameter name left, except the ones listed for the server", () => {
    const refusals = JSON.parse(readFileSync(new URL("./support/plain-refusals-qa3.json", import.meta.url), "utf8")) as string[];
    assert.equal(refusals.length, 40);
    const left = refusals.map(plain).filter((said) => TOOLISH.test(said) && !FOR_THE_SERVER.some((pattern) => pattern.test(said)));
    assert.deepEqual(left, []);
    assert.equal(refusals.map(plain).filter((said) => /Make one\.$/.test(said)).length, 0, "no bare 'Make one.'");
  });

  test("nothing else changes: words, names, and the parentheses a person needs stay", () => {
    for (const sentence of [
      "Read off screen by Jonah Pike (the beat's speaker).",
      "Read in Avery Lane's voice (Fish Audio).",
      "Episode 2 is planned (its shots are made).",
      "Filmed on a phone (iPhone 15) by the window.",
      "Use the bottle with a warm light, or the cup, instead.",
      "Make one with a softer voice.",
    ]) {
      assert.equal(plain(sentence), sentence);
    }
  });
});
