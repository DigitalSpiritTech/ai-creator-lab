/**
 * Offline eval for Video Studio (PRD F14, C11): a scripted conversation through the real loop, the
 * real tools, a temp store, and the mock executor. A Video Studio project goes from the brief to a
 * 12-beat script in three chapters (the outline first, then after the user's OK the whole script in
 * one save_script call), to the planned
 * horizontal Video, and, with every still and clip approved through mock generations, to a Short
 * derived with one reframe, one upscale, and one regenerate pick, whose regenerated still is
 * proposed as a recompose of the Video's still.
 *
 * Runs on A20's `video` content type (plugin `video`, App `video-studio`), beat
 * sections and the long-form purposes, and the derive_short tool.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, describe, test } from "node:test";
import sharp from "sharp";
import type { ContentPiece } from "@creator-lab/core/domain/content";
import type { CharacterItem } from "@creator-lab/core/domain/library";
import { createProject } from "@creator-lab/core/domain/project";
import { RECOMPOSE } from "@creator-lab/recipes/prompts";
import { VIDEO_DIRECTOR_PROMPT, say, scriptedModel, toolUse } from "@/server/agent";
import { importImage } from "@/server/media/images";
import { callTool } from "@/server/tools";
import { type Harness, type TurnResult, agentHarness, approveProposal, latestState, resultJson, runTurn } from "./support/agent-harness";
import { averyBible, generateAssets } from "./support/domain-fixtures";



const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

const BRIEF = { productSummary: "how to pack a carry-on for a week", audience: "frequent travelers", platforms: ["YouTube"], tone: "calm and practical" };

/** The scripted outline and chapters: 12 beats, three sections, 78 s. Plain objects, since `section` and the long-form purposes arrive with A20. */
const CHAPTER_1 = [
  { section: "Why one bag", type: "talking", purpose: "hook", spokenLine: "One carry-on, seven days, nothing forgotten. Here's the system.", onScreenText: "One bag. Seven days.", visual: "Avery facing the camera beside an open carry-on on a bed.", setting: "a bright bedroom", durationSeconds: 6 },
  { type: "talking", purpose: "intro", spokenLine: "I'll show you the list, the fold, and the order things go in.", visual: "Avery sitting on the edge of the bed, talking to the camera.", setting: "a bright bedroom", durationSeconds: 7 },
  { type: "broll", purpose: "point", spokenLine: "Checked bags cost time at both ends of the trip.", visual: "Close-up of a luggage tag on a suitcase handle.", setting: "a bright bedroom", durationSeconds: 6 },
  { type: "talking", purpose: "point", spokenLine: "So everything has to earn its place in here.", visual: "Avery tapping the side of the open carry-on.", setting: "a bright bedroom", durationSeconds: 6 },
];
const CHAPTER_2 = [
  { section: "The fold", type: "talking", purpose: "point", spokenLine: "Rolling beats folding for anything soft.", visual: "Avery holding up a rolled t-shirt to the camera.", setting: "a bright bedroom", durationSeconds: 6 },
  { type: "broll", purpose: "proof", spokenLine: "Roll it tight, from the hem up.", visual: "Close-up of hands rolling a t-shirt tightly on the bed.", setting: "a bright bedroom", durationSeconds: 6 },
  { type: "broll", purpose: "proof", spokenLine: "Shirts with collars get folded around a book.", visual: "Close-up of hands folding a collared shirt around a paperback.", setting: "a bright bedroom", durationSeconds: 7 },
  { type: "talking", purpose: "point", spokenLine: "That alone frees up a third of the bag.", visual: "Avery beside the half-packed carry-on, talking to the camera.", setting: "a bright bedroom", durationSeconds: 6 },
];
const CHAPTER_3 = [
  { section: "Packing order", type: "talking", purpose: "point", spokenLine: "Heavy things go in first, along the wheels.", visual: "Avery lowering a pair of trainers into the bag.", setting: "a bright bedroom", durationSeconds: 6 },
  { type: "broll", purpose: "proof", spokenLine: "Rolled clothes fill the gaps around them.", visual: "Overhead view of rolled clothes packed in rows inside the carry-on.", setting: "a bright bedroom", durationSeconds: 7 },
  { type: "talking", purpose: "reveal", spokenLine: "And it still closes without sitting on it.", visual: "Avery zipping the carry-on shut with one hand, smiling.", setting: "a bright bedroom", durationSeconds: 6 },
  { type: "talking", purpose: "outro", spokenLine: "The full list is in the description. Pack light, travel easy.", onScreenText: "Full list below.", visual: "Avery waving to the camera next to the closed carry-on.", setting: "a bright bedroom", durationSeconds: 9 },
];

