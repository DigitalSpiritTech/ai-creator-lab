/**
 * D22: an Ad's recording panel with a read. When the character has a hosted voice, the read (every
 * line in that voice) is its own step with its own approval before the recording; the recording
 * step says which voice it carries, before and after approval; a recording made without a read says
 * it carries the video model's own voice; with no hosted voice the panel works as before with one
 * line saying where a voice is chosen. Also: the requests each control sends, the conflict on
 * approving a read whose lines changed, `recipe_options` with the hosted voice's id, and the Assets
 * tab's voice sample line.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { VOICE_ID_SLOT } from "@creator-lab/core/catalog";
import { staleReadMessage } from "@creator-lab/core/domain/read";
import type { ContentPiece } from "@creator-lab/core/domain/content";
import type { ProviderVoice } from "@creator-lab/core/domain/library";
import { promptNote, recipeOptionsQuery } from "@/components/cards/proposal-card";
import { PromptStyleSchema } from "@creator-lab/core/catalog";
import { readText } from "@creator-lab/core/domain/read";
import { renderPrompt } from "@creator-lab/recipes/render";
import { CutawaysPanel } from "@/components/project/cutaways-panel";
import { ProjectContext } from "@/components/project/project-context";
import { ReadStep } from "@/components/project/recording-steps";
import { recipeOptionsParams } from "@/lib/client/api";
import { describeTarget } from "@/lib/client/format";
import { type ToastProject, toastSubject, toastTitle } from "@/lib/client/job-toasts";
import {
  NO_VOICE_LINE,
  READ_COUNT,
  type RecordingSummary,
  approveRead,
  forPerson,
  ownVoiceRecipe,
  proposeRead,
  proposeTake,
  readStepCopy,
  readStepState,
  recordingStepCopy,
  voiceName,
} from "@/lib/client/recording";
import type { Asset, GenerationProposal, Job, ProjectView, RecipeOptionsView } from "@/lib/client/types";
import { STOCK_VOICES, voiceSampleLine } from "@/lib/client/voices";

const PROJECT = randomUUID();
const CONTENT = randomUUID();
const SARAH: ProviderVoice = STOCK_VOICES.find((voice) => voice.label === "Sarah")!;
const ADRIAN: ProviderVoice = STOCK_VOICES.find((voice) => voice.label === "Adrian")!;
const NOW = "2026-12-22T10:00:00.000Z";
const READ_A = randomUUID();
const READ_B = randomUUID();
const TAKE = randomUUID();

function audio(id: string): Asset {
  return {
    id,
    projectId: PROJECT,
    kind: "audio",
    mime: "audio/wav",
    audio: { durationSeconds: 9.4, codec: "pcm_s16le", transcript: "Ice at seven, still ice at five." },
    provenance: { source: "generated", recipeId: "mock-text-to-speech", jobId: randomUUID(), mock: true, inputs: [] },
    state: { state: "active" },
  } as unknown as Asset;
}

function video(id: string): Asset {
  return {
    id,
    projectId: PROJECT,
    kind: "video",
    mime: "video/mp4",
    video: { durationSeconds: 9.4, hasAudio: true },
    provenance: { source: "generated", recipeId: "mock-speech-to-video", jobId: randomUUID(), mock: true, inputs: [] },
    state: { state: "active" },
  } as unknown as Asset;
}

type Read = RecordingSummary["read"];
type Take = RecordingSummary["take"];
const EMPTY_READ: Read = { state: "empty", assetId: null, candidateIds: [], staleBeats: [], voice: null };
const NO_TAKE: Take = { state: "empty", assetId: null, fromRead: false, readAssetId: null, readVoice: null };

function recording(voice: ProviderVoice | null, read: Partial<Read> = {}, take: Partial<Take> = {}): RecordingSummary {
  return { read: { ...EMPTY_READ, ...read }, take: { ...NO_TAKE, ...take }, voice };
}

function content(takeApproved: boolean): ContentPiece {
  return {
    id: CONTENT,
    type: "ad",
    format: "9:16",
    title: "Cold at five",
    scriptId: randomUUID(),
    scriptVersion: 2,
    take: takeApproved ? { state: "approved", candidateIds: [TAKE], assetId: TAKE, approvedAt: NOW } : { state: "empty" },
    edl: null,
    shots: [],
  } as unknown as ContentPiece;
}

function panel(summary: RecordingSummary | null, options: { takeApproved?: boolean; jobs?: Job[] } = {}): string {
  const piece = content(!!options.takeApproved);
  const view = {
    project: { id: PROJECT },
    scripts: [],
    contents: [piece],
    summaries: [{ contentId: CONTENT, recording: summary }],
    assets: [audio(READ_A), audio(READ_B), video(TAKE)],
    characters: [],
    recipes: { "mock-text-to-speech": "Mock text to speech" },
    exports: [],
  } as unknown as ProjectView;
  const value = {
    projectId: PROJECT,
    view,
    refresh: async () => undefined,
    propose: () => undefined,
    submitted: () => undefined,
    notify: () => undefined,
    jobs: { unfinished: options.jobs ?? [], recent: [] },
    selectedContentId: null,
    selectContent: () => undefined,
  };
  return renderToStaticMarkup(createElement(ProjectContext.Provider, { value }, createElement(CutawaysPanel, { content: piece })));
}

/** The text of the page without tags, so a sentence split by markup still matches. */
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, " ");
const button = (html: string, label: string) => new RegExp(`<button[^>]*>(?:<svg.*?</svg>)?\\s*${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</button>`).test(html.replace(/&#x27;|&#39;/g, "'"));

describe("the panel's states", () => {
  test("no hosted voice: the panel as before, with one line saying where a voice is chosen", () => {
    const html = panel(recording(null));
    assert.doesNotMatch(html, /data-testid="read-step"/);
    assert.match(text(html), /The talking recording/);
    assert.ok(button(html, "Make the talking recording"));
    assert.match(text(html), new RegExp(NO_VOICE_LINE.replace(/[.;]/g, "\\$&")));
    assert.match(NO_VOICE_LINE, /on the Assets tab/);
    assert.ok(!button(html, "Make the recording without the read"));
    // A view from before A41 (no recording summary) draws the same panel.
    assert.equal(text(panel(null)), text(html));
  });

  test("a hosted voice and no read: the read is step 1 and named, and the recording only offers the model's own voice", () => {
    const html = panel(recording(SARAH));
    const read = /<section[^>]*data-testid="read-step".*?<\/section>/s.exec(html)?.[0] ?? "";
    const take = /<section[^>]*data-testid="recording-step".*?<\/section>/s.exec(html)?.[0] ?? "";
    assert.ok(read && take);
    assert.ok(html.indexOf('data-testid="read-step"') < html.indexOf('data-testid="recording-step"'), "the read comes before the recording");
    assert.match(text(read), /1\. The read Sarah · Fish Audio/);
    assert.match(text(read), /Every line of the Ad, read once in Sarah's voice as one recording\. Approve a read before any video is made, so one voice carries the whole recording\./);
    assert.ok(button(read, "Make the read"));
    assert.match(text(take), /2\. The recording/);
    assert.match(text(take), /Approve a read first, so the recording carries Sarah's voice\. A recording made without one carries the video model's own voice\./);
    assert.ok(button(take, "Make the recording without the read"));
    assert.ok(!button(take, "Make the recording from the read"));
  });

  test("read candidates: each can be heard and approved, and running reads show where they land", () => {
    const job = { id: randomUUID(), status: "running", recipeId: "mock-text-to-speech", request: { target: { kind: "take", contentId: CONTENT, slot: "read" } } } as unknown as Job;
    const html = panel(recording(SARAH, { state: "open", candidateIds: [READ_A, READ_B], voice: SARAH }), { jobs: [job] });
    assert.match(text(html), /Listen to the reads and approve one\. The recording will follow the one you approve\./);
    assert.equal(html.match(/<audio[^>]*controls/g)?.length, 2, "both reads play");
    assert.equal(html.match(/Approve this read/g)?.length, 2);
    assert.ok(button(html, "Make another read"));
    assert.match(html, /data-testid="pending-card"[^>]*role="status"/);
  });

  test("a read approved: the recording is made from it and names the voice", () => {
    const html = panel(recording(SARAH, { state: "approved", assetId: READ_A, candidateIds: [READ_A], voice: SARAH }));
    assert.match(text(html), /Read approved in Sarah's voice\. The recording follows it\./);
    assert.match(text(html), /The recording follows the approved read, so it carries Sarah's voice from the first line to the last\./);
    assert.ok(button(html, "Make the recording from the read"));
    assert.ok(button(html, "Make it in the model's own voice instead"));
    assert.doesNotMatch(html, /Approve this read/, "the approved read is not offered again");
  });

  test("a stale read: the changed beats are named and the read can be made again", () => {
    const html = panel(recording(SARAH, { state: "open", candidateIds: [READ_A], staleBeats: [2, 4], voice: SARAH }));
    assert.match(text(html), /Beats 2 and 4 changed since this read was made, so it no longer says the script's lines\. Make the read again\./);
    assert.match(html, /role="status"[^>]*>Beats 2 and 4 changed/, "the warning is announced");
    assert.ok(button(html, "Make the read again"));
    assert.ok(button(html, "Make the recording without the read"), "the recording does not follow a stale read");
    assert.ok(!button(html, "Make the recording from the read"));
  });

  test("a recording made from the read says so after approval", () => {
    const html = panel(recording(SARAH, { state: "approved", assetId: READ_A, candidateIds: [READ_A], voice: SARAH }, { state: "approved", assetId: TAKE, fromRead: true, readAssetId: READ_A }), { takeApproved: true });
    assert.match(text(html), /Recording approved: made from the read in Sarah's voice\./);
    assert.ok(button(html, "Another recording from the read"));
  });

  test("a recording made without a read says it carries the model's own voice, with or without a hosted voice", () => {
    const withVoice = panel(recording(SARAH, {}, { state: "approved", assetId: TAKE, fromRead: false }), { takeApproved: true });
    assert.match(text(withVoice), /Recording approved: it carries the video model's own voice, not a read in Sarah's voice\./);
    const ownVoiceWhileRead = panel(recording(SARAH, { state: "approved", assetId: READ_A, candidateIds: [READ_A], voice: SARAH }, { state: "approved", assetId: TAKE, fromRead: false }), { takeApproved: true });
    assert.match(text(ownVoiceWhileRead), /Recording approved: it carries the video model's own voice, not a read in Sarah's voice\./, "A42: made without the read while one is approved");
    assert.match(text(ownVoiceWhileRead), /Read approved in Sarah's voice\./, "the read stays approved");
    // D23: nothing on the panel says the approved recording follows the read when it does not.
    assert.match(text(ownVoiceWhileRead), /Read approved in Sarah's voice\. The approved recording does not use it: it was made in the video model's own voice\./);
    assert.match(text(ownVoiceWhileRead), /The approved recording was made without the read\. A recording made from the read carries Sarah's voice from the first line to the last\./);
    assert.doesNotMatch(text(ownVoiceWhileRead), /The recording follows/);
    assert.ok(button(ownVoiceWhileRead, "Make the recording from the read"));
    assert.ok(button(ownVoiceWhileRead, "Make it in the model's own voice instead"));
    const noVoice = panel(recording(null, {}, { state: "approved", assetId: TAKE, fromRead: false }), { takeApproved: true });
    assert.match(text(noVoice), /Recording approved: it carries the video model's own voice, not a read\./);
  });

  test("a read made in another voice than the character's now says so", () => {
    const state = readStepState(recording(SARAH, { state: "approved", assetId: READ_A, candidateIds: [READ_A], voice: ADRIAN }));
    assert.equal(readStepCopy(state).status, "Read approved in Adrian's voice. The recording follows it. The character's voice is now Sarah; make the read again to use it.");
  });

  test("an error is announced and tied to the buttons it is about", () => {
    const noop = () => undefined;
    const html = renderToStaticMarkup(
      createElement(
        ProjectContext.Provider,
        { value: { projectId: PROJECT, view: { assets: [] }, refresh: async () => undefined, propose: noop, submitted: noop, notify: noop, jobs: { unfinished: [], recent: [] } } as never },
        createElement(ReadStep, {
          state: { kind: "candidates", voice: SARAH },
          reads: [audio(READ_A)],
          pending: [],
          approvedId: null,
          busy: false,
          error: "The read says the lines as they were before beat 2 changed, so it no longer matches the script. Make a new read and approve it.",
          onMake: noop,
          onApprove: async () => undefined,
        }),
      ),
    );
    const id = /<div id="([^"]+)"><div role="alert"[^>]*>The read says the lines as they were before beat 2 changed/.exec(html)?.[1];
    assert.ok(id, "the refusal is an alert with an id");
    assert.match(html, new RegExp(`<button[^>]*aria-describedby="${id}"[^>]*>(<svg.*?</svg>)?\\s*Make another read`));
    assert.match(html, new RegExp(`<button[^>]*aria-describedby="${id}"[^>]*>(<svg.*?</svg>)?\\s*Approve this read`));
  });
});

describe("the requests the panel sends", () => {
  type Call = { name: string; input: Record<string, unknown>; projectId?: string };
  const recorder = (answer: unknown = { id: randomUUID() }) => {
    const calls: Call[] = [];
    const call = (async (name: string, input: Record<string, unknown>, projectId?: string) => {
      calls.push({ name, input, projectId });
      return answer;
    }) as never;
    return { calls, call };
  };

  test("Make the read proposes every line in one read, on the project's route", async () => {
    const { calls, call } = recorder();
    await proposeRead(PROJECT, CONTENT, call);
    assert.deepEqual(calls, [{ name: "generate_voice_over", input: { projectId: PROJECT, contentId: CONTENT, read: true, count: READ_COUNT }, projectId: PROJECT }]);
  });

  test("approving a read sends approve kind read", async () => {
    const { calls, call } = recorder({});
    assert.deepEqual(await approveRead(PROJECT, CONTENT, READ_A, call), { ok: true });
    assert.deepEqual(calls, [{ name: "approve", input: { kind: "read", contentId: CONTENT, assetId: READ_A }, projectId: PROJECT }]);
  });

  test("a read whose lines changed: the conflict comes back with the changed beats, for a person", async () => {
    const message = staleReadMessage([{ beatIndex: 1, text: "Ice at seven." }, { beatIndex: 2, text: "Still ice at five." }], [{ beatIndex: 1, text: "Ice at seven." }, { beatIndex: 2, text: "Still cold at five." }])!;
    const original = globalThis.fetch;
    const sent: { url: string; body: unknown }[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      sent.push({ url: String(input), body: JSON.parse(String(init?.body)) });
      return Response.json({ error: message }, { status: 409 });
    }) as typeof fetch;
    try {
      const result = await approveRead(PROJECT, CONTENT, READ_A);
      assert.equal(result.ok, false);
      assert.ok(!result.ok && result.conflict);
      assert.equal(!result.ok && result.message, "The read says the lines as they were before beat 2 changed, so it no longer matches the script. Make a new read and approve it.");
      assert.deepEqual(sent, [{ url: `/api/projects/${PROJECT}/tools/approve`, body: { kind: "read", contentId: CONTENT, assetId: READ_A } }]);
    } finally {
      globalThis.fetch = original;
    }
    assert.equal(forPerson("Plain sentence."), "Plain sentence.");
  });

  const options = (overrides: Partial<RecipeOptionsView> = {}): RecipeOptionsView =>
    ({
      capability: "image_to_video",
      references: 1,
      aspectRatio: "9:16",
      preference: null,
      settingsDefault: null,
      options: [
        { id: "mock-image-to-video", kind: "mock", verified: false, fits: true },
        { id: "ltx-2.5-i2v", kind: "workflow", verified: true, fits: true },
        { id: "too-wide", kind: "router", verified: true, fits: false },
      ],
      ...overrides,
    }) as RecipeOptionsView;

  test("the recording from the read, and without a read, is the server's choice", async () => {
    for (const how of [{ ownVoice: false, readApproved: true }, { ownVoice: true, readApproved: false }, { ownVoice: false, readApproved: false }]) {
      const { calls, call } = recorder();
      await proposeTake(PROJECT, { id: CONTENT, format: "9:16" }, how, { call, options: async () => assert.fail("no recipe is looked up") });
      assert.deepEqual(calls, [{ name: "generate_take", input: { contentId: CONTENT }, projectId: PROJECT }]);
    }
  });

  test("the model's own voice while a read is approved names an image to video recipe for this run (A42)", async () => {
    const { calls, call } = recorder();
    const asked: unknown[] = [];
    await proposeTake(PROJECT, { id: CONTENT, format: "9:16" }, { ownVoice: true, readApproved: true }, {
      call,
      options: async (projectId, query) => {
        asked.push({ projectId, query });
        return options();
      },
    });
    assert.deepEqual(asked, [{ projectId: PROJECT, query: { capability: "image_to_video", references: 1, aspectRatio: "9:16" } }]);
    assert.deepEqual(calls, [{ name: "generate_take", input: { contentId: CONTENT, recipeId: "ltx-2.5-i2v" }, projectId: PROJECT }]);
    // The project's choice, then the Settings default, then a verified recipe that fits.
    assert.equal(ownVoiceRecipe(options({ preference: "mock-image-to-video", settingsDefault: "ltx-2.5-i2v" })), "mock-image-to-video");
    assert.equal(ownVoiceRecipe(options({ preference: "too-wide", settingsDefault: "mock-image-to-video" })), "mock-image-to-video");
    assert.equal(ownVoiceRecipe(options({ options: [] })), null);
    await assert.rejects(proposeTake(PROJECT, { id: CONTENT, format: "9:16" }, { ownVoice: true, readApproved: true }, { call, options: async () => options({ options: [] }) }), /cannot be made in the model's own voice/);
  });

  test("the recording step's buttons follow the read", () => {
    const approved = recording(SARAH, { state: "approved", assetId: READ_A, candidateIds: [READ_A], voice: SARAH });
    assert.deepEqual(recordingStepCopy(approved, readStepState(approved), false), {
      status: "The recording follows the approved read, so it carries Sarah's voice from the first line to the last.",
      approved: null,
      primary: "Make the recording from the read",
      secondary: "Make it in the model's own voice instead",
    });
  });
});

describe("recipe_options for a hosted-voice card", () => {
  const proposal = (slots?: Record<string, string>, references: { role: string; assetId: string }[] = []) =>
    ({ capability: "text_to_speech", references, aspectRatio: undefined, slots }) as unknown as GenerationProposal;

  test("a fresh card read in a hosted voice sends its voice id", () => {
    const query = recipeOptionsQuery(proposal({ [VOICE_ID_SLOT]: SARAH.id }));
    assert.deepEqual(query, { capability: "text_to_speech", references: 0, voiceId: SARAH.id });
    assert.equal(recipeOptionsParams(query), `capability=text_to_speech&references=0&voiceId=${SARAH.id}`);
  });

  test("a cloned voice-over sends its sample and no voice id; other steps send neither", () => {
    const sample = randomUUID();
    assert.deepEqual(recipeOptionsQuery(proposal(undefined, [{ role: "voice", assetId: sample }])), { capability: "text_to_speech", references: 0, voiceAssetId: sample });
    const still = { capability: "image_edit", references: [{ role: "image1", assetId: sample }], aspectRatio: "9:16", slots: { [VOICE_ID_SLOT]: SARAH.id } } as unknown as GenerationProposal;
    assert.deepEqual(recipeOptionsQuery(still), { capability: "image_edit", references: 1, aspectRatio: "9:16" });
  });
});

describe("wording around the read", () => {
  test("the voice's name and the read's card title", () => {
    assert.equal(voiceName(SARAH), "Sarah · Fish Audio");
    assert.equal(describeTarget({ kind: "take", contentId: CONTENT, slot: "read" }), "The read: every line in one voice");
    assert.equal(describeTarget({ kind: "take", contentId: CONTENT, slot: "transcript" }), "Recording transcript");
  });

  test("the Assets tab's voice sample line is true with and without a hosted voice", () => {
    assert.equal(voiceSampleLine(null), "Voice-overs on b-roll beats are read in this voice.");
    assert.equal(voiceSampleLine(SARAH), "With a Comfy key, voice-overs are read in Sarah, the hosted voice below; this sample is cloned only when that voice cannot run.");
  });
});

describe("the read's toast", () => {
  test("names the read, not a transcript", () => {
    const project = { view: { contents: [], scripts: [], assets: [], characters: [] } } as unknown as ToastProject;
    const subject = toastSubject({ kind: "take", contentId: CONTENT, slot: "read" }, project);
    assert.equal(toastTitle(subject, 2, "ok"), "2 reads of every line ready");
    assert.equal(toastTitle(subject, 1, "ok"), "Read of every line ready");
  });
});

describe("D23: the read's card says it is sent as written", () => {
  const lines = [
    { beatIndex: 1, text: "It was still cold at five in the morning." },
    { beatIndex: 2, text: "And it fits the cup holder in my car." },
  ];

  test("every model style renders the read as the script's lines, so no style is claimed", () => {
    for (const style of PromptStyleSchema.options) {
      const rendered = renderPrompt({ kind: "read", lines }, { id: "any-tts", kind: "router", capability: "text_to_speech", promptStyle: style });
      assert.deepEqual(rendered.ok && rendered.prompt, readText(lines), style);
      assert.equal(promptNote({ spec: { kind: "read", lines }, promptStyle: style } as never), "Sent as written", style);
    }
  });

  test("a line, a hand-written prompt, and a transcript are sent as written; a still names its style", () => {
    for (const spec of [{ kind: "speech", line: "Hi." }, { kind: "free", prompt: "A bottle." }, { kind: "transcript", vocabulary: "Ridgeline" }]) {
      assert.equal(promptNote({ spec, promptStyle: "standard" } as never), "Sent as written", spec.kind);
    }
    assert.match(promptNote({ spec: { kind: "still" }, promptStyle: "gpt-image" } as never) ?? "", /^Written for /);
  });
});

describe("D24: the voice of the read an approved recording was made from", () => {
  /** Sarah's read A made the approved recording; then the voice became Adrian and read B was approved (A archived). */
  const later = (readVoice?: ProviderVoice | null): RecordingSummary =>
    ({
      read: { state: "approved", assetId: READ_B, candidateIds: [READ_B], staleBeats: [], voice: ADRIAN },
      take: { state: "approved", assetId: TAKE, fromRead: true, readAssetId: READ_A, ...(readVoice !== undefined ? { readVoice } : {}) },
      voice: ADRIAN,
    }) as RecordingSummary;

  test("a later read in another voice: the recording is named by its own read's voice and nothing says it follows the new read", () => {
    const summary = later(SARAH);
    const state = readStepState(summary);
    assert.equal(readStepCopy(state).status, "Read approved in Adrian's voice. The approved recording was made from an earlier read in Sarah's voice; making the recording again will use this read.");
    assert.deepEqual(recordingStepCopy(summary, state, true), {
      status: "The approved recording was made from an earlier read in Sarah's voice. A recording made from the approved read carries Adrian's voice from the first line to the last.",
      approved: "Recording approved: made from an earlier read in Sarah's voice.",
      primary: "Make the recording again from the approved read",
      secondary: "Make it in the model's own voice instead",
    });
    const html = text(panel(summary, { takeApproved: true }));
    assert.doesNotMatch(html, /The recording follows/);
    assert.doesNotMatch(html, /made from the read in Adrian's voice/);
    assert.match(html, /Recording approved: made from an earlier read in Sarah's voice\./);
  });

  for (const [name, readVoice] of [["null", null], ["missing (a view from before the field)", undefined]] as const) {
    test(`readVoice ${name}: an earlier read, with no voice named and never the current read's`, () => {
      const summary = later(readVoice);
      const state = readStepState(summary);
      assert.equal(readStepCopy(state).status, "Read approved in Adrian's voice. The approved recording was made from an earlier read; making the recording again will use this read.");
      const copy = recordingStepCopy(summary, state, true);
      assert.equal(copy.approved, "Recording approved: made from an earlier read.");
      assert.equal(copy.status, "The approved recording was made from an earlier read. A recording made from the approved read carries Adrian's voice from the first line to the last.");
      assert.equal(copy.primary, "Make the recording again from the approved read");
      assert.doesNotMatch(JSON.stringify(copy) + readStepCopy(state).status, /follows|earlier read in Adrian/);
    });
  }

  test("the same read: the wording is unchanged, with or without readVoice", () => {
    for (const readVoice of [SARAH, undefined]) {
      const summary = {
        read: { state: "approved", assetId: READ_A, candidateIds: [READ_A], staleBeats: [], voice: SARAH },
        take: { state: "approved", assetId: TAKE, fromRead: true, readAssetId: READ_A, ...(readVoice ? { readVoice } : {}) },
        voice: SARAH,
      } as RecordingSummary;
      const state = readStepState(summary);
      assert.equal(readStepCopy(state).status, "Read approved in Sarah's voice. The recording follows it.");
      assert.deepEqual(recordingStepCopy(summary, state, true), {
        status: "The recording follows the approved read, so it carries Sarah's voice from the first line to the last.",
        approved: "Recording approved: made from the read in Sarah's voice.",
        primary: "Another recording from the read",
        secondary: "Make it in the model's own voice instead",
      });
    }
  });

  test("the recording's own read voice wins over the approved read's even when the read is not approved", () => {
    const summary = { read: { ...EMPTY_READ, state: "open", candidateIds: [READ_B], voice: ADRIAN }, take: { state: "approved", assetId: TAKE, fromRead: true, readAssetId: READ_A, readVoice: SARAH }, voice: ADRIAN } as RecordingSummary;
    assert.equal(recordingStepCopy(summary, readStepState(summary), true).approved, "Recording approved: made from the read in Sarah's voice.");
  });

  test("the own-voice case from D23 is as it was", () => {
    const summary = recording(SARAH, { state: "approved", assetId: READ_A, candidateIds: [READ_A], voice: SARAH }, { state: "approved", assetId: TAKE, fromRead: false });
    const state = readStepState(summary);
    assert.equal(readStepCopy(state).status, "Read approved in Sarah's voice. The approved recording does not use it: it was made in the video model's own voice.");
    assert.deepEqual(recordingStepCopy(summary, state, true), {
      status: "The approved recording was made without the read. A recording made from the read carries Sarah's voice from the first line to the last.",
      approved: "Recording approved: it carries the video model's own voice, not a read in Sarah's voice.",
      primary: "Make the recording from the read",
      secondary: "Make it in the model's own voice instead",
    });
  });
});
