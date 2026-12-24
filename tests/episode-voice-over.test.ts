/**
 * A55: an episode's off-screen voice-over follows its reader's voice, as a talking beat's read does
 * since A53. A b-roll or text-card beat with a line is read (`generate_voice_over` with the beat, slot
 * `voice`) in its speaker's voice, or in the project's first character's when it names none; the
 * voice-over records the voice and the reader it was made for. A changed or cleared voice, or another
 * reader, makes it out of date: in the view (`voiceOvers`, beside `beatVoices`), at approval, at
 * submit for a card made before, and at export. An Ad's, a Video's, and a Short's voice-overs are
 * not judged this way. Real tools, a temporary store, mock recipes; Avery Lane (Sarah) and Jonah
 * Pike (Adrian) in "The Spare Key".
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ContentPiece, ExportRecord } from "@creator-lab/core/domain/content";
import type { GenerationProposal } from "@creator-lab/core/domain/job";
import type { CharacterItem } from "@creator-lab/core/domain/library";
import { createProject } from "@creator-lab/core/domain/project";
import { beatReadProblem, staleBeatCardMessage } from "@creator-lab/core/domain/read";
import { pluginView, projectAssistant } from "@/server/agent/plugin-stage";
import { startProject } from "@/server/tools/project";
import type { PieceSummary } from "@/server/tools/project";
import { averyBible } from "./support/domain-fixtures";
import { ADRIAN, SARAH, TTS, type BeatDraft, castCharacter, harness, spareKey } from "./support/spare-key";

const hallway = { onScreenText: "", setting: "apartment hallway", productVisible: false };

/** Beat 3, b-roll read off screen by Jonah; beat 4, a text card that names no speaker (Avery, linked first, reads it). */
const offScreen = (_avery: string, jonah: string): BeatDraft[] => [
  { ...hallway, type: "broll", purpose: "conflict", spokenLine: "Then whose door does it open?", visual: "The key turning slowly in an unmarked lock.", durationSeconds: 3, speakerId: jonah },
  { ...hallway, type: "textcard", purpose: "cliffhanger", spokenLine: "Nobody on this floor has one.", onScreenText: "Nobody has one.", visual: "White text on a dark hallway wall.", durationSeconds: 3 },
];

const again = (n: number) => `Make the voice-over again (generate_voice_over with beatIndex ${n}) and approve it.`;

