/**
 * A60: the third independent review of the Microdrama branch. An episode's slots take only what the
 * app's own tools make for them (a list, not a list of refusals): a still from text or images, a
 * clip from images (or, on a talking beat, from its approved read by generate_clip), a voice from
 * text with at most one voice sample. Everything else, such as a video upscale of another beat's
 * clip, is refused when proposed, when submitted, and at approval (judged from the candidate's job
 * record). A read card for a beat that lost its line, and a clip card for a beat that changed type or
 * lost its still, are refused at submit with nothing spent. In a series, a character's voice sample
 * is taken only from a clip of a beat that character speaks. Ads, Videos, Shorts, and Social Posts
 * are unchanged. Avery Lane (Sarah) and Jonah Pike (Adrian) in "The Spare Key".
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { SOCIAL_POST_APP, SOCIAL_POST_TOOLS } from "@creator-lab/content-social-post";
import { AssetSchema } from "@creator-lab/core/domain/asset";
import { type ContentPiece, addCandidates } from "@creator-lab/core/domain/content";
import { EPISODE_SLOT_RULES, episodeSlotAccepts, episodeSlotOf } from "@creator-lab/core/domain/episode-slots";
import type { GenerationProposal } from "@creator-lab/core/domain/job";
import type { PluginPiece } from "@creator-lab/core/domain/piece";
import { startProject } from "@/server/tools/project";
import { averyBible, seedProject } from "./support/domain-fixtures";
import { TTS, castCharacter, harness, spareKey } from "./support/spare-key";

type Spare = Awaited<ReturnType<typeof spareKey>>;
const approvedId = (slot: { state: string; assetId?: string }) => (slot.state === "approved" ? slot.assetId! : "");
const UPSCALE = "mock-video-upscale";

/** Puts an existing asset into a beat's candidate list, as a job that arrives late (or one from before the door) would. */
function candidate(s: Spare, beatIndex: number, slot: "still" | "clip" | "voice", assetId: string): void {
  const content = s.piece();
  s.store.content.update({ ...addCandidates(content, beatIndex, slot, [assetId], s.now()), revision: content.revision + 1 });
}

/** A loose card's result: made by the app, but for no beat. */
async function loose(s: Spare, input: Record<string, unknown>): Promise<string> {
  const card = await s.ok<GenerationProposal>("propose_candidates", { projectId: s.project.id, count: 1, prompt: "Upscale it.", ...input, target: { kind: "loose" } });
  return (await s.submit(card))[0];
}

const talkingClip = (n: number, card: string) =>
  `This card cannot make beat ${n}'s clip in an episode: it makes it with ${card}, and a talking clip is made from images (image to video, or first and last frames), or from the beat's approved read. Make the clip from the beat's still (generate_clip with beatIndex ${n}).`;
const brollClip = (n: number, card: string) =>
  `This card cannot make beat ${n}'s clip in an episode: it makes it with ${card}, and a b-roll clip is made from images (image to video, or first and last frames). Make the clip from the beat's still (generate_clip with beatIndex ${n}).`;

