/**
 * D25: the Microdrama panels. The series form (logline, premise, each linked character's role by
 * name, each outlined episode) and where a server refusal lands; the episode list (planned, script
 * written, outlined with no script) and the next episode after an export; the cast on the Assets
 * tab; on each beat, who is in frame and who speaks, with the rules said before the save exactly
 * when the server would refuse, and the server's sentence on the beat it names; the shots board's
 * cast line, two-person mark, and the place kept for the read; the episode export. Also proof that
 * an Ad's and a Video's panels render as before (no cast controls, their own purposes and builds).
 *
 * The views rendered here come from the real tools and store (`get_project_state`) on "The Spare
 * Key" with Avery Lane and Jonah Pike, the invented series and people in docs/PRODUCT.md.
 */
import assert from "node:assert/strict";
import { plain } from "@/lib/client/plain";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterEach, describe, test } from "node:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MICRODRAMA_CONTENT_TYPE, MICRODRAMA_PANELS, MICRODRAMA_TOOLS } from "@creator-lab/content-microdrama";
import type { Series } from "@creator-lab/content-microdrama/series";
import { checkScriptCast } from "@creator-lab/core/domain/cast";
import { type ContentPiece, PURPOSES } from "@creator-lab/core/domain/content";
import type { CharacterItem } from "@creator-lab/core/domain/library";
import type { BeatInput } from "@creator-lab/core/domain/script";
import { VIDEO_STUDIO_APP } from "@creator-lab/content-video";
import { EpisodeExportTab, NextEpisode } from "@/components/microdrama/episode-export";
import { SeriesPanel } from "@/components/microdrama/series-panel";
import { AssetsTab, CastAssetsTab } from "@/components/project/assets-tab";
import { ExportTab } from "@/components/project/export-tab";
import { ProjectContext, type ProjectContextValue } from "@/components/project/project-context";
import { BeatCastControls, ScriptTab, purposesFor } from "@/components/project/script-tab";
import { ShotsTab, castLine, pieceOptionLabel } from "@/components/project/shots-tab";
import { jobPlaces } from "@/lib/client/job-toasts";
import {
  type CastChoice,
  MICRODRAMA_COPY,
  castChoices,
  checkBeatCast,
  episodeRows,
  nextEpisodeAfter,
  nextNumber,
  nextSpeaker,
  planChoices,
  refusedBeat,
  seriesDraft,
  placeEpisodeErrors,
  placeSeriesErrors,
  seriesFromDraft,
  toggleInFrame,
} from "@/lib/client/microdrama";
import { toolPlaces } from "@/lib/client/tool-toasts";
import type { ProjectView } from "@/lib/client/types";
import { totalsProblem, pieceTotals, pieceTypeOf } from "@/lib/client/video";
import { appPlugins } from "@/plugins/panels";
import { appChoices } from "@/plugins/registry";
import { type ToolContext, callTool, createGenerationContext } from "@/server/tools";
import { startProject } from "@/server/tools/project";
import { averyBible, clock, generateAssets, jonahBible, ridgelineBeats, seedProject, tempStore } from "./support/domain-fixtures";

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
    if (!result.ok) assert.fail(`${name} failed: ${result.failure.message}`);
    return result.output as T;
  };
  /** A refusal as the server gives it: the sentence and, from the Microdrama tools, the fields it names. */
  const failure = async (name: string, input: unknown) => {
    const result = await callTool(tools, name, input);
    assert.equal(result.ok, false, `${name} should be refused`);
    return result.ok ? { message: "", fields: [] } : { message: result.failure.message, fields: result.failure.fields ?? [] };
  };
  const refused = async (name: string, input: unknown): Promise<string> => {
    const result = await callTool(tools, name, input);
    assert.equal(result.ok, false, `${name} should be refused`);
    return result.ok ? "" : result.failure.message;
  };
  /** The project page's view: `get_project_state` plus what the route adds. */
  const view = async (projectId: string): Promise<ProjectView> => ({ ...(await ok<ProjectView>("get_project_state", { projectId })), targets: {}, recipes: {}, exports: [], autoApprove: false });
  return { ...context, now, tools, ok, refused, failure, view };
}

/** Episode 1 of "The Spare Key": alternating speakers, beat 3 with both in frame, a b-roll line Jonah reads. */
function episodeOne(avery: string, jonah: string): BeatInput[] {
  return [
    { type: "talking", purpose: "hook", spokenLine: "This key is not mine.", onScreenText: "", visual: "Avery holds up a brass key by her mailbox.", setting: "apartment hallway", durationSeconds: 3, inFrame: [avery], speakerId: avery },
    { type: "talking", purpose: "setup", spokenLine: "Not mine either.", onScreenText: "", visual: "Jonah leans in his doorway across the hall.", setting: "apartment hallway", durationSeconds: 3, inFrame: [jonah], speakerId: jonah },
    { type: "talking", purpose: "conflict", spokenLine: "Then whose door does it open?", onScreenText: "", visual: "Both in the hallway, the key between them.", setting: "apartment hallway", durationSeconds: 3, inFrame: [avery, jonah], speakerId: avery },
    { type: "broll", purpose: "cliffhanger", spokenLine: "Maybe ours.", onScreenText: "Whose door?", visual: "The key turning slowly in an unmarked lock.", setting: "apartment hallway", durationSeconds: 3, speakerId: jonah },
  ];
}

