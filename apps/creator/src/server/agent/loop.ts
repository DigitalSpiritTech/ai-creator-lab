/**
 * One assistant turn: persist the user's message, stream the model, run the tool calls it makes
 * through the registry, feed the results back, and loop until the model stops. Every assistant
 * message is saved together with its tool results, so the stored transcript always replays.
 * @packageDocumentation
 */
import { z } from "zod";
import {
  type ApiMessage,
  type ContentBlock,
  type ConversationMessage,
  type ToolResultBlock,
  type ToolUseBlock,
  toApiMessages,
  windowMessages,
} from "@creator-lab/core/domain/conversation";
import { ServiceError } from "@creator-lab/core/domain/failure";
import { type GenerationProposal, GenerationProposalSchema } from "@creator-lab/core/domain/job";
import { readEstimateNote } from "@creator-lab/core/domain/spend";
import { type LlmModel, type StreamParams, type Usage, addUsage, anthropicModel, emptyUsage } from "@/server/agent/model";
import { STATE_CLOSE, STATE_OPEN, stagePrompt, systemPrompt } from "@/server/agent/prompts/creative-director";
import { loadSnapshot, renderSnapshot } from "@/server/agent/state";
import { PROMPT_STYLE_LABELS } from "@creator-lab/core/catalog";
import { BACKDROP_NAMES, backdropOf } from "@creator-lab/recipes/prompts";
import { agentToolNames, agentTools } from "@/server/agent/tools";
import { type PluginViewExtras, type ProjectAssistant, pluginState, pluginViewExtras, projectAssistant } from "@/server/agent/plugin-stage";
import { serverPlugins } from "@/plugins/server";
import { conversationsOf } from "@/server/store/conversations";
import { type ToolContext, callTool, getTool, transcriptionAvailability } from "@/server/tools";

export interface AgentTurnInput {
  projectId: string;
  userMessage: string;
}

export type AgentEvent =
  | { type: "text"; delta: string }
  | { type: "tool_call"; id: string; name: string; input: unknown }
  | { type: "tool_result"; id: string; name: string; ok: boolean; output: unknown }
  | { type: "proposal"; proposal: GenerationProposal }
  | { type: "done"; messageId: string; usage: AgentUsage }
  | { type: "error"; message: string };

/**
 * Token usage of a whole turn. `inputTokens` counts every input token, cached or not; the cache
 * fields were added later and are optional in the type so older consumers keep compiling, but the
 * loop always sets them.
 */
export interface AgentUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens?: number;
  cacheCreationInputTokens?: number;
}

export interface AgentTurnOptions {
  signal?: AbortSignal;
  model?: LlmModel;
}

/** Tool calls executed per turn; later calls are refused and the model answers in text. */
export const MAX_TOOL_CALLS = 8;
/** Model calls per turn, a backstop against a model that keeps calling refused tools. */
export const MAX_MODEL_CALLS = 10;
/** Turns of history sent to the model; older turns are summarized by the project state. */
export const WINDOW_TURNS = 12;
/**
 * Output cap of one model call. Output is billed per token generated, so a high cap costs nothing on
 * short replies; it has to fit a long tool input such as a whole Video script.
 */
export const MAX_OUTPUT_TOKENS = 16_384;
/** The largest `max_tokens` the default model accepts on the Messages API (claude-opus-5-5: 128K output). */
export const MODEL_OUTPUT_LIMIT = 128_000;
/** Output cap of the one retry after a reply was cut off mid tool call: double, within the model's limit. */
export const RETRY_OUTPUT_TOKENS = Math.min(MAX_OUTPUT_TOKENS * 2, MODEL_OUTPUT_LIMIT);
/** Longest tool result text sent back to the model. */
export const RESULT_LIMIT = 12_000;
export const MAX_USER_MESSAGE = 8_000;

export const STOPPED_MESSAGE = "Stopped. Nothing after this point was saved.";
export const CUT_OFF_MESSAGE = "The assistant's reply was too long and was cut off. Ask it to continue, or to save the script in smaller parts.";
export const EMPTY_REPLY_MESSAGE = "The assistant returned an empty reply. Try again.";

/**
 * Appended for the retry of a reply that hit the output cap before its tool call was complete. Sent,
 * never stored: the stored transcript keeps only what the user saw and what ran.
 */
