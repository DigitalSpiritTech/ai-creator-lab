/**
 * The fixes from the independent review of the Microdrama branch (A53), through the real tools and
 * store on mock recipes with real mock clips: a read records the voice it was made in, so a changed
 * or cleared voice makes it out of date; a clip made from a read that is not the beat's approved
 * read is out of date, refused at approval and at export; the script links and the outline keep to
 * their episodes; plain sentences for the schema's refusals; and the Library kept to its owner.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterEach, describe, test } from "node:test";
import type { ContentPiece, ExportRecord } from "@creator-lab/core/domain/content";
import { EPISODE_MAX_SECONDS, NEAR_LIMIT_SECONDS } from "@creator-lab/content-microdrama";
import { NEAR_LIMIT_SECONDS as CLIENT_NEAR_LIMIT_SECONDS } from "@/lib/client/microdrama";
import { coreContentLines } from "@/server/agent/cast-state";
import type { GenerationProposal } from "@creator-lab/core/domain/job";
import type { CharacterItem, ProviderVoice } from "@creator-lab/core/domain/library";
import { beatReadProblem } from "@creator-lab/core/domain/read";
import type { ExecutorSet } from "@creator-lab/executors";
import { MockExecutor } from "@creator-lab/executors";
import { FISH_STOCK_VOICES } from "@creator-lab/recipes/voices";
import { type ToolContext, callTool, createGenerationContext } from "@/server/tools";
import type { BeatVoiceView } from "@/server/tools/beat-read";
import type { PieceSummary } from "@/server/tools/project";
import { startProject } from "@/server/tools/project";
import { averyBible, clock, generateAssets, jonahBible, tempStore } from "./support/domain-fixtures";

const workflowsDir = fileURLToPath(new URL("../packages/recipes/workflows", import.meta.url));
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const SARAH: ProviderVoice = { ...FISH_STOCK_VOICES.find((voice) => voice.label === "Sarah")! };
const ADRIAN: ProviderVoice = { ...FISH_STOCK_VOICES.find((voice) => voice.label === "Adrian")! };
const TTS = "mock-text-to-speech";

/** The real tools on a temporary store, offline, the mock making real mp4 clips. */
function harness(owner?: string) {
  const context = tempStore();
  cleanups.push(context.cleanup);
  const now = clock();
  const base = createGenerationContext(context.store, { workflowsDir });
  const mock = new MockExecutor({ jobs: context.store.jobs, video: "mp4", now });
  const executors: ExecutorSet = { ...base.executors, mock, forRecipe: (recipe) => (recipe.kind === "mock" ? mock : base.executors.forRecipe(recipe)) };
  const tools: ToolContext = { store: context.store, now, newId: randomUUID, generation: { ...base, executors, allowanceUsd: () => 5, sleep: async () => undefined }, ...(owner ? { ownerId: owner } : {}) };
  const call = (name: string, input: unknown, using: ToolContext = tools) => callTool(using, name, input);
  const ok = async <T = GenerationProposal>(name: string, input: unknown, using: ToolContext = tools): Promise<T> => {
    const result = await call(name, input, using);
    if (!result.ok) assert.fail(`${name} failed: ${result.failure.code} ${result.failure.message}`);
    return result.output as T;
  };
  const refused = async (name: string, input: unknown, using: ToolContext = tools): Promise<string> => {
    const result = await call(name, input, using);
    assert.equal(result.ok, false, `${name} should be refused`);
    return result.ok ? "" : result.failure.message;
  };
  const submit = async (proposal: GenerationProposal): Promise<string[]> => {
    const { results } = await ok<{ results: { outcome: string; assetIds: string[] }[] }>("submit_proposal", { proposal, wait: true, confirmUnquoted: true });
    for (const entry of results) assert.equal(entry.outcome, "completed", JSON.stringify(entry));
    return results.flatMap((entry) => entry.assetIds);
  };
  return { ...context, now, tools, call, ok, refused, submit };
}

type Harness = ReturnType<typeof harness>;

