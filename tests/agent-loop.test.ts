import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import type { RawMessageStreamEvent } from "@anthropic-ai/sdk/resources/messages";
import { toApiMessages } from "@creator-lab/core/domain/conversation";
import { GenerationProposalSchema } from "@creator-lab/core/domain/job";
import { type LlmModel, type ModelEvent, MAX_TOOL_CALLS, anthropicModel, buildRequest, say, scriptedModel, toolUse } from "@/server/agent";
import {
  CUT_OFF_MESSAGE,
  CUT_OFF_NOTE,
  EMPTY_REPLY_MESSAGE,
  MAX_OUTPUT_TOKENS,
  MODEL_OUTPUT_LIMIT,
  RETRY_OUTPUT_TOKENS,
  STOPPED_MESSAGE,
} from "@/server/agent/loop";
import { translateStream } from "@/server/agent/model";
import { conversationsOf } from "@/server/store/conversations";
import { type Harness, agentHarness, latestState, runTurn, toolResultFor } from "./support/agent-harness";

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function setup(): Harness {
  const harness = agentHarness();
  cleanups.push(harness.cleanup);
  return harness;
}

const brief = { productSummary: "Ridgeline 32 oz insulated bottle", audience: "Commuters", platforms: ["TikTok", "Reels"], tone: "Warm, direct" };

