/**
 * A59: an episode's b-roll and text-card beats never take a clip driven by audio. Their sound is the
 * clip's own (made from the still) and, under a line, the beat's voice-over mixed in at export, so a
 * card lip-synced to any audio (another character's read, a voice-over, anything) is refused when it
 * is proposed and when it is submitted, and a candidate driven by audio (made while the beat was a
 * talking beat, or by a card from before this check) is refused at approval. `generate_clip` on an
 * off-screen beat works as before in modes start and first_last, and refuses mode speech. Ads,
 * Videos, and Shorts are unchanged. Avery Lane (Sarah) and Jonah Pike (Adrian) in "The Spare Key".
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ContentPiece } from "@creator-lab/core/domain/content";
import type { GenerationProposal } from "@creator-lab/core/domain/job";
import { startProject } from "@/server/tools/project";
import { averyBible, generateAssets, seedProject } from "./support/domain-fixtures";
import { SARAH, TTS, castCharacter, harness, spareKey } from "./support/spare-key";

const hallway = { setting: "apartment hallway", productVisible: false };
/** Beat 3: b-roll with a line Avery reads off screen; beat 4: a text card with no line. */
const offScreen = (avery: string) => [
  { ...hallway, type: "broll", purpose: "cliffhanger", spokenLine: "Whose door is it?", onScreenText: "", visual: "The key turning slowly in an unmarked lock.", durationSeconds: 3, speakerId: avery },
  { ...hallway, type: "textcard", purpose: "cliffhanger", spokenLine: "", onScreenText: "Next: the door", visual: "Plain card.", durationSeconds: 2 },
];
const door = (n: number, what: string) => `Beat ${n} of an episode is ${what}, so its clip is made from its still and never driven by audio: its sound is the clip's own, with a line read as a voice-over mixed in at export. Use generate_clip with beatIndex ${n} instead.`;
const approvedId = (slot: { state: string; assetId?: string }) => (slot.state === "approved" ? slot.assetId! : "");

