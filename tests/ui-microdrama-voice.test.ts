/**
 * D25 after A48: an episode's talking beat on the shots board. The read of the beat's line in its
 * speaker's voice as its own step (whose voice and from where, make, listen, approve, make another,
 * out of date with the server's reason, a voice that cannot run here and what fixes it, a speaker
 * with no voice), then the clip step (from the approved read; disabled with its reason while a
 * voiced speaker has no approved read; the model's own voice on purpose; how an approved clip was
 * made), the count of talking beats still needing a read on the Series tab and the board, the read's
 * card heading and "Sent as written", and an Ad's, a Video's, and a Short's shots board unchanged.
 *
 * Every view rendered here comes from the real tools and store (`get_project_state`) on mock
 * recipes, on "The Spare Key" with Avery Lane (Sarah) and Jonah Pike (Adrian), the invented series
 * and people in docs/PRODUCT.md.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterEach, describe, test } from "node:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MICRODRAMA_PANELS } from "@creator-lab/content-microdrama";
import type { ContentPiece } from "@creator-lab/core/domain/content";
import type { GenerationProposal } from "@creator-lab/core/domain/job";
import type { CharacterItem, ProviderVoice } from "@creator-lab/core/domain/library";
import type { BeatInput } from "@creator-lab/core/domain/script";
import type { PanelHost } from "@creator-lab/core/registry";
import type { Executor, ExecutorSet } from "@creator-lab/executors";
import { MockExecutor } from "@creator-lab/executors";
import { FISH_STOCK_VOICES } from "@creator-lab/recipes/voices";
import { promptNote } from "@/components/cards/proposal-card";
import { BeatClipStep, BeatReadStep } from "@/components/microdrama/beat-voice-steps";
import { SeriesPanel } from "@/components/microdrama/series-panel";
import { EpisodeExportTab } from "@/components/microdrama/episode-export";
import { ProjectContext, type ProjectContextValue } from "@/components/project/project-context";
import { ShotsTab } from "@/components/project/shots-tab";
import {
  type BeatVoice,
  approveBeatRead,
  beatClipCopy,
  beatReadCopy,
  beatVoiceOf,
  clipRelation,
  episodeBeatStatus,
  clipOutOfDate,
  clipProblem,
  hostedReader,
  readOutOfDate,
  plain,
  proposeBeatClip,
  proposeBeatRead,
  readSource,
  readsNeededText,
} from "@/lib/client/beat-voice";
import { describeProposalTarget } from "@/lib/client/format";
import type { ProjectView, RecipeOptionsView } from "@/lib/client/types";
import { writeSecrets } from "@/server/secrets";
import { type ToolContext, callTool, createGenerationContext } from "@/server/tools";
import { startProject } from "@/server/tools/project";
import { averyBible, clock, generateAssets, jonahBible, ridgelineBeats, seedProject, tempStore } from "./support/domain-fixtures";
import { beatsWith } from "./support/assembly-fixtures";

const workflowsDir = fileURLToPath(new URL("../packages/recipes/workflows", import.meta.url));
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const SARAH: ProviderVoice = { ...FISH_STOCK_VOICES.find((voice) => voice.label === "Sarah")! };
const ADRIAN: ProviderVoice = { ...FISH_STOCK_VOICES.find((voice) => voice.label === "Adrian")! };
const TTS = "mock-text-to-speech";

/** The real tools on a temporary store, the mock making real mp4 clips (a clip from a read is joined from them). */
function harness() {
  const context = tempStore();
  cleanups.push(context.cleanup);
  const now = clock();
  const base = createGenerationContext(context.store, { workflowsDir });
  const mock = new MockExecutor({ jobs: context.store.jobs, video: "mp4", now });
  const executors: ExecutorSet = { ...base.executors, mock, forRecipe: (recipe) => (recipe.kind === "mock" ? mock : base.executors.forRecipe(recipe)) };
  let tools: ToolContext = { store: context.store, now, newId: randomUUID, generation: { ...base, executors, allowanceUsd: () => 5, sleep: async () => undefined } };
  const ok = async <T = GenerationProposal>(name: string, input: unknown): Promise<T> => {
    const result = await callTool(tools, name, input);
    if (!result.ok) assert.fail(`${name} failed: ${result.failure.code} ${result.failure.message}`);
    return result.output as T;
  };
  const refused = async (name: string, input: unknown): Promise<string> => {
    const result = await callTool(tools, name, input);
    assert.equal(result.ok, false, `${name} should be refused`);
    return result.ok ? "" : result.failure.message;
  };
  const submit = async (proposal: GenerationProposal): Promise<string[]> => {
    const { results } = await ok<{ results: { outcome: string; assetIds: string[] }[] }>("submit_proposal", { proposal, wait: true, confirmUnquoted: true });
    for (const entry of results) assert.equal(entry.outcome, "completed", JSON.stringify(entry));
    return results.flatMap((entry) => entry.assetIds);
  };
  /** From here on, the tools with a Comfy key set (a placeholder; nothing is sent), the mock still making clips. */
  const keyed = () => {
    writeSecrets(context.store.dataDir, { comfyApiKey: "comfy-placeholder-key-not-real" });
    const withKey = createGenerationContext(context.store, { workflowsDir });
    // Nothing leaves the machine: a real executor may price a run (offline), never send one.
    const offline = (executor: Executor | undefined): Executor | undefined =>
      executor && { kind: executor.kind, estimate: (request) => executor.estimate(request), submit: async () => assert.fail(`an offline test would have sent a ${executor.kind} run`), poll: async () => assert.fail("no run was sent"), retrieve: async () => assert.fail("no run was sent") };
    const forRecipe: ExecutorSet["forRecipe"] = (recipe) => (recipe.kind === "mock" ? mock : offline(withKey.executors.forRecipe(recipe)));
    tools = { ...tools, generation: { ...withKey, executors: { ...withKey.executors, mock, forRecipe }, allowanceUsd: () => 5, sleep: async () => undefined } };
  };
  /** The project page's view: `get_project_state` plus what the route adds. */
  const view = async (projectId: string): Promise<ProjectView> => ({ ...(await ok<ProjectView>("get_project_state", { projectId })), targets: {}, recipes: {}, exports: [], autoApprove: false });
  /** The client's `callTool`, answered by the real tools (a refusal throws its sentence, as the route's does). */
  const call = (async <T>(name: string, input: unknown) => {
    const result = await callTool(tools, name, input);
    if (!result.ok) throw Object.assign(new Error(result.failure.message), { status: result.failure.code === "conflict" ? 409 : 400 });
    return result.output as T;
  }) as typeof import("@/lib/client/api").callTool;
  return { ...context, now, ok, refused, submit, keyed, view, call, tools: () => tools };
}
type Harness = ReturnType<typeof harness>;

