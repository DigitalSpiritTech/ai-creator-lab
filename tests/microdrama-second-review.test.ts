/**
 * A58: the fixes from the second independent review of the Microdrama branch, through the real tools
 * and store on mock recipes. An episode's sound is its character's approved voice whichever tool made
 * the card: a clip driven by audio follows the beat's approved read, and a voice slot takes only a
 * read of that beat's line in its reader's voice (the judge); free cards into those slots are refused
 * when proposed and when submitted (the door). One character's approved sound is in one voice: a read
 * cloned from the sample is out of date once a hosted voice is set, except a clone made as a stand-in
 * for a hosted voice that cannot run here. Delete everywhere drops a read from its slot. The episode
 * list counts what is out of date. The Library keeps assets to their owner. Avery Lane (Sarah) and
 * Jonah Pike (Adrian) in "The Spare Key".
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ContentPiece, ExportRecord } from "@creator-lab/core/domain/content";
import type { GenerationProposal } from "@creator-lab/core/domain/job";
import type { CharacterItem } from "@creator-lab/core/domain/library";
import { startProject } from "@/server/tools/project";
import { averyBible, generateAssets, seedProject } from "./support/domain-fixtures";
import { ADRIAN, SARAH, TTS, castCharacter, harness, spareKey } from "./support/spare-key";

type Spare = Awaited<ReturnType<typeof spareKey>>;
const hallway = { onScreenText: "", setting: "apartment hallway", productVisible: false };
const brollByAvery = (avery: string) => [{ ...hallway, type: "broll", purpose: "cliffhanger", spokenLine: "Whose door is it?", visual: "The key turning slowly in an unmarked lock.", durationSeconds: 3, speakerId: avery }];

const approvedId = (slot: { state: string; assetId?: string }) => (slot.state === "approved" ? slot.assetId! : "");
const sha = (s: Spare, id: string) => s.store.assets.getRequired(id).sha256;
type Slot = ContentPiece["shots"][number]["voice"];
/** Writes one beat's slot directly, as a card made before these checks (or a forged one) left it. */
function force(s: Spare, beatIndex: number, slot: "clip" | "voice", value: Slot): void {
  const content = s.piece();
  s.store.content.update({ ...content, revision: content.revision + 1, shots: content.shots.map((shot) => (shot.beatIndex === beatIndex ? { ...shot, [slot]: value } : shot)) });
}

/** A card the way a client could forge it: built for a loose target, then aimed at an episode slot. */
async function forged(s: Spare, capability: string, recipeId: string, referenceAssetIds: string[], target: unknown, extra: Record<string, unknown> = {}): Promise<GenerationProposal> {
  const loose = await s.ok<GenerationProposal>("propose_candidates", { projectId: s.project.id, capability, recipeId, prompt: "Whose door is it?", referenceAssetIds, count: 1, ...extra });
  return { ...loose, target } as GenerationProposal;
}