async function castCharacter(h: Harness, projectId: string, bible: ReturnType<typeof averyBible>, wardrobe: string, voice: ProviderVoice | null) {
  const { character } = await h.ok<{ character: CharacterItem }>("save_character_bible", { projectId, wardrobe, bible });
  for (const slot of ["face", "body"] as const) {
    const { assetIds } = await generateAssets(h.store, h.now, { projectId, target: { kind: "character_reference", characterId: character.id, slot } });
    await h.ok("select_reference", { characterId: character.id, slot, assetId: assetIds[0] });
  }
  const sheet = await generateAssets(h.store, h.now, { projectId, target: { kind: "reference_sheet", characterId: character.id } });
  await h.ok("approve", { kind: "sheet", projectId, characterId: character.id, assetId: sheet.assetIds[0] });
  if (voice) await h.ok("set_character_voice", { characterId: character.id, voice });
  return character.id;
}

/** "The Spare Key", episode 1: Avery (Sarah) and Jonah (Adrian) each say a line, then a b-roll cliffhanger; every still approved. */
async function spareKey() {
  const h = harness();
  const { project } = startProject(h.tools, { name: "The Spare Key", appId: "microdrama" });
  const avery = await castCharacter(h, project.id, averyBible(), "Oatmeal knit sweater and jeans", SARAH);
  const jonah = await castCharacter(h, project.id, jonahBible(), "Faded green field jacket over a gray henley", ADRIAN);
  const beats = [
    { type: "talking", purpose: "hook", spokenLine: "This key is not mine.", onScreenText: "", visual: "Avery holds up a brass key by her mailbox.", setting: "apartment hallway", productVisible: false, durationSeconds: 4, inFrame: [avery], speakerId: avery },
    { type: "talking", purpose: "setup", spokenLine: "Not mine either.", onScreenText: "", visual: "Jonah leans in his doorway across the hall.", setting: "apartment hallway", productVisible: false, durationSeconds: 3, inFrame: [jonah], speakerId: jonah },
    { type: "broll", purpose: "cliffhanger", spokenLine: "", onScreenText: "Whose door?", visual: "The key turning slowly in an unmarked lock.", setting: "apartment hallway", productVisible: false, durationSeconds: 3 },
  ];
  const { script } = await h.ok<{ script: { id: string } }>("save_script", { projectId: project.id, title: "The key", beats });
  const content = await h.ok<ContentPiece>("plan_shots", { projectId: project.id, scriptId: script.id, episodeNumber: 1 });
  for (const shot of content.shots) {
    const [stillId] = await h.submit(await h.ok("compose_still", { contentId: content.id, beatIndex: shot.beatIndex, count: 1 }));
    await h.ok("approve", { kind: "still", contentId: content.id, beatIndex: shot.beatIndex, assetId: stillId });
  }
  const read = async (beatIndex: number) => (await h.submit(await h.ok("generate_voice_over", { projectId: project.id, contentId: content.id, beatIndex, recipeId: TTS })))[0];
  const approveRead = (beatIndex: number, assetId: string) => h.ok("approve", { kind: "voice", contentId: content.id, beatIndex, assetId });
  const clip = async (beatIndex: number, recipeId?: string) => (await h.submit(await h.ok("generate_clip", { contentId: content.id, beatIndex, ...(recipeId ? { recipeId } : {}) })))[0];
  const approveClip = (beatIndex: number, assetId: string) => h.ok("approve", { kind: "clip", contentId: content.id, beatIndex, assetId });
  const beatVoices = async (): Promise<BeatVoiceView[]> => (await h.ok<{ summaries: PieceSummary[] }>("get_project_state", { projectId: project.id })).summaries.find((entry) => entry.contentId === content.id)!.beatVoices!;
  const piece = () => h.store.content.getRequired(content.id);
  const setVoice = (characterId: string, voice: ProviderVoice | null) => h.ok("set_character_voice", { characterId, voice });
  /** Beats 2 and 3 done (Jonah's read and clip, the b-roll clip), so the export turns on beat 1. */
  const finishOthers = async () => {
    await approveRead(2, await read(2));
    await approveClip(2, await clip(2));
    await approveClip(3, await clip(3));
  };
  return { ...h, project, avery, jonah, script, content, read, approveRead, clip, approveClip, beatVoices, piece, setVoice, finishOthers };
}

