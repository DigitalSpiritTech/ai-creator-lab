/**
 * D19: the edit decision list editor shows and reads times to the millisecond, so a list drafted
 * from a real transcript on a recording that is not a whole number of milliseconds (370 frames at
 * 24 fps is 15.416667 s) fits its fields, saves unchanged as a no-op, and offers the recording's
 * last millisecond as the latest time.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { sameContent } from "@creator-lab/core/domain/document";
import { type Edl, EdlSchema, reviseEdl } from "@creator-lab/core/domain/edl";
import { createScript } from "@creator-lab/core/domain/script";
import type { ContentPiece } from "@creator-lab/core/domain/content";
import type { ProjectView } from "@/lib/client/types";
import { CutawaysPanel } from "@/components/project/cutaways-panel";
import { EdlEditor } from "@/components/project/edl-editor";
import { ProjectContext } from "@/components/project/project-context";
import { EDL_TIME_STEP, edlPayload, edlRows, formatEdlTime, parseEdlTime, recordingEndLabel } from "@/lib/client/edl-times";
import { CUTAWAY_BEATS } from "./support/cutaway-fixtures";

const NOW = 1_760_000_000_000;
const LENGTH = 370 / 24; // 15.416666... s
const PROJECT = randomUUID();

function drafted(): Edl {
  return EdlSchema.parse({
    take: { assetId: randomUUID(), sha256: "a".repeat(64), durationSeconds: LENGTH },
    transcriptAssetId: randomUUID(),
    scriptVersion: 1,
    beats: [
      { beatIndex: 1, start: 0.38, end: 2.215, matchedWords: 5, totalWords: 5, estimated: false },
      { beatIndex: 2, start: 2.215, end: 7.92, matchedWords: 5, totalWords: 5, estimated: false },
    ],
    windows: [
      { beatIndex: 2, start: 2.215, end: 7.92 },
      { beatIndex: 4, start: 11.3, end: 15.416 },
    ],
    captions: [
      { start: 0.38, end: 2.215, text: "Fits the cup holder." },
      { start: 2.215, end: 7.92, text: "Warm by noon." },
      { start: 7.92, end: 15.416, text: "Cold 24 hours: I checked." },
    ],
  });
}

describe("edit decision list times (D19)", () => {
  test("times show to the millisecond, trailing zeros trimmed to two decimals", () => {
    assert.equal(formatEdlTime(2.215), "2.215");
    assert.equal(formatEdlTime(15.416), "15.416");
    assert.equal(formatEdlTime(7.92), "7.92");
    assert.equal(formatEdlTime(3), "3.00");
    assert.equal(formatEdlTime(4.041667), "4.041", "a finer time never shows past itself");
    assert.equal(recordingEndLabel(LENGTH), "15.416", "the end a person can type, not 15.42");
    assert.equal(recordingEndLabel(15.416667), "15.416");
    assert.equal(recordingEndLabel(4.041667), "4.041");
    assert.equal(recordingEndLabel(9.916667), "9.916");
    assert.equal(EDL_TIME_STEP, 0.001);
  });

  test("a typed time is read as typed, and an empty or late one is refused in plain words", () => {
    assert.deepEqual(parseEdlTime("Window 1 start", "2.215", LENGTH), { ok: true, seconds: 2.215 });
    assert.deepEqual(parseEdlTime("Window 1 end", "15.416", LENGTH), { ok: true, seconds: 15.416 });
    assert.equal(parseEdlTime("Window 1 end", "15.417", LENGTH).ok, true, "the end to the millisecond is the end");
    const empty = parseEdlTime("Caption 2 end", "  ", LENGTH);
    assert.equal(empty.ok, false);
    assert.match(!empty.ok ? empty.message : "", /Caption 2 end is empty/);
    const late = parseEdlTime("Caption 3 end", "15.42", LENGTH);
    assert.equal(late.ok, false, "15.42 is past a 15.416667 s recording");
    assert.match(!late.ok ? late.message : "", /past the end of the recording: the latest time is 15\.416 s/);
    assert.equal(parseEdlTime("Window 1 start", "-1", LENGTH).ok, false);
    assert.equal(parseEdlTime("Window 1 start", "abc", LENGTH).ok, false);
  });

  test("an unchanged drafted list saves as itself, and one typed change saves exactly that value", () => {
    const edl = drafted();
    const script = createScript(randomUUID(), PROJECT, "Cup holder", CUTAWAY_BEATS, NOW);
    const rows = edlRows(edl);
    assert.deepEqual(rows.windows[0], { beatIndex: 2, start: "2.215", end: "7.92" });
    assert.equal(rows.captions[2].end, "15.416");
    const unchanged = edlPayload(rows, LENGTH);
    assert.ok(unchanged.ok);
    assert.ok(sameContent(reviseEdl(edl, unchanged.payload, script), edl), "saving the list unchanged is a no-op");
    const typed = edlPayload({ ...rows, windows: [{ ...rows.windows[0], end: "7.5" }, rows.windows[1]] }, LENGTH);
    assert.ok(typed.ok);
    const saved = reviseEdl(edl, typed.payload, script);
    assert.equal(saved.windows[0].end, 7.5);
    assert.deepEqual(saved.windows[1], edl.windows[1]);
    assert.deepEqual(saved.captions, edl.captions);
    const cleared = edlPayload({ ...rows, captions: [rows.captions[0], { ...rows.captions[1], start: "" }, rows.captions[2]] }, LENGTH);
    assert.deepEqual(cleared, { ok: false, field: "Caption 2 start", message: "Caption 2 start is empty. Enter a time in seconds." });
  });

  test("the editor renders millisecond values, a millisecond step, and the recording's last millisecond as the end", () => {
    const edl = drafted();
    const script = createScript(randomUUID(), PROJECT, "Cup holder", CUTAWAY_BEATS, NOW);
    const content = {
      id: randomUUID(),
      title: "Ridgeline recording",
      scriptId: script.id,
      scriptVersion: 1,
      take: { state: "approved", candidateIds: [edl.take.assetId], assetId: edl.take.assetId, approvedAt: NOW },
      edl,
    } as unknown as ContentPiece;
    const view = { project: { id: PROJECT }, scripts: [script], contents: [content], summaries: [], assets: [], characters: [], recipes: {}, exports: [] } as unknown as ProjectView;
    const value = {
      projectId: PROJECT,
      view,
      refresh: async () => undefined,
      propose: () => undefined,
      submitted: () => undefined,
      notify: () => undefined,
      jobs: { unfinished: [], recent: [] },
      selectedContentId: null,
      selectContent: () => undefined,
    };
    const html = renderToStaticMarkup(createElement(ProjectContext.Provider, { value }, createElement(EdlEditor, { content, edl })));
    assert.match(html, /<form[^>]*novalidate/i, "the browser never blocks the submit silently");
    assert.match(html, /from 0 to 15\.416 s/);
    assert.doesNotMatch(html, /15\.42/);
    assert.match(html, /aria-label="Window 1 start" value="2\.215"|value="2\.215"[^>]*aria-label="Window 1 start"|aria-label="Window 1 start"[^>]*value="2\.215"/);
    assert.match(html, /aria-label="Caption 3 end"[^>]*value="15\.416"|value="15\.416"[^>]*aria-label="Caption 3 end"/);
    assert.equal(html.match(/step="0\.001"/g)?.length, 10, "every time field steps by a millisecond");
    assert.equal(html.match(/max="15\.416"/g)?.length, 10);
    assert.doesNotMatch(html, /step="0\.05"/);
    assert.match(html, /Beat 1: 0\.38 to 2\.215 s/);
    // The Export tab's summary of the windows shows the times a person would type, not 15.42.
    const panel = renderToStaticMarkup(createElement(ProjectContext.Provider, { value }, createElement(CutawaysPanel, { content })));
    assert.match(panel, /Beat 2: 2\.215 to 7\.92 s/);
    assert.match(panel, /Beat 4: 11\.30 to 15\.416 s/);
  });
});
