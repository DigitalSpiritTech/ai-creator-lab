/**
 * The drama director's stage and tool descriptions (C21), and proof that nothing changed for the
 * Ad's, the Video's, and the Social Post's assistants: their system prompts and tool offers match
 * fingerprints taken before C21 (on 36747f6), and a Social Post's state block carries none of the
 * series lines. C23: the stage reads the cast, each beat's voice, read, and clip candidates, and the
 * episode's length from the view; the outline's link comes before plan_shots.
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { afterEach, describe, test } from "node:test";
import type { ContentPiece, Shot, Slot } from "@creator-lab/core/domain/content";
import type { PluginPiece } from "@creator-lab/core/domain/piece";
import type { Project } from "@creator-lab/core/domain/project";
import type { Beat, Script } from "@creator-lab/core/domain/script";
import type { AssistantBeatVoice, AssistantCastMember, AssistantEpisodeLength, AssistantView, AssistantVoiceOver } from "@creator-lab/core/registry";
import { MICRODRAMA_SYSTEM_PROMPT, READ_THEN_CLIP, microdramaAssistant, microdramaStage } from "@creator-lab/content-microdrama/assistant";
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

  test("a Social Post's state block has no cast, Library, script, or export lines", async () => {
    const { store, cleanup } = tempStore();
    cleanups.push(cleanup);
    const tools = { store, now: clock(), newId: randomUUID };
    const { project } = startProject(tools, { name: "Cup holder post", appId: "social-post" });
    const assistant = projectAssistant(store, project.id)!;
    assert.equal(assistant.assistant.systemPrompt, SOCIAL_POST_SYSTEM_PROMPT);
    const { lines } = await pluginState(tools, project.id, assistant);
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
    assert.match(describe("plan_shots"), /after microdrama_link_script tied it to its episode in the outline: projectId and scriptId, with episodeNumber and title left out/);
    assert.match(describe("plan_shots"), /A number or a title that disagrees with the outline is refused/);
    assert.match(describe("save_script"), /Then link it to its outlined episode \(microdrama_link_script\) before plan_shots\./);
    assert.match(describe("microdrama_link_script"), /Do it after save_script and before plan_shots/);
    assert.match(describe("microdrama_link_script"), /Refused in plain words: an episode already linked to another script \(untie it first with scriptId null, only once the user agrees\), a script already planned as another episode/);
    assert.match(describe("microdrama_save_series"), /a planned episode stays in the outline \(leaving it out is refused\)/);
    assert.match(describe("approve"), /A clip not made from the beat's approved, matching read is refused/);
    assert.match(describe("assemble_ad"), /refused while a talking beat's clip is flagged/);
    assert.ok(describe("set_character_voice").startsWith(agentTools("ad").find((tool) => tool.name === "set_character_voice")!.description!), "the Ad's text, then the series' sentence");
    assert.match(describe("set_character_voice"), /In a series one character's sound is in one voice: a new or cleared hosted voice makes every approved read and off-screen voice-over in the old hosted voice out of date, across the episodes; setting a hosted voice also makes those cloned from the voice sample out of date, except clones made in place of that same voice; clearing it leaves the clones as they are\. The clips made from those reads go with them; the project state's Cast lines count them\. Say so and ask once before calling\./);
    assert.match(describe("microdrama_add_episode"), /with scriptId when its script is already saved, which links it at once/);
    assert.match(describe("microdrama_save_series"), /This is the one way to rename an episode/);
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
    for (const name of ["select_reference", "refine_still", "reset_shots"]) {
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
  const stage = (view: Partial<AssistantView>) => microdramaStage({ project, pieces: [], linked, ...view });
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
  const beatOne = (fields: { voice?: Partial<AssistantBeatVoice["voice"]>; read?: Partial<AssistantBeatVoice["read"]>; clip?: Partial<AssistantBeatVoice["clip"]>; readSeconds?: number | null }): AssistantView["beatVoices"] => {
    const entry: AssistantBeatVoice = {
      beatIndex: 1,
      plannedSeconds: 3,
      speaker: { characterId: AVERY, name: "Avery Lane" },
      voice: { source: "hosted", hosted: { provider: "fish", id: "933563129e564b19a115bedd57b7406a", label: "Sarah" }, sampleAssetId: null, recipeId: "router-fish-s3-pro", recipeTitle: "Fish Audio S3 Pro", note: null, ...fields.voice },
      read: { state: "none", assetId: null, candidateIds: [], problem: null, voice: null, voiceMadeIn: null, speaker: null, candidates: [], ...fields.read },
      readSeconds: fields.readSeconds ?? null,
      clip: { state: "empty", assetId: null, fromRead: false, readAssetId: null, readVoice: null, readSpeaker: null, problem: null, candidates: [], ...fields.clip },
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
    assert.match(staleRead.guidance, new RegExp(`propose a new read in Avery Lane's voice \\(Sarah, Avery Lane's hosted voice\\): generate_voice_over with projectId ${project.id}, contentId ${CONTENT}, and beatIndex 1\\.`));
    assert.match(staleRead.state.join("\n"), /read stale \(another line, speaker, or voice\)/);

    const waitingReads = stage({ documents, contents: stillsDone, beatVoices: beatOne({ read: { state: "candidates", candidateIds: [A] } }) });
    assert.match(waitingReads.guidance, new RegExp(`1 read is waiting for the user on the Shots tab for beat 1 \\(Avery Lane\\): ${A}\\.`));

    const readyClip = episode([[approved(A), empty, approved(A)], [approved(A), empty, empty], [approved(A), empty, empty]]);
    const long = stage({ documents, contents: readyClip, beatVoices: beatOne({ read: { state: "approved", assetId: A }, readSeconds: 4.6 }) });
    assert.equal(long.stepId, "clips");
    assert.match(long.guidance, /The read lasts 4\.6 s and the beat is planned at 3 s: the clip, and the beat in the export, runs 4\.6 s\. Say so; if the user wants 3 s, change the line and make a new read\./);
    const close = stage({ documents, contents: readyClip, beatVoices: beatOne({ read: { state: "approved", assetId: A }, readSeconds: 3.4 }) });
    assert.doesNotMatch(close.guidance, /The read lasts/, "under a second off the plan needs no word");
  });

  // C23: the view's cast, candidates, and length; the outline's link before plan_shots.
  const B = "3a8d9b1f-8c9e-4d0f-9a1b-2c3d4e5f6a78";
  const C = "4b9e0c2a-9d0f-4e1a-8b2c-3d4e5f6a7b89";
  const ready = (characterId: string, name: string, label: string): AssistantCastMember => ({
    characterId,
    name,
    archived: false,
    wardrobeOptions: [],
    face: { state: "locked", assetId: A, candidateIds: [] },
    body: { state: "locked", assetId: B, candidateIds: [] },
    wardrobe: "Oatmeal knit sweater and jeans",
    sheet: { state: "approved", assetId: C, candidateIds: [] },
    voice: { hosted: { provider: "fishaudio", id: "933563129e564b19a115bedd57b7406a", label }, sampleAssetId: null, wouldRead: { source: "hosted", hosted: { provider: "fishaudio", id: "933563129e564b19a115bedd57b7406a", label }, sampleAssetId: null, recipeId: "router-fish-s3-pro", recipeTitle: "Fish Audio S3 Pro", note: null } },
  });
  const length = (madeSeconds: number): AssistantView["episodeLengths"] => ({
    [CONTENT]: { plannedSeconds: 8, madeSeconds, limitSeconds: 180, overLimit: madeSeconds > 180, beats: { clip: 1, read: 1, planned: 1 } } satisfies AssistantEpisodeLength,
  });

  test("the Cast lines come from the view: each character's facts and next step, a still waiting on its people's sheets", () => {
    const jonah: AssistantCastMember = {
      ...ready(JONAH, "Jonah Pike", "Adrian"),
      wardrobeOptions: ["Faded green field jacket over a gray henley"],
      wardrobe: null,
      sheet: { state: "no_wardrobe", assetId: null, candidateIds: [] },
    };
    const unavailable: AssistantCastMember = { ...ready(AVERY, "Avery Lane", "Sarah"), voice: { ...ready(AVERY, "Avery Lane", "Sarah").voice, wouldRead: { source: "unavailable", hosted: null, sampleAssetId: null, recipeId: null, recipeTitle: null, note: "Sarah cannot be read here; give Avery Lane a voice sample." } } };
    const documents = [series(SERIES)];
    const view = { documents, cast: [ready(AVERY, "Avery Lane", "Sarah"), jonah], contents: episode([[approved(A), empty, empty], [empty, empty, empty], [empty, empty, empty]]) };
    const result = stage(view);
    const state = result.state.join("\n");
    assert.ok(result.state[0].startsWith("Cast (each linked character"), "the Cast lines come first");
    assert.match(state, new RegExp(`Avery Lane \\(characterId ${AVERY}\\): face locked \\(${A}\\); body locked \\(${B}\\); wardrobe for this series "Oatmeal knit sweater and jeans"; reference sheet approved \\(${C}\\); hosted voice Sarah \\(Fish Audio\\)\\. Next: ready\\.`));
    assert.match(state, /Jonah Pike .*Next: choose Jonah Pike's outfit for the series \(from the bible: "Faded green field jacket over a gray henley", or the user's words\), then generate_reference_sheet/);
    assert.equal(result.stepId, "sheet", "beat 2's still shows Jonah, who has no sheet yet");
    assert.match(result.guidance, /Beat 2's still shows Jonah Pike, whose reference sheet for this series is not ready\. First: choose Jonah Pike's outfit/);
    assert.match(result.guidance, /compose_still with contentId 1e6b7f9d-6a7c-4b8d-9e9f-0a1b2c3d4e56 and beatIndex 2 works from what Jonah Pike has/);
    assert.match(stage({ ...view, cast: [unavailable, ready(JONAH, "Jonah Pike", "Adrian")] }).state.join("\n"), /Avery Lane .*Next: Sarah cannot be read here; give Avery Lane a voice sample\./);
    assert.match(stage({ documents, cast: [] }).state[0], /^Cast: no character is linked to this project yet\.$/);
  });

  test("the length as made: past or near 180 s it is said before the next read and the export, never as a refusal", () => {
    const documents = [series(SERIES)];
    const reads = episode([[approved(A), empty, empty], [approved(A), empty, empty], [approved(A), empty, empty]]);
    const over = stage({ documents, contents: reads, beatVoices: beatOne({}), episodeLengths: length(184.2) });
    assert.equal(over.stepId, "voice");
    assert.match(over.state.join("\n"), /Length of episode 1: planned 8 s, as made 184\.2 s of 180 s \(1 beat by approved clip, 1 by approved read, 1 as planned\), past the limit\./);
    assert.match(over.guidance, /^Episode 1 runs 184\.2 s as made, past the 180 s an episode is planned for: its reads run longer than its beats\. Say so before the next read or the export\. The export is not refused for it/);
    assert.match(over.guidance, /What would bring it back: shorter lines on the longest beats \(save_script, then new reads\), or fewer beats\.\nBeat 1 is a talking beat with no approved read/, "said before the read is proposed");
    const near = stage({ documents, contents: reads, beatVoices: beatOne({}), episodeLengths: length(173) });
    assert.match(near.guidance, /^Episode 1 runs 173 s as made, within 7 s of the 180 s an episode is planned for\. Say so before the next read/);
    assert.match(near.guidance, /keep the remaining lines short, or cut a beat\. Past 180 s the export still runs; it is not refused\./);
    const under = stage({ documents, contents: reads, beatVoices: beatOne({}), episodeLengths: length(120) });
    assert.doesNotMatch(under.guidance, /as made/);
    const done = episode([[approved(A), approved(A), approved(A)], [approved(A), approved(A), empty], [approved(A), approved(A), approved(A)]]);
    const exported = stage({ documents: [series({ ...SERIES, episodes: [...SERIES.episodes] })], contents: done, episodeLengths: length(181) });
    assert.equal(exported.stepId, "next");
    assert.match(exported.guidance, /^Episode 1 runs 181 s as made, past the 180 s[^\n]*\nEvery outlined episode has its clips and voice-overs approved\. If the Exports line does not show episode 1 exported, offer its export first/);
    for (const guidance of [over.guidance, near.guidance, exported.guidance]) assert.doesNotMatch(guidance, /(?<!not )refused for|cannot be exported|will be refused|too long to export/);
  });

  test("the next episode's script: linked in the outline, planned without episodeNumber or title; else link it first; a rename goes through the outline", () => {
    const SCRIPT = "5c0f1d3b-0e1a-4f2b-9c3d-4e5f6a7b8c90";
    const unlinked = stage({ documents: [series(SERIES)] });
    assert.equal(unlinked.stepId, "script");
    assert.match(unlinked.guidance, new RegExp(`link it first: microdrama_link_script with projectId ${project.id}, episodeNumber 1, and scriptId that scriptId \\(revision 2\\); then plan_shots with projectId ${project.id} and scriptId that scriptId, episodeNumber and title left out`));
    assert.match(unlinked.guidance, /save it with save_script \(projectId [0-9a-f-]{36}, title "The key"\); then link the new script the same way, and plan it\./);
    assert.match(unlinked.guidance, /to rename one, save the series with the new title \(microdrama_save_series, revision 2, the whole document\); its planned episode follows\. Never pass another title to plan_shots\./);
    assert.match(unlinked.state.join("\n"), /Episode 1 "The key": .* \| no script linked, not planned yet/);
    const linkedSeries = stage({ documents: [series({ ...SERIES, episodes: [{ ...SERIES.episodes[0], scriptId: SCRIPT }] })] });
    assert.match(linkedSeries.state.join("\n"), new RegExp(`Episode 1 "The key": .* \\| script linked \\(scriptId ${SCRIPT}\\), not planned yet`));
    assert.match(linkedSeries.guidance, new RegExp(`Its script is linked in the outline \\(scriptId ${SCRIPT}\\)\\. Plan it: plan_shots with projectId ${project.id} and scriptId ${SCRIPT}, episodeNumber and title left out \\(the outline numbers and titles it\\)\\.`));
    assert.doesNotMatch(linkedSeries.guidance, /microdrama_link_script with/);
    assert.match(MICRODRAMA_SYSTEM_PROMPT, /To rename an episode, save the series document with the new title/);
    assert.match(MICRODRAMA_SYSTEM_PROMPT, /planning with an episodeNumber or a title that disagrees with the outline \(leave them out, or link or rename through the outline first\)/);
  });

  test("reads and clips made for an earlier line or speaker are named and never offered", () => {
    const documents = [series(SERIES)];
    const stillsDone = episode([[approved(A), empty, open(B)], [approved(A), empty, empty], [approved(A), empty, empty]]);
    const problem = 'The read says "This key is mine." and beat 1 now says "This key is not mine."';
    const read = (assetId: string, matches: boolean) => ({ assetId, line: matches ? "This key is not mine." : "This key is mine.", speaker: { characterId: AVERY, name: "Avery Lane" }, voice: null, voiceMadeIn: null, seconds: 2.1, matches, problem: matches ? null : problem });
    const mixed = stage({ documents, contents: stillsDone, beatVoices: beatOne({ read: { state: "candidates", candidateIds: [A, B], candidates: [read(A, false), read(B, true)] } }) });
    assert.equal(mixed.stepId, "voice");
    assert.match(mixed.guidance, new RegExp(`^1 read is waiting for the user on the Shots tab for beat 1 \\(Avery Lane\\): ${B}\\.\\n`));
    assert.match(mixed.guidance, new RegExp(`Not to offer: 1 read made for an earlier line, speaker, or voice of this beat \\(${A}: The read says "This key is mine\\."`));
    assert.match(mixed.state.join("\n"), /read 1 candidate waiting, 1 for an earlier line \(voice Sarah, hosted\)/);
    // The newest read is stale and an older one still matches: the older one is offered.
    const staleNewest = stage({ documents, contents: stillsDone, beatVoices: beatOne({ read: { state: "stale", candidateIds: [B, A], problem, candidates: [read(B, true), read(A, false)] } }) });
    assert.match(staleNewest.guidance, new RegExp(`1 read is waiting for the user on the Shots tab for beat 1 \\(Avery Lane\\): ${B}\\.`));
    // Every read is stale: none offered, a new read proposed, and the old ones named.
    const allStale = stage({ documents, contents: stillsDone, beatVoices: beatOne({ read: { state: "stale", candidateIds: [A], problem, candidates: [read(A, false)] } }) });
    assert.match(allStale.guidance, /^Beat 1's read no longer matches the beat: The read says "This key is mine\."/);
    assert.match(allStale.guidance, new RegExp(`Not to offer: 1 read made for an earlier line, speaker, or voice of this beat \\(${A}`));
    assert.doesNotMatch(allStale.guidance, /waiting for the user/);

    // Clips: the one made from a read that still matches is offered; the one from an older read is not.
    const clipsOpen = episode([[approved(A), open(B), approved(C)], [approved(A), empty, empty], [approved(A), empty, empty]]);
    const clip = (assetId: string, matches: boolean) => ({ assetId, fromRead: true, readAssetId: matches ? C : A, readMatches: matches, seconds: 2.1, problem: matches ? null : problem });
    const approvedRead = { state: "approved" as const, assetId: C, candidateIds: [C], candidates: [read(C, true)] };
    const clips = stage({ documents, contents: clipsOpen, beatVoices: beatOne({ read: approvedRead, readSeconds: 2.1, clip: { state: "open", candidates: [clip(A, false), clip(B, true)] } }) });
    assert.equal(clips.stepId, "clips");
    assert.match(clips.guidance, new RegExp(`^1 clip candidate is waiting for the user on the Shots tab for beat 1: ${B}\\.`));
    assert.match(clips.guidance, new RegExp(`Not to offer: 1 clip made for an earlier line, speaker, or voice of this beat \\(${A}: `));
    const oldClips = stage({ documents, contents: clipsOpen, beatVoices: beatOne({ read: approvedRead, readSeconds: 2.1, clip: { state: "open", candidates: [clip(A, false)] } }) });
    assert.match(oldClips.guidance, /^Beat 1's read is approved\. Propose its clip from the read/);
    assert.match(oldClips.guidance, new RegExp(`Not to offer: 1 clip made for an earlier line, speaker, or voice of this beat \\(${A}`));
    assert.doesNotMatch(oldClips.guidance, /clip candidate is waiting/);
    assert.match(MICRODRAMA_SYSTEM_PROMPT, /Never offer a read or a clip made for an earlier line, speaker, or voice of a beat/);
  });

  // C24 (A53): an approved clip the view flags is not done; a voice change's scope from the view.
  const ANOTHER = 'Beat 1\'s clip was made from another read (3a8d9b1f-8c9e-4d0f-9a1b-2c3d4e5f6a78), not from beat 1\'s approved read (4b9e0c2a-9d0f-4e1a-8b2c-3d4e5f6a7b89), so its sound is not the approved read. Make the clip again from the approved read (generate_clip with beatIndex 1), or approve that other read again (restore it first if it was archived).';
  const VOICE_CHANGED = "Beat 1's read is in Sarah, and Avery Lane's voice is now Adrian, so the read no longer matches Avery Lane's voice. Make a new read of beat 1 (generate_voice_over with beatIndex 1) and approve it.";
  const allDone = () => episode([[approved(A), approved(A), approved(C)], [approved(A), approved(A), empty], [approved(A), approved(A), approved(A)]]);

  test("an approved clip the view flags is not done: the stage goes back to its beat, says what is wrong, and never offers the export", () => {
    const documents = [series(SERIES)];
    assert.equal(stage({ documents, contents: allDone() }).stepId, "next", "without the flag the episode is done");
    const flaggedClip = { state: "approved" as const, assetId: A, fromRead: true, readAssetId: B, problem: ANOTHER, candidates: [{ assetId: A, fromRead: true, readAssetId: B, readMatches: false, seconds: 2.1, problem: ANOTHER }] };
    const result = stage({ documents, contents: allDone(), beatVoices: beatOne({ read: { state: "approved", assetId: C, candidateIds: [C] }, readSeconds: 2.1, clip: flaggedClip }) });
    assert.equal(result.stepId, "clips");
    const lines = result.guidance.split("\n");
    assert.equal(lines[0], ANOTHER, "the tools' sentence first, once");
    assert.match(lines[1], /^Tell the user in one plain sentence what is wrong, by name \(what the clip's sound is: an older read, a read in an earlier voice, another beat's read, or audio that is no read of this line\), never ids; then offer only the next step below\./);
    assert.match(result.guidance, new RegExp(`Beat 1's read is approved\\. Propose its clip from the read: generate_clip with contentId ${CONTENT} and beatIndex 1, mode and durationSeconds left out.* Make the clip again: a new clip, at a new cost; the approval moves to it once the user approves it\\.`));
    assert.match(result.guidance, /The export refuses episode 1 while beat 1 has a flagged clip: never offer it before then, and if the user asks for it, name beat 1 in one sentence, with this step\./);
    assert.doesNotMatch(result.guidance, /Offer the export|offer its export|assemble_ad with contentId/);
    assert.match(result.state.join("\n"), /1\. talking\/hook, .* \| still approved, read approved, 2\.1 s \(voice Sarah, hosted\), clip approved but flagged \(its sound is not the beat's approved, matching read; the export refuses it\)/);
    assert.doesNotMatch(result.guidance, new RegExp(`clip candidate is waiting[^\\n]*${A}`), "the flagged clip is not offered again");
    // A new clip from the approved read waiting: offered; the flag and the export hold stay.
    const fresh = { assetId: B, fromRead: true, readAssetId: C, readMatches: true, seconds: 2.1, problem: null };
    const waitingNew = stage({ documents, contents: allDone(), beatVoices: beatOne({ read: { state: "approved", assetId: C, candidateIds: [C] }, readSeconds: 2.1, clip: { ...flaggedClip, candidates: [...flaggedClip.candidates, fresh] } }) });
    assert.match(waitingNew.guidance, new RegExp(`1 clip candidate is waiting for the user on the Shots tab for beat 1: ${B}\\.`));
    assert.match(waitingNew.guidance, /The export refuses episode 1 while beat 1 has a flagged clip/);
  });

  test("a voice change: the read is stale with the voice named once, the clip made from it flagged too, and the read comes first", () => {
    const documents = [series(SERIES)];
    const clipProblem = `Beat 1's clip was made from a read that no longer matches the beat. ${VOICE_CHANGED} Then make the clip again from the new read (generate_clip with beatIndex 1).`;
    const result = stage({
      documents,
      contents: allDone(),
      beatVoices: beatOne({
        voice: { hosted: { provider: "fishaudio", id: "bf322df2096a46f18c579d0baa36f41d", label: "Adrian" } },
        read: { state: "stale", assetId: C, candidateIds: [C], problem: VOICE_CHANGED, candidates: [{ assetId: C, line: "This key is not mine.", speaker: { characterId: AVERY, name: "Avery Lane" }, voice: null, voiceMadeIn: null, seconds: 2.1, matches: false, problem: VOICE_CHANGED }] },
        clip: { state: "approved", assetId: A, fromRead: true, readAssetId: C, problem: clipProblem, candidates: [{ assetId: A, fromRead: true, readAssetId: C, readMatches: false, seconds: 2.1, problem: clipProblem }] },
      }),
    });
    assert.equal(result.stepId, "voice");
    const lines = result.guidance.split("\n");
    assert.equal(lines[0], VOICE_CHANGED, "the tools' sentence leads, not after \"no longer matches the beat:\"");
    assert.equal(result.guidance.split("Beat 1's read is in Sarah").length, 2, "said once");
    assert.match(lines[1], new RegExp(`Tell the user what changed in one sentence \\(the line, the speaker, or the voice, by name\\), then propose a new read in Avery Lane's voice \\(Adrian, Avery Lane's hosted voice\\): generate_voice_over with projectId ${project.id}, contentId ${CONTENT}, and beatIndex 1\\.`));
    assert.match(result.guidance, /Beat 1's approved clip was made from that read, so it is flagged too: the read is made again first, then the clip/);
    assert.match(result.guidance, /The export refuses episode 1 while beat 1 has a flagged clip/);
    assert.match(result.state.join("\n"), /read stale \(another line, speaker, or voice\) \(voice Adrian, hosted\), clip approved but flagged/);
  });

  test("the Cast line counts what a voice change would make out of date, from the view's reads and clips", () => {
    const documents = [series(SERIES)];
    const sarah = { provider: "fishaudio", id: "933563129e564b19a115bedd57b7406a", label: "Sarah" };
    const avery = ready(AVERY, "Avery Lane", "Sarah");
    const beatVoices = beatOne({ read: { state: "approved", assetId: C, candidateIds: [C], voice: sarah, speaker: { characterId: AVERY, name: "Avery Lane" } }, readSeconds: 2.1, clip: { state: "approved", assetId: A, fromRead: true, readAssetId: C } });
    const state = stage({ documents, contents: allDone(), cast: [avery, ready(JONAH, "Jonah Pike", "Adrian")], beatVoices }).state.join("\n");
    assert.match(
      state,
      /\n {4}Avery Lane's voice in use: 1 approved read in Sarah \(episode 1 beat 1\), with 1 approved clip made from those reads\. One voice per character: those in Sarah go out of date if the hosted voice changes or is cleared; the clips made from reads that go out of date go with them\. Each is made again, at a new cost\. Say so and ask once before changing the voice\./,
    );
    assert.doesNotMatch(state, /Jonah Pike's voice in use/, "no reads in Jonah's voice, no line");
    const cloned = beatOne({ read: { state: "approved", assetId: C, candidateIds: [C], voice: null, voiceMadeIn: { kind: "sample", assetId: B } }, readSeconds: 2.1 });
    assert.match(stage({ documents, contents: allDone(), cast: [avery], beatVoices: cloned }).state.join("\n"), /Avery Lane's voice in use: 1 approved read cloned from the voice sample \(episode 1 beat 1\), with 0 approved clips made from those reads\./);
    const stale = beatOne({ read: { state: "stale", assetId: C, candidateIds: [C], voice: sarah, problem: VOICE_CHANGED } });
    assert.doesNotMatch(stage({ documents, contents: allDone(), cast: [avery], beatVoices: stale }).state.join("\n"), /voice in use/, "a read already out of date is not counted");
    assert.match(MICRODRAMA_SYSTEM_PROMPT, /Before changing a character's voice \(set_character_voice, or a new voice sample\), or archiving or unlinking the character who reads the off-screen lines that name no speaker, say what it makes out of date \(the Cast lines count the approved reads and voice-overs and the clips made from them, each made again at a new cost\) and ask once; do it only on the user's yes\./);
    assert.match(MICRODRAMA_SYSTEM_PROMPT, /A clip carries the read it was made from: a newer read approved, or a new voice, means the clip is made again/);
    assert.match(MICRODRAMA_SYSTEM_PROMPT, /an episode already linked to another script \(untie it first with scriptId null, only on the user's word\); a planned episode left out of a series save \(it stays in the outline\)/);
    assert.match(MICRODRAMA_SYSTEM_PROMPT, /Within 15 s of 180 s or past it/);
  });

  // C25 (A55): an off-screen line's voice-over, who reads it and in which voice, and when it goes out of date.
  const D = "5c0f1d3b-0e1a-4f2b-9c3d-4e5f6a7b8c90";
  const SARAH = { kind: "hosted" as const, provider: "fishaudio", id: "933563129e564b19a115bedd57b7406a", label: "Sarah" };
  const VO_CHANGED = "Beat 3's voice-over is in Sarah, and Avery Lane's voice is now Adrian, so the voice-over no longer matches Avery Lane's voice. Make the voice-over again (generate_voice_over with beatIndex 3) and approve it.";
  /** Beat 3's voice-over as A55's project view gives it. */
  const beatThree = (fields: Partial<AssistantVoiceOver>): AssistantView["voiceOvers"] => ({
    [CONTENT]: [{ beatIndex: 3, reader: { characterId: AVERY, name: "Avery Lane" }, readerNamed: true, state: "none", assetId: null, candidateIds: [], voiceLabel: null, voiceMadeIn: null, problem: null, candidates: [], ...fields }],
  });
  const voiceOverCandidate = (assetId: string, matches: boolean, voiceMadeIn = SARAH) => ({ assetId, line: "It fits.", reader: { characterId: AVERY, name: "Avery Lane" }, voiceMadeIn, seconds: 0.8, matches, problem: matches ? null : VO_CHANGED });
  const adrian = (): AssistantCastMember => ({ ...ready(AVERY, "Avery Lane", "Adrian"), voice: { ...ready(AVERY, "Avery Lane", "Adrian").voice, wouldRead: { ...ready(AVERY, "Avery Lane", "Adrian").voice.wouldRead!, hosted: { provider: "fishaudio", id: "bf322df2096a46f18c579d0baa36f41d", label: "Adrian" } } } });

  test("an out-of-date voice-over is not done: the stage goes to its beat, says what changed, offers it again, and holds the export", () => {
    const documents = [series(SERIES)];
    assert.equal(stage({ documents, contents: allDone(), voiceOvers: beatThree({ state: "approved", assetId: A, candidateIds: [A], voiceLabel: "Sarah", voiceMadeIn: SARAH, candidates: [voiceOverCandidate(A, true)] }) }).stepId, "next", "in date, the episode is done");
    const stale = beatThree({ state: "stale", assetId: A, candidateIds: [A], voiceLabel: "Sarah", voiceMadeIn: SARAH, problem: VO_CHANGED, candidates: [voiceOverCandidate(A, false)] });
    const result = stage({ documents, contents: allDone(), cast: [adrian(), ready(JONAH, "Jonah Pike", "Adrian")], voiceOvers: stale });
    assert.equal(result.stepId, "voice");
    const lines = result.guidance.split("\n");
    assert.equal(lines[0], VO_CHANGED, "the tools' sentence leads, once");
    assert.match(lines[1], new RegExp(`^Tell the user in one plain sentence what changed \\(the line, who reads it, or the voice, by name\\), never ids; then offer the one next step: make the voice-over again in Avery Lane's voice \\(Adrian, Avery Lane's hosted voice\\): generate_voice_over with projectId ${project.id}, contentId ${CONTENT}, and beatIndex 3\\. The old one keeps its approval until a new one is approved, but it cannot be approved again\\.`));
    assert.match(result.guidance, /The export refuses episode 1 while beat 3 has an out-of-date voice-over: never offer it before then, and if the user asks for it, name beat 3 in one sentence, with this step\./);
    assert.doesNotMatch(result.guidance, /Offer the export|assemble_ad with contentId|waiting for the user/);
    assert.match(result.state.join("\n"), /3\. broll\/cliffhanger, .* \| still approved, clip approved, voice-over out of date \(another line, reader, or voice\), made in Sarah; read now by Avery Lane in Adrian/);
    // A new one waiting that matches: offered; the old one is never offered again.
    const waiting = beatThree({ state: "stale", assetId: A, candidateIds: [A, D], voiceLabel: "Sarah", voiceMadeIn: SARAH, problem: VO_CHANGED, candidates: [voiceOverCandidate(A, false), voiceOverCandidate(D, true, { ...SARAH, id: "bf322df2096a46f18c579d0baa36f41d", label: "Adrian" })] });
    const offered = stage({ documents, contents: allDone(), cast: [adrian()], voiceOvers: waiting });
    assert.match(offered.guidance, new RegExp(`1 voice-over candidate is waiting for the user on the Shots tab for beat 3[^\\n]*: ${D}\\.`));
    assert.doesNotMatch(offered.guidance, new RegExp(`waiting for the user[^\\n]*${A}`), "the out-of-date one is not offered");
    assert.match(offered.guidance, /The export refuses episode 1 while beat 3 has an out-of-date voice-over/);
    // A candidate made for an earlier line or voice, none approved: named, never offered, a new one proposed.
    const earlier = beatThree({ state: "stale", candidateIds: [A], voiceMadeIn: SARAH, voiceLabel: "Sarah", problem: VO_CHANGED, candidates: [voiceOverCandidate(A, false)] });
    const fresh = stage({ documents, contents: episode([[approved(A), approved(A), approved(C)], [approved(A), approved(A), empty], [approved(A), approved(A), open(A)]]), cast: [adrian()], voiceOvers: earlier });
    assert.match(fresh.guidance, new RegExp(`Not to offer: 1 voice-over made for an earlier line, speaker, or voice of this beat \\(${A}: `));
    assert.doesNotMatch(fresh.guidance, /waiting for the user|cannot be approved again|The export refuses/, "nothing approved yet: no export hold, the export still works without it");
    assert.match(MICRODRAMA_SYSTEM_PROMPT, /An off-screen line \(b-roll or text card\) is read in its reader's voice \(the beat's speaker, else the project's first character\) and goes out of date the same way as a read: make the voice-over again, and the export waits for it\./);
  });

  test("talking and off-screen beats that block the export are named together in one sentence", () => {
    const documents = [series(SERIES)];
    const flaggedClip = { state: "approved" as const, assetId: A, fromRead: true, readAssetId: B, problem: ANOTHER, candidates: [{ assetId: A, fromRead: true, readAssetId: B, readMatches: false, seconds: 2.1, problem: ANOTHER }] };
    const stale = beatThree({ state: "stale", assetId: A, candidateIds: [A], voiceLabel: "Sarah", voiceMadeIn: SARAH, problem: VO_CHANGED, candidates: [voiceOverCandidate(A, false)] });
    const result = stage({ documents, contents: allDone(), beatVoices: beatOne({ read: { state: "approved", assetId: C, candidateIds: [C] }, readSeconds: 2.1, clip: flaggedClip }), voiceOvers: stale });
    assert.equal(result.stepId, "clips", "beat 1 first");
    assert.match(result.guidance, /The export refuses episode 1 while beats 1 and 3 have a flagged clip and an out-of-date voice-over: never offer it before then, and if the user asks for it, name beats 1 and 3 in one sentence, with this step\./);
  });

  test("the beat line says who reads an off-screen line and in which voice", () => {
    const documents = [series(SERIES)];
    const done = beatThree({ state: "approved", assetId: A, candidateIds: [A], voiceLabel: "Sarah", voiceMadeIn: SARAH, candidates: [voiceOverCandidate(A, true)] });
    assert.match(stage({ documents, contents: allDone(), voiceOvers: done }).state.join("\n"), /3\. broll\/cliffhanger, .*voice-over approved, read by Avery Lane in Sarah/);
    const unnamed = beatThree({ readerNamed: false, state: "approved", assetId: A, candidateIds: [A], voiceLabel: "Avery Lane's cloned voice", voiceMadeIn: { kind: "sample", assetId: B }, candidates: [voiceOverCandidate(A, true, { kind: "sample", assetId: B } as never)] });
    assert.match(stage({ documents, contents: allDone(), voiceOvers: unnamed }).state.join("\n"), /voice-over approved, read by Avery Lane \(the beat names no speaker: the project's first character\) in a clone of Avery Lane's voice sample/);
    const none = stage({ documents, contents: episode([[approved(A), approved(A), approved(C)], [approved(A), approved(A), empty], [approved(A), approved(A), empty]]), cast: [ready(AVERY, "Avery Lane", "Sarah")], voiceOvers: beatThree({}) });
    assert.match(none.state.join("\n"), /voice-over empty, read by Avery Lane in Sarah/);
    assert.equal(none.stepId, "voice");
    assert.match(none.guidance, new RegExp(`^Beat 3's line is a voice-over by Avery Lane, read off screen and mixed over its clip at export\\. Propose it in Avery Lane's voice \\(Sarah, Avery Lane's hosted voice\\): generate_voice_over with projectId ${project.id}, contentId ${CONTENT}, and beatIndex 3\\.`));
    const nobody = stage({ documents, contents: episode([[approved(A), approved(A), approved(C)], [approved(A), approved(A), empty], [approved(A), approved(A), empty]]), voiceOvers: beatThree({ reader: null }) });
    assert.match(nobody.state.join("\n"), /voice-over empty, read by no one \(no character of the project reads it\)/);
  });

  test("the Cast lines count approved voice-overs with the reads, and warn before the first character who reads unnamed lines is archived or unlinked", () => {
    const documents = [series(SERIES)];
    const sarah = { provider: "fishaudio", id: "933563129e564b19a115bedd57b7406a", label: "Sarah" };
    const beatVoices = beatOne({ read: { state: "approved", assetId: C, candidateIds: [C], voice: sarah, voiceMadeIn: SARAH, speaker: { characterId: AVERY, name: "Avery Lane" } }, readSeconds: 2.1, clip: { state: "approved", assetId: A, fromRead: true, readAssetId: C } });
    const named = beatThree({ state: "approved", assetId: D, candidateIds: [D], voiceLabel: "Sarah", voiceMadeIn: SARAH, candidates: [voiceOverCandidate(D, true)] });
    const cast = [ready(AVERY, "Avery Lane", "Sarah"), ready(JONAH, "Jonah Pike", "Adrian")];
    const state = stage({ documents, contents: allDone(), cast, beatVoices, voiceOvers: named }).state.join("\n");
    assert.match(state, /\n {4}Avery Lane's voice in use: 1 approved read and 1 voice-over in Sarah \(episode 1 beats 1 and 3\), with 1 approved clip made from those reads\./);
    assert.doesNotMatch(state, /Reads the off-screen line/, "a beat that names its speaker keeps it when the cast changes");
    const onlyVoiceOver = stage({ documents, contents: allDone(), cast, voiceOvers: named }).state.join("\n");
    assert.match(onlyVoiceOver, /Avery Lane's voice in use: 1 approved voice-over in Sarah \(episode 1 beat 3\)\. One voice per character: those in Sarah go out of date if the hosted voice changes or is cleared\. Each is made again, at a new cost\./);
    const unnamed = beatThree({ readerNamed: false, state: "approved", assetId: D, candidateIds: [D], voiceLabel: "Sarah", voiceMadeIn: SARAH, candidates: [voiceOverCandidate(D, true)] });
    const first = stage({ documents, contents: allDone(), cast, voiceOvers: unnamed }).state.join("\n");
    assert.match(first, /\n {4}Reads the off-screen line of a beat that names no speaker, approved: episode 1 beat 3\. Archiving Avery Lane or unlinking Avery Lane from this series hands it to Jonah Pike, the next linked character, and makes it out of date, to be made again at a new cost\. Say so and ask once before archive_library_item or unlink_library_item for Avery Lane\./);
    assert.equal(first.split("Reads the off-screen line").length, 2, "only on the first character's line");
    const alone = stage({ documents, contents: allDone(), cast: [cast[0]], voiceOvers: unnamed }).state.join("\n");
    assert.match(alone, /hands it to no one \(no other character is linked\)/);
  });

  // C26 (A58): the generic tool kept out of an episode's sound, one voice per character, a deleted read, the new clip problems.
  test("an episode's read, voice-over, and talking clip never go through propose_candidates; what it is still for in a series", () => {
    assert.match(MICRODRAMA_SYSTEM_PROMPT, /Never use propose_candidates for an episode's read, voice-over, or talking clip \(the server refuses those cards\): generate_voice_over and generate_clip make them, with beatIndex, and a beat's clip carries only that beat's approved read, never another beat's or another character's\./);
    const describe = (name: string) => agentTools("episode").find((tool) => tool.name === name)!.description ?? "";
    assert.match(describe("propose_candidates"), /In a series it never makes a beat's read or voice-over \(generate_voice_over\) or a talking beat's clip from a read or any audio \(generate_clip\): the server refuses those cards\. It is still for what the user asks for in their own prompt: a beat's still from text or images \(compose_still is the usual way\), a clip from images alone \(image to video, or first and last frames; on a talking beat that is the video model's own voice\), and loose images such as a series poster\. An episode's slot never takes text to video, references to video, an upscale, or a video as input\./);
    assert.match(describe("extract_voice_sample"), /In a series, pass characterId; a clip must be of a beat that character speaks \(another character's beat, b-roll, a text card, or a loose clip is refused\)\./);
    assert.doesNotMatch(agentTools("ad").find((tool) => tool.name === "propose_candidates")!.description ?? "", /In a series/, "the Ad's text is its own");
  });

  test("the Cast line says which approved sound a hosted voice set or cleared makes out of date: clones, stand-ins, hosted reads", () => {
    const documents = [series(SERIES)];
    const avery = ready(AVERY, "Avery Lane", "Sarah");
    const sampleOnly: AssistantCastMember = { ...avery, voice: { hosted: null, sampleAssetId: B, wouldRead: { source: "sample", hosted: null, sampleAssetId: B, recipeId: "mock-text-to-speech", recipeTitle: "Mock", note: null } } };
    const clone = { kind: "sample" as const, assetId: B };
    const cloned = beatOne({ read: { state: "approved", assetId: C, candidateIds: [C], voiceMadeIn: clone, speaker: { characterId: AVERY, name: "Avery Lane" } }, readSeconds: 2.1, clip: { state: "approved", assetId: A, fromRead: true, readAssetId: C } });
    const voiceOverClone = beatThree({ state: "approved", assetId: D, candidateIds: [D], voiceLabel: "Avery Lane's cloned voice", voiceMadeIn: clone, candidates: [voiceOverCandidate(D, true, clone as never)] });
    const state = stage({ documents, contents: allDone(), cast: [sampleOnly], beatVoices: cloned, voiceOvers: voiceOverClone }).state.join("\n");
    assert.match(state, /\n {4}Avery Lane's voice in use: 1 approved read and 1 voice-over cloned from the voice sample \(episode 1 beats 1 and 3\), with 1 approved clip made from those reads\. One voice per character: those cloned from the voice sample go out of date once a hosted voice is set, or the sample changes; the clips made from reads that go out of date go with them\. Each is made again, at a new cost\. Say so and ask once before changing the voice\./);
    // A clone made in place of Sarah (she could not run here): stays if Sarah is set again or the hosted voice is cleared.
    const standIn = { kind: "sample" as const, assetId: B, standsInFor: { provider: "fishaudio", id: "933563129e564b19a115bedd57b7406a", label: "Sarah" } };
    const standing = beatOne({ read: { state: "approved", assetId: C, candidateIds: [C], voiceMadeIn: standIn, speaker: { characterId: AVERY, name: "Avery Lane" } }, readSeconds: 2.1 });
    const hostedVoiceOver = beatThree({ state: "approved", assetId: D, candidateIds: [D], voiceLabel: "Sarah", voiceMadeIn: SARAH, candidates: [voiceOverCandidate(D, true)] });
    const both = stage({ documents, contents: allDone(), cast: [avery], beatVoices: standing, voiceOvers: hostedVoiceOver }).state.join("\n");
    assert.match(both, /Avery Lane's voice in use: 1 approved read cloned from the voice sample in place of Sarah \(episode 1 beat 1\); 1 approved voice-over in Sarah \(episode 1 beat 3\), with 0 approved clips made from those reads\. One voice per character: those cloned in place of Sarah go out of date if another hosted voice is set or the sample changes, and stay if Sarah is set again or the hosted voice is cleared; those in Sarah go out of date if the hosted voice changes or is cleared;/);
  });

  test("one character's approved sound in two matching voices: said before the export with the beats to make again, never blocking it", () => {
    const documents = [series(SERIES)];
    const standIn = { kind: "sample" as const, assetId: B, standsInFor: { provider: "fishaudio", id: "933563129e564b19a115bedd57b7406a", label: "Sarah" } };
    const read = beatOne({ read: { state: "approved", assetId: C, candidateIds: [C], voiceMadeIn: standIn, speaker: { characterId: AVERY, name: "Avery Lane" } }, readSeconds: 2.1, clip: { state: "approved", assetId: A, fromRead: true, readAssetId: C } });
    const voiceOver = beatThree({ state: "approved", assetId: D, candidateIds: [D], voiceLabel: "Sarah", voiceMadeIn: SARAH, candidates: [voiceOverCandidate(D, true)] });
    const result = stage({ documents, contents: allDone(), cast: [ready(AVERY, "Avery Lane", "Sarah")], beatVoices: read, voiceOvers: voiceOver });
    assert.equal(result.stepId, "next", "it does not block");
    const lines = result.guidance.split("\n");
    assert.equal(
      lines[0],
      `Avery Lane's approved sound in episode 1 is in more than one voice, each still matching: a clone of Avery Lane's voice sample in place of Sarah (beat 1) and Sarah (beat 3). Before offering the export, say so in one sentence (who, which voices, which beats) and offer to make beat 1 again in Sarah (generate_voice_over with projectId ${project.id}, contentId ${CONTENT}, and beatIndex 1, then its clip from that read), at a new cost; the export stays available as it is on the user's word.`,
    );
    assert.match(lines[1], /offer its export first: assemble_ad/);
    // The voice kept is the one a new read would be made in: with Sarah unable to run here, the clone is kept and beat 3 is made again.
    const clonesHere: AssistantCastMember = { ...ready(AVERY, "Avery Lane", "Sarah"), voice: { ...ready(AVERY, "Avery Lane", "Sarah").voice, wouldRead: { source: "sample", hosted: { provider: "fishaudio", id: "933563129e564b19a115bedd57b7406a", label: "Sarah" }, sampleAssetId: B, recipeId: "mock-voice-clone", recipeTitle: "Mock clone", note: null } } };
    const kept = stage({ documents, contents: allDone(), cast: [clonesHere], beatVoices: read, voiceOvers: voiceOver });
    assert.match(kept.guidance, /offer to make beat 3 again in a clone of Avery Lane's voice sample in place of Sarah \(generate_voice_over with projectId [^)]*beatIndex 3\)/);
    // One voice throughout: no word.
    const same = beatThree({ ...voiceOver![CONTENT][0], voiceMadeIn: standIn, voiceLabel: "Avery Lane's cloned voice" });
    assert.doesNotMatch(stage({ documents, contents: allDone(), cast: [ready(AVERY, "Avery Lane", "Sarah")], beatVoices: read, voiceOvers: same }).guidance, /more than one voice/);
  });

  test("a read deleted everywhere: the beat line says so, the clip made from it stands, and the stage does not send the user back", () => {
    const documents = [series(SERIES)];
    const deleted = beatOne({ read: { state: "none", assetId: null, candidateIds: [], deletedAssetId: C }, clip: { state: "approved", assetId: A, fromRead: true, readAssetId: C } });
    const contents = episode([[approved(A), approved(A), empty], [approved(A), approved(A), empty], [approved(A), approved(A), approved(A)]]);
    const result = stage({ documents, contents, beatVoices: deleted });
    assert.equal(result.stepId, "next", "no paid step: the clip stands");
    assert.match(result.state.join("\n"), /1\. talking\/hook, .* \| still approved, read deleted \(its approved clip stands and keeps the read's sound; a new read is needed only for a new clip\), clip approved/);
    assert.doesNotMatch(result.guidance, /generate_voice_over|generate_clip/);
  });

  test("a clip made from another beat's read or from other audio: the problem said as given, never called made from the beat's read", () => {
    const documents = [series(SERIES)];
    const OTHER_BEAT = `Beat 1's clip was made from beat 3's read (${B}), not from a read of beat 1's line, so its sound is not beat 1's approved read. Make the clip again from the approved read (generate_clip with beatIndex 1).`;
    const AUDIO = `Beat 1's clip was made from audio (${B}) that is not a read of beat 1's line, so its sound is not beat 1's approved read. Make the clip again from the approved read (generate_clip with beatIndex 1).`;
    for (const problem of [OTHER_BEAT, AUDIO]) {
      const clip = { state: "approved" as const, assetId: A, fromRead: true, readAssetId: B, problem, candidates: [{ assetId: A, fromRead: true, readAssetId: B, readMatches: false, seconds: 2.1, problem }] };
      const result = stage({ documents, contents: allDone(), beatVoices: beatOne({ read: { state: "approved", assetId: C, candidateIds: [C] }, readSeconds: 2.1, clip }) });
      assert.equal(result.stepId, "clips");
      assert.equal(result.guidance.split("\n")[0], problem);
      assert.match(result.state.join("\n"), /clip approved but flagged \(its sound is not the beat's approved, matching read; the export refuses it\)/);
      // With the beat's own read also out of date, the clip is still not said to be made from that read.
      const staleToo = stage({ documents, contents: allDone(), beatVoices: beatOne({ read: { state: "stale", assetId: C, candidateIds: [C], problem: VOICE_CHANGED }, clip }) });
      assert.doesNotMatch(staleToo.guidance, /approved clip was made from that read/);
      assert.match(staleToo.guidance, /Tell the user in one plain sentence what is wrong, by name \(what the clip's sound is: an older read, a read in an earlier voice, another beat's read, or audio that is no read of this line\)/);
    }
  });

  test("a single still is proposed as a drama single and said to be unverified; the stage line names an Episode", async () => {
    const documents = [series(SERIES)];
    const still = stage({ documents, contents: episode([[empty, empty, empty], [empty, empty, empty], [empty, empty, empty]]) });
    assert.equal(still.stepId, "stills");
    assert.match(still.guidance, /It is a single: Avery Lane talking to someone just off camera, not into the lens, in a drama look with no phone or selfie framing\. The first single of the series has not been made on a real account yet/);
    assert.match(MICRODRAMA_SYSTEM_PROMPT, /write "speaks straight into the camera" in the beat's visual, and only then does the single look into the lens/);
    const { store, cleanup } = tempStore();
    cleanups.push(cleanup);
    const tools = { store, now: clock(), newId: randomUUID };
    const { project: series1 } = startProject(tools, { name: "The Spare Key", appId: "microdrama" });
    assert.match((await pluginState(tools, series1.id, projectAssistant(store, series1.id)!)).lines[0], /\), an Episode in Microdrama\.$/);
    const { project: post } = startProject(tools, { name: "Cup holder post", appId: "social-post" });
    assert.match((await pluginState(tools, post.id, projectAssistant(store, post.id)!)).lines[0], /\), a Social post in Social Post\.$/);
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
