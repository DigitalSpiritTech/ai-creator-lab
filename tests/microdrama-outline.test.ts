/**
 * The Microdrama server gaps (A49), through the real tools and store: a script tied to its outlined
 * episode before its shots are planned (`microdrama_link_script`, `get_project_state.outline` and
 * `scriptEpisodes`, `plan_shots` reading the link), a refused series save answered in plain sentences
 * with each field's path, one title per episode (the outline's), the cast's state on the assistant's
 * view, and an Ad, a Video, a Short, and a Social Post unchanged.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterEach, describe, test } from "node:test";
import { z } from "zod";
import type { ContentPiece } from "@creator-lab/core/domain/content";
import type { ServiceFailure } from "@creator-lab/core/domain/failure";
import type { CharacterItem } from "@creator-lab/core/domain/library";
import type { PluginPiece } from "@creator-lab/core/domain/piece";
import { BeatInputSchema, type BeatInput } from "@creator-lab/core/domain/script";
import type { AssistantView } from "@creator-lab/core/registry";
import { microdramaStage } from "@creator-lab/content-microdrama/assistant";
import { SOCIAL_POST_APP } from "@creator-lab/content-social-post";
import { serverPlugins } from "@/plugins/server";
import { pluginState, projectAssistant } from "@/server/agent/plugin-stage";
import { errorResponse } from "@/server/http";
import { type ToolContext, callTool, createGenerationContext } from "@/server/tools";
import { startProject } from "@/server/tools/project";
import { averyBible, clock, generateAssets, jonahBible, seedProject, tempStore } from "./support/domain-fixtures";

const workflowsDir = fileURLToPath(new URL("../packages/recipes/workflows", import.meta.url));
const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function harness() {
  const context = tempStore();
  cleanups.push(context.cleanup);
  const now = clock();
  const tools: ToolContext = { store: context.store, now, newId: randomUUID, generation: createGenerationContext(context.store, { workflowsDir }) };
  const ok = async <T = Record<string, unknown>>(name: string, input: unknown): Promise<T> => {
    const result = await callTool(tools, name, input);
    if (!result.ok) assert.fail(`${name} failed: ${result.failure.code} ${result.failure.message}`);
    return result.output as T;
  };
  const failure = async (name: string, input: unknown): Promise<ServiceFailure> => {
    const result = await callTool(tools, name, input);
    assert.equal(result.ok, false, `${name} should be refused`);
    return result.ok ? { code: "invalid", message: "" } : result.failure;
  };
  const refused = async (name: string, input: unknown) => (await failure(name, input)).message;
  return { ...context, now, tools, ok, failure, refused };
}

type Harness = ReturnType<typeof harness>;

async function castCharacter(h: Harness, projectId: string, bible: ReturnType<typeof averyBible>, wardrobe?: string) {
  const { character } = await h.ok<{ character: CharacterItem }>("save_character_bible", { projectId, ...(wardrobe ? { wardrobe } : {}), bible });
  return character.id;
}

function episodeBeats(avery: string, jonah: string, line = "This key is not mine."): BeatInput[] {
  return [
    { type: "talking", purpose: "hook", spokenLine: line, onScreenText: "", visual: "Avery holds up a brass key by her mailbox.", setting: "apartment hallway", productVisible: false, durationSeconds: 3, inFrame: [avery], speakerId: avery },
    { type: "talking", purpose: "cliffhanger", spokenLine: "Not mine either.", onScreenText: "", visual: "Jonah leans in his doorway across the hall.", setting: "apartment hallway", productVisible: false, durationSeconds: 3, inFrame: [jonah], speakerId: jonah },
  ];
}

const SERIES = {
  logline: "A key that belongs to no one opens a door neither neighbor knew about.",
  premise: "Avery finds a key that is not hers in her mailbox, and Jonah, her neighbor across the hall, says it is not his either.",
};
const OUTLINE = [
  { number: 1, title: "The key", hook: "A key in the mailbox.", cliffhanger: "Not his either." },
  { number: 2, title: "The door", hook: "The key fits a door with no number.", cliffhanger: "Someone is inside." },
];

/** "The Spare Key" with Avery Lane and Jonah Pike linked, the series saved with episodes 1 and 2 outlined. */
async function spareKey() {
  const h = harness();
  const { project } = startProject(h.tools, { name: "The Spare Key", appId: "microdrama" });
  const avery = await castCharacter(h, project.id, averyBible(), "Oatmeal knit sweater and jeans");
  const jonah = await castCharacter(h, project.id, jonahBible());
  const roles = [
    { characterId: avery, role: "Finds the key; lives in 4B" },
    { characterId: jonah, role: "The neighbor across the hall" },
  ];
  const { series } = await h.ok<{ series: PluginPiece }>("microdrama_save_series", { projectId: project.id, series: { ...SERIES, cast: roles, episodes: OUTLINE } });
  const script = async (title: string, line?: string) => (await h.ok<{ script: { id: string; version: number } }>("save_script", { projectId: project.id, title, beats: episodeBeats(avery, jonah, line) })).script;
  const state = () => h.ok<{ outline?: unknown[]; scriptEpisodes?: unknown[]; contents: ContentPiece[]; episodes?: { number: number; title: string }[] }>("get_project_state", { projectId: project.id });
  const seriesBody = () => h.store.pieces.getRequired(series.id).body as { episodes: { number: number; title: string; scriptId?: string }[] };
  return { ...h, project, avery, jonah, roles, seriesId: series.id, script, state, seriesBody };
}

