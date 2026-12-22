/**
 * D29, from the second review of the Microdrama branch:
 * 1. Focus is kept through a request: a busy button stays focusable (`busyProps`), and when the answer
 *    removes the pressed button, focus goes to what replaced it (`keepFocus`). The browser behaviour
 *    (where `document.activeElement` lands) is walked in headless Chrome; here the rules themselves,
 *    on a stand-in page, and the controls' markup.
 * 2. No control points `aria-describedby` at an element that is missing or says nothing.
 * 3. `plain` leaves out a bare parameter name in parentheses, over the 16 refusals the review
 *    collected, and keeps the parentheses a person needs.
 *
 * Views come from the real tools and store on mock recipes, on "The Spare Key" with Avery Lane and
 * Jonah Pike, the invented people in docs/PRODUCT.md.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PanelHost } from "@creator-lab/core/registry";
import { CandidateGrid } from "@/components/cards/candidate-grid";
import { BeatClipStep } from "@/components/microdrama/beat-voice-steps";
import { EpisodeExportTab } from "@/components/microdrama/episode-export";
import { SeriesPanel, generalText } from "@/components/microdrama/series-panel";
import { restoreButtonId } from "@/components/project/documents-tab";
import { ProjectContext, type ProjectContextValue } from "@/components/project/project-context";
import { ShotsTab } from "@/components/project/shots-tab";
import type { BeatClipCopy } from "@/lib/client/beat-voice";
import { type FocusEnvironment, type FocusableLike, busyProps, canTakeFocus, focusLost, keepFocus } from "@/lib/client/focus";
import { plain } from "@/lib/client/plain";
import type { Asset, ProjectView } from "@/lib/client/types";
import { MICRODRAMA_TOOLS } from "@creator-lab/content-microdrama";
import { SARAH, TTS, spareKey } from "./support/spare-key";

// --- A stand-in page for keepFocus --------------------------------------------------------------

class FakeElement implements FocusableLike {
  isConnected = true;
  attributes = new Map<string, string>();
  constructor(
    readonly name: string,
    private readonly page: FakePage,
  ) {}
  focus() {
    if (this.isConnected && !this.attributes.has("disabled")) this.page.active = this;
  }
  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }
  hasAttribute(name: string) {
    return this.attributes.has(name);
  }
  /** Taken out of the page: focus falls to the body, as in a browser. */
  remove() {
    this.isConnected = false;
    if (this.page.active === this) this.page.active = this.page.body;
  }
}

class FakePage {
  body = { name: "body" };
  active: unknown = this.body;
  time = 0;
  private queue: (() => void)[] = [];
  /** Things the page does on a given frame (a re-render, a list that finishes loading). */
  onFrame = new Map<number, () => void>();
  frameCount = 0;
  element(name: string) {
    return new FakeElement(name, this);
  }
  frame(callback: () => void) {
    this.queue.push(callback);
  }
  /** Runs frames until nothing is waiting, 16 ms each. */
  run(limit = 1000) {
    while (this.queue.length && limit-- > 0) {
      this.frameCount += 1;
      this.time += 16;
      this.onFrame.get(this.frameCount)?.();
      const next = this.queue.splice(0);
      for (const callback of next) callback();
    }
  }
}
const page = () => {
  const p = new FakePage();
  const environment: FocusEnvironment = { activeElement: () => p.active, body: () => p.body, frame: (callback) => p.frame(callback), now: () => p.time };
  return { p, environment };
};

