/**
 * Microdrama through the real tools and store on mock recipes (A47): the series document and its
 * versions, an episode's script rules and numbering, stills, clips, and voice-overs that follow each
 * beat's cast, a sheet for any linked character, the reference-count refusal, `get_project_state`
 * for a series, unlinking a character a beat names, the assistant's and MCP's tool lists, and an Ad
 * whose records and results are unchanged.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterEach, describe, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { MockRecipeSchema, type Recipe } from "@creator-lab/core/catalog";
import type { ContentPiece } from "@creator-lab/core/domain/content";
import type { GenerationProposal } from "@creator-lab/core/domain/job";
import type { CharacterItem } from "@creator-lab/core/domain/library";
import type { PluginPiece } from "@creator-lab/core/domain/piece";
import type { BeatInput } from "@creator-lab/core/domain/script";
import { MOCK_RECIPES } from "@creator-lab/recipes/defaults";
import { createMcpServer } from "@/server/mcp/server";
import { AGENT_TOOLS, ROSTER_TOOLS, type ToolContext, agentToolsFor, callTool, createGenerationContext } from "@/server/tools";
import { startProject } from "@/server/tools/project";
import { averyBible, clock, generateAssets, jonahBible, ridgelineBeats, seedProject, tempStore } from "./support/domain-fixtures";

const workflowsDir = fileURLToPath(new URL("../packages/recipes/workflows", import.meta.url));
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const AVERY_WARDROBE = "Oatmeal knit sweater and jeans";
const JONAH_WARDROBE = "Faded green field jacket over a gray henley";

/** An image edit stand-in that takes at most three references, so a two-face still is too many. */
const THREE_REFS: Recipe = MockRecipeSchema.parse({
  id: "test-three-reference-edit",
  kind: "mock",
  title: "Image edit with three references (test stand-in)",
  capability: "image_edit",
  openWeights: true,
  verified: null,
  costHint: "Test stand-in on the mock executor.",
  ceilingUsd: 0,
  limits: { maxReferences: 3 },
  defaults: { aspectRatio: "9:16" },
  promptStyle: "standard",
});

function harness(options: { recipes?: Recipe[] } = {}) {
  const context = tempStore();
  cleanups.push(context.cleanup);
  const now = clock();
  const generation = createGenerationContext(context.store, { workflowsDir });
  const tools: ToolContext = { store: context.store, now, newId: randomUUID, generation: options.recipes ? { ...generation, recipes: async () => options.recipes! } : generation };
  const ok = async <T = Record<string, unknown>>(name: string, input: unknown): Promise<T> => {
    const result = await callTool(tools, name, input);
    if (!result.ok) assert.fail(`${name} failed: ${result.failure.code} ${result.failure.message}`);
    return result.output as T;
  };
  const refused = async (name: string, input: unknown): Promise<string> => {
    const result = await callTool(tools, name, input);
    assert.equal(result.ok, false, `${name} should be refused`);
    return result.ok ? "" : result.failure.message;
  };
  const submit = async (proposal: GenerationProposal): Promise<string> => {
    const { results } = await ok<{ results: { outcome: string; assetIds: string[] }[] }>("submit_proposal", { proposal, wait: true });
    assert.deepEqual(results.map((result) => result.outcome), ["completed"]);
    return results[0].assetIds[0];
  };
  return { ...context, now, tools, ok, refused, submit };
}

type Harness = ReturnType<typeof harness>;

/** A character linked to the project with its wardrobe and a locked face and body. */
async function castCharacter(h: Harness, projectId: string, bible: ReturnType<typeof averyBible>, wardrobe: string) {
  const { character } = await h.ok<{ character: CharacterItem }>("save_character_bible", { projectId, wardrobe, bible });
  const locked: Record<"face" | "body", string> = { face: "", body: "" };
  for (const slot of ["face", "body"] as const) {
    const { assetIds } = await generateAssets(h.store, h.now, { projectId, target: { kind: "character_reference", characterId: character.id, slot } });
    await h.ok("select_reference", { characterId: character.id, slot, assetId: assetIds[0] });
    locked[slot] = assetIds[0];
  }
  return { id: character.id, ...locked };
}