describe("a read records its voice, and a clip follows the beat's approved read (A53)", () => {
  test("a newer read approved: the clip made from the older one stays approved but out of date, refused at approval, and the export refuses it", async () => {
    const s = await spareKey();
    await s.finishOthers();
    const r1 = await s.read(1);
    await s.approveRead(1, r1);
    const c1 = await s.clip(1);
    await s.approveClip(1, c1);
    const r2 = await s.read(1);
    await s.approveRead(1, r2);
    // Kept and flagged: the approval stays, and the view says it no longer carries the approved read.
    assert.equal(s.piece().shots[0].clip.state, "approved");
    const [beat] = await s.beatVoices();
    assert.equal(beat.read.assetId, r2);
    assert.equal(beat.read.state, "approved");
    assert.equal(beat.read.problem, null, "the read itself is fine");
    const another = `Beat 1's clip was made from another read (${r1}), not from beat 1's approved read (${r2}), so its sound is not the approved read. Make the clip again from the approved read (generate_clip with beatIndex 1), or approve that other read again (restore it first if it was archived).`;
    assert.deepEqual([beat.clip.state, beat.clip.assetId, beat.clip.fromRead, beat.clip.readAssetId, beat.clip.problem], ["approved", c1, true, r1, another]);
    const candidate = beat.clip.candidates.find((entry) => entry.assetId === c1)!;
    assert.deepEqual([candidate.readAssetId, candidate.readMatches, candidate.problem], [r1, false, another]);
    assert.equal(await s.refused("approve", { kind: "clip", contentId: s.content.id, beatIndex: 1, assetId: c1 }), another);
    assert.equal(await s.refused("assemble_ad", { contentId: s.content.id }), `The episode cannot be exported yet. ${another}`);
    // R1 was archived as not selected: approving it says so, in a read's words.
    assert.equal(await s.refused("approve", { kind: "voice", contentId: s.content.id, beatIndex: 1, assetId: r1 }), "This read of beat 1 is archived. Restore it first (archive_asset with restore true, or on the Archive page), then approve it, or make a new read (generate_voice_over with beatIndex 1).");
    // One way out: R1 restored and approved again, and the clip matches again.
    await s.ok("archive_asset", { assetId: r1, restore: true });
    await s.approveRead(1, r1);
    assert.equal((await s.beatVoices())[0].clip.problem, null);
    assert.equal((await s.ok<{ export: ExportRecord }>("assemble_ad", { contentId: s.content.id })).export.status, "completed");
    // The other: R2 again, and the clip made again from it.
    await s.ok("archive_asset", { assetId: r2, restore: true });
    await s.approveRead(1, r2);
    assert.ok((await s.beatVoices())[0].clip.problem);
    const c2 = await s.clip(1);
    await s.approveClip(1, c2);
    const [after] = await s.beatVoices();
    assert.deepEqual([after.clip.assetId, after.clip.readAssetId, after.clip.problem], [c2, r2, null]);
    assert.equal((await s.ok<{ export: ExportRecord }>("assemble_ad", { contentId: s.content.id })).export.status, "completed");
  });

  test("a changed or cleared voice makes the read and the clip made from it out of date; generate_clip and the export refuse them", async () => {
    const s = await spareKey();
    await s.finishOthers();
    const r1 = await s.read(1);
    await s.approveRead(1, r1);
    const c1 = await s.clip(1);
    await s.approveClip(1, c1);
    await s.setVoice(s.avery, ADRIAN);
    let [beat] = await s.beatVoices();
    const changed = "Beat 1's read is in Sarah, and Avery Lane's voice is now Adrian, so the read no longer matches Avery Lane's voice. Make a new read of beat 1 (generate_voice_over with beatIndex 1) and approve it.";
    assert.equal(beat.read.state, "stale");
    assert.equal(beat.read.problem, changed);
    assert.equal(beat.read.candidates[0].matches, false);
    assert.equal(beat.clip.state, "approved", "a voice change in the Library flags the clip; it does not withdraw it");
    assert.equal(beat.clip.problem, `Beat 1's clip was made from a read that no longer matches the beat. ${changed} Then make the clip again from the new read (generate_clip with beatIndex 1).`);
    assert.equal(beat.clip.candidates[0].readMatches, false);
    assert.equal(await s.refused("generate_clip", { contentId: s.content.id, beatIndex: 1 }), changed);
    assert.equal(await s.refused("assemble_ad", { contentId: s.content.id }), `The episode cannot be exported yet. ${beat.clip.problem}`);
    // Cleared: the read was in a voice Avery no longer has.
    await s.setVoice(s.avery, null);
    [beat] = await s.beatVoices();
    assert.equal(beat.read.problem, "Beat 1's read is in Sarah, and Avery Lane no longer has a hosted voice, so the read no longer matches Avery Lane's voice. Make a new read of beat 1 (generate_voice_over with beatIndex 1) and approve it.");
    // Back to Sarah: the read and the clip match again.
    await s.setVoice(s.avery, SARAH);
    [beat] = await s.beatVoices();
    assert.deepEqual([beat.read.state, beat.read.problem, beat.clip.problem, beat.clip.candidates[0].readMatches], ["approved", null, null, true]);
    assert.equal((await s.ok<{ export: ExportRecord }>("assemble_ad", { contentId: s.content.id })).export.status, "completed");
  });

  test("a read card made in the old voice is refused at submit, before anything is reserved", async () => {
    const s = await spareKey();
    const card = await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 1, recipeId: TTS });
    assert.deepEqual((card.spec as { voice?: unknown }).voice, { kind: "hosted", provider: SARAH.provider, id: SARAH.id, label: "Sarah" });
    await s.setVoice(s.avery, ADRIAN);
    const message = await s.refused("submit_proposal", { proposal: card, wait: true, confirmUnquoted: true });
    assert.equal(message, "This read card for beat 1 was made in Sarah, and Avery Lane's voice is now Adrian. Propose the read again (generate_voice_over with beatIndex 1); nothing was spent on this card.");
  });

  test("a clip in the model's own voice on purpose is not caught: it says it was not made from a read", async () => {
    const s = await spareKey();
    await s.finishOthers();
    await s.approveRead(1, await s.read(1));
    const own = await s.clip(1, "mock-image-to-video");
    await s.approveClip(1, own);
    await s.setVoice(s.avery, ADRIAN);
    const [beat] = await s.beatVoices();
    assert.deepEqual([beat.clip.fromRead, beat.clip.readAssetId, beat.clip.problem, beat.clip.candidates[0].readMatches], [false, null, null, null]);
    assert.equal((await s.ok<{ export: ExportRecord }>("assemble_ad", { contentId: s.content.id })).export.status, "completed");
  });

  test("a read made before reads recorded their voice is judged by the voice its job asked for", async () => {
    const s = await spareKey();
    // A card made before A53: its spec does not name the voice (the job's slots still do).
    const card = await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 1, recipeId: TTS });
    const { voice: _recorded, ...spec } = card.spec as { kind: "speech"; line: string; speakerId?: string; voice?: unknown };
    void _recorded;
    const [r1] = await s.submit({ ...card, spec } as GenerationProposal);
    await s.approveRead(1, r1);
    assert.equal((await s.beatVoices())[0].read.problem, null);
    await s.setVoice(s.avery, ADRIAN);
    const [beat] = await s.beatVoices();
    assert.match(beat.read.problem ?? "", /^Beat 1's read is in Sarah, and Avery Lane's voice is now Adrian/);
  });

  test("the pure rule: a read's voice against its speaker's", () => {
    const now = (voice: { hosted: ProviderVoice | null; sampleAssetId: string | null }) => ({ index: 1, spokenLine: "Hi.", speaker: { id: "a", name: "Avery Lane", voice } });
    const nameOf = () => "Avery Lane";
    const hosted = { kind: "hosted" as const, provider: SARAH.provider, id: SARAH.id, label: "Sarah" };
    assert.equal(beatReadProblem({ beatIndex: 1, line: "Hi.", speakerId: "a", voice: hosted }, now({ hosted: SARAH, sampleAssetId: null }), nameOf), null);
    assert.match(beatReadProblem({ beatIndex: 1, line: "Hi.", speakerId: "a", voice: hosted }, now({ hosted: ADRIAN, sampleAssetId: null }), nameOf)!, /is now Adrian/);
    assert.match(beatReadProblem({ beatIndex: 1, line: "Hi.", speakerId: "a", voice: hosted }, now({ hosted: null, sampleAssetId: "s1" }), nameOf)!, /no longer has a hosted voice/);
    const sample = { kind: "sample" as const, assetId: "s1" };
    assert.equal(beatReadProblem({ beatIndex: 1, line: "Hi.", speakerId: "a", voice: sample }, now({ hosted: SARAH, sampleAssetId: "s1" }), nameOf), null, "a sample read stays while the sample is the speaker's");
    assert.equal(
      beatReadProblem({ beatIndex: 1, line: "Hi.", speakerId: "a", voice: sample }, now({ hosted: null, sampleAssetId: "s2" }), nameOf),
      "Beat 1's read was cloned from an earlier voice sample of Avery Lane's, and Avery Lane's voice sample has changed since, so the read no longer matches Avery Lane's voice. Make a new read of beat 1 (generate_voice_over with beatIndex 1) and approve it.",
    );
    assert.equal(
      beatReadProblem({ beatIndex: 1, line: "Hi.", speakerId: "a", voice: sample }, now({ hosted: null, sampleAssetId: null }), nameOf),
      "Beat 1's read was cloned from a voice sample Avery Lane no longer has, so the read no longer matches Avery Lane's voice. Make a new read of beat 1 (generate_voice_over with beatIndex 1) and approve it.",
    );
    assert.equal(beatReadProblem({ beatIndex: 1, line: "Hi.", speakerId: "a" }, now({ hosted: ADRIAN, sampleAssetId: null }), nameOf), null, "a read with no voice known is judged by its words and speaker");
  });
});

