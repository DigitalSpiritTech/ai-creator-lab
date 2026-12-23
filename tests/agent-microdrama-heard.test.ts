/**
 * C27: the drama director's two-voices note counts what is heard, as the Export tab does
 * (`apps/creator/src/lib/client/heard-voices.ts`): a talking beat's approved clip in the video model's
 * own voice on purpose, else its approved read; an off-screen line's approved voice-over. Run on the
 * real tools, the project view the assistant is given (`pluginView`), and the stage, offline.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { microdramaStage } from "@creator-lab/content-microdrama/assistant";
import { mixedVoiceSentence, mixedVoices } from "@/lib/client/heard-voices";
import type { ProjectView } from "@/lib/client/types";
import { voiceOversOf } from "@/lib/client/voice-over";
import { serverPlugins } from "@/plugins/server";
import { pluginView } from "@/server/agent/plugin-stage";
import { SARAH, spareKey } from "./support/spare-key";

const hallway = { onScreenText: "", setting: "apartment hallway", productVisible: false };
/** Beats 3 (Avery talking) and 4 (Avery's off-screen line) after the opening two. */
const extra = (avery: string) => [
  { ...hallway, type: "talking" as const, purpose: "conflict" as const, spokenLine: "I kept it anyway.", visual: "Avery pockets the key.", durationSeconds: 3, inFrame: [avery], speakerId: avery },
  { ...hallway, type: "broll" as const, purpose: "cliffhanger" as const, spokenLine: "Whose door is it?", visual: "The key turning slowly in an unmarked lock.", durationSeconds: 3, speakerId: avery },
];
type Key = Awaited<ReturnType<typeof spareKey>>;

/** Every beat's read (or voice-over) and clip approved where not already. */
async function finishAll(s: Key) {
  for (const beat of s.store.scripts.getRequired(s.script.id).beats) {
    if (s.piece().shots[beat.index - 1].voice.state !== "approved" && beat.spokenLine) await s.approveRead(beat.index, await s.read(beat.index));
    if (s.piece().shots[beat.index - 1].clip.state !== "approved") await s.approveClip(beat.index, await s.clip(beat.index));
  }
}

async function outline(s: Key) {
  await s.ok("microdrama_save_series", {
    projectId: s.project.id,
    series: {
      logline: "A key that belongs to no one.",
      premise: "Avery finds a key.",
      cast: [
        { characterId: s.avery, role: "Finds the key" },
        { characterId: s.jonah, role: "The neighbor" },
      ],
      episodes: [{ number: 1, title: "The key", hook: "A key in the mailbox.", cliffhanger: "Not his either." }],
    },
  });
  await s.ok("microdrama_link_script", { projectId: s.project.id, episodeNumber: 1, scriptId: s.script.id });
}

/** The screen's sentences and the stage's note, from the same project. */
async function both(s: Key) {
  const view = await s.ok<ProjectView>("get_project_state", { projectId: s.project.id });
  const screen = mixedVoices(view.summaries.find((entry) => entry.contentId === s.content.id)?.beatVoices, voiceOversOf(view, s.content.id)).map(mixedVoiceSentence);
  const type = serverPlugins.contentTypes().find((entry) => entry.pieceType === "episode")!;
  const stage = microdramaStage(await pluginView(s.tools, s.project.id, type));
  return { screen, stage, note: stage.guidance.split("\n").filter((line) => /more than one voice/.test(line)) };
}

