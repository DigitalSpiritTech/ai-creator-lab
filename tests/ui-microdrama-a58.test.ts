/**
 * D30, the UI after A58. From real server states on mock recipes (built the way
 * `tests/microdrama-second-review.test.ts` builds them, since the tools now refuse the cards that made
 * them):
 * 1. A clip driven by another beat's read, or by audio that is no read, and a voice-over that is no
 *    read, show as out of date like the earlier states; nothing says the clip was made from the read.
 * 2. An episode's read card shows its words as the script's, with no editor; a refusal is plain.
 * 3. A read deleted everywhere: the read step says so and offers the read again; the clip stands.
 * 4. The Series row counts out-of-date clips and voice-overs from `episodes[]`.
 * 5. A character heard in two voices is said before the Export button, without blocking.
 *
 * "The Spare Key" with Avery Lane (Sarah) and Jonah Pike (Adrian), the invented people in docs/PRODUCT.md.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ContentPiece } from "@creator-lab/core/domain/content";
import type { GenerationProposal } from "@creator-lab/core/domain/job";
import type { CharacterItem } from "@creator-lab/core/domain/library";
import type { PanelHost } from "@creator-lab/core/registry";
import { ProposalCard, episodeReadBeat, scriptWordsNote } from "@/components/cards/proposal-card";
import { EpisodeExportTab } from "@/components/microdrama/episode-export";
import { SeriesPanel } from "@/components/microdrama/series-panel";
import { ProjectContext, type ProjectContextValue } from "@/components/project/project-context";
import { ShotsTab } from "@/components/project/shots-tab";
import { beatClipCopy, beatReadCopy, beatVoiceOf, clipOutOfDate, episodeBeatStatus } from "@/lib/client/beat-voice";
import { mixedVoiceSentence, mixedVoices } from "@/lib/client/heard-voices";
import { episodeProgress } from "@/lib/client/microdrama";
import { plain } from "@/lib/client/plain";
import type { ProjectView } from "@/lib/client/types";
import { voiceOverCandidateOutOfDate, voiceOverLine, voiceOverOf, voiceOversOf } from "@/lib/client/voice-over";
import { generateAssets } from "./support/domain-fixtures";
import { SARAH, TTS, spareKey } from "./support/spare-key";

type Spare = Awaited<ReturnType<typeof spareKey>>;
type Slot = ContentPiece["shots"][number]["voice"];
const hallway = { onScreenText: "", setting: "apartment hallway", productVisible: false };
const approvedId = (slot: { state: string; assetId?: string }) => (slot.state === "approved" ? slot.assetId! : "");
const sha = (s: Spare, id: string) => s.store.assets.getRequired(id).sha256;
/** Writes one beat's slot directly, as a card made before A58's checks left it. */
function force(s: Spare, beatIndex: number, slot: "clip" | "voice", value: Slot): void {
  const content = s.piece();
  s.store.content.update({ ...content, revision: content.revision + 1, shots: content.shots.map((shot) => (shot.beatIndex === beatIndex ? { ...shot, [slot]: value } : shot)) });
}