const LOGLINE = "A key that belongs to no one opens a door neither neighbor knew about.";
const PREMISE = "Avery finds a key that is not hers in her mailbox, and Jonah, her neighbor across the hall, says it is not his either.";

/** "The Spare Key" with both characters linked; `stage` says how far it has come. */
async function spareKey(stage: "linked" | "series" | "planned") {
  const h = harness();
  const { project } = startProject(h.tools, { name: "The Spare Key", appId: "microdrama" });
  const { character: avery } = await h.ok<{ character: CharacterItem }>("save_character_bible", { projectId: project.id, wardrobe: "Oatmeal knit sweater and jeans", bible: averyBible() });
  const { character: jonah } = await h.ok<{ character: CharacterItem }>("save_character_bible", { projectId: project.id, bible: jonahBible() });
  let contentId: string | null = null;
  if (stage !== "linked") {
    await h.ok(MICRODRAMA_TOOLS.saveSeries, { projectId: project.id, series: { logline: LOGLINE, premise: PREMISE, cast: [{ characterId: avery.id, role: "Finds a key that is not hers" }] } });
    await h.ok(MICRODRAMA_TOOLS.addEpisode, { projectId: project.id, title: "The key", hook: "A key in the mailbox that fits no lock she owns.", cliffhanger: "It turns in a door with no number." });
    await h.ok(MICRODRAMA_TOOLS.addEpisode, { projectId: project.id, title: "The note", hook: "A folded note taped inside the door.", cliffhanger: "The note is in Jonah's handwriting." });
  }
  if (stage === "planned") {
    const { script } = await h.ok<{ script: { id: string } }>("save_script", { projectId: project.id, title: "The key", beats: episodeOne(avery.id, jonah.id) });
    const content = await h.ok<ContentPiece>("plan_shots", { projectId: project.id, scriptId: script.id, episodeNumber: 1 });
    contentId = content.id;
    const { assetIds } = await generateAssets(h.store, h.now, { projectId: project.id, target: { kind: "shot", contentId: content.id, beatIndex: 3, slot: "still" } });
    await h.ok("approve", { kind: "still", contentId: content.id, beatIndex: 3, assetId: assetIds[0] });
  }
  return { ...h, project, avery: avery.id, jonah: jonah.id, contentId };
}

function context(view: ProjectView, extra: Partial<ProjectContextValue> = {}): ProjectContextValue {
  return {
    projectId: view.project.id,
    view,
    refresh: async () => undefined,
    propose: () => undefined,
    submitted: () => undefined,
    notify: () => undefined,
    jobs: { unfinished: [], recent: [] },
    selectedContentId: null,
    selectContent: () => undefined,
    focusDocument: () => undefined,
    ...extra,
  };
}