function clean(turn: TurnResult): TurnResult {
  assert.equal(turn.error, undefined, turn.error ?? "");
  assert.ok(turn.done, "the turn finished");
  return turn;
}

function usage(t: { diagnostic: (message: string) => void }, stage: string, turn: TurnResult) {
  const { inputTokens, outputTokens, cacheReadInputTokens = 0 } = turn.done!.usage;
  t.diagnostic(`${stage}: ${inputTokens} input (${cacheReadInputTokens} cached), ${outputTokens} output tokens (scripted estimate)`);
}

async function seed(harness: Harness, name: string, input: unknown): Promise<Record<string, unknown>> {
  const result = await callTool(harness.tools, name, input);
  if (!result.ok) throw new Error(`${name}: ${result.failure.message}`);
  return result.output as Record<string, unknown>;
}

/** A Video Studio project in the harness's store. */
function videoHarness(): Harness {
  const harness = agentHarness({ mockVideo: "mp4" });
  cleanups.push(harness.cleanup);
  const project = harness.store.projects.create(createProject({ name: "Carry-on video", appId: "video-studio" }, randomUUID(), harness.now()));
  return { ...harness, project };
}

/** Avery with an uploaded face and body and an approved sheet, linked to the project. */
async function readyCharacter(harness: Harness): Promise<string> {
  const { project, store, now } = harness;
  const saved = (await seed(harness, "save_character_bible", { projectId: project.id, wardrobe: "Navy overshirt over a white tee", bible: averyBible() })) as { character: CharacterItem };
  const characterId = saved.character.id;
  for (const slot of ["face", "body"] as const) {
    const bytes = await sharp({ create: { width: 48, height: 64, channels: 3, background: "#8a6f5a" } }).jpeg().toBuffer();
    const asset = await importImage(store, { projectId: null, name: `avery-${slot}.jpg`, bytes }, { now: now(), newId: randomUUID });
    await seed(harness, "select_reference", { characterId, slot, assetId: asset.id });
  }
  const sheet = await generateAssets(store, now, { projectId: project.id, target: { kind: "reference_sheet", characterId } });
  await seed(harness, "approve", { kind: "sheet", assetId: sheet.assetIds[0], projectId: project.id, characterId });
  return characterId;
}

/** What the user does on the Shots tab: run one mock still and one mock clip per beat and approve each. */
async function approveEveryBeat(harness: Harness, contentId: string, beats: number): Promise<void> {
  for (let beatIndex = 1; beatIndex <= beats; beatIndex++) {
    const still = await seed(harness, "compose_still", { contentId, beatIndex, count: 1 });
    const [stillId] = await approveProposal(harness.tools, still as never);
    await seed(harness, "approve", { kind: "still", contentId, beatIndex, assetId: stillId });
    const clip = await seed(harness, "generate_clip", { contentId, beatIndex });
    const [clipId] = await approveProposal(harness.tools, clip as never);
    await seed(harness, "approve", { kind: "clip", contentId, beatIndex, assetId: clipId });
  }
}

function field<T>(piece: ContentPiece, name: string): T {
  return (piece as unknown as Record<string, T>)[name];
}