describe("an episode's off-screen beats never take a clip driven by audio (A59)", () => {
  test("the door: propose, submit, the card's recipe selector, and regenerate_with refuse an audio-driven card into a b-roll or text-card clip", async () => {
    const s = await spareKey(offScreen);
    await s.approveRead(2, await s.read(2));
    const jonahRead = approvedId(s.piece().shots[1].voice);
    const voiceOver = await s.read(3);
    await s.approveRead(3, voiceOver);
    for (const [beatIndex, what] of [[3, "b-roll"], [4, "a text card"]] as const) {
      const still = approvedId(s.piece().shots[beatIndex - 1].still);
      const target = { kind: "shot", contentId: s.content.id, beatIndex, slot: "clip" };
      for (const [capability, recipeId, audio] of [["speech_to_video", "mock-speech-to-video", jonahRead], ["speech_to_video", "mock-speech-to-video", voiceOver], ["image_to_video", "mock-image-to-video", jonahRead]] as const) {
        const input = { projectId: s.project.id, capability, recipeId, prompt: "The key turns in the lock.", referenceAssetIds: [still, audio], count: 1, target, aspectRatio: "9:16", durationSeconds: 3 };
        assert.equal(await s.refused("propose_candidates", input), door(beatIndex, what), `${capability} ${beatIndex}`);
        const loose = await s.ok<GenerationProposal>("propose_candidates", { ...input, target: { kind: "loose" } });
        const forged = { ...loose, target } as GenerationProposal;
        assert.equal(await s.refused("submit_proposal", { proposal: forged, wait: true, confirmUnquoted: true }), door(beatIndex, what));
        assert.equal(await s.refused("rerender_proposal", { proposal: forged, recipeId }), door(beatIndex, what));
      }
    }
    // A job from before this check, lip-synced to Jonah's read on beat 3: regenerating it meets the same door.
    const still = approvedId(s.piece().shots[2].still);
    const sha = (id: string) => s.store.assets.getRequired(id).sha256;
    const old = (await generateAssets(s.store, s.now, { projectId: s.project.id, kind: "video", target: { kind: "shot", contentId: s.content.id, beatIndex: 3, slot: "clip" }, inputs: [{ role: "image1", assetId: still, sha256: sha(still) }, { role: "voice", assetId: jonahRead, sha256: sha(jonahRead) }] })).assetIds[0];
    assert.equal(await s.refused("regenerate_with", { assetId: old, projectId: s.project.id, recipeId: "mock-image-to-video" }), door(3, "b-roll"));
    // A clip with no audio still goes in from a free card.
    const free = await s.ok<GenerationProposal>("propose_candidates", { projectId: s.project.id, capability: "image_to_video", recipeId: "mock-image-to-video", prompt: "The key turns in the lock.", referenceAssetIds: [still], count: 1, target: { kind: "shot", contentId: s.content.id, beatIndex: 3, slot: "clip" }, aspectRatio: "9:16", durationSeconds: 3 });
    assert.equal(free.capability, "image_to_video");
  });

  test("generate_clip on an off-screen beat: start and first_last work, speech is refused even with an approved voice-over", async () => {
    const s = await spareKey(offScreen);
    await s.approveRead(3, await s.read(3));
    assert.equal(
      await s.refused("generate_clip", { contentId: s.content.id, beatIndex: 3, mode: "speech" }),
      "Beat 3 is b-roll; its line is a voice-over mixed in at export, not lip-synced. Use mode start.",
    );
    assert.equal(await s.refused("generate_clip", { contentId: s.content.id, beatIndex: 4, mode: "speech" }), "Beat 4 is a text card; its line is a voice-over mixed in at export, not lip-synced. Use mode start.");
    for (const beatIndex of [3, 4]) {
      const start = await s.ok<GenerationProposal>("generate_clip", { contentId: s.content.id, beatIndex });
      assert.deepEqual([start.capability, start.references.map((reference) => reference.role)], ["image_to_video", ["image1"]]);
      const [clip] = await s.submit(start);
      await s.approveClip(beatIndex, clip);
      const lastAssetId = approvedId(s.piece().shots[0].still);
      const firstLast = await s.ok<GenerationProposal>("generate_clip", { contentId: s.content.id, beatIndex, mode: "first_last", lastAssetId });
      assert.deepEqual([firstLast.capability, firstLast.references.map((reference) => reference.role)], ["first_last_to_video", ["first", "last"]]);
      assert.equal((await s.submit(firstLast)).length, 1);
    }
  });

  test("approval: a candidate driven by audio is refused on an off-screen beat, including one made while the beat was a talking beat", async () => {
    const s = await spareKey(offScreen);
    const r1 = await s.read(1);
    await s.approveRead(1, r1);
    const talkingClip = await s.clip(1);
    await s.approveClip(1, talkingClip);
    // Beat 1 becomes b-roll: its still and clip approvals are withdrawn, their candidates kept.
    const script = s.store.scripts.getRequired(s.script.id);
    const beats = script.beats.map(({ index, ...beat }) => (index === 1 ? { ...beat, type: "broll", inFrame: undefined } : beat));
    await s.ok("save_script", { projectId: s.project.id, scriptId: script.id, baseVersion: script.version, title: script.title, beats });
    await s.ok("plan_shots", { projectId: s.project.id, scriptId: script.id, contentId: s.content.id });
    let shot = s.piece().shots[0];
    assert.deepEqual([shot.still.state, shot.clip.state], ["open", "open"]);
    await s.ok("approve", { kind: "still", contentId: s.content.id, beatIndex: 1, assetId: shot.still.state === "open" ? shot.still.candidateIds[0] : "" });
    const madeFromRead = `Beat 1's clip was made from audio (${r1}), and beat 1 is b-roll, so it cannot be approved: a b-roll or text-card beat's clip is made from its still, and its line is read as a voice-over mixed in at export. Make the clip again (generate_clip with beatIndex 1).`;
    assert.equal(await s.refused("approve", { kind: "clip", contentId: s.content.id, beatIndex: 1, assetId: talkingClip }), madeFromRead);
    // A card from before this check on a text card, lip-synced to Avery's read.
    const still = approvedId(s.piece().shots[3].still);
    const sha = (id: string) => s.store.assets.getRequired(id).sha256;
    const forged = (await generateAssets(s.store, s.now, { projectId: s.project.id, kind: "video", target: { kind: "shot", contentId: s.content.id, beatIndex: 4, slot: "clip" }, inputs: [{ role: "image1", assetId: still, sha256: sha(still) }, { role: "image2", assetId: r1, sha256: sha(r1) }] })).assetIds[0];
    assert.equal(
      await s.refused("approve", { kind: "clip", contentId: s.content.id, beatIndex: 4, assetId: forged }),
      `Beat 4's clip was made from audio (${r1}), and beat 4 is a text card, so it cannot be approved: a b-roll or text-card beat's clip is made from its still, and its line is read as a voice-over mixed in at export. Make the clip again (generate_clip with beatIndex 4).`,
    );
    // A clip made from the still goes in.
    const fromStill = await s.clip(1);
    await s.approveClip(1, fromStill);
    shot = s.piece().shots[0];
    assert.equal(approvedId(shot.clip), fromStill);
  });
});