describe("a script tied to its outlined episode before its shots are planned (A49)", () => {
  test("microdrama_link_script stores the link in the outline; get_project_state shows it per outlined episode and per script; plan_shots takes the episode's number and title from it", async () => {
    const s = await spareKey();
    // Titled unlike the outline on purpose: the link is exact, not a title match.
    const draft = await s.script("Ep. 2 draft");
    const stored = s.store.database.prepare("SELECT data FROM scripts WHERE id = ?").get(draft.id) as { data: string };
    const linked = await s.ok<{ series: PluginPiece; episode: { number: number; scriptId?: string } }>("microdrama_link_script", { projectId: s.project.id, episodeNumber: 2, scriptId: draft.id });
    assert.equal(linked.episode.scriptId, draft.id);
    assert.equal(s.seriesBody().episodes[1].scriptId, draft.id, "stored on the outline's episode in the series document");
    assert.deepEqual(s.store.database.prepare("SELECT data FROM scripts WHERE id = ?").get(draft.id), stored, "the script record is untouched");
    let view = await s.state();
    assert.deepEqual(view.outline, [
      { number: 1, title: "The key", scriptId: null, scriptVersion: null, contentId: null },
      { number: 2, title: "The door", scriptId: draft.id, scriptVersion: 1, contentId: null },
    ]);
    assert.deepEqual(view.scriptEpisodes, [{ scriptId: draft.id, title: "Ep. 2 draft", version: 1, episodeNumber: 2, contentId: null }]);

    // plan_shots without episodeNumber plans it as episode 2, titled as the outline says.
    const planned = await s.ok<ContentPiece>("plan_shots", { projectId: s.project.id, scriptId: draft.id });
    assert.deepEqual(planned.episode, { number: 2 });
    assert.equal(planned.title, "The door");
    view = await s.state();
    assert.deepEqual(view.outline![1], { number: 2, title: "The door", scriptId: draft.id, scriptVersion: 1, contentId: planned.id });
    assert.deepEqual(view.scriptEpisodes, [{ scriptId: draft.id, title: "Ep. 2 draft", version: 1, episodeNumber: 2, contentId: planned.id }]);

    // An unlinked script planned without a number skips the numbers kept for linked scripts.
    const first = await s.script("The key");
    const third = await s.script("Third");
    await s.ok("microdrama_link_script", { projectId: s.project.id, episodeNumber: 1, scriptId: first.id });
    const next = await s.ok<ContentPiece>("plan_shots", { projectId: s.project.id, scriptId: third.id });
    assert.equal(next.episode?.number, 3, "1 is kept for its linked script, 2 is planned");
    assert.equal(next.title, "Third", "an episode not in the outline keeps the script's title, as before");
  });

  test("a link the project cannot keep is refused in plain words, and a whole-series save keeps links it leaves out", async () => {
    const s = await spareKey();
    const one = await s.script("The key");
    const two = await s.script("The door");
    await s.ok("microdrama_link_script", { projectId: s.project.id, episodeNumber: 1, scriptId: one.id });
    assert.equal(await s.refused("microdrama_link_script", { projectId: s.project.id, episodeNumber: 2, scriptId: one.id }), `"The key" is linked to episodes 1 and 2; each episode has its own script. Link it to one of them.`);
    assert.equal(await s.refused("microdrama_link_script", { projectId: s.project.id, episodeNumber: 3, scriptId: two.id }), "Episode 3 is not in the outline. Add it first (microdrama_add_episode), then link its script.");
    const stranger = randomUUID();
    assert.equal(
      await s.refused("microdrama_link_script", { projectId: s.project.id, episodeNumber: 2, scriptId: stranger }),
      `Episode 2's script (${stranger}) is not a script of this series. Save the episode's script first (save_script), then link it with its scriptId.`,
    );
    // plan_shots follows the link and refuses a number that disagrees with it.
    assert.equal(
      await s.refused("plan_shots", { projectId: s.project.id, scriptId: one.id, episodeNumber: 2 }),
      "This script is linked to episode 1 in the outline. Leave episodeNumber out to plan it as episode 1, or link it to episode 2 first (microdrama_link_script).",
    );
    assert.equal(
      await s.refused("plan_shots", { projectId: s.project.id, scriptId: two.id, episodeNumber: 1 }),
      `Episode 1 is linked to another script ("The key") in the outline. Plan that script, or link this one to episode 1 first (microdrama_link_script).`,
    );
    // Once planned, the episode and its script stay together.
    await s.ok("plan_shots", { projectId: s.project.id, scriptId: one.id });
    await s.ok("microdrama_link_script", { projectId: s.project.id, episodeNumber: 1, scriptId: null });
    assert.equal(s.seriesBody().episodes[0].scriptId, undefined, "null unlinks");
    assert.equal((await s.state()).outline![0] && ((await s.state()).outline![0] as { scriptId: string }).scriptId, one.id, "the planned piece still names its script");
    assert.equal(
      await s.refused("microdrama_link_script", { projectId: s.project.id, episodeNumber: 1, scriptId: two.id }),
      `Episode 1's shots are planned from "The key", so its script is that one. Link that script to episode 1, or leave episode 1's script as it is.`,
    );
    assert.equal(
      await s.refused("microdrama_link_script", { projectId: s.project.id, episodeNumber: 2, scriptId: one.id }),
      `"The key" is already planned as episode 1, so it cannot be episode 2's script. Link it to episode 1, or write episode 2 its own script.`,
    );
    // A whole-document save without scriptId keeps the link; add_episode can take one.
    await s.ok("microdrama_link_script", { projectId: s.project.id, episodeNumber: 2, scriptId: two.id });
    await s.ok("microdrama_save_series", { projectId: s.project.id, series: { ...SERIES, cast: s.roles, episodes: OUTLINE } });
    assert.equal(s.seriesBody().episodes[1].scriptId, two.id);
    const three = await s.script("The room");
    const added = await s.ok<{ episode: { number: number; scriptId?: string } }>("microdrama_add_episode", { projectId: s.project.id, title: "The room", hook: "h", cliffhanger: "c", scriptId: three.id });
    assert.deepEqual([added.episode.number, added.episode.scriptId], [3, three.id]);
  });

  test("restoring a series version is checked against the planned episodes too", async () => {
    const s = await spareKey();
    const one = await s.script("The key");
    const two = await s.script("The door");
    await s.ok("microdrama_link_script", { projectId: s.project.id, episodeNumber: 1, scriptId: two.id });
    const linkedVersion = (await s.ok<{ current: number }>("list_document_versions", { kind: "piece", subjectId: s.seriesId })).current;
    await s.ok("microdrama_link_script", { projectId: s.project.id, episodeNumber: 1, scriptId: null });
    await s.ok("plan_shots", { projectId: s.project.id, scriptId: one.id, episodeNumber: 1 });
    assert.match(await s.refused("restore_document_version", { kind: "piece", subjectId: s.seriesId, version: linkedVersion }), /^Episode 1's shots are planned from "The key", so its script is that one\./);
  });
});

describe("a refused series save answers in plain sentences (A49)", () => {
  test("each field named as a person would, with its path in failure.fields", async () => {
    const s = await spareKey();
    const title = await s.failure("microdrama_save_series", { projectId: s.project.id, series: { ...SERIES, episodes: [{ number: 1, title: " ", hook: "h", cliffhanger: "c" }] } });
    assert.deepEqual(title, { code: "invalid", message: "Episode 1 needs a title.", fields: [{ path: ["series", "episodes", 0, "title"], message: "Episode 1 needs a title." }] });
    const several = await s.failure("microdrama_save_series", { projectId: s.project.id, series: { logline: "", premise: "x".repeat(2001), episodes: [{ number: 4, title: "The lock", hook: "", cliffhanger: "c" }] } });
    assert.deepEqual(several.fields, [
      { path: ["series", "logline"], message: "The series needs a logline (the series in one sentence)." },
      { path: ["series", "premise"], message: "The premise is too long: at most 2000 characters." },
      { path: ["series", "episodes", 0, "hook"], message: "Episode 4 needs a hook (what grabs the viewer in the first three seconds)." },
    ]);
    assert.equal(several.message, several.fields!.map((field) => field.message).join(" "));
    assert.doesNotMatch(several.message, /✖|→/);
    const cast = await s.failure("microdrama_save_series", { projectId: s.project.id, series: { ...SERIES, cast: [{ characterId: s.avery, role: "" }, { characterId: s.avery, role: "Again" }] } });
    assert.deepEqual(cast.fields, [
      { path: ["series", "cast", 0, "role"], message: "Role 1 in the cast needs a role (who the character is in the story)." },
      { path: ["series", "cast"], message: "Give each character one role in the cast." },
    ]);
    const numbers = await s.failure("microdrama_save_series", { projectId: s.project.id, series: { ...SERIES, episodes: [{ number: 0, title: "t", hook: "h", cliffhanger: "c" }], extra: 1 } });
    assert.deepEqual(numbers.fields, [
      { path: ["series", "episodes", 0, "number"], message: "The outline's episode at position 1 needs a number from 1 to 99." },
      { path: ["series"], message: "The series has a field a series does not keep: extra." },
    ]);
    const episode = await s.failure("microdrama_add_episode", { projectId: s.project.id, title: "The room", hook: "h", cliffhanger: "", number: 3 });
    assert.deepEqual(episode.fields, [{ path: ["cliffhanger"], message: "Episode 3 needs a cliffhanger (how it ends on an open question)." }]);
    const link = await s.failure("microdrama_link_script", { projectId: s.project.id, episodeNumber: 100, scriptId: null });
    assert.deepEqual(link.fields, [{ path: ["episodeNumber"], message: "The episode needs an episode number from 1 to 99." }]);
  });

  test("the HTTP answer carries the fields beside the sentence; a failure without fields answers as before", async () => {
    const answer = errorResponse({ code: "invalid", message: "Episode 1 needs a title.", fields: [{ path: ["series", "episodes", 0, "title"], message: "Episode 1 needs a title." }] });
    assert.equal(answer.status, 400);
    assert.deepEqual(await answer.json(), { error: "Episode 1 needs a title.", fields: [{ path: ["series", "episodes", 0, "title"], message: "Episode 1 needs a title." }] });
    assert.deepEqual(await errorResponse({ code: "invalid", message: "Plain." }).json(), { error: "Plain." });
  });

  test("a core tool's refused input answers with the schema's text, as before, and no fields", async () => {
    const h = harness();
    const project = seedProject(h.store, h.now);
    const refused = await h.failure("save_script", { projectId: project.id, title: "", beats: [] });
    const expected = z.prettifyError(z.object({ projectId: z.string(), title: z.string().trim().min(1) }).safeParse({ projectId: project.id, title: "" }).error!);
    assert.equal(refused.fields, undefined);
    assert.equal(refused.message, expected);
  });
});

describe("one title per episode: the outline's (A49)", () => {
  test("renaming an outlined episode renames its planned piece, a restore renames it back, and plan_shots refuses another title", async () => {
    const s = await spareKey();
    const one = await s.script("Draft one");
    assert.equal(
      await s.refused("plan_shots", { projectId: s.project.id, scriptId: one.id, episodeNumber: 1, title: "Something else" }),
      `Episode 1 is titled "The key" in the outline, and an episode has one title. Leave title out, or rename the episode in the outline (microdrama_save_series); its planned episode follows.`,
    );
    const planned = await s.ok<ContentPiece>("plan_shots", { projectId: s.project.id, scriptId: one.id, episodeNumber: 1, title: "The key" });
    assert.equal(planned.title, "The key");
    const before = (await s.ok<{ current: number }>("list_document_versions", { kind: "piece", subjectId: s.seriesId })).current;
    await s.ok("microdrama_save_series", { projectId: s.project.id, series: { ...SERIES, cast: s.roles, episodes: [{ ...OUTLINE[0], title: "The spare key" }, OUTLINE[1]] } });
    assert.equal(s.store.content.getRequired(planned.id).title, "The spare key");
    let view = await s.state();
    assert.equal(view.episodes![0].title, "The spare key");
    assert.equal((view.outline![0] as { title: string }).title, "The spare key");
    await s.ok("restore_document_version", { kind: "piece", subjectId: s.seriesId, version: before });
    view = await s.state();
    assert.equal(s.store.content.getRequired(planned.id).title, "The key", "the restored outline's title");
    assert.equal(view.episodes![0].title, "The key");
  });

  test("outlining an episode already planned under another title gives it the outline's title", async () => {
    const s = await spareKey();
    const loose = await s.script("Bonus");
    const planned = await s.ok<ContentPiece>("plan_shots", { projectId: s.project.id, scriptId: loose.id, episodeNumber: 5 });
    assert.equal(planned.title, "Bonus");
    await s.ok("microdrama_add_episode", { projectId: s.project.id, number: 5, title: "The landlord", hook: "h", cliffhanger: "c" });
    assert.equal(s.store.content.getRequired(planned.id).title, "The landlord");
  });
});

describe("the assistant's view carries the cast's state (A49)", () => {
  test("a series' stage sees face, body, wardrobe, sheet, and voice per linked character", async () => {
    const s = await spareKey();
    // Avery: face locked, body candidates waiting, a wardrobe, no sheet. Jonah: nothing yet, a hosted voice.
    const face = await generateAssets(s.store, s.now, { projectId: s.project.id, target: { kind: "character_reference", characterId: s.avery, slot: "face" } });
    await s.ok("select_reference", { characterId: s.avery, slot: "face", assetId: face.assetIds[0] });
    const bodies = await generateAssets(s.store, s.now, { projectId: s.project.id, target: { kind: "character_reference", characterId: s.avery, slot: "body" }, count: 2 });
    await s.ok("set_character_voice", { characterId: s.jonah, voice: { provider: "fishaudio", id: "bf322df2096a46f18c579d0baa36f41d", label: "Adrian" } });
    const resolved = projectAssistant(s.store, s.project.id)!;
    let seen: AssistantView | undefined;
    const { lines } = await pluginState(s.tools, s.project.id, { ...resolved, assistant: { ...resolved.assistant, stage: (view) => ((seen = view), resolved.assistant.stage(view)) } });
    // Each cast member's voice also carries the voice a read would be made in now (A51).
    assert.equal(seen!.cast![0].voice.wouldRead?.source, "none");
    assert.equal(seen!.cast![1].voice.wouldRead?.source, "unavailable", "offline, nothing here reads Adrian");
    assert.deepEqual(seen!.cast, [
      {
        characterId: s.avery,
        name: "Avery Lane",
        archived: false,
        wardrobeOptions: averyBible().wardrobeDefaults,
        face: { state: "locked", assetId: face.assetIds[0], candidateIds: [] },
        body: { state: "candidates", assetId: null, candidateIds: seen!.cast![0].body.candidateIds },
        wardrobe: "Oatmeal knit sweater and jeans",
        sheet: { state: "none", assetId: null, candidateIds: [] },
        voice: { hosted: null, sampleAssetId: null, wouldRead: seen!.cast![0].voice.wouldRead },
      },
      {
        characterId: s.jonah,
        name: "Jonah Pike",
        archived: false,
        wardrobeOptions: jonahBible().wardrobeDefaults,
        face: { state: "none", assetId: null, candidateIds: [] },
        body: { state: "none", assetId: null, candidateIds: [] },
        wardrobe: null,
        sheet: { state: "no_wardrobe", assetId: null, candidateIds: [] },
        voice: { hosted: { provider: "fishaudio", id: "bf322df2096a46f18c579d0baa36f41d", label: "Adrian" }, sampleAssetId: null, wouldRead: seen!.cast![1].voice.wouldRead },
      },
    ]);
    assert.deepEqual([...seen!.cast![0].body.candidateIds].sort(), [...bodies.assetIds].sort());
    // The drama director's stage writes the Cast lines from the field (C23); without it, none.
    assert.match(lines.join("\n"), /Cast \(each linked character, what it has, and its next step\):\n {2}Avery Lane \(characterId [0-9a-f-]{36}\): face locked .*; body not locked; .*Next: 2 body candidates are waiting/);
    const withoutCast: AssistantView = { ...seen! };
    delete withoutCast.cast;
    assert.ok(!microdramaStage(withoutCast).state.some((line) => line.startsWith("Cast (") || line.startsWith("Cast:")));
  });

  test("a Social Post's stage gets no cast field, and its state block is as before", async () => {
    const h = harness();
    const { project } = startProject(h.tools, { name: "Launch post", appId: SOCIAL_POST_APP.id });
    const resolved = projectAssistant(h.store, project.id)!;
    let seen: AssistantView | undefined;
    const lines = await pluginState(h.tools, project.id, { ...resolved, assistant: { ...resolved.assistant, stage: (view) => ((seen = view), resolved.assistant.stage(view)) } });
    assert.equal("cast" in seen!, false);
    assert.deepEqual(lines, await pluginState(h.tools, project.id, resolved));
  });
});

describe("an Ad, a Video, and a Short unchanged (A49)", () => {
  test("no outline in their project view, plan_shots titles as before, and their script records keep their shape", async () => {
    const h = harness();
    const ad = seedProject(h.store, h.now);
    const beats = [{ type: "talking", purpose: "hook", spokenLine: "It was still cold at five.", visual: "Avery holds the bottle up.", setting: "a kitchen", durationSeconds: 4 }].map((beat) => BeatInputSchema.parse(beat));
    const { script } = await h.ok<{ script: { id: string } }>("save_script", { projectId: ad.id, title: "Cold all day", beats });
    const row = h.store.database.prepare("SELECT data FROM scripts WHERE id = ?").get(script.id) as { data: string };
    assert.deepEqual(Object.keys(JSON.parse(row.data)), ["id", "projectId", "title", "version", "beats", "createdAt", "updatedAt"]);
    const content = await h.ok<ContentPiece>("plan_shots", { projectId: ad.id, scriptId: script.id, title: "Launch" });
    assert.equal(content.title, "Launch");
    assert.equal(content.episode, undefined);
    const state = await h.ok<Record<string, unknown>>("get_project_state", { projectId: ad.id });
    for (const key of ["outline", "scriptEpisodes", "episodes"]) assert.equal(key in state, false, key);
    const { project: studio } = startProject(h.tools, { name: "Carry-on video", appId: "video-studio" });
    const videoState = await h.ok<Record<string, unknown>>("get_project_state", { projectId: studio.id });
    assert.equal("outline" in videoState, false);
    assert.equal(
      (await h.failure("plan_shots", { projectId: ad.id, scriptId: script.id, episodeNumber: 1 })).message,
      "episodeNumber is for an episode of a Microdrama series; this project makes Ads.",
    );
    // A Short is planned by derive_short, never through the outline: only an episode piece type keeps one.
    assert.equal(serverPlugins.pieceType("social-post")?.outline, undefined);
  });
});