describe("agent loop", () => {
  test("streams text, saves the user and assistant messages, and reports usage", async () => {
    const harness = setup();
    const model = scriptedModel([say("Hi. What are you selling, and who buys it? I can start from your product link if you have one.")]);
    const turn = await runTurn(harness, "Hello", model);
    assert.equal(turn.error, undefined);
    assert.ok(turn.events.filter((event) => event.type === "text").length > 1, "text arrives in deltas");
    assert.match(turn.text, /What are you selling/);
    const saved = conversationsOf(harness.store).listByProject(harness.project.id);
    assert.deepEqual(saved.map((message) => message.role), ["user", "assistant"]);
    assert.equal(turn.done?.messageId, saved[1].id);
    assert.ok(turn.done!.usage.inputTokens > 0 && turn.done!.usage.outputTokens > 0);
    assert.equal(model.calls[0].messages.length, 1);
    assert.match(latestState(model.calls[0]), /Next step: 3\. Brief/);
    assert.equal(model.calls[0].tools.some((tool) => tool.name === "submit_proposal"), false);
  });

  test("runs tool calls, feeds results back, emits proposals, and refreshes the state each call", async () => {
    const harness = setup();
    const { project } = harness;
    const model = scriptedModel([
      [...say("Saving your brief."), toolUse("save_brief", { projectId: project.id, brief }, "toolu_brief")],
      (params) => {
        assert.deepEqual(toolResultFor(params.messages, "toolu_brief")?.isError, false);
        assert.match(latestState(params), /Next step: 4\. Character/);
        return [toolUse("propose_candidates", { projectId: project.id, capability: "text_to_image", prompt: "A steel bottle on a kitchen counter.", count: 2 }, "toolu_prop")];
      },
      (params) => {
        assert.match(toolResultFor(params.messages, "toolu_prop")!.content, /waiting for the user's approval.*Nothing has been generated/);
        return say("Two test images are proposed; approve the card to run them.");
      },
    ]);
    const turn = await runTurn(harness, "Ridgeline bottle, commuters, TikTok and Reels, warm", model);
    assert.equal(turn.error, undefined);
    assert.equal(model.remaining(), 0);
    assert.deepEqual(
      turn.events.map((event) => event.type).filter((type) => type !== "text"),
      ["tool_call", "tool_result", "tool_call", "tool_result", "proposal", "done"],
    );
    assert.ok(GenerationProposalSchema.safeParse(turn.proposals[0]).success);
    assert.equal(turn.proposals[0].count, 2);
    assert.equal(harness.store.jobs.listByProject(project.id).length, 0, "a proposal never submits");
    assert.equal(harness.store.projects.getRequired(project.id).brief?.tone, "Warm, direct");
    const saved = conversationsOf(harness.store).listByProject(project.id);
    assert.deepEqual(saved.map((message) => message.role), ["user", "assistant", "user", "assistant", "user", "assistant"]);
    assert.deepEqual(saved[1].content.map((block) => block.type), ["text", "tool_use"]);
    assert.equal(saved[2].content[0].type, "tool_result");
    assert.equal(turn.done?.messageId, saved[5].id);
  });

  test("returns a validation error once so the model can fix its input", async () => {
    const harness = setup();
    const { project } = harness;
    const model = scriptedModel([
      [toolUse("save_brief", { projectId: project.id, brief: { productSummary: "Ridgeline" } }, "toolu_bad")],
      (params) => {
        const result = toolResultFor(params.messages, "toolu_bad")!;
        assert.equal(result.isError, true);
        assert.match(result.content, /Invalid input for save_brief[\s\S]*Fix the input and call save_brief again/);
        return [toolUse("save_brief", { projectId: project.id, brief }, "toolu_good")];
      },
      say("Brief saved."),
    ]);
    const turn = await runTurn(harness, "Save my brief", model);
    assert.deepEqual(turn.toolResults.map((result) => result.ok), [false, true]);
    assert.notEqual(harness.store.projects.getRequired(project.id).brief, null);
  });

  test("after two invalid inputs the tool is refused for the rest of the turn", async () => {
    const harness = setup();
    const { project } = harness;
    const bad = { projectId: project.id, brief: {} };
    const model = scriptedModel([
      [toolUse("save_brief", bad, "toolu_1")],
      (params) => {
        assert.match(toolResultFor(params.messages, "toolu_1")!.content, /Fix the input/);
        return [toolUse("save_brief", bad, "toolu_2")];
      },
      (params) => {
        assert.match(toolResultFor(params.messages, "toolu_2")!.content, /Do not retry/);
        return [toolUse("save_brief", bad, "toolu_3")];
      },
      (params) => {
        assert.match(toolResultFor(params.messages, "toolu_3")!.content, /failed validation twice/);
        return say("I could not save the brief: the audience and platforms are missing. Who buys it?");
      },
    ]);
    const turn = await runTurn(harness, "Save it", model);
    assert.deepEqual(turn.toolResults.map((result) => result.ok), [false, false, false]);
    assert.match(turn.text, /could not save the brief/);
  });

  test(`caps a turn at ${MAX_TOOL_CALLS} tool calls and then asks for text only`, async () => {
    const harness = setup();
    const { project } = harness;
    const nine = Array.from({ length: 9 }, (_, index) => toolUse("get_project_state", { projectId: project.id }, `toolu_state_${index}`));
    const model = scriptedModel([
      nine,
      (params) => {
        assert.equal(params.toolChoice, "none");
        assert.match(toolResultFor(params.messages, "toolu_state_8")!.content, /^budget: The limit of 8 tool calls/);
        assert.match(toolResultFor(params.messages, "toolu_state_0")!.content, /Project "Bottle launch, October"/);
        return say("Here is where things stand.");
      },
    ]);
    const turn = await runTurn(harness, "Status?", model);
    assert.equal(turn.toolResults.filter((result) => result.ok).length, MAX_TOOL_CALLS);
    assert.equal(turn.toolResults.at(-1)!.ok, false);
    assert.equal(turn.done !== undefined, true);
  });

  test("never runs submit_proposal or a tool aimed at another project", async () => {
    const harness = setup();
    const { project } = harness;
    const other = agentHarness();
    cleanups.push(other.cleanup);
    const model = scriptedModel([
      [
        toolUse("submit_proposal", { proposal: {}, wait: true }, "toolu_submit"),
        toolUse("save_brief", { projectId: other.project.id, brief }, "toolu_other"),
      ],
      say("I can't run generations myself; approve the card when you're ready."),
    ]);
    const turn = await runTurn(harness, "Just run it", model);
    assert.deepEqual(turn.toolResults.map((result) => [result.name, result.ok]), [
      ["submit_proposal", false],
      ["save_brief", false],
    ]);
    assert.match(JSON.stringify(turn.toolResults[0].output), /not available to the assistant/);
    assert.match(JSON.stringify(turn.toolResults[1].output), /belongs to project/);
    assert.equal(harness.store.jobs.listByProject(project.id).length, 0);
  });

  test("stopping mid-reply keeps the partial text and leaves a transcript the next turn can send", async () => {
    const harness = setup();
    const controller = new AbortController();
    const long = say("Here is a long answer that keeps going. ".repeat(10));
    const first = await runTurn(harness, "Tell me everything", scriptedModel([long]), {
      signal: controller.signal,
      onEvent: (event) => {
        if (event.type === "text") controller.abort();
      },
    });
    assert.equal(first.error, STOPPED_MESSAGE);
    assert.equal(first.done, undefined);
    const saved = conversationsOf(harness.store).listByProject(harness.project.id);
    assert.deepEqual(saved.map((message) => message.role), ["user", "assistant"]);

    const next = scriptedModel([say("Picking up from there.")]);
    await runTurn(harness, "Continue", next);
    assert.deepEqual(next.calls[0].messages.map((message) => message.role), ["user", "assistant", "user"]);
  });

  test("stopping between tool calls cancels the rest and keeps every call paired with a result", async () => {
    const harness = setup();
    const { project } = harness;
    const controller = new AbortController();
    const model = scriptedModel([
      [toolUse("get_project_state", { projectId: project.id }, "toolu_a"), toolUse("save_brief", { projectId: project.id, brief }, "toolu_b")],
    ]);
    const turn = await runTurn(harness, "Go", model, {
      signal: controller.signal,
      onEvent: (event) => {
        if (event.type === "tool_result") controller.abort();
      },
    });
    assert.equal(turn.error, STOPPED_MESSAGE);
    assert.equal(harness.store.projects.getRequired(project.id).brief, null, "the second call never ran");
    const api = toApiMessages(conversationsOf(harness.store).listByProject(project.id));
    assert.deepEqual(api.map((message) => message.role), ["user", "assistant", "user"]);
    assert.equal(api[2].content.length, 2);
    assert.equal(toolResultFor(api, "toolu_b")?.isError, true);
  });

  test("model failures end the turn with a readable error and keep the user's message", async () => {
    const harness = setup();
    const failing: LlmModel = {
      async *stream() {
        throw Object.assign(new Error("401 invalid x-api-key"), { status: 401 });
      },
    };
    const turn = await runTurn(harness, "Hello", failing);
    assert.equal(turn.error, "The Anthropic key was rejected. Check it in Settings.");
    const next = scriptedModel([say("Hello again.")]);
    await runTurn(harness, "Are you there?", next);
    assert.equal(next.calls[0].messages.length, 1, "consecutive user messages merge into one");
    assert.deepEqual(next.calls[0].messages[0].content.map((block) => block.type), ["text", "text", "text"], "the earlier message, the state, then the newest words");
  });

  test("an unknown project, an empty message, or a missing key end with an error and save nothing", async () => {
    const harness = setup();
    const missing = await runTurn({ tools: harness.tools, project: { ...harness.project, id: "00000000-0000-4000-8000-000000000000" } }, "Hi", scriptedModel([]));
    assert.equal(missing.error, "This project could not be found.");
    const empty = await runTurn(harness, "   ", scriptedModel([]));
    assert.equal(empty.error, "Type a message first.");
    assert.equal(conversationsOf(harness.store).countByProject(harness.project.id), 0);

    const saved = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    try {
      const keyless = await runTurn(harness, "Hi", anthropicModel());
      assert.equal(keyless.error, "Add an Anthropic API key in Settings to use the assistant.");
    } finally {
      if (saved !== undefined) process.env.ANTHROPIC_API_KEY = saved;
    }
  });

  test("older turns fall out of the window and the project state says so", async () => {
    const harness = setup();
    for (let index = 0; index < 13; index += 1) await runTurn(harness, `message ${index}`, scriptedModel([say(`reply ${index}`)]));
    const model = scriptedModel([say("Still here.")]);
    await runTurn(harness, "latest", model);
    const sent = model.calls[0];
    assert.equal(sent.messages.length, 12 * 2 - 1);
    assert.match(latestState(sent), /2 older turn\(s\) are not shown/);
  });
});

/** A scripted stop with the given reason and output tokens. */
function stop(stopReason: string, outputTokens: number): ModelEvent {
  return { type: "stop", stopReason, usage: { inputTokens: 1000, outputTokens, cacheReadInputTokens: 0, cacheCreationInputTokens: 1000 } };
}

/** The text of a message's last block, when it is text. */
function lastText(message: { content: { type: string; text?: string }[] }): string | undefined {
  const block = message.content.at(-1);
  return block?.type === "text" ? block.text : undefined;
}

describe("replies cut off at the output cap", () => {
  test("the cap fits a long tool input, and its double is within the model's limit", () => {
    assert.equal(MAX_OUTPUT_TOKENS, 16_384);
    assert.equal(RETRY_OUTPUT_TOKENS, 32_768);
    assert.ok(RETRY_OUTPUT_TOKENS <= MODEL_OUTPUT_LIMIT);
  });

  test("a call that stops at max_tokens mid tool call is not run; it is retried once with a bigger cap, and the retry's tool runs", async () => {
    const harness = setup();
    const { project } = harness;
    const model = scriptedModel([
      [toolUse("save_brief", { invalidJson: `{"projectId":"${project.id}","brief":{"productSummary":"Ridge` }, "toolu_cut"), stop("max_tokens", MAX_OUTPUT_TOKENS)],
      (params) => {
        assert.equal(params.maxTokens, RETRY_OUTPUT_TOKENS, "the retry doubles the cap");
        assert.equal(toolResultFor(params.messages, "toolu_cut"), undefined, "the cut-off call is never answered or resent");
        assert.equal(JSON.stringify(params.messages).includes("toolu_cut"), false);
        const last = params.messages.at(-1)!;
        assert.equal(last.role, "user");
        assert.equal(lastText(last), CUT_OFF_NOTE, "the note follows the user's words");
        assert.match(latestState(params), /Next step: 3\. Brief/, "the state is still there");
        return [toolUse("save_brief", { projectId: project.id, brief }, "toolu_retry")];
      },
      (params) => {
        assert.equal(params.maxTokens, MAX_OUTPUT_TOKENS, "the next call is back at the normal cap");
        assert.equal(toolResultFor(params.messages, "toolu_retry")?.isError, false);
        return say("Brief saved.");
      },
    ]);
    const turn = await runTurn(harness, "ok", model);
    assert.equal(turn.error, undefined);
    assert.ok(turn.done);
    assert.equal(model.calls[0].maxTokens, MAX_OUTPUT_TOKENS);
    assert.equal(model.remaining(), 0);
    assert.deepEqual(turn.toolCalls.map((call) => call.id), ["toolu_retry"], "only the retry's call runs");
    assert.equal(harness.store.projects.getRequired(project.id).brief?.tone, "Warm, direct");

    const saved = conversationsOf(harness.store).listByProject(project.id);
    assert.deepEqual(saved.map((message) => message.role), ["user", "assistant", "user", "assistant"]);
    assert.equal(JSON.stringify(saved).includes(CUT_OFF_NOTE), false, "the note is sent, never stored");
    const assistants = saved.filter((message) => message.role === "assistant");
    const stored = assistants.reduce((total, message) => total + message.usage!.outputTokens, 0);
    assert.equal(stored, turn.done!.usage.outputTokens, "the cut-off call's tokens are saved with the retry's message");
    assert.ok(turn.done!.usage.outputTokens >= MAX_OUTPUT_TOKENS);

    const next = scriptedModel([say("Next, the creator.")]);
    await runTurn(harness, "Go on", next);
    assert.deepEqual(next.calls[0].messages.map((message) => message.role), ["user", "assistant", "user", "assistant", "user"], "the stored transcript replays");
  });

  test("a cut-off call with nothing shown (the tool never closed) is retried too", async () => {
    const harness = setup();
    const model = scriptedModel([[stop("max_tokens", MAX_OUTPUT_TOKENS)], (params) => (assert.equal(params.maxTokens, RETRY_OUTPUT_TOKENS), say("Here is where things stand."))]);
    const turn = await runTurn(harness, "ok", model);
    assert.equal(turn.error, undefined);
    assert.match(turn.text, /where things stand/);
  });

  test("text shown before the cut stays, the retry does not repeat it, and its words start a new paragraph", async () => {
    const harness = setup();
    const { project } = harness;
    const model = scriptedModel([
      [...say("Saving your brief now."), toolUse("save_brief", { invalidJson: '{"projectId":' }, "toolu_cut"), stop("max_tokens", MAX_OUTPUT_TOKENS)],
      (params) => {
        const [assistant, note] = params.messages.slice(-2);
        assert.equal(assistant.role, "assistant");
        assert.deepEqual(assistant.content, [{ type: "text", text: "Saving your brief now." }], "the shown text, without the unfinished call");
        assert.deepEqual(note, { role: "user", content: [{ type: "text", text: CUT_OFF_NOTE }] });
        return [...say("Done."), toolUse("save_brief", { projectId: project.id, brief }, "toolu_retry")];
      },
      say("Who should the creator be?"),
    ]);
    const turn = await runTurn(harness, "ok", model);
    assert.equal(turn.error, undefined);
    const deltas = turn.events.flatMap((event) => (event.type === "text" ? [event.delta] : []));
    assert.ok(deltas.includes("\n\nDone."), "the retry's first words start a new paragraph");
    const saved = conversationsOf(harness.store).listByProject(project.id);
    assert.deepEqual(saved.map((message) => message.role), ["user", "assistant", "assistant", "user", "assistant"]);
    assert.deepEqual(saved[1].content, [{ type: "text", text: "Saving your brief now." }]);
    const api = toApiMessages(saved);
    assert.deepEqual(api.map((message) => message.role), ["user", "assistant", "user", "assistant"], "the stored transcript replays");
  });

  test("cut off twice: nothing runs, the text that arrived is saved, and the turn ends with an error", async () => {
    const harness = setup();
    const { project } = harness;
    const model = scriptedModel([
      [...say("Here is the whole script."), toolUse("save_brief", { invalidJson: "{" }, "toolu_1"), stop("max_tokens", MAX_OUTPUT_TOKENS)],
      [...say("Saving it in parts."), toolUse("save_brief", { invalidJson: "{" }, "toolu_2"), stop("max_tokens", RETRY_OUTPUT_TOKENS)],
      say("never played"),
    ]);
    const turn = await runTurn(harness, "ok", model);
    assert.equal(turn.error, CUT_OFF_MESSAGE);
    assert.equal(turn.done, undefined);
    assert.equal(model.calls.length, 2, "one retry only");
    assert.equal(turn.toolCalls.length, 0);
    assert.equal(harness.store.projects.getRequired(project.id).brief, null);
    const saved = conversationsOf(harness.store).listByProject(project.id);
    assert.deepEqual(
      saved.map((message) => [message.role, message.content.map((block) => (block.type === "text" ? block.text : block.type))]),
      [
        ["user", ["ok"]],
        ["assistant", ["Here is the whole script."]],
        ["assistant", ["Saving it in parts."]],
      ],
    );
  });

  test("cut off in plain text: no retry, the text is saved, and the turn ends with an error", async () => {
    const harness = setup();
    const model = scriptedModel([[...say("A very long answer that keeps going"), stop("max_tokens", MAX_OUTPUT_TOKENS)], say("never played")]);
    const turn = await runTurn(harness, "Tell me everything", model);
    assert.equal(turn.error, CUT_OFF_MESSAGE);
    assert.equal(model.calls.length, 1);
    const saved = conversationsOf(harness.store).listByProject(harness.project.id);
    assert.deepEqual(saved.map((message) => message.role), ["user", "assistant"]);
    assert.equal(lastText(saved[1] as never), "A very long answer that keeps going");
  });

  test("an empty reply ends with an error instead of a bare done; an empty last call after tools still finishes", async () => {
    const harness = setup();
    const empty = await runTurn(harness, "ok", scriptedModel([[stop("end_turn", 2)]]));
    assert.equal(empty.error, EMPTY_REPLY_MESSAGE);
    assert.equal(empty.done, undefined);
    const blank = await runTurn(harness, "ok", scriptedModel([say("   ")]));
    assert.equal(blank.error, EMPTY_REPLY_MESSAGE, "whitespace is not a reply");

    const afterTools = await runTurn(harness, "status", scriptedModel([[toolUse("get_project_state", { projectId: harness.project.id })], []]));
    assert.equal(afterTools.error, undefined);
    assert.ok(afterTools.done);
  });
});

/** Removes cache breakpoints, leaving the bytes the cache key is computed from. */
function withoutMarkers(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value, (key, entry) => (key === "cache_control" ? undefined : entry)));
}