async function castCharacter(h: Harness, projectId: string, bible: ReturnType<typeof averyBible>, wardrobe: string, voice: ProviderVoice | null) {
  const { character } = await h.ok<{ character: CharacterItem }>("save_character_bible", { projectId, wardrobe, bible });
  for (const slot of ["face", "body"] as const) {
    const { assetIds } = await generateAssets(h.store, h.now, { projectId, target: { kind: "character_reference", characterId: character.id, slot } });
    await h.ok("select_reference", { characterId: character.id, slot, assetId: assetIds[0] });
  }
  if (voice) await h.ok("set_character_voice", { characterId: character.id, voice });
  return character.id;
}

/** Episode 1 of "The Spare Key": three talking beats (beat 3 with both in frame) and a b-roll cliffhanger. */
function episodeOne(avery: string, jonah: string, first = "This key is not mine."): BeatInput[] {
  return [
    { type: "talking", purpose: "hook", spokenLine: first, onScreenText: "", visual: "Avery holds up a brass key by her mailbox.", setting: "apartment hallway", durationSeconds: 4, inFrame: [avery], speakerId: avery },
    { type: "talking", purpose: "setup", spokenLine: "Not mine either.", onScreenText: "", visual: "Jonah leans in his doorway across the hall.", setting: "apartment hallway", durationSeconds: 3, inFrame: [jonah], speakerId: jonah },
    { type: "talking", purpose: "conflict", spokenLine: "Then whose door does it open?", onScreenText: "", visual: "Both in the hallway, the key between them.", setting: "apartment hallway", durationSeconds: 4, inFrame: [avery, jonah], speakerId: avery },
    { type: "broll", purpose: "cliffhanger", spokenLine: "", onScreenText: "Whose door?", visual: "The key turning slowly in an unmarked lock.", setting: "apartment hallway", durationSeconds: 3 },
  ];
}

/** "The Spare Key", episode 1 planned with every still approved but `unapproved`'s. */
async function spareKey(options: { jonahVoice?: ProviderVoice | null; unapproved?: number; runsClipsFromReads?: boolean } = {}) {
  const h = harness();
  const { project } = startProject(h.tools(), { name: "The Spare Key", appId: "microdrama" });
  const avery = await castCharacter(h, project.id, averyBible(), "Oatmeal knit sweater and jeans", SARAH);
  const jonah = await castCharacter(h, project.id, jonahBible(), "Faded green field jacket over a gray henley", options.jonahVoice === undefined ? ADRIAN : options.jonahVoice);
  const { script } = await h.ok<{ script: { id: string } }>("save_script", { projectId: project.id, title: "The key", beats: episodeOne(avery, jonah) });
  const content = await h.ok<ContentPiece>("plan_shots", { projectId: project.id, scriptId: script.id, episodeNumber: 1 });
  // A test that runs a clip from a read: with a Comfy key set, the purpose default is LTX 2.5 audio to
  // video on Comfy Cloud, whose run would leave the machine, so the mock makes it instead. (Its
  // estimate no longer needs the mock since A50; see "an approved read" below.)
  if (options.runsClipsFromReads) await h.ok("set_recipe_preference", { projectId: project.id, capability: "speech_to_video", recipeId: "mock-speech-to-video" });
  for (const shot of content.shots) {
    const [stillId] = await h.submit(await h.ok("compose_still", { contentId: content.id, beatIndex: shot.beatIndex, count: 1 }));
    if (shot.beatIndex !== options.unapproved) await h.ok("approve", { kind: "still", contentId: content.id, beatIndex: shot.beatIndex, assetId: stillId });
  }
  const read = async (beatIndex: number) => (await h.submit(await h.ok("generate_voice_over", { projectId: project.id, contentId: content.id, beatIndex, recipeId: TTS })))[0];
  const approveRead = (beatIndex: number, assetId: string) => h.ok("approve", { kind: "voice", contentId: content.id, beatIndex, assetId });
  const clip = async (beatIndex: number, recipeId?: string) => {
    const [clipId] = await h.submit(await h.ok("generate_clip", { contentId: content.id, beatIndex, ...(recipeId ? { recipeId } : {}) }));
    await h.ok("approve", { kind: "clip", contentId: content.id, beatIndex, assetId: clipId });
    return clipId;
  };
  const beat = async (beatIndex: number): Promise<BeatVoice> => beatVoiceOf(await h.view(project.id), content.id, beatIndex)!;
  const piece = () => h.store.content.getRequired(content.id);
  const revise = async (change: (beats: BeatInput[]) => BeatInput[]) => {
    const current = h.store.scripts.getRequired(piece().scriptId);
    await h.ok("save_script", { projectId: project.id, scriptId: current.id, baseVersion: current.version, title: current.title, beats: change(episodeOne(avery, jonah)) });
  };
  return { ...h, project, avery, jonah, content, read, approveRead, clip, beat, piece, revise };
}

/** An episode's talking beats as the view carries them. */
const beatVoicesOf = (view: ProjectView, contentId: string) => view.summaries.find((entry) => entry.contentId === contentId)?.beatVoices;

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
/** Every button's own markup and its visible text (screen-reader-only text left out). */
const buttons = (html: string) =>
  [...decode(html).matchAll(/<button\b([^>]*)>(.*?)<\/button>/g)].map((match) => ({ attributes: match[1], label: text(match[2].replace(/<span class="sr-only">.*?<\/span>/g, "")).trim() }));