describe("an episode's off-screen voice-over follows its reader's voice (A55)", () => {
  test("a named speaker's voice changed or cleared: out of date in the view, refused at approval and at submit, and the export refuses it", async () => {
    const s = await spareKey(offScreen);
    const card = await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 3, recipeId: TTS });
    assert.deepEqual(card.spec, { kind: "speech", line: "Then whose door does it open?", speakerId: s.jonah, voice: { kind: "hosted", ...ADRIAN } });
    const [v1] = await s.submit(card);
    await s.approveRead(3, v1);
    const beat4 = await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 4, recipeId: TTS });
    // A beat that names no speaker is read by the project's first character, and records it.
    assert.deepEqual(beat4.spec, { kind: "speech", line: "Nobody on this floor has one.", speakerId: s.avery, voice: { kind: "hosted", ...SARAH } });
    await s.approveRead(4, (await s.submit(beat4))[0]);

    let summary = await s.summary();
    assert.deepEqual(summary.beatVoices!.map((entry) => entry.beatIndex), [1, 2], "beatVoices keeps to talking beats");
    const [three, four] = summary.voiceOvers!;
    assert.deepEqual(
      { ...three, candidates: undefined },
      {
        beatIndex: 3,
        reader: { characterId: s.jonah, name: "Jonah Pike" },
        readerNamed: true,
        state: "approved",
        assetId: v1,
        candidateIds: [v1],
        voiceLabel: "Adrian",
        voiceMadeIn: { kind: "hosted", ...ADRIAN },
        problem: null,
        candidates: undefined,
      },
    );
    assert.deepEqual(three.candidates.map((entry) => [entry.assetId, entry.reader?.name, entry.voiceMadeIn?.kind, entry.matches, entry.problem]), [[v1, "Jonah Pike", "hosted", true, null]]);
    assert.deepEqual([four.beatIndex, four.reader?.name, four.readerNamed, four.state, four.voiceLabel], [4, "Avery Lane", false, "approved", "Sarah"]);
    // The talking read says the kind of voice it was made in too.
    await s.approveRead(1, await s.read(1));
    summary = await s.summary();
    assert.deepEqual(summary.beatVoices![0].read.voiceMadeIn, { kind: "hosted", ...SARAH });
    assert.deepEqual(summary.beatVoices![0].read.candidates[0].voiceMadeIn, { kind: "hosted", ...SARAH });

    // Everything else done, so the export turns on beat 3's voice-over.
    await s.approveClip(1, await s.clip(1));
    await s.approveRead(2, await s.read(2));
    await s.approveClip(2, await s.clip(2));
    await s.approveClip(3, await s.clip(3));
    await s.approveClip(4, await s.clip(4));
    const stale = await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 3, recipeId: TTS });

    await s.setVoice(s.jonah, SARAH);
    const changed = `Beat 3's voice-over is in Adrian, and Jonah Pike's voice is now Sarah, so the voice-over no longer matches Jonah Pike's voice. ${again(3)}`;
    summary = await s.summary();
    assert.deepEqual([summary.voiceOvers![0].state, summary.voiceOvers![0].problem], ["stale", changed]);
    assert.deepEqual([summary.voiceOvers![0].candidates[0].matches, summary.voiceOvers![0].candidates[0].problem], [false, changed]);
    assert.equal(summary.voiceOvers![1].problem, null, "Avery's voice-over is untouched");
    // The stage reads the same entries.
    const view = await pluginView(s.tools, s.project.id, projectAssistant(s.store, s.project.id)!.contentType);
    assert.deepEqual(view.voiceOvers![s.content.id], summary.voiceOvers);
    assert.deepEqual(view.beatVoices![s.content.id].map((entry) => entry.beatIndex), [1, 2]);
    assert.equal(await s.refused("approve", { kind: "voice", contentId: s.content.id, beatIndex: 3, assetId: v1 }), changed);
    assert.equal(await s.refused("submit_proposal", { proposal: stale, wait: true, confirmUnquoted: true }), "This voice-over card for beat 3 was made in Adrian, and Jonah Pike's voice is now Sarah. Propose the voice-over again (generate_voice_over with beatIndex 3); nothing was spent on this card.");
    // Jonah's talking beat 2 is out of date too (A53); made again in Sarah, the export turns on beat 3.
    await s.approveRead(2, await s.read(2));
    await s.approveClip(2, await s.clip(2));
    assert.equal(await s.refused("assemble_ad", { contentId: s.content.id }), `The episode cannot be exported yet. ${changed}`);

    await s.setVoice(s.jonah, null);
    assert.equal((await s.summary()).voiceOvers![0].problem, `Beat 3's voice-over is in Adrian, and Jonah Pike no longer has a hosted voice, so the voice-over no longer matches Jonah Pike's voice. ${again(3)}`);

    // The way out: the voice-over made again in the voice Jonah has now, and approved.
    await s.setVoice(s.jonah, SARAH);
    const [v2] = await s.submit(await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 3, recipeId: TTS }));
    await s.approveRead(3, v2);
    summary = await s.summary();
    assert.deepEqual([summary.voiceOvers![0].state, summary.voiceOvers![0].voiceLabel, summary.voiceOvers![0].problem], ["approved", "Sarah", null]);
    assert.equal((await s.ok<{ export: ExportRecord }>("assemble_ad", { contentId: s.content.id })).export.status, "completed");
  });

  test("a beat that names no speaker: another first character makes its voice-over out of date, and the first one back makes it match", async () => {
    const s = await spareKey(
      (_avery, jonah) => [
        { ...hallway, type: "talking", purpose: "hook", spokenLine: "Not mine either.", visual: "Jonah leans in his doorway across the hall.", durationSeconds: 3, inFrame: [jonah], speakerId: jonah },
        { ...hallway, type: "textcard", purpose: "cliffhanger", spokenLine: "Nobody on this floor has one.", onScreenText: "Nobody has one.", visual: "White text on a dark hallway wall.", durationSeconds: 3 },
      ],
      { only: true },
    );
    const [v1] = await s.submit(await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 2, recipeId: TTS }));
    await s.approveRead(2, v1);
    // Avery, linked first, is archived: Jonah is the project's first character now, and reads beat 2.
    await s.ok("archive_library_item", { itemId: s.avery });
    const moved = `Beat 2's voice-over is in Avery Lane's voice, and beat 2 names no speaker, so it is now read by Jonah Pike, the project's first character. ${again(2)}`;
    const entry = (await s.summary()).voiceOvers![0];
    assert.deepEqual([entry.reader?.name, entry.readerNamed, entry.state, entry.problem], ["Jonah Pike", false, "stale", moved]);
    assert.equal(await s.refused("approve", { kind: "voice", contentId: s.content.id, beatIndex: 2, assetId: v1 }), moved);
    await s.ok("archive_library_item", { itemId: s.avery, restore: true });
    assert.equal((await s.summary()).voiceOvers![0].problem, null);
  });

  test("a voice-over made for the old line cannot be approved once the line changed and the episode is planned again", async () => {
    const s = await spareKey(offScreen);
    const [v1] = await s.submit(await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 3, recipeId: TTS }));
    await s.approveRead(3, v1);
    const script = s.store.scripts.getRequired(s.script.id);
    const beats = script.beats.map(({ index, ...beat }) => (index === 3 ? { ...beat, spokenLine: "Then whose lock is it?" } : beat));
    await s.ok("save_script", { projectId: s.project.id, scriptId: script.id, baseVersion: script.version, title: script.title, beats });
    await s.ok("plan_shots", { projectId: s.project.id, scriptId: script.id, contentId: s.content.id });
    assert.equal(s.piece().shots[2].voice.state, "open", "the re-plan withdrew the approval");
    const changed = `Beat 3's voice-over says "Then whose door does it open?", and its line is now "Then whose lock is it?", so the voice-over no longer matches the script. ${again(3)}`;
    assert.equal((await s.summary()).voiceOvers![0].problem, changed);
    assert.equal(await s.refused("approve", { kind: "voice", contentId: s.content.id, beatIndex: 3, assetId: v1 }), changed);
  });

  test("a voice-over made before its voice was recorded is judged by the voice its job asked for", async () => {
    const s = await spareKey(offScreen);
    const card = await s.ok<GenerationProposal>("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 3, recipeId: TTS });
    assert.equal(card.spec?.kind, "speech");
    const legacy = { ...card, spec: { kind: "speech" as const, line: "Then whose door does it open?", speakerId: s.jonah } };
    const [v1] = await s.submit(legacy as GenerationProposal);
    await s.approveRead(3, v1);
    assert.deepEqual((await s.summary()).voiceOvers![0].voiceMadeIn, { kind: "hosted", ...ADRIAN });
    await s.setVoice(s.jonah, SARAH);
    assert.equal((await s.summary()).voiceOvers![0].state, "stale");
  });
});