describe("keeping focus through a request (D29)", () => {
  test("a busy button stays focusable: aria-disabled, dimmed, not clickable; at rest it adds nothing", () => {
    assert.deepEqual(busyProps(false), {});
    assert.deepEqual(busyProps(false, "w-full"), { className: "w-full" });
    const busy = busyProps(true, "w-full");
    assert.equal(busy["aria-disabled"], true);
    assert.match(busy.className ?? "", /w-full/);
    assert.match(busy.className ?? "", /pointer-events-none/);
    assert.match(busy.className ?? "", /opacity-50/);
    assert.equal("disabled" in busy, false, "never the disabled attribute, which drops focus to the page");
  });

  test("a refusal (the pressed button is still there): focus stays on it and nothing else is focused", async () => {
    const { p, environment } = page();
    const pressed = p.element("Export");
    const other = p.element("Download");
    p.active = pressed;
    const done = keepFocus(pressed, [other], { environment, timeoutMs: 200 });
    p.run();
    assert.equal(await done, pressed);
    assert.equal(p.active, pressed);
  });

  test("an approval (the pressed Approve is removed on a later frame): focus goes to the first target that can take it", async () => {
    const { p, environment } = page();
    const approve = p.element("Approve this read");
    const nextAction = p.element("Make the clip from the read");
    nextAction.attributes.set("disabled", "");
    const outcome = p.element("clip step's status");
    p.active = approve;
    // The page re-renders on frame 3: Approve is gone.
    p.onFrame.set(3, () => approve.remove());
    const done = keepFocus(approve, [() => null, nextAction, () => outcome], { environment });
    p.run();
    assert.equal(await done, outcome, "the disabled next action is skipped");
    assert.equal(p.active, outcome);
    // With the next action enabled, it is chosen.
    const second = page();
    const approve2 = second.p.element("Approve this read");
    const next2 = second.p.element("Make the clip from the read");
    second.p.active = approve2;
    second.p.onFrame.set(2, () => approve2.remove());
    const done2 = keepFocus(approve2, [next2, second.p.element("status")], { environment: second.environment });
    second.p.run();
    assert.equal(await done2, next2);
  });

  test("a restore (the history reloads): focus waits for the same version's Restore to come back", async () => {
    const { p, environment } = page();
    const pressed = p.element("Restore version 3");
    p.active = pressed;
    let reloaded: FakeElement | null = null;
    p.onFrame.set(2, () => pressed.remove());
    // The new history lists its versions a few frames later.
    p.onFrame.set(9, () => void (reloaded = p.element("Restore version 3")));
    const done = keepFocus(pressed, [() => reloaded], { environment });
    p.run();
    assert.ok(reloaded);
    assert.equal(await done, reloaded);
    assert.equal(p.active, reloaded);
  });

  test("the person moved on (focus is elsewhere), or no control had focus: left alone", async () => {
    const { p, environment } = page();
    const pressed = p.element("Approve");
    const elsewhere = p.element("Chat input");
    const target = p.element("status");
    p.active = pressed;
    p.onFrame.set(2, () => {
      pressed.remove();
      p.active = elsewhere;
    });
    const done = keepFocus(pressed, [target], { environment });
    p.run();
    assert.equal(await done, null);
    assert.equal(p.active, elsewhere);
    assert.equal(await keepFocus(null, [target], { environment }), null);
  });

  test("nothing to focus before the time runs out: gives up, focus stays where the page put it", async () => {
    const { p, environment } = page();
    const pressed = p.element("Approve");
    p.active = pressed;
    p.onFrame.set(1, () => pressed.remove());
    const done = keepFocus(pressed, [() => null], { environment, timeoutMs: 100 });
    p.run();
    assert.equal(await done, null);
    assert.equal(focusLost(environment), true);
  });

  test("what can take focus: in the page, not disabled, not hidden", () => {
    const { p } = page();
    const shown = p.element("a");
    const disabled = p.element("b");
    disabled.attributes.set("disabled", "");
    const hidden = p.element("c");
    hidden.attributes.set("aria-hidden", "true");
    const gone = p.element("d");
    gone.isConnected = false;
    assert.deepEqual([shown, disabled, hidden, gone, null].map((element) => canTakeFocus(element)), [true, false, false, false, false]);
  });
});

// --- Markup ---------------------------------------------------------------------------------------

