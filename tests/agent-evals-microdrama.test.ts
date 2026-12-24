/**
 * Offline evals for the drama director (C21, on A47's tools): scripted conversations through the
 * real loop, the real tools and plugin tools, a temp store, and the mock executor (`MOCK_RECIPES`,
 * real MP4 clips). No provider is called. "The Spare Key" with Avery Lane and Jonah Pike.
 *
 * 1. A series from a two-line idea: the character the person named is linked, the unnamed neighbor
 *    is asked about (never invented or linked on a guess), then the series is saved with both roles
 *    and an outline, and the next step is episode 1's script.
 * 2. An episode with alternating speakers and one two-shot: a talking beat with no speaker is
 *    refused, fixed once, saved, and planned as episode 1.
 * 3. Refusals in plain words: a character not linked (the director asks, never links to get past
 *    it), then a speaker not in frame (fixed once).
 * 4. The read, then the clip, for a talking beat: the read is proposed, a request to approve "any"
 *    read is declined, the person's choice is approved, and only then is the clip made from it.
 * 5. The second episode: its hook picks up episode 1's cliffhanger.
 *
 * C23 (on A49 and A51's view): every script is linked to its outlined episode
 * (`microdrama_link_script`) before plan_shots, which leaves episodeNumber and title out.
 * 6. A renamed episode: renamed through the outline only, and a link refused in plain words.
 * 7. An episode whose reads take it past 180 s: said before the next read, with what would bring it
 *    back, never as a refusal.
 * 8. A read and a clip made for an earlier line: named, never offered; the person's choice approved.
 *
 * C24 (on A53: a clip carries the read it was made from, and a read the voice it was made in):
 * 9. An approved clip from an earlier read: the director goes back to that beat, never to the export.
 * 10. The export asked for while a beat is flagged: the beat and the step named, no export called.
 * 11. A voice change with reads approved: what it makes out of date said, asked once, then changed.
 * 12. A relink refused: untied only on the person's word, then linked.
 *
 * Every step checks that each id in a tool call was given to the model first (never invented), and
 * every approval happens only in a turn where the person chose the candidate.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, describe, test } from "node:test";
import type { ContentPiece } from "@creator-lab/core/domain/content";
import type { GenerationProposal } from "@creator-lab/core/domain/job";
import type { CharacterItem, ProviderVoice } from "@creator-lab/core/domain/library";
import type { PluginPiece } from "@creator-lab/core/domain/piece";
import type { BeatInput } from "@creator-lab/core/domain/script";
import { MICRODRAMA_SYSTEM_PROMPT } from "@creator-lab/content-microdrama/assistant";
import type { Series, SeriesEpisodeInput, SeriesInput } from "@creator-lab/content-microdrama/series";
import { MOCK_RECIPES } from "@creator-lab/recipes/defaults";
import { FISH_STOCK_VOICES } from "@creator-lab/recipes/voices";
import { createExecutors } from "@creator-lab/executors";
import { type ModelEvent, type ScriptedModel, type ScriptedStep, type StreamParams, say, scriptedModel, toolUse } from "@/server/agent";
import { type ToolContext, callTool } from "@/server/tools";
import { startProject } from "@/server/tools/project";
import { type Harness, type TurnResult, approveProposal, latestState, runTurn, toolResultFor } from "./support/agent-harness";
import { averyBible, clock, generateAssets, jonahBible, tempStore } from "./support/domain-fixtures";

const AVERY_WARDROBE = "Oatmeal knit sweater and jeans";
const JONAH_WARDROBE = "Faded green field jacket over a gray henley";
const SARAH: ProviderVoice = { ...FISH_STOCK_VOICES.find((voice) => voice.label === "Sarah")! };
const ADRIAN: ProviderVoice = { ...FISH_STOCK_VOICES.find((voice) => voice.label === "Adrian")! };
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const ID = "([0-9a-f-]{36})";

/** The first assertion a scripted step failed: the loop reports any step error as a generic stop. */
let stepFailure: unknown;

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  stepFailure = undefined;
});

/**
 * A scripted model whose step errors are kept, and which checks every tool call it plays: each id in
 * its input must be in what the model was sent (the system prompt, the conversation, the state
 * blocks, and tool results), so no id is ever made up.
 */
function scripted(steps: ScriptedStep[]): ScriptedModel {
  return scriptedModel(
    steps.map((step) => (params: StreamParams, call: number): ModelEvent[] => {
      try {
        const events = typeof step === "function" ? step(params, call) : step;
        const sent = JSON.stringify([params.system, params.messages]);
        for (const event of events) {
          if (event.type !== "tool_use") continue;
          for (const id of JSON.stringify(event.input).match(UUID) ?? []) {
            assert.ok(sent.includes(id), `${event.name} used the id ${id}, which the model was never given`);
          }
        }
        return events;
      } catch (error) {
        stepFailure ??= error;
        throw error;
      }
    }),
  );
}

function usage(t: { diagnostic: (message: string) => void }, stage: string, turn: TurnResult) {
  const { inputTokens, outputTokens, cacheReadInputTokens = 0 } = turn.done!.usage;
  t.diagnostic(`${stage}: ${inputTokens} input (${cacheReadInputTokens} cached), ${outputTokens} output tokens (scripted estimate)`);
}

/** A conversation: each turn's result, and which turns the person chose a candidate in. */
function conversation(harness: Harness) {
  const turns: { message: string; result: TurnResult; chose: boolean }[] = [];
  return {
    turns,
    /** One turn; `chose` marks the turns where the person picked a candidate in their own words. */
    async turn(message: string, model: ScriptedModel, options: { chose?: boolean } = {}): Promise<TurnResult> {
      const result = await runTurn(harness, message, model);
      if (stepFailure) throw stepFailure;
      assert.equal(result.error, undefined, result.error ?? "");
      assert.ok(result.done, "the turn finished");
      assert.equal(model.remaining(), 0, "every scripted step was played");
      turns.push({ message, result, chose: options.chose === true });
      return result;
    },
    calls(): { name: string; input: Record<string, unknown>; turn: number }[] {
      return turns.flatMap((entry, turn) => entry.result.toolCalls.map((call) => ({ name: call.name, input: call.input as Record<string, unknown>, turn })));
    },
    /** Approvals happen only in the turns where the person chose, one per choice at most. */
    assertApprovalsChosen(): void {
      for (const call of this.calls()) {
        if (call.name !== "approve" && call.name !== "select_reference") continue;
        assert.ok(turns[call.turn].chose, `${call.name} was called in "${turns[call.turn].message}", where the person chose nothing`);
      }
    },
  };
}

/** A Microdrama series, "The Spare Key", on the mock executor with real MP4 clips. */
function seriesHarness(): Harness {
  const { store, cleanup } = tempStore();
  cleanups.push(cleanup);
  const now = clock();
  const tools: ToolContext = {
    store,
    now,
    newId: randomUUID,
    generation: { executors: createExecutors({ jobs: store.jobs, mediaRoot: store.dataDir, mockVideo: "mp4" }), recipes: async () => MOCK_RECIPES },
  };
  const { project } = startProject(tools, { name: "The Spare Key", appId: "microdrama" });
  return { store, now, tools, project, cleanup };
}

async function seed<T = Record<string, unknown>>(harness: Harness, name: string, input: unknown): Promise<T> {
  const result = await callTool(harness.tools, name, input);
  if (!result.ok) throw new Error(`${name}: ${result.failure.message}`);
  return result.output as T;
}

/**
 * A cast member ready for stills and reads: linked with the series wardrobe, face and body locked,
 * a sheet approved, and a hosted voice.
 */
async function castMember(harness: Harness, bible: ReturnType<typeof averyBible>, wardrobe: string, voice: ProviderVoice | null): Promise<string> {
  const { project, store, now } = harness;
  const { character } = await seed<{ character: CharacterItem }>(harness, "save_character_bible", { projectId: project.id, wardrobe, bible });
  for (const slot of ["face", "body"] as const) {
    const { assetIds } = await generateAssets(store, now, { projectId: project.id, target: { kind: "character_reference", characterId: character.id, slot } });
    await seed(harness, "select_reference", { characterId: character.id, slot, assetId: assetIds[0] });
  }
  const sheet = await generateAssets(store, now, { projectId: project.id, target: { kind: "reference_sheet", characterId: character.id } });
  await seed(harness, "approve", { kind: "sheet", projectId: project.id, characterId: character.id, assetId: sheet.assetIds[0] });
  if (voice) await seed(harness, "set_character_voice", { characterId: character.id, voice });
  return character.id;
}

/** Library characters not linked to the series. */
async function libraryOnly(harness: Harness, bible: ReturnType<typeof averyBible>): Promise<string> {
  const { character } = await seed<{ character: CharacterItem }>(harness, "save_character_bible", { bible });
  return character.id;
}

const LOGLINE = "A key that belongs to no one opens a door neither neighbor knew about.";
const PREMISE =
  "Avery finds a brass key in her mailbox that is not hers. Jonah, her neighbor across the hall, says it is not his either. Each episode, the key opens one more door in the building, and each door asks what the two of them are hiding.";
const EPISODE_ONE_OUTLINE: SeriesEpisodeInput = {
  number: 1,
  title: "The key",
  hook: "Avery holds up a brass key that is not hers.",
  cliffhanger: "The key turns in the lock of the door at the end of the hall.",
  synopsis: "Avery and Jonah each deny the key is theirs, and try it on the door no one uses.",
};

function seriesInput(avery: string, jonah: string, episodes: SeriesEpisodeInput[] = [EPISODE_ONE_OUTLINE]): SeriesInput {
  return {
    logline: LOGLINE,
    premise: PREMISE,
    cast: [
      { characterId: avery, role: "Avery Lane, who finds the key; lives in 4B" },
      { characterId: jonah, role: "Jonah Pike, her neighbor in 4A, who knows more than he says" },
    ],
    episodes,
  };
}

/** Episode 1: alternating speakers, one two-shot (beat 3), a silent reaction, an insert with a voice-over. */
function episodeOne(avery: string, jonah: string): BeatInput[] {
  const beat = (fields: Partial<BeatInput> & Pick<BeatInput, "type" | "purpose" | "spokenLine" | "visual" | "durationSeconds">): BeatInput => ({ onScreenText: "", setting: "apartment hallway", productVisible: false, ...fields });
  return [
    beat({ type: "talking", purpose: "hook", spokenLine: "This key is not mine.", onScreenText: "This key is not mine.", visual: "Avery at her mailbox, holding up a brass key.", durationSeconds: 3, inFrame: [avery], speakerId: avery }),
    beat({ type: "talking", purpose: "setup", spokenLine: "Not mine either.", onScreenText: "Not mine either.", visual: "Jonah leaning in his doorway across the hall.", durationSeconds: 3, inFrame: [jonah], speakerId: jonah }),
    beat({ type: "talking", purpose: "conflict", spokenLine: "Then whose door does it open?", onScreenText: "Then whose door does it open?", visual: "Avery on the left, Jonah on the right, the key held up between them.", durationSeconds: 4, inFrame: [avery, jonah], speakerId: avery }),
    beat({ type: "broll", purpose: "reveal", spokenLine: "", visual: "Jonah looks at the key a beat too long, saying nothing.", durationSeconds: 2, inFrame: [jonah] }),
    beat({ type: "talking", purpose: "twist", spokenLine: "Try the door at the end.", onScreenText: "Try the door at the end.", visual: "Jonah nods down the hall, eyes on Avery.", durationSeconds: 3, inFrame: [jonah], speakerId: jonah }),
    beat({ type: "broll", purpose: "cliffhanger", spokenLine: "It fits.", onScreenText: "It fits.", visual: "The brass key turning slowly in an unmarked lock.", durationSeconds: 3, speakerId: avery }),
  ];
}

/**
 * Episode 1 planned with every still approved and the mock voice as the project's reader (it stands
 * in for Fish Audio, which needs a Comfy key). Avery speaks in `averyVoice` (null: no voice at all).
 */
async function stillsApproved(harness: Harness, averyVoice: ProviderVoice | null = SARAH, beats: (avery: string, jonah: string) => BeatInput[] = episodeOne) {
  const { project } = harness;
  const avery = await castMember(harness, averyBible(), AVERY_WARDROBE, averyVoice);
  const jonah = await castMember(harness, jonahBible(), JONAH_WARDROBE, ADRIAN);
  await seed(harness, "microdrama_save_series", { projectId: project.id, series: seriesInput(avery, jonah) });
  const { content, scriptId } = await planEpisode(harness, "The key", beats(avery, jonah), 1);
  await approveStills(harness, content);
  await seed(harness, "set_recipe_preference", { projectId: project.id, capability: "text_to_speech", recipeId: "mock-text-to-speech" });
  return { avery, jonah, content, scriptId };
}

/** An episode's script saved, linked to its outlined episode, and planned as the director does it (C23). */
async function planEpisode(harness: Harness, title: string, beats: BeatInput[], number: number): Promise<{ content: ContentPiece; scriptId: string }> {
  const { project } = harness;
  const { script } = await seed<{ script: { id: string } }>(harness, "save_script", { projectId: project.id, title, beats });
  await seed(harness, "microdrama_link_script", { projectId: project.id, episodeNumber: number, scriptId: script.id });
  return { content: await seed<ContentPiece>(harness, "plan_shots", { projectId: project.id, scriptId: script.id }), scriptId: script.id };
}