const view = async (s: Pick<Spare, "ok">, projectId: string): Promise<ProjectView> => ({ ...(await s.ok<ProjectView>("get_project_state", { projectId })), targets: {}, recipes: {}, exports: [], autoApprove: false });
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
const text = (html: string) => decode(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ");
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const host: PanelHost = { openPanel: () => undefined } as unknown as PanelHost;
const row = (html: string, beatIndex: number) => {
  const rows = html.split(/(?=<div[^>]*data-testid="shot-row")/).filter((part) => part.includes('data-testid="shot-row"'));
  const found = rows.find((part) => new RegExp(`data-beat="${beatIndex}"`).test(part));
  assert.ok(found, `beat ${beatIndex}'s row`);
  return found;
};
const buttons = (html: string) => [...decode(html).matchAll(/<button\b([^>]*)>(.*?)<\/button>/g)].map((match) => ({ attributes: match[1], label: text(match[2].replace(/<span class="sr-only">.*?<\/span>/g, "")).trim() }));

describe("audio that is not the beat's read, flagged like any out-of-date state (D30 point 1)", () => {
  test("a clip driven by beat 2's read and one driven by audio that is no read: marked, never 'made from the read', counted, and named before Export", async () => {
    const s = await spareKey();
    await s.finishOthers();
    await s.approveRead(1, await s.read(1));
    const jonahRead = approvedId(s.piece().shots[1].voice);
    const still = approvedId(s.piece().shots[0].still);
    const target = { kind: "shot" as const, contentId: s.content.id, beatIndex: 1, slot: "clip" as const };
    const foreign = (await generateAssets(s.store, s.now, { projectId: s.project.id, kind: "video", target, inputs: [{ role: "image1", assetId: still, sha256: sha(s, still) }, { role: "image2", assetId: jonahRead, sha256: sha(s, jonahRead) }] })).assetIds[0];
    const loose = (await generateAssets(s.store, s.now, { projectId: s.project.id, kind: "audio" })).assetIds[0];
    const noRead = (await generateAssets(s.store, s.now, { projectId: s.project.id, kind: "video", target, inputs: [{ role: "voice", assetId: loose, sha256: sha(s, loose) }] })).assetIds[0];
    const foreignSentence = "Beat 1's clip was made from beat 2's read, not from a read of beat 1's line, so its sound is not beat 1's approved read. Make the clip again from the approved read.";
    const noReadSentence = "Beat 1's clip was made from audio that is not a read of beat 1's line, so its sound is not beat 1's approved read. Make the clip again from the approved read.";

    // As candidates: each marked with its sentence, and neither offers Approve.
    let v = await view(s, s.project.id);
    let beat = beatVoiceOf(v, s.content.id, 1)!;
    assert.equal(clipOutOfDate(beat, foreign), foreignSentence);
    assert.equal(clipOutOfDate(beat, noRead), noReadSentence);
    let one = row(render(v, createElement(ShotsTab, { host })), 1);
    assert.match(text(one), new RegExp(escape(foreignSentence)));
    assert.match(text(one), new RegExp(escape(noReadSentence)));
    const clipStep = one.slice(one.indexOf('data-testid="beat-clip-step"'));
    assert.equal(buttons(clipStep).filter((button) => button.label === "Approve").length, 0, "no Approve on either");

    // Approved before A58's checks (the slot written directly): out of date everywhere.
    force(s, 1, "clip", { state: "approved", candidateIds: [foreign, noRead], assetId: foreign, approvedAt: s.now() });
    v = await view(s, s.project.id);
    beat = beatVoiceOf(v, s.content.id, 1)!;
    assert.deepEqual([beat.clip.fromRead, beat.clip.readAssetId], [true, jonahRead]);
    const copy = beatClipCopy(beat, { stillApproved: true, hasCandidates: true });
    assert.equal(copy.outOfDate, foreignSentence);
    assert.equal(copy.approved, null, "no 'Clip approved: made from the read'");
    assert.equal(copy.primary.label, "Make the clip again from the approved read");
    assert.equal(episodeBeatStatus(beat, true, "Ready"), "Clip out of date");
    assert.equal(beatReadCopy(beat).status, "Read approved in Sarah's voice. The approved clip is out of date: make the clip again from this read.");
    one = row(render(v, createElement(ShotsTab, { host })), 1);
    assert.doesNotMatch(text(one), /made from the read in/, "nothing says the clip was made from the read in a voice");
    assert.match(text(one), /Beat 1 talking hook Clip out of date/);

    // Counted on the episode list by the server (A58), and named before the Export button.
    const episode = v.episodes![0];
    assert.deepEqual([episode.clipsApproved, episode.clipsOutOfDate, episode.voiceOversOutOfDate], [3, 1, 0]);
    assert.match(episodeProgress(episode), /clips 2 of 3 approved \(1 more out of date\)$/);
    const series = text(render(v, createElement(SeriesPanel, { host })));
    assert.match(series, /clips 2 of 3 approved \(1 more out of date\)/);
    assert.match(series, /1 approved clip is out of date/);
    const exportTab = render(v, createElement(EpisodeExportTab, {}));
    assert.match(text(exportTab), new RegExp(`The episode cannot be exported yet: beat 1's approved clip is out of date\\. Make it again on the Shots tab\\. ${escape(foreignSentence)}`));
    assert.equal(plain(await s.refused("assemble_ad", { contentId: s.content.id })), `The episode cannot be exported yet. ${foreignSentence}`);
  });

  test("a voice-over that is no read: out of date in the UI's words, no Approve, counted, and named before Export", async () => {
    const s = await spareKey((avery) => [{ ...hallway, type: "broll", purpose: "cliffhanger", spokenLine: "Whose door is it?", visual: "The key turning slowly in an unmarked lock.", durationSeconds: 3, speakerId: avery }]);
    await s.finishOthers();
    const [vo] = (await generateAssets(s.store, s.now, { projectId: s.project.id, kind: "audio", target: { kind: "shot", contentId: s.content.id, beatIndex: 3, slot: "voice" } })).assetIds;
    const sentence = "This audio is not a read of beat 3's line. Make one for beat 3 on the Shots tab.";
    let v = await view(s, s.project.id);
    assert.equal(voiceOverCandidateOutOfDate(voiceOverOf(v, s.content.id, 3)!, vo), sentence);
    let three = row(render(v, createElement(ShotsTab, { host })), 3);
    assert.match(text(three), new RegExp(`Out of date ${escape(sentence)}`));
    assert.equal(buttons(three).some((button) => button.label === "Approve"), false);
    force(s, 3, "voice", { state: "approved", candidateIds: [vo], assetId: vo, approvedAt: s.now() });
    v = await view(s, s.project.id);
    three = row(render(v, createElement(ShotsTab, { host })), 3);
    assert.match(text(three), /Beat 3 b-roll cliffhanger Voice-over out of date/);
    assert.ok(buttons(three).some((button) => button.label === "Make the voice-over again"));
    assert.equal(v.episodes![0].voiceOversOutOfDate, 1);
    assert.match(text(render(v, createElement(SeriesPanel, { host }))), /1 approved voice-over is out of date/);
    assert.match(text(render(v, createElement(EpisodeExportTab, {}))), new RegExp(`beat 3's voice-over is out of date\\. Make it again on the Shots tab\\. ${escape(sentence)}`));
  });
});

describe("an episode's read card shows the script's words, not an editor (D30 point 2)", () => {
  test("no prompt editor on an episode's read or voice-over card; an Ad's card keeps it; the server's refusal reads plainly", async () => {
    const s = await spareKey((avery) => [{ ...hallway, type: "broll", purpose: "cliffhanger", spokenLine: "Whose door is it?", visual: "The key turning slowly in an unmarked lock.", durationSeconds: 3, speakerId: avery }]);
    const v = await view(s, s.project.id);
    for (const beatIndex of [1, 3]) {
      const card = await s.ok<GenerationProposal>("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex, recipeId: TTS });
      assert.equal(episodeReadBeat(card, v.contents), beatIndex);
      const html = render(v, createElement(ProposalCard, { proposal: card }));
      assert.doesNotMatch(html, /<textarea/, `beat ${beatIndex}: no editor`);
      assert.match(text(html), new RegExp(escape(scriptWordsNote(beatIndex))));
      assert.match(text(html), new RegExp(escape(card.prompt)));
      // A card edited anyway (another client) is refused; the sentence a person sees.
      const refusal = await s.refused("submit_proposal", { proposal: { ...card, prompt: "This key is mine.", promptEdited: true }, wait: true, confirmUnquoted: true });
      assert.equal(plain(refusal), `A read of beat ${beatIndex} says its line as the script has it, so its card's words cannot be edited. Change the line in the script, then propose the read again; nothing was spent on this card.`);
    }
    // A clip card of the episode, and any card with no known piece, keep the editor.
    const clip = await s.ok<GenerationProposal>("compose_still", { contentId: s.content.id, beatIndex: 1, count: 1 });
    assert.equal(episodeReadBeat(clip, v.contents), null);
    assert.match(render(v, createElement(ProposalCard, { proposal: clip })), /<textarea/);
    const read = await s.ok<GenerationProposal>("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex: 1, recipeId: TTS });
    assert.match(renderToStaticMarkup(createElement(ProposalCard, { proposal: read })), /<textarea/, "outside a project view the piece is not known");
    assert.equal(episodeReadBeat(read, [{ id: s.content.id, type: "ad" }]), null, "an Ad's read keeps its editor");
  });
});

describe("a read deleted everywhere (D30 point 3)", () => {
  test("the read step says it was deleted and offers the read again; the clip stands, and is flagged once a new read is approved", async () => {
    const s = await spareKey();
    await s.finishOthers();
    const r1 = await s.read(1);
    await s.approveRead(1, r1);
    await s.approveClip(1, await s.clip(1));
    await s.ok("delete_asset_everywhere", { assetId: r1, confirm: true, force: true });
    let v = await view(s, s.project.id);
    let beat = beatVoiceOf(v, s.content.id, 1)!;
    assert.deepEqual([beat.read.state, beat.read.deletedAssetId, beat.clip.problem], ["none", r1, null]);
    // No Comfy key here: Sarah cannot run, so the step offers the reader the recipe options name (the mock).
    assert.equal(beat.voice.source, "unavailable");
    const read = beatReadCopy(beat, { title: "Mock text to speech (no AI, free)" });
    assert.deepEqual(read, {
      status: "Beat 1's approved read was deleted. The approved clip made from it still stands; once you approve a new read, make the clip again from it.",
      tone: "warn",
      action: "Make the read with Mock text to speech (no AI, free)",
    });
    // Without a reader, the step says why the read cannot be made here.
    assert.match(beatReadCopy(beat).status, /^Beat 1's approved read was deleted\. The approved clip made from it still stands; once you approve a new read, make the clip again from it\. Sarah, Avery Lane's hosted voice, needs a Comfy API key/);
    const clip = beatClipCopy(beat, { stillApproved: true, hasCandidates: true });
    assert.equal(clip.outOfDate, null, "not flagged while it stands");
    assert.equal(clip.approved, "Clip approved: made from the read in Sarah's voice.");
    assert.equal(clip.status, "The approved clip was made from beat 1's deleted read and still stands. To change it, approve a new read of beat 1, then make the clip again from it.");
    assert.equal(episodeBeatStatus(beat, true, "Ready"), "Ready");
    const one = row(render(v, createElement(ShotsTab, { host })), 1);
    assert.match(text(one), /Beat 1's approved read was deleted\./);
    assert.doesNotMatch(render(v, createElement(EpisodeExportTab, {})), /episode-export-blockers/);
    // A new read approved: the clip made from the deleted one is out of date.
    await s.approveRead(1, await s.read(1));
    v = await view(s, s.project.id);
    beat = beatVoiceOf(v, s.content.id, 1)!;
    assert.equal(beat.read.deletedAssetId, null);
    assert.match(beatClipCopy(beat, { stillApproved: true, hasCandidates: true }).outOfDate ?? "", /^Beat 1's clip was made from another read, not from beat 1's approved read/);
  });
});

describe("the Series row counts from the episode list (D30 point 4)", () => {
  test("out-of-date counts come from episodes[], also when the summaries carry no beats for that episode", async () => {
    const s = await spareKey();
    await s.finishOthers();
    await s.approveRead(1, await s.read(1));
    await s.approveClip(1, await s.clip(1));
    await s.setVoice(s.avery, null);
    const v = await view(s, s.project.id);
    assert.equal(v.episodes![0].clipsOutOfDate, 1);
    const bare: ProjectView = { ...v, summaries: v.summaries.map((entry) => ({ ...entry, beatVoices: undefined, voiceOvers: undefined })) };
    const series = text(render(bare, createElement(SeriesPanel, { host })));
    assert.match(series, /clips 2 of 3 approved \(1 more out of date\)/);
    assert.match(series, /1 approved clip is out of date/);
  });
});

describe("a character heard in more than one voice (D30 point 5)", () => {
  /** As the server's A58 test: Avery with no voice clones a sample from a clip in the model's own voice; beat 1's read is cloned from it. */
  async function clonedAvery() {
    const s = await spareKey((avery) => [
      { ...hallway, type: "talking", purpose: "conflict", spokenLine: "I kept it anyway.", visual: "Avery pockets the key.", durationSeconds: 3, inFrame: [avery], speakerId: avery },
      { ...hallway, type: "broll", purpose: "cliffhanger", spokenLine: "Whose door is it?", visual: "The key turning slowly in an unmarked lock.", durationSeconds: 3, speakerId: avery },
    ]);
    await s.setVoice(s.avery, null);
    await s.approveClip(1, await s.clip(1, "mock-image-to-video"));
    await s.ok("extract_voice_sample", { projectId: s.project.id, characterId: s.avery });
    const sample = (s.store.library.getRequired(s.avery) as CharacterItem).bible.references.voiceAssetId!;
    await s.approveRead(1, await s.read(1));
    await s.approveClip(1, await s.clip(1));
    return { s, sample };
  }
  const mixedOf = (v: ProjectView, contentId: string) => mixedVoices(v.summaries.find((entry) => entry.contentId === contentId)?.beatVoices, voiceOversOf(v, contentId));

  test("Sarah on beat 1 and a stand-in clone in Sarah's place on beats 3 and 4: one sentence before Export, and the export still runs", async () => {
    const { s } = await clonedAvery();
    await s.setVoice(s.avery, SARAH);
    await s.approveRead(1, await s.read(1));
    await s.approveClip(1, await s.clip(1));
    for (const beatIndex of [3, 4]) {
      const card = await s.ok<GenerationProposal>("generate_voice_over", { projectId: s.project.id, contentId: s.content.id, beatIndex });
      await s.approveRead(beatIndex, (await s.submit(card))[0]);
    }
    // Every other clip, so the export can run.
    await s.approveRead(2, await s.read(2));
    for (const beatIndex of [2, 3, 4]) await s.approveClip(beatIndex, await s.clip(beatIndex));
    const v = await view(s, s.project.id);
    const mixed = mixedOf(v, s.content.id);
    assert.equal(mixed.length, 1);
    const sentence = "Avery Lane is heard in two voices in this episode (Sarah on beat 1; a clone of Avery Lane's voice sample in place of Sarah on beats 3 and 4), and the export will still run.";
    assert.equal(mixedVoiceSentence(mixed[0]), sentence);
    const exportTab = render(v, createElement(EpisodeExportTab, {}));
    assert.match(text(exportTab), new RegExp(escape(sentence)));
    assert.ok(exportTab.indexOf("episode-export-voices") > 0 && exportTab.indexOf("episode-export-voices") < exportTab.indexOf("Export 1080 x 1920"), "before the button");
    assert.doesNotMatch(exportTab, /episode-export-blockers/, "not a blocker");
    assert.equal((await s.ok<{ export: { status: string } }>("assemble_ad", { contentId: s.content.id })).export.status, "completed", "the export runs");
    assert.match(decode(exportTab), /aria-describedby="[^"]*export-voices/);
    assert.equal(voiceOverLine(voiceOverOf(v, s.content.id, 4)!), "Read off screen by Avery Lane (the beat's speaker). The approved voice-over is in a clone of Avery Lane's voice sample in place of Sarah.");
  });

  test("one character in one voice on several beats, and two characters each in their own voice: no warning", async () => {
    const s = await spareKey((avery) => [{ ...hallway, type: "talking", purpose: "conflict", spokenLine: "I kept it anyway.", visual: "Avery pockets the key.", durationSeconds: 3, inFrame: [avery], speakerId: avery }]);
    for (const beatIndex of [1, 2, 3]) await s.approveRead(beatIndex, await s.read(beatIndex));
    const v = await view(s, s.project.id);
    assert.deepEqual(mixedOf(v, s.content.id), []);
    assert.doesNotMatch(render(v, createElement(EpisodeExportTab, {})), /episode-export-voices/);
  });

  test("the model's own voice on purpose counts as a voice of its own (the view tells it by clip.fromRead false for a speaker with a voice)", async () => {
    const s = await spareKey((avery) => [{ ...hallway, type: "talking", purpose: "conflict", spokenLine: "I kept it anyway.", visual: "Avery pockets the key.", durationSeconds: 3, inFrame: [avery], speakerId: avery }]);
    await s.approveRead(1, await s.read(1));
    await s.approveRead(3, await s.read(3));
    await s.approveClip(3, await s.clip(3, "mock-image-to-video"));
    const v = await view(s, s.project.id);
    const [avery] = mixedOf(v, s.content.id);
    assert.equal(mixedVoiceSentence(avery), "Avery Lane is heard in two voices in this episode (Sarah on beat 1; the video model's own voice on beat 3), and the export will still run.");
  });
});