describe("the list itself (A60, pure)", () => {
  test("each slot takes what the tools make and nothing else", () => {
    const yes = (slot: Parameters<typeof episodeSlotAccepts>[0], capability: Parameters<typeof episodeSlotAccepts>[1]["capability"], inputs: ("image" | "audio" | "video" | "other")[], specKind?: string) => episodeSlotAccepts(slot, { capability, specKind, inputs });
    assert.ok(yes("still", "text_to_image", []));
    assert.ok(yes("still", "image_edit", ["image", "image"], "refine"));
    assert.ok(!yes("still", "image_to_video", ["image"]));
    assert.ok(yes("talking_clip", "image_to_video", ["image", "image"], "clip"));
    assert.ok(yes("talking_clip", "first_last_to_video", ["image", "image"], "free"));
    assert.ok(yes("talking_clip", "speech_to_video", ["image", "audio"], "clip"));
    assert.ok(!yes("talking_clip", "speech_to_video", ["image", "audio"], "free"), "a free speech to video card");
    assert.ok(!yes("talking_clip", "speech_to_video", ["image", "audio", "audio"], "clip"), "two recordings");
    assert.ok(!yes("talking_clip", "image_to_video", ["image", "audio"], "clip"));
    assert.ok(!yes("talking_clip", "video_upscale", ["video"]));
    assert.ok(!yes("talking_clip", "image_to_video", ["image", "video"]), "a video input is never taken");
    assert.ok(!yes("talking_clip", "text_to_video", []));
    assert.ok(yes("off_screen_clip", "image_to_video", ["image"], "clip"));
    assert.ok(!yes("off_screen_clip", "speech_to_video", ["image", "audio"], "clip"));
    // A61: a hosted read takes no audio, a cloned read exactly one.
    assert.ok(episodeSlotAccepts("voice", { capability: "text_to_speech", specKind: "speech", inputs: [], hostedVoice: true }));
    assert.ok(!episodeSlotAccepts("voice", { capability: "text_to_speech", specKind: "speech", inputs: ["audio"], hostedVoice: true }));
    assert.ok(!yes("voice", "text_to_speech", [], "speech"));
    assert.ok(yes("voice", "text_to_speech", ["audio"], "speech"));
    assert.ok(!yes("voice", "text_to_speech", ["audio"], "free"));
    assert.ok(!yes("voice", "text_to_speech", ["image", "audio"], "speech"));
    assert.ok(!yes("voice", "text_to_speech", ["other"], "speech"));
    assert.deepEqual([episodeSlotOf("clip", "talking"), episodeSlotOf("clip", "broll"), episodeSlotOf("clip", "textcard"), episodeSlotOf("voice", "broll")], ["talking_clip", "off_screen_clip", "off_screen_clip", "voice"]);
    assert.equal(EPISODE_SLOT_RULES.length, 9);
  });
});