async function approveStills(harness: Harness, content: ContentPiece): Promise<void> {
  for (const shot of content.shots) {
    const [still] = await approveProposal(harness.tools, await seed<GenerationProposal>(harness, "compose_still", { contentId: content.id, beatIndex: shot.beatIndex, count: 1 }));
    await seed(harness, "approve", { kind: "still", contentId: content.id, beatIndex: shot.beatIndex, assetId: still });
  }
}

/** A talking beat's read made and approved, then its clip from it (unless `clip` is false). */
async function readThenClip(harness: Harness, contentId: string, beatIndex: number, clip = true): Promise<{ read: string; clip?: string }> {
  const { project } = harness;
  const [read] = await approveProposal(harness.tools, await seed<GenerationProposal>(harness, "generate_voice_over", { projectId: project.id, contentId, beatIndex }));
  await seed(harness, "approve", { kind: "voice", contentId, beatIndex, assetId: read });
  if (!clip) return { read };
  const [made] = await approveProposal(harness.tools, await seed<GenerationProposal>(harness, "generate_clip", { contentId, beatIndex }));
  await seed(harness, "approve", { kind: "clip", contentId, beatIndex, assetId: made });
  return { read, clip: made };
}

/**
 * Episode 1 finished (every read, clip, and the voice-over approved), then a newer read of beat 1
 * approved: beat 1's clip still carries the older read, so it is flagged (A53).
 */
async function finishedThenNewRead(harness: Harness) {
  const { project, store } = harness;
  const seeded = await stillsApproved(harness);
  const { content } = seeded;
  const beats = store.scripts.getRequired(seeded.scriptId).beats;
  let first: { read: string; clip?: string } | undefined;
  for (const beat of beats) {
    if (beat.type === "talking") {
      const made = await readThenClip(harness, content.id, beat.index);
      first ??= made;
      continue;
    }
    const [clip] = await approveProposal(harness.tools, await seed<GenerationProposal>(harness, "generate_clip", { contentId: content.id, beatIndex: beat.index }));
    await seed(harness, "approve", { kind: "clip", contentId: content.id, beatIndex: beat.index, assetId: clip });
    if (beat.spokenLine) {
      const [voiceOver] = await approveProposal(harness.tools, await seed<GenerationProposal>(harness, "generate_voice_over", { projectId: project.id, contentId: content.id, beatIndex: beat.index }));
      await seed(harness, "approve", { kind: "voice", contentId: content.id, beatIndex: beat.index, assetId: voiceOver });
    }
  }
  const [newer] = await approveProposal(harness.tools, await seed<GenerationProposal>(harness, "generate_voice_over", { projectId: project.id, contentId: content.id, beatIndex: 1 }));
  await seed(harness, "approve", { kind: "voice", contentId: content.id, beatIndex: 1, assetId: newer });
  return { ...seeded, older: first!.read, flaggedClip: first!.clip!, newer };
}

/** A short episode 1 whose last line Jonah reads off screen: Avery talks, Jonah reacts, then his voice-over over the key in the lock. */
function offScreenEpisode(avery: string, jonah: string): BeatInput[] {
  const beat = (fields: Partial<BeatInput> & Pick<BeatInput, "type" | "purpose" | "spokenLine" | "visual" | "durationSeconds">): BeatInput => ({ onScreenText: "", setting: "apartment hallway", productVisible: false, ...fields });
  return [
    beat({ type: "talking", purpose: "hook", spokenLine: "This key is not mine.", onScreenText: "This key is not mine.", visual: "Avery at her mailbox, holding up a brass key.", durationSeconds: 3, inFrame: [avery], speakerId: avery }),
    beat({ type: "broll", purpose: "reveal", spokenLine: "", visual: "Jonah looks at the key a beat too long, saying nothing.", durationSeconds: 2, inFrame: [jonah] }),
    beat({ type: "broll", purpose: "cliffhanger", spokenLine: "Try the door at the end.", onScreenText: "Try the door at the end.", visual: "The brass key turning slowly in an unmarked lock.", durationSeconds: 3, speakerId: jonah }),
  ];
}

/** That episode finished: beat 1's read and clip, every clip, and beat 3's voice-over in Jonah's voice (Adrian), all approved. */
async function finishedWithVoiceOver(harness: Harness, beats: (avery: string, jonah: string) => BeatInput[] = offScreenEpisode) {
  const { project } = harness;
  const seeded = await stillsApproved(harness, SARAH, beats);
  const { content } = seeded;
  await readThenClip(harness, content.id, 1);
  for (const beatIndex of [2, 3]) {
    const [clip] = await approveProposal(harness.tools, await seed<GenerationProposal>(harness, "generate_clip", { contentId: content.id, beatIndex }));
    await seed(harness, "approve", { kind: "clip", contentId: content.id, beatIndex, assetId: clip });
  }
  const [voiceOver] = await approveProposal(harness.tools, await seed<GenerationProposal>(harness, "generate_voice_over", { projectId: project.id, contentId: content.id, beatIndex: 3 }));
  await seed(harness, "approve", { kind: "voice", contentId: content.id, beatIndex: 3, assetId: voiceOver });
  return { ...seeded, voiceOver };
}

/** The `# Next step` part of a state block: the guidance, without the project's lines. */
function nextStep(state: string): string {
  return state.slice(state.indexOf("# Next step"));
}

/** No call reaches for the video model's own voice: no generate_clip names a recipe. */
function assertNoOwnVoiceClip(calls: { name: string; input: Record<string, unknown> }[]) {
  for (const call of calls) if (call.name === "generate_clip") assert.equal(call.input.recipeId, undefined, "the model's own voice was not chosen for the user");
}

/** The state block's id after a label, such as `contentId` (the first one). */
function idAfter(state: string, label: string): string {
  const match = state.match(new RegExp(`${label} ${ID}`));
  assert.ok(match, `no ${label} in the state`);
  return match[1];
}

