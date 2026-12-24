/**
 * D28 after A55: an episode's off-screen voice-overs on the shots board. A b-roll or text-card beat
 * with a line says who reads it and in which voice (from `summaries[].voiceOvers`); after its reader's
 * voice changes, the approved voice-over is out of date: the server's sentence on the beat, no Approve
 * on a voice-over that does not match, "Make the voice-over again", not counted as done on the board
 * or the Series row, and named before the Export button. With no character left to read it, the beat
 * says so and points to the Assets tab. An Ad's and a Video's voice-over controls are as before.
 *
 * Every view comes from the real tools and store on mock recipes, on "The Spare Key" with Avery Lane
 * (Sarah) and Jonah Pike (Adrian), the invented people in docs/PRODUCT.md.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ContentPiece } from "@creator-lab/core/domain/content";
import type { PanelHost } from "@creator-lab/core/registry";
import { EpisodeExportTab } from "@/components/microdrama/episode-export";
import { SeriesPanel } from "@/components/microdrama/series-panel";
import { blockerList } from "@/components/project/export-tab";
import { ProjectContext, type ProjectContextValue } from "@/components/project/project-context";
import { ShotsTab } from "@/components/project/shots-tab";
import { plain } from "@/lib/client/plain";
import type { ProjectView } from "@/lib/client/types";
import { approvedVoiceOverProblem, outOfDateVoiceOvers, voiceOverAction, voiceOverLine, voiceOverOf, voiceOverStatus, voiceOversOf } from "@/lib/client/voice-over";
import { averyBible, ridgelineBeats, seedProject } from "./support/domain-fixtures";
import { startProject } from "@/server/tools/project";
import { SARAH, TTS, type BeatDraft, harness, spareKey } from "./support/spare-key";

const hallway = { onScreenText: "", setting: "apartment hallway", productVisible: false };

/** Beat 3, b-roll read off screen by Jonah; beat 4, a text card that names no speaker (Avery, linked first, reads it). */
const offScreen = (_avery: string, jonah: string): BeatDraft[] => [
  { ...hallway, type: "broll", purpose: "conflict", spokenLine: "Then whose door does it open?", visual: "The key turning slowly in an unmarked lock.", durationSeconds: 3, speakerId: jonah },
  { ...hallway, type: "textcard", purpose: "cliffhanger", spokenLine: "Nobody on this floor has one.", onScreenText: "Nobody has one.", visual: "White text on a dark hallway wall.", durationSeconds: 3 },
];

type Key = Awaited<ReturnType<typeof spareKey>>;
const view = async (s: Pick<Key, "ok">, projectId: string): Promise<ProjectView> => ({ ...(await s.ok<ProjectView>("get_project_state", { projectId })), targets: {}, recipes: {}, exports: [], autoApprove: false });

