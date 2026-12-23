/**
 * A61: the fourth independent review of the Microdrama branch, its minor server points. The export
 * runs the list over every approved still, clip, and voice from its job record, so a slot written
 * past `approve` is refused there (and a clip, a read, or a voice-over the list does not take shows
 * its problem in the view's existing fields). An archived speaker is named from its record. A read in
 * a hosted voice takes no audio, and a cloned read exactly one. Ads, Videos, Shorts, and Social Posts
 * are unchanged. Avery Lane (Sarah) and Jonah Pike (Adrian) in "The Spare Key".
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { SOCIAL_POST_APP, SOCIAL_POST_TOOLS } from "@creator-lab/content-social-post";
import { AssetSchema } from "@creator-lab/core/domain/asset";
import { type ContentPiece, addCandidates } from "@creator-lab/core/domain/content";
import { episodeSlotAccepts } from "@creator-lab/core/domain/episode-slots";
import { type GenerationProposal, type JobInput, advanceJob, createJob } from "@creator-lab/core/domain/job";
import { commitJobOutputs } from "@/server/media/commit";
import type { CharacterItem } from "@creator-lab/core/domain/library";
import type { PluginPiece } from "@creator-lab/core/domain/piece";
import { startProject } from "@/server/tools/project";
import { averyBible, generateAssets, seedProject } from "./support/domain-fixtures";
import { SARAH, TTS, castCharacter, harness, spareKey } from "./support/spare-key";

type Spare = Awaited<ReturnType<typeof spareKey>>;
const approvedId = (slot: { state: string; assetId?: string }) => (slot.state === "approved" ? slot.assetId! : "");
const hallway = { onScreenText: "", setting: "apartment hallway", productVisible: false };
/** Beat 4: b-roll with a line Avery reads as a voice-over. */
const withVoiceOver = (avery: string) => [
  { ...hallway, type: "broll", purpose: "conflict", spokenLine: "", onScreenText: "Whose door?", visual: "The key turning slowly in an unmarked lock.", durationSeconds: 3 },
  { ...hallway, type: "broll", purpose: "cliffhanger", spokenLine: "Whose door is it?", visual: "The hallway, empty.", durationSeconds: 3, speakerId: avery },
];

/** Writes an asset into a beat's slot as approved, past `approve` (an older data folder, or any store write). */
function plantApproved(s: Spare, beatIndex: number, slot: "still" | "clip" | "voice", assetId: string): void {
  const content = s.piece();
  const shots = content.shots.map((shot) => (shot.beatIndex === beatIndex ? { ...shot, [slot]: { state: "approved" as const, candidateIds: [assetId], assetId, approvedAt: s.now() } } : shot));
  s.store.content.update({ ...content, shots, revision: content.revision + 1 } as ContentPiece);
}

/** Puts an existing asset into a beat's candidate list. */
function candidate(s: Spare, beatIndex: number, slot: "still" | "clip" | "voice", assetId: string): void {
  const content = s.piece();
  s.store.content.update({ ...addCandidates(content, beatIndex, slot, [assetId], s.now()), revision: content.revision + 1 });
}

/**
 * Runs an asset's job again with its inputs changed and commits the result as a new candidate: a job
 * record as an older door would have let it through (a completed job's request stays as it ran).
 */
async function rerunWith(s: Spare, assetId: string, change: (inputs: JobInput[]) => { role: string; assetId: string }[]): Promise<string> {
  const asset = s.store.assets.getRequired(assetId);
  const original = s.store.jobs.getRequired(asset.provenance.source === "generated" ? asset.provenance.jobId : "");
  const inputs = change(original.request.inputs).map((input) => ({ role: input.role, assetId: input.assetId, sha256: s.store.assets.getRequired(input.assetId).sha256 }));
  let job = s.store.jobs.add(createJob({ id: randomUUID(), requestId: randomUUID(), projectId: original.projectId, ownerId: original.ownerId, request: { ...original.request, inputs } }, s.now())).job;
  for (const status of ["submitting", "running", "retrieving"] as const) {
    const next = advanceJob(job, { status, providerRef: "mock-ref" }, s.now());
    assert.ok(s.store.jobs.transition(job, next));
    job = next;
  }
  const output = { bytes: new TextEncoder().encode(`audio-${job.id}`), mime: "audio/flac" as const, kind: "audio" as const, width: 0, height: 0, audio: { durationSeconds: 3.2, codec: "flac" } };
  return (await commitJobOutputs(s.store, job, [output], { now: s.now(), newId: randomUUID })).assets[0].id;
}