const render = (view: ProjectView, element: ReactElement, extra: Partial<ProjectContextValue> = {}) => renderToStaticMarkup(createElement(ProjectContext.Provider, { value: context(view, extra) }, element));
/** The page's text without tags, so a sentence split by markup still matches. */
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ");
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Every `<label for>` with this text points at a control with that id. */
function labelled(html: string, label: string): string {
  const id = new RegExp(`<label for="([^"]+)"[^>]*>${escape(label)}`).exec(html.replace(/&#x27;/g, "'"))?.[1];
  assert.ok(id, `a label for ${label}`);
  assert.match(html, new RegExp(`id="${escape(id)}"`), `${label} labels a control`);
  return id;
}
/** Every button's own markup and its text. */
const buttons = (html: string) => [...html.replace(/&#x27;|&#39;/g, "'").matchAll(/<button\b([^>]*)>(.*?)<\/button>/g)].map((match) => ({ attributes: match[1], label: text(match[2]).trim() }));
const button = (html: string, label: string) => buttons(html).some((entry) => entry.label === label);
const disabledButton = (html: string, label: string) => buttons(html).some((entry) => entry.label === label && /\bdisabled=""/.test(entry.attributes));

const AVERY: CastChoice = { id: randomUUID(), name: "Avery Lane", archived: false };
const JONAH: CastChoice = { id: randomUUID(), name: "Jonah Pike", archived: false };
const CAST = [AVERY, JONAH];

describe("the Microdrama App", () => {
  test("it is offered wherever Apps are chosen, and its five panels each have a component", () => {
    const app = appChoices().find((choice) => choice.id === "microdrama");
    assert.ok(app, "the Projects page offers New Microdrama project");
    assert.equal(app.label, "Microdrama");
    const panels = appPlugins.resolvePanels(MICRODRAMA_CONTENT_TYPE);
    assert.deepEqual(panels.map(({ panel }) => panel.title), ["Series", "Script", "Shots", "Assets", "Export"]);
    for (const { panel, component } of panels) assert.ok(component, `${panel.title} has a component`);
    assert.equal(appPlugins.contentType(MICRODRAMA_CONTENT_TYPE)?.defaultPanel, MICRODRAMA_PANELS.series);
  });

  test("the assistant's saves and the finished generations link to the series' panels", () => {
    const tools = toolPlaces(MICRODRAMA_CONTENT_TYPE);
    assert.deepEqual(tools[MICRODRAMA_TOOLS.saveSeries], { panel: MICRODRAMA_PANELS.series, title: "Series saved" });
    assert.deepEqual(tools[MICRODRAMA_TOOLS.addEpisode], { panel: MICRODRAMA_PANELS.series, title: "Episode added to the outline" });
    assert.equal(tools.save_script, MICRODRAMA_PANELS.script);
    assert.equal(tools.plan_shots, MICRODRAMA_PANELS.shots);
    assert.equal(tools.link_library_item, MICRODRAMA_PANELS.assets);
    assert.equal(tools.set_cut_order, MICRODRAMA_PANELS.export);
    const jobs = jobPlaces(MICRODRAMA_CONTENT_TYPE);
    assert.equal(jobs.shot, MICRODRAMA_PANELS.shots);
    assert.equal(jobs.reference_sheet, MICRODRAMA_PANELS.assets);
    assert.equal(jobs.character_reference, MICRODRAMA_PANELS.assets);
    assert.equal(jobs.take, undefined, "an episode takes no recording");
  });

  test("an episode's limits and purposes in the editor", () => {
    assert.equal(pieceTypeOf("episode"), "episode");
    assert.deepEqual(purposesFor("episode", "hook"), [...PURPOSES.episode]);
    assert.deepEqual(purposesFor("ad", "hook"), ["hook", "problem", "reveal", "proof", "cta"], "an Ad's purposes are as before");
    assert.deepEqual(purposesFor("video", "hook"), ["hook", "intro", "point", "problem", "reveal", "proof", "cta", "outro"], "a Video's purposes are as before");
    const beats = (count: number, seconds: number) => Array.from({ length: count }, () => ({ durationSeconds: seconds }));
    assert.equal(pieceTotals("episode", beats(4, 3)).text, "12 s of 180 s · 4 of 32 beats");
    assert.equal(totalsProblem("episode", pieceTotals("episode", beats(33, 5))), "An episode holds at most 32 beats; remove 1.");
    assert.equal(totalsProblem("episode", pieceTotals("episode", beats(13, 15))), "An episode runs at most 180 s; this is 195 s. Shorten or remove beats.");
  });
});

describe("the series form", () => {
  const saved: Series = {
    logline: LOGLINE,
    premise: PREMISE,
    cast: [{ characterId: AVERY.id, role: "Finds a key that is not hers" }],
    episodes: [{ number: 1, title: "The key", hook: "A key in the mailbox.", cliffhanger: "A door with no number.", synopsis: "" }],
  };

  test("a role per linked character by name; an empty role keeps the character out of the cast", () => {
    const draft = seriesDraft(saved, CAST);
    assert.deepEqual(draft.roles, { [AVERY.id]: "Finds a key that is not hers", [JONAH.id]: "" });
    assert.deepEqual(seriesFromDraft(draft, CAST), saved, "unchanged, the form sends what is saved");
    const withJonah = seriesFromDraft({ ...draft, roles: { ...draft.roles, [JONAH.id]: "  The neighbor across the hall " } }, CAST);
    assert.deepEqual(withJonah.cast, [...saved.cast, { characterId: JONAH.id, role: "The neighbor across the hall" }]);
  });

  test("a server refusal lands on the field its path names, each field its own sentence; one that names no field stays by the button", async () => {
    const h = await spareKey("linked");
    const cast = castChoices(await h.view(h.project.id));
    // The form sends what it holds: an empty logline and an empty title are the server's to refuse.
    const base = seriesDraft(saved, cast);
    const draft = { ...base, logline: " ", episodes: [{ ...base.episodes[0], title: "" }], roles: { [cast[0].id]: "Finds a key that is not hers", [cast[1].id]: "" } };
    const refused = await h.failure(MICRODRAMA_TOOLS.saveSeries, { projectId: h.project.id, series: seriesFromDraft(draft, cast) });
    assert.deepEqual(refused.fields.map((field) => field.path), [["series", "logline"], ["series", "episodes", 0, "title"]]);
    assert.deepEqual(placeSeriesErrors(refused.fields, refused.message, draft, cast), {
      fields: { logline: "The series needs a logline (the series in one sentence).", "episode:1:title": "Episode 1 needs a title." },
      general: [],
    });
    // A refusal with no field list (a character not linked) stays by the button, as sent.
    const orphan = randomUUID();
    const stranger = { ...base, orphanIds: [orphan], roles: { ...base.roles, [orphan]: "Unknown" } };
    const unlinked = await h.failure(MICRODRAMA_TOOLS.saveSeries, { projectId: h.project.id, series: seriesFromDraft(stranger, cast) });
    assert.deepEqual(unlinked.fields, []);
    // As sent, in the UI's words: the tool call and the record id in parentheses are left out.
    assert.match(unlinked.message, /\(link_library_item\)/);
    assert.deepEqual(placeSeriesErrors(unlinked.fields, unlinked.message, stranger, cast), {
      fields: {},
      general: ["The series cast names a character that is not linked to this project. Link the character first, or take that role out of the cast."],
    });
    // Only the path places a sentence: words that look like a path are not read.
    assert.deepEqual(placeSeriesErrors([{ path: ["series", "premise"], message: "→ at series.logline" }, { path: ["series"], message: "The series has a field a series does not keep: extra." }], "", base, cast), {
      fields: { premise: "→ at series.logline" },
      general: ["The series has a field a series does not keep: extra."],
    });
    // A role is placed on its character's field by its position in what was sent; two on one field are joined.
    assert.deepEqual(placeSeriesErrors([{ path: ["series", "cast", 0, "role"], message: "One." }, { path: ["series", "cast", 0], message: "Two." }, { path: ["series", "cast"], message: "Three." }], "", draft, cast).fields, {
      [`role:${cast[0].id}`]: "One. Two.",
      cast: "Three.",
    });
    // Add an episode: before the series, a sentence with no field, by the button; then its own fields.
    const early = await h.failure(MICRODRAMA_TOOLS.addEpisode, { projectId: h.project.id, title: "The room", hook: "h", cliffhanger: "c" });
    assert.deepEqual(placeEpisodeErrors(early.fields, early.message), { fields: {}, general: [plain(early.message)], lead: null });
    const series = await h.ok<{ series: { revision: number } }>(MICRODRAMA_TOOLS.saveSeries, { projectId: h.project.id, series: { logline: LOGLINE, premise: PREMISE } });
    const missing = await h.failure(MICRODRAMA_TOOLS.addEpisode, { projectId: h.project.id, title: "", hook: "h", cliffhanger: "", revision: series.series.revision });
    // The server names the new episode in every sentence (A53); each is placed by its path alone.
    assert.deepEqual(
      missing.fields.map((field) => [field.path, field.message]),
      [
        [["title"], "The new episode (episode 1) needs a title."],
        [["cliffhanger"], "The new episode (episode 1) needs a cliffhanger (how it ends on an open question)."],
      ],
    );
    // Two fields name the same subject: it is said once beside the button, and each field keeps the rest.
    assert.deepEqual(placeEpisodeErrors(missing.fields, missing.message), {
      fields: { title: "Needs a title.", cliffhanger: "Needs a cliffhanger (how it ends on an open question)." },
      general: [],
      lead: "Not added: the new episode (episode 1) needs what the fields above say.",
    });
    // One field: its sentence whole, nothing said twice.
    const one = await h.failure(MICRODRAMA_TOOLS.addEpisode, { projectId: h.project.id, title: "", hook: "h", cliffhanger: "c", revision: series.series.revision });
    assert.deepEqual(placeEpisodeErrors(one.fields, one.message), { fields: { title: "The new episode (episode 1) needs a title." }, general: [], lead: null });
  });

  test("before the first save: the empty form, its labels, and Add an episode waiting for the series", async () => {
    const h = await spareKey("linked");
    const html = render(await h.view(h.project.id), createElement(SeriesPanel, {}));
    assert.match(text(html), new RegExp(escape(MICRODRAMA_COPY.noSeries)));
    for (const label of ["Logline (one sentence)", "Premise", "Avery Lane's role", "Jonah Pike's role", "Title", "Hook (the first three seconds)", "Cliffhanger (how it ends)"]) labelled(html, label);
    assert.ok(disabledButton(html, "Save series"));
    // The disabled Add button says why, in text tied to it.
    const addButton = buttons(html).find((entry) => entry.label === "Add episode 1")?.attributes ?? "";
    assert.match(addButton, /disabled=""/);
    const reason = /aria-describedby="([^"]+)"/.exec(addButton)?.[1];
    assert.ok(reason, "Add episode 1 is disabled and described");
    assert.match(html, new RegExp(`id="${escape(reason)}"[^>]*>${escape(MICRODRAMA_COPY.addNeedsSeries)}`));
    assert.match(text(html), new RegExp(escape(MICRODRAMA_COPY.episodesNone)));
  });

  test("saved: every field filled in, the history, the episodes in order, and the next number to add", async () => {
    const h = await spareKey("planned");
    const view = await h.view(h.project.id);
    const html = render(view, createElement(SeriesPanel, {}));
    const page = text(html);
    assert.match(html, new RegExp(`>${escape(LOGLINE)}</textarea>`));
    assert.match(html, /value="Finds a key that is not hers"/);
    assert.match(page, /Episode 1 in the outline|Episode 1/);
    assert.match(html, /value="The note"/, "the outlined episode's title is editable");
    assert.match(html, /aria-label="Version history"/);
    assert.match(page, new RegExp(escape(MICRODRAMA_COPY.allSaved)));
    const rows = [...html.matchAll(/data-testid="episode-row" data-state="(\w+)"/g)].map((match) => match[1]);
    assert.deepEqual(rows, ["planned", "outlined"]);
    assert.match(page, /Episode 1: The key Not exported 4 beats · 12 s · stills 1 of 4 approved · clips 0 of 4 approved/);
    assert.ok(button(html, "Open episode 1"));
    assert.match(page, /Episode 2: The note No script yet/);
    assert.ok(button(html, "Write episode 2's script"));
    assert.ok(button(html, "Add episode 3"));
  });
});

describe("the episode list", () => {
  const outline: Series = {
    logline: LOGLINE,
    premise: PREMISE,
    cast: [],
    episodes: [
      { number: 1, title: "The key", hook: "h1", cliffhanger: "c1", synopsis: "" },
      { number: 2, title: "The note", hook: "h2", cliffhanger: "c2", synopsis: "" },
      { number: 3, title: "The door", hook: "h3", cliffhanger: "c3", synopsis: "" },
    ],
  };
  const planned = [{ number: 1, title: "The key", contentId: "c-1", scriptId: "s-1", scriptVersion: 2, beatCount: 4, totalSeconds: 12, plannedSeconds: 12, madeSeconds: 12, madeFrom: { clip: 4, read: 0, planned: 0 }, limitSeconds: 180, overLimit: false, stillsApproved: 4, clipsApproved: 4, clipsOutOfDate: 0, voiceOversOutOfDate: 0, exportAssetId: "e-1" }];
  // The server's outline view: episode 2 tied to its script "s-2" (titled unlike the outline), episode 3 to none.
  const outlineView = [
    { number: 1, title: "The key", scriptId: "s-1", scriptVersion: 2, contentId: "c-1" },
    { number: 2, title: "The note", scriptId: "s-2", scriptVersion: 1, contentId: null },
    { number: 3, title: "The door", scriptId: null, scriptVersion: null, contentId: null },
  ];
  const scriptEpisodes = [
    { scriptId: "s-1", title: "The key", version: 2, episodeNumber: 1, contentId: "c-1" },
    { scriptId: "s-2", title: "Ep. 2 draft", version: 1, episodeNumber: 2, contentId: null },
    { scriptId: "s-3", title: "The door", version: 1, episodeNumber: null, contentId: null },
  ];

  test("planned, tied to a script, and outlined with no script yet, in number order, by the server's link alone", () => {
    const rows = episodeRows(outline, outlineView, planned);
    assert.deepEqual(rows.map((row) => `${row.number}:${row.state}`), ["1:planned", "2:script", "3:outlined"]);
    assert.equal(rows[1].state === "script" && rows[1].scriptId, "s-2");
    assert.equal(rows[2].state, "outlined", "the script titled The door is not episode 3's until it is tied");
    assert.equal(nextNumber(outline, planned), 4);
    assert.equal(nextEpisodeAfter(1, rows)?.number, 2);
    assert.equal(nextEpisodeAfter(3, rows), null);
    // An episode planned under a number the outline does not have is listed too.
    const extra = episodeRows(outline, outlineView, [...planned, { ...planned[0], number: 7, contentId: "c-7", scriptId: "s-7", title: "Bonus" }]);
    assert.deepEqual(extra.map((row) => `${row.number}:${row.state}`), ["1:planned", "2:script", "3:outlined", "7:planned"]);
  });

  test("a tied script plans as its episode; a loose one chooses an untied outlined episode or the next number", () => {
    assert.deepEqual(planChoices("s-2", outlineView, scriptEpisodes, 4), { linked: 2, choices: [], preferred: 2 });
    assert.deepEqual(planChoices("s-3", outlineView, scriptEpisodes, 4), { linked: null, choices: [{ number: 3, title: "The door" }, { number: 4, title: null }], preferred: 3 });
  });

  test("after an export, the next episode is offered in its state", () => {
    const rows = episodeRows(outline, outlineView, planned);
    const noop = () => undefined;
    const next = (row: (typeof rows)[number] | null) => text(renderToStaticMarkup(createElement(NextEpisode, { after: 1, next: row, open: noop, openSeries: noop })));
    assert.match(next(rows[1]), /Episode 1 is exported\. Episode 2, “The note”, has a script; plan its shots next\. Open episode 2's script/);
    assert.match(next(rows[2]), /Episode 3, “The door”, is outlined with no script yet\. Write episode 3's script/);
    assert.match(next(null), /the outline has no episode after it yet\. Add the next episode on the Series tab/);
  });
});

describe("a beat's cast", () => {
  const beat = (patch: Partial<BeatInput>): BeatInput => ({ type: "talking", purpose: "hook", spokenLine: "This key is not mine.", onScreenText: "", visual: "Hallway", durationSeconds: 3, ...patch });

  test("each rule is said before the save, exactly when the server would refuse", () => {
    const cases: [string, BeatInput, string | null][] = [
      ["a talking beat with no speaker", beat({ inFrame: [AVERY.id] }), MICRODRAMA_COPY.needsSpeaker],
      ["a speaker who is not in frame", beat({ inFrame: [JONAH.id], speakerId: AVERY.id }), 'Avery Lane speaks this beat, so Avery Lane must be in frame. Add Avery Lane to "In frame", or choose a speaker who is in frame.'],
      ["no one ticked: the first of the cast is in frame", beat({ speakerId: JONAH.id }), 'Jonah Pike speaks this beat, so Jonah Pike must be in frame. Add Jonah Pike to "In frame", or choose a speaker who is in frame.'],
      ["the first of the cast speaking, no one ticked", beat({ speakerId: AVERY.id }), null],
      ["both in frame, one speaking", beat({ inFrame: [AVERY.id, JONAH.id], speakerId: JONAH.id }), null],
      ["a b-roll voice-over by someone not in frame", beat({ type: "broll", spokenLine: "Maybe ours.", speakerId: JONAH.id }), null],
      ["a b-roll with no speaker", beat({ type: "broll", spokenLine: "" }), null],
      ["an archived character", beat({ inFrame: [AVERY.id], speakerId: AVERY.id }), "archived"],
    ];
    for (const [name, input, expected] of cases) {
      const cast = expected === "archived" ? [{ ...AVERY, archived: true }, JONAH] : CAST;
      const client = checkBeatCast("episode", input, 1, cast).problem;
      let server: string | null = null;
      try {
        checkScriptCast("episode", [{ ...input, index: 1 } as never], cast);
      } catch (error) {
        server = (error as Error).message;
      }
      assert.equal(client !== null, server !== null, `${name}: the editor blocks the save exactly when the server refuses (${server})`);
      if (expected === "archived") assert.match(client ?? "", /Avery Lane, who is archived in the Library/);
      else assert.equal(client, expected, name);
    }
    assert.equal(checkBeatCast("episode", beat({ type: "broll", spokenLine: "Maybe ours.", speakerId: JONAH.id }), 4, CAST).note, "Jonah Pike reads this line as a voice-over, so Jonah Pike need not be in frame.");
    assert.equal(checkBeatCast("ad", beat({}), 1, CAST).problem, null, "an Ad's talking beat needs no speaker");
  });

  test("at most two in frame; a new beat answers with the other character", () => {
    assert.deepEqual(toggleInFrame(undefined, AVERY.id, true), [AVERY.id]);
    assert.deepEqual(toggleInFrame([AVERY.id, JONAH.id], "third", true), [AVERY.id, JONAH.id]);
    assert.equal(toggleInFrame([AVERY.id], AVERY.id, false), undefined, "nothing ticked leaves In frame unset");
    assert.equal(nextSpeaker(AVERY.id, CAST), JONAH.id);
    assert.equal(nextSpeaker(JONAH.id, CAST), AVERY.id);
    assert.equal(nextSpeaker(undefined, CAST), AVERY.id);
  });

  test("the server's sentence is placed on the beat it names", async () => {
    const h = await spareKey("linked");
    const beats = episodeOne(h.avery, h.jonah);
    const noSpeaker = await h.refused("save_script", { projectId: h.project.id, title: "The key", beats: beats.map((entry, index) => (index === 1 ? { ...entry, speakerId: undefined } : entry)) });
    assert.equal(refusedBeat(noSpeaker), 2, noSpeaker);
    const outOfFrame = await h.refused("save_script", { projectId: h.project.id, title: "The key", beats: beats.map((entry, index) => (index === 2 ? { ...entry, inFrame: [h.jonah] } : entry)) });
    assert.equal(refusedBeat(outOfFrame), 3, outOfFrame);
    await h.ok("archive_library_item", { itemId: h.jonah });
    const archived = await h.refused("save_script", { projectId: h.project.id, title: "The key", beats });
    assert.equal(refusedBeat(archived), 2, archived);
  });

  test("the controls: labelled, two in frame marked and a third held back, the rule and the refusal tied to them", () => {
    const noop = () => undefined;
    const controls = (props: Partial<Parameters<typeof BeatCastControls>[0]>) =>
      renderToStaticMarkup(createElement(BeatCastControls, { beatNumber: 3, beat: { type: "talking", inFrame: [AVERY.id, JONAH.id], speakerId: AVERY.id }, cast: [...CAST, { id: "third", name: "A third neighbor", archived: false }], check: { problem: null, note: null }, refusal: null, onChange: noop, ...props }));
    const both = controls({});
    assert.match(both, /<legend[^>]*>In frame <span class="sr-only">on beat 3<\/span><span[^>]*>Two in frame<\/span>/);
    assert.match(both, /<input type="checkbox"[^>]*aria-label="Avery Lane in frame on beat 3"[^>]*checked=""/);
    assert.match(both, /<input type="checkbox" disabled=""[^>]*aria-label="A third neighbor in frame on beat 3"/, "a third character cannot be ticked");
    assert.match(both, /<label for="[^"]+"[^>]*>Speaks <span class="sr-only">on beat 3<\/span><\/label>/);
    assert.match(both, /<option[^>]*selected=""[^>]*>Avery Lane<\/option>/);
    const problem = controls({ beat: { type: "talking", inFrame: [AVERY.id] }, check: { problem: MICRODRAMA_COPY.needsSpeaker, note: null } });
    const described = /<select[^>]*aria-describedby="([^"]+)"/.exec(problem)?.[1];
    assert.ok(described);
    assert.match(problem, new RegExp(`id="${escape(described)}"[^>]*>${escape(MICRODRAMA_COPY.needsSpeaker)}`));
    assert.match(problem, /aria-invalid="true"/);
    const refused = controls({ refusal: "Beat 3 names Jonah Pike, who is archived in the Library." });
    const ids = /<select[^>]*aria-describedby="([^"]+)"/.exec(refused)?.[1].split(" ") ?? [];
    assert.equal(ids.length, 1);
    assert.match(refused, new RegExp(`id="${escape(ids[0])}"[^>]*role="alert">Beat 3 names Jonah Pike, who is archived in the Library\\.`));
  });
});