describe("the voice-over rule, pure (A55)", () => {
  test("a cloned voice-over follows its reader's sample; a reader gone, or a card for another reader, says so in a voice-over's words", () => {
    const avery = "8e0e7c7a-7d0c-4a43-9b8a-2f6a3d1b5c01";
    const jonah = "8e0e7c7a-7d0c-4a43-9b8a-2f6a3d1b5c02";
    const sample = "8e0e7c7a-7d0c-4a43-9b8a-2f6a3d1b5c03";
    const nameOf = (id: string) => (id === avery ? "Avery Lane" : id === jonah ? "Jonah Pike" : id);
    const line = "Nobody on this floor has one.";
    const read = { beatIndex: 4, line, speakerId: avery, voice: { kind: "sample" as const, assetId: sample } };
    const beat = (speaker: { id: string; name: string; voice: { hosted: null; sampleAssetId: string | null } } | null, speakerNamed = false) => ({ index: 4, spokenLine: line, speaker, voiceOver: { speakerNamed } });
    assert.equal(beatReadProblem(read, beat({ id: avery, name: "Avery Lane", voice: { hosted: null, sampleAssetId: sample } }), nameOf), null);
    assert.equal(
      beatReadProblem(read, beat({ id: avery, name: "Avery Lane", voice: { hosted: null, sampleAssetId: "8e0e7c7a-7d0c-4a43-9b8a-2f6a3d1b5c04" } }), nameOf),
      `Beat 4's voice-over was cloned from an earlier voice sample of Avery Lane's, and Avery Lane's voice sample has changed since, so the voice-over no longer matches Avery Lane's voice. ${again(4)}`,
    );
    assert.equal(
      beatReadProblem(read, beat(null), nameOf),
      "Beat 4's voice-over is in Avery Lane's voice, and no character of the project reads beat 4 now. Link a character (link_library_item), then make the voice-over again (generate_voice_over with beatIndex 4) and approve it.",
    );
    assert.equal(
      staleBeatCardMessage("voice-over", { line, speakerId: avery }, beat({ id: jonah, name: "Jonah Pike", voice: { hosted: null, sampleAssetId: null } }), nameOf),
      "This voice-over card for beat 4 was made for Avery Lane, and beat 4 names no speaker, so it is now read by Jonah Pike, the project's first character. Propose the voice-over again (generate_voice_over with beatIndex 4); nothing was spent on this card.",
    );
    assert.equal(
      staleBeatCardMessage("voice-over", { line, speakerId: avery }, beat({ id: jonah, name: "Jonah Pike", voice: { hosted: null, sampleAssetId: null } }, true), nameOf),
      "This voice-over card for beat 4 was made for Avery Lane, and beat 4 is now spoken by Jonah Pike. Propose the voice-over again (generate_voice_over with beatIndex 4); nothing was spent on this card.",
    );
    // A talking beat's read keeps A53's words.
    const talking = { index: 1, spokenLine: line, speaker: { id: jonah, name: "Jonah Pike" } };
    assert.equal(beatReadProblem({ ...read, beatIndex: 1 }, talking, nameOf), "Beat 1's read is in Avery Lane's voice, and beat 1 is now spoken by Jonah Pike. Make a new read of beat 1 (generate_voice_over with beatIndex 1) and approve it.");
  });
});

