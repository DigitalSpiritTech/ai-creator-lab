/**
 * D19: the edit decision list editor shows and reads times to the millisecond, so a list drafted
 * from a real transcript on a recording that is not a whole number of milliseconds (370 frames at
 * 24 fps is 15.416667 s) fits its fields, saves unchanged as a no-op, and offers the recording's
 * last millisecond as the latest time.
 *
 * D20: a row that breaks a rule of the list (no caption text, an end not after its start, a window
 * under the minimum, a beat twice, an overlap) is refused in the editor with the field named and
 * marked, and a refusal the server still makes is shown without the schema's marks and paths.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { sameContent } from "@creator-lab/core/domain/document";
import { EDL_MIN_WINDOW_SECONDS, type Edl, EdlPatchSchema, EdlSchema, reviseEdl } from "@creator-lab/core/domain/edl";
import { createScript } from "@creator-lab/core/domain/script";
import type { ContentPiece } from "@creator-lab/core/domain/content";
import type { ProjectView } from "@/lib/client/types";
import { CutawaysPanel } from "@/components/project/cutaways-panel";
import { EdlEditor, RefusalNotice } from "@/components/project/edl-editor";
import { Input } from "@creator-lab/ui/input";
import { ProjectContext } from "@/components/project/project-context";
import { EDL_TIME_STEP, type EdlCaptionRow, type EdlWindowRow, edlPayload, edlRows, formatEdlTime, parseEdlTime, plainEdlError, recordingEndLabel, refusedFieldProps } from "@/lib/client/edl-times";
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

describe("edit decision list rules in the editor (D20)", () => {
  const script = createScript(randomUUID(), PROJECT, "Cup holder", CUTAWAY_BEATS, NOW);
  type Rows = { windows: EdlWindowRow[]; captions: EdlCaptionRow[] };
  const rows = (): Rows => edlRows(drafted());
  const PREFIX = "The edit decision list was not saved: ";

  /** What the server does with the rows as typed: the tool's input schema, then reviseEdl. */
  function serverRefuses(typed: Rows): boolean {
    const raw = {
      windows: typed.windows.map((row) => ({ beatIndex: row.beatIndex, start: Number(row.start), end: Number(row.end) })),
      captions: typed.captions.map((row) => ({ text: row.text, start: Number(row.start), end: Number(row.end) })),
    };
    const parsed = EdlPatchSchema.safeParse(raw);
    if (!parsed.success) return true;
    try {
      reviseEdl(drafted(), parsed.data, script);
      return false;
    } catch {
      return true;
    }
  }

  function refused(typed: Rows, field: string, message: RegExp): void {
    const result = edlPayload(typed, LENGTH);
    assert.equal(result.ok, false, `${field} is refused in the editor`);
    if (result.ok) return;
    assert.equal(result.field, field);
    assert.match(result.message, message);
    assert.doesNotMatch(result.message, /✖|→|\[\d+\]|expected/);
    assert.ok(serverRefuses(typed), `the server refuses the same rows (${field})`);
  }

  test("a caption added and left without text is refused, naming its text field", () => {
    const typed = rows();
    typed.captions.push({ text: "   ", start: "15.0", end: "15.416" });
    typed.captions[2] = { ...typed.captions[2], end: "15.0" };
    refused(typed, "Caption 4 text", /^Caption 4 has no text\.$/);
  });

  test("a window under the minimum is refused with the domain's minimum, and one exactly at it is kept", () => {
    const typed = rows();
    typed.windows[0] = { ...typed.windows[0], start: "4.10", end: "4.40" };
    refused(typed, "Window 1 end", new RegExp(`^Window 1 lasts 0\\.30 s; a window lasts at least ${EDL_MIN_WINDOW_SECONDS} s\\.$`));
    const exact = rows();
    exact.windows[0] = { ...exact.windows[0], start: "4.10", end: "4.60" };
    assert.equal(edlPayload(exact, LENGTH).ok, true);
    assert.equal(serverRefuses(exact), false);
    // Stored, 15.417 is the recording's end (15.416), so 14.917 to 15.417 lasts 0.499 s.
    const atEnd = rows();
    atEnd.windows[1] = { ...atEnd.windows[1], start: "14.917", end: "15.417" };
    refused(atEnd, "Window 2 end", /^Window 2 lasts 0\.499 s/);
  });

  test("an end that is not after its start is refused for windows and captions, compared as stored", () => {
    const window = rows();
    window.windows[0] = { ...window.windows[0], start: "7.92", end: "2.215" };
    refused(window, "Window 1 end", /^Window 1 ends at 2\.215 s, not after its start at 7\.92 s\.$/);
    const caption = rows();
    caption.captions[1] = { ...caption.captions[1], end: "2.215" };
    refused(caption, "Caption 2 end", /^Caption 2 ends at 2\.215 s, not after its start at 2\.215 s\.$/);
    // 15.4166 and 15.417 both store as the end, 15.416.
    const both = rows();
    both.captions[2] = { ...both.captions[2], start: "15.4166", end: "15.417" };
    refused(both, "Caption 3 end", /^Caption 3 ends at 15\.416 s, not after its start at 15\.416 s\.$/);
  });

  test("a beat shown twice, overlapping windows, and overlapping captions are refused, naming the later row", () => {
    const twice = rows();
    twice.windows[1] = { ...twice.windows[1], beatIndex: 2 };
    refused(twice, "Window 2 beat", /^Window 2 shows beat 2, as window 1 does; each beat fills at most one window\.$/);
    const windows = rows();
    windows.windows[1] = { ...windows.windows[1], start: "7.5" };
    refused(windows, "Window 2 start", /^Window 2 \(7\.50 to 15\.416 s\) overlaps window 1 \(2\.215 to 7\.92 s\); windows do not overlap\.$/);
    const captions = rows();
    captions.captions[0] = { ...captions.captions[0], end: "3.0" };
    refused(captions, "Caption 2 start", /^Caption 2 \(2\.215 to 7\.92 s\) overlaps caption 1 \(0\.38 to 3\.00 s\); captions do not overlap\.$/);
  });

  test("a caption over the length limit is refused, and more captions than a list holds are named without the schema's text", () => {
    const long = rows();
    long.captions[0] = { ...long.captions[0], text: "x".repeat(81) };
    refused(long, "Caption 1 text", /^Caption 1 is 81 characters; a caption is at most 80\.$/);
    const many: Rows = { windows: [], captions: Array.from({ length: 65 }, (_, index) => ({ text: `Line ${index + 1}`, start: (index * 0.2).toFixed(1), end: (index * 0.2 + 0.1).toFixed(1) })) };
    const result = edlPayload(many, LENGTH);
    assert.equal(result.ok, false, "65 captions are refused before the server sees them");
    assert.equal(!result.ok && result.message, "A list holds at most 64 captions; this one has 65.");
    assert.ok(serverRefuses(many));
  });

  test("a valid list still saves unchanged, and moving rows apart in order still saves", () => {
    const edl = drafted();
    const unchanged = edlPayload(edlRows(edl), LENGTH);
    assert.ok(unchanged.ok);
    assert.ok(sameContent(reviseEdl(edl, unchanged.payload, script), edl));
    const moved = rows();
    moved.windows[0] = { ...moved.windows[0], end: "7.5" };
    const result = edlPayload(moved, LENGTH);
    assert.ok(result.ok);
    assert.equal(reviseEdl(edl, result.payload, script).windows[0].end, 7.5);
  });

  test("a refusal the server still makes is shown in plain words", () => {
    assert.equal(
      plainEdlError("invalid: ✖ Too small: expected array to have <=64 items\n  → at captions"),
      `${PREFIX}Too small: expected array to have <=64 items`,
    );
    assert.equal(plainEdlError("✖ A window lasts at least 0.5 s.\n  → at windows[0]"), `${PREFIX}A window lasts at least 0.5 s.`);
    assert.equal(plainEdlError("✖ A window lasts at least 0.5 s. → at windows[0]"), `${PREFIX}A window lasts at least 0.5 s.`);
    const sentence = "The edit decision list was not saved: Windows are in time order and do not overlap.";
    assert.equal(plainEdlError(sentence), sentence, "a domain sentence is kept as it is");
    assert.equal(plainEdlError("Beat 3 is a talking beat."), "Beat 3 is a talking beat.");
  });

  test("the refused field is marked and points at the message by id", () => {
    assert.deepEqual(refusedFieldProps("Caption 4 text", "Caption 4 text", "edl-error"), { "aria-invalid": true, "aria-describedby": "edl-error" });
    assert.deepEqual(refusedFieldProps("Caption 3 text", "Caption 4 text", "edl-error"), {});
    const html = renderToStaticMarkup(
      createElement("form", null, [
        createElement(Input, { key: "field", "aria-label": "Caption 4 text", ...refusedFieldProps("Caption 4 text", "Caption 4 text", "edl-error") }),
        createElement(RefusalNotice, { key: "notice", id: "edl-error", message: `${PREFIX}Caption 4 has no text.` }),
      ]),
    );
    assert.match(html, /aria-label="Caption 4 text" aria-invalid="true" aria-describedby="edl-error"/);
    assert.match(html, /<div id="edl-error"><div role="alert"[^>]*>The edit decision list was not saved: Caption 4 has no text\.<\/div><\/div>/);
  });
});

