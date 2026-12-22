/**
 * D26 after A51: an episode's length as made. Reads that run longer than their beats were planned
 * make the episode longer than its script says; the Series tab's row and the Shots header show the
 * made seconds beside the planned ones once they differ, and warn in plain words past or near the
 * 180 s limit with what brings it back; the Export tab says before the export that it will run
 * past the limit, and the export still runs.
 *
 * Every view comes from the real tools and store on mock recipes (the mock voice reads 2.5 words a
 * second), on "The Spare Key" with Avery Lane (Sarah's voice), the invented series and people in
 * docs/PRODUCT.md.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterEach, describe, test } from "node:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MICRODRAMA_TOOLS } from "@creator-lab/content-microdrama";
import type { ContentPiece } from "@creator-lab/core/domain/content";
import type { GenerationProposal } from "@creator-lab/core/domain/job";
import type { CharacterItem, ProviderVoice } from "@creator-lab/core/domain/library";
import type { BeatInput } from "@creator-lab/core/domain/script";
import { FISH_STOCK_VOICES } from "@creator-lab/recipes/voices";
import { EpisodeExportTab } from "@/components/microdrama/episode-export";
import { SeriesPanel } from "@/components/microdrama/series-panel";
import { ProjectContext, type ProjectContextValue } from "@/components/project/project-context";
import { ShotsTab } from "@/components/project/shots-tab";
import { MICRODRAMA_COPY, episodeExportNote, episodeLength, episodeLengthWarning, episodeProgress } from "@/lib/client/microdrama";
import type { ProjectView } from "@/lib/client/types";
import { type ToolContext, callTool, createGenerationContext } from "@/server/tools";
import { startProject } from "@/server/tools/project";
import { averyBible, clock, tempStore } from "./support/domain-fixtures";

const workflowsDir = fileURLToPath(new URL("../packages/recipes/workflows", import.meta.url));
const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

const SARAH: ProviderVoice = { ...FISH_STOCK_VOICES.find((voice) => voice.label === "Sarah")! };
const TTS = "mock-text-to-speech";

/** A line of `words` words: three a second fits a beat, and the mock reads two and a half a second. */
const line = (words: number) => Array.from({ length: words }, (_, index) => ["the", "key", "is", "not", "mine", "and", "never", "was"][index % 8]).join(" ");

/**
 * "The Spare Key", episode 1 planned as `beats` talking beats of `seconds` seconds each, every line
 * as long as the beat allows (three words a second), Avery speaking.
 */
async function episode(beats: number, seconds: number) {
  const context = tempStore();
  cleanups.push(context.cleanup);
  const now = clock();
  const tools: ToolContext = { store: context.store, now, newId: randomUUID, generation: { ...createGenerationContext(context.store, { workflowsDir }), allowanceUsd: () => 5, sleep: async () => undefined } };
  const ok = async <T = GenerationProposal>(name: string, input: unknown): Promise<T> => {
    const result = await callTool(tools, name, input);
    if (!result.ok) assert.fail(`${name} failed: ${result.failure.message}`);
    return result.output as T;
  };
  const { project } = startProject(tools, { name: "The Spare Key", appId: "microdrama" });
  const { character } = await ok<{ character: CharacterItem }>("save_character_bible", { projectId: project.id, wardrobe: "Oatmeal knit sweater and jeans", bible: averyBible() });
  await ok("set_character_voice", { characterId: character.id, voice: SARAH });
  await ok(MICRODRAMA_TOOLS.saveSeries, { projectId: project.id, series: { logline: "A key that belongs to no one opens a door neither neighbor knew about.", premise: "Avery finds a key that is not hers in her mailbox.", cast: [{ characterId: character.id, role: "Finds the key" }] } });
  const script: BeatInput[] = Array.from({ length: beats }, (_, index) => ({
    type: "talking",
    purpose: index === 0 ? "hook" : index === beats - 1 ? "cliffhanger" : "conflict",
    spokenLine: line(seconds * 3),
    onScreenText: "",
    visual: "Avery holds up a brass key by her mailbox.",
    setting: "apartment hallway",
    durationSeconds: seconds,
    inFrame: [character.id],
    speakerId: character.id,
  }));
  const { script: saved } = await ok<{ script: { id: string } }>("save_script", { projectId: project.id, title: "The key", beats: script });
  const content = await ok<ContentPiece>("plan_shots", { projectId: project.id, scriptId: saved.id, episodeNumber: 1 });
  const view = async (): Promise<ProjectView> => ({ ...(await ok<ProjectView>("get_project_state", { projectId: project.id })), targets: {}, recipes: {}, exports: [], autoApprove: false });
  /** Approves a mock read on the first `count` beats: each runs a fifth longer than planned. */
  const approveReads = async (count: number) => {
    for (let beatIndex = 1; beatIndex <= count; beatIndex++) {
      const proposal = await ok("generate_voice_over", { projectId: project.id, contentId: content.id, beatIndex, recipeId: TTS, count: 1 });
      const { results } = await ok<{ results: { outcome: string; assetIds: string[] }[] }>("submit_proposal", { proposal, wait: true, confirmUnquoted: true });
      assert.equal(results[0].outcome, "completed");
      await ok("approve", { kind: "voice", contentId: content.id, beatIndex, assetId: results[0].assetIds[0] });
    }
  };
  return { project, content, view, approveReads, ok };
}