/** Every path in a request that carries a cache breakpoint. */
function markerPaths(value: unknown, path = ""): string[] {
  if (Array.isArray(value)) return value.flatMap((entry, index) => markerPaths(entry, `${path}[${index}]`));
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, entry]) => (key === "cache_control" ? [path] : markerPaths(entry, `${path}.${key}`)));
}

describe("prompt caching", () => {
  async function threeRounds(harness: Harness) {
    const { project } = harness;
    const model = scriptedModel([
      [toolUse("save_brief", { projectId: project.id, brief }, "toolu_brief")],
      [toolUse("get_project_state", { projectId: project.id }, "toolu_state")],
      say("Brief saved. Who should the creator be?"),
    ]);
    const turn = await runTurn(harness, "Ridgeline bottle, commuters, TikTok and Reels, warm", model);
    return { model, turn, requests: model.calls.map((params) => buildRequest(params, "claude-opus-5-5")) };
  }

  test("breakpoints sit on the last tool, the system prompt, and the newest message block", async () => {
    const harness = setup();
    const { model, requests } = await threeRounds(harness);
    for (const request of requests) {
      const last = request.messages.length - 1;
      const block = (request.messages[last].content as unknown[]).length - 1;
      assert.deepEqual(markerPaths(request).sort(), [`.messages[${last}].content[${block}]`, ".system[0]", `.tools[${request.tools!.length - 1}]`].sort());
      assert.deepEqual(request.tools!.at(-1)!.cache_control, { type: "ephemeral" });
      assert.equal(request.system!.length, 1, "the system prompt is one stable block");
    }
    assert.deepEqual(markerPaths(model.calls), [], "building a request never marks the loop's own messages");
  });

  test("each round of a turn resends the previous round's request byte for byte, plus new content", async () => {
    const harness = setup();
    const { requests } = await threeRounds(harness);
    assert.equal(requests.length, 3);
    for (let round = 1; round < requests.length; round += 1) {
      const before = withoutMarkers(requests[round - 1]) as typeof requests[number];
      const after = withoutMarkers(requests[round]) as typeof requests[number];
      assert.equal(JSON.stringify(after.tools), JSON.stringify(before.tools), "tools are identical");
      assert.equal(JSON.stringify(after.system), JSON.stringify(before.system), "system is identical");
      const prefix = after.messages.slice(0, before.messages.length);
      assert.equal(JSON.stringify(prefix), JSON.stringify(before.messages), `round ${round + 1} extends round ${round}`);
      assert.ok(after.messages.length > before.messages.length);
    }
    const state = (requests[1].messages.at(-1)!.content as { type: string; text?: string }[]).at(-1)!;
    assert.match(state.text!, /^<project_state>[\s\S]*Next step: 4\. Character/, "the refreshed state follows the tool results");

    const next = scriptedModel([say("Noted.")]);
    await runTurn(harness, "Someone in her early 30s", next);
    const nextRequest = withoutMarkers(buildRequest(next.calls[0], "claude-opus-5-5")) as typeof requests[number];
    const first = withoutMarkers(requests[0]) as typeof requests[number];
    assert.equal(JSON.stringify([nextRequest.tools, nextRequest.system]), JSON.stringify([first.tools, first.system]), "the next turn reuses the cached tools and system");
  });

  test("cache reads and writes are reported in done and saved on each assistant message", async () => {
    const harness = setup();
    const { turn } = await threeRounds(harness);
    const usage = turn.done!.usage;
    assert.ok(usage.cacheCreationInputTokens! > 0);
    assert.ok(usage.cacheReadInputTokens! > 0, "rounds two and three read the cached prefix");
    assert.ok(usage.inputTokens >= usage.cacheReadInputTokens! + usage.cacheCreationInputTokens!);
    const assistants = conversationsOf(harness.store)
      .listByProject(harness.project.id)
      .filter((message) => message.role === "assistant");
    assert.equal(assistants.length, 3);
    assert.ok(assistants.every((message) => message.usage !== undefined));
    const sum = (key: "inputTokens" | "outputTokens" | "cacheReadInputTokens" | "cacheCreationInputTokens") =>
      assistants.reduce((total, message) => total + message.usage![key], 0);
    assert.deepEqual(
      { inputTokens: sum("inputTokens"), outputTokens: sum("outputTokens"), cacheReadInputTokens: sum("cacheReadInputTokens"), cacheCreationInputTokens: sum("cacheCreationInputTokens") },
      usage,
    );
    assert.equal(assistants[0].usage!.cacheReadInputTokens, 0, "the first call of a fresh model writes the cache");
  });
});