const SERIES = {
  logline: "A key that belongs to no one opens a door neither neighbor knew about.",
  premise: "Avery finds a key that is not hers in her mailbox, and Jonah, her neighbor across the hall, says it is not his either.",
};
const OUTLINE = [
  { number: 1, title: "The key", hook: "A key in the mailbox.", cliffhanger: "Not his either." },
  { number: 2, title: "The door", hook: "The key fits a door with no number.", cliffhanger: "Someone is inside." },
  { number: 3, title: "The hall", hook: "The light in the hall goes out.", cliffhanger: "A second key." },
];

/** "The Spare Key" planned as episode 1 (spareKey), the series saved with episodes 1 to 3, and two scripts written for episodes 2 and 3. */
async function seriesWithScripts() {
  const s = await spareKey();
  const cast = [
    { characterId: s.avery, role: "Finds the key; lives in 4B" },
    { characterId: s.jonah, role: "The neighbor across the hall" },
  ];
  await s.ok("microdrama_save_series", { projectId: s.project.id, series: { ...SERIES, cast, episodes: OUTLINE } });
  const line = (spokenLine: string) => [{ type: "talking", purpose: "hook", spokenLine, onScreenText: "", visual: "Avery at the door.", setting: "apartment hallway", productVisible: false, durationSeconds: 3, inFrame: [s.avery], speakerId: s.avery }];
  const door = (await s.ok<{ script: { id: string } }>("save_script", { projectId: s.project.id, title: "The door", beats: line("It opens.") })).script.id;
  const hall = (await s.ok<{ script: { id: string } }>("save_script", { projectId: s.project.id, title: "The hall", beats: line("Who turned it off?") })).script.id;
  return { ...s, cast, door, hall };
}