export const CUT_OFF_NOTE = [
  "(A note from the app, not the user.) Your last reply reached the output limit and was cut off before its tool call was complete, so no tool ran and nothing was saved.",
  "Do not repeat text you already wrote. Make the call again with less in it: save a long script in parts, save_script mode replace for the first part and mode append (scriptId and baseVersion) for each later part, never resending beats already saved.",
].join(" ");

/** A readable message for a model failure; never includes keys or raw provider payloads. */
export function describeModelError(error: unknown): string {
  if (error instanceof ServiceError) return error.message;
  const status = typeof error === "object" && error !== null && "status" in error ? Number((error as { status: unknown }).status) : NaN;
  if (status === 401 || status === 403) return "The Anthropic key was rejected. Check it in Settings.";
  if (status === 404) return "The assistant model was not found. Check the model name in Settings.";
  if (status === 429) return "The assistant is rate limited right now. Try again in a minute.";
  if (status >= 500) return "The assistant service is busy. Try again in a moment.";
  if (status === 400) return "The assistant could not read this conversation. Try again, or start a new message.";
  return "The assistant stopped unexpectedly. Try again.";
}

export function estimateText(proposal: GenerationProposal): string {
  const { estimate } = proposal;
  switch (estimate.kind) {
    case "free":
      return "free";
    case "quoted": {
      // B34: a range's top and an expected maximum are reservations, never "about" the price.
      const reading = readEstimateNote(estimate.note);
      if (reading?.kind === "expected") {
        return `up to $${reading.expectedUsd.toFixed(2)} per candidate reserved against the budget (usually about $${reading.typicalUsd.toFixed(2)}; Router's worst case $${estimate.usd?.toFixed(2)} is held against the operator ceiling until the cost is reported)`;
      }
      if (reading?.kind === "range") return `up to $${estimate.usd?.toFixed(3)} per candidate (the top of Router's range; usually less)`;
      return `about $${estimate.usd?.toFixed(3)} per candidate${estimate.credits !== null ? ` (${estimate.credits} credits)` : ""}`;
    }
    case "unquoted":
      return `up to $${estimate.usd?.toFixed(3)} per candidate (no live price; the user confirms a reservation)`;
    case "rejected":
      return `cannot run: ${estimate.note}`;
  }
}

/** What the model reads back from a successful tool call. */
function resultText(context: ToolContext, projectId: string, name: string, output: unknown, extras: PluginViewExtras = {}): string {
  const proposal = GenerationProposalSchema.safeParse(output);
  if (proposal.success) {
    const p = proposal.data;
    const backdrop = backdropOf(p.prompt);
    return [
      `Proposal ${p.id} is waiting for the user's approval on its card. Nothing has been generated.`,
      `${p.count} candidate(s) with ${p.recipeTitle} (${p.capability}), ${p.references.length} reference image(s), estimate ${estimateText(p)}.`,
      `Target: ${JSON.stringify(p.target)}.`,
      // A chained recording is made in segments and priced as a whole; the model says so on the card's behalf.
      p.estimate.note.startsWith("Chained recording") ? `${p.durationSeconds ? `${p.durationSeconds} s in all. ` : ""}${p.estimate.note.split(". ")[0]}.` : "",
      p.promptStyle && p.promptStyle !== "standard" ? `The prompt is written in ${PROMPT_STYLE_LABELS[p.promptStyle]} style.` : "",
      backdrop ? `Background: ${BACKDROP_NAMES[backdrop]}, chosen to contrast with the outfit; tell the user.` : "",
    ]
      .filter(Boolean)
      .join(" ");
  }
  if (name === "get_project_state") {
    const plugin = projectAssistant(context.store, projectId);
    if (plugin) return pluginState(context.store, projectId, plugin, extras).lines.join("\n");
    const snapshot = loadSnapshot(context.store, projectId);
    if (snapshot) return renderSnapshot(snapshot);
  }
  const json = JSON.stringify(output);
  return json.length > RESULT_LIMIT ? `${json.slice(0, RESULT_LIMIT)}… (truncated)` : json;
}

interface TurnBudget {
  toolCalls: number;
  invalid: Map<string, number>;
}

interface ToolOutcome {
  ok: boolean;
  output: unknown;
  block: ToolResultBlock;
  proposal?: GenerationProposal;
}

