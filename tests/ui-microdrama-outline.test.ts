/**
 * D26: the Microdrama panels on the server's finished contract (A49). A script is tied to its
 * outlined episode by the server's link (`outline`, `scriptEpisodes`, `microdrama_link_script`),
 * never by its title: a new episode's script is tied at its first save, a loose script is shown as
 * such with a way to tie it, a link the project cannot keep is refused in the server's words, and a
 * tied script plans as its episode with nothing but the link sent. An episode's title is the
 * outline's: the Script tab shows it and offers no second one, and renaming it on the Series tab
 * renames the planned episode.
 *
 * Every view comes from the real tools and store on "The Spare Key" with Avery Lane and Jonah Pike,
 * the invented series and people in docs/PRODUCT.md.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterEach, describe, test } from "node:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MICRODRAMA_TOOLS } from "@creator-lab/content-microdrama";
import type { ContentPiece } from "@creator-lab/core/domain/content";
import type { CharacterItem } from "@creator-lab/core/domain/library";
import type { BeatInput } from "@creator-lab/core/domain/script";
import { EpisodeList, SeriesPanel } from "@/components/microdrama/series-panel";
import { ProjectContext, type ProjectContextValue } from "@/components/project/project-context";
import { ScriptTab } from "@/components/project/script-tab";
import { ShotsTab } from "@/components/project/shots-tab";
import { ApiError, fieldsOf } from "@/lib/client/api";
import { planEpisodeInput, tieAfterFirstSave } from "@/lib/client/episode-link";
import { plain } from "@/lib/client/plain";
import { MICRODRAMA_COPY, castChoices, linkChoices, looseScripts, planChoices, scriptChoiceLabel, seriesDraft, seriesFromDraft, seriesOf } from "@/lib/client/microdrama";
import type { ProjectView } from "@/lib/client/types";
import { type ToolContext, callTool, createGenerationContext } from "@/server/tools";
import { startProject } from "@/server/tools/project";
import { averyBible, clock, jonahBible, tempStore } from "./support/domain-fixtures";

const workflowsDir = fileURLToPath(new URL("../packages/recipes/workflows", import.meta.url));
const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

const LOGLINE = "A key that belongs to no one opens a door neither neighbor knew about.";
const PREMISE = "Avery finds a key that is not hers in her mailbox, and Jonah, her neighbor across the hall, says it is not his either.";

function beats(avery: string, jonah: string): BeatInput[] {
  return [
    { type: "talking", purpose: "hook", spokenLine: "This key is not mine.", onScreenText: "", visual: "Avery holds up a brass key by her mailbox.", setting: "apartment hallway", durationSeconds: 3, inFrame: [avery], speakerId: avery },
    { type: "talking", purpose: "setup", spokenLine: "Not mine either.", onScreenText: "", visual: "Jonah leans in his doorway across the hall.", setting: "apartment hallway", durationSeconds: 3, inFrame: [jonah], speakerId: jonah },
  ];
}

/** "The Spare Key": both characters linked, the series saved, episodes 1 and 2 outlined, no script yet. */
async function spareKey() {
  const context = tempStore();
  cleanups.push(context.cleanup);
  const now = clock();
  const tools: ToolContext = { store: context.store, now, newId: randomUUID, generation: createGenerationContext(context.store, { workflowsDir }) };
  const ok = async <T = Record<string, unknown>>(name: string, input: unknown): Promise<T> => {
    const result = await callTool(tools, name, input);
    if (!result.ok) assert.fail(`${name} failed: ${result.failure.message}`);
    return result.output as T;
  };
  const refused = async (name: string, input: unknown): Promise<string> => {
    const result = await callTool(tools, name, input);
    assert.equal(result.ok, false, `${name} should be refused`);
    return result.ok ? "" : result.failure.message;
  };
  /** The client's `callTool`, answered by the real tools; a refusal throws as the route's answer does. */
  const call = (async <T>(name: string, input: unknown) => {
    const result = await callTool(tools, name, input);
    if (!result.ok) throw new ApiError(result.failure.code === "conflict" ? 409 : 400, result.failure.message, result.failure.fields);
    return result.output as T;
  }) as typeof import("@/lib/client/api").callTool;
  const view = async (): Promise<ProjectView> => ({ ...(await ok<ProjectView>("get_project_state", { projectId: project.id })), targets: {}, recipes: {}, exports: [], autoApprove: false });
  const { project } = startProject(tools, { name: "The Spare Key", appId: "microdrama" });
  const { character: avery } = await ok<{ character: CharacterItem }>("save_character_bible", { projectId: project.id, wardrobe: "Oatmeal knit sweater and jeans", bible: averyBible() });
  const { character: jonah } = await ok<{ character: CharacterItem }>("save_character_bible", { projectId: project.id, bible: jonahBible() });
  await ok(MICRODRAMA_TOOLS.saveSeries, { projectId: project.id, series: { logline: LOGLINE, premise: PREMISE, cast: [{ characterId: avery.id, role: "Finds a key that is not hers" }] } });
  await ok(MICRODRAMA_TOOLS.addEpisode, { projectId: project.id, title: "The key", hook: "A key in the mailbox that fits no lock she owns.", cliffhanger: "It turns in a door with no number." });
  await ok(MICRODRAMA_TOOLS.addEpisode, { projectId: project.id, title: "The note", hook: "A folded note taped inside the door.", cliffhanger: "The note is in Jonah's handwriting." });
  const script = async (title: string) => (await ok<{ script: { id: string; title: string; version: number } }>("save_script", { projectId: project.id, title, beats: beats(avery.id, jonah.id) })).script;
  return { store: context.store, project, avery: avery.id, jonah: jonah.id, ok, refused, call, view, script };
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
const decode = (html: string) => html.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
const text = (html: string) => decode(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ");
const buttons = (html: string) => [...decode(html).matchAll(/<button\b([^>]*)>(.*?)<\/button>/g)].map((match) => text(match[2].replace(/<span class="sr-only">.*?<\/span>/g, "")).trim());
const navigation = { openEpisode: () => undefined, openScript: () => undefined };

describe("a script is tied to its episode by the server's link, not by its title", () => {
  test("Write episode 2's script: tied at its first save; the row then has its script; once planned, another script for it is refused in the server's words", async () => {
    const s = await spareKey();
    // The Script tab, asked for episode 2's script, starts one for it and says when it is tied.
    let html = render(await s.view(), createElement(ScriptTab), { focusedDocument: { newEpisode: { number: 2, title: "The note" }, nonce: 1 } });
    assert.match(text(html), /Episode 2: The note\. Saving the script ties it to episode 2\./);
    // The save, then the tie, as the tab sends them.
    const draft = await s.script("The note");
    assert.deepEqual(await tieAfterFirstSave(s.project.id, 2, draft, s.call), { ok: true, text: "Tied to episode 2." });
    let view = await s.view();
    assert.deepEqual(view.outline?.[1], { number: 2, title: "The note", scriptId: draft.id, scriptVersion: 1, contentId: null });
    html = render(view, createElement(EpisodeList, { series: seriesOf(view)!.series, navigation }));
    assert.deepEqual([...html.matchAll(/data-testid="episode-row" data-state="(\w+)"/g)].map((match) => match[1]), ["outlined", "script"]);
    assert.ok(buttons(html).includes("Open episode 2's script"));
    assert.ok(buttons(html).includes("Write episode 1's script"));
    // Once episode 2 is planned from it, another script for episode 2 is refused, in the server's words, as sent.
    await s.ok("plan_shots", { projectId: s.project.id, scriptId: draft.id });
    const other = await s.script("Another note");
    const refusal = await s.refused(MICRODRAMA_TOOLS.linkScript, { projectId: s.project.id, episodeNumber: 2, scriptId: other.id });
    const tie = await tieAfterFirstSave(s.project.id, 2, other, s.call);
    assert.deepEqual(tie, { ok: false, text: `Not tied to episode 2: ${refusal}` });
    view = await s.view();
    assert.equal(view.outline?.[1].scriptId, draft.id, "episode 2 keeps its script");
  });

  test("a script titled like an outlined episode but not tied is shown as tied to none, with a way to tie it; tied, it leaves that list", async () => {
    const s = await spareKey();
    const loose = await s.script("The key");
    let view = await s.view();
    assert.deepEqual(looseScripts(view.scriptEpisodes ?? []).map((entry) => entry.title), ["The key"]);
    assert.equal(scriptChoiceLabel(view.scriptEpisodes![0], view.outline ?? [], view.contents), "The key (no episode)");
    assert.deepEqual(linkChoices(view.outline ?? []), [{ number: 1, title: "The key" }, { number: 2, title: "The note" }]);
    let html = render(view, createElement(SeriesPanel, {}));
    assert.deepEqual([...html.matchAll(/data-testid="episode-row" data-state="(\w+)"/g)].map((match) => match[1]), ["outlined", "outlined"], "no title match");
    assert.match(html, /data-testid="loose-scripts"/);
    assert.match(text(html), new RegExp(MICRODRAMA_COPY.looseHeading));
    assert.match(html, /<select[^>]*aria-label="Tie to episode: The key"/);
    assert.ok(buttons(html).includes("Tie to episode 1"));
    // The Script tab: tied to none, so it chooses an episode to plan as, and can tie it there.
    html = render(view, createElement(ScriptTab));
    assert.match(html, /<option[^>]*selected=""[^>]*>The key \(no episode\)<\/option>/);
    assert.match(html, /aria-label="Script title"/, "a loose script keeps its own title");
    assert.match(html, /<select[^>]*aria-label="Plan as episode"/);
    assert.ok(buttons(html).includes("Tie to episode 1"));
    await s.ok(MICRODRAMA_TOOLS.linkScript, { projectId: s.project.id, episodeNumber: 1, scriptId: loose.id });
    view = await s.view();
    html = render(view, createElement(SeriesPanel, {}));
    assert.doesNotMatch(html, /data-testid="loose-scripts"/);
    assert.deepEqual([...html.matchAll(/data-testid="episode-row" data-state="(\w+)"/g)].map((match) => match[1]), ["script", "outlined"]);
  });

  test("a tied script plans as its episode with nothing but the link sent, numbered and titled by the outline", async () => {
    const s = await spareKey();
    const draft = await s.script("Ep. 2 draft");
    await s.ok(MICRODRAMA_TOOLS.linkScript, { projectId: s.project.id, episodeNumber: 2, scriptId: draft.id });
    let view = await s.view();
    const plan = planChoices(draft.id, view.outline ?? [], view.scriptEpisodes ?? [], 3);
    assert.deepEqual(plan, { linked: 2, choices: [], preferred: 2 });
    assert.deepEqual(planEpisodeInput(plan, plan.preferred), {}, "no number and no title: the server reads the link");
    assert.deepEqual(planEpisodeInput({ linked: null }, 3), { episodeNumber: 3 }, "a loose script names its number, never a title");
    // The Script tab shows the outline's title and no second one.
    let html = render(view, createElement(ScriptTab));
    assert.match(html, /data-testid="episode-title">Episode 2: The note</);
    assert.doesNotMatch(html, /aria-label="Script title"/);
    assert.match(text(html), new RegExp(MICRODRAMA_COPY.renameInOutline));
    assert.ok(buttons(html).includes("Plan shots as episode 2"));
    const planned = await s.ok<ContentPiece>("plan_shots", { projectId: s.project.id, scriptId: draft.id, ...planEpisodeInput(plan, plan.preferred) });
    assert.deepEqual([planned.episode?.number, planned.title], [2, "The note"]);
    view = await s.view();
    html = render(view, createElement(ScriptTab));
    assert.match(html, /<option[^>]*selected=""[^>]*>Episode 2: The note<\/option>/);
  });
});

describe("an episode's title is the outline's", () => {
  test("renaming episode 2 on the Series tab renames its planned episode on every tab; its title field says so", async () => {
    const s = await spareKey();
    const draft = await s.script("Ep. 2 draft");
    await s.ok(MICRODRAMA_TOOLS.linkScript, { projectId: s.project.id, episodeNumber: 2, scriptId: draft.id });
    const planned = await s.ok<ContentPiece>("plan_shots", { projectId: s.project.id, scriptId: draft.id });
    let view = await s.view();
    // The planned episode's title field carries the note, tied to it; the unplanned one's does not.
    let html = render(view, createElement(SeriesPanel, {}));
    const notes = [...decode(html).matchAll(new RegExp(`<p id="([^"]+)"[^>]*>${MICRODRAMA_COPY.titleNote.replace(/[.]/g, "\\.")}</p>`, "g"))].map((match) => match[1]);
    assert.equal(notes.length, 1);
    assert.match(html, new RegExp(`<input[^>]*aria-describedby="${notes[0]}"[^>]*value="The note"`));
    // The form's save, as it sends it: the outline with episode 2 renamed (the link is left out and kept).
    const cast = castChoices(view);
    const form = seriesDraft(seriesOf(view)!.series, cast);
    form.episodes = form.episodes.map((episode) => (episode.number === 2 ? { ...episode, title: "The hall door" } : episode));
    await s.ok(MICRODRAMA_TOOLS.saveSeries, { projectId: s.project.id, series: seriesFromDraft(form, cast), revision: seriesOf(view)!.revision });
    view = await s.view();
    assert.equal(view.outline?.[1].scriptId, draft.id, "the link is kept");
    assert.equal(view.episodes?.find((episode) => episode.contentId === planned.id)?.title, "The hall door");
    html = render(view, createElement(SeriesPanel, {}));
    assert.match(text(html), /Episode 2: The hall door Not exported/);
    assert.match(render(view, createElement(ScriptTab)), /<option[^>]*selected=""[^>]*>Episode 2: The hall door<\/option>/);
    assert.match(render(view, createElement(ShotsTab, {})), /<h2 class="text-sm font-medium">Episode 2: The hall door<\/h2>/);
  });
});

describe("the server's link refusals, where the person acted, in the UI's words (A53)", () => {
  test("Tie is offered only for an episode with no script; a relink the view did not see coming is refused in the UI's words; Untie frees the episode", async () => {
    const s = await spareKey();
    const first = await s.script("The note");
    await s.ok(MICRODRAMA_TOOLS.linkScript, { projectId: s.project.id, episodeNumber: 2, scriptId: first.id });
    const other = await s.script("The note, again");
    let view = await s.view();
    // Not offered: episode 2 already has a script, so the loose script's choices leave it out.
    assert.deepEqual(linkChoices(view.outline ?? []).map((choice) => choice.number), [1]);
    let html = render(view, createElement(SeriesPanel, {}));
    assert.doesNotMatch(html, /<option[^>]*value="2"[^>]*>Episode 2: The note<\/option>/, "no tie to episode 2 offered");
    // A stale page can still ask; the refusal is the server's, without the tool call or the id.
    const refusal = await s.refused(MICRODRAMA_TOOLS.linkScript, { projectId: s.project.id, episodeNumber: 2, scriptId: other.id });
    assert.match(refusal, /\(scriptId [0-9a-f-]{36}\)/);
    assert.match(refusal, /microdrama_link_script/);
    assert.equal(plain(refusal), 'Episode 2 is already linked to "The note". Untie it first, or link the other script to another episode.');
    assert.deepEqual(await tieAfterFirstSave(s.project.id, 2, other, s.call), { ok: false, text: `Not tied to episode 2: ${plain(refusal)}` });
    // The way the sentence names: Untie, on episode 2's row.
    html = render(view, createElement(EpisodeList, { series: seriesOf(view)!.series, navigation }));
    assert.ok(buttons(html).includes("Untie"));
    await s.ok(MICRODRAMA_TOOLS.linkScript, { projectId: s.project.id, episodeNumber: 2, scriptId: null });
    view = await s.view();
    assert.equal(view.outline?.[1].scriptId, null);
    assert.deepEqual(looseScripts(view.scriptEpisodes ?? []).map((entry) => entry.title).sort(), ["The note", "The note, again"]);
  });

  test("restoring an outline without a planned episode is refused, in the UI's words", async () => {
    const s = await spareKey();
    const draft = await s.script("The key");
    await s.ok(MICRODRAMA_TOOLS.linkScript, { projectId: s.project.id, episodeNumber: 1, scriptId: draft.id });
    await s.ok("plan_shots", { projectId: s.project.id, scriptId: draft.id });
    const view = await s.view();
    const saved = seriesOf(view)!;
    // Version 1 is the series before any episode was outlined.
    const refusal = await s.refused("restore_document_version", { kind: "piece", subjectId: saved.id, version: 1 });
    assert.equal(plain(refusal), 'Episode 1, "The key", is planned (its shots are made), so it stays in the outline. Save the outline with episode 1 in it.');
  });

  test("the UI's words: tool calls and record ids in parentheses are left out, everything else kept", () => {
    assert.equal(
      plain("Beat 2's clip was made from another read (11111111-2222-4333-8444-555555555555), not from beat 2's approved read (66666666-7777-4888-8999-aaaaaaaaaaaa), so its sound is not the approved read. Make the clip again from the approved read (generate_clip with beatIndex 2), or approve that other read again (restore it first if it was archived)."),
      "Beat 2's clip was made from another read, not from beat 2's approved read, so its sound is not the approved read. Make the clip again from the approved read, or approve that other read again (restore it first if it was archived).",
    );
    assert.equal(plain("Episode 100 cannot be planned: a series has episodes 1 to 99."), "Episode 100 cannot be planned: a series has episodes 1 to 99.");
  });
});

describe("the field list reaches the browser", () => {
  test("an ApiError keeps the fields the answer carries; a refusal without them has none", () => {
    const fields = [{ path: ["series", "episodes", 0, "title"], message: "Episode 1 needs a title." }];
    assert.deepEqual(fieldsOf(new ApiError(400, "Episode 1 needs a title.", fields)), fields);
    assert.deepEqual(fieldsOf(new ApiError(400, "Plain.")), []);
    assert.deepEqual(fieldsOf(new Error("Plain.")), []);
  });
});
