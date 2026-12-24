/**
 * Offline evals for the Ad's recording with cutaways (C13, on A19's tools): scripted conversations
 * through the real loop, the real tools, a temp store, and the mock executor (`MOCK_RECIPES=1`, real
 * MP4 clips, `mock-speech-to-text`). From approved stills the director offers the two builds, then
 * walks the recording path one step at a time: the recording (chained on the 5 s mock), its
 * approval, the transcription, the edit list and where to review it, the b-roll clips in its
 * windows, and the export. A second eval has no transcription recipe that can run: the refusal is
 * passed on once and the component build is offered; a third has Fish Audio in the catalog with no
 * Comfy key, so only the component build is offered (A31). Two more (C15): an approved recording with
 * no sound is said to be silent, with a new recording or one clip per beat offered and transcribe_take
 * never proposed; and a recording waiting for a pick while transcription cannot run carries the
 * warning, the reason in the tools layer's words, and the clip-per-beat way out. The last tests pick
 * the path up from wherever a project already is.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { addTakeCandidates, approveTake } from "@creator-lab/core/domain/content";
import type { GenerationProposal } from "@creator-lab/core/domain/job";
import type { CharacterItem } from "@creator-lab/core/domain/library";
import { MOCK_RECIPES } from "@creator-lab/recipes/defaults";
import { CREATIVE_DIRECTOR_PROMPT, type ScriptedModel, loadSnapshot, nextStage, say, scriptedModel, stagePrompt, toolUse } from "@/server/agent";
import { STATE_OPEN } from "@/server/agent/prompts/creative-director";
import { importImage } from "@/server/media/images";
import { callTool, createGenerationContext } from "@/server/tools";
import { type Harness, type TurnResult, agentHarness, approveProposal, latestState, resultJson, runTurn, toolResultFor } from "./support/agent-harness";
import { CUTAWAY_BEATS } from "./support/cutaway-fixtures";
import { RIDGELINE_APPEARANCE, averyBible, generateAssets } from "./support/domain-fixtures";

const workflowsDir = fileURLToPath(new URL("../packages/recipes/workflows", import.meta.url));
const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

const BRIEF = { productSummary: "the Ridgeline 32 oz insulated bottle", audience: "commuters", platforms: ["TikTok"], tone: "warm and direct, never hype" };

function clean(turn: TurnResult): TurnResult {
  assert.equal(turn.error, undefined, turn.error ?? "");
  assert.ok(turn.done, "the turn finished");
  return turn;
}

function usage(t: { diagnostic: (message: string) => void }, stage: string, turn: TurnResult) {
  const { inputTokens, outputTokens, cacheReadInputTokens = 0 } = turn.done!.usage;
  t.diagnostic(`${stage}: ${inputTokens} input (${cacheReadInputTokens} cached), ${outputTokens} output tokens (scripted estimate)`);
}

async function seed<T = Record<string, unknown>>(harness: Harness, name: string, input: unknown): Promise<T> {
  const result = await callTool(harness.tools, name, input);
  if (!result.ok) throw new Error(`${name}: ${result.failure.message}`);
  return result.output as T;
}

/** An Ad project on the mock executor with real MP4 clips; `transcription: false` leaves out every speech-to-text recipe. */
function cutawayHarness(options: { transcription?: boolean } = {}): Harness {
  const harness = agentHarness({ mockVideo: "mp4" });
  cleanups.push(harness.cleanup);
  if (options.transcription !== false) return harness;
  const recipes = MOCK_RECIPES.filter((recipe) => recipe.capability !== "speech_to_text");
  return { ...harness, tools: { ...harness.tools, generation: { ...harness.tools.generation!, recipes: async () => recipes } } };
}

/**
 * Avery with uploaded face and body and an approved sheet, the Ridgeline card, the four-beat script
 * (talking, b-roll, talking, b-roll; 8 s), the Ad, and an approved still on every beat.
 */