const enabled = (html: string, label: string) => buttons(html).some((entry) => entry.label === label && !/\bdisabled=""/.test(entry.attributes));
const disabled = (html: string, label: string) => buttons(html).some((entry) => entry.label === label && /\bdisabled=""/.test(entry.attributes));
/** One beat's row on the board. */
const row = (html: string, beatIndex: number) => {
  const rows = html.split(/(?=<div[^>]*data-testid="shot-row")/).filter((part) => part.includes('data-testid="shot-row"'));
  const found = rows.find((part) => new RegExp(`data-beat="${beatIndex}"`).test(part));
  assert.ok(found, `beat ${beatIndex}'s row`);
  return found;
};
/** The ids a control's aria-describedby names resolve to these texts. */
function describedText(html: string, label: string): string {
  const entry = buttons(html).find((candidate) => candidate.label === label);
  assert.ok(entry, `a button ${label}`);
  const ids = /aria-describedby="([^"]+)"/.exec(entry.attributes)?.[1].split(" ") ?? [];
  assert.ok(ids.length, `${label} is described`);
  return ids
    .map((id) => {
      const start = html.indexOf(`id="${id}"`);
      assert.ok(start >= 0, `${id} is on the page`);
      const open = html.lastIndexOf("<", start);
      const tag = /^<(\w+)/.exec(html.slice(open))![1];
      const close = html.indexOf(`</${tag}>`, start);
      return text(html.slice(open, close));
    })
    .join(" ");
}
const fakeHost = (opened: string[]): PanelHost => ({ projectId: "p", contentTypeId: "episode", openPanel: (id: string) => opened.push(id) }) as unknown as PanelHost;