function refused(use: ToolUseBlock, message: string, code = "invalid"): ToolOutcome {
  return { ok: false, output: { code, message }, block: { type: "tool_result", tool_use_id: use.id, content: `${code}: ${message}`, is_error: true } };
}

async function runTool(context: ToolContext, projectId: string, use: ToolUseBlock, budget: TurnBudget, offered: Set<string>): Promise<ToolOutcome> {
  const tool = getTool(use.name);
  if (!tool || !offered.has(use.name)) return refused(use, `${use.name} is not available to the assistant.`);
  if (budget.toolCalls >= MAX_TOOL_CALLS) {
    return refused(use, `The limit of ${MAX_TOOL_CALLS} tool calls for one reply is reached. Do not call more tools; tell the user where things stand and what comes next.`, "budget");
  }
  const invalidSoFar = budget.invalid.get(use.name) ?? 0;
  if (invalidSoFar >= 2) return refused(use, `${use.name} input failed validation twice in this reply. Do not call it again now; tell the user in one sentence what you were trying to do.`);
  budget.toolCalls += 1;
  const input = use.input;
  if (typeof input === "object" && input !== null && "projectId" in input && (input as { projectId: unknown }).projectId !== projectId) {
    return refused(use, `This conversation belongs to project ${projectId}; use that projectId.`);
  }
  const parsed = tool.input.safeParse(input);
  if (!parsed.success) {
    budget.invalid.set(use.name, invalidSoFar + 1);
    const detail = z.prettifyError(parsed.error);
    return refused(
      use,
      invalidSoFar === 0
        ? `Invalid input for ${use.name}:\n${detail}\nFix the input and call ${use.name} again.`
        : `Invalid input for ${use.name} again:\n${detail}\nDo not retry; tell the user in one sentence what went wrong.`,
    );
  }
  const result = await callTool(context, use.name, input);
  if (!result.ok) return refused(use, result.failure.message, result.failure.code);
  const proposal = GenerationProposalSchema.safeParse(result.output);
  const plugin = use.name === "get_project_state" ? projectAssistant(context.store, projectId) : undefined;
  const extras = plugin ? await pluginViewExtras(context, projectId, plugin) : {};
  return {
    ok: true,
    output: result.output,
    block: { type: "tool_result", tool_use_id: use.id, content: resultText(context, projectId, use.name, result.output, extras) },
    proposal: proposal.success ? proposal.data : undefined,
  };
}

/** Text blocks the API accepts (non-blank), in order, with tool calls kept where they were. */
function cleanContent(content: ContentBlock[], keepToolUse: boolean): ContentBlock[] {
  return content.filter((block) => (block.type === "text" ? block.text.trim().length > 0 : keepToolUse || block.type !== "tool_use"));
}

/**
 * The project state block for the conversation side. Within a turn the earlier blocks stay as they
 * were sent, so every round's request extends the previous one and reads it from the prompt cache.
 */
function stateBlock(context: ToolContext, projectId: string, omittedTurns: number, plugin?: ProjectAssistant, view: TurnView = {}, extras: PluginViewExtras = {}): ContentBlock {
  if (plugin) {
    const state = pluginState(context.store, projectId, plugin, extras);
    const lines = [STATE_OPEN, "# Project state now", ...state.lines, "", `# Next step: ${state.heading}`, state.guidance];
    if (omittedTurns) lines.push("", `Earlier conversation: ${omittedTurns} older turn(s) are not shown. Rely on the project state above for what was decided.`);
    lines.push(STATE_CLOSE);
    return { type: "text", text: lines.join("\n") };
  }
  return { type: "text", text: stagePrompt({ ...loadSnapshot(context.store, projectId)!, ...view }, { omittedTurns }) };
}

/** What the state block needs that the store alone cannot say, read once per turn. */
interface TurnView {
  transcriptionRunnable?: boolean;
  transcriptionReason?: string;
}

/**
 * Whether a transcription of the project's Ad can run, as `transcribe_take` decides it
 * (`transcriptionAvailability`: the same recipe choice, placement, and executor lookup), with its
 * reason when it cannot. Unknown without a generation context, without an Ad, or on a failure.
 */
async function turnView(context: ToolContext, projectId: string): Promise<TurnView> {
  if (!context.generation) return {};
  const content = loadSnapshot(context.store, projectId)?.content;
  if (!content) return {};
  try {
    const availability = await transcriptionAvailability(context, { projectId, contentId: content.id });
    return availability.runnable ? { transcriptionRunnable: true } : { transcriptionRunnable: false, transcriptionReason: availability.reason };
  } catch {
    return {};
  }
}