/** "The Spare Key", a Microdrama series, with Avery Lane and Jonah Pike linked (faces and bodies locked). */
async function spareKey(options: { recipes?: Recipe[] } = {}) {
  const h = harness(options);
  const { project } = startProject(h.tools, { name: "The Spare Key", appId: "microdrama" });
  const avery = await castCharacter(h, project.id, averyBible(), AVERY_WARDROBE);
  const jonah = await castCharacter(h, project.id, jonahBible(), JONAH_WARDROBE);
  return { ...h, project, avery, jonah };
}

/** Episode 1: alternating speakers, beat 3 with both in frame, a b-roll cliffhanger Jonah reads. */
function episodeOne(avery: string, jonah: string): BeatInput[] {
  return [
    { type: "talking", purpose: "hook", spokenLine: "This key is not mine.", onScreenText: "", visual: "Avery holds up a brass key by her mailbox.", setting: "apartment hallway", productVisible: false, durationSeconds: 4, inFrame: [avery], speakerId: avery },
    { type: "talking", purpose: "setup", spokenLine: "Not mine either.", onScreenText: "", visual: "Jonah leans in his doorway across the hall.", setting: "apartment hallway", productVisible: false, durationSeconds: 3, inFrame: [jonah], speakerId: jonah },
    { type: "talking", purpose: "conflict", spokenLine: "Then whose door does it open?", onScreenText: "", visual: "Both in the hallway, the key between them.", setting: "apartment hallway", productVisible: false, durationSeconds: 4, inFrame: [avery, jonah], speakerId: avery },
    { type: "broll", purpose: "cliffhanger", spokenLine: "Maybe ours.", onScreenText: "Whose door?", visual: "The key turning slowly in an unmarked lock.", setting: "apartment hallway", productVisible: false, durationSeconds: 3, speakerId: jonah },
  ];
}

const SERIES = {
  logline: "A key that belongs to no one opens a door neither neighbor knew about.",
  premise: "Avery finds a key that is not hers in her mailbox, and Jonah, her neighbor across the hall, says it is not his either.",
};

async function plannedEpisode(h: Awaited<ReturnType<typeof spareKey>>) {
  const { script } = await h.ok<{ script: { id: string } }>("save_script", { projectId: h.project.id, title: "The key", beats: episodeOne(h.avery.id, h.jonah.id) });
  const content = await h.ok<ContentPiece>("plan_shots", { projectId: h.project.id, scriptId: script.id, episodeNumber: 1 });
  return { scriptId: script.id, content };
}

describe("the series document", () => {
  test("saved, added to, listed, and restored like the brief, the bible, and the script", async () => {
    const h = await spareKey();
    const projectId = h.project.id;
    assert.equal(
      await h.refused("microdrama_add_episode", { projectId, title: "The key", hook: "A key in the mailbox.", cliffhanger: "Not his either." }),
      "This series has no document yet. Save it first with microdrama_save_series (a logline and a premise), then add episodes.",
    );
    const roles = [
      { characterId: h.avery.id, role: "Finds the key; lives in 4B" },
      { characterId: h.jonah.id, role: "The neighbor across the hall who says it is not his" },
    ];
    const first = await h.ok<{ series: PluginPiece; created: boolean }>("microdrama_save_series", { projectId, series: { ...SERIES, cast: roles } });
    assert.equal(first.created, true);
    assert.equal(first.series.type, "series");
    assert.deepEqual(first.series.slots, {}, "a document has no slots");
    assert.deepEqual(first.series.body, { ...SERIES, cast: roles, episodes: [] });

    const added = await h.ok<{ series: PluginPiece; episode: { number: number } }>("microdrama_add_episode", { projectId, title: "The key", hook: "A key in the mailbox.", cliffhanger: "Not his either." });
    assert.equal(added.episode.number, 1);
    assert.equal(added.series.id, first.series.id);
    assert.match(
      await h.refused("microdrama_add_episode", { projectId, number: 1, title: "Again", hook: "h", cliffhanger: "c" }),
      /^Episode 1 is already in the outline \("The key"\)\. Change it with microdrama_save_series, or leave number out to add episode 2\.$/,
    );
    assert.equal(await h.refused("microdrama_save_series", { projectId, series: SERIES, revision: 0 }), "The series changed since you last read it. Read it again before saving.");

    const listed = await h.ok<{ current: number; versions: { version: number }[] }>("list_document_versions", { kind: "piece", subjectId: first.series.id });
    assert.deepEqual(listed.versions.map((version) => version.version), [1, 2]);
    assert.equal(listed.current, 2);
    await h.ok("restore_document_version", { kind: "piece", subjectId: first.series.id, version: 1 });
    const state = await h.ok<{ project: { id: string } }>("get_project_state", { projectId });
    assert.equal(state.project.id, projectId);
    assert.deepEqual(h.store.pieces.getRequired(first.series.id).body, { ...SERIES, cast: roles, episodes: [] }, "the restore brings back the outline without episode 1");
    const after = await h.ok<{ versions: { version: number }[] }>("list_document_versions", { kind: "piece", subjectId: first.series.id });
    assert.equal(after.versions.length, 3, "a restore saves the old version as the newest");
  });

  test("the cast names linked, unarchived characters; the tools refuse a project made in another App", async () => {
    const h = await spareKey();
    const projectId = h.project.id;
    const { character: stranger } = await h.ok<{ character: CharacterItem }>("save_character_bible", { bible: { ...jonahBible(), backstory: "Not linked to the series." } });
    assert.equal(
      await h.refused("microdrama_save_series", { projectId, series: { ...SERIES, cast: [{ characterId: stranger.id, role: "Unknown" }] } }),
      `The series cast names a character (${stranger.id}) that is not linked to this project. Link the character first (link_library_item), or take that role out of the cast.`,
    );
    await h.ok("archive_library_item", { itemId: h.jonah.id });
    assert.equal(
      await h.refused("microdrama_save_series", { projectId, series: { ...SERIES, cast: [{ characterId: h.jonah.id, role: "Neighbor" }] } }),
      "Jonah Pike is archived in the Library. Restore Jonah Pike (archive_library_item with restore true), or take Jonah Pike's role out of the cast.",
    );
    const ad = seedProject(h.store, h.now);
    assert.match(await h.refused("microdrama_save_series", { projectId: ad.id, series: SERIES }), /^This project was made in another App; this plugin works only in projects of its own Apps\.$/);
  });
});