function context(view: ProjectView): ProjectContextValue {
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
  };
}
const render = (view: ProjectView, element: ReactElement) => renderToStaticMarkup(createElement(ProjectContext.Provider, { value: context(view) }, element));
const decode = (html: string) => html.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
const text = (html: string) => decode(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ");
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

describe("an episode's length as made", () => {
  test("as planned: one length, no warning anywhere", async () => {
    const e = await episode(4, 5);
    const view = await e.view();
    const made = view.episodes![0];
    assert.deepEqual([made.plannedSeconds, made.madeSeconds, made.overLimit], [20, 20, false]);
    assert.equal(episodeLength(made), "20 s");
    assert.equal(episodeLengthWarning(made), null);
    assert.equal(episodeExportNote(made), null);
    assert.doesNotMatch(render(view, createElement(SeriesPanel, {})), /episode-length-warning/);
    const shots = render(view, createElement(ShotsTab, {}));
    assert.doesNotMatch(shots, /episode-made-length|episode-length-warning/);
    assert.doesNotMatch(render(view, createElement(EpisodeExportTab, {})), /episode-export-length/);
  });

  test("reads longer than planned: both lengths on the row and the board once they differ", async () => {
    const e = await episode(4, 5);
    await e.approveReads(2);
    const made = (await e.view()).episodes![0];
    assert.equal(made.madeFrom.read, 2);
    assert.ok(made.madeSeconds > made.plannedSeconds, "the mock reads a fifth longer than the line was planned");
    const length = `20 s planned · ${made.madeSeconds} s as made`;
    assert.equal(episodeLength(made), length);
    assert.match(episodeProgress(made), new RegExp(`^4 beats · ${escape(length)} · stills`));
    const view = await e.view();
    assert.match(text(render(view, createElement(SeriesPanel, {}))), new RegExp(escape(`Episode 1: The key Not exported 4 beats · ${length}`)));
    assert.match(text(render(view, createElement(ShotsTab, {}))), new RegExp(`Script version 1 · 20 s of 180 s · 4 of 32 beats · ${escape(`${made.madeSeconds} s as made`)}`), "the planned length beside the made one");
  });

  test("near the limit: said in plain words on the row and the board, with what keeps it under; the export says nothing yet", async () => {
    // 14 beats of 12 s: 168 s planned; reads on 3 of them run about 7 s longer, within 15 s of 180 s.
    const e = await episode(14, 12);
    await e.approveReads(3);
    const view = await e.view();
    const made = view.episodes![0];
    assert.equal(made.overLimit, false);
    assert.ok(made.madeSeconds > 180 - 15 && made.madeSeconds <= 180, `${made.madeSeconds} s is near the limit`);
    const warning = episodeLengthWarning(made);
    assert.equal(warning?.tone, "muted");
    assert.equal(warning?.text, `Episode 1 runs ${made.madeSeconds} s as made, ${Math.round((180 - made.madeSeconds) * 10) / 10} s under the 180 s an episode allows. Longer reads or more beats would pass it; shorter lines keep it under.`);
    assert.match(text(render(view, createElement(SeriesPanel, {}))), new RegExp(escape(warning!.text)));
    assert.match(text(render(view, createElement(ShotsTab, {}))), new RegExp(escape(warning!.text)));
    assert.equal(episodeExportNote(made), null);
  });

  test("past the limit: warned on the row and the board with what brings it back; the export says so first and still runs", async () => {
    // 14 beats of 12 s: 168 s planned; reads on every beat run about 202 s.
    const e = await episode(14, 12);
    await e.approveReads(14);
    const view = await e.view();
    const made = view.episodes![0];
    assert.equal(made.overLimit, true, "the server says it is past the limit");
    assert.equal(made.plannedSeconds, 168);
    const over = Math.round((made.madeSeconds - 180) * 10) / 10;
    const warning = episodeLengthWarning(made)!;
    assert.equal(warning.tone, "warn");
    assert.equal(
      warning.text,
      `Episode 1 runs ${made.madeSeconds} s as made, ${over} s past the 180 s an episode allows. To bring it back under, shorten lines or remove beats on the Script tab, then make those beats' reads and clips again.`,
    );
    const series = render(view, createElement(SeriesPanel, {}));
    assert.match(series, /data-testid="episode-length-warning"/);
    assert.match(text(series), new RegExp(escape(warning.text)));
    const shots = render(view, createElement(ShotsTab, {}));
    assert.match(shots, /data-testid="episode-length-warning"><div role="status"/, "a notice on the board");
    assert.match(text(shots), new RegExp(escape(`168 s of 180 s · 14 of 32 beats · ${made.madeSeconds} s as made`)));
    // The Export tab says it before the export, and its Export button is not held back for it.
    const exportTab = render(view, createElement(EpisodeExportTab, {}));
    const note = episodeExportNote(made)!;
    assert.equal(
      note,
      `This export will run ${made.madeSeconds} s, past the 180 s an episode allows: it runs as long as its clips. You can export it as it is. To bring it back under, shorten lines or remove beats on the Script tab, then make those beats' reads and clips again.`,
    );
    assert.match(text(exportTab), new RegExp(escape(note)));
    assert.ok(exportTab.indexOf("episode-export-length") < exportTab.indexOf("<button"), "said before the export's controls");
    assert.ok(MICRODRAMA_COPY.exported);
  });
});