describe("an episode's sound whichever tool made the card (A58, major 1 and 2)", () => {
  test("the door: propose_candidates and submit_proposal refuse a speech to video card into a talking beat's clip and a text to speech card into a voice slot", async () => {
    const s = await spareKey(brollByAvery);
    await s.approveRead(1, await s.read(1));
    const still = approvedId(s.piece().shots[0].still);
    const jonahRead = await s.read(2);
    const clipTarget = { kind: "shot", contentId: s.content.id, beatIndex: 1, slot: "clip" };
    const clipDoor = "A talking clip for beat 1 of an episode is made only from the beat's approved read. Use generate_clip with beatIndex 1 instead.";
    assert.equal(
      await s.refused("propose_candidates", { projectId: s.project.id, capability: "speech_to_video", recipeId: "mock-speech-to-video", prompt: "Avery Lane talks by her mailbox.", referenceAssetIds: [still, jonahRead], count: 1, target: clipTarget, aspectRatio: "9:16", durationSeconds: 3 }),
      clipDoor,
    );
    const forgedClip = await forged(s, "speech_to_video", "mock-speech-to-video", [still, jonahRead], clipTarget, { aspectRatio: "9:16", durationSeconds: 3 });
    const jobsBefore = s.store.jobs.listByProject(s.project.id).length;
    assert.equal(await s.refused("submit_proposal", { proposal: forgedClip, wait: true, confirmUnquoted: true }), clipDoor);
    assert.equal(await s.refused("rerender_proposal", { proposal: forgedClip, recipeId: "mock-speech-to-video" }), clipDoor, "the card's recipe selector");
    const voiceDoor = (n: number) => `A voice for beat ${n} of an episode is made only from its line in its speaker's voice. Use generate_voice_over with beatIndex ${n} instead.`;
    for (const beatIndex of [1, 3]) {
      const target = { kind: "shot", contentId: s.content.id, beatIndex, slot: "voice" };
      assert.equal(await s.refused("propose_candidates", { projectId: s.project.id, capability: "text_to_speech", recipeId: TTS, prompt: "Whose door is it?", count: 1, target, slots: { voiceId: ADRIAN.id } }), voiceDoor(beatIndex));
      const card = await forged(s, "text_to_speech", TTS, [], target, { slots: { voiceId: ADRIAN.id } });
      assert.equal(await s.refused("submit_proposal", { proposal: card, wait: true, confirmUnquoted: true }), voiceDoor(beatIndex));
      assert.equal(await s.refused("rerender_proposal", { proposal: card, recipeId: TTS }), voiceDoor(beatIndex));
      // A read card for the beat with its voice swapped on the way: what runs is judged, not what the spec says.
      const real = await s.ok<GenerationProposal>("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex, recipeId: TTS });
      assert.match(await s.refused("submit_proposal", { proposal: { ...real, slots: { ...real.slots, voiceId: ADRIAN.id } }, wait: true, confirmUnquoted: true }), new RegExp(`^This (read|voice-over) card for beat ${beatIndex} was made in Adrian, and Avery Lane's voice is now Sarah\\.`));
    }
    // A read card's words edited on the card: the read would say other words than the line it is judged by.
    const read1 = await s.ok<GenerationProposal>("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 1, recipeId: TTS });
    assert.equal(
      await s.refused("submit_proposal", { proposal: { ...read1, prompt: "This key is mine.", promptEdited: true }, wait: true, confirmUnquoted: true }),
      "A read of beat 1 says its line as the script has it, so its card's words cannot be edited. Change the line in the script (save_script), then propose the read again (generate_voice_over with beatIndex 1); nothing was spent on this card.",
    );
    assert.equal(s.store.jobs.listByProject(s.project.id).length, jobsBefore, "nothing ran");
    // The same words with other spacing are the line.
    assert.equal((await s.submit({ ...read1, prompt: "  This key  is not mine. ", promptEdited: true })).length, 1);
    // The tools made for these slots still pass the door, and a clip in the model's own voice does too.
    await s.approveClip(1, await s.clip(1));
    await s.approveRead(3, await s.read(3));
    const own = await s.ok<GenerationProposal>("propose_candidates", { projectId: s.project.id, capability: "image_to_video", recipeId: "mock-image-to-video", prompt: "Avery Lane by her mailbox.", referenceAssetIds: [still], count: 1, target: clipTarget, aspectRatio: "9:16", durationSeconds: 3 });
    assert.equal(own.capability, "image_to_video");
    // regenerate_with on a read keeps its spec: still a read of the line, so it passes.
    const r = s.piece().shots[0].voice;
    assert.equal((await s.ok<GenerationProposal>("regenerate_with", { assetId: approvedId(r), projectId: s.project.id, recipeId: TTS })).spec?.kind, "speech");
  });

  test("the judge: a clip driven by another beat's read, or by audio that is no read, is flagged, refused at approval, and the export refuses it", async () => {
    const s = await spareKey();
    await s.finishOthers();
    const r1 = await s.read(1);
    await s.approveRead(1, r1);
    const jonahRead = approvedId(s.piece().shots[1].voice);
    const still = approvedId(s.piece().shots[0].still);
    // Made as an older or forged card would have: a clip job on beat 1 driven by Jonah's read.
    const made = await generateAssets(s.store, s.now, { projectId: s.project.id, kind: "video", target: { kind: "shot", contentId: s.content.id, beatIndex: 1, slot: "clip" }, inputs: [{ role: "image1", assetId: still, sha256: sha(s, still) }, { role: "image2", assetId: jonahRead, sha256: sha(s, jonahRead) }] });
    const foreign = made.assetIds[0];
    assert.equal(
      await s.refused("regenerate_with", { assetId: foreign, projectId: s.project.id, recipeId: "mock-image-to-video" }),
      "A talking clip for beat 1 of an episode is made only from the beat's approved read. Use generate_clip with beatIndex 1 instead.",
    );
    const sentence = `Beat 1's clip was made from beat 2's read (${jonahRead}), not from a read of beat 1's line, so its sound is not beat 1's approved read. Make the clip again from the approved read (generate_clip with beatIndex 1).`;
    let [beat] = await s.beatVoices();
    const candidate = beat.clip.candidates.find((entry) => entry.assetId === foreign)!;
    assert.deepEqual([candidate.fromRead, candidate.readAssetId, candidate.readMatches, candidate.problem], [true, jonahRead, false, sentence]);
    assert.equal(await s.refused("approve", { kind: "clip", contentId: s.content.id, beatIndex: 1, assetId: foreign }), sentence);
    // Audio that is no read at all (an Ad's or a loose generation's audio).
    const loose = await generateAssets(s.store, s.now, { projectId: s.project.id, kind: "audio" });
    const noRead = (await generateAssets(s.store, s.now, { projectId: s.project.id, kind: "video", target: { kind: "shot", contentId: s.content.id, beatIndex: 1, slot: "clip" }, inputs: [{ role: "voice", assetId: loose.assetIds[0], sha256: sha(s, loose.assetIds[0]) }] })).assetIds[0];
    assert.equal(await s.refused("approve", { kind: "clip", contentId: s.content.id, beatIndex: 1, assetId: noRead }), `Beat 1's clip was made from audio (${loose.assetIds[0]}) that is not a read of beat 1's line, so its sound is not beat 1's approved read. Make the clip again from the approved read (generate_clip with beatIndex 1).`);
    // An approved one from before this check (the slot written directly) is flagged and refused at export.
    force(s, 1, "clip", { state: "approved", candidateIds: [foreign], assetId: foreign, approvedAt: s.now() });
    [beat] = await s.beatVoices();
    assert.deepEqual([beat.clip.fromRead, beat.clip.readAssetId, beat.clip.problem], [true, jonahRead, sentence]);
    assert.equal(await s.refused("assemble_ad", { contentId: s.content.id }), `The episode cannot be exported yet. ${sentence}`);
    const episodes = (await s.ok<{ episodes: { clipsApproved: number; clipsOutOfDate: number; voiceOversOutOfDate: number }[] }>("get_project_state", { projectId: s.project.id })).episodes;
    assert.deepEqual([episodes[0].clipsApproved, episodes[0].clipsOutOfDate, episodes[0].voiceOversOutOfDate], [3, 1, 0], "the list counts the flagged clip (minor m2)");
    // The model's own voice on purpose stays unjudged.
    const ownVoice = await s.clip(1, "mock-image-to-video");
    await s.approveClip(1, ownVoice);
    [beat] = await s.beatVoices();
    assert.deepEqual([beat.clip.fromRead, beat.clip.problem], [false, null]);
    assert.equal((await s.ok<{ export: ExportRecord }>("assemble_ad", { contentId: s.content.id })).export.status, "completed");
  });

  test("the judge: a voice slot takes only a read of the beat's line in its reader's voice; anything else is refused and never matches", async () => {
    const s = await spareKey(brollByAvery);
    await s.finishOthers();
    const loose = (beatIndex: number) => generateAssets(s.store, s.now, { projectId: s.project.id, kind: "audio", target: { kind: "shot", contentId: s.content.id, beatIndex, slot: "voice" } });
    const [vo] = (await loose(3)).assetIds;
    const notRead = "This audio is not a read of beat 3's line. Make one with generate_voice_over and beatIndex 3.";
    const entry = (await s.summary()).voiceOvers![0];
    assert.deepEqual([entry.candidates[0].matches, entry.candidates[0].problem], [false, notRead]);
    assert.equal(await s.refused("approve", { kind: "voice", contentId: s.content.id, beatIndex: 3, assetId: vo }), notRead);
    // Another beat's read is not this beat's voice-over.
    const jonahRead = approvedId(s.piece().shots[1].voice);
    force(s, 3, "voice", { state: "open", candidateIds: [vo, jonahRead], selectedId: null });
    assert.equal(await s.refused("approve", { kind: "voice", contentId: s.content.id, beatIndex: 3, assetId: jonahRead }), "This audio is beat 2's voice-over, not beat 3's. Make one with generate_voice_over and beatIndex 3.");
    // Approved before this check: flagged, and the export refuses it.
    force(s, 3, "voice", { state: "approved", candidateIds: [vo], assetId: vo, approvedAt: s.now() });
    const flagged = (await s.summary()).voiceOvers![0];
    assert.deepEqual([flagged.state, flagged.problem], ["stale", notRead]);
    assert.equal(await s.refused("assemble_ad", { contentId: s.content.id }), `The episode cannot be exported yet. ${notRead}`);
    const episodes = (await s.ok<{ episodes: { voiceOversOutOfDate: number }[] }>("get_project_state", { projectId: s.project.id })).episodes;
    assert.equal(episodes[0].voiceOversOutOfDate, 1);
  });
});

describe("one character's sound is in one voice (A58, minor m5)", () => {
  /**
   * Beats 1 and 3 Avery's talking lines, beat 2 Jonah's, beat 4 a b-roll line Avery reads off screen.
   * Avery starts with no voice: a clip in the model's own voice gives her sample, and beat 1's read is
   * cloned from it and approved, with its clip.
   */
  async function clonedAvery() {
    const s = await spareKey((avery) => [
      { ...hallway, type: "talking", purpose: "conflict", spokenLine: "I kept it anyway.", visual: "Avery pockets the key.", durationSeconds: 3, inFrame: [avery], speakerId: avery },
      { ...hallway, type: "broll", purpose: "cliffhanger", spokenLine: "Whose door is it?", visual: "The key turning slowly in an unmarked lock.", durationSeconds: 3, speakerId: avery },
    ]);
    await s.setVoice(s.avery, null);
    await s.approveClip(1, await s.clip(1, "mock-image-to-video"));
    await s.ok("extract_voice_sample", { projectId: s.project.id, characterId: s.avery });
    const sample = (s.store.library.getRequired(s.avery) as CharacterItem).bible.references.voiceAssetId!;
    const r1 = await s.read(1);
    await s.approveRead(1, r1);
    await s.approveClip(1, await s.clip(1));
    return { s, sample, r1 };
  }

  test("a read cloned from the sample is out of date once a hosted voice is set: in the view, at submit, and at export", async () => {
    const { s, sample } = await clonedAvery();
    assert.deepEqual((await s.beatVoices())[0].read.voiceMadeIn, { kind: "sample", assetId: sample });
    const card = await s.ok<GenerationProposal>("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 3, recipeId: TTS });
    assert.deepEqual((card.spec as { voice?: unknown }).voice, { kind: "sample", assetId: sample }, "no hosted voice: a plain clone");
    await s.setVoice(s.avery, SARAH);
    const [beat] = await s.beatVoices();
    const changed = "Beat 1's read was cloned from Avery Lane's voice sample, and Avery Lane's voice is now Sarah, so the read no longer matches Avery Lane's voice. Make a new read of beat 1 (generate_voice_over with beatIndex 1) and approve it.";
    assert.deepEqual([beat.read.state, beat.read.problem], ["stale", changed]);
    assert.equal(beat.clip.problem, `Beat 1's clip was made from a read that no longer matches the beat. ${changed} Then make the clip again from the new read (generate_clip with beatIndex 1).`);
    assert.equal(await s.refused("submit_proposal", { proposal: card, wait: true, confirmUnquoted: true }), "This read card for beat 3 was made in a clone of Avery Lane's voice sample, and Avery Lane's voice is now Sarah. Propose the read again (generate_voice_over with beatIndex 3); nothing was spent on this card.");
    assert.equal(await s.refused("assemble_ad", { contentId: s.content.id }), `The episode cannot be exported yet. ${beat.clip.problem}`);
    // Cleared again, the sample is her voice again.
    await s.setVoice(s.avery, null);
    assert.equal((await s.beatVoices())[0].read.problem, null);
  });

  test("a stand-in: with a hosted voice that cannot run here, a read clones the sample in its place and matches, earlier hosted reads still match, and a new hosted voice makes all of them out of date", async () => {
    const { s, sample } = await clonedAvery();
    await s.setVoice(s.avery, SARAH);
    // Beat 1 again in Sarah (the mock reads a hosted voice when it is named).
    await s.approveRead(1, await s.read(1));
    await s.approveClip(1, await s.clip(1));
    // No recipe named and no Comfy key here: Fish cannot run, so the read and the voice-over clone the sample in Sarah's place.
    const standsInFor = { kind: "sample", assetId: sample, standsInFor: { provider: SARAH.provider, id: SARAH.id, label: "Sarah" } };
    for (const beatIndex of [3, 4]) {
      const card = await s.ok<GenerationProposal>("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex });
      assert.deepEqual((card.spec as { voice?: unknown }).voice, standsInFor, `beat ${beatIndex}`);
      await s.approveRead(beatIndex, (await s.submit(card))[0]);
    }
    let views = await s.beatVoices();
    let avery = views.filter((view) => view.speaker?.characterId === s.avery);
    assert.deepEqual(avery.map((view) => [view.beatIndex, view.read.state, view.read.problem]), [[1, "approved", null], [3, "approved", null]], "neither out of date: the hosted read without a key, nor the stand-in the moment it is made");
    assert.deepEqual([(await s.summary()).voiceOvers![0].state, (await s.summary()).voiceOvers![0].problem], ["approved", null]);
    await s.setVoice(s.avery, ADRIAN);
    views = await s.beatVoices();
    avery = views.filter((view) => view.speaker?.characterId === s.avery);
    assert.deepEqual(avery.map((view) => view.read.problem), [
      "Beat 1's read is in Sarah, and Avery Lane's voice is now Adrian, so the read no longer matches Avery Lane's voice. Make a new read of beat 1 (generate_voice_over with beatIndex 1) and approve it.",
      "Beat 3's read was cloned from Avery Lane's voice sample in place of Sarah, and Avery Lane's voice is now Adrian, so the read no longer matches Avery Lane's voice. Make a new read of beat 3 (generate_voice_over with beatIndex 3) and approve it.",
    ]);
    assert.equal((await s.summary()).voiceOvers![0].problem, "Beat 4's voice-over was cloned from Avery Lane's voice sample in place of Sarah, and Avery Lane's voice is now Adrian, so the voice-over no longer matches Avery Lane's voice. Make the voice-over again (generate_voice_over with beatIndex 4) and approve it.");
    // With the hosted voice cleared, the sample is her voice, and the stand-ins match again.
    await s.setVoice(s.avery, null);
    views = await s.beatVoices();
    assert.equal(views.find((view) => view.beatIndex === 3)!.read.problem, null);
    assert.equal((await s.summary()).voiceOvers![0].problem, null);
  });

  test("once the hosted voice can run here, a new read is in it, the stand-ins made without it still match, and the model's own voice stays unjudged", async () => {
    const { s, sample } = await clonedAvery();
    await s.setVoice(s.avery, SARAH);
    const standIn = await s.ok<GenerationProposal>("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 3 });
    assert.deepEqual((standIn.spec as { voice?: unknown }).voice, { kind: "sample", assetId: sample, standsInFor: { provider: SARAH.provider, id: SARAH.id, label: "Sarah" } });
    await s.approveRead(3, (await s.submit(standIn))[0]);
    // The Settings default now reads hosted voices here (the mock stands in for Fish with a key).
    s.store.workspace.update({ defaultRecipes: { text_to_speech: TTS } }, s.now());
    const hosted = await s.ok<GenerationProposal>("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 1 });
    assert.deepEqual((hosted.spec as { voice?: unknown }).voice, { kind: "hosted", provider: SARAH.provider, id: SARAH.id, label: "Sarah" });
    const beat3 = (await s.beatVoices()).find((view) => view.beatIndex === 3)!;
    assert.deepEqual([beat3.voice.source, beat3.read.state, beat3.read.problem], ["hosted", "approved", null]);
    const own = await s.clip(3, "mock-image-to-video");
    await s.approveClip(3, own);
    const after = (await s.beatVoices()).find((view) => view.beatIndex === 3)!;
    assert.deepEqual([after.clip.fromRead, after.clip.problem], [false, null]);
  });
});

describe("delete everywhere and the approved read (A58, minor m1)", () => {
  test("the read leaves its slot and is named broken; the clip made from it stands on the read's record; a new read approved flags it", async () => {
    const s = await spareKey();
    await s.finishOthers();
    const r1 = await s.read(1);
    await s.approveRead(1, r1);
    const c1 = await s.clip(1);
    await s.approveClip(1, c1);
    await s.ok("delete_asset_everywhere", { assetId: r1, confirm: true, force: true });
    const shot = s.piece().shots[0];
    assert.equal(shot.voice.state, "empty");
    assert.deepEqual(shot.brokenAssetIds, [r1]);
    let [beat] = await s.beatVoices();
    assert.deepEqual([beat.read.state, beat.read.deletedAssetId], ["none", r1]);
    assert.deepEqual([beat.clip.state, beat.clip.fromRead, beat.clip.readAssetId, beat.clip.problem], ["approved", true, r1, null]);
    assert.equal((await s.ok<{ export: ExportRecord }>("assemble_ad", { contentId: s.content.id })).export.status, "completed");
    const r2 = await s.read(1);
    await s.approveRead(1, r2);
    [beat] = await s.beatVoices();
    assert.equal(beat.read.deletedAssetId, null);
    assert.equal(beat.clip.problem, `Beat 1's clip was made from another read (${r1}), not from beat 1's approved read (${r2}), so its sound is not the approved read. Make the clip again from the approved read (generate_clip with beatIndex 1), or approve that other read again (restore it first if it was archived).`);
  });

  test("an approved voice-over deleted everywhere leaves the slot too", async () => {
    const s = await spareKey(brollByAvery);
    const vo = await s.read(3);
    await s.approveRead(3, vo);
    await s.ok("delete_asset_everywhere", { assetId: vo, confirm: true, force: true });
    const shot = s.piece().shots[2];
    assert.deepEqual([shot.voice.state, shot.brokenAssetIds], ["empty", [vo]]);
    assert.equal((await s.summary()).voiceOvers![0].state, "none");
  });
});

describe("an Ad's, a Video's, and a Short's propose_candidates are unchanged (A58)", () => {
  test("a text to speech card into a voice slot and a speech to video card into a clip slot still build outside an episode", async () => {
    const h = harness();
    const ad = seedProject(h.store, h.now);
    const video = startProject(h.tools, { name: "Ridgeline video", appId: "video-studio" }).project;
    for (const project of [ad, video]) {
      await castCharacter(h, project.id, averyBible(), "Oatmeal knit sweater and jeans", SARAH);
      const beats = [{ type: "talking", purpose: "hook", spokenLine: "It was still cold at five.", onScreenText: "", visual: "Avery holds the bottle up.", setting: "a kitchen", productVisible: false, durationSeconds: 4 }];
      const { script } = await h.ok<{ script: { id: string } }>("save_script", { projectId: project.id, title: "Cold all day", beats });
      const content = await h.ok<ContentPiece>("plan_shots", { projectId: project.id, scriptId: script.id });
      const pieces = [content];
      if (project === video) {
        const [stillId] = await h.submit(await h.ok("compose_still", { contentId: content.id, beatIndex: 1, count: 1 }));
        await h.ok("approve", { kind: "still", contentId: content.id, beatIndex: 1, assetId: stillId });
        pieces.push((await h.ok<{ content: ContentPiece }>("derive_short", { projectId: project.id, sourceContentId: content.id, title: "Cold", picks: [{ beatIndex: 1, path: "regenerate" }] })).content);
      }
      for (const piece of pieces) {
        const voice = await h.ok<GenerationProposal>("propose_candidates", { projectId: project.id, capability: "text_to_speech", recipeId: TTS, prompt: "It was still cold at five.", count: 1, target: { kind: "shot", contentId: piece.id, beatIndex: 1, slot: "voice" }, slots: { voiceId: ADRIAN.id } });
        assert.equal(voice.capability, "text_to_speech", piece.type);
        const [audio] = await h.submit(voice);
        const [stillId] = await h.submit(await h.ok("compose_still", { contentId: piece.id, beatIndex: 1, count: 1 }));
        await h.ok("approve", { kind: "still", contentId: piece.id, beatIndex: 1, assetId: stillId });
        const clip = await h.ok<GenerationProposal>("propose_candidates", { projectId: project.id, capability: "speech_to_video", recipeId: "mock-speech-to-video", prompt: "Avery talks.", referenceAssetIds: [stillId, audio], count: 1, target: { kind: "shot", contentId: piece.id, beatIndex: 1, slot: "clip" }, aspectRatio: piece.format, durationSeconds: 3 });
        const [clipId] = await h.submit(clip);
        await h.ok("approve", { kind: "voice", contentId: piece.id, beatIndex: 1, assetId: audio });
        await h.ok("approve", { kind: "clip", contentId: piece.id, beatIndex: 1, assetId: clipId });
      }
    }
  });
});

describe("the Library keeps assets to their owner (A36, reopened)", () => {
  test("select_reference, create_set, and save_product refuse another owner's asset as not found, and take the caller's own", async () => {
    const h = harness("team-a");
    const b = { ...h.tools, ownerId: "team-b" };
    const { project } = startProject(h.tools, { name: "The Spare Key", appId: "microdrama" });
    const theirs = (await generateAssets(h.store, h.now, { projectId: project.id })).assetIds[0];
    assert.equal(h.store.assets.getRequired(theirs).ownerId, "team-a");
    const { project: own } = startProject(b, { name: "Ridgeline", appId: "microdrama" });
    const mine = (await generateAssets(h.store, h.now, { projectId: own.id })).assetIds[0];
    assert.equal(h.store.assets.getRequired(mine).ownerId, "team-b");
    const { character } = await h.ok<{ character: CharacterItem }>("save_character_bible", { bible: averyBible() }, b);
    const notFound = "This asset could not be found.";
    assert.equal(await h.refused("select_reference", { characterId: character.id, slot: "face", assetId: theirs }, b), notFound);
    assert.equal(await h.refused("create_set", { projectId: own.id, set: { name: "Hallway", notes: "", imageAssetIds: [mine, theirs] } }, b), notFound);
    assert.equal(await h.refused("save_product", { projectId: own.id, product: { name: "Ridgeline bottle", appearance: "Matte green steel bottle with a bamboo cap.", imageAssetIds: [theirs] } }, b), notFound);
    assert.equal((h.store.library.getRequired(character.id) as CharacterItem).bible.references.faceAssetId, null);
    // The caller's own asset is taken, and the other owner's records are unchanged.
    await h.ok("select_reference", { characterId: character.id, slot: "face", assetId: mine, archiveSiblings: false }, b);
    await h.ok("create_set", { projectId: own.id, set: { name: "Hallway", notes: "", imageAssetIds: [mine] } }, b);
    await h.ok("save_product", { projectId: own.id, product: { name: "Ridgeline bottle", appearance: "Matte green steel bottle with a bamboo cap.", imageAssetIds: [mine] } }, b);
    assert.equal(h.store.assets.getRequired(theirs).state.state, "active");
  });
});