/** A copy of an asset with no job record, as an upload. */
function uploadCopy(s: Spare, assetId: string, extension: string): string {
  const id = randomUUID();
  return s.store.assets.insert(AssetSchema.parse({ ...s.store.assets.getRequired(assetId), id, relativePath: `media/${id}.${extension}`, provenance: { source: "upload", name: `door.${extension}`, originalSha256: "d".repeat(64) }, revision: 0 })).id;
}

type Flags = { episodes: { clipsOutOfDate: number; voiceOversOutOfDate: number }[] };
const outOfDate = async (s: Spare) => {
  const { clipsOutOfDate, voiceOversOutOfDate } = (await s.ok<Flags>("get_project_state", { projectId: s.project.id })).episodes[0];
  return { clipsOutOfDate, voiceOversOutOfDate };
};

/** Every beat of the default three ready, so the export turns on what is planted. */
async function ready(): Promise<Spare> {
  const s = await spareKey();
  await s.finishOthers();
  await s.approveRead(1, await s.read(1));
  await s.approveClip(1, await s.clip(1));
  return s;
}

async function upscaleOf(s: Spare, clipId: string): Promise<string> {
  const card = await s.ok<GenerationProposal>("propose_candidates", { projectId: s.project.id, capability: "video_upscale", recipeId: "mock-video-upscale", prompt: "Upscale it.", referenceAssetIds: [clipId], count: 1, target: { kind: "loose" }, aspectRatio: "9:16" });
  return (await s.submit(card))[0];
}

const exported = async (s: Spare) => (await s.ok<{ export: { status: string } }>("assemble_ad", { contentId: s.content.id })).export.status;
const BROLL_RULE = "a b-roll clip is made from images (image to video, or first and last frames)";
const TALKING_RULE = "a talking clip is made from images (image to video, or first and last frames), or from the beat's approved read";

describe("the export runs the list over every approved slot (A61, point 1)", () => {
  test("an upscale of Jonah's clip written in as the b-roll clip: counted out of date and refused at export", async () => {
    const s = await ready();
    assert.equal(await exported(s), "completed", "the episode exports with its own clips");
    plantApproved(s, 3, "clip", await upscaleOf(s, approvedId(s.piece().shots[1].clip)));
    assert.deepEqual(await outOfDate(s), { clipsOutOfDate: 1, voiceOversOutOfDate: 0 });
    assert.equal(
      await s.refused("assemble_ad", { contentId: s.content.id }),
      `The episode cannot be exported yet. Beat 3's clip was made with a video upscale from a video, and ${BROLL_RULE}, so the episode cannot use it. Make the clip from the beat's still (generate_clip with beatIndex 3).`,
    );
  });

  test("the same upscale written in as Avery's talking clip: its problem in beatVoices[].clip.problem, counted, and refused at export", async () => {
    const s = await ready();
    plantApproved(s, 1, "clip", await upscaleOf(s, approvedId(s.piece().shots[1].clip)));
    const problem = `Beat 1's clip was made with a video upscale from a video, and ${TALKING_RULE}, so the episode cannot use it. Make the clip from the beat's still (generate_clip with beatIndex 1).`;
    assert.equal((await s.beatVoices())[0].clip.problem, problem);
    assert.deepEqual(await outOfDate(s), { clipsOutOfDate: 1, voiceOversOutOfDate: 0 });
    assert.equal(await s.refused("assemble_ad", { contentId: s.content.id }), `The episode cannot be exported yet. ${problem}`);
  });

  test("an upload written in as a clip or a still: no record of how it was made, refused at export (a still at the export only)", async () => {
    const s = await ready();
    const shots = s.piece().shots;
    plantApproved(s, 3, "clip", uploadCopy(s, approvedId(shots[1].clip), "mp4"));
    assert.equal(
      await s.refused("assemble_ad", { contentId: s.content.id }),
      "The episode cannot be exported yet. Beat 3's clip has no record of how it was made (an upload or a copy), so the episode cannot use it. Make the clip from the beat's still (generate_clip with beatIndex 3).",
    );
    plantApproved(s, 3, "clip", approvedId(shots[2].clip));
    plantApproved(s, 3, "still", uploadCopy(s, approvedId(shots[2].still), "png"));
    assert.deepEqual(await outOfDate(s), { clipsOutOfDate: 0, voiceOversOutOfDate: 0 }, "a still has no count");
    assert.equal(
      await s.refused("assemble_ad", { contentId: s.content.id }),
      "The episode cannot be exported yet. Beat 3's still has no record of how it was made (an upload or a copy), so the episode cannot use it. Make the still from the beat (compose_still with beatIndex 3).",
    );
  });
});