describe("an Ad's, a Video's, and a Short's voice-overs are not judged this way (A55)", () => {
  test("a changed voice leaves them as they were, and their summaries have no voiceOvers", async () => {
    for (const appId of ["ugc-creator", "video-studio"] as const) {
      const h = harness();
      const project = appId === "ugc-creator" ? h.store.projects.create(createProject({ name: "Ridgeline launch", appId }, crypto.randomUUID(), h.now())) : startProject(h.tools, { name: "Ridgeline video", appId }).project;
      const avery = await castCharacter(h, project.id, averyBible(), "Oatmeal knit sweater and jeans", SARAH);
      const beats = [
        { type: "talking", purpose: "hook", spokenLine: "It was still cold at five.", onScreenText: "", visual: "Avery holds the bottle up.", setting: "a kitchen", productVisible: false, durationSeconds: 4 },
        { type: "broll", purpose: "proof", spokenLine: "And it fits the cup holder in my car.", onScreenText: "", visual: "The bottle in a cup holder.", setting: "a car", productVisible: false, durationSeconds: 4 },
      ];
      const { script } = await h.ok<{ script: { id: string } }>("save_script", { projectId: project.id, title: "Cold all day", beats });
      const video = await h.ok<ContentPiece>("plan_shots", { projectId: project.id, scriptId: script.id });
      const pieces: ContentPiece[] = [video];
      if (appId === "video-studio") {
        const [stillId] = await h.submit(await h.ok("compose_still", { contentId: video.id, beatIndex: 2, count: 1 }));
        await h.ok("approve", { kind: "still", contentId: video.id, beatIndex: 2, assetId: stillId });
        const derived = await h.ok<{ content: ContentPiece }>("derive_short", { projectId: project.id, sourceContentId: video.id, title: "Cup holder", picks: [{ beatIndex: 2, path: "regenerate" }] });
        pieces.push(derived.content);
      }
      for (const content of pieces) {
        const beatIndex = content.type === "short" ? 1 : 2;
        const card = await h.ok("generate_voice_over", { projectId: project.id, contentId: content.id, beatIndex, recipeId: TTS, count: 2 });
        assert.deepEqual(card.spec, { kind: "speech", line: "And it fits the cup holder in my car." }, `${content.type}: no speaker or voice on the spec`);
        const [first, second] = await h.submit(card);
        await h.ok("approve", { kind: "voice", contentId: content.id, beatIndex, assetId: first, archiveSiblings: false });
        await h.ok("set_character_voice", { characterId: avery, voice: content.type === "short" ? SARAH : ADRIAN });
        await h.ok("approve", { kind: "voice", contentId: content.id, beatIndex, assetId: second, archiveSiblings: false });
        const summary = (await h.ok<{ summaries: PieceSummary[] }>("get_project_state", { projectId: project.id })).summaries.find((entry) => entry.contentId === content.id)!;
        assert.equal(summary.voiceOvers, undefined, content.type);
        assert.equal(summary.beatVoices, undefined, content.type);
      }
      assert.ok((h.store.library.getRequired(avery) as CharacterItem).bible.references.providerVoice);
    }
  });
});