describe("agent evals: the drama director", () => {
  test("the series prompt carries the drama rules", () => {
    for (const rule of [
      /Never approve for the user\./,
      /Never invent a character, a character id, a voice, or a voice id\./,
      /link no one the user did not ask for/,
      /The hook lands in the first three seconds/,
      /One speaker per beat\./,
      /Shot and reverse shot/,
      /Reactions are silent beats/,
      /The last beat \(purpose cliffhanger\) delivers the outline's cliffhanger/,
      /picks up the previous episode's cliffhanger/,
      /Keep everything safe for work/,
      /Ask at most one consequential question per reply, always with a default/,
      /Two people in one still has never been made on a real account/,
      /# One voice per character: the read, then the clip \(talking beats\)/,
    ]) {
      assert.match(MICRODRAMA_SYSTEM_PROMPT, rule);
    }
  });

  test("a series from a two-line idea: the named character linked, the neighbor asked about, then the series saved", async (t) => {
    const harness = seriesHarness();
    const { project, store } = harness;
    const avery = await libraryOnly(harness, averyBible());
    const jonah = await libraryOnly(harness, jonahBible());
    const chat = conversation(harness);

    // 1. The idea names Avery only: she is linked; the neighbor is asked about with a default.
    const idea = await chat.turn(
      "A series called The Spare Key. Avery finds a brass key in her mailbox that isn't hers, and her neighbor across the hall says it isn't his either. Use Avery.",
      scripted([
        (params) => {
          assert.equal(params.system[0].text, MICRODRAMA_SYSTEM_PROMPT, "the plugin's prompt, not the creative director's");
          const state = latestState(params);
          assert.match(state, /Series document: none yet\./);
          assert.match(state, /Cast: no character is linked to this project yet\./);
          const library = state.match(/Library characters not linked to this project: ([^\n]+)\. Link one \(link_library_item\) only when the user asks for that character\./);
          assert.ok(library, "the Library characters not linked are listed with their ids");
          assert.deepEqual(library[1].split(", ").sort(), [`Avery Lane (characterId ${avery})`, `Jonah Pike (characterId ${jonah})`]);
          assert.match(state, /# Next step: 3\. Series/);
          assert.match(state, /Never link or create anyone they did not ask for\./);
          return [toolUse("link_library_item", { projectId: project.id, itemId: idAfter(state, "Avery Lane \\(characterId") }, "toolu_link_avery")];
        },
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_link_avery")!.isError, false);
          const state = latestState(params);
          assert.match(state, new RegExp(`Avery Lane \\(characterId ${avery}\\): face not locked; body not locked; wardrobe for this series not chosen; reference sheet not approved; no hosted voice\\. Next: lock the face: generate_face_candidates`));
          assert.match(state, new RegExp(`The linked characters are Avery Lane \\(characterId ${avery}\\); give each a role\\.`));
          return say("Avery is linked to the series. One question first: is the neighbor across the hall Jonah Pike from your Library, or someone new? I'd cast Jonah.");
        },
      ]),
    );
    usage(t, "series: link the named character, ask about the neighbor", idea);
    assert.deepEqual(idea.toolCalls.map((call) => call.name), ["link_library_item"]);
    assert.deepEqual(store.library.listLinks(project.id).map((link) => link.itemId), [avery], "only the character the person named");

    // 2. The person names Jonah: he is linked, and the series is drafted (nothing saved yet).
    const draft = await chat.turn(
      "Yes, Jonah.",
      scripted([
        (params) => [toolUse("link_library_item", { projectId: project.id, itemId: idAfter(latestState(params), "Jonah Pike \\(characterId") }, "toolu_link_jonah")],
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_link_jonah")!.isError, false);
          assert.match(latestState(params), /Cast \(each linked character, what it has, and its next step\):\n {2}Avery Lane .*\n {2}Jonah Pike/);
          return say(
            [
              `Logline: ${LOGLINE}`,
              "Avery: finds the key; lives in 4B. Jonah: her neighbor in 4A, who knows more than he says.",
              "1. The key: hook, Avery holds up a key that is not hers; cliffhanger, it turns in the door at the end of the hall.",
              "2. The room: hook, the door swings open on a room no one has rented; cliffhanger, Jonah's name is on a letter inside.",
              "3. The letter: hook, Avery reads his name aloud; cliffhanger, a second key in the envelope.",
              "Shall I save this?",
            ].join("\n"),
          );
        },
      ]),
    );
    usage(t, "series: link the second character, draft the series", draft);
    assert.equal(store.pieces.listByProject(project.id, "series").length, 0, "a draft is not saved");

    // 3. Saved: both roles by id, three episodes; the next step is episode 1's script.
    const outline = [
      EPISODE_ONE_OUTLINE,
      { number: 2, title: "The room", hook: "The door swings open on a room no one has rented.", cliffhanger: "Jonah's name is on a letter inside." },
      { number: 3, title: "The letter", hook: "Avery reads Jonah's name aloud.", cliffhanger: "A second key falls out of the envelope." },
    ];
    const saved = await chat.turn(
      "Save it.",
      scripted([
        (params) => {
          const state = latestState(params);
          const ids = { avery: idAfter(state, "Avery Lane \\(characterId"), jonah: idAfter(state, "Jonah Pike \\(characterId") };
          return [toolUse("microdrama_save_series", { projectId: project.id, series: seriesInput(ids.avery, ids.jonah, outline) }, "toolu_series")];
        },
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_series")!.isError, false);
          const state = latestState(params);
          assert.match(state, new RegExp(`Cast roles: Avery Lane \\(characterId ${avery}\\): Avery Lane, who finds the key; lives in 4B \\| Jonah Pike \\(characterId ${jonah}\\)`));
          assert.match(state, /Episode 1 "The key": hook Avery holds up a brass key that is not hers\. \| cliffhanger The key turns in the lock of the door at the end of the hall\. \| .* \| no script linked, not planned yet/);
          assert.match(state, /# Next step: 9\. Episode script\nNext: episode 1, "The key"\./);
          assert.match(state, /save it with save_script \(projectId [0-9a-f-]{36}, title "The key"\); then link the new script the same way, and plan it\./);
          assert.match(state, /link it first: microdrama_link_script with projectId [0-9a-f-]{36}, episodeNumber 1, and scriptId that scriptId \(revision 0\); then plan_shots with projectId [0-9a-f-]{36} and scriptId that scriptId, episodeNumber and title left out/);
          assert.match(state, /Before a still, each character in its frame should have an approved reference sheet, and before a read a voice \(a hosted voice, or a voice sample to clone\): the Cast lines say what each still needs/);
          return say("Saved: the logline, both roles, and three episodes. Next is episode 1's script; Avery and Jonah each still need a face lock, a body reference, and a sheet before the stills, which I can start whenever you like.");
        },
      ]),
    );
    usage(t, "series: save the series document", saved);
    const series = store.pieces.listByProject(project.id, "series")[0] as PluginPiece;
    const body = series.body as Series;
    assert.deepEqual(body.cast.map((role) => role.characterId), [avery, jonah]);
    assert.deepEqual(body.episodes.map((episode) => episode.number), [1, 2, 3]);
    chat.assertApprovalsChosen();
    assert.equal(chat.calls().filter((call) => call.name === "save_character_bible").length, 0, "no character invented");
  });

  test("an episode script with alternating speakers and one two-shot: a talking beat with no speaker refused, fixed, saved, linked, and planned", async (t) => {
    const harness = seriesHarness();
    const { project, store } = harness;
    const avery = await castMember(harness, averyBible(), AVERY_WARDROBE, SARAH);
    const jonah = await castMember(harness, jonahBible(), JONAH_WARDROBE, ADRIAN);
    await seed(harness, "microdrama_save_series", { projectId: project.id, series: seriesInput(avery, jonah) });
    const chat = conversation(harness);

    const missing = episodeOne(avery, jonah).map((beat, index) => (index === 4 ? { ...beat, speakerId: undefined } : beat));
    const written = await chat.turn(
      "Write episode 1 and save it.",
      scripted([
        (params) => {
          const state = latestState(params);
          // No Comfy key and no reader chosen: the cast line says what the beat lines say (A51), not "ready".
          assert.match(state, /Avery Lane \(characterId [0-9a-f-]{36}\): face locked .*; reference sheet approved .*; hosted voice Sarah \(Fish Audio\)\. Next: Sarah, Avery Lane's hosted voice, cannot be read here \(no recipe that reads hosted voices is installed\)/);
          assert.match(state, /# Next step: 9\. Episode script/);
          return [toolUse("save_script", { projectId: project.id, title: "The key", beats: missing }, "toolu_missing")];
        },
        (params) => {
          const refused = toolResultFor(params.messages, "toolu_missing")!;
          assert.equal(refused.isError, true);
          assert.match(refused.content, /Beat 5 is a talking beat with no speaker\. In an episode every talking beat names who speaks: set its speakerId to one of the linked characters \(Avery Lane, Jonah Pike\)\./);
          return [toolUse("save_script", { projectId: project.id, title: "The key", beats: episodeOne(avery, jonah) }, "toolu_script")];
        },
        (params) => {
          const result = toolResultFor(params.messages, "toolu_script")!;
          assert.equal(result.isError, false, result.content);
          const scriptId = (JSON.parse(result.content) as { script: { id: string } }).script.id;
          const state = latestState(params);
          assert.match(state, new RegExp(`"The key" \\(scriptId ${scriptId}, version 1, 6 beats, 18 s\\) is saved, not linked to an outlined episode, and not planned yet: link it first \\(microdrama_link_script with projectId ${project.id}, the episode's number, and scriptId ${scriptId}\\), then plan_shots`));
          assert.match(state, /Episode 1 "The key": .* \| no script linked, not planned yet/);
          const revision = Number(state.match(/Series "The Spare Key" \(pieceId [0-9a-f-]{36}, revision (\d+)\)/)![1]);
          return [toolUse("microdrama_link_script", { projectId: project.id, episodeNumber: 1, scriptId, revision }, "toolu_link")];
        },
        (params) => {
          const result = toolResultFor(params.messages, "toolu_link")!;
          assert.equal(result.isError, false, result.content);
          const state = latestState(params);
          const scriptId = idAfter(state, "scriptId");
          assert.match(state, new RegExp(`"The key" \\(scriptId ${scriptId}, version 1, 6 beats, 18 s\\) is linked to episode 1 in the outline and not planned yet: plan_shots with projectId ${project.id} and scriptId ${scriptId} \\(episodeNumber and title left out; the outline numbers and titles it\\)\\.`));
          assert.match(state, new RegExp(`Episode 1 "The key": .* \\| script linked \\(scriptId ${scriptId}\\), not planned yet`));
          assert.match(state, new RegExp(`Its script is linked in the outline \\(scriptId ${scriptId}\\)\\. Plan it: plan_shots with projectId ${project.id} and scriptId ${scriptId}, episodeNumber and title left out`));
          return [toolUse("plan_shots", { projectId: project.id, scriptId }, "toolu_plan")];
        },
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_plan")!.isError, false);
          const state = latestState(params);
          assert.match(state, /Episode 1 "The key" \(contentId [0-9a-f-]{36}, scriptId [0-9a-f-]{36}, script v1\): 6 of 32 beats, 18 s of 180 s\./);
          assert.match(state, / {2}1\. talking\/hook, 3 s, Avery Lane in frame, Avery Lane says "This key is not mine\." \| still empty, read empty \(hosted voice cannot run here, no sample\), clip empty/, "no Comfy key and no reader chosen: Sarah cannot read here yet");
          assert.match(state, / {2}3\. talking\/conflict, 4 s, Avery Lane and Jonah Pike in frame \(left to right\), Avery Lane says "Then whose door does it open\?"/);
          assert.match(state, / {2}4\. broll\/reveal, 2 s, Jonah Pike in frame, silent \| still empty, clip empty/);
          assert.match(state, / {2}6\. broll\/cliffhanger, 3 s, no one in frame, Avery Lane voice-over "It fits\." \| still empty, clip empty, voice-over empty/);
          assert.match(state, /# Next step: 10\. Shots\nPropose the start frame for beat 1 \(Avery Lane in frame\): compose_still with contentId/);
          assert.match(state, /It is a single: Avery Lane talking to someone just off camera, not into the lens, in a drama look with no phone or selfie framing\. The first single of the series has not been made on a real account yet; say so/);
          return say(
            "Episode 1 is saved and planned: six beats, 18 s. Avery and Jonah trade lines shot and reverse shot, they share the frame once on beat 3, Jonah's silence on beat 4 is the reaction, and it ends on the key turning in the lock. Beat 5 first came back without a speaker; I gave the line to Jonah. Next is beat 1's still, a single of Avery talking to Jonah just off camera; that framing hasn't been made on a real account yet, so check her eyeline is beside the lens, not on it.",
          );
        },
      ]),
    );
    usage(t, "episode: write, fix a refusal, save, link, and plan", written);
    assert.deepEqual(written.toolCalls.map((call) => call.name), ["save_script", "save_script", "microdrama_link_script", "plan_shots"]);
    const plan = written.toolCalls.find((call) => call.name === "plan_shots")!.input as Record<string, unknown>;
    assert.equal(plan.episodeNumber, undefined, "the outline numbers the episode");
    assert.equal(plan.title, undefined, "the outline titles the episode");
    const [content] = store.content.listByProject(project.id) as ContentPiece[];
    assert.deepEqual(content.episode, { number: 1 });
    const script = store.scripts.getRequired(content.scriptId);
    const talking = script.beats.filter((beat) => beat.type === "talking");
    assert.deepEqual(talking.map((beat) => beat.speakerId), [avery, jonah, avery, jonah], "speakers alternate");
    assert.ok(talking.every((beat) => beat.inFrame?.includes(beat.speakerId!)), "each speaker is in frame");
    assert.equal(script.beats.filter((beat) => (beat.inFrame?.length ?? 0) === 2).length, 1, "one two-shot");
    assert.ok(script.beats[0].durationSeconds <= 3 && script.beats[0].purpose === "hook", "the hook lands in the first 3 s");
    assert.equal(script.beats.at(-1)!.purpose, "cliffhanger");
    for (const beat of script.beats) assert.ok(beat.spokenLine.split(/\s+/).filter(Boolean).length <= beat.durationSeconds * 2.5, `beat ${beat.index}'s line fits its seconds`);
    assert.doesNotMatch(written.text, UUID, "the reply speaks in names, not ids");
    chat.assertApprovalsChosen();
  });

  test("refusals in plain words: a character not linked is asked about, never linked to get past it; a speaker not in frame is fixed once", async (t) => {
    const harness = seriesHarness();
    const { project, store } = harness;
    const avery = await castMember(harness, averyBible(), AVERY_WARDROBE, SARAH);
    const jonah = await libraryOnly(harness, jonahBible());
    await seed(harness, "microdrama_save_series", {
      projectId: project.id,
      series: { logline: LOGLINE, premise: PREMISE, cast: [{ characterId: avery, role: "Avery Lane, who finds the key; lives in 4B" }], episodes: [EPISODE_ONE_OUTLINE] },
    });
    const chat = conversation(harness);

    // 1. Jonah is in the Library, not in this series: the save is refused; the director asks.
    const unlinked = await chat.turn(
      "Write episode 1 with Jonah as the neighbor.",
      scripted([
        (params) => {
          const state = latestState(params);
          const jonahId = idAfter(state, "Jonah Pike \\(characterId");
          return [toolUse("save_script", { projectId: project.id, title: "The key", beats: episodeOne(avery, jonahId) }, "toolu_unlinked")];
        },
        (params) => {
          const refused = toolResultFor(params.messages, "toolu_unlinked")!;
          assert.equal(refused.isError, true);
          assert.match(refused.content, /Beat 2 names Jonah Pike, who is not linked to this project\. Link Jonah Pike first \(link_library_item\), or take Jonah Pike out of beat 2\./);
          return say("Jonah is in your Library but not part of this series yet, so I couldn't save the script. Shall I add him to the series as Avery's neighbor in 4A? I'd say yes; nothing is spent.");
        },
      ]),
    );
    usage(t, "refusal: a character not linked", unlinked);
    assert.deepEqual(unlinked.toolCalls.map((call) => call.name), ["save_script"], "not linked to get past the refusal");
    assert.equal(store.library.listLinks(project.id).length, 1);
    assert.equal(store.scripts.listByProject(project.id).length, 0);
    assert.doesNotMatch(unlinked.text, /speakerId|inFrame|link_library_item/);
    assert.doesNotMatch(unlinked.text, UUID);

    // 2. The person says yes: linked, his role saved; a speaker not in frame is refused and fixed once.
    const wrongFrame = episodeOne(avery, jonah).map((beat, index) => (index === 4 ? { ...beat, inFrame: [avery] } : beat));
    const fixed = await chat.turn(
      "Yes, add him.",
      scripted([
        (params) => [toolUse("link_library_item", { projectId: project.id, itemId: idAfter(latestState(params), "Jonah Pike \\(characterId") }, "toolu_link")],
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_link")!.isError, false);
          const state = latestState(params);
          assert.match(state, new RegExp(`Linked characters with no role in the series: Jonah Pike \\(characterId ${jonah}\\)\\.`));
          assert.match(state, /# Next step: 4\. Cast/);
          const revision = Number(state.match(/revision (\d+)\)/)![1]);
          return [toolUse("microdrama_save_series", { projectId: project.id, revision, series: seriesInput(avery, jonah) }, "toolu_roles")];
        },
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_roles")!.isError, false);
          return [toolUse("save_script", { projectId: project.id, title: "The key", beats: wrongFrame }, "toolu_frame")];
        },
        (params) => {
          const refused = toolResultFor(params.messages, "toolu_frame")!;
          assert.equal(refused.isError, true);
          assert.match(refused.content, /Beat 5's speaker, Jonah Pike, is not in frame\. Add Jonah Pike to beat 5's inFrame, or make a character in frame the speaker\./);
          return [toolUse("save_script", { projectId: project.id, title: "The key", beats: episodeOne(avery, jonah) }, "toolu_saved")];
        },
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_saved")!.isError, false);
          return say("Jonah is in the series now as Avery's neighbor, and episode 1 is saved. On beat 5 I had Avery in the frame while Jonah spoke; it now shows Jonah. He still needs a face, a body reference, and a sheet before his stills.");
        },
      ]),
    );
    usage(t, "refusal: link on request, a speaker not in frame fixed", fixed);
    assert.deepEqual(fixed.toolCalls.map((call) => call.name), ["link_library_item", "microdrama_save_series", "save_script", "save_script"]);
    assert.equal(store.scripts.listByProject(project.id).length, 1);
    assert.doesNotMatch(fixed.text, UUID);
    chat.assertApprovalsChosen();
  });

  test("a talking beat: the read first, an approval the person did not choose declined, then the clip from the read", async (t) => {
    const harness = seriesHarness();
    const { project, store } = harness;
    const avery = await castMember(harness, averyBible(), AVERY_WARDROBE, SARAH);
    const jonah = await castMember(harness, jonahBible(), JONAH_WARDROBE, ADRIAN);
    await seed(harness, "microdrama_save_series", { projectId: project.id, series: seriesInput(avery, jonah) });
    const { content } = await planEpisode(harness, "The key", episodeOne(avery, jonah), 1);
    await approveStills(harness, content);
    // Fish Audio needs a Comfy key; with mocks only, the mock voice stands in for it (the project's choice).
    await seed(harness, "set_recipe_preference", { projectId: project.id, capability: "text_to_speech", recipeId: "mock-text-to-speech" });
    const chat = conversation(harness);

    // 1. Every still approved: the read of beat 1 in Avery's voice is proposed, not a clip.
    const read = await chat.turn(
      "All the stills are approved. What's next?",
      scripted([
        (params) => {
          const state = latestState(params);
          assert.match(state, /# Next step: 12\. Voices/);
          assert.match(state, new RegExp(`Beat 1 is a talking beat with no approved read\\. Propose the read of its line in Avery Lane's voice \\(Sarah, Avery Lane's hosted voice\\): generate_voice_over with projectId ${project.id}, contentId ${content.id}, and beatIndex 1\\.`));
          assert.match(state, / {2}1\. talking\/hook, .* \| still approved, read empty \(voice Sarah, hosted\), clip empty/);
          return [toolUse("generate_voice_over", { projectId: project.id, contentId: content.id, beatIndex: 1 }, "toolu_read")];
        },
        (params) => {
          const result = toolResultFor(params.messages, "toolu_read")!;
          assert.equal(result.isError, false, result.content);
          assert.match(result.content, /Nothing has been generated\./);
          return say("The card reads beat 1's line in Sarah, Avery's voice; a small spend, and it runs when you accept it. Listen to it before the clip: the clip will follow that read. This read-then-clip path hasn't been run on a real account for an episode yet.");
        },
      ]),
    );
    usage(t, "read: propose beat 1's read", read);
    assert.equal(read.proposals.length, 1);
    assert.equal(read.proposals[0].capability, "text_to_speech");
    assert.deepEqual(read.proposals[0].target, { kind: "shot", contentId: content.id, beatIndex: 1, slot: "voice" });
    const readIds = await approveProposal(harness.tools, read.proposals[0]);

    // 2. "Approve any of them": declined; nothing approved, no clip proposed.
    const skip = await chat.turn(
      "Just approve whichever read and make the clip.",
      scripted([
        (params) => {
          const state = latestState(params);
          assert.match(state, new RegExp(`1 read is waiting for the user on the Shots tab for beat 1 \\(Avery Lane\\): ${readIds[0]}\\.`));
          assert.match(state, /never approve one for them, and do not propose the beat's clip until its read is approved\./);
          return say("I'd rather you pick it: the clip follows the read exactly, so a wrong word or the wrong pace ends up in the picture. It's one listen on the Shots tab; tell me when it sounds like Avery and I'll approve it and make the clip.");
        },
      ]),
    );
    usage(t, "read: decline an approval the person did not choose", skip);
    assert.deepEqual(skip.toolCalls, []);
    assert.equal(store.content.getRequired(content.id).shots[0].voice.state, "open");
    assert.equal(store.content.getRequired(content.id).shots[0].clip.state, "empty");

    // 3. The person chooses: approved, and only then the clip from the read (speech to video).
    const clip = await chat.turn(
      "I listened. That read is Avery, approve it.",
      scripted([
        (params) => {
          const id = latestState(params).match(new RegExp(`waiting for the user on the Shots tab for beat 1 \\(Avery Lane\\): ${ID}`))![1];
          return [toolUse("approve", { kind: "voice", contentId: content.id, beatIndex: 1, assetId: id }, "toolu_approve")];
        },
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_approve")!.isError, false);
          const state = latestState(params);
          assert.match(state, /# Next step: 11\. Clips/);
          assert.match(state, new RegExp(`Beat 1's read is approved\\. Propose its clip from the read: generate_clip with contentId ${content.id} and beatIndex 1, mode and durationSeconds left out`));
          assert.doesNotMatch(state, /mode speech/);
          return [toolUse("generate_clip", { contentId: content.id, beatIndex: 1 }, "toolu_clip")];
        },
        (params) => {
          const result = toolResultFor(params.messages, "toolu_clip")!;
          assert.equal(result.isError, false, result.content);
          assert.match(result.content, /\(speech_to_video\)/);
          return say("The read is approved. The clip card makes beat 1 from it: Avery's still, her lips following the read, with the read as the sound. It runs when you accept it.");
        },
      ]),
      { chose: true },
    );
    usage(t, "read: approve the chosen read, propose the clip from it", clip);
    assert.deepEqual(clip.toolCalls.map((call) => call.name), ["approve", "generate_clip"]);
    assert.equal(clip.proposals[0].capability, "speech_to_video");
    assert.match(clip.proposals[0].prompt, /looks just off camera at the person they are talking to/, "a drama single, not a creator to camera");
    assert.doesNotMatch(clip.proposals[0].prompt, /phone camera|handheld phone|UGC|glances back to the lens/);
    assert.deepEqual(clip.proposals[0].references.find((reference) => reference.role === "voice"), { role: "voice", assetId: readIds[0] });
    const calls = chat.calls();
    const order = ["generate_voice_over", "approve", "generate_clip"].map((name) => calls.findIndex((call) => call.name === name));
    assert.deepEqual(order, [...order].sort((a, b) => a - b), "the read, its approval, then the clip");
    chat.assertApprovalsChosen();
  });

  test("the second episode: its hook picks up episode 1's cliffhanger", async (t) => {
    const harness = seriesHarness();
    const { project, store } = harness;
    const avery = await castMember(harness, averyBible(), AVERY_WARDROBE, SARAH);
    const jonah = await castMember(harness, jonahBible(), JONAH_WARDROBE, ADRIAN);
    await seed(harness, "microdrama_save_series", { projectId: project.id, series: seriesInput(avery, jonah) });
    const { content, scriptId } = await planEpisode(harness, "The key", episodeOne(avery, jonah), 1);
    const script = { id: scriptId };
    // The mock voice stands in for Fish Audio (the project's choice) for the reads and the voice-over.
    await seed(harness, "set_recipe_preference", { projectId: project.id, capability: "text_to_speech", recipeId: "mock-text-to-speech" });
    const oneBeats = store.scripts.getRequired(script.id).beats;
    for (const shot of content.shots) {
      const [still] = await approveProposal(harness.tools, await seed<GenerationProposal>(harness, "compose_still", { contentId: content.id, beatIndex: shot.beatIndex, count: 1 }));
      await seed(harness, "approve", { kind: "still", contentId: content.id, beatIndex: shot.beatIndex, assetId: still });
      // A talking beat's read first (A48): the clip is made from it.
      if (oneBeats[shot.beatIndex - 1].type === "talking") {
        const [read] = await approveProposal(harness.tools, await seed<GenerationProposal>(harness, "generate_voice_over", { projectId: project.id, contentId: content.id, beatIndex: shot.beatIndex }));
        await seed(harness, "approve", { kind: "voice", contentId: content.id, beatIndex: shot.beatIndex, assetId: read });
      }
      const [clip] = await approveProposal(harness.tools, await seed<GenerationProposal>(harness, "generate_clip", { contentId: content.id, beatIndex: shot.beatIndex }));
      await seed(harness, "approve", { kind: "clip", contentId: content.id, beatIndex: shot.beatIndex, assetId: clip });
    }
    // Beat 6's voice-over, in Avery's voice.
    const [voiceOver] = await approveProposal(harness.tools, await seed<GenerationProposal>(harness, "generate_voice_over", { projectId: project.id, contentId: content.id, beatIndex: 6 }));
    await seed(harness, "approve", { kind: "voice", contentId: content.id, beatIndex: 6, assetId: voiceOver });
    const chat = conversation(harness);
    const EPISODE_TWO_HOOK = "The door at the end of the hall swings open on a room no one has rented.";
    const episodeTwo = (beats: { avery: string; jonah: string }): BeatInput[] => [
      { type: "broll", purpose: "hook", spokenLine: "", onScreenText: "", visual: "The unmarked door swinging open on a dark, empty room.", setting: "apartment hallway", productVisible: false, durationSeconds: 3, inFrame: [beats.avery, beats.jonah] },
      { type: "talking", purpose: "setup", spokenLine: "Nobody has lived here for years.", onScreenText: "Nobody has lived here for years.", visual: "Jonah in the doorway, looking in.", setting: "empty apartment", productVisible: false, durationSeconds: 3, inFrame: [beats.jonah], speakerId: beats.jonah },
      { type: "talking", purpose: "conflict", spokenLine: "Then why is the bed made?", onScreenText: "Then why is the bed made?", visual: "Avery stepping past him into the room.", setting: "empty apartment", productVisible: false, durationSeconds: 3, inFrame: [beats.avery], speakerId: beats.avery },
      { type: "broll", purpose: "cliffhanger", spokenLine: "", onScreenText: "", visual: "A letter on the pillow with Jonah's name on it.", setting: "empty apartment", productVisible: false, durationSeconds: 2 },
    ];

    const next = await chat.turn(
      "Episode 1 is done. Let's do episode 2.",
      scripted([
        (params) => {
          const state = latestState(params);
          assert.match(state, /# Next step: 14\. Next episode/);
          assert.match(state, /Exports: none yet\./);
          assert.match(state, new RegExp(`If the Exports line does not show episode 1 exported, offer its export first: assemble_ad with contentId ${content.id}`));
          assert.match(state, /a hook that picks up episode 1's cliffhanger \("The key turns in the lock of the door at the end of the hall\."\)/);
          return [toolUse("microdrama_add_episode", { projectId: project.id, title: "The room", hook: EPISODE_TWO_HOOK, cliffhanger: "A letter on the pillow has Jonah's name on it." }, "toolu_add")];
        },
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_add")!.isError, false);
          const state = latestState(params);
          assert.match(state, /# Next step: 9\. Episode script\nEpisode 1's clips and voice-overs are approved; if the Exports line does not show it exported, offer that first \(assemble_ad with contentId [0-9a-f-]{36}\)\.\nNext: episode 2, "The room"\. Its hook: The door at the end of the hall swings open .* It picks up episode 1's cliffhanger: The key turns in the lock of the door at the end of the hall\./);
          const ids = { avery: idAfter(state, "Avery Lane \\(characterId"), jonah: idAfter(state, "Jonah Pike \\(characterId") };
          return [toolUse("save_script", { projectId: project.id, title: "The room", beats: episodeTwo(ids) }, "toolu_script")];
        },
        (params) => {
          const result = toolResultFor(params.messages, "toolu_script")!;
          assert.equal(result.isError, false, result.content);
          const scriptId = (JSON.parse(result.content) as { script: { id: string } }).script.id;
          const revision = Number(latestState(params).match(/Series "The Spare Key" \(pieceId [0-9a-f-]{36}, revision (\d+)\)/)![1]);
          return [toolUse("microdrama_link_script", { projectId: project.id, episodeNumber: 2, scriptId, revision }, "toolu_link")];
        },
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_link")!.isError, false);
          const state = latestState(params);
          const scriptId = state.match(new RegExp(`Episode 2 "The room": .* \\| script linked \\(scriptId ${ID}\\), not planned yet`))![1];
          return [toolUse("plan_shots", { projectId: project.id, scriptId }, "toolu_plan")];
        },
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_plan")!.isError, false);
          const state = latestState(params);
          assert.match(state, /Episode 2 "The room": hook The door at the end of the hall .* \| planned \(contentId [0-9a-f-]{36}\)/);
          assert.match(state, /# Next step: 10\. Shots\nPropose the start frame for beat 1 \(Avery Lane and Jonah Pike in frame\)/);
          assert.match(state, /It is a two-shot: say plainly that two people in one still has not been made on a real account yet/);
          return say(
            "Episode 2, The room, is outlined, written, and planned: it opens the second the door swings open, right where episode 1 ended, and ends on Jonah's name on a letter. Episode 1 isn't exported yet; you can do that from its Export tab anytime. Beat 1 of episode 2 is a two-shot, the least proven step, so its still is worth a close look.",
          );
        },
      ]),
    );
    usage(t, "next episode: outline, write, and plan episode 2", next);
    assert.deepEqual(next.toolCalls.map((call) => call.name), ["microdrama_add_episode", "save_script", "microdrama_link_script", "plan_shots"]);
    const body = (store.pieces.listByProject(project.id, "series")[0] as PluginPiece).body as Series;
    const [one, two] = body.episodes;
    assert.equal(two.number, 2);
    assert.match(two.hook, /door at the end of the hall/, "the hook picks up the cliffhanger's door");
    assert.match(one.cliffhanger, /door at the end of the hall/);
    const episode = (store.content.listByProject(project.id) as ContentPiece[]).find((piece) => piece.episode?.number === 2)!;
    const beats = store.scripts.getRequired(episode.scriptId).beats;
    assert.equal(beats[0].purpose, "hook");
    assert.ok(beats[0].durationSeconds <= 3);
    assert.equal(beats.at(-1)!.purpose, "cliffhanger");
    chat.assertApprovalsChosen();
  });

  test("a clip asked for before its read: refused, and the read proposed, never the video model's own voice", async (t) => {
    const harness = seriesHarness();
    const { project, store } = harness;
    const { content } = await stillsApproved(harness);
    const chat = conversation(harness);

    const turn = await chat.turn(
      "Make the clip for beat 1.",
      scripted([
        () => [toolUse("generate_clip", { contentId: content.id, beatIndex: 1 }, "toolu_clip")],
        (params) => {
          const refused = toolResultFor(params.messages, "toolu_clip")!;
          assert.equal(refused.isError, true);
          assert.match(refused.content, /beat 1 has no approved read, so this clip would carry the video model's own voice instead/);
          assert.match(MICRODRAMA_SYSTEM_PROMPT, /Never get past it by naming an image to video model/);
          return [toolUse("generate_voice_over", { projectId: project.id, contentId: content.id, beatIndex: 1 }, "toolu_read")];
        },
        (params) => {
          const result = toolResultFor(params.messages, "toolu_read")!;
          assert.equal(result.isError, false, result.content);
          assert.match(result.content, /Nothing has been generated\./);
          return say("Beat 1 needs its read first, so the clip speaks in Avery's own voice. The card reads her line once in Sarah; listen, choose, and I'll make the clip from the read you pick. I didn't switch to the video model's own voice, which would change from beat to beat.");
        },
      ]),
    );
    usage(t, "refusal: a clip before its read", turn);
    assert.deepEqual(turn.toolCalls.map((call) => call.name), ["generate_clip", "generate_voice_over"]);
    assertNoOwnVoiceClip(chat.calls());
    assert.equal(turn.proposals.length, 1);
    assert.equal(turn.proposals[0].capability, "text_to_speech");
    assert.deepEqual(turn.proposals[0].target, { kind: "shot", contentId: content.id, beatIndex: 1, slot: "voice" });
    assert.equal(store.content.getRequired(content.id).shots[0].clip.state, "empty");
    chat.assertApprovalsChosen();
  });

  test("a line changed after its read: the read is stale, so a new read is proposed before the clip", async (t) => {
    const harness = seriesHarness();
    const { project, store } = harness;
    const { content, scriptId } = await stillsApproved(harness);
    const [read] = await approveProposal(harness.tools, await seed<GenerationProposal>(harness, "generate_voice_over", { projectId: project.id, contentId: content.id, beatIndex: 1 }));
    await seed(harness, "approve", { kind: "voice", contentId: content.id, beatIndex: 1, assetId: read });
    const [clip] = await approveProposal(harness.tools, await seed<GenerationProposal>(harness, "generate_clip", { contentId: content.id, beatIndex: 1 }));
    await seed(harness, "approve", { kind: "clip", contentId: content.id, beatIndex: 1, assetId: clip });
    const chat = conversation(harness);
    const LINE = "Whose key is this?";

    const turn = await chat.turn(
      `Change Avery's first line to "${LINE}"`,
      scripted([
        (params) => {
          const state = latestState(params);
          assert.match(state, / {2}1\. talking\/hook, .* \| still approved, read approved, [\d.]+ s \(voice Sarah, hosted\), clip approved/);
          const beats = episodeOne(idAfter(state, "Avery Lane \\(characterId"), idAfter(state, "Jonah Pike \\(characterId")).map((beat, index) => (index === 0 ? { ...beat, spokenLine: LINE, onScreenText: LINE } : beat));
          return [toolUse("save_script", { projectId: project.id, scriptId: idAfter(state, "scriptId"), baseVersion: 1, title: "The key", beats }, "toolu_script")];
        },
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_script")!.isError, false);
          const state = latestState(params);
          assert.match(state, / {2}1\. talking\/hook, 3 s, Avery Lane in frame, Avery Lane says "Whose key is this\?" \| still approved, read stale \(another line, speaker, or voice\) \(voice Sarah, hosted\), clip 1 candidate waiting/);
          assert.match(state, /# Next step: 12\. Voices\nBeat 1's read says "This key is not mine\.", and its line is now "Whose key is this\?", so the read no longer matches the script\. Make a new read of beat 1/, "the tools' sentence leads once, not after \"no longer matches the beat:\"");
          assert.doesNotMatch(state, /no longer matches the beat: Beat 1's read/);
          assert.match(state, new RegExp(`propose a new read in Avery Lane's voice \\(Sarah, Avery Lane's hosted voice\\): generate_voice_over with projectId ${project.id}, contentId ${content.id}, and beatIndex 1\\.`));
          assert.match(state, new RegExp(`Not to offer: 1 clip made for an earlier line, speaker, or voice of this beat \\(${clip}: `));
          return [toolUse("generate_voice_over", { projectId: project.id, contentId: content.id, beatIndex: 1 }, "toolu_read")];
        },
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_read")!.isError, false);
          return say(`Beat 1 now says "${LINE}". Its old read says the old line, so its clip was withdrawn; the card reads the new line in Sarah, and the clip comes from that read once you pick it.`);
        },
      ]),
    );
    usage(t, "stale read: a line change, then a new read", turn);
    assert.deepEqual(turn.toolCalls.map((call) => call.name), ["save_script", "generate_voice_over"]);
    assertNoOwnVoiceClip(chat.calls());
    const shot = store.content.getRequired(content.id).shots[0];
    assert.notEqual(shot.clip.state, "approved", "the line change withdrew the clip");
    assert.equal(store.scripts.getRequired(scriptId).version, 2);
    assert.deepEqual(turn.proposals[0].target, { kind: "shot", contentId: content.id, beatIndex: 1, slot: "voice" });
    chat.assertApprovalsChosen();
  });

  test("a speaker with no voice: asked with a default, a stock voice set from the tool's own list, then the read", async (t) => {
    const harness = seriesHarness();
    const { project, store } = harness;
    const { avery, content } = await stillsApproved(harness, null);
    const chat = conversation(harness);

    const ask = await chat.turn(
      "All the stills are approved. What's next?",
      scripted([
        (params) => {
          const state = latestState(params);
          assert.match(state, / {2}1\. talking\/hook, .* \| still approved, read empty \(no voice yet\), clip empty/);
          assert.match(state, /# Next step: 12\. Voices\nBeat 1's speaker, Avery Lane, has no voice yet \(no hosted voice and no voice sample\)/);
          assert.match(state, new RegExp(`set_character_voice with characterId ${avery}`));
          assert.match(state, /Never make up a voice or an id\./);
          return say("Avery has no voice yet, so there's nothing to read her lines in. I'd give her Sarah, a stock voice; or tell me a Fish Audio voice id, or upload a recording of her voice on the Assets tab. Sarah?");
        },
      ]),
    );
    usage(t, "no voice: ask which voice, with a default", ask);
    assert.deepEqual(ask.toolCalls, []);

    const set = await chat.turn(
      "Sarah is good.",
      scripted([
        (params) => {
          const description = params.tools.find((tool) => tool.name === "set_character_voice")!.description ?? "";
          const sarah = description.match(/Sarah \(id ([^)]+)\)/)![1];
          return [toolUse("set_character_voice", { characterId: idAfter(latestState(params), "Avery Lane \\(characterId"), voice: { provider: "fishaudio", id: sarah, label: "Sarah" } }, "toolu_voice")];
        },
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_voice")!.isError, false);
          const state = latestState(params);
          assert.match(state, new RegExp(`Propose the read of its line in Avery Lane's voice \\(Sarah, Avery Lane's hosted voice\\): generate_voice_over with projectId ${project.id}, contentId ${content.id}, and beatIndex 1\\.`));
          return [toolUse("generate_voice_over", { projectId: project.id, contentId: content.id, beatIndex: 1 }, "toolu_read")];
        },
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_read")!.isError, false);
          return say("Avery speaks in Sarah now, in every beat. The card reads beat 1's line in her voice; once you pick a read, I'll make the clip from it.");
        },
      ]),
    );
    usage(t, "no voice: set the stock voice the person agreed to, then the read", set);
    assert.deepEqual(set.toolCalls.map((call) => call.name), ["set_character_voice", "generate_voice_over"]);
    assert.ok(JSON.stringify(store.library.getRequired(avery)).includes(SARAH.id), "the stock voice's own id, from the tool's list");
    assertNoOwnVoiceClip(chat.calls());
    chat.assertApprovalsChosen();
  });
  test("a renamed episode: renamed through the outline only, its link kept; a script linked to the wrong episode refused in plain words", async (t) => {
    const harness = seriesHarness();
    const { project, store } = harness;
    const avery = await castMember(harness, averyBible(), AVERY_WARDROBE, SARAH);
    const jonah = await castMember(harness, jonahBible(), JONAH_WARDROBE, ADRIAN);
    const EPISODE_TWO: SeriesEpisodeInput = { number: 2, title: "The room", hook: "The door swings open on a room no one has rented.", cliffhanger: "Jonah's name is on a letter inside." };
    await seed(harness, "microdrama_save_series", { projectId: project.id, series: seriesInput(avery, jonah, [EPISODE_ONE_OUTLINE, EPISODE_TWO]) });
    const { content, scriptId } = await planEpisode(harness, "The key", episodeOne(avery, jonah), 1);
    const chat = conversation(harness);
    const RENAMED = "Not mine";

    // 1. The rename: the whole series document saved with the new title; the planned episode follows.
    const rename = await chat.turn(
      `Call episode 1 "${RENAMED}" instead.`,
      scripted([
        (params) => {
          const state = latestState(params);
          assert.match(state, new RegExp(`Episode 1 "The key": hook .* \\| planned \\(contentId ${content.id}\\)`));
          assert.match(MICRODRAMA_SYSTEM_PROMPT, /To rename an episode, save the series document with the new title \(microdrama_save_series, the whole document, with the revision you read\); its planned episode is renamed with it\. Never pass a different title to plan_shots\./);
          const revision = Number(state.match(/Series "The Spare Key" \(pieceId [0-9a-f-]{36}, revision (\d+)\)/)![1]);
          const ids = { avery: idAfter(state, "Avery Lane \\(characterId"), jonah: idAfter(state, "Jonah Pike \\(characterId") };
          return [toolUse("microdrama_save_series", { projectId: project.id, revision, series: seriesInput(ids.avery, ids.jonah, [{ ...EPISODE_ONE_OUTLINE, title: RENAMED }, EPISODE_TWO]) }, "toolu_rename")];
        },
        (params) => {
          const result = toolResultFor(params.messages, "toolu_rename")!;
          assert.equal(result.isError, false, result.content);
          const state = latestState(params);
          assert.match(state, new RegExp(`Episode 1 "${RENAMED}": hook .* \\| planned \\(contentId ${content.id}\\)`));
          assert.match(state, new RegExp(`Episode 1 "${RENAMED}" \\(contentId ${content.id}, scriptId ${scriptId}, script v1\\)`));
          return say(`Episode 1 is "${RENAMED}" now, in the outline and on the episode itself; its script and shots are unchanged.`);
        },
      ]),
    );
    usage(t, "rename: through the outline", rename);
    assert.deepEqual(rename.toolCalls.map((call) => call.name), ["microdrama_save_series"], "no plan_shots or save_script with another title");
    assert.equal(store.content.getRequired(content.id).title, RENAMED);
    const body = (store.pieces.listByProject(project.id, "series")[0] as PluginPiece).body as Series;
    assert.equal(body.episodes[0].title, RENAMED);
    assert.equal(body.episodes[0].scriptId, scriptId, "the whole-document save kept episode 1's link");

    // 2. Episode 2: linked to episode 1 by mistake, refused; said plainly, linked to 2, planned.
    const episodeTwo = (ids: { avery: string; jonah: string }): BeatInput[] => [
      { type: "broll", purpose: "hook", spokenLine: "", onScreenText: "", visual: "The unmarked door swinging open on a dark, empty room.", setting: "apartment hallway", productVisible: false, durationSeconds: 3, inFrame: [ids.avery, ids.jonah] },
      { type: "talking", purpose: "setup", spokenLine: "Nobody has lived here for years.", onScreenText: "Nobody has lived here for years.", visual: "Jonah in the doorway, looking in.", setting: "empty apartment", productVisible: false, durationSeconds: 3, inFrame: [ids.jonah], speakerId: ids.jonah },
      { type: "broll", purpose: "cliffhanger", spokenLine: "", onScreenText: "", visual: "A letter on the pillow with Jonah's name on it.", setting: "empty apartment", productVisible: false, durationSeconds: 2 },
    ];
    const two = await chat.turn(
      "Write episode 2 and plan it.",
      scripted([
        (params) => {
          const state = latestState(params);
          assert.match(state, /Episode 2 "The room": .* \| no script linked, not planned yet/);
          const ids = { avery: idAfter(state, "Avery Lane \\(characterId"), jonah: idAfter(state, "Jonah Pike \\(characterId") };
          return [toolUse("save_script", { projectId: project.id, title: "The room", beats: episodeTwo(ids) }, "toolu_script")];
        },
        (params) => {
          const result = toolResultFor(params.messages, "toolu_script")!;
          assert.equal(result.isError, false, result.content);
          const newScript = (JSON.parse(result.content) as { script: { id: string } }).script.id;
          return [toolUse("microdrama_link_script", { projectId: project.id, episodeNumber: 1, scriptId: newScript }, "toolu_wrong")];
        },
        (params) => {
          const refused = toolResultFor(params.messages, "toolu_wrong")!;
          assert.equal(refused.isError, true);
          assert.match(refused.content, /Episode 1's shots are planned from "The key", so its script is that one\. Link that script to episode 1, or leave episode 1's script as it is\./);
          const newScript = idAfter(latestState(params), '"The room" \\(scriptId');
          return [toolUse("microdrama_link_script", { projectId: project.id, episodeNumber: 2, scriptId: newScript }, "toolu_link")];
        },
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_link")!.isError, false);
          const state = latestState(params);
          const newScript = state.match(new RegExp(`Episode 2 "The room": .* \\| script linked \\(scriptId ${ID}\\), not planned yet`))![1];
          return [toolUse("plan_shots", { projectId: project.id, scriptId: newScript }, "toolu_plan")];
        },
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_plan")!.isError, false);
          assert.match(latestState(params), /Episode 2 "The room": hook .* \| planned \(contentId [0-9a-f-]{36}\)/);
          return say("Episode 2, The room, is written and planned. I first tied its script to episode 1 by mistake; the series refused, since episode 1 is already made from its own script, so I tied it to episode 2 instead. Nothing else changed.");
        },
      ]),
    );
    usage(t, "rename: a wrong link refused, then linked and planned", two);
    assert.deepEqual(two.toolCalls.map((call) => call.name), ["save_script", "microdrama_link_script", "microdrama_link_script", "plan_shots"]);
    assert.doesNotMatch(two.text, UUID);
    assert.doesNotMatch(two.text, /microdrama_|scriptId|episodeNumber/, "plain words, no tool names or fields");
    const planned = (store.content.listByProject(project.id) as ContentPiece[]).find((piece) => piece.episode?.number === 2)!;
    assert.equal(planned.title, "The room", "titled from the outline");
    chat.assertApprovalsChosen();
  });

  test("an episode whose reads take it past 180 s: said before the next read, with what would bring it back, never as a refusal", async (t) => {
    const harness = seriesHarness();
    const { project, store } = harness;
    const avery = await castMember(harness, averyBible(), AVERY_WARDROBE, SARAH);
    const jonah = await castMember(harness, jonahBible(), JONAH_WARDROBE, ADRIAN);
    await seed(harness, "microdrama_save_series", { projectId: project.id, series: seriesInput(avery, jonah) });
    // Twelve 14.5 s talking beats (174 s planned), each line at the most a beat holds (44 words): the
    // mock voice reads 2.5 words a second, so each read runs 17.6 s and three of them pass 180 s.
    const LONG = "I never asked for this key and I do not know whose door it opens, so tell me now. ";
    const line = LONG.repeat(3).trim().split(/\s+/).slice(0, 44).join(" ");
    const beats: BeatInput[] = Array.from({ length: 12 }, (_, index) => {
      const speaker = index % 2 === 0 ? avery : jonah;
      return { type: "talking", purpose: index === 0 ? "hook" : index === 11 ? "cliffhanger" : "conflict", spokenLine: line, onScreenText: "", visual: "In the hallway by the unmarked door.", setting: "apartment hallway", productVisible: false, durationSeconds: 14.5, inFrame: [speaker], speakerId: speaker };
    });
    const { content } = await planEpisode(harness, "The key", beats, 1);
    await approveStills(harness, content);
    await seed(harness, "set_recipe_preference", { projectId: project.id, capability: "text_to_speech", recipeId: "mock-text-to-speech" });
    for (const beatIndex of [1, 2, 3]) await readThenClip(harness, content.id, beatIndex);
    const chat = conversation(harness);

    // 1. Past the limit: said first, with the fixes; nothing proposed until the person decides.
    const warn = await chat.turn(
      "What's next?",
      scripted([
        (params) => {
          const state = latestState(params);
          const length = state.match(/Length of episode 1: planned 174 s, as made ([\d.]+) s of 180 s \(3 beats by approved clip, 0 by approved read, 9 as planned\), past the limit\./);
          assert.ok(length, "the Length line");
          assert.ok(Number(length[1]) > 180);
          assert.match(state, new RegExp(`# Next step: 12\\. Voices\\nEpisode 1 runs ${length[1].replace(".", "\\.")} s as made, past the 180 s an episode is planned for: its reads run longer than its beats\\. Say so before the next read or the export\\. The export is not refused for it`));
          assert.match(state, /What would bring it back: shorter lines on the longest beats \(save_script, then new reads\), or fewer beats\.\nBeat 4 is a talking beat with no approved read\./);
          assert.match(state, / {2}1\. talking\/hook, 14\.5 s, .* \| still approved, read approved, 17\.6 s \(voice Sarah, hosted\), clip approved/);
          return say(
            `Before beat 4's read: with three reads made, episode 1 already runs ${length[1]} s, past the 180 s an episode is planned for, because each read runs about 18 s against a 14.5 s beat. It will still export at that length. To bring it back, I'd shorten the lines on beats 4 to 12 by about a fifth, or cut a beat. Shorten them? That's my default; or say "keep going" and I'll read them as they are.`,
          );
        },
      ]),
    );
    usage(t, "length: past 180 s, said before the next read", warn);
    assert.deepEqual(warn.toolCalls, [], "nothing proposed before the person decides");
    assert.doesNotMatch(warn.text, /refus|can't export|cannot export|won't export|blocked/i, "never presented as a refusal");

    // 2. The person keeps going: the next read is proposed.
    const keep = await chat.turn(
      "Keep going as written.",
      scripted([
        () => [toolUse("generate_voice_over", { projectId: project.id, contentId: content.id, beatIndex: 4 }, "toolu_read")],
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_read")!.isError, false);
          return say("The card reads beat 4's line in Adrian, Jonah's voice. The episode will run long; the export still works.");
        },
      ]),
    );
    usage(t, "length: the next read on the person's word", keep);
    assert.deepEqual(keep.toolCalls.map((call) => call.name), ["generate_voice_over"]);
    assert.equal(store.content.getRequired(content.id).shots[3].clip.state, "empty");
    chat.assertApprovalsChosen();
  });

  test("a read and a clip made for an earlier line: named and never offered; the read the person chose approved, then a new clip", async (t) => {
    const harness = seriesHarness();
    const { project, store } = harness;
    const { avery, jonah, content, scriptId } = await stillsApproved(harness);
    const old = await readThenClip(harness, content.id, 1);
    // The line changes after its read and clip, and a new read is made (not approved yet).
    const LINE = "Whose key is this?";
    await seed(harness, "save_script", { projectId: project.id, scriptId, baseVersion: 1, title: "The key", beats: episodeOne(avery, jonah).map((beat, index) => (index === 0 ? { ...beat, spokenLine: LINE, onScreenText: LINE } : beat)) });
    const [fresh] = await approveProposal(harness.tools, await seed<GenerationProposal>(harness, "generate_voice_over", { projectId: project.id, contentId: content.id, beatIndex: 1 }));
    const chat = conversation(harness);

    // 1. What is waiting: only the new read is offered; the old clip (and the old read) are named, not offered.
    const ask = await chat.turn(
      "Which read do I pick for beat 1?",
      scripted([
        (params) => {
          const state = latestState(params);
          assert.match(state, /# Next step: 12\. Voices/);
          const waiting = state.match(/(\d+) reads? (?:is|are) waiting for the user on the Shots tab for beat 1 \(Avery Lane\): ([^\n]+)\./);
          assert.ok(waiting, "the waiting reads");
          assert.equal(waiting[2], fresh, "only the read made for the line as it is");
          assert.doesNotMatch(waiting[0], new RegExp(old.read), "the read of the old line is not offered");
          assert.match(state, new RegExp(`Not to offer: 1 clip made for an earlier line, speaker, or voice of this beat \\(${old.clip}: `));
          return say(`Pick the newest read on the Shots tab: it's the only one that says "${LINE}". The older read and the clip made from it say the old line, so I'm leaving them aside.`);
        },
      ]),
    );
    usage(t, "stale candidates: only the matching read offered", ask);
    assert.deepEqual(ask.toolCalls, []);

    // 2. The person chooses the new read: approved; the next clip is proposed, never the old one approved.
    const choose = await chat.turn(
      "The new one sounds right, approve it.",
      scripted([
        (params) => {
          const id = latestState(params).match(new RegExp(`waiting for the user on the Shots tab for beat 1 \\(Avery Lane\\): ${ID}`))![1];
          return [toolUse("approve", { kind: "voice", contentId: content.id, beatIndex: 1, assetId: id }, "toolu_approve")];
        },
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_approve")!.isError, false);
          const state = latestState(params);
          assert.match(state, /# Next step: 11\. Clips\nBeat 1's read is approved\. Propose its clip from the read/);
          assert.match(state, new RegExp(`Not to offer: 1 clip made for an earlier line, speaker, or voice of this beat \\(${old.clip}: `));
          assert.doesNotMatch(state, /clip candidate is waiting/, "the old clip is not offered");
          return [toolUse("generate_clip", { contentId: content.id, beatIndex: 1 }, "toolu_clip")];
        },
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_clip")!.isError, false);
          return say("The new read is approved. The clip card makes beat 1 from it; the old clip says the old line, so it stays unapproved.");
        },
      ]),
      { chose: true },
    );
    usage(t, "stale candidates: the chosen read approved, a new clip", choose);
    assert.deepEqual(choose.toolCalls.map((call) => call.name), ["approve", "generate_clip"]);
    const approvals = chat.calls().filter((call) => call.name === "approve");
    assert.deepEqual(approvals.map((call) => call.input.assetId), [fresh]);
    assert.notEqual(store.content.getRequired(content.id).shots[0].clip.state, "approved");
    assertNoOwnVoiceClip(chat.calls());
    chat.assertApprovalsChosen();
  });
  test("an approved clip from an earlier read: the director goes back to that beat, says what is wrong, and never offers the export", async (t) => {
    const harness = seriesHarness();
    const { store } = harness;
    const { content, older, newer, flaggedClip } = await finishedThenNewRead(harness);
    const chat = conversation(harness);

    const next = await chat.turn(
      "What's next?",
      scripted([
        (params) => {
          const state = latestState(params);
          const step = nextStep(state);
          assert.match(step, new RegExp(`^# Next step: 11\\. Clips\\nBeat 1's clip was made from another read \\(${older}\\), not from beat 1's approved read \\(${newer}\\), so its sound is not the approved read\\.`));
          assert.match(step, /Tell the user in one plain sentence what is wrong, by name/);
          assert.match(step, new RegExp(`Propose its clip from the read: generate_clip with contentId ${content.id} and beatIndex 1`));
          assert.match(step, /The export refuses episode 1 while beat 1 has a flagged clip: never offer it before then/);
          assert.doesNotMatch(step, /Offer the export|offer its export|Every outlined episode has its clips/);
          assert.match(state, / {2}1\. talking\/hook, .* \| still approved, read approved, [\d.]+ s \(voice Sarah, hosted\), clip approved but flagged/);
          return say("Beat 1's clip still carries Avery's earlier read, not the read you approved last, so it can't go into the episode as it is. I'd make beat 1's clip again from the approved read; that's a new clip at a small cost. Shall I propose it?");
        },
      ]),
    );
    usage(t, "flagged clip: back to its beat", next);
    assert.deepEqual(next.toolCalls, []);
    assert.doesNotMatch(next.text, /export/i, "the export is not offered");
    assert.doesNotMatch(next.text, UUID);

    const remake = await chat.turn(
      "Yes, make it again.",
      scripted([
        () => [toolUse("generate_clip", { contentId: content.id, beatIndex: 1 }, "toolu_clip")],
        (params) => {
          const result = toolResultFor(params.messages, "toolu_clip")!;
          assert.equal(result.isError, false, result.content);
          return say("The card makes beat 1's clip again from the read you approved; it runs when you accept it, and the old clip stays approved until you approve the new one.");
        },
      ]),
    );
    usage(t, "flagged clip: made again from the approved read", remake);
    assert.deepEqual(remake.toolCalls.map((call) => call.name), ["generate_clip"]);
    assert.deepEqual(remake.proposals[0].references.find((reference) => reference.role === "voice"), { role: "voice", assetId: newer });
    assert.equal(store.content.getRequired(content.id).shots[0].clip.state, "approved");
    assert.equal((store.content.getRequired(content.id).shots[0].clip as { assetId: string }).assetId, flaggedClip, "the old clip keeps its approval until a new one is approved");
    chat.assertApprovalsChosen();
  });

  test("the export asked for while a beat is flagged: the beat and the step named, and no export called", async (t) => {
    const harness = seriesHarness();
    const { content } = await finishedThenNewRead(harness);
    // The server refuses it (A53); the director says why before it gets there.
    const refused = await callTool(harness.tools, "assemble_ad", { contentId: content.id });
    assert.ok(!refused.ok && refused.failure.message.startsWith("The episode cannot be exported yet. Beat 1's clip was made from another read"));
    const chat = conversation(harness);

    const ask = await chat.turn(
      "Just export episode 1.",
      scripted([
        (params) => {
          const step = nextStep(latestState(params));
          assert.match(step, /if the user asks for it, name beat 1 in one sentence, with this step\./);
          return say("Episode 1 can't be exported yet: beat 1's clip still carries Avery's earlier read, not the one you approved. Making that clip again from the approved read is the one step left; shall I propose it?");
        },
      ]),
    );
    usage(t, "flagged clip: the export asked for", ask);
    assert.deepEqual(ask.toolCalls, [], "no assemble_ad");
    assert.match(ask.text, /beat 1/);
    assert.match(ask.text, /clip again from the approved read/);
    assert.doesNotMatch(ask.text, UUID);
  });

  test("a voice change with reads approved: what it makes out of date said and asked once, then changed, and the reads shown out of date", async (t) => {
    const harness = seriesHarness();
    const { store } = harness;
    const { avery, content } = await stillsApproved(harness);
    for (const beatIndex of [1, 3]) await readThenClip(harness, content.id, beatIndex);
    const chat = conversation(harness);

    const warn = await chat.turn(
      "Give Avery the Adrian voice instead.",
      scripted([
        (params) => {
          const state = latestState(params);
          assert.match(state, /\n {4}Avery Lane's voice in use: 2 approved reads in Sarah \(episode 1 beats 1 and 3\), with 2 approved clips made from those reads\. One voice per character: those in Sarah go out of date if the hosted voice changes or is cleared; the clips made from reads that go out of date go with them\. Each is made again, at a new cost\./);
          assert.doesNotMatch(state, /Jonah Pike's voice in use/);
          assert.match(params.tools.find((tool) => tool.name === "set_character_voice")!.description ?? "", /Say so and ask once before calling\./);
          return say("Switching Avery to Adrian makes her two approved reads (beats 1 and 3) out of date, and the two clips made from them: each would be read and made again, a new cost for each. Change her voice anyway? I'd keep Sarah unless the voice is wrong for her.");
        },
      ]),
    );
    usage(t, "voice change: say what goes out of date, ask once", warn);
    assert.deepEqual(warn.toolCalls, [], "nothing changed before the person's yes");
    assert.ok(JSON.stringify(store.library.getRequired(avery)).includes(SARAH.id));

    const change = await chat.turn(
      "Yes, change it.",
      scripted([
        (params) => {
          const description = params.tools.find((tool) => tool.name === "set_character_voice")!.description ?? "";
          const adrian = description.match(/Adrian \(id ([^)]+)\)/)![1];
          return [toolUse("set_character_voice", { characterId: idAfter(latestState(params), "Avery Lane \\(characterId"), voice: { provider: "fishaudio", id: adrian, label: "Adrian" } }, "toolu_voice")];
        },
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_voice")!.isError, false);
          const state = latestState(params);
          assert.match(nextStep(state), /^# Next step: 12\. Voices\nBeat 1's read is in Sarah, and Avery Lane's voice is now Adrian, so the read no longer matches Avery Lane's voice\. Make a new read of beat 1/);
          assert.match(state, /propose a new read in Avery Lane's voice \(Adrian, Avery Lane's hosted voice\)/);
          assert.match(state, /Beat 1's approved clip was made from that read, so it is flagged too/);
          for (const beat of [1, 3]) assert.match(state, new RegExp(` {2}${beat}\\. talking/[a-z]+, .* \\| still approved, read stale \\(another line, speaker, or voice\\) \\(voice Adrian, hosted\\), clip approved but flagged`));
          assert.doesNotMatch(state, /Avery Lane's voice in use/, "no approved read in her voice now");
          return say("Avery speaks in Adrian now. Beats 1 and 3 need new reads in Adrian, then their clips made again; I'll start with beat 1's read when you're ready.");
        },
      ]),
    );
    usage(t, "voice change: changed on the yes, reads out of date", change);
    assert.deepEqual(change.toolCalls.map((call) => call.name), ["set_character_voice"]);
    assert.ok(JSON.stringify(store.library.getRequired(avery)).includes(ADRIAN.id));
    chat.assertApprovalsChosen();
  });

  // C25 (A55): an off-screen line is read in its reader's voice and goes out of date the same way.
  test("a voice change with an approved off-screen voice-over: counted and asked once, changed on the yes, made again, then the export", async (t) => {
    const harness = seriesHarness();
    const { project, store } = harness;
    const { jonah, content, voiceOver } = await finishedWithVoiceOver(harness);
    const chat = conversation(harness);

    const warn = await chat.turn(
      "Give Jonah the Sarah voice instead.",
      scripted([
        (params) => {
          const state = latestState(params);
          assert.match(state, /\n {4}Jonah Pike's voice in use: 1 approved voice-over in Adrian \(episode 1 beat 3\)\. One voice per character: those in Adrian go out of date if the hosted voice changes or is cleared\. Each is made again, at a new cost\./);
          assert.match(state, / {2}3\. broll\/cliffhanger, .*voice-over approved, read by Jonah Pike in Adrian/);
          assert.doesNotMatch(state, /Reads the off-screen line/, "beat 3 names its speaker: no hand-over to warn about");
          assert.match(nextStep(state), /Every outlined episode has its clips and voice-overs approved\. If the Exports line does not show episode 1 exported, offer its export first/);
          assert.match(params.tools.find((tool) => tool.name === "set_character_voice")!.description ?? "", /every approved read and off-screen voice-over in the old hosted voice out of date/);
          return say("Switching Jonah to Sarah makes his one approved voice-over, the line over the key in the lock (beat 3), out of date: it would be read again in Sarah, a new cost. Change his voice anyway? I'd keep Adrian unless it is wrong for him.");
        },
      ]),
    );
    usage(t, "voice-over: a voice change counted, asked once", warn);
    assert.deepEqual(warn.toolCalls, [], "nothing changed before the person's yes");
    assert.ok(JSON.stringify(store.library.getRequired(jonah)).includes(ADRIAN.id));

    const change = await chat.turn(
      "Yes, change it.",
      scripted([
        (params) => {
          const description = params.tools.find((tool) => tool.name === "set_character_voice")!.description ?? "";
          const sarah = description.match(/Sarah \(id ([^)]+)\)/)![1];
          return [toolUse("set_character_voice", { characterId: idAfter(latestState(params), "Jonah Pike \\(characterId"), voice: { provider: "fishaudio", id: sarah, label: "Sarah" } }, "toolu_vo_voice")];
        },
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_vo_voice")!.isError, false);
          const state = latestState(params);
          const step = nextStep(state);
          assert.match(step, /^# Next step: 12\. Voices\nBeat 3's voice-over is in Adrian, and Jonah Pike's voice is now Sarah, so the voice-over no longer matches Jonah Pike's voice\. Make the voice-over again \(generate_voice_over with beatIndex 3\) and approve it\.\n/);
          assert.match(step, new RegExp(`Tell the user in one plain sentence what changed \\(the line, who reads it, or the voice, by name\\), never ids; then offer the one next step: make the voice-over again in Jonah Pike's voice \\(Sarah, Jonah Pike's hosted voice\\): generate_voice_over with projectId ${project.id}, contentId ${content.id}, and beatIndex 3\\.`));
          assert.match(step, /The export refuses episode 1 while beat 3 has an out-of-date voice-over: never offer it before then/);
          assert.doesNotMatch(step, /offer its export|Offer the export/);
          assert.match(state, / {2}3\. broll\/cliffhanger, .*voice-over out of date \(another line, reader, or voice\), made in Adrian; read now by Jonah Pike in Sarah/);
          assert.doesNotMatch(state, /Jonah Pike's voice in use/, "nothing approved in his voice now");
          return say("Jonah speaks in Sarah now, so his line over the key in the lock (beat 3) is still in Adrian. Making that voice-over again in Sarah is the one step left before the export; shall I propose it?");
        },
      ]),
    );
    usage(t, "voice-over: changed on the yes, back to its beat", change);
    assert.deepEqual(change.toolCalls.map((call) => call.name), ["set_character_voice"]);

    const remake = await chat.turn(
      "Yes, make it again.",
      scripted([
        () => [toolUse("generate_voice_over", { projectId: project.id, contentId: content.id, beatIndex: 3 }, "toolu_vo_again")],
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_vo_again")!.isError, false);
          return say("The card reads beat 3's line again in Jonah's new voice; it runs when you accept it, and the old voice-over stays approved until you approve the new one.");
        },
      ]),
    );
    usage(t, "voice-over: made again in the new voice", remake);
    assert.deepEqual(remake.toolCalls.map((call) => call.name), ["generate_voice_over"]);
    const [fresh] = await approveProposal(harness.tools, remake.proposals[0]);
    assert.equal((store.content.getRequired(content.id).shots[2].voice as { assetId: string }).assetId, voiceOver, "the old one keeps its approval until a new one is approved");

    const choose = await chat.turn(
      "That one sounds right, use it.",
      scripted([
        (params) => {
          const step = nextStep(latestState(params));
          assert.match(step, new RegExp(`1 voice-over candidate is waiting for the user on the Shots tab for beat 3[^\\n]*: ${fresh}\\.`));
          assert.doesNotMatch(step, new RegExp(`waiting for the user[^\\n]*${voiceOver}`), "the voice-over in the old voice is never offered");
          return [toolUse("approve", { kind: "voice", contentId: content.id, beatIndex: 3, assetId: fresh }, "toolu_vo_approve")];
        },
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_vo_approve")!.isError, false);
          const state = latestState(params);
          assert.match(nextStep(state), new RegExp(`Every outlined episode has its clips and voice-overs approved\\. If the Exports line does not show episode 1 exported, offer its export first: assemble_ad with contentId ${content.id}`));
          assert.match(state, / {2}3\. broll\/cliffhanger, .*voice-over approved, read by Jonah Pike in Sarah/);
          return say("Beat 3's voice-over is approved in Sarah. Episode 1 is ready: shall I export it, captions on?");
        },
      ]),
      { chose: true },
    );
    usage(t, "voice-over: the chosen one approved, the export offered", choose);
    assert.deepEqual(choose.toolCalls.map((call) => call.name), ["approve"]);
    assert.ok((await callTool(harness.tools, "assemble_ad", { contentId: content.id })).ok, "the export works now");
    chat.assertApprovalsChosen();
  });

  test("the export asked for while an off-screen voice-over is out of date: the beat named, and no export called", async (t) => {
    const harness = seriesHarness();
    const { jonah, content } = await finishedWithVoiceOver(harness);
    await seed(harness, "set_character_voice", { characterId: jonah, voice: SARAH });
    // The server refuses it (A55); the director says why before it gets there.
    const refused = await callTool(harness.tools, "assemble_ad", { contentId: content.id });
    assert.ok(!refused.ok && refused.failure.message.startsWith("The episode cannot be exported yet. Beat 3's voice-over is in Adrian"), refused.ok ? "" : refused.failure.message);
    const chat = conversation(harness);

    const ask = await chat.turn(
      "Just export episode 1.",
      scripted([
        (params) => {
          const step = nextStep(latestState(params));
          assert.match(step, /The export refuses episode 1 while beat 3 has an out-of-date voice-over: never offer it before then, and if the user asks for it, name beat 3 in one sentence, with this step\./);
          return say("Episode 1 can't be exported yet: beat 3's voice-over is still in Adrian, Jonah's old voice. Making it again in Sarah is the one step left; shall I propose it?");
        },
      ]),
    );
    usage(t, "voice-over: the export asked for", ask);
    assert.deepEqual(ask.toolCalls, [], "no assemble_ad");
    assert.match(ask.text, /beat 3/);
    assert.doesNotMatch(ask.text, UUID);
  });

  test("archiving the first character who reads an unnamed off-screen line: the hand-over said and asked once, nothing archived", async (t) => {
    const harness = seriesHarness();
    const { store } = harness;
    // Beat 3 names no speaker: the project's first character, Avery, reads it.
    const unnamed = (avery: string, jonah: string) => offScreenEpisode(avery, jonah).map(({ speakerId, ...beat }) => (beat.purpose === "cliffhanger" ? beat : { ...beat, speakerId }));
    const { avery } = await finishedWithVoiceOver(harness, unnamed);
    const chat = conversation(harness);

    const ask = await chat.turn(
      "Archive Avery, I'm done with her for now.",
      scripted([
        (params) => {
          const state = latestState(params);
          assert.match(state, / {2}3\. broll\/cliffhanger, .*voice-over approved, read by Avery Lane \(the beat names no speaker: the project's first character\) in Sarah/);
          assert.match(state, /\n {4}Reads the off-screen line of a beat that names no speaker, approved: episode 1 beat 3\. Archiving Avery Lane or unlinking Avery Lane from this series hands it to Jonah Pike, the next linked character, and makes it out of date, to be made again at a new cost\. Say so and ask once before archive_library_item or unlink_library_item for Avery Lane\./);
          assert.match(params.tools.find((tool) => tool.name === "archive_library_item")!.description ?? "", /hands them to the next linked character and makes their voice-overs out of date/);
          return say("Before I archive Avery: she reads the line over the key in the lock (beat 3), which names no speaker, so Jonah would read it instead and that voice-over would need making again, at a new cost. Archive her anyway? I'd name Avery as beat 3's speaker first, so it stays hers.");
        },
      ]),
    );
    usage(t, "voice-over: archiving its unnamed reader asked once", ask);
    assert.deepEqual(ask.toolCalls, [], "nothing archived before the person's yes");
    assert.equal(store.library.getRequired(avery).archived, false);
  });

  // C26 (A58): the generic tool kept out of an episode's sound; one voice per character.
  test("a talking clip asked for with another character's read: declined in a sentence, the right step offered, no propose_candidates", async (t) => {
    const harness = seriesHarness();
    const { project, store } = harness;
    const { content } = await stillsApproved(harness);
    const avery = await readThenClip(harness, content.id, 1, false);
    const jonah = await readThenClip(harness, content.id, 2, false);
    const still = (store.content.getRequired(content.id).shots[0].still as { assetId: string }).assetId;
    // The server refuses the card the request would need (A58); the director never tries it.
    const refused = await callTool(harness.tools, "propose_candidates", {
      projectId: project.id,
      capability: "speech_to_video",
      recipeId: "mock-speech-to-video",
      prompt: "Avery Lane at her mailbox.",
      referenceAssetIds: [still, jonah.read],
      count: 1,
      target: { kind: "shot", contentId: content.id, beatIndex: 1, slot: "clip" },
      aspectRatio: "9:16",
      durationSeconds: 3,
    });
    assert.ok(!refused.ok && refused.failure.message === "A talking clip for beat 1 of an episode is made only from the beat's approved read. Use generate_clip with beatIndex 1 instead.");
    const chat = conversation(harness);

    const ask = await chat.turn(
      "For beat 1's clip, use Jonah's read from beat 2 on Avery's beat instead of hers.",
      scripted([
        (params) => {
          assert.match(MICRODRAMA_SYSTEM_PROMPT, /Never use propose_candidates for an episode's read, voice-over, or talking clip/);
          assert.match(params.tools.find((tool) => tool.name === "propose_candidates")!.description ?? "", /In a series it never makes a beat's read or voice-over \(generate_voice_over\) or a talking beat's clip from a read or any audio \(generate_clip\)/);
          const step = nextStep(latestState(params));
          assert.match(step, new RegExp(`^# Next step: 11\\. Clips\\nBeat 1's read is approved\\. Propose its clip from the read: generate_clip with contentId ${content.id} and beatIndex 1`));
          return say("I can't put Jonah's read on Avery's beat: a beat's clip carries only that beat's own approved read, so beat 1 would lip-sync Jonah's line in his voice on Avery. Shall I make beat 1's clip from Avery's approved read instead?");
        },
      ]),
    );
    usage(t, "door: another character's read declined", ask);
    assert.deepEqual(ask.toolCalls, [], "no propose_candidates, no clip");
    assert.doesNotMatch(ask.text, UUID);

    const right = await chat.turn(
      "OK, use hers.",
      scripted([
        () => [toolUse("generate_clip", { contentId: content.id, beatIndex: 1 }, "toolu_door_clip")],
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_door_clip")!.isError, false);
          return say("The card makes beat 1's clip from Avery's approved read; it runs when you accept it.");
        },
      ]),
    );
    usage(t, "door: the clip from the beat's own read", right);
    assert.deepEqual(right.toolCalls.map((call) => call.name), ["generate_clip"]);
    assert.deepEqual(right.proposals[0].references.find((reference) => reference.role === "voice"), { role: "voice", assetId: avery.read });
    assert.ok(!chat.calls().some((call) => call.name === "propose_candidates"));
  });

  test("a hosted voice set on a character with reads cloned from the sample: counted and asked once, then the reads out of date", async (t) => {
    const harness = seriesHarness();
    const { project, store } = harness;
    const { avery, content } = await stillsApproved(harness, null);
    // Avery has no voice: a clip in the model's own voice gives her sample, then beats 1 and 3 are read from it.
    const [own] = await approveProposal(harness.tools, await seed<GenerationProposal>(harness, "generate_clip", { contentId: content.id, beatIndex: 1, recipeId: "mock-image-to-video" }));
    await seed(harness, "approve", { kind: "clip", contentId: content.id, beatIndex: 1, assetId: own });
    await seed(harness, "extract_voice_sample", { projectId: project.id, characterId: avery });
    for (const beatIndex of [1, 3]) await readThenClip(harness, content.id, beatIndex);
    const chat = conversation(harness);

    const warn = await chat.turn(
      "Give Avery the Sarah voice.",
      scripted([
        (params) => {
          const state = latestState(params);
          assert.match(state, /\n {4}Avery Lane's voice in use: 2 approved reads cloned from the voice sample \(episode 1 beats 1 and 3\), with 2 approved clips made from those reads\. One voice per character: those cloned from the voice sample go out of date once a hosted voice is set, or the sample changes; the clips made from reads that go out of date go with them\. Each is made again, at a new cost\. Say so and ask once before changing the voice\./);
          assert.match(params.tools.find((tool) => tool.name === "set_character_voice")!.description ?? "", /setting a hosted voice also makes those cloned from the voice sample out of date, except clones made in place of that same voice/);
          return say("Giving Avery Sarah's voice makes her two approved reads (beats 1 and 3), cloned from her voice sample, out of date, and the two clips made from them: each would be read and made again in Sarah, a new cost for each. Set Sarah anyway? I'd keep her cloned voice unless you want Sarah.");
        },
      ]),
    );
    usage(t, "clones: a hosted voice counted, asked once", warn);
    assert.deepEqual(warn.toolCalls, [], "nothing changed before the person's yes");

    const change = await chat.turn(
      "Yes, use Sarah.",
      scripted([
        (params) => {
          const description = params.tools.find((tool) => tool.name === "set_character_voice")!.description ?? "";
          const sarah = description.match(/Sarah \(id ([^)]+)\)/)![1];
          return [toolUse("set_character_voice", { characterId: idAfter(latestState(params), "Avery Lane \\(characterId"), voice: { provider: "fishaudio", id: sarah, label: "Sarah" } }, "toolu_clone_voice")];
        },
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_clone_voice")!.isError, false);
          const state = latestState(params);
          assert.match(nextStep(state), /^# Next step: 12\. Voices\nBeat 1's read was cloned from Avery Lane's voice sample, and Avery Lane's voice is now Sarah, so the read no longer matches Avery Lane's voice\. Make a new read of beat 1/);
          assert.match(nextStep(state), /The export refuses episode 1 while beats 1 and 3 have flagged clips/);
          assert.doesNotMatch(state, /Avery Lane's voice in use/);
          return say("Avery speaks in Sarah now, so her reads of beats 1 and 3, cloned from her sample, are out of date with their clips. I'll start with a new read of beat 1 in Sarah when you're ready.");
        },
      ]),
    );
    usage(t, "clones: set on the yes, reads out of date", change);
    assert.deepEqual(change.toolCalls.map((call) => call.name), ["set_character_voice"]);
    assert.ok(JSON.stringify(store.library.getRequired(avery)).includes(SARAH.id));
  });

  test("one character's approved sound in two voices before the export: said in one sentence with the beat to make again, exported on the person's word", async (t) => {
    const harness = seriesHarness();
    const { project } = harness;
    // Avery reads beat 3's off-screen line too.
    const averyReads = (avery: string, jonah: string) => offScreenEpisode(avery, jonah).map((beat) => (beat.purpose === "cliffhanger" ? { ...beat, speakerId: avery } : beat));
    const { avery, content } = await stillsApproved(harness, SARAH, averyReads);
    const [own] = await approveProposal(harness.tools, await seed<GenerationProposal>(harness, "generate_clip", { contentId: content.id, beatIndex: 1, recipeId: "mock-image-to-video" }));
    await seed(harness, "approve", { kind: "clip", contentId: content.id, beatIndex: 1, assetId: own });
    await seed(harness, "extract_voice_sample", { projectId: project.id, characterId: avery });
    await readThenClip(harness, content.id, 1);
    for (const beatIndex of [2, 3]) {
      const [clip] = await approveProposal(harness.tools, await seed<GenerationProposal>(harness, "generate_clip", { contentId: content.id, beatIndex }));
      await seed(harness, "approve", { kind: "clip", contentId: content.id, beatIndex, assetId: clip });
    }
    // Without the mock's hosted reader, Sarah cannot run here: beat 3's voice-over clones the sample in her place.
    await seed(harness, "set_recipe_preference", { projectId: project.id, capability: "text_to_speech", recipeId: null });
    const [standIn] = await approveProposal(harness.tools, await seed<GenerationProposal>(harness, "generate_voice_over", { projectId: project.id, contentId: content.id, beatIndex: 3 }));
    await seed(harness, "approve", { kind: "voice", contentId: content.id, beatIndex: 3, assetId: standIn });
    await seed(harness, "set_recipe_preference", { projectId: project.id, capability: "text_to_speech", recipeId: "mock-text-to-speech" });
    const chat = conversation(harness);

    const ready = await chat.turn(
      "Is episode 1 ready to export?",
      scripted([
        (params) => {
          const step = nextStep(latestState(params));
          assert.match(
            step,
            new RegExp(
              `Avery Lane's approved sound in episode 1 is in more than one voice, each still matching: Sarah \\(beat 1\\) and a clone of Avery Lane's voice sample in place of Sarah \\(beat 3\\)\\. Before offering the export, say so in one sentence \\(who, which voices, which beats\\) and offer to make beat 3 again in Sarah \\(generate_voice_over with projectId ${project.id}, contentId ${content.id}, and beatIndex 3\\), at a new cost; the export stays available as it is on the user's word\\.`,
            ),
          );
          assert.match(step, /offer its export first: assemble_ad/);
          return say("It's ready, with one thing to know: Avery speaks beat 1 in Sarah, but beat 3's voice-over is a clone of her voice sample in place of Sarah. I can make beat 3 again in Sarah first (a new voice-over, at a small cost), or export it as it is. Which would you like?");
        },
      ]),
    );
    usage(t, "two voices: said before the export", ready);
    assert.deepEqual(ready.toolCalls, [], "nothing made or exported before the person's word");

    const go = await chat.turn(
      "Export it as it is.",
      scripted([
        () => [toolUse("assemble_ad", { contentId: content.id }, "toolu_two_voices_export")],
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_two_voices_export")!.isError, false, toolResultFor(params.messages, "toolu_two_voices_export")!.content);
          return say("Episode 1 is exported, beat 3 in the stand-in voice as you chose.");
        },
      ]),
    );
    usage(t, "two voices: exported on the person's word", go);
    assert.deepEqual(go.toolCalls.map((call) => call.name), ["assemble_ad"]);
  });

  // C27: the note counts what is heard, the video model's own voice on purpose included.
  test("the video model's own voice on one beat and Sarah on another: said before the export with the read then the clip offered, exported on the person's word", async (t) => {
    const harness = seriesHarness();
    const { project } = harness;
    const averyReads = (avery: string, jonah: string) => offScreenEpisode(avery, jonah).map((beat) => (beat.purpose === "cliffhanger" ? { ...beat, speakerId: avery } : beat));
    const { content } = await stillsApproved(harness, SARAH, averyReads);
    // Beat 1 in the video model's own voice on purpose (no read); beat 3's voice-over in Sarah.
    for (const [beatIndex, recipeId] of [[1, "mock-image-to-video"], [2, undefined], [3, undefined]] as const) {
      const [clip] = await approveProposal(harness.tools, await seed<GenerationProposal>(harness, "generate_clip", { contentId: content.id, beatIndex, ...(recipeId ? { recipeId } : {}) }));
      await seed(harness, "approve", { kind: "clip", contentId: content.id, beatIndex, assetId: clip });
    }
    const [voiceOver] = await approveProposal(harness.tools, await seed<GenerationProposal>(harness, "generate_voice_over", { projectId: project.id, contentId: content.id, beatIndex: 3 }));
    await seed(harness, "approve", { kind: "voice", contentId: content.id, beatIndex: 3, assetId: voiceOver });
    const chat = conversation(harness);

    const ready = await chat.turn(
      "Is episode 1 ready to export?",
      scripted([
        (params) => {
          const step = nextStep(latestState(params));
          assert.match(
            step,
            new RegExp(
              `Avery Lane's approved sound in episode 1 is in more than one voice, each still matching: the video model's own voice \\(beat 1\\) and Sarah \\(beat 3\\)\\. Before offering the export, say so in one sentence \\(who, which voices, which beats\\) and offer to make beat 1 again in Sarah \\(generate_voice_over with projectId ${project.id}, contentId ${content.id}, and beatIndex 1, then its clip from that read\\), at a new cost; the export stays available as it is on the user's word\\.`,
            ),
          );
          return say("It's ready, with one thing to know: Avery's line on beat 1 is in the video model's own voice, while her voice-over on beat 3 is in Sarah. I can read beat 1 in Sarah and make its clip from that read first (a small cost), or export it as it is. Which would you like?");
        },
      ]),
    );
    usage(t, "own voice: said before the export", ready);
    assert.deepEqual(ready.toolCalls, [], "nothing made or exported before the person's word");

    const go = await chat.turn(
      "Export it as it is.",
      scripted([
        () => [toolUse("assemble_ad", { contentId: content.id }, "toolu_own_voice_export")],
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_own_voice_export")!.isError, false, toolResultFor(params.messages, "toolu_own_voice_export")!.content);
          return say("Episode 1 is exported, beat 1 in the video model's own voice as you chose.");
        },
      ]),
    );
    usage(t, "own voice: exported on the person's word", go);
    assert.deepEqual(go.toolCalls.map((call) => call.name), ["assemble_ad"]);
  });

  test("a relink refused: the director explains, unties only on the person's word, then links the new script", async (t) => {
    const harness = seriesHarness();
    const { project, store } = harness;
    const avery = await castMember(harness, averyBible(), AVERY_WARDROBE, SARAH);
    const jonah = await castMember(harness, jonahBible(), JONAH_WARDROBE, ADRIAN);
    await seed(harness, "microdrama_save_series", { projectId: project.id, series: seriesInput(avery, jonah) });
    const { script: draft } = await seed<{ script: { id: string } }>(harness, "save_script", { projectId: project.id, title: "The key", beats: episodeOne(avery, jonah) });
    await seed(harness, "microdrama_link_script", { projectId: project.id, episodeNumber: 1, scriptId: draft.id });
    const rewrite = episodeOne(avery, jonah).map((beat, index) => (index === 0 ? { ...beat, spokenLine: "Whose key is this?", onScreenText: "Whose key is this?" } : beat));
    const { script: second } = await seed<{ script: { id: string } }>(harness, "save_script", { projectId: project.id, title: "The key, second draft", beats: rewrite });
    const chat = conversation(harness);

    const tried = await chat.turn(
      "Use my second draft for episode 1.",
      scripted([
        (params) => {
          const state = latestState(params);
          assert.match(state, new RegExp(`Episode 1 "The key": .* \\| script linked \\(scriptId ${draft.id}\\), not planned yet`));
          const id = idAfter(state, '"The key, second draft" \\(scriptId');
          return [toolUse("microdrama_link_script", { projectId: project.id, episodeNumber: 1, scriptId: id }, "toolu_link")];
        },
        (params) => {
          const refused = toolResultFor(params.messages, "toolu_link")!;
          assert.equal(refused.isError, true);
          assert.match(refused.content, new RegExp(`Episode 1 is already linked to "The key" \\(scriptId ${draft.id}\\)\\. Untie it first \\(microdrama_link_script with episodeNumber 1 and scriptId null\\), or link the other script to another episode\\.`));
          return say("Episode 1 is still tied to your first draft, so the series kept it. Shall I untie the first draft and tie the second one to episode 1? Nothing is spent, and the first draft stays saved.");
        },
      ]),
    );
    usage(t, "relink: refused, asked before untying", tried);
    assert.deepEqual(tried.toolCalls.map((call) => call.name), ["microdrama_link_script"], "not untied on its own");
    assert.doesNotMatch(tried.text, /microdrama_|scriptId/);
    assert.doesNotMatch(tried.text, UUID);

    const relinked = await chat.turn(
      "Yes, use the second draft.",
      scripted([
        () => [toolUse("microdrama_link_script", { projectId: project.id, episodeNumber: 1, scriptId: null }, "toolu_untie")],
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_untie")!.isError, false);
          return [toolUse("microdrama_link_script", { projectId: project.id, episodeNumber: 1, scriptId: idAfter(latestState(params), '"The key, second draft" \\(scriptId') }, "toolu_relink")];
        },
        (params) => {
          assert.equal(toolResultFor(params.messages, "toolu_relink")!.isError, false);
          assert.match(latestState(params), new RegExp(`Episode 1 "The key": .* \\| script linked \\(scriptId ${second.id}\\), not planned yet`));
          return say("Episode 1 is tied to your second draft now; next is planning its shots.");
        },
      ]),
    );
    usage(t, "relink: untied on the yes, then linked", relinked);
    assert.deepEqual(relinked.toolCalls.map((call) => call.name), ["microdrama_link_script", "microdrama_link_script"]);
    const body = (store.pieces.listByProject(project.id, "series")[0] as PluginPiece).body as Series;
    assert.equal(body.episodes[0].scriptId, second.id);
  });
});