describe("an episode's slots take only what the app makes for them (A60, point 1)", () => {
  test("a video upscale of another beat's clip is refused at propose and submit for a talking and a b-roll clip, and at approval from its job record", async () => {
    const s = await spareKey();
    await s.finishOthers();
    const jonahClip = approvedId(s.piece().shots[1].clip);
    for (const beatIndex of [1, 3]) {
      const target = { kind: "shot", contentId: s.content.id, beatIndex, slot: "clip" };
      const input = { projectId: s.project.id, capability: "video_upscale", recipeId: UPSCALE, prompt: "Upscale it.", referenceAssetIds: [jonahClip], count: 1, target, aspectRatio: "9:16" };
      const sentence = (beatIndex === 1 ? talkingClip : brollClip)(beatIndex, "a video upscale from a video");
      assert.equal(await s.refused("propose_candidates", input), sentence);
      const card = await s.ok<GenerationProposal>("propose_candidates", { ...input, target: { kind: "loose" } });
      const jobs = s.store.jobs.listByProject(s.project.id).length;
      assert.equal(await s.refused("submit_proposal", { proposal: { ...card, target }, wait: true, confirmUnquoted: true }), sentence);
      assert.equal(await s.refused("rerender_proposal", { proposal: { ...card, target }, recipeId: UPSCALE }), sentence);
      assert.equal(s.store.jobs.listByProject(s.project.id).length, jobs, "nothing ran");
    }
    // One made loose and put in the candidate list (a late arrival) is refused at approval.
    const upscaled = await loose(s, { capability: "video_upscale", recipeId: UPSCALE, referenceAssetIds: [jonahClip], aspectRatio: "9:16" });
    for (const [beatIndex, slotWords] of [[1, "a talking clip is made from images (image to video, or first and last frames), or from the beat's approved read"], [3, "a b-roll clip is made from images (image to video, or first and last frames)"]] as const) {
      candidate(s, beatIndex, "clip", upscaled);
      assert.equal(
        await s.refused("approve", { kind: "clip", contentId: s.content.id, beatIndex, assetId: upscaled }),
        `Beat ${beatIndex}'s clip was made with a video upscale from a video, and ${slotWords}, so it cannot be approved. Make the clip from the beat's still (generate_clip with beatIndex ${beatIndex}).`,
      );
    }
    await s.approveRead(1, await s.read(1));
    await s.approveClip(1, await s.clip(1));
    assert.equal((await s.ok<{ export: { status: string } }>("assemble_ad", { contentId: s.content.id })).export.status, "completed", "the episode exports with its own clips");
  });

  test("other cards the app never makes for an episode: text to video and references to video clips, a still from a video model, a voice from a speech spec on another capability", async () => {
    const s = await spareKey();
    const still = approvedId(s.piece().shots[2].still);
    const target = (beatIndex: number, slot: string) => ({ kind: "shot", contentId: s.content.id, beatIndex, slot });
    assert.equal(
      await s.refused("propose_candidates", { projectId: s.project.id, capability: "text_to_video", prompt: "A key turns.", count: 1, target: target(3, "clip"), aspectRatio: "9:16", durationSeconds: 3 }),
      brollClip(3, "text to video"),
    );
    assert.equal(
      await s.refused("propose_candidates", { projectId: s.project.id, capability: "references_to_video", prompt: "A key turns.", referenceAssetIds: [still], count: 1, target: target(3, "clip"), aspectRatio: "9:16", durationSeconds: 3 }),
      brollClip(3, "references to video from images"),
    );
    assert.equal(
      await s.refused("propose_candidates", { projectId: s.project.id, capability: "image_to_video", recipeId: "mock-image-to-video", prompt: "A key turns.", referenceAssetIds: [still], count: 1, target: target(3, "still"), aspectRatio: "9:16", durationSeconds: 3 }),
      "This card cannot make beat 3's still in an episode: it makes it with image to video from images, and a still is made from text or images (text to image, or an image edit). Make the still from the beat (compose_still with beatIndex 3).",
    );
    // A read card edited to another capability on the way.
    const read = await s.ok<GenerationProposal>("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 1, recipeId: TTS });
    assert.equal(
      await s.refused("submit_proposal", { proposal: { ...read, capability: "speech_to_video", recipeId: "mock-speech-to-video" }, wait: true, confirmUnquoted: true }),
      "This card cannot make beat 1's read in an episode: it makes it with speech to video, and a voice is a read of the beat's line made from text, in the speaker's hosted voice with no recording, or cloned from exactly one voice sample. Make the read from the beat's line (generate_voice_over with beatIndex 1).",
    );
  });

  test("an asset with no job record cannot be approved into an episode's slot", async () => {
    const s = await spareKey();
    const id = randomUUID();
    const copied = s.store.assets.insert(
      AssetSchema.parse({ ...s.store.assets.getRequired(approvedId(s.piece().shots[2].still)), id, relativePath: `media/${id}.png`, provenance: { source: "upload", name: "door.png", originalSha256: "c".repeat(64) }, revision: 0 }),
    );
    candidate(s, 3, "still", copied.id);
    assert.equal(
      await s.refused("approve", { kind: "still", contentId: s.content.id, beatIndex: 3, assetId: copied.id }),
      "Beat 3's still has no record of how it was made (an upload or a copy), so it cannot be approved for an episode. Make the still from the beat (compose_still with beatIndex 3).",
    );
  });

  test("everything the app makes for an episode still goes in", async () => {
    const s = await spareKey((avery) => [{ type: "broll", purpose: "cliffhanger", spokenLine: "Whose door is it?", onScreenText: "", visual: "The key turning slowly in an unmarked lock.", setting: "apartment hallway", productVisible: false, durationSeconds: 3, speakerId: avery }]);
    const still3 = approvedId(s.piece().shots[2].still);
    const target = (beatIndex: number, slot: string) => ({ kind: "shot", contentId: s.content.id, beatIndex, slot });
    // Stills: compose_still, refine_still, regenerate_with, and a free card from text or images.
    const refined = (await s.submit(await s.ok("refine_still", { assetId: still3, instruction: "Warmer hallway light." })))[0];
    await s.submit(await s.ok("regenerate_with", { assetId: refined, projectId: s.project.id, recipeId: "mock-image-edit" }));
    await s.ok("approve", { kind: "still", contentId: s.content.id, beatIndex: 3, assetId: refined });
    const free = (await s.submit(await s.ok("propose_candidates", { projectId: s.project.id, capability: "text_to_image", recipeId: "mock-text-to-image", prompt: "An unmarked door in a hallway.", count: 1, target: target(3, "still"), aspectRatio: "9:16" })))[0];
    await s.ok("approve", { kind: "still", contentId: s.content.id, beatIndex: 3, assetId: free });
    // Reads and voice-overs, and regenerate_with on a read.
    const read1 = await s.read(1);
    await s.approveRead(1, read1);
    await s.submit(await s.ok("regenerate_with", { assetId: read1, projectId: s.project.id, recipeId: TTS }));
    await s.approveRead(3, await s.read(3));
    // Clips: from the read, from the still, first and last, the model's own voice, and free cards from images.
    await s.approveClip(1, await s.clip(1));
    await s.approveClip(2, await s.clip(2, "mock-image-to-video"));
    await s.approveClip(3, await s.clip(3));
    const lastAssetId = approvedId(s.piece().shots[0].still);
    await s.approveClip(3, (await s.submit(await s.ok("generate_clip", { contentId: s.content.id, beatIndex: 3, mode: "first_last", lastAssetId })))[0]);
    for (const beatIndex of [2, 3]) {
      const still = approvedId(s.piece().shots[beatIndex - 1].still);
      const card = await s.ok<GenerationProposal>("propose_candidates", { projectId: s.project.id, capability: "image_to_video", recipeId: "mock-image-to-video", prompt: "A slow push in.", referenceAssetIds: [still], count: 1, target: target(beatIndex, "clip"), aspectRatio: "9:16", durationSeconds: 3 });
      const rerendered = await s.ok<GenerationProposal>("rerender_proposal", { proposal: card, recipeId: "mock-image-to-video" });
      await s.approveClip(beatIndex, (await s.submit(rerendered))[0]);
    }
    assert.equal((await s.ok<{ export: { status: string } }>("assemble_ad", { contentId: s.content.id })).export.status, "completed");
  });
});

describe("stale beat cards at submit (A60, point 2)", () => {
  test("a read card for a beat that lost its line is refused at submit, with nothing spent", async () => {
    const s = await spareKey();
    const card = await s.ok<GenerationProposal>("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 1, recipeId: TTS });
    const script = s.store.scripts.getRequired(s.script.id);
    const beats = script.beats.map(({ index, ...beat }) => (index === 1 ? { ...beat, type: "broll", spokenLine: "", onScreenText: "A key.", inFrame: undefined, speakerId: undefined } : beat));
    await s.ok("save_script", { projectId: s.project.id, scriptId: script.id, baseVersion: script.version, title: script.title, beats });
    const jobs = s.store.jobs.listByProject(s.project.id).length;
    assert.equal(
      await s.refused("submit_proposal", { proposal: card, wait: true, confirmUnquoted: true }),
      // A61: beat 1 is b-roll now, so its line would be a voice-over.
      "This voice-over card for beat 1 was made for a line beat 1 no longer has. Add a line to beat 1 in the script, then propose the voice-over again (generate_voice_over with beatIndex 1); nothing was spent on this card.",
    );
    assert.equal(s.store.jobs.listByProject(s.project.id).length, jobs, "nothing ran");
  });

  test("a clip card for a beat that changed type, or whose still is no longer approved, is refused at submit, with nothing spent", async () => {
    const s = await spareKey();
    // Avery's talking beat in the model's own voice, then beat 1 becomes b-roll with the same line.
    const typed = await s.ok<GenerationProposal>("generate_clip", { contentId: s.content.id, beatIndex: 1, recipeId: "mock-image-to-video" });
    const stillCard = await s.ok<GenerationProposal>("generate_clip", { contentId: s.content.id, beatIndex: 3 });
    const script = s.store.scripts.getRequired(s.script.id);
    const beats = script.beats.map(({ index, ...beat }) => (index === 1 ? { ...beat, type: "broll", inFrame: undefined } : beat));
    await s.ok("save_script", { projectId: s.project.id, scriptId: script.id, baseVersion: script.version, title: script.title, beats });
    const jobs = s.store.jobs.listByProject(s.project.id).length;
    assert.equal(
      await s.refused("submit_proposal", { proposal: typed, wait: true, confirmUnquoted: true }),
      "This clip card for beat 1 was made for a talking beat, and beat 1 is now b-roll. Propose the clip again (generate_clip with beatIndex 1); nothing was spent on this card.",
    );
    // Beat 3 gets another still approved: a card made from the old one no longer starts from beat 3's still.
    const [newStill] = await s.submit(await s.ok("compose_still", { contentId: s.content.id, beatIndex: 3, count: 1 }));
    await s.ok("approve", { kind: "still", contentId: s.content.id, beatIndex: 3, assetId: newStill });
    const before = s.store.jobs.listByProject(s.project.id).length;
    assert.equal(
      await s.refused("submit_proposal", { proposal: stillCard, wait: true, confirmUnquoted: true }),
      "This clip card for beat 3 was made from a still that is not beat 3's approved still now. Propose the clip again from the approved still (generate_clip with beatIndex 3); nothing was spent on this card.",
    );
    assert.equal(s.store.jobs.listByProject(s.project.id).length, before, "nothing ran");
    assert.ok(jobs <= before);
  });
});

describe("a series takes a character's voice sample only from a clip of a beat that character speaks (A60, point 3)", () => {
  test("Jonah's clip is refused for Avery, Avery's own is taken, a b-roll clip is refused", async () => {
    const s = await spareKey();
    await s.setVoice(s.avery, null);
    await s.finishOthers();
    const jonahClip = approvedId(s.piece().shots[1].clip);
    const brollClip3 = approvedId(s.piece().shots[2].clip);
    assert.equal(
      await s.refused("extract_voice_sample", { projectId: s.project.id, characterId: s.avery, clipAssetId: jonahClip }),
      "This clip is beat 2's of episode 1, which Jonah Pike speaks, so its sound is Jonah Pike's voice, not Avery Lane's. Choose a clip of a beat Avery Lane speaks (extract_voice_sample with that clip as clipAssetId).",
    );
    assert.equal(
      await s.refused("extract_voice_sample", { projectId: s.project.id, characterId: s.avery, clipAssetId: brollClip3 }),
      "This clip is beat 3's of episode 1, which is b-roll, so its sound is not anyone's voice. Choose a clip of a beat Avery Lane speaks (extract_voice_sample with that clip as clipAssetId).",
    );
    const own = await s.clip(1, "mock-image-to-video");
    await s.approveClip(1, own);
    const taken = await s.ok<{ sample: { assetId: string } }>("extract_voice_sample", { projectId: s.project.id, characterId: s.avery, clipAssetId: own });
    assert.ok(taken.sample.assetId);
    // A clip that is in no episode's beat cannot say whose voice it is.
    const stray = await loose(s, { capability: "image_to_video", recipeId: "mock-image-to-video", referenceAssetIds: [approvedId(s.piece().shots[0].still)], aspectRatio: "9:16", durationSeconds: 3, prompt: "Avery talks." });
    assert.equal(
      await s.refused("extract_voice_sample", { projectId: s.project.id, characterId: s.avery, clipAssetId: stray }),
      "This clip is not a clip of any episode's beat, so whose voice it carries cannot be told. Choose a clip of a beat Avery Lane speaks (extract_voice_sample with that clip as clipAssetId).",
    );
  });
});

describe("Ads, Videos, Shorts, and Social Posts are unchanged (A60)", () => {
  test("an Ad's, a Video's, and a Short's clip slot take a video upscale card; an Ad's voice sample comes from any clip", async () => {
    const h = harness();
    const ad = seedProject(h.store, h.now);
    const video = startProject(h.tools, { name: "Ridgeline video", appId: "video-studio" }).project;
    for (const project of [ad, video]) {
      const character = await castCharacter(h, project.id, averyBible(), "Oatmeal knit sweater and jeans", null);
      const beats = [
        { type: "talking", purpose: "hook", spokenLine: "It was still cold at five.", onScreenText: "", visual: "Avery holds the bottle up.", setting: "a kitchen", productVisible: true, durationSeconds: 4 },
        { type: "broll", purpose: "proof", spokenLine: "", onScreenText: "Twelve hours", visual: "The Ridgeline bottle on a trail rock.", setting: "a trail", productVisible: true, durationSeconds: 3 },
      ];
      const { script } = await h.ok<{ script: { id: string } }>("save_script", { projectId: project.id, title: "Cold all day", beats });
      const content = await h.ok<ContentPiece>("plan_shots", { projectId: project.id, scriptId: script.id });
      const pieces = [content];
      for (const beatIndex of [1, 2]) {
        const [stillId] = await h.submit(await h.ok("compose_still", { contentId: content.id, beatIndex, count: 1 }));
        await h.ok("approve", { kind: "still", contentId: content.id, beatIndex, assetId: stillId });
      }
      if (project === video) pieces.push((await h.ok<{ content: ContentPiece }>("derive_short", { projectId: project.id, sourceContentId: content.id, title: "Cold", picks: [{ beatIndex: 1, path: "regenerate" }, { beatIndex: 2, path: "regenerate" }] })).content);
      for (const piece of pieces) {
        for (const beatIndex of [1, 2]) {
          if (piece !== content) {
            const [stillId] = await h.submit(await h.ok("compose_still", { contentId: piece.id, beatIndex, count: 1 }));
            await h.ok("approve", { kind: "still", contentId: piece.id, beatIndex, assetId: stillId });
          }
          const [clipId] = await h.submit(await h.ok("generate_clip", { contentId: piece.id, beatIndex }));
          await h.ok("approve", { kind: "clip", contentId: piece.id, beatIndex, assetId: clipId });
        }
        const source = approvedId(h.store.content.getRequired(piece.id).shots[0].clip);
        const card = await h.ok<GenerationProposal>("propose_candidates", { projectId: project.id, capability: "video_upscale", recipeId: UPSCALE, prompt: "Upscale it.", referenceAssetIds: [source], count: 1, target: { kind: "shot", contentId: piece.id, beatIndex: 2, slot: "clip" }, aspectRatio: piece.format });
        const [up] = await h.submit(card);
        await h.ok("approve", { kind: "clip", contentId: piece.id, beatIndex: 2, assetId: up });
      }
      // The b-roll beat's clip becomes the character's voice sample, as before.
      const broll = approvedId(h.store.content.getRequired(content.id).shots[1].clip);
      await h.ok("extract_voice_sample", { projectId: project.id, characterId: character, clipAssetId: broll });
    }
  });

  test("a Social Post's still is proposed, made, and approved as before", async () => {
    const h = harness();
    const { project } = startProject(h.tools, { name: "Cup holder post", appId: SOCIAL_POST_APP.id });
    const { post } = await h.ok<{ post: PluginPiece }>(SOCIAL_POST_TOOLS.saveCopy, { projectId: project.id, copy: { caption: "It fits my cup holder.", hashtags: ["#commute"], callToAction: "Link in bio.", visual: "The bottle in a car cup holder." } });
    const card = await h.ok<GenerationProposal>(SOCIAL_POST_TOOLS.proposeStill, { contentId: post.id, aspectRatio: "4:5", recipeId: "mock-text-to-image", count: 1 });
    const [still] = await h.submit(card);
    await h.ok("approve", { kind: "slot", contentId: post.id, slot: "4:5", assetId: still });
  });
});