describe("the read step of an episode's talking beat", () => {
  test("no read yet, the hosted voice runs here: whose voice and from where, and Make the read", async () => {
    const s = await spareKey();
    s.keyed();
    const beat = await s.beat(1);
    assert.equal(beat.voice.source, "hosted");
    // The recipe the server judged the voice by (A51), named.
    assert.deepEqual([beat.voice.recipeId, beat.voice.recipeTitle], ["router-fish-s3-pro", "Fish Audio S3 Pro voice on Comfy Router"]);
    assert.deepEqual(readSource(beat), { badge: "Sarah · Fish Audio", line: "Read in Sarah, Avery Lane's hosted voice, by Fish Audio S3 Pro voice on Comfy Router. The line is sent as written.", fix: null });
    const copy = beatReadCopy(beat);
    assert.deepEqual(copy, {
      status: "Beat 1's line, read as written in Sarah, Avery Lane's hosted voice. Approve a read before the clip is made, so Avery Lane sounds the same in every beat.",
      tone: "muted",
      action: "Make the read",
    });
    const html = render(await s.view(s.project.id), createElement(ShotsTab));
    const one = row(html, 1);
    assert.match(one, /data-testid="beat-read-step" data-state="none" data-voice="hosted"/);
    assert.match(text(one), /1\. The read of beat 1 Sarah · Fish Audio Read in Sarah, Avery Lane's hosted voice, by Fish Audio S3 Pro voice on Comfy Router\. The line is sent as written\./);
    assert.ok(enabled(one, "Make the read"));
    assert.match(describedText(one, "Make the read"), /Approve a read before the clip is made/);
    assert.match(text(row(html, 2)), /Adrian · Fish Audio Read in Adrian, Jonah Pike's hosted voice/);
    assert.doesNotMatch(html, /data-testid="read-slot"/, "the placeholder is gone");
    // The request: the beat named with its episode, two reads to choose from, no recipe.
    const sent: unknown[] = [];
    await proposeBeatRead(s.project.id, s.content.id, 1, null, (async (name: string, input: unknown) => {
      sent.push({ name, input });
      return {};
    }) as never);
    assert.deepEqual(sent, [{ name: "generate_voice_over", input: { projectId: s.project.id, contentId: s.content.id, beatIndex: 1, count: 2 } }]);
    const card = await proposeBeatRead(s.project.id, s.content.id, 1, null, s.call);
    assert.equal(card.recipeId, "router-fish-s3-pro");
    assert.equal(describeProposalTarget(card), "Beat 1 read", "the card's heading");
    assert.equal(promptNote(card), "Sent as written");
    assert.match(card.estimate.note, /^Beat 1's line, read as written in Avery Lane's voice\. Approve the read on its own first/, "the card's lead, as the server wrote it");
  });

  test("a hosted voice that cannot run here: the server's note, what fixes it, and a recipe that can read it when there is one", async () => {
    const s = await spareKey();
    const beat = await s.beat(1);
    assert.equal(beat.voice.source, "unavailable");
    const source = readSource(beat);
    assert.equal(source.fix, "settings_or_assets");
    assert.equal(source.line, beat.voice.note, "the note is shown as sent (it names no tool)");
    assert.match(source.line, /^Sarah, Avery Lane's hosted voice, needs a Comfy API key to run \(Fish Audio S1 on Comfy Router reads it\)|^Sarah, Avery Lane's hosted voice, needs a Comfy API key to run/);
    assert.equal(beatReadCopy(beat).action, null, "no button that only earns the refusal");
    const ids = { opened: [] as string[] };
    const html = renderToStaticMarkup(
      createElement(ProjectContext.Provider, { value: context(await s.view(s.project.id)) }, createElement(BeatReadStep, { beat, copy: beatReadCopy(beat), reads: [], pending: [], busy: false, error: null, onMake: () => undefined, onApprove: async () => undefined, onOpenAssets: () => ids.opened.push("assets") })),
    );
    assert.match(text(html), /needs a Comfy API key to run/);
    assert.match(text(html), /A Comfy API key in Settings lets the hosted voice read here; a voice sample on the Assets tab lets the cloned voice read instead\./);
    assert.match(html, /<a[^>]*href="\/settings"[^>]*>.*Open Settings<\/a>/);
    assert.ok(enabled(html, "Give Avery Lane a voice on the Assets tab"));
    assert.equal(buttons(html).some((entry) => /Make the read/.test(entry.label)), false);
    // With mock recipes listed, one reads the hosted voice when named for the run; the step offers it.
    const options = await s.ok<RecipeOptionsView>("recipe_options", { projectId: s.project.id, capability: "text_to_speech", references: 0, voiceId: SARAH.id });
    const reader = hostedReader(options);
    assert.deepEqual(reader, { id: TTS, title: options.options.find((option) => option.id === TTS)!.title });
    assert.equal(beatReadCopy(beat, reader).action, `Make the read with ${reader!.title}`);
    const card = await proposeBeatRead(s.project.id, s.content.id, 1, reader!.id, s.call);
    assert.equal(card.slots?.voiceId, SARAH.id, "the server reads Sarah's id on it");
    assert.equal(hostedReader({ ...options, options: options.options.map((option) => ({ ...option, fits: false })) }), null);
    // Made with that recipe: listen and approve, or make another with it; approved, another with it.
    await s.read(1);
    const made = await s.beat(1);
    assert.equal(made.read.state, "candidates");
    assert.equal(beatReadCopy(made, reader).action, `Make another read with ${reader!.title}`);
    assert.match(beatReadCopy(made, reader).status, /needs a Comfy API key to run.* Listen to the reads and approve one\.$/);
    assert.match(beatReadCopy(made, null).status, / Listen to the reads already made and approve one, or fix the voice to make another\.$/);
    await s.approveRead(1, made.read.candidateIds[0]);
    assert.equal(beatReadCopy(await s.beat(1), reader).action, `Make another read with ${reader!.title}`);
    assert.equal(beatReadCopy(await s.beat(1), null).action, null);
  });

  test("the server judges the voice by its recipe: with the mock as the project's reader there is no key to ask for and no recipe to name", async () => {
    const s = await spareKey();
    assert.equal((await s.beat(1)).voice.source, "unavailable", "no key, no preference: still unavailable, and the offer stays");
    await s.ok("set_recipe_preference", { projectId: s.project.id, capability: "text_to_speech", recipeId: TTS });
    const beat = await s.beat(1);
    assert.equal(beat.voice.source, "hosted");
    assert.equal(beat.voice.recipeId, TTS);
    const title = beat.voice.recipeTitle!;
    assert.deepEqual(readSource(beat), { badge: "Sarah · Fish Audio", line: `Read in Sarah, Avery Lane's hosted voice, by ${title}. The line is sent as written.`, fix: null });
    assert.equal(beatReadCopy(beat).action, "Make the read", "the plain offer: no recipe is named for the run");
    const html = row(render(await s.view(s.project.id), createElement(ShotsTab)), 1);
    assert.ok(enabled(html, "Make the read"));
    assert.doesNotMatch(html, /Open Settings/);
    assert.equal(buttons(html).some((entry) => / with /.test(entry.label)), false);
    // The request names no recipe; the server reads with its own choice.
    const card = await proposeBeatRead(s.project.id, s.content.id, 1, null, s.call);
    assert.equal(card.recipeId, TTS);
  });

  test("candidates: listen, approve one, make another; the row says to choose a read", async () => {
    const s = await spareKey();
    s.keyed();
    await s.read(1);
    const beat = await s.beat(1);
    assert.equal(beat.read.state, "candidates");
    assert.deepEqual(beatReadCopy(beat), { status: "Listen to the reads and approve one. Beat 1's clip is made from the read you approve.", tone: "muted", action: "Make another read" });
    assert.equal(episodeBeatStatus(beat, true, "Needs a clip"), "Choose a read");
    const html = row(render(await s.view(s.project.id), createElement(ShotsTab)), 1);
    assert.ok(enabled(html, "Approve this read"));
    assert.ok(enabled(html, "Make another read"));
    assert.match(html, /<audio/, "each read has a player");
    assert.match(text(html), /Beat 1 talking hook Choose a read/);
  });

  test("approved: in whose voice, and that the clip is made from it; the row then needs its clip", async () => {
    const s = await spareKey();
    s.keyed();
    await s.approveRead(1, await s.read(1));
    const beat = await s.beat(1);
    assert.deepEqual(beatReadCopy(beat), { status: "Read approved in Sarah's voice. Beat 1's clip is made from it.", tone: "ok", action: "Make another read" });
    assert.equal(episodeBeatStatus(beat, true, "Needs a clip"), "Needs a clip");
    const html = row(render(await s.view(s.project.id), createElement(ShotsTab)), 1);
    assert.match(html, /data-state="approved"/);
    assert.match(text(html), /Approved Read in Sarah/);
  });

  test("out of date after the line changed: the server's reason without the tool call, and Make the read again; approving the old read is refused in its words", async () => {
    const s = await spareKey({ runsClipsFromReads: true });
    s.keyed();
    const readId = await s.read(1);
    await s.approveRead(1, readId);
    // A clip made from that read, left unapproved: after the change it is marked and offers no Approve.
    await s.submit(await s.ok("generate_clip", { contentId: s.content.id, beatIndex: 1 }));
    await s.revise((beats) => beats.map((beat, index) => (index === 0 ? { ...beat, spokenLine: "This key was never mine." } : beat)));
    const beat = await s.beat(1);
    assert.equal(beat.read.state, "stale");
    const copy = beatReadCopy(beat);
    assert.equal(
      copy.status,
      `Beat 1's read says "This key is not mine.", and its line is now "This key was never mine.", so the read no longer matches the script. Make a new read of beat 1 and approve it.`,
    );
    assert.equal(copy.action, "Make the read again");
    assert.equal(episodeBeatStatus(beat, true, "Needs a clip"), "Read out of date");
    const html = row(render(await s.view(s.project.id), createElement(ShotsTab)), 1);
    assert.match(html, /role="status"[^>]*>Beat 1&#x27;s read says/);
    assert.match(text(html), /Out of date/);
    assert.ok(enabled(html, "Make the read again"));
    assert.equal(buttons(html).some((entry) => entry.label === "Approve this read"), false, "an out-of-date read offers no Approve the server would refuse");
    // The clip made from it, marked from the server's own fields (A51) with the server's sentence.
    const clipCandidate = beat.clip.candidates[0];
    assert.deepEqual([clipCandidate.fromRead, clipCandidate.readAssetId, clipCandidate.readMatches], [true, readId, false]);
    assert.equal(clipOutOfDate(beat, clipCandidate.assetId), plain(clipCandidate.problem!));
    assert.equal([...html.matchAll(/data-testid="candidate-out-of-date"/g)].length, 2, "the read and the clip are both marked");
    assert.equal(buttons(html).some((entry) => entry.label === "Approve"), false, "nor does a clip made from it");
    const oldClip = s.piece().shots[0].clip;
    assert.ok(oldClip.state !== "empty");
    assert.match(await s.refused("approve", { kind: "clip", contentId: s.content.id, beatIndex: 1, assetId: oldClip.candidateIds[0] }), /no longer matches the script/, "which the server would refuse");
    // A new read: the old one, of the earlier line, is marked and offers no Approve; the new one does.
    await s.read(1);
    const again = row(render(await s.view(s.project.id), createElement(ShotsTab)), 1);
    assert.equal((await s.beat(1)).read.state, "candidates");
    assert.equal(buttons(again).filter((entry) => entry.label === "Approve this read").length, 1);
    const after = await s.beat(1);
    assert.deepEqual(after.read.candidates.map((entry) => [entry.line, entry.matches]), [["This key is not mine.", false], ["This key was never mine.", true]], "oldest first, what each was made for");
    assert.equal(readOutOfDate(after, readId), plain(after.read.candidates[0].problem!));
    assert.equal(readOutOfDate(after, after.read.candidates[1].assetId), null);
    assert.match(text(again), /“This key is not mine\.” .*Out of date Beat 1's read says "This key is not mine\."/);
    const refused = await approveBeatRead(s.project.id, s.content.id, 1, readId, s.call);
    assert.deepEqual(refused, { ok: false, message: copy.status });
  });

  test("out of date after the speaker changed: whose voice it was read in, and whose it must be", async () => {
    const s = await spareKey();
    s.keyed();
    await s.approveRead(3, await s.read(3));
    await s.revise((beats) => beats.map((beat, index) => (index === 2 ? { ...beat, speakerId: s.jonah } : beat)));
    const beat = await s.beat(3);
    assert.equal(beatReadCopy(beat).status, "Beat 3's read is in Avery Lane's voice, and beat 3 is now spoken by Jonah Pike. Make a new read of beat 3 and approve it.");
    assert.equal(readSource(beat).badge, "Adrian · Fish Audio", "the next read is in Jonah's voice");
  });

  test("a changed speaker marks the old read and a clip made from it, as a changed line does: no Approve on either", async () => {
    const s = await spareKey({ runsClipsFromReads: true });
    s.keyed();
    const readId = await s.read(3);
    await s.approveRead(3, readId);
    await s.submit(await s.ok("generate_clip", { contentId: s.content.id, beatIndex: 3 }));
    await s.revise((beats) => beats.map((beat, index) => (index === 2 ? { ...beat, speakerId: s.jonah } : beat)));
    await s.read(3);
    const beat = await s.beat(3);
    // The line is the same; the speaker is not. The transcript alone could not tell this read apart.
    assert.deepEqual(beat.read.candidates.map((entry) => [entry.line, entry.speaker?.name, entry.matches]), [
      ["Then whose door does it open?", "Avery Lane", false],
      ["Then whose door does it open?", "Jonah Pike", true],
    ]);
    assert.equal(readOutOfDate(beat, readId), "Beat 3's read is in Avery Lane's voice, and beat 3 is now spoken by Jonah Pike. Make a new read of beat 3 and approve it.");
    // The clip has its own sentence (A53): it names the clip, then the read's reason, then the way out.
    assert.equal(
      clipOutOfDate(beat, beat.clip.candidates[0].assetId),
      "Beat 3's clip was made from a read that no longer matches the beat. Beat 3's read is in Avery Lane's voice, and beat 3 is now spoken by Jonah Pike. Make a new read of beat 3 and approve it. Then make the clip again from the new read.",
    );
    assert.equal(beat.clip.candidates[0].readMatches, false);
    const html = row(render(await s.view(s.project.id), createElement(ShotsTab)), 3);
    assert.equal(buttons(html).filter((entry) => entry.label === "Approve this read").length, 1, "only the read in Jonah's voice");
    assert.equal(buttons(html).some((entry) => entry.label === "Approve"), false, "the clip in Avery's read offers none");
    assert.match(text(html), /Out of date Beat 3's read is in Avery Lane's voice, and beat 3 is now spoken by Jonah Pike\./);
    assert.match(await s.refused("approve", { kind: "voice", contentId: s.content.id, beatIndex: 3, assetId: readId }), /now spoken by Jonah Pike/, "which the server would refuse");
  });

  test("the speaker's voice changed since the read was approved: the read is out of date, as for a changed line, with no Approve, the old voice and the new one, and Make the read again", async () => {
    const s = await spareKey({ runsClipsFromReads: true });
    s.keyed();
    const readId = await s.read(1);
    await s.approveRead(1, readId);
    await s.clip(1);
    await s.ok("set_character_voice", { characterId: s.avery, voice: ADRIAN });
    const beat = await s.beat(1);
    assert.equal(beat.read.state, "stale", "a read in a voice its speaker no longer has (A53)");
    const sentence = "Beat 1's read is in Sarah, and Avery Lane's voice is now Adrian, so the read no longer matches Avery Lane's voice. Make a new read of beat 1 and approve it.";
    const copy = beatReadCopy(beat);
    assert.deepEqual([copy.status, copy.tone, copy.action], [sentence, "warn", "Make the read again"]);
    assert.equal(readOutOfDate(beat, readId), sentence);
    assert.equal(readSource(beat).badge, "Adrian · Fish Audio", "the next read is in Adrian");
    // The clip made from it stays approved but is out of date, and the beat is not done.
    assert.equal(clipRelation(beat), "out_of_date");
    assert.equal(episodeBeatStatus(beat, true, "Needs a clip"), "Clip out of date");
    const clipCopy = beatClipCopy(beat, { stillApproved: true, hasCandidates: true });
    assert.equal(clipCopy.outOfDate, plain(beat.clip.problem!));
    assert.equal(clipCopy.primary.disabledReason, "Beat 1's read is out of date; make the read again first.", "the read comes first");
    const html = row(render(await s.view(s.project.id), createElement(ShotsTab)), 1);
    assert.equal(buttons(html).some((entry) => entry.label === "Approve this read"), false, "no Approve on the read in Sarah");
    assert.ok(enabled(html, "Make the read again"));
    assert.match(text(html), new RegExp(`Out of date ${sentence.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    assert.match(await s.refused("approve", { kind: "voice", contentId: s.content.id, beatIndex: 1, assetId: readId }), /voice is now Adrian/, "which the server would refuse");
  });

  test("a speaker with no voice: said on the beat, with the way to give one, and the clip made as before", async () => {
    const s = await spareKey({ jonahVoice: null });
    const beat = await s.beat(2);
    assert.equal(beat.voice.source, "none");
    assert.equal(
      readSource(beat).line,
      "Jonah Pike has no voice yet, so Jonah Pike's clips carry the video model's own voice, which can differ from beat to beat. Set Jonah Pike's voice or give Jonah Pike a voice sample (upload a recording on the Assets tab).",
    );
    assert.equal(readSource(beat).fix, "assets");
    const copy = beatClipCopy(beat, { stillApproved: true, hasCandidates: false });
    assert.deepEqual(copy, {
      status: "Jonah Pike has no voice, so this clip carries the video model's own voice, which can differ from beat to beat.",
      approved: null,
      outOfDate: null,
      primary: { label: "Make clip", disabledReason: null },
      secondary: null,
      fromRead: false,
    });
    const opened: string[] = [];
    const html = row(render(await s.view(s.project.id), createElement(ShotsTab, { host: fakeHost(opened) })), 2);
    assert.match(html, /data-testid="beat-no-voice"/);
    assert.doesNotMatch(html, /data-testid="beat-read-step"/);
    assert.ok(enabled(html, "Make clip"));
    assert.ok(enabled(html, "Give Jonah Pike a voice on the Assets tab"));
    // The clip the main button asks for is the server's choice, as before: image to video from the still.
    const card = await proposeBeatClip(s.project.id, s.content, 2, false, { call: s.call });
    assert.equal(card.capability, "image_to_video");
    assert.match(card.estimate.note, /^This clip will carry the video model's own voice, which can differ from beat to beat: Jonah Pike has no voice yet\./);
    // Approved: it says so.
    await s.clip(2);
    assert.equal(beatClipCopy(await s.beat(2), { stillApproved: true, hasCandidates: true }).approved, "Clip approved: it carries the video model's own voice.");
    assert.equal(MICRODRAMA_PANELS.assets, "microdrama.assets");
  });

  test("a speaker whose voice is a sample: the cloned voice, from the sample", async () => {
    const s = await spareKey({ jonahVoice: null });
    const clipId = await s.clip(2);
    await s.ok("extract_voice_sample", { projectId: s.project.id, characterId: s.jonah, clipAssetId: clipId });
    const beat = await s.beat(2);
    assert.equal(beat.voice.source, "sample");
    assert.equal(readSource(beat).badge, "Voice sample");
    assert.match(readSource(beat).line, /^Read in Jonah Pike's cloned voice, from Jonah Pike's voice sample, by .+\. The line is sent as written\./);
    assert.ok(beat.voice.recipeTitle, "the cloning recipe is named");
    assert.equal(beatReadCopy(beat).status, "Beat 2's line, read as written in Jonah Pike's cloned voice. Approve a read before the clip is made, so Jonah Pike sounds the same in every beat.");
  });
});

describe("the clip step of an episode's talking beat", () => {
  test("a voiced speaker with no approved read: the clip from the read is disabled with its reason, the read is offered, and the model's own voice is a choice", async () => {
    const s = await spareKey();
    s.keyed();
    const beat = await s.beat(2);
    const copy = beatClipCopy(beat, { stillApproved: true, hasCandidates: false });
    assert.deepEqual(copy, {
      status: "Approve a read of beat 2 first, so the clip carries Adrian's voice. A clip made without one carries the video model's own voice.",
      approved: null,
      outOfDate: null,
      primary: { label: "Make the clip from the read", disabledReason: "Beat 2 has no approved read yet." },
      secondary: { label: "Make the clip without the read", disabledReason: null },
      fromRead: false,
    });
    const html = row(render(await s.view(s.project.id), createElement(ShotsTab)), 2);
    assert.ok(disabled(html, "Make the clip from the read"));
    assert.match(describedText(html, "Make the clip from the read"), /Approve a read of beat 2 first.*Beat 2 has no approved read yet\./);
    assert.ok(enabled(html, "Make the read"), "the read is offered");
    assert.ok(enabled(html, "Make the clip without the read"));
    assert.equal(buttons(html).some((entry) => entry.label === "Make clip"), false, "no plain Make clip on a voiced beat");
    // The server would refuse the plain clip; the secondary one names an image to video model and is accepted.
    assert.match(await s.refused("generate_clip", { contentId: s.content.id, beatIndex: 2 }), /has no approved read/);
    const card = await proposeBeatClip(s.project.id, s.content, 2, true, { call: s.call, options: async (_id, query) => s.ok<RecipeOptionsView>("recipe_options", { projectId: s.project.id, ...query }) });
    assert.equal(card.capability, "image_to_video");
    assert.match(card.estimate.note, /^This clip will carry the video model's own voice, not Adrian, Jonah Pike's hosted voice/);
  });

  test("no approved still: both clip buttons wait for it, and say so", async () => {
    const s = await spareKey({ unapproved: 1 });
    s.keyed();
    await s.read(1);
    const html = row(render(await s.view(s.project.id), createElement(ShotsTab)), 1);
    assert.ok(disabled(html, "Make the clip from the read"));
    assert.ok(disabled(html, "Make the clip without the read"));
    assert.match(describedText(html, "Make the clip from the read"), /Approve a still first\./);
    assert.match(text(html), /Choose a still|Needs a still/);
  });

  test("an approved read: the clip from the read is the main action, the model's own voice the secondary one", async () => {
    const s = await spareKey();
    s.keyed();
    await s.approveRead(1, await s.read(1));
    const copy = beatClipCopy(await s.beat(1), { stillApproved: true, hasCandidates: false });
    assert.deepEqual(copy, {
      status: "The clip is made from the approved read: it carries Sarah's voice and runs as long as the read.",
      approved: null,
      outOfDate: null,
      primary: { label: "Make the clip from the read", disabledReason: null },
      secondary: { label: "Make it in the model's own voice instead", disabledReason: null },
      fromRead: true,
    });
    const html = row(render(await s.view(s.project.id), createElement(ShotsTab)), 1);
    assert.ok(enabled(html, "Make the clip from the read"));
    assert.ok(enabled(html, "Make it in the model's own voice instead"));
    // The main request leaves the mode and the recipe to the server: speech to video from the read.
    const sent: unknown[] = [];
    await proposeBeatClip(s.project.id, s.content, 1, false, { call: (async (name: string, input: unknown) => (sent.push({ name, input }), {})) as never });
    assert.deepEqual(sent, [{ name: "generate_clip", input: { contentId: s.content.id, beatIndex: 1 } }]);
    // With no mock preference: the purpose default, LTX 2.5 audio to video on Comfy Cloud, is priced
    // offline from the read (A50); before A50 its estimate was refused, and these tests set the mock.
    const card = await proposeBeatClip(s.project.id, s.content, 1, false, { call: s.call });
    assert.equal(card.recipeId, "ltx-2.5-a2v");
    // Both recipes of the path have a logged run now: neither card calls its recipe unverified.
    assert.doesNotMatch(card.estimate.note, /not verified|unverified/i);
    const readCard = await proposeBeatRead(s.project.id, s.content.id, 1, null, s.call);
    assert.equal(readCard.recipeId, "router-fish-s3-pro");
    assert.doesNotMatch(readCard.estimate.note, /not verified|unverified/i);
    assert.match(card.estimate.note, /Clip from beat 1's approved read/);
    assert.match(card.estimate.note, /^Beat 1 is planned at 4 s and its read lasts/, "the planned-versus-read sentence, as written");
  });

  test("an approved clip made from the read says in whose voice; the read step says the clip follows it; the row is ready", async () => {
    const s = await spareKey({ runsClipsFromReads: true });
    s.keyed();
    await s.approveRead(1, await s.read(1));
    await s.clip(1);
    const beat = await s.beat(1);
    assert.equal(clipRelation(beat), "follows");
    assert.equal(beatClipCopy(beat, { stillApproved: true, hasCandidates: true }).approved, "Clip approved: made from the read in Sarah's voice.");
    assert.equal(beatClipCopy(beat, { stillApproved: true, hasCandidates: true }).primary.label, "Another clip from the read");
    assert.equal(beatReadCopy(beat).status, "Read approved in Sarah's voice. The clip follows it.");
    const html = row(render(await s.view(s.project.id), createElement(ShotsTab)), 1);
    assert.match(text(html), /Clip approved: made from the read in Sarah's voice\./);
    assert.match(text(html), /Beat 1 talking hook Ready/);
  });

  test("an approved clip made from a read that is no longer the approved one: out of date in the server's words, not done, the clip again from the approved read is the way out, and the export blocked", async () => {
    const s = await spareKey({ runsClipsFromReads: true });
    s.keyed();
    await s.approveRead(1, await s.read(1));
    await s.clip(1);
    await s.approveRead(1, await s.read(1));
    const beat = await s.beat(1);
    assert.equal(beat.clip.state, "approved", "the clip keeps its approval (A53)");
    assert.ok(beat.clip.problem);
    assert.equal(clipRelation(beat), "out_of_date");
    const sentence = "Beat 1's clip was made from another read, not from beat 1's approved read, so its sound is not the approved read. Make the clip again from the approved read, or approve that other read again (restore it first if it was archived).";
    assert.equal(clipProblem(beat), sentence, "the server's sentence without its tool call or the read ids");
    const copy = beatClipCopy(beat, { stillApproved: true, hasCandidates: true });
    assert.deepEqual([copy.approved, copy.outOfDate, copy.primary.label], [null, sentence, "Make the clip again from the approved read"]);
    assert.equal(beatReadCopy(beat).status, "Read approved in Sarah's voice. The approved clip is out of date: make the clip again from this read.");
    assert.equal(episodeBeatStatus(beat, true, "Needs a clip"), "Clip out of date");
    const view = await s.view(s.project.id);
    const html = row(render(view, createElement(ShotsTab)), 1);
    assert.match(html, /data-testid="clip-out-of-date"/);
    assert.doesNotMatch(text(html), /Clip approved|follows it|matching/, "nothing says it is done");
    assert.ok(enabled(html, "Make the clip again from the approved read"));
    assert.match(describedText(html, "Make the clip again from the approved read"), new RegExp(`^\\s*${sentence.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    // Not done in the counts: the board's and the Series tab's.
    assert.match(readsNeededText(beatVoicesOf(view, s.content.id)) ?? "", /1 approved clip is out of date/);
    assert.match(text(render(view, createElement(SeriesPanel, {}))), /clips 0 of 4 approved \(1 more out of date\)/);
    // The Export tab says which beat blocks it before the click, from the state; the button still runs.
    const exportTab = render(view, createElement(EpisodeExportTab, {}));
    assert.match(exportTab, /data-testid="episode-export-blockers"/);
    assert.match(text(exportTab), new RegExp(`The episode cannot be exported yet: beat 1's approved clip is out of date\\. Make it again on the Shots tab\\. ${sentence.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    assert.ok(exportTab.indexOf("episode-export-blockers") < exportTab.indexOf("Export 1080 x 1920"), "said before the button");
    assert.match(text(exportTab), /Beat 1 Avery holds up a brass key by her mailbox\. Clip out of date/, "the order list does not call it approved");
    const exportButton = buttons(exportTab).find((entry) => entry.label === "Export 1080 x 1920");
    assert.match(exportButton?.attributes ?? "", /aria-describedby="export-blockers"/);
    // The server refuses it, naming the beat; the tab shows that sentence by the button, in the UI's words.
    const refusal = await s.refused("assemble_ad", { contentId: s.content.id });
    assert.equal(plain(refusal), `The episode cannot be exported yet. ${sentence}`);
  });

  test("an approved clip in the model's own voice on purpose: said on both steps, the read still approved", async () => {
    const s = await spareKey();
    s.keyed();
    await s.approveRead(1, await s.read(1));
    await s.clip(1, "mock-image-to-video");
    const beat = await s.beat(1);
    assert.equal(clipRelation(beat), "own_voice");
    assert.equal(beat.read.state, "approved");
    const copy = beatClipCopy(beat, { stillApproved: true, hasCandidates: true });
    assert.equal(copy.approved, "Clip approved: it carries the video model's own voice, not a read in Sarah's voice.");
    assert.equal(copy.status, "The approved clip was made without the read. A clip made from the read carries Sarah's voice and runs as long as the read.");
    assert.equal(copy.primary.label, "Make the clip from the read");
    assert.equal(beatReadCopy(beat).status, "Read approved in Sarah's voice. The approved clip does not use it: it was made in the video model's own voice.");
  });

  test("the steps' controls: headed and numbered, each button named for its beat, the refusal tied to them", async () => {
    const s = await spareKey();
    s.keyed();
    const beat = await s.beat(2);
    const html = renderToStaticMarkup(
      createElement(ProjectContext.Provider, { value: context(await s.view(s.project.id)) }, createElement(BeatClipStep, { beatIndex: 2, copy: beatClipCopy(beat, { stillApproved: true, hasCandidates: false }), busy: false, error: "No image to video recipe can make this clip here.", onPrimary: () => undefined, onSecondary: () => undefined })),
    );
    assert.match(html, /<h4[^>]*>2\. The clip<span class="sr-only"> of beat 2<\/span><\/h4>/);
    assert.match(html, /Make the clip without the read<span class="sr-only"> for beat 2<\/span>/);
    assert.match(describedText(html, "Make the clip without the read"), /No image to video recipe can make this clip here\./);
    assert.match(html, /role="alert"/);
  });
});

describe("how many talking beats still need a read", () => {
  test("on the board's summary and on the Series tab's episode row", async () => {
    const s = await spareKey();
    s.keyed();
    let view = await s.view(s.project.id);
    const beats = () => view.summaries.find((entry) => entry.contentId === s.content.id)!.beatVoices;
    assert.equal(readsNeededText(beats()), "3 of 3 talking beats still need a read");
    await s.approveRead(1, await s.read(1));
    view = await s.view(s.project.id);
    assert.equal(readsNeededText(beats()), "2 of 3 talking beats still need a read");
    const board = render(view, createElement(ShotsTab));
    assert.match(board, /data-testid="reads-needed">· 2 of 3 talking beats still need a read</);
    const series = render(view, createElement(SeriesPanel, {}));
    assert.match(series, /data-testid="episode-reads">2 of 3 talking beats still need a read</);
    await s.approveRead(2, await s.read(2));
    await s.approveRead(3, await s.read(3));
    view = await s.view(s.project.id);
    assert.equal(readsNeededText(beats()), "Reads approved on all 3 talking beats");
    assert.equal(readsNeededText([]), null);
  });

  test("a speaker with no voice is counted apart", async () => {
    const s = await spareKey({ jonahVoice: null });
    const view = await s.view(s.project.id);
    assert.equal(readsNeededText(view.summaries[0].beatVoices), "2 of 2 talking beats still need a read · 1 talking beat has no voice (the model's own)");
  });
});

describe("the server's sentences, for a person", () => {
  test("tool calls in parentheses are left out; everything else is kept", () => {
    assert.equal(plain("Make a new read of beat 1 (generate_voice_over with beatIndex 1) and approve it."), "Make a new read of beat 1 and approve it.");
    assert.equal(plain("Either approve one of beat 2's reads (approve kind voice), or make a new one."), "Either approve one of beat 2's reads, or make a new one.");
    assert.equal(plain("give Avery Lane a voice sample (upload a recording on the Assets tab)."), "give Avery Lane a voice sample (upload a recording on the Assets tab).");
    assert.equal(plain("Read in Sarah (it needs a Comfy API key)."), "Read in Sarah (it needs a Comfy API key).");
  });

  test("an Ad's voice-over card keeps its heading", () => {
    const target = { kind: "shot" as const, contentId: randomUUID(), beatIndex: 2, slot: "voice" as const };
    assert.equal(describeProposalTarget({ target, spec: { kind: "speech" } }), "Beat 2 voice-over");
    assert.equal(describeProposalTarget({ target, spec: { kind: "speech", speakerId: randomUUID() } }), "Beat 2 read");
  });
});

describe("an Ad's, a Video's, and a Short's shots board unchanged", () => {
  /** Each row's buttons, in order. */
  const rowButtons = (html: string) =>
    html
      .split(/(?=<div[^>]*data-testid="shot-row")/)
      .filter((part) => part.includes('data-testid="shot-row"'))
      .map((part) => buttons(part).map((entry) => entry.label));

  test("the Ad: Compose stills, Make clip, and the voice recording on a talking beat with a sample; no read or clip step, no count", async () => {
    const h = harness();
    const project = seedProject(h.store, h.now);
    const { character } = await h.ok<{ character: { id: string } }>("save_character_bible", { projectId: project.id, bible: averyBible() });
    await h.ok("set_character_voice", { characterId: character.id, voice: SARAH });
    const { script } = await h.ok<{ script: { id: string } }>("save_script", { projectId: project.id, title: "Ridgeline 32 oz, first ad", beats: ridgelineBeats() });
    const content = await h.ok<ContentPiece>("plan_shots", { projectId: project.id, scriptId: script.id });
    const [stillId] = await h.submit(await h.ok("compose_still", { contentId: content.id, beatIndex: 1, count: 1 }));
    await h.ok("approve", { kind: "still", contentId: content.id, beatIndex: 1, assetId: stillId });
    const [voiceId] = await h.submit(await h.ok("generate_voice_over", { projectId: project.id, contentId: content.id, beatIndex: 1, recipeId: TTS }));
    await h.ok("approve", { kind: "voice", contentId: content.id, beatIndex: 1, assetId: voiceId });
    const view = await h.view(project.id);
    assert.equal(view.summaries[0].beatVoices, undefined);
    const html = render(view, createElement(ShotsTab));
    assert.doesNotMatch(html, /data-testid="(beat-voice-steps|beat-read-step|beat-clip-step|beat-no-voice|reads-needed|read-slot|candidate-out-of-date|episode-made-length|episode-length-warning)"/);
    const rows = rowButtons(html);
    assert.deepEqual(rows[0].slice(0, 3), ["More stills", "Lip-sync clip", "Another recording"], "beat 1: its approved recording lip-syncs the clip, as before");
    for (const [index, labels] of rows.entries()) {
      assert.ok(labels.includes("Make clip") || labels.includes("Lip-sync clip") || labels.includes("Another clip"), `beat ${index + 1} keeps its clip button`);
    }
    assert.match(html, /Approved voice recording/);
  });

  test("the Video and its Short: the clip button on every beat, no read or clip step", async () => {
    const h = harness();
    const { project } = startProject(h.tools(), { name: "Carry-on for a week", appId: "video-studio" });
    const beats = beatsWith(["One.", "Two.", "Three."], [5, 5, 5]);
    const { script } = await h.ok<{ script: { id: string } }>("save_script", { projectId: project.id, title: "Carry-on", beats });
    const video = await h.ok<ContentPiece>("plan_shots", { projectId: project.id, scriptId: script.id });
    for (let beatIndex = 1; beatIndex <= beats.length; beatIndex++) {
      const [stillId] = await h.submit(await h.ok("compose_still", { contentId: video.id, beatIndex, count: 1 }));
      await h.ok("approve", { kind: "still", contentId: video.id, beatIndex, assetId: stillId });
      const [clipId] = await h.submit(await h.ok("generate_clip", { contentId: video.id, beatIndex }));
      await h.ok("approve", { kind: "clip", contentId: video.id, beatIndex, assetId: clipId });
    }
    const { content: short } = await h.ok<{ content: ContentPiece }>("derive_short", { projectId: project.id, sourceContentId: video.id, title: "Hook", picks: [{ beatIndex: 1, path: "regenerate" }, { beatIndex: 2, path: "reframe" }] });
    const view = await h.view(project.id);
    for (const contentId of [video.id, short.id]) {
      assert.equal(view.summaries.find((entry) => entry.contentId === contentId)!.beatVoices, undefined);
      const html = render(view, createElement(ShotsTab), { selectedContentId: contentId });
      assert.doesNotMatch(html, /data-testid="(beat-voice-steps|beat-read-step|beat-clip-step|beat-no-voice|reads-needed|read-slot|candidate-out-of-date|episode-made-length|episode-length-warning)"/);
      for (const labels of rowButtons(html)) assert.ok(labels.some((label) => label === "Make clip" || label === "Another clip"), `${contentId === video.id ? "Video" : "Short"}: ${labels.join(", ")}`);
    }
  });
});