describe("script links keep to their episodes (A53)", () => {
  test("an unplanned episode linked to one script is not silently relinked, by the link tool or a series save", async () => {
    const s = await seriesWithScripts();
    await s.ok("microdrama_link_script", { projectId: s.project.id, episodeNumber: 2, scriptId: s.door });
    const relink = `Episode 2 is already linked to "The door" (scriptId ${s.door}). Untie it first (microdrama_link_script with episodeNumber 2 and scriptId null), or link the other script to another episode.`;
    assert.equal(await s.refused("microdrama_link_script", { projectId: s.project.id, episodeNumber: 2, scriptId: s.hall }), relink);
    const episodes = OUTLINE.map((entry) => (entry.number === 2 ? { ...entry, scriptId: s.hall } : entry));
    assert.equal(await s.refused("microdrama_save_series", { projectId: s.project.id, series: { ...SERIES, cast: s.cast, episodes } }), relink);
    // Untied first, the other script links; the same script again is no change.
    await s.ok("microdrama_link_script", { projectId: s.project.id, episodeNumber: 2, scriptId: s.door });
    await s.ok("microdrama_link_script", { projectId: s.project.id, episodeNumber: 2, scriptId: null });
    await s.ok("microdrama_link_script", { projectId: s.project.id, episodeNumber: 2, scriptId: s.hall });
  });

  test("an outline that drops a planned episode is refused, naming it; what held before still holds", async () => {
    const s = await seriesWithScripts();
    const dropped = OUTLINE.filter((entry) => entry.number !== 1);
    assert.equal(await s.refused("microdrama_save_series", { projectId: s.project.id, series: { ...SERIES, cast: s.cast, episodes: dropped } }), `Episode 1, "The key", is planned (its shots are made), so it stays in the outline. Save the outline with episode 1 in it.`);
    // A script linked to two episodes, and a planned episode's link to another script, are still refused.
    assert.match(await s.refused("microdrama_save_series", { projectId: s.project.id, series: { ...SERIES, cast: s.cast, episodes: OUTLINE.map((entry) => (entry.number === 1 ? entry : { ...entry, scriptId: s.door })) } }), /is linked to episodes 2 and 3/);
    assert.match(await s.refused("microdrama_link_script", { projectId: s.project.id, episodeNumber: 1, scriptId: s.door }), /Episode 1's shots are planned from "The key"/);
  });
});

describe("plain sentences for what the schema refuses (A53)", () => {
  test("three people in frame, an episode number past 99, and an added episode named by the number it would get", async () => {
    const s = await seriesWithScripts();
    const third = (await castCharacter(s, s.project.id, { ...averyBible(), name: "Rhea Stone" }, "A gray raincoat", null)) as string;
    const crowded = [{ type: "talking", purpose: "hook", spokenLine: "Whose key?", onScreenText: "", visual: "All three at the door.", setting: "apartment hallway", productVisible: false, durationSeconds: 3, inFrame: [s.avery, s.jonah, third], speakerId: s.avery }];
    const frame = await s.call("save_script", { projectId: s.project.id, title: "Crowded", beats: crowded });
    assert.equal(frame.ok, false);
    if (!frame.ok) {
      assert.equal(frame.failure.message, "Beat 1 has 3 characters in frame; a beat shows at most 2. Take one out of inFrame, or give the third their own beat.");
      assert.deepEqual(frame.failure.fields, [{ path: ["beats", 0, "inFrame"], message: frame.failure.message }]);
    }
    const past = await s.call("plan_shots", { projectId: s.project.id, scriptId: s.door, episodeNumber: 100 });
    assert.equal(past.ok, false);
    if (!past.ok) {
      assert.equal(past.failure.message, "Episode 100 cannot be planned: a series has episodes 1 to 99.");
      assert.deepEqual(past.failure.fields, [{ path: ["episodeNumber"], message: past.failure.message }]);
    }
    // Three are outlined, so an added episode would be episode 4.
    const added = await s.call("microdrama_add_episode", { projectId: s.project.id, title: "", hook: "The light comes back.", cliffhanger: "Two keys now." });
    assert.equal(added.ok, false);
    if (!added.ok) assert.equal(added.failure.message, "The new episode (episode 4) needs a title.");
    // Any other refusal reads as before.
    const other = await s.call("save_script", { projectId: s.project.id, title: "Odd", beats: [] });
    assert.equal(other.ok, false);
  });
});

describe("one near-the-limit figure (A53)", () => {
  test("the plugin exports 15 s, and the assistant and the UI both use it", async () => {
    assert.equal(NEAR_LIMIT_SECONDS, 15);
    assert.equal(CLIENT_NEAR_LIMIT_SECONDS, NEAR_LIMIT_SECONDS);
    assert.equal(EPISODE_MAX_SECONDS, 180);
  });
});

describe("the Library kept to its owner (A53, A36)", () => {
  test("another owner's character is neither listed for the stage nor linked, unlinked, or archived", async () => {
    const a = harness("team-a");
    const b = { ...a, tools: { ...a.tools, ownerId: "team-b" } };
    const asB = (name: string, input: unknown) => a.call(name, input, b.tools);
    const { project } = startProject(a.tools, { name: "The Spare Key", appId: "microdrama" });
    const theirs = startProject(b.tools, { name: "Ridgeline launch", appId: "microdrama" }).project;
    const { character } = await a.ok<{ character: CharacterItem }>("save_character_bible", { projectId: project.id, bible: averyBible() });
    // team-b's stage does not list team-a's Avery; team-a's would if she were not linked.
    assert.doesNotMatch(coreContentLines(a.store, theirs.id, "episode").join("\n"), /Avery Lane/);
    const { product } = await a.ok<{ product: { id: string } }>("save_product", { projectId: project.id, product: { name: "Ridgeline bottle", appearance: "A matte sage steel bottle with a bamboo cap." } });
    const face = await generateAssets(a.store, a.now, { projectId: theirs.id, target: { kind: "character_reference", characterId: character.id, slot: "face" } });
    for (const [name, input] of [
      ["link_library_item", { projectId: theirs.id, itemId: character.id }],
      ["unlink_library_item", { projectId: project.id, itemId: character.id }],
      ["archive_library_item", { itemId: character.id }],
      ["archive_library_item", { itemId: character.id, restore: true }],
      ["save_character_bible", { characterId: character.id, bible: { ...averyBible(), name: "Not Avery" } }],
      ["select_reference", { characterId: character.id, slot: "face", assetId: face.assetIds[0] }],
      ["set_character_voice", { characterId: character.id, voice: SARAH }],
      ["save_product", { productId: product.id, product: { name: "Another bottle", appearance: "Red." } }],
      ["list_document_versions", { kind: "bible", subjectId: character.id }],
      ["restore_document_version", { kind: "bible", subjectId: character.id, version: 1 }],
      ["list_document_versions", { kind: "product", subjectId: product.id }],
    ] as const) {
      const result = await asB(name, input);
      assert.equal(result.ok, false, name);
      if (!result.ok) assert.deepEqual([result.failure.code, result.failure.message], ["not_found", "This Library item could not be found."], name);
    }
    assert.equal(a.store.library.listLinks(theirs.id).length, 0);
    const own = startProject(a.tools, { name: "Second series", appId: "microdrama" }).project;
    assert.match(coreContentLines(a.store, own.id, "episode").join("\n"), /Library characters not linked to this project: Avery Lane/);
  });

  test("another owner's images are not references: propose_candidates refuses them as not found, and each owner's own still work", async () => {
    const a = harness("team-a");
    const b = { ...a.tools, ownerId: "team-b" };
    const { project } = startProject(a.tools, { name: "The Spare Key", appId: "microdrama" });
    const theirs = startProject(b, { name: "Ridgeline launch", appId: "microdrama" }).project;
    const avery = await castCharacter(a, project.id, averyBible(), "Oatmeal knit sweater and jeans", null);
    const face = (a.store.library.getRequired(avery) as CharacterItem).bible.references.faceAssetId!;
    const asked = (projectId: string, assetId: string) => ({ projectId, capability: "image_edit", recipeId: "mock-image-edit", prompt: "Avery Lane at her mailbox.", referenceAssetIds: [assetId], count: 1 });
    // A Library image outside any project, and an image made in team-a's project: neither is team-b's.
    const made = await generateAssets(a.store, a.now, { projectId: project.id });
    for (const assetId of [face, made.assetIds[0]]) {
      const result = await a.call("propose_candidates", asked(theirs.id, assetId), b);
      assert.equal(result.ok, false);
      if (!result.ok) assert.deepEqual([result.failure.code, result.failure.message], ["not_found", "This asset could not be found."]);
    }
    // team-b's own image is a reference in team-b's project; team-a's face still is in team-a's.
    const mine = await generateAssets(a.store, a.now, { projectId: theirs.id });
    assert.equal(a.store.assets.getRequired(mine.assetIds[0]).ownerId, "team-b");
    await a.ok("propose_candidates", asked(theirs.id, mine.assetIds[0]), b);
    await a.ok("propose_candidates", asked(project.id, face));
  });
});