describe("an off-screen beat with no line takes no voice-over (A59)", () => {
  test("a voice-over approved for a line that was then removed cannot be approved again", async () => {
    const s = await spareKey(offScreen);
    const vo = await s.read(3);
    await s.approveRead(3, vo);
    const script = s.store.scripts.getRequired(s.script.id);
    const beats = script.beats.map(({ index, ...beat }) => (index === 3 ? { ...beat, spokenLine: "", onScreenText: "Whose door?" } : beat));
    await s.ok("save_script", { projectId: s.project.id, scriptId: script.id, baseVersion: script.version, title: script.title, beats });
    await s.ok("plan_shots", { projectId: s.project.id, scriptId: script.id, contentId: s.content.id });
    assert.equal(s.piece().shots[2].voice.state, "open", "removing the line withdrew the approval");
    assert.equal(
      await s.refused("approve", { kind: "voice", contentId: s.content.id, beatIndex: 3, assetId: vo }),
      "Beat 3 has no line, so it takes no voice-over. Add a line to the script first, then make the voice-over (generate_voice_over with beatIndex 3).",
    );
    assert.equal(await s.refused("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 3, recipeId: TTS }), "Beat 3 has no line. Add a line to the script first.");
  });
});

describe("outside an episode a b-roll beat still takes an audio-driven card (A59)", () => {
  test("an Ad's, a Video's, and a Short's b-roll clip slot take a speech to video card and approve it", async () => {
    const h = harness();
    const ad = seedProject(h.store, h.now);
    const video = startProject(h.tools, { name: "Ridgeline video", appId: "video-studio" }).project;
    for (const project of [ad, video]) {
      await castCharacter(h, project.id, averyBible(), "Oatmeal knit sweater and jeans", SARAH);
      const beats = [
        { type: "talking", purpose: "hook", spokenLine: "It was still cold at five.", onScreenText: "", visual: "Avery holds the bottle up.", setting: "a kitchen", productVisible: true, durationSeconds: 4 },
        { type: "broll", purpose: "proof", spokenLine: "Twelve hours later.", onScreenText: "", visual: "The Ridgeline bottle on a trail rock.", setting: "a trail", productVisible: true, durationSeconds: 3 },
      ];
      const { script } = await h.ok<{ script: { id: string } }>("save_script", { projectId: project.id, title: "Cold all day", beats });
      const content = await h.ok<ContentPiece>("plan_shots", { projectId: project.id, scriptId: script.id });
      const pieces = [content];
      if (project === video) {
        for (const beatIndex of [1, 2]) {
          const [stillId] = await h.submit(await h.ok("compose_still", { contentId: content.id, beatIndex, count: 1 }));
          await h.ok("approve", { kind: "still", contentId: content.id, beatIndex, assetId: stillId });
        }
        pieces.push((await h.ok<{ content: ContentPiece }>("derive_short", { projectId: project.id, sourceContentId: content.id, title: "Cold", picks: [{ beatIndex: 1, path: "regenerate" }, { beatIndex: 2, path: "regenerate" }] })).content);
      }
      for (const piece of pieces) {
        const [audio] = await h.submit(await h.ok<GenerationProposal>("generate_voice_over", { projectId: project.id, contentId: piece.id, beatIndex: 2, recipeId: TTS }));
        const [stillId] = await h.submit(await h.ok("compose_still", { contentId: piece.id, beatIndex: 2, count: 1 }));
        await h.ok("approve", { kind: "still", contentId: piece.id, beatIndex: 2, assetId: stillId });
        const card = await h.ok<GenerationProposal>("propose_candidates", { projectId: project.id, capability: "speech_to_video", recipeId: "mock-speech-to-video", prompt: "The bottle on the rock.", referenceAssetIds: [stillId, audio], count: 1, target: { kind: "shot", contentId: piece.id, beatIndex: 2, slot: "clip" }, aspectRatio: piece.format, durationSeconds: 3 });
        const [clipId] = await h.submit(card);
        await h.ok("approve", { kind: "clip", contentId: piece.id, beatIndex: 2, assetId: clipId });
      }
    }
  });
});
