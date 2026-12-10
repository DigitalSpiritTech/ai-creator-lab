/**
 * Finished-generation toasts (D13): which jobs toast, what each says in product words, and the
 * panel each links to (where the target's placeholder tile is drawn), read from the registry.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { UGC_AD_PANELS } from "@creator-lab/content-ugc-ad";
import { VIDEO_PANELS } from "@creator-lab/content-video";
import { SOCIAL_POST_PANELS } from "@creator-lab/content-social-post";
import type { ChainView } from "@creator-lab/executors/chain";
import { ToastStack } from "@/components/project/job-toasts";
import {
  EMPTY_WATCH,
  type FocusedBeat,
  type JobToast,
  type ToastProject,
  addToasts,
  chainToastFor,
  destinationFor,
  finishedSince,
  jobPlaces,
  observePoll,
  openDestination,
  shortenError,
  submittedJobIds,
  titleWithCount,
  toastFor,
  visibleToasts,
  watchSubmitted,
} from "@/lib/client/job-toasts";
import { appPlugins } from "@/plugins/panels";
import type { GenerationTarget, Job } from "@/lib/client/types";

const AVERY = randomUUID();
const PRODUCT = randomUUID();
const AD = randomUUID();
const QUICK = randomUUID();
const VIDEO = randomUUID();
const SHORT = randomUUID();
const POST = randomUUID();
const SCRIPT = randomUUID();

const scripts = [{ id: SCRIPT, beats: [{ type: "talking" }, { type: "broll" }, { type: "talking" }, { type: "broll" }] }];
const characters = [{ item: { id: AVERY, bible: { name: "Avery Lane" } } }];

function project(contentTypeId: string, contents: { id: string; type: string; title: string; mode?: string }[]): ToastProject {
  return {
    view: { contents: contents.map((entry) => ({ mode: "full", scriptId: SCRIPT, ...entry })), pieces: [], characters, products: [{ id: PRODUCT }], scripts, assets: [{ id: "loose-1", kind: "image" }] },
    contentTypeId,
    registry: appPlugins,
  } as unknown as ToastProject;
}

const adProject = project("ad", [{ id: AD, type: "ad", title: "Ridgeline launch" }]);
const videoProject = project("video", [
  { id: VIDEO, type: "video", title: "Ridgeline week" },
  { id: SHORT, type: "short", title: "Ridgeline in 30 s" },
]);
const postProject = project("social-post", []);

let created = 0;
function job(target: GenerationTarget, status: "running" | "completed" | "failed", options: { outputs?: number; error?: string; id?: string } = {}): Job {
  created += 1;
  const base = { id: options.id ?? randomUUID(), status, request: { target }, recipeId: "mock-text-to-image", notice: null, createdAt: created, updatedAt: created };
  if (status === "completed") return { ...base, outputs: Array.from({ length: options.outputs ?? 1 }, () => randomUUID()) } as unknown as Job;
  if (status === "failed") return { ...base, error: { code: "provider", message: options.error ?? "The provider refused the request.", retryable: false } } as unknown as Job;
  return base as unknown as Job;
}

const still = (beatIndex = 2, contentId = AD): GenerationTarget => ({ kind: "shot", contentId, beatIndex, slot: "still" });

function chain(target: GenerationTarget, status: ChainView["status"], jobId: string | null, extra: Partial<ChainView> = {}): ChainView {
  return { id: extra.id ?? "chain-1", status, target, recipeId: "mock-image-to-video", totalSeconds: 24, segmentCount: 3, segmentsMade: 0, currentSegment: 1, jobId, reservedUsd: 0, summary: "", notice: null, outputAssetId: null, updatedAt: 1, ...extra };
}

describe("which jobs toast", () => {
  test("nothing toasts on first load, even jobs that just finished", () => {
    const done = job(still(), "completed", { outputs: 4 });
    const first = observePoll(EMPTY_WATCH, { unfinished: [], recent: [done] });
    assert.deepEqual(first.jobs, []);
    assert.deepEqual(finishedSince(new Set(), { unfinished: [], recent: [done] }), []);
  });

  test("a job seen running toasts once when it completes or fails", () => {
    const made = job(still(), "running");
    const broken = job(still(3), "running");
    let watch = observePoll(EMPTY_WATCH, { unfinished: [made, broken], recent: [] }).watch;
    const later = { unfinished: [], recent: [{ ...made, status: "completed", outputs: ["a"] } as unknown as Job, { ...broken, status: "failed", error: { code: "provider", message: "No.", retryable: false } } as unknown as Job] };
    const second = observePoll(watch, later);
    assert.deepEqual(second.jobs.map((entry) => entry.id), [made.id, broken.id]);
    watch = second.watch;
    assert.deepEqual(observePoll(watch, later).jobs, [], "the next poll still lists them under recent; no second toast");
  });

  test("a job the gate submitted that finished before the next poll still toasts", () => {
    const quick = job(still(), "completed");
    const watch = watchSubmitted(EMPTY_WATCH, [quick.id]);
    assert.equal(observePoll(watch, { unfinished: [], recent: [quick] }).jobs.length, 1);
    assert.deepEqual(
      submittedJobIds([
        { outcome: "started", job: { id: "a" } },
        { outcome: "completed", job: { id: "b" } },
        { outcome: "failed", job: { id: "c" } },
        { outcome: "blocked", job: null },
      ]),
      ["a", "b"],
    );
  });

  test("a chained recording toasts once for the whole recording, never per segment", () => {
    const target: GenerationTarget = { kind: "take", contentId: AD, slot: "clip" };
    const one = job(target, "running");
    let watch = observePoll(EMPTY_WATCH, { unfinished: [one], recent: [], chains: [chain(target, "running", one.id)] }).watch;
    const two = job(target, "running");
    const done1 = { ...one, status: "completed", outputs: ["s1"] } as unknown as Job;
    let poll = observePoll(watch, { unfinished: [two], recent: [done1], chains: [chain(target, "running", two.id, { segmentsMade: 1, currentSegment: 2 })] });
    assert.deepEqual(poll.jobs, [], "segment 1 finishing is not a toast");
    watch = poll.watch;
    const done2 = { ...two, status: "completed", outputs: ["s2"] } as unknown as Job;
    // Between segments no job is unfinished; the chain is stitching.
    poll = observePoll(watch, { unfinished: [], recent: [done1, done2], chains: [chain(target, "stitching", null, { segmentsMade: 3, currentSegment: null })] });
    assert.deepEqual(poll.jobs, []);
    assert.deepEqual(poll.chains, []);
    watch = poll.watch;
    poll = observePoll(watch, { unfinished: [], recent: [done1, done2], chains: [chain(target, "completed", null, { outputAssetId: randomUUID() })] });
    assert.deepEqual(poll.jobs, []);
    assert.equal(poll.chains.length, 1);
    const toast = chainToastFor(poll.chains[0]!, adProject);
    assert.equal(toast.title, "Recording ready");
    assert.equal(toast.destination?.panelId, UGC_AD_PANELS.export);
    assert.deepEqual(observePoll(poll.watch, { unfinished: [], recent: [], chains: [chain(target, "completed", null)] }).chains, [], "once");
    const failed = chainToastFor(chain({ kind: "shot", contentId: AD, beatIndex: 3, slot: "clip" }, "failed", null, { notice: "Segment 2 came back black twice. The 1 segment already made is kept." }), adProject);
    assert.equal(failed.title, "Clip for beat 3 failed");
    assert.equal(failed.detail, "Segment 2 came back black twice.");
    assert.equal(failed.tone, "error");
  });
});

describe("what a toast says", () => {
  const titles = (target: GenerationTarget, outputs: number, view = adProject) => toastFor(job(target, "completed", { outputs }), view).title;

  test("every target kind in product words, with counts", () => {
    assert.equal(titles(still(), 4), "4 stills ready for beat 2");
    assert.equal(titles(still(), 1), "Still ready for beat 2");
    assert.equal(titles({ kind: "shot", contentId: SHORT, beatIndex: 3, slot: "clip" }, 1, videoProject), "Clip ready for beat 3 (Short: Ridgeline in 30 s)");
    assert.equal(titles({ kind: "shot", contentId: VIDEO, beatIndex: 2, slot: "still" }, 2, videoProject), "2 stills ready for beat 2 (Video: Ridgeline week)");
    assert.equal(titles({ kind: "character_reference", characterId: AVERY, slot: "face" }, 4), "4 face candidates ready for Avery Lane");
    assert.equal(titles({ kind: "character_reference", characterId: AVERY, slot: "body" }, 1), "Body reference ready for Avery Lane");
    assert.equal(titles({ kind: "reference_sheet", characterId: AVERY }, 1), "Reference sheet ready");
    assert.equal(titles({ kind: "product_image", productId: PRODUCT }, 3), "3 product photos ready");
    assert.equal(titles({ kind: "shot", contentId: AD, beatIndex: 4, slot: "voice" }, 1), "Voice-over ready for beat 4");
    assert.equal(titles({ kind: "shot", contentId: AD, beatIndex: 3, slot: "voice" }, 1), "Voice recording ready for beat 3", "a talking beat's line is a voice recording");
    assert.equal(titles({ kind: "take", contentId: AD, slot: "clip" }, 1), "Recording ready");
    assert.equal(titles({ kind: "take", contentId: AD, slot: "transcript" }, 1), "Transcript ready");
    assert.equal(titles({ kind: "piece", contentId: POST, slot: "4:5" }, 2, postProject), "2 stills ready in 4:5");
    assert.equal(toastFor({ ...job({ kind: "loose" }, "completed"), outputs: ["loose-1"] } as unknown as Job, adProject).title, "Image ready");
  });

  test("a failure names the place, uses the destructive tone, and shortens the reason", () => {
    const long = `The provider refused the request because ${"the prompt was too long and ".repeat(8)}it stopped. Try a shorter prompt.`;
    const toast = toastFor(job(still(), "failed", { error: long }), adProject);
    assert.equal(toast.title, "Still for beat 2 failed");
    assert.equal(toast.tone, "error");
    assert.ok(toast.detail && toast.detail.length <= 140 && toast.detail.endsWith("…"), toast.detail ?? "");
    assert.equal(toast.destination?.panelId, UGC_AD_PANELS.shots, "the failure shows in the tile there, so the same link");
    assert.equal(shortenError("Out of credits. Add some in Settings."), "Out of credits.");
  });

  test("jobs for the same place add up in one toast; failures stay apart", () => {
    let toasts: JobToast[] = [];
    for (let index = 0; index < 4; index += 1) toasts = addToasts(toasts, [toastFor(job(still(), "completed"), adProject)]);
    toasts = addToasts(toasts, [toastFor(job(still(), "failed"), adProject)]);
    assert.deepEqual(toasts.map((toast) => toast.title), ["4 stills ready for beat 2", "Still for beat 2 failed"]);
    const again = addToasts(toasts, [{ ...toasts[0]! }]);
    assert.equal(again[0]!.count, 4, "the same job is never counted twice");
  });

  test("never says take or scene", () => {
    const targets: [GenerationTarget, ToastProject][] = [
      [{ kind: "take", contentId: AD, slot: "clip" }, adProject],
      [{ kind: "take", contentId: AD, slot: "transcript" }, adProject],
      [{ kind: "shot", contentId: SHORT, beatIndex: 1, slot: "clip" }, videoProject],
    ];
    for (const [target, view] of targets) {
      for (const toast of [toastFor(job(target, "completed", { outputs: 2 }), view), toastFor(job(target, "failed"), view)]) {
        const text = `${toast.title} ${toast.destination?.panelTitle ?? ""}`;
        assert.doesNotMatch(text, /\btakes?\b|\bscenes?\b/i, text);
      }
    }
  });
});

describe("where a toast links", () => {
  const to = (target: GenerationTarget, view: ToastProject) => destinationFor(target, view);

  test("the panel that draws the target's placeholder tile, from the registry", () => {
    assert.deepEqual(to(still(), adProject), { panelId: UGC_AD_PANELS.shots, panelTitle: "Shots", contentId: AD, beatIndex: 2 });
    assert.deepEqual(to({ kind: "shot", contentId: VIDEO, beatIndex: 5, slot: "clip" }, videoProject), { panelId: VIDEO_PANELS.shots, panelTitle: "Shots", contentId: VIDEO, beatIndex: 5 });
    assert.equal(to({ kind: "shot", contentId: SHORT, beatIndex: 1, slot: "clip" }, videoProject)?.panelId, VIDEO_PANELS.shots, "a Short's beats are on Shots with the Short selected");
    for (const target of [{ kind: "character_reference", characterId: AVERY, slot: "face" }, { kind: "reference_sheet", characterId: AVERY }, { kind: "product_image", productId: PRODUCT }, { kind: "loose" }] as GenerationTarget[]) {
      assert.equal(to(target, adProject)?.panelId, UGC_AD_PANELS.assets, target.kind);
      assert.equal(to(target, videoProject)?.panelId, VIDEO_PANELS.assets, target.kind);
    }
    assert.deepEqual(to({ kind: "take", contentId: AD, slot: "transcript" }, adProject), { panelId: UGC_AD_PANELS.export, panelTitle: "Export", contentId: AD });
    assert.deepEqual(to({ kind: "piece", contentId: POST, slot: "1:1" }, postProject), { panelId: SOCIAL_POST_PANELS.stills, panelTitle: "Stills" });
    assert.equal(to({ kind: "loose" }, postProject)?.panelId, SOCIAL_POST_PANELS.post, "a content type with no Assets panel falls back to its default panel");
    assert.equal(to(still(), project("not-installed", [])), null);
  });

  test("a Quick Ad's beat goes to its mode's panel", () => {
    const quick = project("ad", [{ id: QUICK, type: "ad", title: "Quick Ad", mode: "quick" }]);
    assert.equal(to(still(1, QUICK), quick)?.panelId, UGC_AD_PANELS.quick);
  });

  test("the places are derived from the panel components, one mapping per content type", () => {
    assert.deepEqual(jobPlaces("ad"), {
      character_reference: UGC_AD_PANELS.assets,
      reference_sheet: UGC_AD_PANELS.assets,
      product_image: UGC_AD_PANELS.assets,
      loose: UGC_AD_PANELS.assets,
      shot: UGC_AD_PANELS.shots,
      take: UGC_AD_PANELS.export,
    });
    assert.equal(jobPlaces("video").shot, VIDEO_PANELS.shots);
    assert.deepEqual(jobPlaces("social-post"), { piece: SOCIAL_POST_PANELS.stills });
  });

  test("following a link opens the panel, selects the piece, and focuses the beat", () => {
    const calls: string[] = [];
    const focus: FocusedBeat[] = [];
    openDestination({ panelId: VIDEO_PANELS.shots, panelTitle: "Shots", contentId: SHORT, beatIndex: 3 }, { openPanel: (id) => calls.push(`panel:${id}`), selectContent: (id) => calls.push(`piece:${id}`), focusBeat: (entry) => focus.push(entry) }, 7);
    assert.deepEqual(calls, [`panel:${VIDEO_PANELS.shots}`, `piece:${SHORT}`]);
    assert.deepEqual(focus, [{ contentId: SHORT, beatIndex: 3, nonce: 7 }]);
  });
});

describe("the toast stack", () => {
  const toast = (title: string, tone: JobToast["tone"] = "ok"): JobToast => ({
    key: `${tone}:${title}`,
    tone,
    title,
    count: 1,
    sources: [title],
    subject: { one: title, many: title, place: "" },
    destination: { panelId: UGC_AD_PANELS.shots, panelTitle: "Shots", contentId: AD, beatIndex: 2 },
  });

  test("shows at most four, collapses the rest, and is a polite status region", () => {
    const toasts = ["a", "b", "c", "d", "e", "f"].map((title) => toast(title));
    assert.deepEqual(visibleToasts(toasts).shown.map((entry) => entry.title), ["c", "d", "e", "f"]);
    const html = renderToStaticMarkup(createElement(ToastStack, { toasts, onOpen: () => undefined, onDismiss: () => undefined, onDismissAll: () => undefined }));
    assert.match(html, /role="status"/);
    assert.match(html, /aria-live="polite"/);
    assert.equal(html.match(/data-testid="job-toast"/g)?.length, 4);
    assert.match(html, /\+2 more/);
    assert.match(html, /View in Shots/);
    assert.match(html, /aria-label="Dismiss: f"/);
    const failed = renderToStaticMarkup(createElement(ToastStack, { toasts: [{ ...toast("Still for beat 2 failed", "error"), detail: "Out of credits." }], onOpen: () => undefined, onDismiss: () => undefined, onDismissAll: () => undefined }));
    assert.match(failed, /data-tone="error"/);
    assert.match(failed, /text-destructive/);
    assert.match(failed, /Out of credits\./);
  });

  test("the link button opens the toast and the dismiss button dismisses it", () => {
    const opened: string[] = [];
    const dismissed: string[] = [];
    const tree = ToastStack({ toasts: [toast("4 stills ready for beat 2")], onOpen: (entry) => opened.push(entry.title), onDismiss: (key) => dismissed.push(key), onDismissAll: () => undefined });
    const buttons = findAll(tree, (element) => typeof (element.props as { onClick?: unknown }).onClick === "function");
    const view = buttons.find((element) => textOf(element).startsWith("View in Shots"));
    const dismiss = buttons.find((element) => (element.props as { "aria-label"?: string })["aria-label"]?.startsWith("Dismiss"));
    (view!.props as { onClick: () => void }).onClick();
    (dismiss!.props as { onClick: () => void }).onClick();
    assert.deepEqual(opened, ["4 stills ready for beat 2"]);
    assert.deepEqual(dismissed, ["ok:4 stills ready for beat 2"]);
  });

  test("the page title counts unread toasts while the tab is hidden", () => {
    assert.equal(titleWithCount("AI Creator Lab", 2), "(2) AI Creator Lab");
    assert.equal(titleWithCount("(2) AI Creator Lab", 3), "(3) AI Creator Lab");
    assert.equal(titleWithCount("(3) AI Creator Lab", 0), "AI Creator Lab");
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