describe("the two-voices note counts what is heard (C27)", () => {
  test("D2e: the video model's own voice on beat 1 (a Sarah read approved there too), Sarah on beats 3 and 4: the screen and the stage both say it", async () => {
    const s = await spareKey(extra);
    await s.approveClip(1, await s.clip(1, "mock-image-to-video"));
    await s.approveRead(3, await s.read(3));
    await s.approveClip(3, await s.clip(3));
    await s.approveRead(4, await s.read(4));
    await finishAll(s);
    await outline(s);
    assert.equal(s.piece().shots[0].voice.state, "approved", "a read is approved on beat 1 as well");
    const { screen, stage, note } = await both(s);
    assert.deepEqual(screen, ["Avery Lane is heard in two voices in this episode (the video model's own voice on beat 1; Sarah on beats 3 and 4), and the export will still run."]);
    assert.equal(stage.stepId, "next", "the note does not block");
    assert.deepEqual(note, [
      `Avery Lane's approved sound in episode 1 is in more than one voice, each still matching: the video model's own voice (beat 1) and Sarah (beats 3 and 4). Before offering the export, say so in one sentence (who, which voices, which beats) and offer to make beat 1 again in Sarah (its clip from the approved read: generate_clip with contentId ${s.content.id} and beatIndex 1), at a new cost; the export stays available as it is on the user's word.`,
    ]);
    assert.match(stage.guidance, /offer its export first: assemble_ad/);
  });

  test("the model's own voice on beat 1 with no read there: the read, then the clip from it, is offered", async () => {
    const s = await spareKey(extra);
    await s.approveClip(1, await s.clip(1, "mock-image-to-video"));
    await s.approveRead(2, await s.read(2));
    await s.approveClip(2, await s.clip(2));
    await s.approveRead(3, await s.read(3));
    await s.approveClip(3, await s.clip(3));
    await s.approveRead(4, await s.read(4));
    await s.approveClip(4, await s.clip(4));
    await outline(s);
    assert.equal(s.piece().shots[0].voice.state, "empty");
    const { screen, note } = await both(s);
    assert.deepEqual(screen, ["Avery Lane is heard in two voices in this episode (the video model's own voice on beat 1; Sarah on beats 3 and 4), and the export will still run."]);
    assert.deepEqual(note, [
      `Avery Lane's approved sound in episode 1 is in more than one voice, each still matching: the video model's own voice (beat 1) and Sarah (beats 3 and 4). Before offering the export, say so in one sentence (who, which voices, which beats) and offer to make beat 1 again in Sarah (generate_voice_over with projectId ${s.project.id}, contentId ${s.content.id}, and beatIndex 1, then its clip from that read), at a new cost; the export stays available as it is on the user's word.`,
    ]);
  });

  test("one sample's clones are one voice (D31); Sarah and a stand-in for her are two, named in the screen's words", async () => {
    const standIn = async (s: Key, beatIndex: number) => (await s.submit(await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex })))[0];
    const sampleFromOwnVoice = async (s: Key) => {
      await s.setVoice(s.avery, null);
      await s.approveClip(1, await s.clip(1, "mock-image-to-video"));
      await s.ok("extract_voice_sample", { projectId: s.project.id, characterId: s.avery });
    };
    // One sample: a plain clone on 1, stand-ins on 3 and 4, the hosted voice cleared again: no note on either side.
    const one = await spareKey(extra);
    await sampleFromOwnVoice(one);
    await one.approveRead(1, await one.read(1));
    await one.approveClip(1, await one.clip(1));
    await one.setVoice(one.avery, SARAH);
    await one.approveRead(3, await standIn(one, 3));
    await one.approveClip(3, await one.clip(3));
    await one.approveRead(4, await standIn(one, 4));
    await one.setVoice(one.avery, null);
    await finishAll(one);
    await outline(one);
    const same = await both(one);
    assert.deepEqual([same.screen, same.note], [[], []]);
    // Sarah on 1, stand-ins for her on 3 and 4: both sides say it, in the same words for the stand-in.
    const two = await spareKey(extra);
    await sampleFromOwnVoice(two);
    await two.setVoice(two.avery, SARAH);
    await two.approveRead(1, await two.read(1));
    await two.approveClip(1, await two.clip(1));
    await two.approveRead(3, await standIn(two, 3));
    await two.approveClip(3, await two.clip(3));
    await two.approveRead(4, await standIn(two, 4));
    await finishAll(two);
    await outline(two);
    const mixed = await both(two);
    assert.deepEqual(mixed.screen, ["Avery Lane is heard in two voices in this episode (Sarah on beat 1; a clone of Avery Lane's voice sample in place of Sarah on beats 3 and 4), and the export will still run."]);
    assert.equal(mixed.note.length, 1);
    assert.match(mixed.note[0], /^Avery Lane's approved sound in episode 1 is in more than one voice, each still matching: Sarah \(beat 1\) and a clone of Avery Lane's voice sample in place of Sarah \(beats 3 and 4\)\./);
  });
});