describe("agent evals: Video Studio", () => {
  test("brief to a three-chapter script, the planned Video, and a Short with reframe, upscale, and regenerate picks", async (t) => {
    const harness = videoHarness();
    const { project, store } = harness;

    const brief = clean(
      await runTurn(
        harness,
        "A YouTube video on packing a carry-on for a week, for frequent travelers. Calm and practical.",
        scriptedModel([
          (params) => {
            assert.equal(params.system[0].text, VIDEO_DIRECTOR_PROMPT, "a Video Studio project gets the Video's prompt");
            assert.ok(params.tools.some((tool) => tool.name === "derive_short"), "derive_short is offered");
            assert.match(latestState(params), /Next step: 3\. Brief/);
            return [toolUse("save_brief", { projectId: project.id, brief: BRIEF })];
          },
          say("Brief saved. Next, your creator: I'd reuse a calm, practical traveler in her early 30s unless you have someone in mind."),
        ]),
      ),
    );
    usage(t, "brief", brief);
    assert.deepEqual(store.projects.getRequired(project.id).brief, BRIEF);

    await readyCharacter(harness);

    const outline = clean(
      await runTurn(
        harness,
        "Avery's ready. Outline the video.",
        scriptedModel([
          (params) => {
            const state = latestState(params);
            assert.match(state, /Next step: 9\. Script/);
            assert.match(state, /A Video does not need one/);
            assert.match(state, /Draft the outline first/);
            assert.match(state, /wait for the user's OK\. Once they agree, write the whole script and save it with one save_script call in the same reply/);
            return say(
              [
                "Outline, about 78 s against the 600 s limit:",
                "Hook: one carry-on, seven days, nothing forgotten.",
                "1. Why one bag (25 s): what checked bags cost you.",
                "2. The fold (25 s): rolling soft things, folding collars around a book.",
                "3. Packing order (28 s): heavy first, gaps filled, the zip test, then the call to action.",
                "Shall I write the whole script from this? Say if you want to change a chapter first.",
              ].join("\n"),
            );
          },
        ]),
      ),
    );
    usage(t, "outline", outline);
    assert.equal(outline.toolCalls.length, 0, "the outline is shown, not saved");
    assert.equal(store.scripts.listByProject(project.id).length, 0, "nothing is saved before the user's OK");

    const script = clean(
      await runTurn(
        harness,
        "Good, write it.",
        scriptedModel([
          [toolUse("save_script", { projectId: project.id, title: "Carry-on for a week", beats: [...CHAPTER_1, ...CHAPTER_2, ...CHAPTER_3] }, "toolu_full")],
          (params) => {
            const { script } = resultJson<{ script: { id: string; version: number } }>(params.messages, "toolu_full");
            assert.equal(script.version, 1, "the whole script is one save");
            assert.match(latestState(params), /The script has 12 beats, 78 s of 600 s, and 3 chapters \("Why one bag" from beat 1, "The fold" from beat 5, "Packing order" from beat 9\)/);
            assert.match(latestState(params), new RegExp(`plan_shots with projectId ${project.id} and scriptId ${script.id}`));
            return say("The script is saved: Why one bag, beats 1 to 4 (25 s); The fold, beats 5 to 8 (25 s); Packing order, beats 9 to 12 (28 s). 78 s in all. Ready to set up the shots?");
          },
        ]),
      ),
    );
    usage(t, "the whole script in one save", script);
    assert.deepEqual(script.toolCalls.map((call) => call.name), ["save_script"], "one save_script call, no chapter saves");

    const rest = clean(
      await runTurn(
        harness,
        "Yes, set up the shots.",
        scriptedModel([
          (params) => {
            const scriptId = latestState(params).match(/scriptId ([0-9a-f-]{36})/)![1];
            return [toolUse("plan_shots", { projectId: project.id, scriptId }, "toolu_plan")];
          },
          (params) => {
            assert.match(latestState(params), /Video: "Carry-on for a week" \(contentId [0-9a-f-]{36}, script v1, horizontal 16:9\): 0 of 12 stills/);
            assert.match(latestState(params), /Next step: 10\. Shots/);
            return say("The Video has a shot per beat. The first start frame is next.");
          },
        ]),
      ),
    );
    usage(t, "the shots", rest);
    const video = store.content.listByProject(project.id)[0];
    assert.equal(field<string>(video, "type"), "video");
    assert.equal(field<string>(video, "format"), "16:9");
    assert.equal(video.shots.length, 12);

    await approveEveryBeat(harness, video.id, 12);

    const derive = clean(
      await runTurn(
        harness,
        "Cut a Short: the hook upscaled, beat 6 reframed, and beat 11 regenerated. Call it Zip test.",
        scriptedModel([
          (params) => {
            assert.match(latestState(params), /12 of 12 stills and 12 of 12 clips approved/);
            return [
              toolUse(
                "derive_short",
                {
                  projectId: project.id,
                  sourceContentId: video.id,
                  title: "Zip test",
                  picks: [
                    { beatIndex: 1, path: "upscale" },
                    { beatIndex: 6, path: "reframe" },
                    { beatIndex: 11, path: "regenerate" },
                  ],
                },
                "toolu_short",
              ),
            ];
          },
          (params) => {
            const output = resultJson<{ content: { id: string } }>(params.messages, "toolu_short");
            const state = latestState(params);
            assert.match(state, new RegExp(`Short: "Zip test" \\(contentId ${output.content.id}, vertical 9:16, from Video ${video.id}\\)`));
            assert.match(state, /beat 2 \(Video beat 6\) reframe at focus \d\.\d\d/);
            assert.match(state, new RegExp(`compose_still with contentId ${output.content.id} and beatIndex 3`));
            return [toolUse("compose_still", { contentId: output.content.id, beatIndex: 3, count: 2 }, "toolu_recompose")];
          },
          say("The Short is made: the hook goes to an upscale (its card waits for you), beat 6 is reframed at no cost, and two vertical frames for the zip moment are proposed from the Video's still."),
        ]),
      ),
    );
    usage(t, "derive the Short and recompose", derive);

    const short = store.content.listByProject(project.id).find((piece) => field<string>(piece, "type") === "short")!;
    assert.equal(field<string>(short, "format"), "9:16");
    assert.deepEqual(field<{ contentId: string; beats: number[] }>(short, "derivedFrom").beats, [1, 6, 11]);
    assert.equal(short.shots.length, 3);
    const [upscaled, reframed, regenerated] = short.shots;
    assert.equal(upscaled.still.state, "approved", "the upscale pick carries the Video's still");
    assert.equal(field<null>(upscaled as never, "reframe"), null, "an upscaled clip is already vertical");
    assert.equal(reframed.clip.state, "approved");
    // The Video as it is now, with every beat approved (the `video` read above predates the approvals).
    const approved = store.content.getRequired(video.id);
    assert.equal(reframed.clip.state === "approved" && reframed.clip.assetId, approved.shots[5].clip.state === "approved" && approved.shots[5].clip.assetId, "the reframe reuses the Video's clip");
    assert.equal(typeof field<{ focusX: number }>(reframed as never, "reframe").focusX, "number");
    assert.equal(regenerated.still.state, "empty");

    const recompose = derive.proposals.find((proposal) => proposal.capability === "image_edit")!;
    assert.ok(recompose, "the regenerated beat's still is proposed");
    const sourceStill = approved.shots[10].still;
    assert.equal(recompose.references[0].assetId, sourceStill.state === "approved" ? sourceStill.assetId : "", "the Video's still is reference image 1");
    assert.ok(recompose.prompt.startsWith(RECOMPOSE), "the prompt recomposes the horizontal still as a vertical frame");
    assert.equal(recompose.count, 2);
  });

  test("chapter by chapter on request: the first with mode replace, each later one appended without resending, the end revised with replace_from", async (t) => {
    const harness = videoHarness();
    const { project, store } = harness;
    await seed(harness, "save_brief", { projectId: project.id, brief: BRIEF });
    await readyCharacter(harness);
    const title = "Carry-on for a week";

    const first = clean(
      await runTurn(
        harness,
        "The outline's good. Go chapter by chapter so I can check each one.",
        scriptedModel([
          [toolUse("save_script", { projectId: project.id, title, mode: "replace", beats: CHAPTER_1 }, "toolu_ch1")],
          (params) => {
            const { script } = resultJson<{ script: { id: string; version: number } }>(params.messages, "toolu_ch1");
            assert.match(latestState(params), new RegExp(`save_script mode append, scriptId ${script.id}, baseVersion 1\\.`));
            return say("Chapter 1, Why one bag, is saved: beats 1 to 4, 25 s. Chapter 2 next?");
          },
        ]),
      ),
    );
    usage(t, "chapter 1 (replace)", first);

    const rest = clean(
      await runTurn(
        harness,
        "Good. Chapters 2 and 3.",
        scriptedModel([
          (params) => {
            const scriptId = latestState(params).match(/scriptId ([0-9a-f-]{36})/)![1];
            return [toolUse("save_script", { projectId: project.id, scriptId, baseVersion: 1, title, mode: "append", beats: CHAPTER_2 }, "toolu_ch2")];
          },
          (params) => {
            const { script } = resultJson<{ script: { id: string; version: number } }>(params.messages, "toolu_ch2");
            assert.match(latestState(params), /The script has 8 beats, 50 s of 600 s, and 2 chapters/);
            return [toolUse("save_script", { projectId: project.id, scriptId: script.id, baseVersion: script.version, title, mode: "append", beats: CHAPTER_3 }, "toolu_ch3")];
          },
          (params) => {
            assert.match(latestState(params), /The script has 12 beats, 78 s of 600 s, and 3 chapters/);
            return say("Chapters 2 and 3 are saved: 12 beats, 78 s.");
          },
        ]),
      ),
    );
    usage(t, "chapters 2 and 3 (append)", rest);
    const appended = rest.toolCalls.map((call) => (call.input as { beats: unknown[] }).beats.length);
    assert.deepEqual(appended, [4, 4], "each append sends only its chapter's beats");

    const outro = [{ ...CHAPTER_3[3], spokenLine: "The list is in the description. Pack light." }];
    const revise = clean(
      await runTurn(
        harness,
        "Shorten the last line.",
        scriptedModel([
          (params) => {
            const scriptId = latestState(params).match(/scriptId ([0-9a-f-]{36})/)![1];
            return [toolUse("save_script", { projectId: project.id, scriptId, baseVersion: 3, title, mode: "replace_from", fromBeat: 12, beats: outro }, "toolu_outro")];
          },
          say("Beat 12's line is shorter now; nothing else changed."),
        ]),
      ),
    );
    usage(t, "revise the end (replace_from)", revise);
    const [script] = store.scripts.listByProject(project.id);
    assert.equal(script.version, 4);
    assert.equal(script.beats.length, 12);
    assert.equal(script.beats[11].spokenLine, "The list is in the description. Pack light.");
    assert.equal(script.beats[0].spokenLine, CHAPTER_1[0].spokenLine, "earlier beats are kept as saved");
  });
});