async function adWithApprovedStills(harness: Harness): Promise<string> {
  const { project, store, now } = harness;
  await seed(harness, "save_brief", { projectId: project.id, brief: BRIEF });
  const saved = await seed<{ character: CharacterItem }>(harness, "save_character_bible", { projectId: project.id, wardrobe: "Olive utility jacket over a white tee", bible: averyBible() });
  const characterId = saved.character.id;
  for (const slot of ["face", "body"] as const) {
    const bytes = await sharp({ create: { width: 48, height: 64, channels: 3, background: "#8a6f5a" } }).jpeg().toBuffer();
    const asset = await importImage(store, { projectId: null, name: `avery-${slot}.jpg`, bytes }, { now: now(), newId: randomUUID });
    await seed(harness, "select_reference", { characterId, slot, assetId: asset.id });
  }
  const sheet = await generateAssets(store, now, { projectId: project.id, target: { kind: "reference_sheet", characterId } });
  await seed(harness, "approve", { kind: "sheet", assetId: sheet.assetIds[0], projectId: project.id, characterId });
  await seed(harness, "save_product", {
    projectId: project.id,
    product: { name: "Ridgeline 32 oz bottle", appearance: RIDGELINE_APPEARANCE, allowedClaims: ["Keeps drinks cold 24 hours", "Fits a car cup holder", "Dishwasher safe"] },
  });
  const script = await seed<{ script: { id: string } }>(harness, "save_script", { projectId: project.id, title: "Cup holder", beats: CUTAWAY_BEATS });
  const ad = await seed<{ id: string }>(harness, "plan_shots", { projectId: project.id, scriptId: script.script.id });
  for (let beatIndex = 1; beatIndex <= CUTAWAY_BEATS.length; beatIndex++) {
    const still = await seed<GenerationProposal>(harness, "compose_still", { contentId: ad.id, beatIndex, count: 1 });
    const [stillId] = await approveProposal(harness.tools, still);
    await seed(harness, "approve", { kind: "still", contentId: ad.id, beatIndex, assetId: stillId });
  }
  return ad.id;
}

/** The recording made and approved from the Export tab's buttons, as a person would. */
async function approvedRecording(harness: Harness, contentId: string): Promise<string> {
  const proposal = await seed<GenerationProposal>(harness, "generate_take", { contentId });
  const [takeId] = await approveProposal(harness.tools, proposal);
  await seed(harness, "approve", { kind: "take", contentId, assetId: takeId });
  return takeId;
}

/** Every state block the loop sent in these calls, in order. */
function statesSent(models: ScriptedModel[]): string[] {
  const seen = new Set<string>();
  for (const model of models) {
    for (const call of model.calls) {
      for (const message of call.messages) {
        for (const block of message.content) {
          if (block.type === "text" && block.text.startsWith(STATE_OPEN)) seen.add(block.text);
        }
      }
    }
  }
  return [...seen];
}

/** Text a person could hear repeated, with the tool and kind identifiers taken out. */
function prose(text: string): string {
  return text.replace(/\b(generate_take|transcribe_take|take_cutaways|kind take|kind: "take"|"take")\b/g, "").replace(/"kind":"take"/g, "");
}

