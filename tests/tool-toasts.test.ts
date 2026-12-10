/**
 * Toasts for what the assistant saved and for proposals waiting in the chat (D14), and the stack's
 * timing and placement (D13 follow-up): arrive full size, collapse to a pill after eight seconds,
 * hover and focus hold it, never dismiss on their own, and sit below the workspace tab bar.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { UGC_AD_PANELS } from "@creator-lab/content-ugc-ad";
import { VIDEO_PANELS } from "@creator-lab/content-video";
import { SOCIAL_POST_PANELS, SOCIAL_POST_TOOLS } from "@creator-lab/content-social-post";
import { ProposalCard } from "@/components/cards/proposal-card";
import { ToastStackView } from "@/components/project/job-toasts";
import { type JobToast, type ToastProject, addToasts, openDestination } from "@/lib/client/job-toasts";
import {
  COLLAPSE_AFTER_MS,
  EMPTY_STACK,
  type StackState,
  actionLabel,
  blurStack,
  enterStack,
  focusStack,
  isExpanded,
  leaveStack,
  pillLabel,
  showStack,
  stackAnchor,
  stackView,
  syncStack,
} from "@/lib/client/toast-stack";
import { isReadOnlyTool, proposalCardId, proposalToastFor, toolPlaces, toolToastFor, waitingProposals } from "@/lib/client/tool-toasts";
import { appPlugins } from "@/plugins/panels";
import type { GenerationProposal } from "@/lib/client/types";

const AVERY = randomUUID();
const VIDEO = randomUUID();
const AD = randomUUID();
const SCRIPT = randomUUID();

function project(contentTypeId: string, contents: { id: string; type: string; title: string; scriptId?: string }[] = []): ToastProject {
  return {
    view: { contents: contents.map((entry) => ({ mode: "full", ...entry })), pieces: [], characters: [{ item: { id: AVERY, bible: { name: "Avery Lane" } } }], products: [], scripts: [], assets: [] },
    contentTypeId,
    registry: appPlugins,
  } as unknown as ToastProject;
}

const video = project("video", [{ id: VIDEO, type: "video", title: "Ridgeline week", scriptId: SCRIPT }]);
const ad = project("ad", [{ id: AD, type: "ad", title: "Ridgeline launch", scriptId: SCRIPT }]);
const post = project("social-post");

const beats = (count: number, seconds: number) => Array.from({ length: count }, () => ({ type: "talking", durationSeconds: seconds }));

describe("what the assistant saved", () => {
  const toast = (name: string, input: unknown, output: unknown, view = video, turn = "turn-1") => toolToastFor(name, input, output, view, turn);

  test("each tool's toast names what was saved and links to the panel that shows it", () => {
    const script = toast("save_script", { beats: beats(12, 7) }, { script: { id: SCRIPT, version: 1, beats: beats(12, 6.8) } });
    assert.equal(script?.title, "Script saved: 12 beats, 82 s");
    assert.deepEqual(script?.destination, { panelId: VIDEO_PANELS.script, panelTitle: "Script", contentId: VIDEO, scriptId: SCRIPT });

    assert.equal(toast("save_brief", {}, {})?.destination?.panelId, VIDEO_PANELS.documents);
    assert.deepEqual(toast("save_brief", {}, {})?.destination?.document, { kind: "brief" });
    const bible = toast("save_character_bible", {}, { character: { id: AVERY, bible: { name: "Avery Lane" } } });
    assert.equal(bible?.title, "Character bible saved: Avery Lane");
    assert.deepEqual(bible?.destination?.document, { kind: "bible", id: AVERY });
    const product = toast("save_product", {}, { product: { id: "p1", name: "Ridgeline 32 oz" } });
    assert.equal(product?.title, "Product card saved: Ridgeline 32 oz");
    assert.deepEqual(product?.destination?.document, { kind: "product", id: "p1" });
    const restored = toast("restore_document_version", { kind: "product", subjectId: "p1", version: 2 }, { restoredFrom: 2 });
    assert.equal(restored?.title, "Restored version 2 of the product card");
    assert.equal(restored?.destination?.panelId, VIDEO_PANELS.documents);
    const restoredScript = toast("restore_document_version", { kind: "script", subjectId: SCRIPT, version: 1 }, { restoredFrom: 1 });
    assert.equal(restoredScript?.destination?.panelId, VIDEO_PANELS.script, "a restored script shows on the Script tab");

    const planned = toast("plan_shots", { scriptId: SCRIPT }, { id: VIDEO, shots: [{}, {}, {}, {}, {}, {}] });
    assert.equal(planned?.title, "Shots planned: 6 beats");
    assert.deepEqual(planned?.destination, { panelId: VIDEO_PANELS.shots, panelTitle: "Shots", contentId: VIDEO });
    const reset = toast("reset_shots", { contentId: VIDEO, beatIndex: 3 }, {});
    assert.deepEqual(reset?.destination, { panelId: VIDEO_PANELS.shots, panelTitle: "Shots", contentId: VIDEO, beatIndex: 3 });
    const short = toast("derive_short", { picks: [{}, {}, {}] }, { content: { id: "s1", title: "Ridgeline in 30 s", shots: [{}, {}, {}] } });
    assert.equal(short?.title, "Short created: 3 beats");
    assert.equal(short?.destination?.panelId, VIDEO_PANELS.shorts);
    assert.equal(toast("set_cut_order", { contentId: VIDEO }, {})?.destination?.panelId, VIDEO_PANELS.export);
    assert.equal(toast("create_set", { name: "Kitchen" }, {})?.title, "Set created: Kitchen");
    assert.equal(toast("create_set", { name: "Kitchen" }, {})?.destination?.panelId, VIDEO_PANELS.assets);
    assert.equal(toast("link_library_item", {}, {})?.destination?.panelId, VIDEO_PANELS.assets);

    assert.equal(toast("save_edl", { contentId: AD, draft: true }, { version: 1, edl: { windows: [] } }, ad)?.title, "Edit decision list drafted (version 1)");
    assert.equal(toast("save_edl", { contentId: AD, draft: true }, { version: 1 }, ad)?.destination?.panelId, UGC_AD_PANELS.export);
    assert.equal(toast("start_quick_ad", {}, { content: { id: AD } }, ad)?.destination?.panelId, UGC_AD_PANELS.quick);
    assert.equal(toast("derive_short", {}, {}, ad), null, "an Ad has no Shorts panel, so no toast");
  });

  test("tools that only read, proposals, and unknown tools get no toast", () => {
    for (const name of ["get_project_state", "list_assets", "list_recipes", "list_document_versions", "recipe_options"]) {
      assert.ok(isReadOnlyTool(name), name);
      assert.equal(toast(name, {}, {}), null, name);
    }
    for (const name of ["compose_still", "generate_clip", "approve", "propose_candidates", "made_up_tool"]) assert.equal(toast(name, {}, {}), null, name);
  });

  test("the same tool called again in one turn is one toast with its latest result; another turn is another toast", () => {
    let toasts: JobToast[] = [];
    toasts = addToasts(toasts, [toast("save_script", {}, { script: { id: SCRIPT, beats: beats(4, 5) } })!]);
    toasts = addToasts(toasts, [toolToastFor("save_script", {}, { script: { id: SCRIPT, beats: beats(6, 5) } }, video, "turn-1", "call-2")!]);
    assert.deepEqual(toasts.map((entry) => entry.title), ["Script saved: 6 beats, 30 s"]);
    toasts = addToasts(toasts, [toast("save_script", {}, { script: { id: SCRIPT, beats: beats(6, 5) } }, video, "turn-2")!]);
    assert.equal(toasts.length, 2);
  });

  test("a plugin declares its tools' places in its panels registration", () => {
    assert.equal(toolPlaces("social-post")[SOCIAL_POST_TOOLS.saveCopy] !== undefined, true);
    const copy = toolToastFor(SOCIAL_POST_TOOLS.saveCopy, {}, {}, post, "t");
    assert.deepEqual([copy?.title, copy?.destination?.panelId], ["Post copy saved", SOCIAL_POST_PANELS.post]);
    const exported = toolToastFor(SOCIAL_POST_TOOLS.export, {}, {}, post, "t");
    assert.deepEqual([exported?.title, exported?.destination?.panelId], ["Post export ready", SOCIAL_POST_PANELS.export]);
    assert.equal(toolToastFor("save_brief", {}, {}, post, "t")?.destination?.panelId, SOCIAL_POST_PANELS.post);
    assert.equal(toolToastFor("plan_shots", {}, {}, post, "t"), null, "a post has no Shots panel");
  });

  test("following a script toast opens Script with that script; a document toast selects the document", () => {
    const calls: string[] = [];
    const actions = { openPanel: (id: string) => calls.push(`panel:${id}`), selectContent: (id: string) => calls.push(`piece:${id}`), focusDocument: (focus: object) => calls.push(`focus:${JSON.stringify(focus)}`) };
    openDestination({ panelId: VIDEO_PANELS.script, panelTitle: "Script", scriptId: SCRIPT }, actions, 3);
    openDestination({ panelId: VIDEO_PANELS.documents, panelTitle: "Documents", document: { kind: "bible", id: AVERY } }, actions, 4);
    assert.deepEqual(calls, [`panel:${VIDEO_PANELS.script}`, `focus:{"scriptId":"${SCRIPT}","nonce":3}`, `panel:${VIDEO_PANELS.documents}`, `focus:{"document":{"kind":"bible","id":"${AVERY}"},"nonce":4}`]);
  });
});

describe("proposals waiting for approval", () => {
  const proposal = (overrides: Partial<GenerationProposal> = {}) =>
    ({ id: randomUUID(), count: 4, target: { kind: "shot", contentId: VIDEO, beatIndex: 2, slot: "still" }, ...overrides }) as GenerationProposal;

  test("the toast says what is waiting and offers Review", () => {
    const toast = proposalToastFor(proposal(), project("video", [{ id: VIDEO, type: "video", title: "Ridgeline week" }]));
    assert.equal(toast.title, "4 stills for beat 2 are waiting for your approval");
    assert.equal(toast.tone, "waiting");
    assert.equal(actionLabel(toast), "Review");
    assert.equal(proposalToastFor(proposal({ count: 1, target: { kind: "take", contentId: AD, slot: "clip" } }), ad).title, "Recording is waiting for your approval");
  });

  test("it clears when the proposal is approved or cancelled, and never shows for auto-approved or stored ones", () => {
    const items = [
      { proposal: proposal(), source: "assistant" },
      { proposal: proposal(), source: "assistant" },
      { proposal: proposal(), source: "history" },
      { proposal: proposal(), source: "panel" },
    ];
    const autoApproveOn = (source: string) => source !== "history" && source !== "panel";
    assert.equal(waitingProposals(items, () => false, new Set()).length, 3, "history never toasts");
    assert.deepEqual(waitingProposals(items, autoApproveOn, new Set()).map((item) => item.source), ["panel"], "auto-approved cards submit on their own");
    const approved = items[0]!.proposal.id;
    const cancelled = items[1]!.proposal.id;
    assert.deepEqual(waitingProposals(items, () => false, new Set([approved, cancelled])).map((item) => item.source), ["panel"]);
  });

  test("the card has a stable id and a marked Approve button for Review to focus", () => {
    const card = { ...proposal(), projectId: randomUUID(), capability: "text_to_image", recipeId: "mock-text-to-image", recipeTitle: "Mock", prompt: "Avery Lane at a kitchen counter.", references: [], estimate: { kind: "free", usd: 0, credits: 0, note: "" } } as GenerationProposal;
    const html = renderToStaticMarkup(createElement(ProposalCard, { proposal: card }));
    assert.match(html, new RegExp(`id="${proposalCardId(card.id)}"`));
    assert.match(html, /data-action="approve"[^>]*>.*Approve and generate/s);
  });
});

describe("the stack's timing", () => {
  const toast = (key: string, sources = [key]): JobToast => ({ key, tone: "ok", kind: "job", title: `Toast ${key}`, count: 1, sources, destination: { panelId: VIDEO_PANELS.shots, panelTitle: "Shots" } });
  const keys = (list: JobToast[]) => list.map((entry) => entry.key);

  test("a new toast is full size, then collapses after eight seconds; nothing is dismissed", () => {
    const toasts = [toast("a")];
    const state = syncStack(EMPTY_STACK, toasts, 0);
    assert.deepEqual(keys(stackView(toasts, state, 7999).expanded), ["a"]);
    const later = stackView(toasts, state, COLLAPSE_AFTER_MS);
    assert.deepEqual([keys(later.expanded), keys(later.collapsed)], [[], ["a"]]);
    assert.equal(stackView(toasts, state, 10 * 60_000).collapsed.length, 1, "still there ten minutes later");
    assert.ok(isExpanded(EMPTY_STACK, "unseen", 0), "a toast arriving this render is drawn full size");
  });

  test("hover holds the open ones past eight seconds; leaving collapses them then (whichever is later)", () => {
    const toasts = [toast("a")];
    let state: StackState = syncStack(EMPTY_STACK, toasts, 0);
    state = enterStack(state, 2000);
    assert.equal(stackView(toasts, state, 20_000).expanded.length, 1);
    state = leaveStack(state, 20_000);
    assert.equal(stackView(toasts, state, 20_000).collapsed.length, 1);
    // Leaving before eight seconds keeps the full eight.
    let early: StackState = enterStack(syncStack(EMPTY_STACK, toasts, 0), 1000);
    early = leaveStack(early, 3000);
    assert.equal(stackView(toasts, early, 7000).expanded.length, 1);
    assert.equal(stackView(toasts, early, 8000).expanded.length, 0);
  });

  test("keyboard focus inside keeps it open; hovering the pill does not reopen collapsed ones", () => {
    const toasts = [toast("a"), toast("b")];
    let state: StackState = syncStack(EMPTY_STACK, [toasts[0]!], 0);
    state = syncStack(state, toasts, 9000);
    state = focusStack(state, 9500);
    assert.deepEqual(keys(stackView(toasts, state, 30_000).expanded), ["b"], "b was open when focus came in; a was already collapsed");
    state = blurStack(state, 30_000);
    assert.equal(stackView(toasts, state, 30_000).expanded.length, 0);
  });

  test("Show opens them all until the pointer leaves plus eight seconds", () => {
    const toasts = ["a", "b", "c"].map((key) => toast(key));
    let state: StackState = syncStack(EMPTY_STACK, toasts, 0);
    assert.equal(stackView(toasts, state, 9000).collapsed.length, 3);
    state = enterStack(state, 9000);
    state = showStack(state, 9100);
    assert.equal(stackView(toasts, state, 60_000).expanded.length, 3);
    state = leaveStack(state, 60_000);
    assert.equal(stackView(toasts, state, 67_999).expanded.length, 3);
    assert.equal(stackView(toasts, state, 68_000).collapsed.length, 3);
  });

  test("newest first, four at most; a toast that grew counts as new; the pill's words", () => {
    const toasts = ["a", "b", "c", "d", "e"].map((key) => toast(key));
    let state: StackState = EMPTY_STACK;
    toasts.forEach((_, index) => (state = syncStack(state, toasts.slice(0, index + 1), index * 100)));
    const view = stackView(toasts, state, 500);
    assert.deepEqual([keys(view.expanded), keys(view.collapsed)], [["e", "d", "c", "b"], ["a"]]);
    const grown = [toast("a", ["a", "a2"]), ...toasts.slice(1)];
    state = syncStack(state, grown, 600);
    assert.equal(stackView(grown, state, 600).expanded[0]?.key, "a");
    assert.equal(pillLabel([toast("a")]), "Toast a");
    assert.equal(pillLabel([toast("a"), toast("b"), toast("c")]), "3 finished");
    assert.equal(pillLabel([{ title: "x", kind: "proposal" }, { title: "y", kind: "proposal" }]), "2 waiting");
  });

  test("the stack sits centered on the workspace below its tab bar, inside a narrow window", () => {
    assert.deepEqual(stackAnchor({ left: 612, right: 1440 }, 114, 1440), { top: 122, left: 834, width: 384 });
    const narrow = stackAnchor({ left: 612, right: 1024 }, 114, 390);
    assert.deepEqual(narrow, { top: 122, left: 16, width: 358 });
    assert.ok(narrow.left + narrow.width <= 390 - 16);
  });
});

describe("the stack as drawn", () => {
  const toast = (key: string, overrides: Partial<JobToast> = {}): JobToast => ({ key, tone: "ok", kind: "job", title: `${key} stills ready for beat 2`, count: 1, sources: [key], destination: { panelId: VIDEO_PANELS.shots, panelTitle: "Shots" }, ...overrides });
  const handlers = { onOpen: () => undefined, onDismiss: () => undefined, onDismissAll: () => undefined, onShow: () => undefined };

  test("full-size toasts and the one-line pill, in a polite status region", () => {
    const html = renderToStaticMarkup(createElement(ToastStackView, { ...handlers, view: { expanded: [toast("4")], collapsed: [toast("2"), toast("3")] } }));
    assert.match(html, /role="status"/);
    assert.match(html, /aria-live="polite"/);
    assert.equal(html.match(/data-testid="job-toast"/g)?.length, 1);
    assert.match(html, /View in Shots/);
    assert.match(html, /data-testid="toast-pill"[^>]*h-8/);
    assert.match(html, /2 finished.*Show/s);
    assert.match(html, /motion-reduce:animate-none/);
    const single = renderToStaticMarkup(createElement(ToastStackView, { ...handlers, view: { expanded: [], collapsed: [toast("4")] } }));
    assert.match(single, /4 stills ready for beat 2.*View in Shots/s);
    const waiting = renderToStaticMarkup(createElement(ToastStackView, { ...handlers, view: { expanded: [toast("p", { tone: "waiting", kind: "proposal", review: "p", destination: null, title: "4 stills for beat 2 are waiting for your approval" })], collapsed: [] } }));
    assert.match(waiting, /data-tone="waiting"/);
    assert.match(waiting, />Review</);
    const showing = renderToStaticMarkup(createElement(ToastStackView, { ...handlers, showing: true, view: { expanded: [toast("a")], collapsed: [toast("b"), toast("c")] } }));
    assert.match(showing, /\+2 more/);
  });

  test("the pill's link opens the toast, Show shows, and dismiss dismisses", () => {
    const events: string[] = [];
    const record = { onOpen: (entry: JobToast) => events.push(`open:${entry.key}`), onDismiss: (key: string) => events.push(`dismiss:${key}`), onDismissAll: () => events.push("all"), onShow: () => events.push("show") };
    const buttons = (tree: ReactNode) => findAll(tree, (element) => typeof (element.props as { onClick?: unknown }).onClick === "function");
    const click = (tree: ReactNode, match: (element: ReactElement) => boolean) => (buttons(tree).find(match)!.props as { onClick: () => void }).onClick();
    const single = ToastStackView({ ...record, view: { expanded: [], collapsed: [toast("4")] } });
    click(single, (element) => textOf(element) === "View in Shots");
    click(single, (element) => (element.props as { "aria-label"?: string })["aria-label"] === "Dismiss: 4 stills ready for beat 2");
    const many = ToastStackView({ ...record, view: { expanded: [], collapsed: [toast("2"), toast("3")] } });
    click(many, (element) => textOf(element) === "Show");
    assert.deepEqual(events, ["open:4", "dismiss:4", "show"]);
  });
});

function findAll(node: ReactNode, match: (element: ReactElement) => boolean): ReactElement[] {
  if (Array.isArray(node)) return node.flatMap((child) => findAll(child, match));
  if (!isValidElement(node)) return [];
  const props = node.props as { children?: ReactNode };
  return [...(match(node) ? [node] : []), ...findAll(props.children, match)];
}

function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (!isValidElement(node)) return "";
  return textOf((node.props as { children?: ReactNode }).children);
}