describe("Anthropic stream translation", () => {
  test("turns raw stream events into text, finished tool calls, and usage", async () => {
    const raw = [
      { type: "message_start", message: { usage: { input_tokens: 100, output_tokens: 1, cache_creation_input_tokens: 20, cache_read_input_tokens: 5 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Saving " } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "now." } },
      { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "save_brief", input: {} } },
      { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"projectId":' } },
      { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '"p"}' } },
      { type: "content_block_stop", index: 1 },
      { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "toolu_2", name: "list_assets", input: {} } },
      { type: "content_block_stop", index: 2 },
      { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 42, input_tokens: null } },
      { type: "message_stop" },
    ] as unknown as RawMessageStreamEvent[];
    async function* source() {
      yield* raw;
    }
    const events: ModelEvent[] = [];
    for await (const event of translateStream(source())) events.push(event);
    assert.deepEqual(events, [
      { type: "text", delta: "Saving " },
      { type: "text", delta: "now." },
      { type: "tool_use", id: "toolu_1", name: "save_brief", input: { projectId: "p" } },
      { type: "tool_use", id: "toolu_2", name: "list_assets", input: {} },
      { type: "stop", stopReason: "tool_use", usage: { inputTokens: 125, outputTokens: 42, cacheReadInputTokens: 5, cacheCreationInputTokens: 20 } },
    ]);
  });

  test("a tool call cut off at max_tokens surfaces with its partial input and the stop reason", async () => {
    const raw = [
      { type: "message_start", message: { usage: { input_tokens: 50000, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_cut", name: "save_script", input: {} } },
      { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"projectId":"p","beats":[{"type":"tal' } },
      { type: "message_delta", delta: { stop_reason: "max_tokens", stop_sequence: null }, usage: { output_tokens: 4096, input_tokens: null } },
      { type: "message_stop" },
    ] as unknown as RawMessageStreamEvent[];
    async function* source() {
      yield* raw;
    }
    const events: ModelEvent[] = [];
    for await (const event of translateStream(source())) events.push(event);
    assert.deepEqual(events, [
      { type: "tool_use", id: "toolu_cut", name: "save_script", input: { invalidJson: '{"projectId":"p","beats":[{"type":"tal' } },
      { type: "stop", stopReason: "max_tokens", usage: { inputTokens: 50000, outputTokens: 4096, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } },
    ]);
  });
});