describe("the series' panels", () => {
  test("Script: the episode's script, chosen by its number, with a cast column, the episode's purposes, and no product checkbox", async () => {
    const h = await spareKey("planned");
    const view = await h.view(h.project.id);
    const html = render(view, createElement(ScriptTab));
    assert.match(html, /<select[^>]*aria-label="Episode script"/);
    assert.match(html, /<option[^>]*selected=""[^>]*>Episode 1: The key<\/option>/);
    assert.ok(button(html, "New episode script"));
    assert.match(html, /<th class="p-2">Cast<\/th>/);
    assert.equal([...html.matchAll(/data-testid="beat-cast"/g)].length, 4);
    const purposes = /<select[^>]*aria-label="Beat 1 purpose"[^>]*>(.*?)<\/select>/.exec(html)?.[1] ?? "";
    assert.deepEqual([...purposes.matchAll(/<option[^>]*>([^<]+)<\/option>/g)].map((match) => match[1]), [...PURPOSES.episode]);
    assert.doesNotMatch(html, /product visible/);
    assert.match(text(html), /Episode: 12 s of 180 s · 4 of 32 beats/);
    assert.match(text(html), /A talking beat needs a speaker, and the speaker must be in frame/);
    assert.match(html, /<input type="checkbox"[^>]*aria-label="Jonah Pike in frame on beat 3"[^>]*checked=""/);
  });

  test("Script with no episode yet: an outlined episode's script shows the outline's title, is tied at its first save, and is said by the first of the cast", async () => {
    const h = await spareKey("series");
    const view = await h.view(h.project.id);
    const html = render(view, createElement(ScriptTab), { focusedDocument: { newEpisode: { number: 2, title: "The note" }, nonce: 1 } });
    // The outline's title, shown and not offered as a second title; tied to episode 2 at the first save.
    assert.doesNotMatch(html, /aria-label="Script title"/);
    assert.match(html, /data-testid="episode-title">Episode 2: The note</);
    assert.match(text(html), new RegExp(escape(MICRODRAMA_COPY.composingFor(2, "The note"))));
    assert.match(html, /<option[^>]*value="new" selected=""[^>]*>New episode script<\/option>/);
    assert.match(html, /<option[^>]*selected=""[^>]*>Avery Lane<\/option>/, "the first beat's speaker is the first of the cast");
  });

  test("Shots: who is in frame and who speaks on each beat, the two-person beat marked, the read and clip steps on talking beats", async () => {
    const h = await spareKey("planned");
    const view = await h.view(h.project.id);
    const html = render(view, createElement(ShotsTab));
    const lines = [...html.matchAll(/data-testid="beat-cast-line">([^<]+)</g)].map((match) => match[1].replace(/&#x27;/g, "'"));
    assert.deepEqual(lines, [
      "In frame: Avery Lane · Speaks: Avery Lane",
      "In frame: Jonah Pike · Speaks: Jonah Pike",
      "In frame: Avery Lane and Jonah Pike · Speaks: Avery Lane",
      "In frame: no one · Voice-over: Jonah Pike",
    ]);
    assert.equal([...html.matchAll(/data-testid="two-in-frame"/g)].length, 1);
    // Each talking beat makes its read as its own step before the clip (tests/ui-microdrama-voice.test.ts); the b-roll beat does not.
    assert.equal([...html.matchAll(/data-testid="beat-voice-steps"/g)].length, 3);
    assert.doesNotMatch(html, /data-testid="read-slot"/);
    assert.match(html, /<h2 class="text-sm font-medium">Episode 1: The key<\/h2>/);
    assert.equal(castLine({ beatIndex: 4, inFrame: [], speaker: { characterId: "x", name: "Avery Lane" }, named: false, problem: null }, { type: "broll", spokenLine: "" }), "In frame: no one · No line");
  });

  test("Assets: the cast, each with its role, sheet, and voice, and Unlink; no product step", async () => {
    const h = await spareKey("planned");
    const view = await h.view(h.project.id);
    const html = render(view, createElement(CastAssetsTab, {}));
    const page = text(html);
    assert.match(html, /<h2 class="text-sm font-semibold">Cast<\/h2>/);
    assert.match(page, /Avery Lane No sheet yet Role: Finds a key that is not hers Voice: No hosted voice · no voice sample Wardrobe: Oatmeal knit sweater and jeans Unlink Avery Lane/);
    assert.match(page, /Jonah Pike No wardrobe chosen; choose one and make a sheet No role in the series yet \(Series tab\)\./);
    assert.ok(button(html, "Unlink Jonah Pike"));
    assert.match(html, /href="#character-/);
    assert.doesNotMatch(html, />Products</, "a series has no product step");
    assert.match(page, /Reference sheet for this project/, "each character's sheet control is on the tab");
    assert.match(page, /Hosted voice/, "each character's voice picker is on the tab");
    assert.match(
      await h.refused("unlink_library_item", { projectId: h.project.id, itemId: h.jonah }),
      /^Beat 2 of "The key" names Jonah Pike \(in frame and speaking\)\. Change that beat's cast in the script before unlinking Jonah Pike\.$/,
      "the sentence the Unlink button shows",
    );
  });

  test("Export: the component export of the chosen episode, with no build choice", async () => {
    const h = await spareKey("planned");
    const view = await h.view(h.project.id);
    const html = render(view, createElement(EpisodeExportTab, {}));
    assert.match(html, /Episode 1: The key/);
    assert.match(html, /Episode · vertical 9:16 · 1080 x 1920/);
    assert.doesNotMatch(html, /aria-label="Build"/);
    assert.doesNotMatch(html, /Recording with cutaways/);
    assert.doesNotMatch(html, /data-testid="next-episode"/, "the next episode waits for this one's export");
    assert.equal(pieceOptionLabel({ title: "The key", type: "episode", episode: { number: 1 } }), "Episode 1: The key");
  });
});

describe("an Ad's and a Video's panels are as before", () => {
  async function adView() {
    const h = harness();
    const project = seedProject(h.store, h.now);
    await h.ok("save_character_bible", { projectId: project.id, bible: averyBible() });
    const { script } = await h.ok<{ script: { id: string } }>("save_script", { projectId: project.id, title: "Ridgeline 32 oz, first ad", beats: ridgelineBeats() });
    await h.ok("plan_shots", { projectId: project.id, scriptId: script.id });
    return h.view(project.id);
  }

  test("the Ad: no cast column or controls, the Ad's purposes and product checkbox, no cast line or read, the build choice, and the Characters section with Products", async () => {
    const view = await adView();
    assert.equal(view.cast, undefined, "no beat names a cast, so the server sends none");
    const script = render(view, createElement(ScriptTab));
    assert.doesNotMatch(script, />Cast</);
    assert.doesNotMatch(script, /data-testid="beat-cast"/);
    assert.doesNotMatch(script, /aria-label="Episode script"/);
    assert.match(script, /product visible/);
    const purposes = /<select[^>]*aria-label="Beat 1 purpose"[^>]*>(.*?)<\/select>/.exec(script)?.[1] ?? "";
    assert.deepEqual([...purposes.matchAll(/<option[^>]*>([^<]+)<\/option>/g)].map((match) => match[1]), ["hook", "problem", "reveal", "proof", "cta"]);
    assert.match(text(script), /Ad: \d+ s · \d of 8 beats/);
    assert.ok(button(script, "Plan shots") || /Shots are current/.test(script));
    const shots = render(view, createElement(ShotsTab));
    assert.doesNotMatch(shots, /data-testid="beat-cast-line"|data-testid="read-slot"|data-testid="two-in-frame"/);
    assert.match(shots, /Ad · vertical 9:16/);
    const exported = render(view, createElement(ExportTab));
    assert.match(exported, /aria-label="Build"/);
    assert.match(exported, /Recording with cutaways/);
    const assets = render(view, createElement(AssetsTab, {}));
    assert.match(assets, /<h2 class="text-sm font-semibold">Characters<\/h2>/);
    assert.match(assets, /<h2 class="text-sm font-semibold">Products<\/h2>/);
    assert.doesNotMatch(assets, /data-testid="cast-overview"|Unlink/);
    assert.equal(pieceOptionLabel({ title: "Ridgeline 32 oz, first ad", type: "ad" }), "Ridgeline 32 oz, first ad (Ad)");
  });

  test("the Video: chapters and the long-form purposes, no cast controls", async () => {
    const h = harness();
    const { project } = startProject(h.tools, { name: "Carry-on for a week", appId: VIDEO_STUDIO_APP.id });
    await h.ok("save_script", { projectId: project.id, title: "Carry-on for a week", beats: ridgelineBeats().map((beat) => ({ ...beat, purpose: beat.purpose === "cta" ? "outro" : beat.purpose })) });
    const view = await h.view(project.id);
    const html = render(view, createElement(ScriptTab));
    assert.match(html, /<th class="p-2">Chapter<\/th>/);
    assert.doesNotMatch(html, />Cast</);
    assert.match(html, /product visible/);
    const purposes = /<select[^>]*aria-label="Beat 1 purpose"[^>]*>(.*?)<\/select>/.exec(html)?.[1] ?? "";
    assert.deepEqual([...purposes.matchAll(/<option[^>]*>([^<]+)<\/option>/g)].map((match) => match[1]), ["hook", "intro", "point", "problem", "reveal", "proof", "cta", "outro"]);
    assert.match(text(html), /Video: \d+ s of 600 s · \d of 64 beats/);
  });

  test("an Ad whose beat already names a cast shows the controls, without the episode's rules", () => {
    assert.equal(checkBeatCast("ad", { type: "talking", inFrame: [JONAH.id] }, 1, CAST).problem, null);
    assert.deepEqual(castChoices({ characters: [{ item: { id: AVERY.id, archived: false, bible: { name: "Avery Lane" } } }] } as unknown as ProjectView), [AVERY]);
  });
});

describe("coming back to the Script tab", () => {
  test("a new episode's script asked for from the Series tab, once tied, opens as that script; a script of the same title not tied does not", async () => {
    const h = await spareKey("series");
    const { script: loose } = await h.ok<{ script: { id: string } }>("save_script", { projectId: h.project.id, title: "The note", beats: episodeOne(h.avery, h.jonah) });
    let html = render(await h.view(h.project.id), createElement(ScriptTab), { focusedDocument: { newEpisode: { number: 2, title: "The note" }, nonce: 1 } });
    assert.match(html, /value="new" selected=""/, "a title is not a link: a new script is started for episode 2");
    await h.ok(MICRODRAMA_TOOLS.linkScript, { projectId: h.project.id, episodeNumber: 2, scriptId: loose.id });
    html = render(await h.view(h.project.id), createElement(ScriptTab), { focusedDocument: { newEpisode: { number: 2, title: "The note" }, nonce: 1 } });
    assert.match(html, /<option[^>]*selected=""[^>]*>Episode 2: The note \(shots not planned\)<\/option>/);
    assert.doesNotMatch(html, /value="new" selected=""/);
    assert.doesNotMatch(html, /aria-label="Plan as episode"/, "a tied script plans as its episode, with no choice");
    assert.ok(buttons(html).some((entry) => entry.label === "Plan shots as episode 2"));
  });
});