describe("an episode's script and its piece", () => {
  test("talking beats name a speaker in frame; refusals name the beat and the character", async () => {
    const h = await spareKey();
    const projectId = h.project.id;
    const beats = episodeOne(h.avery.id, h.jonah.id);
    const noSpeaker = { ...beats[1], speakerId: undefined };
    assert.equal(
      await h.refused("save_script", { projectId, title: "The key", beats: [beats[0], noSpeaker, beats[2], beats[3]] }),
      "Beat 2 is a talking beat with no speaker. In an episode every talking beat names who speaks: set its speakerId to one of the linked characters (Avery Lane, Jonah Pike).",
    );
    assert.equal(
      await h.refused("save_script", { projectId, title: "The key", beats: [beats[0], { ...beats[1], inFrame: [h.avery.id] }, beats[2], beats[3]] }),
      "Beat 2's speaker, Jonah Pike, is not in frame. Add Jonah Pike to beat 2's inFrame, or make a character in frame the speaker.",
    );
    assert.match(await h.refused("save_script", { projectId, title: "The key", beats: [{ ...beats[0], purpose: "cta" }] }), /Beat 1's purpose "cta" does not belong in an episode\./);
    const { script } = await h.ok<{ script: { id: string; version: number } }>("save_script", { projectId, title: "The key", beats });
    await h.ok("archive_library_item", { itemId: h.jonah.id });
    assert.equal(
      await h.refused("save_script", { scriptId: script.id, baseVersion: script.version, projectId, title: "The key", beats }),
      "Beat 2 names Jonah Pike, who is archived in the Library. Restore Jonah Pike (archive_library_item with restore true), or take Jonah Pike out of beat 2.",
    );
    await h.ok("archive_library_item", { itemId: h.jonah.id, restore: true });
  });

  test("plan_shots makes numbered vertical episodes, listed in order, and refuses a number already used", async () => {
    const h = await spareKey();
    const projectId = h.project.id;
    const { scriptId, content } = await plannedEpisode(h);
    assert.equal(content.type, "episode");
    assert.equal(content.format, "9:16");
    assert.deepEqual(content.episode, { number: 1 });
    assert.equal(content.shots.length, 4);
    assert.match(await h.refused("plan_shots", { projectId, scriptId }), /^This script is episode 1's \("The key"\)\. Pass its contentId to bring it up to date/);
    const { script: second } = await h.ok<{ script: { id: string } }>("save_script", { projectId, title: "The lock", beats: episodeOne(h.avery.id, h.jonah.id).slice(0, 2) });
    assert.equal(
      await h.refused("plan_shots", { projectId, scriptId: second.id, episodeNumber: 1 }),
      'Episode 1 already has its shots planned ("The key"). Pass its contentId to bring it up to date, or choose another episodeNumber.',
    );
    const two = await h.ok<ContentPiece>("plan_shots", { projectId, scriptId: second.id });
    assert.deepEqual(two.episode, { number: 2 }, "the next number by default");
    const { script: third } = await h.ok<{ script: { id: string } }>("save_script", { projectId, title: "The door", beats: episodeOne(h.avery.id, h.jonah.id).slice(1, 2) });
    await h.ok<ContentPiece>("plan_shots", { projectId, scriptId: third.id, episodeNumber: 7 });
    const updated = await h.ok<ContentPiece>("plan_shots", { projectId, scriptId, contentId: content.id });
    assert.deepEqual(updated.episode, { number: 1 }, "bringing an episode up to date keeps its number");

    const state = await h.ok<{ episodes: { number: number; title: string; beatCount: number; totalSeconds: number }[] }>("get_project_state", { projectId });
    assert.deepEqual(state.episodes.map(({ number, title, beatCount, totalSeconds }) => [number, title, beatCount, totalSeconds]), [[1, "The key", 4, 14], [2, "The lock", 2, 7], [7, "The door", 1, 3]]);

    const ad = seedProject(h.store, h.now);
    const { script: adScript } = await h.ok<{ script: { id: string } }>("save_script", { projectId: ad.id, title: "Ad", beats: ridgelineBeats() });
    assert.equal(await h.refused("plan_shots", { projectId: ad.id, scriptId: adScript.id, episodeNumber: 1 }), "episodeNumber is for an episode of a Microdrama series; this project makes Ads.");
  });
});

describe("the tools follow each beat's cast", () => {
  test("stills take each in-frame character's sheet or face and body; clips and voice-overs take the speaker", async () => {
    const h = await spareKey();
    const projectId = h.project.id;
    // A sheet can be made for any linked character: Jonah's, from his face and body.
    const sheetCard = await h.ok<GenerationProposal>("generate_reference_sheet", { projectId, characterId: h.jonah.id, count: 1 });
    assert.deepEqual(sheetCard.references.map((reference) => reference.assetId), [h.jonah.face, h.jonah.body]);
    assert.deepEqual(sheetCard.target, { kind: "reference_sheet", characterId: h.jonah.id });
    const jonahSheet = await h.submit(sheetCard);
    await h.ok("approve", { kind: "sheet", projectId, characterId: h.jonah.id, assetId: jonahSheet });

    const { content } = await plannedEpisode(h);
    const still = (beatIndex: number) => h.ok<GenerationProposal>("compose_still", { contentId: content.id, beatIndex, count: 1 });
    type Still = Extract<NonNullable<GenerationProposal["spec"]>, { kind: "still" }>;

    const one = await still(1);
    assert.deepEqual(one.references.map((reference) => reference.assetId), [h.avery.face, h.avery.body]);
    const oneSpec = one.spec as Still;
    assert.deepEqual(oneSpec.cast?.map((member) => [member.name, member.wardrobe, member.speaks, member.character?.mode]), [["Avery Lane", AVERY_WARDROBE, true, "face"]]);
    assert.equal(oneSpec.visualCore, averyBible().visualCore);

    const two = await still(2);
    assert.deepEqual(two.references.map((reference) => reference.assetId), [jonahSheet]);
    assert.deepEqual((two.spec as Still).character, { mode: "sheet", image: 1, photographed: false });
    assert.equal((two.spec as Still).wardrobe, JONAH_WARDROBE);

    const three = await still(3);
    assert.deepEqual(three.references.map((reference) => reference.assetId), [h.avery.face, h.avery.body, jonahSheet]);
    const threeSpec = three.spec as Still;
    assert.deepEqual(threeSpec.cast?.map((member) => [member.name, member.speaks, member.character]), [
      ["Avery Lane", true, { mode: "face", face: 1, body: 2, photographed: false }],
      ["Jonah Pike", false, { mode: "sheet", image: 3, photographed: false }],
    ]);

    const four = await still(4);
    assert.deepEqual(four.references, [], "a b-roll beat with no one in frame shows no one, as before");
    assert.equal((four.spec as Still).cast, undefined);

    for (const [index, card] of [one, two, three, four].entries()) {
      await h.ok("approve", { kind: "still", contentId: content.id, beatIndex: index + 1, assetId: await h.submit(card) });
    }
    type Clip = Extract<NonNullable<GenerationProposal["spec"]>, { kind: "clip" }>;
    const clip = async (beatIndex: number) => (await h.ok<GenerationProposal>("generate_clip", { contentId: content.id, beatIndex })).spec as Clip;
    const clipTwo = await clip(2);
    assert.equal(clipTwo.character?.name, "Jonah Pike");
    assert.equal(clipTwo.character?.wardrobe, JONAH_WARDROBE);
    assert.deepEqual(clipTwo.cast?.map((member) => [member.name, member.speaks]), [["Jonah Pike", true]]);
    const clipThree = await clip(3);
    assert.equal(clipThree.character?.name, "Avery Lane", "the speaker is the clip's character");
    assert.deepEqual(clipThree.cast?.map((member) => [member.name, member.speaks]), [["Avery Lane", true], ["Jonah Pike", false]]);

    // Each speaker's own voice sample reads their lines.
    const samples: Record<string, string> = {};
    for (const character of [h.avery, h.jonah]) {
      const { assetIds } = await generateAssets(h.store, h.now, { projectId, kind: "audio" });
      await h.ok("select_reference", { characterId: character.id, slot: "voice", assetId: assetIds[0], archiveSiblings: false });
      samples[character.id] = assetIds[0];
    }
    const voice = (beatIndex: number) => h.ok<GenerationProposal>("generate_voice_over", { projectId, contentId: content.id, beatIndex, recipeId: "mock-text-to-speech" });
    assert.deepEqual((await voice(1)).references.map((reference) => reference.assetId), [samples[h.avery.id]]);
    assert.deepEqual((await voice(2)).references.map((reference) => reference.assetId), [samples[h.jonah.id]]);
    assert.deepEqual((await voice(4)).references.map((reference) => reference.assetId), [samples[h.jonah.id]], "a b-roll line is read by its speaker");
    assert.match(await h.refused("generate_voice_over", { projectId, contentId: content.id, read: true }), /An episode is made one clip per beat/);
  });

  test("a still that needs more reference images than any runnable recipe takes is refused with the count and the fix", async () => {
    const recipes = [...MOCK_RECIPES.filter((recipe) => recipe.capability !== "image_edit"), THREE_REFS];
    const h = await spareKey({ recipes });
    const { content } = await plannedEpisode(h);
    assert.equal(
      await h.refused("compose_still", { contentId: content.id, beatIndex: 3 }),
      "Beat 3's still needs 4 reference images (Avery Lane's face, Avery Lane's body, Jonah Pike's face, Jonah Pike's body), and the most any image edit recipe that can run here takes is 3. To make it fit, approve a reference sheet for Avery Lane in this project (one image in place of the face and the body), or approve a reference sheet for Jonah Pike in this project (one image in place of the face and the body), or show one character in this beat's frame.",
    );
    const sheet = await generateAssets(h.store, h.now, { projectId: h.project.id, target: { kind: "reference_sheet", characterId: h.avery.id } });
    await h.ok("approve", { kind: "sheet", projectId: h.project.id, characterId: h.avery.id, assetId: sheet.assetIds[0] });
    const fits = await h.ok<GenerationProposal>("compose_still", { contentId: content.id, beatIndex: 3 });
    assert.equal(fits.references.length, 3);
    assert.equal(fits.recipeId, THREE_REFS.id);
  });
});

describe("get_project_state for a series", () => {
  test("shows the cast with sheets and voices, each beat's cast by id and name, and the episodes", async () => {
    const h = await spareKey();
    const projectId = h.project.id;
    await h.ok("set_character_voice", { characterId: h.jonah.id, voice: { provider: "fishaudio", id: "0123456789abcdef0123456789abcdef", label: "Calm narrator" } });
    const { scriptId, content } = await plannedEpisode(h);
    type State = {
      cast: { characterId: string; name: string; archived: boolean; wardrobe: string | null; sheet: { state: string; assetId: string | null }; faceAssetId: string | null; voice: { hosted: { label: string } | null; sampleAssetId: string | null } }[];
      beatCasts: { scriptId: string; contentId: string | null; beats: { beatIndex: number; inFrame: { name: string }[]; speaker: { characterId: string; name: string } | null; named: boolean; problem: string | null }[] }[];
      episodes: { number: number; contentId: string }[];
      summaries: { contentId: string; episode?: { number: number } }[];
    };
    const state = await h.ok<State>("get_project_state", { projectId });
    assert.deepEqual(
      state.cast.map((member) => [member.name, member.archived, member.wardrobe, member.sheet.state, member.faceAssetId, member.voice.hosted?.label ?? null]),
      [
        ["Avery Lane", false, AVERY_WARDROBE, "none", h.avery.face, null],
        ["Jonah Pike", false, JONAH_WARDROBE, "none", h.jonah.face, "Calm narrator"],
      ],
    );
    const [scriptCast] = state.beatCasts;
    assert.equal(scriptCast.scriptId, scriptId);
    assert.equal(scriptCast.contentId, content.id);
    assert.deepEqual(
      scriptCast.beats.map((beat) => [beat.beatIndex, beat.inFrame.map((entry) => entry.name), beat.speaker?.name ?? null, beat.named]),
      [
        [1, ["Avery Lane"], "Avery Lane", true],
        [2, ["Jonah Pike"], "Jonah Pike", true],
        [3, ["Avery Lane", "Jonah Pike"], "Avery Lane", true],
        [4, [], "Jonah Pike", true],
      ],
    );
    assert.deepEqual(state.episodes.map((episode) => [episode.number, episode.contentId]), [[1, content.id]]);
    assert.deepEqual(state.summaries.find((summary) => summary.contentId === content.id)?.episode, { number: 1 });

    await h.ok("archive_library_item", { itemId: h.jonah.id });
    const archived = await h.ok<State>("get_project_state", { projectId });
    assert.equal(archived.beatCasts[0].beats[1].problem, "Beat 2 names Jonah Pike, who is archived in the Library. Restore Jonah Pike (archive_library_item with restore true), or take Jonah Pike out of beat 2.");
    assert.match(await h.refused("compose_still", { contentId: content.id, beatIndex: 2 }), /^Beat 2 names Jonah Pike, who is archived/);
  });

  test("unlinking a character a beat names is refused, naming the script, the beat, and the character", async () => {
    const h = await spareKey();
    await plannedEpisode(h);
    assert.equal(
      await h.refused("unlink_library_item", { projectId: h.project.id, itemId: h.jonah.id }),
      'Beat 2 of "The key" names Jonah Pike (in frame and speaking). Change that beat\'s cast in the script before unlinking Jonah Pike.',
    );
  });
});

describe("an Ad, a Video, and a Social Post are unchanged", () => {
  test("an Ad's records and get_project_state carry no cast, episode, or series keys", async () => {
    const h = harness();
    const project = seedProject(h.store, h.now);
    await castCharacter(h, project.id, averyBible(), AVERY_WARDROBE);
    const { script } = await h.ok<{ script: { id: string } }>("save_script", { projectId: project.id, title: "Cold all day", beats: ridgelineBeats() });
    const content = await h.ok<ContentPiece>("plan_shots", { projectId: project.id, scriptId: script.id });
    assert.equal(content.type, "ad");
    const stored = JSON.stringify([h.store.content.getRequired(content.id), h.store.scripts.getRequired(script.id)]);
    for (const key of ["episode", "inFrame", "speakerId", "cast"]) assert.equal(stored.includes(`"${key}"`), false, key);
    const state = await h.ok<Record<string, unknown>>("get_project_state", { projectId: project.id });
    for (const key of ["cast", "beatCasts", "episodes"]) assert.equal(key in state, false, key);
    const card = await h.ok<GenerationProposal>("compose_still", { contentId: content.id, beatIndex: 1, count: 1 });
    assert.equal(JSON.stringify(card.spec).includes('"cast"'), false, "an Ad still's spec has no cast");
    // No beat names a cast, so unlinking the character is not refused for it (no still is approved yet).
    await h.ok("unlink_library_item", { projectId: project.id, itemId: h.store.library.listLinks(project.id)[0].itemId });
  });

  test("a Video's records and a Social Post's project view carry no cast or episode keys", async () => {
    const h = harness();
    const { project: studio } = startProject(h.tools, { name: "Carry-on video", appId: "video-studio" });
    await castCharacter(h, studio.id, averyBible(), AVERY_WARDROBE);
    const beats = ridgelineBeats().map((beat) => ({ ...beat, purpose: beat.type === "talking" ? "point" : "proof" }) as BeatInput);
    const { script } = await h.ok<{ script: { id: string } }>("save_script", { projectId: studio.id, title: "Carry-on", beats });
    const video = await h.ok<ContentPiece>("plan_shots", { projectId: studio.id, scriptId: script.id });
    assert.equal(video.type, "video");
    const stored = JSON.stringify([h.store.content.getRequired(video.id), h.store.scripts.getRequired(script.id)]);
    for (const key of ["episode", "inFrame", "speakerId", "cast"]) assert.equal(stored.includes(`"${key}"`), false, key);
    const videoState = await h.ok<Record<string, unknown>>("get_project_state", { projectId: studio.id });
    for (const key of ["cast", "beatCasts", "episodes"]) assert.equal(key in videoState, false, key);
    const { project: post } = startProject(h.tools, { name: "Cup holder post", appId: "social-post" });
    const postState = await h.ok<Record<string, unknown>>("get_project_state", { projectId: post.id });
    for (const key of ["cast", "beatCasts", "episodes"]) assert.equal(key in postState, false, key);
  });

  test("an Ad whose beats name a cast shows it, without the episode rules", async () => {
    const h = harness();
    const project = seedProject(h.store, h.now);
    const avery = await castCharacter(h, project.id, averyBible(), AVERY_WARDROBE);
    const jonah = await castCharacter(h, project.id, jonahBible(), JONAH_WARDROBE);
    const beats = ridgelineBeats();
    beats[0] = { ...beats[0], inFrame: [avery.id, jonah.id], speakerId: jonah.id };
    const { script } = await h.ok<{ script: { id: string } }>("save_script", { projectId: project.id, title: "Two neighbors", beats });
    const state = await h.ok<{ cast: unknown[]; beatCasts: { beats: { named: boolean }[] }[]; episodes?: unknown }>("get_project_state", { projectId: project.id });
    assert.equal(state.cast.length, 2);
    assert.deepEqual(state.beatCasts[0].beats.map((beat) => beat.named), [true, false, false, false]);
    assert.equal("episodes" in state, false);
    const content = await h.ok<ContentPiece>("plan_shots", { projectId: project.id, scriptId: script.id });
    const card = await h.ok<GenerationProposal>("compose_still", { contentId: content.id, beatIndex: 1, count: 1 });
    assert.deepEqual(card.references.map((reference) => reference.assetId), [avery.face, avery.body, jonah.face, jonah.body]);
  });
});

describe("the tools offered", () => {
  test("the assistant in a series is offered the workspace tools, its steps' roster tools, and the two plugin tools", () => {
    const offered = agentToolsFor("episode").map((tool) => tool.name);
    for (const name of ["get_project_state", "microdrama_save_series", "microdrama_add_episode", "save_character_bible", "set_character_voice", "generate_reference_sheet", "save_script", "plan_shots", "compose_still", "generate_clip", "generate_voice_over", "assemble_ad", "list_document_versions", "restore_document_version"]) {
      assert.ok(offered.includes(name), `${name} is offered`);
    }
    for (const name of ["derive_short", "set_reframe", "generate_take", "transcribe_take", "save_edl", "start_quick_ad", "delete_asset_everywhere", "submit_proposal", "social_post_save_copy"]) {
      assert.equal(offered.includes(name), false, `${name} is not offered`);
    }
    assert.ok(ROSTER_TOOLS.some((tool) => tool.name === "microdrama_add_episode"));
    assert.equal(AGENT_TOOLS.some((tool) => tool.name.startsWith("microdrama_")), false, "an Ad project's offer is unchanged");
  });

  test("the MCP server lists the plugin's three tools without the spend or delete flags", async () => {
    const h = harness();
    const server = createMcpServer(h.tools, { log: () => undefined, permissions: { spend: false, delete: false } });
    const client = new Client({ name: "test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    cleanups.push(async () => {
      await client.close();
      await server.close();
    });
    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name);
    assert.deepEqual(names.slice(-3), ["microdrama_save_series", "microdrama_add_episode", "microdrama_link_script"]);
    const save = tools.find((tool) => tool.name === "microdrama_save_series")!;
    assert.equal(save.inputSchema.type, "object");
  });
});