/**
 * The request for the retry of a cut-off reply: the text the user already saw stays as the assistant's
 * words, and the note follows as user content (added to the last user message when no text came).
 */
function retryMessages(messages: ApiMessage[], shown: ContentBlock[]): ApiMessage[] {
  const note: ContentBlock = { type: "text", text: CUT_OFF_NOTE };
  if (shown.length) return [...messages, { role: "assistant", content: shown }, { role: "user", content: [note] }];
  const last = messages.at(-1)!;
  return [...messages.slice(0, -1), { role: last.role, content: [...last.content, note] }];
}

/**
 * Runs one assistant turn and streams what happens. Never throws: failures end the stream with an
 * `error` event; a normal end is a `done` event with the last saved message id and token usage.
 *
 * A call that stops at `max_tokens` with an unfinished tool call (or with nothing shown) never runs
 * its tools; it is retried once with {@link RETRY_OUTPUT_TOKENS} and {@link CUT_OFF_NOTE}. A reply
 * cut off again, or cut off in plain text, keeps its text and ends with {@link CUT_OFF_MESSAGE}; a
 * turn with no text and no tool call ends with {@link EMPTY_REPLY_MESSAGE}. A turn never ends silently.
 */
export async function* runAgentTurn(context: ToolContext, input: AgentTurnInput, options: AgentTurnOptions = {}): AsyncGenerator<AgentEvent> {
  const { signal } = options;
  const { projectId } = input;
  const text = input.userMessage.trim();
  if (!text) {
    yield { type: "error", message: "Type a message first." };
    return;
  }
  if (text.length > MAX_USER_MESSAGE) {
    yield { type: "error", message: `Keep a message under ${MAX_USER_MESSAGE} characters.` };
    return;
  }
  if (!loadSnapshot(context.store, projectId)) {
    yield { type: "error", message: "This project could not be found." };
    return;
  }
  const conversations = conversationsOf(context.store);
  const message = (role: ConversationMessage["role"], content: ContentBlock[]): ConversationMessage => ({
    id: context.newId(),
    projectId,
    role,
    content,
    createdAt: context.now(),
  });
  const userMessage = message("user", [{ type: "text", text }]);
  conversations.append(userMessage);
  let lastMessageId = userMessage.id;

  const window = windowMessages(conversations.listByProject(projectId), WINDOW_TURNS);
  // A content type whose plugin brings its own assistant gets its prompt, state, and tools.
  const plugin = projectAssistant(context.store, projectId);
  const project = context.store.projects.getRequired(projectId);
  const contentTypeId = serverPlugins.contentTypeForApp(project.appId)?.id;
  // The state is sent, not stored: it goes ahead of the user's words in the last message.
  const view = plugin ? {} : await turnView(context, projectId);
  let lastState = stateBlock(context, projectId, window.omittedTurns, plugin, view, plugin ? await pluginViewExtras(context, projectId, plugin) : {});
  let messages: ApiMessage[] = toApiMessages(window.messages);
  const last = messages.at(-1)!;
  messages = [...messages.slice(0, -1), { role: last.role, content: [...last.content.slice(0, -1), lastState, last.content.at(-1)!] }];
  const system: StreamParams["system"] = plugin ? [{ text: plugin.assistant.systemPrompt, cache: true }] : systemPrompt(contentTypeId);
  let usage: Usage = emptyUsage();
  const budget: TurnBudget = { toolCalls: 0, invalid: new Map() };
  const tools = agentTools(contentTypeId);
  const offered = agentToolNames(contentTypeId);
  let model: LlmModel;
  try {
    model = options.model ?? anthropicModel();
  } catch (error) {
    yield { type: "error", message: describeModelError(error) };
    return;
  }

  const saveText = (content: ContentBlock[], callUsage?: Usage) => {
    const kept = cleanContent(content, false);
    if (kept.length === 0) return;
    lastMessageId = conversations.append({ ...message("assistant", kept), ...(callUsage ? { usage: callUsage } : {}) })[0].id;
  };

  // The current call is the one retry of a cut-off reply.
  let retrying = false;
  // Usage of a cut-off call that left nothing to save; it is saved with the next message.
  let carriedUsage: Usage | undefined;
  // The retry's first words start a new paragraph after text the cut-off call already showed.
  let paragraph = false;
  // Whether this turn has shown any text or run any tool call yet.
  let answered = false;

  for (let call = 0; call < MAX_MODEL_CALLS; call += 1) {
    if (signal?.aborted) {
      yield { type: "error", message: STOPPED_MESSAGE };
      return;
    }
    const content: ContentBlock[] = [];
    const toolUses: ToolUseBlock[] = [];
    let callUsage: Usage | undefined = carriedUsage;
    carriedUsage = undefined;
    let stopReason: string | null = null;
    try {
      const stream = model.stream({
        system,
        messages,
        tools,
        toolChoice: budget.toolCalls >= MAX_TOOL_CALLS ? "none" : undefined,
        maxTokens: retrying ? RETRY_OUTPUT_TOKENS : MAX_OUTPUT_TOKENS,
        signal,
      });
      for await (const event of stream) {
        if (signal?.aborted) break;
        if (event.type === "text") {
          const last = content.at(-1);
          if (last?.type === "text") last.text += event.delta;
          else content.push({ type: "text", text: event.delta });
          yield { type: "text", delta: paragraph ? `\n\n${event.delta}` : event.delta };
          paragraph = false;
        } else if (event.type === "tool_use") {
          const block: ToolUseBlock = { type: "tool_use", id: event.id, name: event.name, input: event.input ?? {} };
          content.push(block);
          toolUses.push(block);
        } else {
          stopReason = event.stopReason ?? stopReason;
          callUsage = callUsage ? addUsage(callUsage, event.usage) : event.usage;
          usage = addUsage(usage, event.usage);
        }
      }
    } catch (error) {
      saveText(content, callUsage);
      yield { type: "error", message: signal?.aborted ? STOPPED_MESSAGE : describeModelError(error) };
      return;
    }
    if (signal?.aborted) {
      saveText(content, callUsage);
      yield { type: "error", message: STOPPED_MESSAGE };
      return;
    }
    paragraph = false;
    const shown = cleanContent(content, false);
    if (stopReason === "max_tokens") {
      // Cut off at the output cap. A tool call in it is unfinished (the cut lands in its input), so none runs.
      const unfinished = toolUses.length > 0 || shown.length === 0;
      if (unfinished && !retrying) {
        if (shown.length) {
          saveText(content, callUsage);
          answered = true;
          paragraph = true;
        } else {
          carriedUsage = callUsage;
        }
        messages = retryMessages(messages, shown);
        retrying = true;
        continue;
      }
      saveText(content, callUsage);
      yield { type: "error", message: CUT_OFF_MESSAGE };
      return;
    }
    retrying = false;
    if (toolUses.length === 0) {
      saveText(content, callUsage);
      if (shown.length === 0 && !answered) {
        yield { type: "error", message: EMPTY_REPLY_MESSAGE };
        return;
      }
      break;
    }
    answered = true;

    const results: ToolResultBlock[] = [];
    for (const use of toolUses) {
      if (signal?.aborted) {
        results.push(refused(use, "Cancelled by the user before it ran.").block);
        continue;
      }
      yield { type: "tool_call", id: use.id, name: use.name, input: use.input };
      const outcome = await runTool(context, projectId, use, budget, offered);
      results.push(outcome.block);
      yield { type: "tool_result", id: use.id, name: use.name, ok: outcome.ok, output: outcome.output };
      if (outcome.proposal) yield { type: "proposal", proposal: outcome.proposal };
    }
    const assistant: ConversationMessage = { ...message("assistant", cleanContent(content, true)), ...(callUsage ? { usage: callUsage } : {}) };
    conversations.append(assistant, message("user", results));
    lastMessageId = assistant.id;
    // Tool results first, then the refreshed state when the tools changed it.
    const state = stateBlock(context, projectId, window.omittedTurns, plugin, view, plugin ? await pluginViewExtras(context, projectId, plugin) : {});
    const changed = state.type === "text" && lastState.type === "text" && state.text !== lastState.text;
    if (changed) lastState = state;
    messages = [...messages, { role: "assistant", content: assistant.content }, { role: "user", content: changed ? [...results, state] : results }];
    if (signal?.aborted) {
      yield { type: "error", message: STOPPED_MESSAGE };
      return;
    }
  }
  yield { type: "done", messageId: lastMessageId, usage };
}