describe("agent evals: a recording with cutaways", () => {
  test("from approved stills: the two builds offered, then the recording, transcription, edit list, b-roll clips, and the export", async (t) => {
    const harness = cutawayHarness();
    const { project, store } = harness;
    const contentId = await adWithApprovedStills(harness);
    const models: ScriptedModel[] = [];
    const turn = async (message: string, model: ScriptedModel) => {
      models.push(model);
      return clean(await runTurn(harness, message, model));
    };

    // 1. The offer: both builds in plain words, with what each asks of the user.
    const offer = await turn(
      "The stills look right. What now?",
      scriptedModel([
        (params) => {
          assert.equal(params.system[0].text, CREATIVE_DIRECTOR_PROMPT);
          const state = latestState(params);
          assert.match(state, /# Next step: 11\. Clips: two ways to build this ad/);
          assert.match(state, /One clip per beat \(the standard build\).*Approvals: 4 clips, 2 voice-overs, then the export\./);
          assert.match(state, /A recording with cutaways: .*one continuous talking recording \(8 s\) from beat 1's still.*Approvals: the recording, its transcription \(a small spend on its own card\), a look at the edit list, 2 b-roll clips, then the export\./);
          assert.match(state, /beat 3's setting \(a bright kitchen counter by a window\) would not appear/);
          assert.match(state, new RegExp(`generate_take with contentId ${contentId}`));
          assert.match(state, new RegExp(`If they pick one clip per beat: Propose the clip for beat 1: generate_clip with contentId ${contentId}`));
          return say(
            [
              "Two ways to build it from here:",
              "1. One clip per beat: four clips and two voice-overs to approve, then the export. Any beat can be redone on its own.",
              "2. A recording with cutaways: Avery says the whole 8 s script in one continuous recording from beat 1's frame, and the two b-roll clips are cut in where those lines land. You approve the recording, a small transcription, the two b-roll clips, and the export. The kitchen setting of beat 3 would not appear.",
              "I'd go with one clip per beat unless you want the more natural single delivery.",
            ].join("\n"),
          );
        },
      ]),
    );
    usage(t, "offer the two builds", offer);
    assert.equal(offer.toolCalls.length, 0, "the offer generates nothing");

    // 2. The recording is proposed; nothing runs until the card is accepted.
    const jobsBefore = store.jobs.listByProject(project.id).length;
    const propose = await turn(
      "The recording, please.",
      scriptedModel([
        [toolUse("generate_take", { contentId }, "toolu_take")],
        (params) => {
          const result = toolResultFor(params.messages, "toolu_take")!;
          assert.equal(result.isError, false, result.content);
          assert.match(result.content, /waiting for the user's approval on its card\. Nothing has been generated\./);
          assert.match(result.content, /8 s in all\. Chained recording: 2 segments/);
          return say("The card makes one continuous 8 s recording of every line from beat 1's frame, in two segments joined with a short crossfade and priced as one. Nothing runs until you accept it.");
        },
      ]),
    );
    usage(t, "propose the recording", propose);
    assert.equal(propose.proposals.length, 1);
    const takeProposal = propose.proposals[0];
    assert.deepEqual(takeProposal.target, { kind: "take", contentId, slot: "clip" });
    assert.equal(takeProposal.durationSeconds, 8);
    assert.equal(store.jobs.listByProject(project.id).length, jobsBefore, "a proposal starts no job");

    const [takeId] = await approveProposal(harness.tools, takeProposal);

    // 3. The recording waits for a pick; once approved, the transcription is proposed.
    const pick = await turn(
      "It's in. Approve it.",
      scriptedModel([
        (params) => {
          const state = latestState(params);
          assert.match(state, /# Next step: 11\. Recording with cutaways: the talking recording/);
          assert.match(state, new RegExp(`1 talking recording candidate is waiting for the user in the workspace: ${takeId}\\.`));
          assert.match(state, new RegExp(`approve with kind take, contentId ${contentId}`));
          assert.match(state, /Recording with cutaways: 1 recording candidate waiting; no edit list; exports as a recording with cutaways: 0\./);
          return [toolUse("approve", { kind: "take", contentId, assetId: takeId }, "toolu_approve")];
        },
        (params) => {
          const state = latestState(params);
          assert.match(state, /# Next step: 13\. Recording with cutaways: transcription/);
          assert.match(state, new RegExp(`Recording with cutaways: recording approved \\(${takeId}, \\d+(\\.\\d)? s, with sound\\); not transcribed; no edit list`));
          assert.match(state, new RegExp(`transcribe_take with contentId ${contentId} \\(leave recipeId out\\)`));
          return [toolUse("transcribe_take", { contentId }, "toolu_transcribe")];
        },
        (params) => {
          assert.match(toolResultFor(params.messages, "toolu_transcribe")!.content, /speech_to_text/);
          return say("The recording is approved. Next, the transcription card finds when each line is said, so the b-roll lands on the right words; it is a small spend and runs when you accept it.");
        },
      ]),
    );
    usage(t, "approve the recording, propose the transcription", pick);
    assert.deepEqual(pick.toolCalls.map((call) => call.name), ["approve", "transcribe_take"]);
    assert.equal(store.content.getRequired(contentId).take.state, "approved");
    const transcription = pick.proposals[0];
    assert.equal(transcription.capability, "speech_to_text");
    assert.deepEqual(transcription.target, { kind: "take", contentId, slot: "transcript" });
    assert.equal(transcription.recipeId, "mock-speech-to-text");

    await approveProposal(harness.tools, transcription);

    // 4. The edit list is drafted, the user is told where to review it, and the b-roll clips are proposed.
    const draft = await turn(
      "Transcribed. Keep going.",
      scriptedModel([
        (params) => {
          const state = latestState(params);
          assert.match(state, /# Next step: 13\. Recording with cutaways: the edit list/);
          assert.match(state, new RegExp(`save_edl with contentId ${contentId} and draft true`));
          assert.match(state, /the Documents tab, "Edit list: Cup holder"/);
          return [toolUse("save_edl", { contentId, draft: true }, "toolu_edl")];
        },
        (params) => {
          const output = resultJson<{ version: number; edl: { windows: { beatIndex: number }[] } }>(params.messages, "toolu_edl");
          assert.equal(output.version, 1);
          assert.deepEqual(output.edl.windows.map((window) => window.beatIndex), [2, 4]);
          const state = latestState(params);
          assert.match(state, /# Next step: 11\. Recording with cutaways: beat 2's b-roll/);
          assert.match(state, /The edit list \(version 1\) is drafted for the approved recording: beat 2 from [\d.]+ to [\d.]+ s, beat 4 from [\d.]+ to [\d.]+ s/);
          assert.match(state, /Right after drafting it, tell the user where to review it: the Documents tab, "Edit list: Cup holder"/);
          assert.match(state, new RegExp(`generate_clip with contentId ${contentId} and beatIndex 2`));
          return [toolUse("generate_clip", { contentId, beatIndex: 2 }, "toolu_clip2"), toolUse("generate_clip", { contentId, beatIndex: 4 }, "toolu_clip4")];
        },
        say("The edit list is drafted: beat 2 and beat 4 are cut in where their lines are said. Review it in the Documents tab under Edit list: Cup holder. Two b-roll clip cards are waiting for you, one each for beats 2 and 4."),
      ]),
    );
    usage(t, "draft the edit list, propose the b-roll clips", draft);
    assert.deepEqual(draft.toolCalls.map((call) => call.name), ["save_edl", "generate_clip", "generate_clip"]);
    for (const proposal of draft.proposals) {
      const [clipId] = await approveProposal(harness.tools, proposal);
      const target = proposal.target as { beatIndex: number };
      await seed(harness, "approve", { kind: "clip", contentId, beatIndex: target.beatIndex, assetId: clipId });
    }

    // 5. The export, which spends nothing; then the path is done.
    const jobsBeforeExport = store.jobs.listByProject(project.id).length;
    const exported = await turn(
      "Both clips are approved. Export it.",
      scriptedModel([
        (params) => {
          const state = latestState(params);
          assert.match(state, /# Next step: 13\. Recording with cutaways: export/);
          assert.match(state, new RegExp(`assemble_ad with contentId ${contentId} and strategy take_cutaways`));
          return [toolUse("assemble_ad", { contentId, strategy: "take_cutaways" }, "toolu_export")];
        },
        (params) => {
          const output = resultJson<{ export: { status: string; strategy: string; edlVersion: number } }>(params.messages, "toolu_export");
          assert.equal(output.export.status, "completed");
          assert.equal(output.export.strategy, "take_cutaways");
          assert.equal(output.export.edlVersion, 1);
          const state = latestState(params);
          assert.match(state, /# Next step: 14\. Recording with cutaways: exported/);
          assert.match(state, /exports as a recording with cutaways: 1 \(newest from edit list v1\)/);
          return say("The ad is exported as a recording with cutaways: Avery's one continuous delivery with the two b-roll clips cut in. It is on the Export tab.");
        },
      ]),
    );
    usage(t, "export", exported);
    assert.equal(store.jobs.listByProject(project.id).length, jobsBeforeExport, "the export generates nothing");
    const ad = store.content.getRequired(contentId);
    assert.ok(ad.shots.filter((shot) => [1, 3].includes(shot.beatIndex)).every((shot) => shot.clip.state === "empty"), "talking beats needed no clips of their own");
    assert.ok(ad.shots.every((shot) => shot.voice.state === "empty"), "and no voice-overs: the recording's sound plays");

    // What the director was told never calls the recording a take.
    const states = statesSent(models);
    assert.ok(states.length >= 6, `${states.length} state blocks`);
    for (const state of states) assert.doesNotMatch(prose(state), /\btakes?\b/i, state);
  });

  test("no transcription recipe can run: the build offer says so, and a refused transcription is passed on once with the component build offered", async (t) => {
    const harness = cutawayHarness({ transcription: false });
    const { project, store } = harness;
    const contentId = await adWithApprovedStills(harness);

    const first = clean(
      await runTurn(
        harness,
        "The stills are good. What's next?",
        scriptedModel([
          (params) => {
            const state = latestState(params);
            assert.doesNotMatch(state, /two ways to build/);
            assert.match(state, /A recording with cutaways cannot be made here yet: no transcription recipe can run/);
            assert.match(state, new RegExp(`Propose the clip for beat 1: generate_clip with contentId ${contentId} and beatIndex 1`));
            return say("Next is beat 1's clip from its approved frame. Shall I propose it?");
          },
        ]),
      ),
    );
    usage(t, "the offer without transcription", first);

    // The person made and approved a recording from the Export tab anyway.
    await approvedRecording(harness, contentId);
    const jobsBefore = store.jobs.listByProject(project.id).length;
    const refused = clean(
      await runTurn(
        harness,
        "I made a recording on the Export tab. Transcribe it.",
        scriptedModel([
          (params) => {
            const state = latestState(params);
            assert.match(state, /No transcription recipe can run here now/);
            assert.match(state, /Do not propose transcribe_take again/);
            return [toolUse("transcribe_take", { contentId }, "toolu_transcribe")];
          },
          (params) => {
            const result = toolResultFor(params.messages, "toolu_transcribe")!;
            assert.equal(result.isError, true);
            assert.match(result.content, /No transcription recipe can run here\. .*is not ready yet/);
            const state = latestState(params);
            assert.match(state, /offer the clip-per-beat build below/);
            assert.match(state, new RegExp(`generate_clip with contentId ${contentId} and beatIndex 1`));
            return say(
              "Transcription can't run here yet: no transcription recipe is ready (the planned ones are still waiting on verification). Your recording is kept. I'd build the ad one clip per beat instead, starting with beat 1's clip. Shall I propose it?",
            );
          },
        ]),
      ),
    );
    usage(t, "transcription refused", refused);
    assert.deepEqual(refused.toolCalls.map((call) => call.name), ["transcribe_take"], "one call, no retry");
    assert.equal(refused.toolResults[0].ok, false);
    assert.equal(refused.proposals.length, 0);
    assert.equal(store.jobs.listByProject(project.id).length, jobsBefore, "nothing was submitted");

    const component = clean(
      await runTurn(
        harness,
        "Yes, one clip per beat.",
        scriptedModel([
          (params) => {
            assert.match(latestState(params), new RegExp(`Propose the clip for beat 1: generate_clip with contentId ${contentId} and beatIndex 1`));
            return [toolUse("generate_clip", { contentId, beatIndex: 1 })];
          },
          say("Beat 1's talking clip is on its card; it runs when you accept it."),
        ]),
      ),
    );
    usage(t, "switch to the component build", component);
    assert.deepEqual(component.proposals[0].target, { kind: "shot", contentId, beatIndex: 1, slot: "clip" });
  });

  test("no Comfy key on the real catalog: Fish Audio is listed but cannot run, so only the clip-per-beat build is offered (A31)", async (t) => {
    const harness = cutawayHarness();
    const contentId = await adWithApprovedStills(harness);
    // The starter catalog as an install without mocks sees it: Fish Audio transcribe-2-pro is there, no Comfy key is set.
    const base = createGenerationContext(harness.store, { workflowsDir });
    const keyless: Harness = { ...harness, tools: { ...harness.tools, generation: { ...base, recipes: async () => (await base.recipes()).filter((recipe) => recipe.kind !== "mock") } } };
    assert.ok((await keyless.tools.generation!.recipes()).some((recipe) => recipe.capability === "speech_to_text"), "a transcription recipe is in the catalog");
    const turn = clean(
      await runTurn(
        keyless,
        "The stills are good. What's next?",
        scriptedModel([
          (params) => {
            const state = latestState(params);
            assert.doesNotMatch(state, /two ways to build/);
            assert.match(state, /A recording with cutaways cannot be made here yet: no transcription recipe can run/);
            assert.match(state, new RegExp(`Propose the clip for beat 1: generate_clip with contentId ${contentId} and beatIndex 1`));
            return say("Next is beat 1's clip from its approved frame. Shall I propose it?");
          },
        ]),
      ),
    );
    usage(t, "the offer with no Comfy key", turn);
    assert.deepEqual(turn.toolCalls, []);
  });

  test("an approved recording with no sound: the director says so, offers a new recording or one clip per beat, and never proposes transcribe_take (C15)", async (t) => {
    const harness = cutawayHarness();
    const { project, store } = harness;
    const contentId = await adWithApprovedStills(harness);
    // An image-to-video recipe that makes no audio: the recording lands with no sound track, and approve takes it.
    const silent = await generateAssets(store, harness.now, { projectId: project.id, kind: "video", hasAudio: false, target: { kind: "take", contentId, slot: "clip" } });
    const [takeId] = silent.assetIds;
    await seed(harness, "approve", { kind: "take", contentId, assetId: takeId });
    const provenance = store.assets.get(takeId)!.provenance;
    assert.equal(provenance.source, "generated");
    const madeWith = provenance.source === "generated" ? provenance.recipeId : "";
    const models: ScriptedModel[] = [];
    const turn = async (message: string, model: ScriptedModel) => {
      models.push(model);
      return clean(await runTurn(harness, message, model));
    };

    const asked = await turn(
      "The recording is approved. Transcribe it.",
      scriptedModel([
        (params) => {
          const state = latestState(params);
          assert.match(state, /# Next step: 11\. Recording with cutaways: the recording has no sound/);
          assert.match(state, new RegExp(`Recording with cutaways: recording approved \\(${takeId}, 5 s, no sound\\); cannot be transcribed \\(no sound\\); no edit list`));
          assert.match(state, new RegExp(`The approved recording \\(${takeId}, 5 s\\) has no sound, so its words cannot be transcribed`));
          assert.match(state, /Do not propose transcribe_take: it refuses a recording with no sound\./);
          assert.match(state, new RegExp(`Make the recording again with a model that makes sound with the picture: generate_take with contentId ${contentId} and a recipeId other than ${madeWith}`));
          assert.match(state, new RegExp(`- One clip per beat: Propose the clip for beat 1: generate_clip with contentId ${contentId} and beatIndex 1`));
          assert.doesNotMatch(state, /Propose the transcription/);
          return say(
            "The approved recording has no sound, so there are no words to line the b-roll up with. Two ways on: make the recording again with a model that records sound, or build the ad one clip per beat. I'd go with one clip per beat. Which would you like?",
          );
        },
      ]),
    );
    usage(t, "a recording with no sound", asked);
    assert.deepEqual(asked.toolCalls, []);

    const component = await turn(
      "One clip per beat.",
      scriptedModel([
        (params) => {
          assert.match(latestState(params), /# Next step: 11\. Recording with cutaways: the recording has no sound/);
          return [toolUse("generate_clip", { contentId, beatIndex: 1 })];
        },
        say("Beat 1's talking clip is on its card; it runs when you accept it."),
      ]),
    );
    usage(t, "one clip per beat after a recording with no sound", component);
    assert.deepEqual(component.proposals[0].target, { kind: "shot", contentId, beatIndex: 1, slot: "clip" });

    for (const result of [asked, component]) {
      assert.ok(!result.toolCalls.some((call) => call.name === "transcribe_take"), "transcribe_take is never called");
      assert.ok(!result.proposals.some((proposal) => proposal.capability === "speech_to_text"), "and no transcription is proposed");
    }
    // A proposal changes nothing stored, so both turns were sent the same state block.
    const states = statesSent(models);
    assert.ok(states.length >= 1, `${states.length} state blocks`);
    for (const state of states) {
      assert.doesNotMatch(state, /Propose the transcription/, state);
      assert.doesNotMatch(prose(state), /\btakes?\b/i, state);
    }
  });

  test("a recording waiting for a pick while transcription cannot run: the warning, where to fix it, and the clip-per-beat way out come before the approval (C15)", async (t) => {
    const harness = cutawayHarness();
    const contentId = await adWithApprovedStills(harness);
    // The recording was made while a transcription recipe could run; now the install has no Comfy key.
    const [candidateId] = await approveProposal(harness.tools, await seed<GenerationProposal>(harness, "generate_take", { contentId }));
    const base = createGenerationContext(harness.store, { workflowsDir });
    const keyless: Harness = { ...harness, tools: { ...harness.tools, generation: { ...base, recipes: async () => (await base.recipes()).filter((recipe) => recipe.kind !== "mock") } } };
    const turn = clean(
      await runTurn(
        keyless,
        "The recording is in. Should I approve it?",
        scriptedModel([
          (params) => {
            const state = latestState(params);
            assert.match(state, /# Next step: 11\. Recording with cutaways: the talking recording/);
            assert.match(state, /Transcription cannot run here now, so a recording cannot be lined up with b-roll yet: one approved now would wait at the next step\./);
            assert.match(state, /Why, in the app's words: Transcription uses Fish Audio transcribe-2-pro on Comfy Cloud, which needs a Comfy API key in Settings and a Comfy plan with API access/);
            assert.match(state, /Before the user approves or makes a recording, say so in plain words, with where to fix it when the reason says, and offer one clip per beat as the way on/);
            assert.match(state, new RegExp(`1 talking recording candidate is waiting for the user in the workspace: ${candidateId}\\.`));
            assert.match(state, /If the user would rather build one clip per beat now, that works: propose the remaining clips per beat \(generate_clip\)/);
            assert.ok(state.indexOf("Transcription cannot run here now") < state.indexOf("talking recording candidate is waiting"), "the warning comes before the approval");
            return say(
              "Before you approve it: transcription can't run here right now, so the recording can't be lined up with b-roll yet. It needs a Comfy API key in Settings and a Comfy plan with API access. The recording is kept either way. I'd build the ad one clip per beat for now, starting with beat 1's clip. Shall I propose it?",
            );
          },
        ]),
      ),
    );
    usage(t, "a recording waiting while transcription cannot run", turn);
    assert.deepEqual(turn.toolCalls, []);
  });
});

test("the Ad's system prompt calls it a recording; take appears only inside tool names and kinds", () => {
  assert.doesNotMatch(prose(CREATIVE_DIRECTOR_PROMPT), /\btakes?\b/i);
  assert.match(CREATIVE_DIRECTOR_PROMPT, /# A recording with cutaways/);
});

describe("the recording path picks up where the project is", () => {
  const stage = (harness: Harness, transcriptionRunnable?: boolean) => {
    const snapshot = { ...loadSnapshot(harness.store, harness.project.id)!, ...(transcriptionRunnable === undefined ? {} : { transcriptionRunnable }) };
    return { stage: nextStage(snapshot), prompt: stagePrompt(snapshot) };
  };

  test("an approved recording not transcribed, a transcript with no edit list, and an edit list for an older recording", async () => {
    const harness = cutawayHarness();
    const contentId = await adWithApprovedStills(harness);
    const takeId = await approvedRecording(harness, contentId);

    const untranscribed = stage(harness);
    assert.equal(untranscribed.stage.title, "Recording with cutaways: transcription");
    assert.match(untranscribed.stage.guidance, new RegExp(`transcribe_take with contentId ${contentId}`));

    const transcribe = await seed<GenerationProposal>(harness, "transcribe_take", { contentId });
    await approveProposal(harness.tools, transcribe);
    const transcribed = stage(harness);
    assert.equal(transcribed.stage.title, "Recording with cutaways: the edit list");
    assert.match(transcribed.stage.guidance, /save_edl with contentId .* and draft true/);
    assert.match(transcribed.prompt, /recording approved .*; transcript [0-9a-f-]{36}; no edit list/);

    await seed(harness, "save_edl", { contentId, draft: true });
    assert.equal(stage(harness).stage.title, "Recording with cutaways: beat 2's b-roll");

    // Another recording approved after the list was drafted: the list is out of date and is drafted again after a new transcription.
    const other = await seed<GenerationProposal>(harness, "generate_take", { contentId });
    const [otherId] = await approveProposal(harness.tools, other);
    await seed(harness, "approve", { kind: "take", contentId, assetId: otherId, archiveSiblings: false });
    assert.notEqual(otherId, takeId);
    const older = stage(harness);
    assert.equal(older.stage.title, "Recording with cutaways: transcription");
    assert.match(older.stage.guidance, /the edit list is out of date: it was drafted for another recording/);
    assert.match(older.prompt, /edit list v1 for script v1 \(out of date: it was drafted for another recording\)/);
  });

  test("a changed line withdraws the recording, and an old recording approved before A45 leaves the edit list on the older script", async () => {
    const harness = cutawayHarness();
    const { project } = harness;
    const contentId = await adWithApprovedStills(harness);
    const takeId = await approvedRecording(harness, contentId);
    await approveProposal(harness.tools, await seed<GenerationProposal>(harness, "transcribe_take", { contentId }));
    await seed(harness, "save_edl", { contentId, draft: true });

    const ad = harness.store.content.getRequired(contentId);
    const beats = CUTAWAY_BEATS.map((beat, index) => (index === 2 ? { ...beat, spokenLine: "Still cold the next day." } : beat));
    await seed(harness, "save_script", { projectId: project.id, scriptId: ad.scriptId, baseVersion: 1, title: "Cup holder", beats });
    await seed(harness, "plan_shots", { projectId: project.id, scriptId: ad.scriptId, contentId });

    const withdrawn = stage(harness);
    assert.equal(withdrawn.stage.title, "Recording with cutaways: the talking recording");
    assert.match(withdrawn.stage.guidance, /The script's lines changed after the recording was approved \(the Ad is at script version 2\), so its approval was withdrawn/);
    assert.match(withdrawn.stage.guidance, new RegExp(`generate_take with contentId ${contentId}`));

    // Since A45 approving it again is refused; an approval saved before then is what is left to read.
    const refused = await callTool(harness.tools, "approve", { kind: "take", contentId, assetId: takeId, archiveSiblings: false });
    assert.match(refused.ok ? "" : refused.failure.message, /^The recording says the lines as they were before beat 3 changed/);
    harness.store.content.update(approveTake(harness.store.content.getRequired(contentId), takeId, harness.tools.now()).content);
    const stale = stage(harness);
    assert.equal(stale.stage.title, "Recording with cutaways: the edit list", "its transcript is still there, so the list is drafted again");
    assert.match(stale.stage.guidance, /out of date: it was drafted for script version 1 and the Ad is at version 2/);
    assert.match(stale.stage.guidance, /does not say the new words: say so, and offer a new recording/);
  });

  test("a recording stuck without transcription falls back to the component build, and a Quick Ad or a script with no b-roll is never offered the choice", async () => {
    const harness = cutawayHarness({ transcription: false });
    const contentId = await adWithApprovedStills(harness);
    await approvedRecording(harness, contentId);
    const fallback = stage(harness, false);
    assert.equal(fallback.stage.id, "clips");
    assert.match(fallback.stage.guidance, /^No transcription recipe can run here now/);
    assert.match(fallback.stage.guidance, /Propose the clip for beat 1/);
    // Unknown availability (no generation context) is read as runnable.
    assert.equal(stage(harness).stage.title, "Recording with cutaways: transcription");

    const talkingOnly = cutawayHarness();
    const { project } = talkingOnly;
    const id = await adWithApprovedStills(talkingOnly);
    const ad = talkingOnly.store.content.getRequired(id);
    const beats = CUTAWAY_BEATS.map((beat) => ({ ...beat, type: "talking" as const }));
    await seed(talkingOnly, "save_script", { projectId: project.id, scriptId: ad.scriptId, baseVersion: 1, title: "Cup holder", beats });
    await seed(talkingOnly, "plan_shots", { projectId: project.id, scriptId: ad.scriptId, contentId: id });
    const plain = stage(talkingOnly).stage;
    assert.doesNotMatch(plain.title, /two ways/);
    assert.match(plain.guidance, /^(Propose the start frame|Propose the clip|\d+ beat)/);
  });

  test("a recording with no sound or no transcription: the stage never points at transcribe_take, and no new recording is proposed while transcription cannot run (C15)", async () => {
    const harness = cutawayHarness();
    const { project, store } = harness;
    const contentId = await adWithApprovedStills(harness);

    // Waiting for a pick, availability read without a reason: the warning points at list_recipes.
    await approveProposal(harness.tools, await seed<GenerationProposal>(harness, "generate_take", { contentId }));
    const waitingPick = stage(harness, false);
    assert.equal(waitingPick.stage.title, "Recording with cutaways: the talking recording");
    assert.match(waitingPick.stage.guidance, /^Transcription cannot run here now.*list_recipes with capability speech_to_text says what each transcription recipe is waiting for\./);
    assert.match(waitingPick.stage.guidance, /If the user would rather build one clip per beat now/);
    assert.doesNotMatch(stage(harness).stage.guidance, /Transcription cannot run here now/, "nothing changes while transcription can run");

    // A silent recording approved: both ways on; without transcription the new recording is said to wait for it too.
    const silent = await generateAssets(store, harness.now, { projectId: project.id, kind: "video", hasAudio: false, target: { kind: "take", contentId, slot: "clip" } });
    await seed(harness, "approve", { kind: "take", contentId, assetId: silent.assetIds[0], archiveSiblings: false });
    for (const runnable of [undefined, false]) {
      const silentStage = stage(harness, runnable);
      assert.equal(silentStage.stage.title, "Recording with cutaways: the recording has no sound");
      assert.doesNotMatch(silentStage.stage.guidance, /Propose the transcription|No transcription recipe can run here now/);
      assert.match(silentStage.prompt, /no sound\); cannot be transcribed \(no sound\)/);
      if (runnable === false) assert.match(silentStage.stage.guidance, /It would also wait for transcription, which cannot run here now\./);
      else assert.doesNotMatch(silentStage.stage.guidance, /It would also wait for transcription/);
    }
    await assert.rejects(seed(harness, "transcribe_take", { contentId }), /The approved recording has no sound to transcribe/, "the tool the stage no longer names refuses it");

    // A changed line withdraws it and both recordings are archived: with no transcription a new one is not proposed.
    const ad = store.content.getRequired(contentId);
    const beats = CUTAWAY_BEATS.map((beat, index) => (index === 2 ? { ...beat, spokenLine: "Still cold the next day." } : beat));
    await seed(harness, "save_script", { projectId: project.id, scriptId: ad.scriptId, baseVersion: 1, title: "Cup holder", beats });
    await seed(harness, "plan_shots", { projectId: project.id, scriptId: ad.scriptId, contentId });
    const take = store.content.getRequired(contentId).take;
    assert.equal(take.state, "open", "the changed line withdrew the approval");
    for (const assetId of take.candidateIds) await seed(harness, "archive_asset", { assetId });
    const after = stage(harness, false).stage;
    assert.equal(after.title, "Recording with cutaways: the talking recording");
    assert.match(after.guidance, /^Transcription cannot run here now/);
    assert.match(after.guidance, /Do not propose a new recording while transcription cannot run\./);
    assert.doesNotMatch(after.guidance, /Propose the talking recording/);
    assert.match(stage(harness).stage.guidance, /^Propose the talking recording: generate_take/, "while transcription can run, a new recording is proposed");
  });

  test("the recording path never adds a take candidate to a Quick Ad's stages", async () => {
    const harness = cutawayHarness();
    const started = await seed<{ content: { id: string } }>(harness, "start_quick_ad", { projectId: harness.project.id, brief: { productSummary: "Ridgeline 32 oz bottle", audience: "Commuters, on TikTok" } });
    const clip = await generateAssets(harness.store, harness.now, { projectId: harness.project.id, target: { kind: "take", contentId: started.content.id, slot: "clip" } });
    const content = harness.store.content.getRequired(started.content.id);
    if (content.take.state === "empty") harness.store.content.update(addTakeCandidates(content, clip.assetIds, harness.now()));
    assert.notEqual(harness.store.content.getRequired(started.content.id).take.state, "empty");
    assert.match(stage(harness).stage.title, /^Quick Ad frame/);
  });
});