function context(v: ProjectView, extra: Partial<ProjectContextValue> = {}): ProjectContextValue {
  return {
    projectId: v.project.id,
    view: v,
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
const render = (v: ProjectView, element: ReactElement, extra: Partial<ProjectContextValue> = {}) => renderToStaticMarkup(createElement(ProjectContext.Provider, { value: context(v, extra) }, element));
const decode = (html: string) => html.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
const text = (html: string) => decode(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ");
const buttons = (html: string) =>
  [...decode(html).matchAll(/<button\b([^>]*)>(.*?)<\/button>/g)].map((match) => ({ attributes: match[1], label: text(match[2].replace(/<span class="sr-only">.*?<\/span>/g, "")).trim() }));
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const row = (html: string, beatIndex: number) => {
  const rows = html.split(/(?=<div[^>]*data-testid="shot-row")/).filter((part) => part.includes('data-testid="shot-row"'));
  const found = rows.find((part) => new RegExp(`data-beat="${beatIndex}"`).test(part));
  assert.ok(found, `beat ${beatIndex}'s row`);
  return found;
};
const host: PanelHost = { openPanel: () => undefined } as unknown as PanelHost;

describe("an episode's off-screen voice-over on the Shots tab (A55)", () => {
  test("who reads it and in which voice; a voice change makes the approved one out of date everywhere; made again, it clears", async () => {
    const s = await spareKey(offScreen);
    const [first] = await s.submit(await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 3, recipeId: TTS }));
    await s.approveRead(3, first);
    await s.approveClip(3, await s.clip(3));
    let v = await view(s, s.project.id);
    let entry = voiceOverOf(v, s.content.id, 3)!;
    assert.deepEqual([entry.state, entry.reader?.name, entry.readerNamed, entry.voiceLabel], ["approved", "Jonah Pike", true, "Adrian"]);
    assert.equal(voiceOverLine(entry), "Read off screen by Jonah Pike (the beat's speaker). The approved voice-over is in Adrian.");
    let three = row(render(v, createElement(ShotsTab, { host })), 3);
    assert.match(three, /data-testid="voice-over-status" data-state="approved"/);
    assert.match(text(three), /Read off screen by Jonah Pike \(the beat's speaker\)\. The approved voice-over is in Adrian\./);
    assert.match(text(three), /Beat 3 b-roll conflict Ready/);
    assert.ok(buttons(three).some((button) => button.label === "Another voice-over"));

    // Jonah's voice changes to Sarah on the Assets tab: the approved voice-over is out of date.
    await s.setVoice(s.jonah, SARAH);
    v = await view(s, s.project.id);
    entry = voiceOverOf(v, s.content.id, 3)!;
    assert.equal(entry.state, "stale");
    const sentence = "Beat 3's voice-over is in Adrian, and Jonah Pike's voice is now Sarah, so the voice-over no longer matches Jonah Pike's voice. Make the voice-over again and approve it.";
    assert.equal(approvedVoiceOverProblem(entry), sentence, "the server's sentence without its tool call");
    assert.match(entry.problem ?? "", /\(generate_voice_over with beatIndex 3\)/);
    assert.equal(voiceOverAction(entry), "Make the voice-over again");
    assert.equal(voiceOverStatus(entry, "Ready"), "Voice-over out of date");
    three = row(render(v, createElement(ShotsTab, { host })), 3);
    assert.match(text(three), /Beat 3 b-roll conflict Voice-over out of date/);
    assert.match(text(three), new RegExp(`Out of date Read off screen by Jonah Pike .* ${escape(sentence)}`));
    const again = buttons(three).find((button) => button.label === "Make the voice-over again");
    assert.ok(again && !/disabled=""/.test(again.attributes), "the next action, enabled");
    assert.match(again.attributes, /aria-describedby="voice-over-problem-/);
    assert.equal(buttons(three).some((button) => button.label === "Approve"), false, "no Approve on the voice-over in Adrian");
    assert.match(text(three), new RegExp(`Out of date ${escape(sentence)}`), "the candidate is marked with the sentence");
    assert.match(await s.refused("approve", { kind: "voice", contentId: s.content.id, beatIndex: 3, assetId: first }), /voice is now Sarah/, "which the server would refuse");

    // Not done: the board's header and the Series row.
    const board = render(v, createElement(ShotsTab, { host }));
    assert.match(text(board), /1 approved voice-over is out of date/);
    assert.match(text(render(v, createElement(SeriesPanel, {}))), /1 approved voice-over is out of date/);

    // The Export tab names beat 3 before the button, marks it in the order, and the server refuses it.
    const exportTab = render(v, createElement(EpisodeExportTab, {}));
    assert.match(text(exportTab), new RegExp(`The episode cannot be exported yet: beat 3's voice-over is out of date\\. Make it again on the Shots tab\\. ${escape(sentence)}`));
    assert.match(text(exportTab), /Beat 3 The key turning slowly in an unmarked lock\. Voice-over out of date/);
    assert.ok(exportTab.indexOf("episode-export-blockers") < exportTab.indexOf("Export 1080 x 1920"));
    const refusal = await s.refused("assemble_ad", { contentId: s.content.id });
    assert.equal(plain(refusal), `The episode cannot be exported yet. ${sentence}`);

    // Made again in Sarah and approved: it clears everywhere.
    const [second] = await s.submit(await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 3, recipeId: TTS }));
    v = await view(s, s.project.id);
    three = row(render(v, createElement(ShotsTab, { host })), 3);
    assert.equal(buttons(three).filter((button) => button.label === "Approve").length, 1, "only the new one in Sarah can be approved");
    await s.approveRead(3, second);
    v = await view(s, s.project.id);
    entry = voiceOverOf(v, s.content.id, 3)!;
    assert.deepEqual([entry.state, entry.voiceLabel, approvedVoiceOverProblem(entry)], ["approved", "Sarah", null]);
    assert.deepEqual(outOfDateVoiceOvers(voiceOversOf(v, s.content.id)), []);
    assert.doesNotMatch(render(v, createElement(EpisodeExportTab, {})), /episode-export-blockers/);
    assert.doesNotMatch(text(render(v, createElement(ShotsTab, { host }))), /voice-over is out of date/);
  });

  test("a beat that names no speaker: read by the project's first character; with no character left, the beat says so and points to the Assets tab", async () => {
    const s = await spareKey(offScreen);
    let v = await view(s, s.project.id);
    let four = voiceOverOf(v, s.content.id, 4)!;
    assert.deepEqual([four.state, four.reader?.name, four.readerNamed], ["none", "Avery Lane", false]);
    assert.equal(voiceOverLine(four), "Read off screen by Avery Lane, the project's first character (the beat names no speaker).");
    assert.equal(voiceOverAction(four), "Voice-over");
    // Both characters archived: nobody reads beat 4.
    await s.ok("archive_library_item", { itemId: s.avery });
    await s.ok("archive_library_item", { itemId: s.jonah });
    v = await view(s, s.project.id);
    four = voiceOverOf(v, s.content.id, 4)!;
    assert.equal(four.reader, null);
    const html = row(render(v, createElement(ShotsTab, { host })), 4);
    assert.match(text(html), /No character of the project can read beat 4's voice-over now\. Link a character on the Assets tab, then make the voice-over\./);
    assert.ok(buttons(html).some((button) => button.label === "Link a character on the Assets tab"));
    const make = buttons(html).find((button) => button.label === "Voice-over");
    assert.match(make?.attributes ?? "", /disabled=""/, "no voice-over button that only earns a refusal");
  });

  test("the Export notice names clips and voice-overs together, in beat order", () => {
    assert.equal(blockerList([{ beatIndex: 3, what: "voice-over" }]), "beat 3's voice-over is");
    assert.equal(blockerList([{ beatIndex: 1, what: "approved clip" }, { beatIndex: 3, what: "voice-over" }]), "beat 1's approved clip and beat 3's voice-over are");
    assert.equal(blockerList([{ beatIndex: 1, what: "approved clip" }, { beatIndex: 3, what: "voice-over" }, { beatIndex: 4, what: "voice-over" }]), "beat 1's approved clip, beat 3's voice-over, and beat 4's voice-over are");
  });
});

describe("an Ad's and a Video's voice-over controls as before", () => {
  /** The Ridgeline beats with a line on the first b-roll beat, read as a voice-over. */
  const withLine = () => ridgelineBeats().map((beat, index) => (index === 1 ? { ...beat, spokenLine: "Thirty-two ounces, cold all day." } : beat));

  for (const kind of ["Ad", "Video"] as const) {
    test(`the ${kind}: no voice-over status, no out-of-date mark, the Voice-over button as it was`, async () => {
      const h = harness();
      const projectId = kind === "Ad" ? seedProject(h.store, h.now).id : startProject(h.tools, { name: "Carry-on for a week", appId: "video-studio" }).project.id;
      if (kind === "Ad") await h.ok("save_character_bible", { projectId, bible: averyBible() });
      const { script } = await h.ok<{ script: { id: string } }>("save_script", { projectId, title: "Ridgeline 32 oz", beats: withLine() });
      await h.ok<ContentPiece>("plan_shots", { projectId, scriptId: script.id });
      const v = await view(h, projectId);
      assert.equal(v.summaries[0].voiceOvers, undefined);
      const html = row(render(v, createElement(ShotsTab)), 2);
      assert.doesNotMatch(html, /data-testid="(voice-over-status|candidate-out-of-date)"/);
      const button = buttons(html).find((entry) => entry.label === "Voice-over");
      assert.ok(button, `the ${kind}'s Voice-over button`);
      assert.match(button.attributes, /title="Read the line in the creator's voice/);
      assert.doesNotMatch(button.attributes, /aria-describedby/);
    });
  }
});