describe("an archived speaker is named from its record (A61, point 2)", () => {
  test("extract_voice_sample names Jonah, archived, not his id", async () => {
    const s = await spareKey();
    await s.finishOthers();
    const jonahClip = approvedId(s.piece().shots[1].clip);
    await s.ok("archive_library_item", { itemId: s.jonah });
    assert.equal(
      await s.refused("extract_voice_sample", { projectId: s.project.id, characterId: s.avery, clipAssetId: jonahClip }),
      "This clip is beat 2's of episode 1, which Jonah Pike speaks, so its sound is Jonah Pike's voice, not Avery Lane's. Choose a clip of a beat Avery Lane speaks (extract_voice_sample with that clip as clipAssetId).",
    );
  });
});

describe("a hosted read takes no audio, a cloned read exactly one (A61, point 3)", () => {
  const HOSTED_WITH_AUDIO = (n: number, noun: string) =>
    `This card cannot make beat ${n}'s ${noun} in an episode: it makes it with text to speech in a hosted voice from audio, and a voice is a read of the beat's line made from text, in the speaker's hosted voice with no recording, or cloned from exactly one voice sample. Make the ${noun} from the beat's line (generate_voice_over with beatIndex ${n}).`;

  test("the list, pure", () => {
    const voice = (inputs: "audio"[], hostedVoice?: boolean) => episodeSlotAccepts("voice", { capability: "text_to_speech", specKind: "speech", inputs, ...(hostedVoice === undefined ? {} : { hostedVoice }) });
    assert.deepEqual([voice([], true), voice(["audio"], true), voice([]), voice(["audio"]), voice(["audio", "audio"])], [true, false, false, true, false]);
  });

  test("a hosted read card with Jonah's read added as a voice reference is refused at submit, and one made loose is refused at approval and at export", async () => {
    const s = await spareKey(withVoiceOver);
    await s.finishOthers();
    const jonahRead = approvedId(s.piece().shots[1].voice);
    const card = await s.ok<GenerationProposal>("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 1, recipeId: TTS });
    const jobs = s.store.jobs.listByProject(s.project.id).length;
    assert.equal(await s.refused("submit_proposal", { proposal: { ...card, id: randomUUID(), references: [{ role: "voice", assetId: jonahRead }] }, wait: true, confirmUnquoted: true }), HOSTED_WITH_AUDIO(1, "read"));
    assert.equal(s.store.jobs.listByProject(s.project.id).length, jobs, "nothing ran");
    // Beat 4's voice-over card, made loose with the extra recording, then put in the slot.
    const vo = await s.ok<GenerationProposal>("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 4, recipeId: TTS });
    assert.equal(await s.refused("submit_proposal", { proposal: { ...vo, id: randomUUID(), references: [{ role: "voice", assetId: jonahRead }] }, wait: true, confirmUnquoted: true }), HOSTED_WITH_AUDIO(4, "voice-over"));
    // What the old door let through: the same job with the recording added (a job record from before A61).
    const made = await rerunWith(s, (await s.submit(vo))[0], (inputs) => [...inputs, { role: "voice", assetId: jonahRead }]);
    candidate(s, 4, "voice", made);
    const why = (end: string) => `Beat 4's voice-over was made with text to speech in a hosted voice from audio, and a voice is a read of the beat's line made from text, in the speaker's hosted voice with no recording, or cloned from exactly one voice sample, ${end} Make the voice-over from the beat's line (generate_voice_over with beatIndex 4).`;
    assert.equal(await s.refused("approve", { kind: "voice", contentId: s.content.id, beatIndex: 4, assetId: made }), why("so it cannot be approved."));
    // Written in past approve: the view's voiceOvers[].problem, the count, and the export.
    await s.approveRead(1, await s.read(1));
    await s.approveClip(1, await s.clip(1));
    await s.approveClip(4, await s.clip(4));
    plantApproved(s, 4, "voice", made);
    const view = (await s.summary()).voiceOvers!.find((entry) => entry.beatIndex === 4)!;
    assert.deepEqual([view.state, view.problem], ["stale", why("so the episode cannot use it.")]);
    assert.deepEqual(await outOfDate(s), { clipsOutOfDate: 0, voiceOversOutOfDate: 1 });
    assert.equal(await s.refused("assemble_ad", { contentId: s.content.id }), `The episode cannot be exported yet. ${why("so the episode cannot use it.")}`);
  });

  test("a cloned read: no sample is refused by the list, and another character's recording in place of the sample by the voice rule, at submit and at approval", async () => {
    // Beat 3: Avery talks again. Avery's voice is her sample, from her own clip of beat 1.
    const s = await spareKey((avery) => [{ ...hallway, type: "talking", purpose: "conflict", spokenLine: "I kept it anyway.", visual: "Avery pockets the key.", durationSeconds: 3, inFrame: [avery], speakerId: avery }]);
    await s.approveRead(2, await s.read(2));
    await s.setVoice(s.avery, null);
    await s.approveClip(1, await s.clip(1, "mock-image-to-video"));
    await s.ok("extract_voice_sample", { projectId: s.project.id, characterId: s.avery });
    const sample = (s.store.library.getRequired(s.avery) as CharacterItem).bible.references.voiceAssetId!;
    const jonahRead = approvedId(s.piece().shots[1].voice);
    const card = await s.ok<GenerationProposal>("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 3 });
    assert.deepEqual(card.references, [{ role: "voice", assetId: sample }]);
    assert.equal(
      await s.refused("submit_proposal", { proposal: { ...card, id: randomUUID(), references: [] }, wait: true, confirmUnquoted: true }),
      "This card cannot make beat 3's read in an episode: it makes it with text to speech, and a voice is a read of the beat's line made from text, in the speaker's hosted voice with no recording, or cloned from exactly one voice sample. Make the read from the beat's line (generate_voice_over with beatIndex 3).",
    );
    // Jonah's read in place of her sample: the card says her sample, the job would clone his read.
    const swapped = { ...card, id: randomUUID(), references: [{ role: "voice", assetId: jonahRead }] };
    assert.equal(
      await s.refused("submit_proposal", { proposal: swapped, wait: true, confirmUnquoted: true }),
      "This read card for beat 3 was made in Avery Lane's earlier voice sample, and Avery Lane's voice is now a clone of Avery Lane's current voice sample. Propose the read again (generate_voice_over with beatIndex 3); nothing was spent on this card.",
    );
    // A job record that cloned his read anyway, at approval: judged from the job's one audio input.
    const made = await s.read(3);
    const swappedJob = await rerunWith(s, made, (inputs) => inputs.map((input) => (input.role === "voice" ? { ...input, assetId: jonahRead } : input)));
    candidate(s, 3, "voice", swappedJob);
    assert.equal(
      await s.refused("approve", { kind: "voice", contentId: s.content.id, beatIndex: 3, assetId: swappedJob }),
      "Beat 3's read was cloned from an earlier voice sample of Avery Lane's, and Avery Lane's voice sample has changed since, so the read no longer matches Avery Lane's voice. Make a new read of beat 3 (generate_voice_over with beatIndex 3) and approve it.",
    );
    // Her own sample goes in.
    await s.approveRead(3, made);
  });
});

describe("Ads, Videos, Shorts, and Social Posts are unchanged (A61, point 5)", () => {
  test("an Ad, a Video, and a Short: an upload approved as a still, an upscale as a clip, and a hosted voice-over card with a recording added are taken, and each exports", async () => {
    const h = harness();
    const ad = seedProject(h.store, h.now);
    const video = startProject(h.tools, { name: "Ridgeline video", appId: "video-studio" }).project;
    for (const project of [ad, video]) {
      const character = await castCharacter(h, project.id, averyBible(), "Oatmeal knit sweater and jeans", null);
      const beats = [
        { type: "talking", purpose: "hook", spokenLine: "It was still cold at five.", onScreenText: "", visual: "Avery holds the bottle up.", setting: "a kitchen", productVisible: true, durationSeconds: 4 },
        { type: "broll", purpose: "proof", spokenLine: "Twelve hours on the trail.", onScreenText: "Twelve hours", visual: "The Ridgeline bottle on a trail rock.", setting: "a trail", productVisible: true, durationSeconds: 3 },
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
        // An upload approved as beat 2's still, and an upscale of beat 1's clip as beat 2's clip.
        const shots = h.store.content.getRequired(piece.id).shots;
        const stillCopy = randomUUID();
        h.store.assets.insert(AssetSchema.parse({ ...h.store.assets.getRequired(approvedId(shots[1].still)), id: stillCopy, relativePath: `media/${stillCopy}.png`, provenance: { source: "upload", name: "bottle.png", originalSha256: "e".repeat(64) }, revision: 0 }));
        const withCopy = h.store.content.getRequired(piece.id);
        h.store.content.update({ ...addCandidates(withCopy, 2, "still", [stillCopy], h.now()), revision: withCopy.revision + 1 });
        await h.ok("approve", { kind: "still", contentId: piece.id, beatIndex: 2, assetId: stillCopy });
        const [up] = await h.submit(await h.ok<GenerationProposal>("propose_candidates", { projectId: project.id, capability: "video_upscale", recipeId: "mock-video-upscale", prompt: "Upscale it.", referenceAssetIds: [approvedId(shots[0].clip)], count: 1, target: { kind: "shot", contentId: piece.id, beatIndex: 2, slot: "clip" }, aspectRatio: piece.format }));
        await h.ok("approve", { kind: "clip", contentId: piece.id, beatIndex: 2, assetId: up });
        assert.equal((await h.ok<{ export: { status: string } }>("assemble_ad", { contentId: piece.id })).export.status, "completed", `${piece.type} exports`);
      }
      // A hosted voice-over card for the b-roll line with a recording added goes through, as before.
      await h.ok("set_character_voice", { characterId: character, voice: SARAH });
      const card = await h.ok<GenerationProposal>("generate_voice_over", { projectId: project.id, contentId: content.id, beatIndex: 2, recipeId: TTS });
      const audio = (await generateAssets(h.store, h.now, { projectId: project.id, target: { kind: "loose" }, kind: "audio" })).assetIds[0];
      const [vo] = await h.submit({ ...card, id: randomUUID(), references: [{ role: "voice", assetId: audio }] });
      await h.ok("approve", { kind: "voice", contentId: content.id, beatIndex: 2, assetId: vo });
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