type Key = Awaited<ReturnType<typeof spareKey>>;
const view = async (s: Pick<Key, "ok">, projectId: string): Promise<ProjectView> => ({ ...(await s.ok<ProjectView>("get_project_state", { projectId })), targets: {}, recipes: {}, exports: [], autoApprove: false });
function context(v: ProjectView): ProjectContextValue {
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
  };
}
const render = (v: ProjectView, element: ReactElement) => renderToStaticMarkup(createElement(ProjectContext.Provider, { value: context(v) }, element));
const decode = (html: string) => html.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const host: PanelHost = { openPanel: () => undefined } as unknown as PanelHost;

/** Every `aria-describedby` id that names no element, or an element with nothing in it. */
function danglingDescriptions(html: string): string[] {
  const markup = decode(html);
  const ids = [...markup.matchAll(/aria-describedby="([^"]*)"/g)].flatMap((match) => match[1].split(/\s+/).filter(Boolean));
  return [...new Set(ids)].filter((id) => {
    if (!new RegExp(`\\sid="${escape(id)}"`).test(markup)) return true;
    return new RegExp(`\\sid="${escape(id)}"[^>]*>\\s*</`).test(markup);
  });
}

describe("descriptions point at something that says something (D29)", () => {
  test("the add-episode and Save series buttons: described only while their line has words", async () => {
    const s = await spareKey();
    // No series yet: the add-episode line says why it is blocked, and the button points to it.
    let v = await view(s, s.project.id);
    let html = render(v, createElement(SeriesPanel, { host }));
    assert.deepEqual(danglingDescriptions(html), []);
    const blocked = /<button[^>]*type="submit"[^>]*>(?:(?!<\/button>).)*Add episode/s.exec(decode(html))?.[0] ?? "";
    assert.match(blocked, /aria-describedby="/, "the blocked button is described");
    // A series saved, nothing wrong: the line is empty and neither button points to it.
    await s.ok(MICRODRAMA_TOOLS.saveSeries, { projectId: s.project.id, series: { logline: "A key that belongs to no one opens a door neither neighbor knew about.", premise: "Avery finds a key that is not hers in her mailbox.", cast: [{ characterId: s.avery, role: "Finds the key" }] } });
    v = await view(s, s.project.id);
    html = render(v, createElement(SeriesPanel, { host }));
    assert.deepEqual(danglingDescriptions(html), [], "no button points at an empty line");
    const add = /<button[^>]*type="submit"[^>]*>(?:(?!<\/button>).)*Add episode/s.exec(decode(html))?.[0] ?? "";
    assert.ok(add, "the add-episode button");
    assert.doesNotMatch(add, /aria-describedby/);
    assert.equal(generalText([], ""), "");
    assert.equal(generalText(["Needs a title."], "Not added"), "Needs a title.");
    assert.equal(generalText([], "Not added"), "Not added");
  });

  test("an episode's boards in the states D27 and D28 added: every description resolves", async () => {
    const s = await spareKey((_avery, jonah) => [
      { type: "broll", purpose: "cliffhanger", spokenLine: "Then whose door does it open?", onScreenText: "", visual: "The key turning slowly in an unmarked lock.", setting: "apartment hallway", productVisible: false, durationSeconds: 3, speakerId: jonah },
    ]);
    // A read and clip approved on beat 1, the voice-over approved on beat 3, then Avery's and Jonah's voices change.
    await s.approveRead(1, await s.read(1));
    await s.approveClip(1, await s.clip(1));
    await s.approveRead(3, (await s.submit(await s.ok("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 3, recipeId: TTS })))[0]);
    await s.read(2);
    const states: [string, ProjectView][] = [["approved", await view(s, s.project.id)]];
    await s.setVoice(s.avery, null);
    await s.setVoice(s.jonah, SARAH);
    states.push(["voices changed", await view(s, s.project.id)]);
    for (const [label, v] of states) {
      for (const [panel, element] of [
        ["Shots", createElement(ShotsTab, { host })],
        ["Export", createElement(EpisodeExportTab, {})],
        ["Series", createElement(SeriesPanel, { host })],
      ] as const) {
        assert.deepEqual(danglingDescriptions(render(v, element)), [], `${panel} tab, ${label}`);
      }
    }
  });

  test("the clip step's second button points at the reason beside the buttons only when that reason is its own", () => {
    const copy = (primary: string | null, secondary: string | null): BeatClipCopy => ({
      status: "Beat 1's clip is made from the approved read.",
      approved: null,
      outOfDate: null,
      primary: { label: "Make the clip from the read", disabledReason: primary },
      secondary: { label: "Make it in the model's own voice instead", disabledReason: secondary },
      fromRead: true,
    });
    for (const [primary, secondary] of [
      [null, "Approve a still first."],
      ["Beat 1 has no approved read yet.", null],
      ["Beat 1 has no approved read yet.", "Approve a still first."],
      ["Approve a still first.", "Approve a still first."],
    ] as const) {
      const html = renderToStaticMarkup(createElement(BeatClipStep, { beatIndex: 1, copy: copy(primary, secondary), busy: false, error: null, onPrimary: () => undefined, onSecondary: () => undefined }));
      assert.deepEqual(danglingDescriptions(html), [], `${primary} / ${secondary}`);
      const second = /<button(?:(?!<\/button>).)*own voice instead/s.exec(decode(html))?.[0] ?? "";
      const reason = /id="([^"]*-reason)"[^>]*>([^<]*)</.exec(decode(html));
      if (reason && second.includes(reason[1])) assert.equal(reason[2], secondary, "the reason it points to is its own");
    }
  });
});

describe("controls that keep focus, at rest (D29)", () => {
  const asset = (id: string): Asset =>
    ({ id, projectId: "p", kind: "image", mime: "image/png", width: 720, height: 1280, provenance: { source: "generated", recipeId: "mock-image", mock: true } }) as unknown as Asset;

  test("Approve and Archive are plain enabled buttons when nothing runs (no disabled, no aria-disabled)", () => {
    const html = decode(renderToStaticMarkup(createElement(ProjectContext.Provider, { value: context({ project: { id: "p" }, assets: [] } as unknown as ProjectView) }, createElement(CandidateGrid, { assets: [asset("a1")], onApprove: async () => undefined }))));
    for (const label of ["Approve", "Archive"]) {
      const button = new RegExp(`<button((?:(?!</button>).)*)>(?:(?!</button>).)*${label}</button>`, "s").exec(html)?.[1] ?? "";
      assert.ok(button, label);
      assert.doesNotMatch(button, /\s(?:aria-)?disabled="/, `${label} at rest`);
    }
  });

  test("a Restore button's id is the same after the history reloads", () => {
    assert.equal(restoreButtonId("piece", "s1", 3), restoreButtonId("piece", "s1", 3));
    assert.notEqual(restoreButtonId("piece", "s1", 3), restoreButtonId("brief", "s1", 3));
    assert.notEqual(restoreButtonId("piece", "s1", 3), restoreButtonId("piece", "s1", 1));
  });
});

// --- plain ------------------------------------------------------------------------------------------

/** The refusals the second review collected (December 22, 2026), as the server sent them. */
const REFUSALS = [
  "This audio is not a read of beat 1's line. Make one with generate_voice_over and beatIndex 1.",
  "This read card for beat 1 was made in Sarah, and Avery Lane's voice is now Adrian. Propose the read again (generate_voice_over with beatIndex 1); nothing was spent on this card.",
  "This clip card for beat 1 was made from a read (ab6d5914-1e83-4fa9-ba7b-725bc60ede70) that is not beat 1's approved read now. Propose the clip again (generate_clip with beatIndex 1); nothing was spent on this card.",
  "This asset is an approved reference or shot. Replace it before archiving.",
  "An episode is made one clip per beat, each in its speaker's voice; a recording with cutaways (and its read of every line) is one voice for the whole piece, so an episode does not take one. Export it with the component export (assemble_ad with strategy component).",
  "Beat 1 is spoken by Avery Lane, who has a voice (Sarah, Avery Lane's hosted voice), and beat 1 has no approved read, so this clip would carry the video model's own voice instead. Either make and approve beat 1's read in Avery Lane's voice (generate_voice_over with beatIndex 1, then approve kind voice), or name an image to video model for this run (recipeId) to use the model's own voice on purpose.",
  "Beat 1 has an approved read in Avery Lane's voice, and a first-and-last clip would carry the video model's own voice instead. Leave mode out to make the clip from the read, or name a first-and-last model for this run (recipeId) to use the model's own voice on purpose.",
  "Choose one of this beat's candidates.",
  'Beat 1 of "The key" names Avery Lane (in frame and speaking). Change that beat\'s cast in the script before unlinking Avery Lane.',
  "This series has no document yet. Save it first with microdrama_save_series (a logline and a premise), then add episodes.",
  'This script is episode 1\'s ("The key"). Pass its contentId to bring it up to date, or write the next episode as a new script.',
  "This is episode 1; an episode keeps its number. Leave episodeNumber out to bring it up to date.",
  "Beat 1's speaker, Avery Lane, is not in frame. Add Avery Lane to beat 1's inFrame, or make a character in frame the speaker.",
  "Beat 1 is a talking beat with no speaker. In an episode every talking beat names who speaks: set its speakerId to one of the linked characters (Avery Lane, Jonah Pike).",
  'Beat 1\'s purpose "cta" does not belong in an episode. Its beats use hook, setup, conflict, reveal, twist, cliffhanger.',
  "Beat 1 names Avery Lane, who is archived in the Library. Restore Avery Lane (archive_library_item with restore true), or take Avery Lane out of beat 1.",
];

describe("plain over the review's 16 refusals (D29)", () => {
  test("no tool call, record id, or bare parameter name is left in parentheses", () => {
    assert.equal(REFUSALS.length, 16);
    for (const refusal of REFUSALS) {
      const said = plain(refusal);
      for (const group of said.match(/\([^)]*\)/g) ?? []) {
        assert.doesNotMatch(group, /^\((?:approve\b|[a-z]+_[a-z_]+)/, `a tool call in: ${said}`);
        assert.doesNotMatch(group, /[0-9a-f]{8}-[0-9a-f]{4}-/, `a record id in: ${said}`);
        assert.doesNotMatch(group, /^\([a-z]{2,}[A-Z][A-Za-z]*(?:\s+[\w-]+)?\)$/, `a parameter name in: ${said}`);
      }
      assert.doesNotMatch(said, /\s[.,;:]/, `no space before punctuation: ${said}`);
    }
  });

  test("generate_clip's no-read refusal reads as a sentence", () => {
    assert.equal(
      plain(REFUSALS[5]),
      "Beat 1 is spoken by Avery Lane, who has a voice (Sarah, Avery Lane's hosted voice), and beat 1 has no approved read, so this clip would carry the video model's own voice instead. Either make and approve beat 1's read in Avery Lane's voice, or name an image to video model for this run to use the model's own voice on purpose.",
    );
    assert.equal(plain(REFUSALS[6]).includes("(recipeId)"), false);
  });

  test("the parentheses a person needs stay", () => {
    for (const kept of [
      "(Sarah, Avery Lane's hosted voice)",
      "(and its read of every line)",
      "(in frame and speaking)",
      "(a logline and a premise)",
      '("The key")',
      "(Avery Lane, Jonah Pike)",
    ]) {
      assert.ok(REFUSALS.some((refusal) => plain(refusal).includes(kept)), kept);
    }
    for (const sentence of [
      "Read off screen by Jonah Pike (the beat's speaker).",
      "Read in Avery Lane's voice (Fish Audio).",
      "Episode 2 is planned (its shots are made).",
      "Filmed on a phone (iPhone 15) by the window.",
      "Beat 2 runs long (4.5 s).",
    ]) {
      assert.equal(plain(sentence), sentence);
    }
    assert.equal(plain("Name a model for this run (recipeId)."), "Name a model for this run.");
    assert.equal(plain("Set the beat (beatIndex 2) first."), "Set the beat first.");
  });
});
