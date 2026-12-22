/**
 * The drama director's stage and tool descriptions (C21), and proof that nothing changed for the
 * Ad's, the Video's, and the Social Post's assistants: their system prompts and tool offers match
 * fingerprints taken before C21 (on 36747f6), and a Social Post's state block carries none of the
 * series lines.
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { afterEach, describe, test } from "node:test";
import type { ContentPiece, Shot, Slot } from "@creator-lab/core/domain/content";
import type { PluginPiece } from "@creator-lab/core/domain/piece";
import type { Project } from "@creator-lab/core/domain/project";
import type { Beat, Script } from "@creator-lab/core/domain/script";
import type { AssistantBeatVoice, AssistantView } from "@creator-lab/core/registry";
import { MICRODRAMA_SYSTEM_PROMPT, READ_THEN_CLIP, type MicrodramaView, microdramaAssistant, microdramaStage } from "@creator-lab/content-microdrama/assistant";
import { MICRODRAMA_ASSISTANTS } from "@creator-lab/content-microdrama/server";
import { SOCIAL_POST_SYSTEM_PROMPT } from "@creator-lab/content-social-post/server";
import { CREATIVE_DIRECTOR_PROMPT, VIDEO_DIRECTOR_PROMPT, agentTools, systemPrompt } from "@/server/agent";
import { pluginState, projectAssistant } from "@/server/agent/plugin-stage";
import { agentToolsFor } from "@/server/tools";
import { startProject } from "@/server/tools/project";
import { clock, tempStore } from "./support/domain-fixtures";

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

const sha = (value: unknown) => createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex");

describe("the other assistants are unchanged", () => {
  test("the Ad's, the Video's, and the Social Post's prompts and tool offers match their fingerprints from before C21", () => {
    assert.deepEqual(
      {
        creativeDirector: sha(CREATIVE_DIRECTOR_PROMPT),
        videoDirector: sha(VIDEO_DIRECTOR_PROMPT),
        socialPost: sha(SOCIAL_POST_SYSTEM_PROMPT),
        systemAd: sha(systemPrompt("ad")),
        systemDefault: sha(systemPrompt(undefined)),
        systemVideo: sha(systemPrompt("video")),
        tools: sha(agentTools()),
        toolsAd: sha(agentTools("ad")),
        toolsVideo: sha(agentTools("video")),
        toolsSocialPost: sha(agentTools("social-post")),
      },
      {
        creativeDirector: "1d9cc175a57c17d110561c66cdd9800a6b1d9a114e38a432eb5ac07edef757d5",
        videoDirector: "c45d8868f35f13df6b214fe3129a1374c60f36f6c6992d28a7cbab6f656da39d",
        socialPost: "b25b4ee60f53d37186be5a12075f1fdf6473bd2f3cecdeb06354c87c8b2441ea",
        systemAd: "50c0fde192a418b7abdd951c6daa70e37da9724e7c5be9409bd79beaa2eb9f86",
        systemDefault: "50c0fde192a418b7abdd951c6daa70e37da9724e7c5be9409bd79beaa2eb9f86",
        systemVideo: "0938ff8fdc79e010b17ced8dd9036edf6048627d4348adcd1455c47132caa775",
        tools: "2045fb282676bdba8be0eedfc846e207854eaebd587146dc280aad443ecd9c63",
        toolsAd: "271f373f78f510c9adfc7fbdae00a4d578dc23b4659c6b84d725c4e3e3ca8e04",
        toolsVideo: "f8b556f8c81ef22d75809dcd0c0390b42c99f18774937c70d1cb50d75c40f1e2",
        toolsSocialPost: "5d3705ac111ba8a9181d647141d97ec2dd4abefda0c5b011ab7c38433703f051",
      },
    );
  });

  test("a Social Post's state block has no cast, Library, script, or export lines", () => {
    const { store, cleanup } = tempStore();
    cleanups.push(cleanup);
    const tools = { store, now: clock(), newId: randomUUID };
    const { project } = startProject(tools, { name: "Cup holder post", appId: "social-post" });
    const assistant = projectAssistant(store, project.id)!;
    assert.equal(assistant.assistant.systemPrompt, SOCIAL_POST_SYSTEM_PROMPT);
    const { lines } = pluginState(store, project.id, assistant);
    for (const prefix of ["Cast", "Library characters", "Scripts:", "Exports:", "Series"]) {
      assert.ok(!lines.some((line) => line.startsWith(prefix)), `no "${prefix}" line`);
    }
    const stage = assistant.assistant.stage({ project, pieces: store.pieces.listByProject(project.id, assistant.contentType.pieceType), linked: [] });
    assert.deepEqual(lines.slice(3), stage.state, "the generic three lines, then the Social Post's own");
  });
});

describe("the Microdrama assistant", () => {
  test("is registered through the plugin's seam with its own prompt", () => {
    assert.deepEqual(MICRODRAMA_ASSISTANTS, [microdramaAssistant]);
    assert.equal(microdramaAssistant.contentType, "episode");
    assert.equal(microdramaAssistant.systemPrompt, MICRODRAMA_SYSTEM_PROMPT);
    const { store, cleanup } = tempStore();
    cleanups.push(cleanup);
    const { project } = startProject({ store, now: clock(), newId: randomUUID }, { name: "The Spare Key", appId: "microdrama" });
    assert.equal(projectAssistant(store, project.id)?.assistant, microdramaAssistant);
  });

  test("the series' tool descriptions: the episode offer, the cast fields, the episode number, and the read-then-clip path", () => {
    const tools = agentTools("episode");
    assert.deepEqual(tools.map((tool) => tool.name), agentToolsFor("episode").map((tool) => tool.name));
    const describe = (name: string): string => tools.find((tool) => tool.name === name)!.description ?? "";
    assert.match(describe("save_script"), /inFrame: one or two linked characterIds, listed left to right as they stand in the frame/);
    assert.match(describe("save_script"), /speakerId/);
    assert.match(describe("save_script"), /A talking beat must name its speaker, and the speaker must be in its inFrame/);
    assert.match(describe("save_script"), /never link someone to get past it/);
    assert.match(describe("plan_shots"), /episodeNumber \(its number in the series outline\)/);
    assert.match(describe("microdrama_save_series"), /only linked characters, ids from the project state/);
    assert.match(describe("microdrama_add_episode"), /from episode 2 on it picks up the previous episode's cliffhanger/);
    assert.match(describe("link_library_item"), /Only a character the user asked for by name/);
    assert.match(describe("approve"), /Only for the candidate the user chose in this conversation/);
    assert.match(describe("assemble_ad"), /strategy component/);
    assert.ok(describe("generate_voice_over").startsWith(READ_THEN_CLIP.tools.generate_voice_over));
    assert.ok(describe("generate_clip").startsWith(READ_THEN_CLIP.tools.generate_clip));
    for (const tool of tools) assert.ok((tool.description ?? "").length <= 4000, `${tool.name}'s description is short enough`);
    // A tool the series does not describe in its own terms reads as everywhere else.
    const ad = agentTools("ad");
    for (const name of ["select_reference", "refine_still", "set_character_voice", "reset_shots"]) {
      assert.equal(describe(name), ad.find((tool) => tool.name === name)!.description, name);
    }
  });
});

describe("the drama director's stage", () => {
  const AVERY = "6f1c2a4e-1b2d-4c3e-8f4a-5b6c7d8e9f01";
  const JONAH = "7a2d3b5f-2c3e-4d4f-9a5b-6c7d8e9f0a12";
  const STRANGER = "8b3e4c6a-3d4f-4e5a-8b6c-7d8e9f0a1b23";
  const project = { id: "9c4f5d7b-4e5a-4f6b-9c7d-8e9f0a1b2c34", name: "The Spare Key" } as Project;
  const linked: AssistantView["linked"] = [
    { kind: "character", id: AVERY, name: "Avery Lane" },
    { kind: "character", id: JONAH, name: "Jonah Pike" },
  ];
  const series = (body: unknown): PluginPiece => ({ id: "0d5a6e8c-5f6b-4a7c-8d8e-9f0a1b2c3d45", title: "The Spare Key", revision: 2, body }) as PluginPiece;
  const SERIES = {
    logline: "A key that belongs to no one opens a door neither neighbor knew about.",
    premise: "Avery finds a key; Jonah says it is not his either.",
    cast: [
      { characterId: AVERY, role: "Avery, who finds the key" },
      { characterId: JONAH, role: "Jonah, who knows more" },
    ],
    episodes: [{ number: 1, title: "The key", hook: "Avery holds up a key.", cliffhanger: "The key turns in the lock." }],
  };
  const approved = (id: string): Slot => ({ state: "approved", candidateIds: [id], assetId: id, approvedAt: 1 });
  const open = (id: string): Slot => ({ state: "open", candidateIds: [id], selectedId: null });
  const empty: Slot = { state: "empty" };
  const beats = [
    { index: 1, type: "talking", purpose: "hook", spokenLine: "This key is not mine.", durationSeconds: 3, inFrame: [AVERY], speakerId: AVERY },
    { index: 2, type: "broll", purpose: "reveal", spokenLine: "", durationSeconds: 2, inFrame: [JONAH] },
    { index: 3, type: "broll", purpose: "cliffhanger", spokenLine: "It fits.", durationSeconds: 3, speakerId: AVERY },
  ] as Beat[];
  const episode = (slots: [Slot, Slot, Slot][]) => {
    const shots = slots.map(([still, clip, voice], index) => ({ id: `shot-${index + 1}`, beatIndex: index + 1, still, clip, voice }) as Shot);
    const content = { id: "1e6b7f9d-6a7c-4b8d-9e9f-0a1b2c3d4e56", title: "The key", episode: { number: 1 }, scriptId: "s", scriptVersion: 1, shots } as unknown as ContentPiece;
    return [{ content, script: { id: "s", beats } as unknown as Script }];
  };
  const stage = (view: Partial<MicrodramaView>) => microdramaStage({ project, pieces: [], linked, ...view });
  const A = "2f7c8a0e-7b8d-4c9e-8f0a-1b2c3d4e5f67";

  test("starts with the series; a series that names someone not linked asks before linking", () => {
    assert.equal(stage({}).stepId, "series");
    assert.match(stage({}).guidance, /The linked characters are Avery Lane \(characterId .*\), Jonah Pike \(characterId .*\); give each a role\./);
    const unlinked = stage({ documents: [series({ ...SERIES, cast: [...SERIES.cast, { characterId: STRANGER, role: "The landlord" }] })] });
    assert.equal(unlinked.stepId, "cast");
    assert.match(unlinked.guidance, /Ask the user whether to link it or take the role out; do neither on your own\./);
    assert.match(unlinked.state.join("\n"), /a character not linked to this project \(8b3e4c6a/);
    const unreadable = stage({ documents: [series({ logline: "only this" })] });
    assert.equal(unreadable.stepId, "series");
    assert.match(unreadable.guidance, /offer to restore its last good version/);
  });

  test("an episode goes still by still, then a read before each talking beat's clip, then the voice-overs", () => {
    const documents = [series(SERIES)];
    assert.equal(stage({ documents }).stepId, "script");
    const stills = stage({ documents, contents: episode([[open(A), empty, empty], [empty, empty, empty], [empty, empty, empty]]) });
    assert.equal(stills.stepId, "stills");
    assert.match(stills.guidance, new RegExp(`1 still candidate is waiting for the user on the Shots tab for beat 1: ${A}\\.`));
    const reads = stage({ documents, contents: episode([[approved(A), empty, empty], [approved(A), empty, empty], [approved(A), empty, empty]]) });
    assert.equal(reads.stepId, "voice");
    assert.equal(reads.guidance, READ_THEN_CLIP.propose(1, "Avery Lane", project.id, "1e6b7f9d-6a7c-4b8d-9e9f-0a1b2c3d4e56"));
    const clip = stage({ documents, contents: episode([[approved(A), empty, approved(A)], [approved(A), empty, empty], [approved(A), empty, empty]]) });
    assert.equal(clip.stepId, "clips");
    assert.match(clip.guidance, /generate_clip with contentId 1e6b7f9d-6a7c-4b8d-9e9f-0a1b2c3d4e56 and beatIndex 1, mode and durationSeconds left out/);
    assert.doesNotMatch(clip.guidance, /mode speech/);
    const silent = stage({ documents, contents: episode([[approved(A), approved(A), approved(A)], [approved(A), empty, empty], [approved(A), empty, empty]]) });
    assert.match(silent.guidance, /Propose the clip for beat 2 \(b-roll, no one speaks on camera\)/);
    const voiceOver = stage({ documents, contents: episode([[approved(A), approved(A), approved(A)], [approved(A), approved(A), empty], [approved(A), approved(A), empty]]) });
    assert.equal(voiceOver.stepId, "voice");
    assert.match(voiceOver.guidance, /Beat 3's line is a voice-over by Avery Lane, read off screen/);
    assert.match(voiceOver.guidance, /If the user would rather skip it, the export works without it/);
    const done = stage({ documents, contents: episode([[approved(A), approved(A), approved(A)], [approved(A), approved(A), empty], [approved(A), approved(A), approved(A)]]) });
    assert.equal(done.stepId, "next");
    assert.match(done.guidance, /a hook that picks up episode 1's cliffhanger \("The key turns in the lock\."\)/);
  });

  const CONTENT = "1e6b7f9d-6a7c-4b8d-9e9f-0a1b2c3d4e56";
  /** Beat 1's voice as A48's project view gives it, with the fields the stage reads. */
  const beatOne = (fields: { voice?: Partial<AssistantBeatVoice["voice"]>; read?: Partial<AssistantBeatVoice["read"]>; readSeconds?: number | null }): MicrodramaView["beatVoices"] => {
    const entry: AssistantBeatVoice = {
      beatIndex: 1,
      plannedSeconds: 3,
      speaker: { characterId: AVERY, name: "Avery Lane" },
      voice: { source: "hosted", hosted: { provider: "fish", id: "933563129e564b19a115bedd57b7406a", label: "Sarah" }, sampleAssetId: null, recipeId: "router-fish-s3-pro", recipeTitle: "Fish Audio S3 Pro", note: null, ...fields.voice },
      read: { state: "none", assetId: null, candidateIds: [], problem: null, voice: null, speaker: null, candidates: [], ...fields.read },
      readSeconds: fields.readSeconds ?? null,
      clip: { state: "empty", assetId: null, fromRead: false, readAssetId: null, readVoice: null, readSpeaker: null, candidates: [] },
    };
    return { [CONTENT]: [entry] };
  };

  test("a talking beat's next step follows its voice: the voice named, a stale read remade, a speaker with no voice offered one, the clip as long as the read", () => {
    const documents = [series(SERIES)];
    const stillsDone = episode([[approved(A), empty, empty], [approved(A), empty, empty], [approved(A), empty, empty]]);
    const hosted = stage({ documents, contents: stillsDone, beatVoices: beatOne({}) });
    assert.equal(hosted.stepId, "voice");
    assert.match(hosted.guidance, new RegExp(`Propose the read of its line in Avery Lane's voice \\(Sarah, Avery Lane's hosted voice\\): generate_voice_over with projectId ${project.id}, contentId ${CONTENT}, and beatIndex 1\\.`));
    assert.match(hosted.state.join("\n"), /1\. talking\/hook, 3 s, Avery Lane in frame, Avery Lane says "This key is not mine\." \| still approved, read empty \(voice Sarah, hosted\), clip empty/);
    const sample = stage({ documents, contents: stillsDone, beatVoices: beatOne({ voice: { source: "sample", hosted: null } }) });
    assert.match(sample.guidance, /in Avery Lane's voice \(cloned from Avery Lane's voice sample\)/);

    const none = stage({ documents, contents: stillsDone, beatVoices: beatOne({ voice: { source: "none", hosted: null } }) });
    assert.equal(none.stepId, "voice");
    assert.match(none.guidance, /Avery Lane, has no voice yet \(no hosted voice and no voice sample\)/);
    assert.match(none.guidance, new RegExp(`set_character_voice with characterId ${AVERY}`));
    assert.match(none.guidance, /Never make up a voice or an id\./);
    assert.match(none.guidance, /the video model's own voice, which can differ from beat to beat; say so\./);
    assert.match(none.state.join("\n"), /read empty \(no voice yet\)/);

    const staleRead = stage({ documents, contents: episode([[approved(A), empty, approved(A)], [approved(A), empty, empty], [approved(A), empty, empty]]), beatVoices: beatOne({ read: { state: "stale", assetId: A, problem: 'The read says "This key is mine." and beat 1 now says "This key is not mine."' } }) });
    assert.equal(staleRead.stepId, "voice", "a stale read is remade before the clip, though the slot says approved");
    assert.match(staleRead.guidance, /Beat 1's read no longer matches the beat: The read says "This key is mine\."/);
    assert.match(staleRead.guidance, new RegExp(`propose a new read in Avery Lane's voice: generate_voice_over with projectId ${project.id}, contentId ${CONTENT}, and beatIndex 1\\.`));
    assert.match(staleRead.state.join("\n"), /read stale \(it says another line or speaker\)/);

    const waitingReads = stage({ documents, contents: stillsDone, beatVoices: beatOne({ read: { state: "candidates", candidateIds: [A] } }) });
    assert.match(waitingReads.guidance, new RegExp(`1 read is waiting for the user on the Shots tab for beat 1 \\(Avery Lane\\): ${A}\\.`));

    const readyClip = episode([[approved(A), empty, approved(A)], [approved(A), empty, empty], [approved(A), empty, empty]]);
    const long = stage({ documents, contents: readyClip, beatVoices: beatOne({ read: { state: "approved", assetId: A }, readSeconds: 4.6 }) });
    assert.equal(long.stepId, "clips");
    assert.match(long.guidance, /The read lasts 4\.6 s and the beat is planned at 3 s: the clip, and the beat in the export, runs 4\.6 s\. Say so; if the user wants 3 s, change the line and make a new read\./);
    const close = stage({ documents, contents: readyClip, beatVoices: beatOne({ read: { state: "approved", assetId: A }, readSeconds: 3.4 }) });
    assert.doesNotMatch(close.guidance, /The read lasts/, "under a second off the plan needs no word");
  });

  test("a single still is proposed as a drama single and said to be unverified; the stage line names an Episode", () => {
    const documents = [series(SERIES)];
    const still = stage({ documents, contents: episode([[empty, empty, empty], [empty, empty, empty], [empty, empty, empty]]) });
    assert.equal(still.stepId, "stills");
    assert.match(still.guidance, /It is a single: Avery Lane talking to someone just off camera, not into the lens, in a drama look with no phone or selfie framing\. The first single of the series has not been made on a real account yet/);
    assert.match(MICRODRAMA_SYSTEM_PROMPT, /write "speaks straight into the camera" in the beat's visual, and only then does the single look into the lens/);
    const { store, cleanup } = tempStore();
    cleanups.push(cleanup);
    const { project: series1 } = startProject({ store, now: clock(), newId: randomUUID }, { name: "The Spare Key", appId: "microdrama" });
    assert.match(pluginState(store, series1.id, projectAssistant(store, series1.id)!).lines[0], /\), an Episode in Microdrama\.$/);
    const { project: post } = startProject({ store, now: clock(), newId: randomUUID }, { name: "Cup holder post", appId: "social-post" });
    assert.match(pluginState(store, post.id, projectAssistant(store, post.id)!).lines[0], /\), a Social post in Social Post\.$/);
  });

  test("every read-then-clip sentence follows A48 as built: a hosted voice or a sample, mode left out, contentId always, each refusal", () => {
    const text = [READ_THEN_CLIP.section, READ_THEN_CLIP.tools.generate_voice_over, READ_THEN_CLIP.tools.generate_clip, READ_THEN_CLIP.propose(1, "Avery Lane", project.id, CONTENT), READ_THEN_CLIP.clip(1, "Avery Lane", CONTENT, 3, 3)].join("\n");
    assert.doesNotMatch(text, /mode speech|do not offer cloning|only (?:a|their) hosted voice/);
    assert.match(READ_THEN_CLIP.section, /a clone of their voice sample/);
    assert.match(READ_THEN_CLIP.section, /the episode's contentId \(always, in a series\)/);
    assert.match(READ_THEN_CLIP.section, /mode left out/);
    assert.match(READ_THEN_CLIP.section, /never pass durationSeconds/);
    assert.match(READ_THEN_CLIP.section, /the export follows the read/);
    assert.match(READ_THEN_CLIP.section, /Never get past it by naming an image to video model/);
    assert.match(READ_THEN_CLIP.section, /no longer matches the beat/);
    assert.match(READ_THEN_CLIP.section, /under 1 s or over 60 s/);
    assert.match(READ_THEN_CLIP.section, /first-and-last clip while a read is approved: leave mode out/);
    assert.match(READ_THEN_CLIP.section, /offer to set one, with a default/);
    assert.match(READ_THEN_CLIP.tools.generate_voice_over, /contentId \(the episode; always pass it in a series\)/);
    assert.match(READ_THEN_CLIP.tools.generate_clip, /leave mode and durationSeconds out/);
  });
});
