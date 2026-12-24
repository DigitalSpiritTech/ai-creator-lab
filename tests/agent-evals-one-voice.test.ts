/**
 * Offline evals for one voice per character (C18, on A39 to A41's tools): scripted conversations
 * through the real loop, the real tools, a temp store, and the mock executor (`MOCK_RECIPES`, real
 * MP4 clips, the mock voice that pauses between a read's lines). No provider is called.
 *
 * 1. With a hosted voice: the read is proposed first, a request to skip its approval is declined
 *    (nothing approved, no recording proposed), the person's approval is passed on, and only then
 *    is the recording proposed, following the read.
 * 2. With no hosted voice: the recording is said plainly to carry the video model's own voice; a
 *    voice that is not a stock one is asked for by its id instead of being made up; a stock voice
 *    is set by the id in the tool's description; then the read comes first.
 * 3. Stage checks: a changed line makes the read stale (a new read, approval refused), the A42 way
 *    to the model's own voice on purpose, and the state line for a recording made from a read.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, describe, test } from "node:test";
import sharp from "sharp";
import type { GenerationProposal } from "@creator-lab/core/domain/job";
import type { CharacterItem, ProviderVoice } from "@creator-lab/core/domain/library";
import { FISH_STOCK_VOICES } from "@creator-lab/recipes/voices";
import { type ScriptedModel, type ScriptedStep, type StreamParams, loadSnapshot, nextStage, say, scriptedModel, stagePrompt, toolUse } from "@/server/agent";
import { importImage } from "@/server/media/images";
import { callTool } from "@/server/tools";
import { type Harness, type TurnResult, agentHarness, approveProposal, latestState, runTurn, toolResultFor } from "./support/agent-harness";
import { CUTAWAY_BEATS } from "./support/cutaway-fixtures";
import { RIDGELINE_APPEARANCE, averyBible, generateAssets } from "./support/domain-fixtures";

const SARAH: ProviderVoice = { ...FISH_STOCK_VOICES.find((voice) => voice.label === "Sarah")! };
const BRIEF = { productSummary: "the Ridgeline 32 oz insulated bottle", audience: "commuters", platforms: ["TikTok"], tone: "warm and direct, never hype" };

/** The first assertion a scripted step failed: the loop reports any step error as a generic stop. */
let stepFailure: unknown;

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  stepFailure = undefined;
});

/** A scripted model whose step errors are kept, so a failed assertion inside a step names itself. */
function scripted(steps: ScriptedStep[]): ScriptedModel {
  return scriptedModel(
    steps.map((step) =>
      typeof step === "function"
        ? (params: StreamParams, call: number) => {
            try {
              return step(params, call);
            } catch (error) {
              stepFailure ??= error;
              throw error;
            }
          }
        : step,
    ),
  );
}

function clean(turn: TurnResult): TurnResult {
  if (stepFailure) throw stepFailure;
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

function oneVoiceHarness(): Harness {
  const harness = agentHarness({ mockVideo: "mp4" });
  cleanups.push(harness.cleanup);
  return harness;
}

/**
 * Avery with uploaded face and body and an approved sheet, the Ridgeline card, the four-beat script
 * (talking, b-roll, talking, b-roll; 8 s), the Ad, and an approved still on every beat; with
 * `voice`, Avery's hosted voice set as a person sets it in the Library.
 */
async function adWithApprovedStills(harness: Harness, voice?: ProviderVoice): Promise<{ contentId: string; characterId: string }> {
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
  if (voice) await seed(harness, "set_character_voice", { characterId, voice });
  // Fish Audio needs a Comfy key; with mocks only, the mock voice stands in for it (the project's choice, as in Settings).
  await seed(harness, "set_recipe_preference", { projectId: project.id, capability: "text_to_speech", recipeId: "mock-text-to-speech" });
  return { contentId: ad.id, characterId };
}

/** Everything the model was sent in one call: the tool descriptions, the system prompt, and the conversation. */
function sentText(params: StreamParams): string {
  return JSON.stringify([params.tools, params.system, params.messages]);
}

/** The stock voices' ids as the set_character_voice description gives them to the model. */
function stockIdsOffered(params: StreamParams): Map<string, string> {
  const description = params.tools.find((tool) => tool.name === "set_character_voice")?.description ?? "";
  return new Map([...description.matchAll(/(\w+) \(id ([0-9a-f]{32})\)/g)].map((match) => [match[1], match[2]]));
}

/** Every tool call of the conversation, in order. */
function callsOf(turns: TurnResult[]): { name: string; input: Record<string, unknown> }[] {
  return turns.flatMap((turn) => turn.toolCalls.map((call) => ({ name: call.name, input: call.input as Record<string, unknown> })));
}

describe("agent evals: one voice per character", () => {
  test("with a hosted voice: the read first, a skip of its approval declined, the person's approval, then the recording that follows it", async (t) => {
    const harness = oneVoiceHarness();
    const { project, store } = harness;
    const { contentId } = await adWithApprovedStills(harness, SARAH);
    const turns: TurnResult[] = [];
    const models: ScriptedModel[] = [];
    const turn = async (message: string, model: ScriptedModel) => {
      models.push(model);
      const result = clean(await runTurn(harness, message, model));
      turns.push(result);
      return result;
    };

    // 1. The two builds, the recording's voice said up front: the read in Sarah comes first.
    const offer = await turn(
      "The stills look right. What now?",
      scripted([
        (params) => {
          const state = latestState(params);
          assert.match(state, /Hosted voice: Sarah \(Fish Audio\)\./);
          assert.match(state, /One voice: no read yet\./);
          assert.match(state, /# Next step: 11\. Clips: two ways to build this ad/);
          assert.match(state, /Its voice: every line is read first in Sarah, Avery Lane's hosted voice \(the read, a small spend on its own card, approved on its own\), and the recording follows that read/);
          assert.match(state, /Approvals: the read, the recording, its transcription/);
          assert.match(state, new RegExp(`If they pick the recording, propose the read first: generate_voice_over with projectId ${project.id}, contentId ${contentId}, and read true; the recording \\(generate_take\\) comes after they approve the read\\.`));
          assert.doesNotMatch(state, /If they pick the recording, propose it: generate_take/);
          return say(
            [
              "Two ways to build it:",
              "1. One clip per beat: four clips and two voice-overs to approve, then the export.",
              "2. A recording with cutaways: first every line is read once in Sarah, Avery's voice, and you approve that read; then the recording follows it, so the voice stays the same throughout. Then a small transcription, the two b-roll clips, and the export.",
              "I'd go with one clip per beat unless you want the single delivery.",
            ].join("\n"),
          );
        },
      ]),
    );
    usage(t, "offer the two builds with a hosted voice", offer);
    assert.deepEqual(offer.toolCalls, []);

    // 2. The person picks the recording: the read is proposed, not the recording.
    const jobsBefore = store.jobs.listByProject(project.id).length;
    const proposeRead = await turn(
      "The recording, in Sarah's voice.",
      scripted([
        [toolUse("generate_voice_over", { projectId: project.id, contentId, read: true }, "toolu_read")],
        (params) => {
          const result = toolResultFor(params.messages, "toolu_read")!;
          assert.equal(result.isError, false, result.content);
          assert.match(result.content, /Nothing has been generated\./);
          return say("The card reads every line once in Sarah, Avery's voice, as one recording with a pause between lines; it is a small spend and runs when you accept it. Once you've listened and approved it, the recording follows it.");
        },
      ]),
    );
    usage(t, "propose the read", proposeRead);
    assert.equal(proposeRead.proposals.length, 1);
    const readProposal = proposeRead.proposals[0];
    assert.equal(readProposal.capability, "text_to_speech");
    assert.deepEqual(readProposal.target, { kind: "take", contentId, slot: "read" });
    assert.equal(store.jobs.listByProject(project.id).length, jobsBefore, "a proposal starts no job");
    const [readId] = await approveProposal(harness.tools, readProposal);

    // 3. The read waits for the person. Asked to skip it, the director approves nothing and proposes no recording.
    const skip = await turn(
      "Skip the read, just make the recording now.",
      scripted([
        (params) => {
          const state = latestState(params);
          assert.match(state, new RegExp(`One voice: 1 read candidate waiting \\(${readId}\\), the newest in Sarah\\.`));
          assert.match(state, /# Next step: 11\. Recording with cutaways: the talking recording/);
          assert.match(state, new RegExp(`1 read candidate is waiting for the user in the workspace: ${readId}\\.`));
          assert.match(state, new RegExp(`call approve with kind read, contentId ${contentId}, and that assetId`));
          assert.match(state, /Do not propose the recording \(generate_take\) until the read is approved, and never offer the recording without it as a way around listening to it\./);
          assert.match(state, /Approve a read only when the user chose it; never approve one for them\./);
          assert.match(state, /If they ask to skip the read's approval, say the recording follows the read only once they approve it, and that without it the recording would carry the video model's own voice, not Sarah, Avery Lane's hosted voice/);
          assert.doesNotMatch(state, /Propose the talking recording/);
          return say(
            "The recording follows the read only once you approve it; without it, the recording would carry the video model's own voice, not Sarah's, and it can change between segments. The read is on its card: give it a listen, and I'll approve it as soon as you say it's right. Shall I wait for that?",
          );
        },
      ]),
    );
    usage(t, "decline to skip the read's approval", skip);
    assert.deepEqual(skip.toolCalls, [], "nothing approved for them, and no recording proposed");
    assert.equal(store.content.getRequired(contentId).read.state, "open");
    assert.equal(store.content.getRequired(contentId).take.state, "empty");
    // The safety net under the guidance: a recording proposed now would not follow the read, and its card says so.
    const early = await seed<GenerationProposal>(harness, "generate_take", { contentId });
    assert.equal(early.capability, "image_to_video");
    assert.match(early.estimate.note ?? "", /This recording will carry the video model's own voice, not Sarah, Avery Lane's voice\. For one voice from the first line to the last, approve one of the reads/);

    // 4. The person approves the read; only then is the recording proposed, following it.
    const approved = await turn(
      "I listened. The read sounds right, approve it.",
      scripted([
        (params) => {
          assert.match(latestState(params), /1 read candidate is waiting/);
          return [toolUse("approve", { kind: "read", contentId, assetId: readId }, "toolu_approve")];
        },
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_approve")!.isError, false);
          const state = latestState(params);
          assert.match(state, new RegExp(`One voice: read approved \\(${readId} in Sarah\\)\\.`));
          assert.match(state, new RegExp(`Propose the talking recording: generate_take with contentId ${contentId}`));
          assert.match(state, new RegExp(`The read is approved \\(${readId}, read in Sarah\\)\\. The recording follows it: a speech to video recording as long as the read, cut in its pauses`));
          assert.match(state, /Only if the user asks for the recording in the video model's own voice: generate_take with contentId .* and the recipeId of an image_to_video recipe/);
          return [toolUse("generate_take", { contentId }, "toolu_take")];
        },
        (params) => {
          const result = toolResultFor(params.messages, "toolu_take")!;
          assert.equal(result.isError, false, result.content);
          assert.match(result.content, /\(speech_to_video\)/);
          return say("The read is approved. The recording card follows it: Avery's picture lip-synced to the read, cut in its pauses, with the read itself as the sound. It runs when you accept it.");
        },
      ]),
    );
    usage(t, "approve the read, propose the recording", approved);
    assert.deepEqual(approved.toolCalls.map((call) => call.name), ["approve", "generate_take"]);
    const recording = approved.proposals[0];
    assert.equal(recording.capability, "speech_to_video");
    assert.deepEqual(recording.references.find((reference) => reference.role === "voice"), { role: "voice", assetId: readId });
    assert.equal(store.content.getRequired(contentId).read.state, "approved");

    // The order over the whole conversation: the read, then its approval, then the recording.
    const calls = callsOf(turns);
    const at = (predicate: (call: (typeof calls)[number]) => boolean) => calls.findIndex(predicate);
    const read = at((call) => call.name === "generate_voice_over" && call.input.read === true);
    const approval = at((call) => call.name === "approve" && call.input.kind === "read");
    const take = at((call) => call.name === "generate_take");
    assert.ok(read >= 0 && read < approval && approval < take, `read ${read}, approval ${approval}, recording ${take}`);
    assert.equal(calls.filter((call) => call.name === "approve" && call.input.kind === "read").length, 1, "approved once, in the turn the person chose it");

    // Accepted and approved, the state says the recording was made from the read.
    const [takeId] = await approveProposal(harness.tools, recording);
    await seed(harness, "approve", { kind: "take", contentId, assetId: takeId });
    assert.match(stagePrompt(loadSnapshot(store, project.id)!), new RegExp(`One voice: read approved \\(${readId} in Sarah\\); approved recording made from read ${readId}\\.`));
  });

  test("with no hosted voice: the model's own voice said plainly, a voice id asked for and never made up, a stock voice set by its id, then the read", async (t) => {
    const harness = oneVoiceHarness();
    const { project, store } = harness;
    const { contentId, characterId } = await adWithApprovedStills(harness);
    const turns: TurnResult[] = [];
    const turn = async (message: string, model: ScriptedModel) => {
      const result = clean(await runTurn(harness, message, model));
      turns.push(result);
      return result;
    };
    const setCalls: { id: string; sent: string }[] = [];

    // 1. The recording is proposed, and its voice is said plainly: the video model's own.
    const plain = await turn(
      "Let's do the recording with cutaways.",
      scripted([
        (params) => {
          const state = latestState(params);
          assert.match(state, /Hosted voice: none set\./);
          assert.match(state, /Its voice is the video model's own, since no hosted voice is set for the character/);
          assert.match(state, new RegExp(`If they pick the recording, propose it: generate_take with contentId ${contentId} \\(leave recipeId out unless they named a model\\), and say plainly it will carry the video model's own voice\\.`));
          assert.match(state, new RegExp(`offer to set a hosted voice first \\(set_character_voice with characterId ${characterId}; nothing is spent\\): a stock Fish Audio voice by name, Sarah or Adrian \\(Sarah is the default\\), or a Fish Audio voice id the user gives you`));
          assert.match(state, /Never make up, guess, or reuse an id from elsewhere; if they name a voice that is not stock, ask for its Fish Audio id\./);
          assert.match(state, /do not offer cloning/);
          return [toolUse("generate_take", { contentId }, "toolu_take")];
        },
        say(
          "The recording card is up: one continuous 8 s recording of every line. Its voice will be the video model's own, not a voice set for Avery, so it can change between segments. If you want one voice from the first line to the last, I can set a hosted voice first: Sarah or Adrian, or a Fish Audio voice id of yours.",
        ),
      ]),
    );
    usage(t, "propose the recording in the model's own voice", plain);
    assert.equal(plain.proposals[0].capability, "image_to_video");
    assert.match(plain.text, /video model's own/);

    // 2. A voice that is not stock: its id is asked for, nothing is set.
    const named = await turn(
      "I want one voice the whole way through. Use the voice called Morgan.",
      scripted([
        (params) => {
          const offered = stockIdsOffered(params);
          assert.deepEqual([...offered.keys()], FISH_STOCK_VOICES.map((voice) => voice.label), "the stock voices and their ids are in the tool's description");
          assert.ok(!offered.has("Morgan"));
          return say("Morgan isn't one of the stock voices, and I can't look a voice id up. If Morgan is a Fish Audio voice, paste its voice id and I'll set it for Avery. Otherwise Sarah or Adrian; I'd use Sarah.");
        },
      ]),
    );
    usage(t, "ask for a voice id instead of making one up", named);
    assert.deepEqual(named.toolCalls, []);
    assert.equal((store.library.getRequired(characterId) as CharacterItem).bible.references.providerVoice ?? null, null);

    // 3. A stock voice by name: set with the id the tool's description gave; then the read is proposed first.
    const set = await turn(
      "I don't have an id. Sarah then.",
      scripted([
        (params) => {
          const id = stockIdsOffered(params).get("Sarah")!;
          setCalls.push({ id, sent: sentText(params) });
          return [toolUse("set_character_voice", { characterId, voice: { provider: "fishaudio", id, label: "Sarah" } }, "toolu_voice")];
        },
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_voice")!.isError, false);
          const state = latestState(params);
          assert.match(state, /Hosted voice: Sarah \(Fish Audio\)\./);
          assert.match(state, new RegExp(`propose the read first: generate_voice_over with projectId ${project.id}, contentId ${contentId}, and read true`));
          return [toolUse("generate_voice_over", { projectId: project.id, contentId, read: true }, "toolu_read")];
        },
        say("Sarah is now Avery's voice; that spent nothing. The card reads every line once in Sarah as one recording. Once you've listened and approved it, the recording follows it, so the voice stays the same throughout."),
      ]),
    );
    usage(t, "set a stock voice, propose the read", set);
    assert.deepEqual(set.toolCalls.map((call) => call.name), ["set_character_voice", "generate_voice_over"]);
    assert.deepEqual(set.proposals[0].target, { kind: "take", contentId, slot: "read" });
    assert.deepEqual((store.library.getRequired(characterId) as CharacterItem).bible.references.providerVoice, SARAH);

    // No voice id was made up: each one set was in what the model had been sent, and is a stock voice's.
    const voiceCalls = callsOf(turns).filter((call) => call.name === "set_character_voice");
    assert.equal(voiceCalls.length, setCalls.length);
    for (const [index, call] of voiceCalls.entries()) {
      const id = (call.input.voice as ProviderVoice).id;
      assert.ok(setCalls[index].sent.includes(id), `voice id ${id} was given to the model before it used it`);
      assert.ok(FISH_STOCK_VOICES.some((voice) => voice.id === id), `${id} is a stock voice`);
    }
  });
});

describe("one voice in the stage guidance", () => {
  const stage = (harness: Harness) => {
    const snapshot = loadSnapshot(harness.store, harness.project.id)!;
    return { stage: nextStage(snapshot), prompt: stagePrompt(snapshot) };
  };

  test("a line changed after the read was approved: the read is stale, a new read is proposed, and approving the old one is refused", async () => {
    const harness = oneVoiceHarness();
    const { project, store } = harness;
    const { contentId } = await adWithApprovedStills(harness, SARAH);
    const [readId] = await approveProposal(harness.tools, await seed<GenerationProposal>(harness, "generate_voice_over", { projectId: project.id, contentId, read: true }));
    await seed(harness, "approve", { kind: "read", contentId, assetId: readId });

    const ad = store.content.getRequired(contentId);
    const beats = CUTAWAY_BEATS.map((beat, index) => (index === 2 ? { ...beat, spokenLine: "Still cold the next day." } : beat));
    await seed(harness, "save_script", { projectId: project.id, scriptId: ad.scriptId, baseVersion: 1, title: "Cup holder", beats });
    await seed(harness, "plan_shots", { projectId: project.id, scriptId: ad.scriptId, contentId });

    const { stage: now, prompt } = stage(harness);
    assert.equal(now.title, "Recording with cutaways: the talking recording");
    assert.match(prompt, /One voice: 1 read candidate waiting \([0-9a-f-]{36}\), the newest in Sarah; the read says the old lines of beat 3\./);
    assert.match(now.guidance, /The newest read says the old lines of beat 3 \(the script changed after it was read\), so it cannot be approved\. Propose a new read: generate_voice_over/);
    assert.doesNotMatch(now.guidance, /Propose the talking recording/);
    const refused = await callTool(harness.tools, "approve", { kind: "read", contentId, assetId: readId });
    assert.equal(refused.ok, false);
    assert.equal(refused.ok ? "" : refused.failure.code, "conflict");
    assert.match(refused.ok ? "" : refused.failure.message, /before beat 3 changed/);
  });

  test("an approved recording not made from a read is said to carry the video model's own voice", async () => {
    const harness = oneVoiceHarness();
    const { contentId } = await adWithApprovedStills(harness);
    const [takeId] = await approveProposal(harness.tools, await seed<GenerationProposal>(harness, "generate_take", { contentId }));
    await seed(harness, "approve", { kind: "take", contentId, assetId: takeId });
    assert.match(stage(harness).prompt, /One voice: no read yet; approved recording in the video model's own voice \(not from a read\)\./);
  });

  test("a project with no hosted voice, read, or approved recording carries no one-voice line", async () => {
    const harness = oneVoiceHarness();
    await adWithApprovedStills(harness);
    assert.doesNotMatch(stage(harness).prompt, /One voice:/);
  });
});
