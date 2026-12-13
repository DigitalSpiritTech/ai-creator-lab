/**
 * The real Anthropic SDK client behind {@link anthropicModel}, against a local server that replays
 * recorded-shape server-sent events. Nothing leaves this computer. The other agent tests script the
 * model, so this is the one place an SDK upgrade is checked end to end: the request it sends, the
 * stream it parses, and the errors it throws.
 */
import assert from "node:assert/strict";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, test } from "node:test";
import { type ModelEvent, anthropicModel } from "@/server/agent";
import { agentHarness, runTurn } from "./support/agent-harness";

const KEY = "test-key-not-real";

interface Recorded {
  method: string | undefined;
  url: string | undefined;
  headers: IncomingMessage["headers"];
  body: Record<string, unknown>;
}

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

/** Starts the local server, points the SDK at it, and records each request. */
async function serve(handler: (response: ServerResponse, request: Recorded) => void): Promise<Recorded[]> {
  const requests: Recorded[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const recorded = { method: request.method, url: request.url, headers: request.headers, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
      requests.push(recorded);
      handler(response, recorded);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const saved = process.env.ANTHROPIC_BASE_URL;
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  cleanups.push(async () => {
    if (saved === undefined) delete process.env.ANTHROPIC_BASE_URL;
    else process.env.ANTHROPIC_BASE_URL = saved;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return requests;
}

function sse(response: ServerResponse, events: { type: string; [field: string]: unknown }[]): void {
  for (const event of events) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
}

const START = {
  type: "message_start",
  message: {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 100, output_tokens: 1, cache_creation_input_tokens: 20, cache_read_input_tokens: 5 },
  },
};

const params = {
  system: [{ text: "You are the creative director.", cache: true }],
  messages: [{ role: "user" as const, content: [{ type: "text" as const, text: "Hello" }] }],
  tools: [{ name: "save_brief", description: "Saves the brief.", input_schema: { type: "object" as const } }],
  maxTokens: 1024,
};

describe("Anthropic SDK client, offline", () => {
  test("sends the streaming request with one credential and reads text, a tool call, and usage", async () => {
    const requests = await serve((response) => {
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      sse(response, [
        START,
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "ping" },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Saving now." } },
        { type: "content_block_stop", index: 0 },
        { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "save_brief", input: {} } },
        { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"projectId":' } },
        { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '"p"}' } },
        { type: "content_block_stop", index: 1 },
        { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 42 } },
        { type: "message_stop" },
      ]);
      response.end();
    });

    const events: ModelEvent[] = [];
    for await (const event of anthropicModel({ apiKey: KEY, model: "claude-opus-5-5" }).stream(params)) events.push(event);

    assert.deepEqual(events, [
      { type: "text", delta: "Saving now." },
      { type: "tool_use", id: "toolu_1", name: "save_brief", input: { projectId: "p" } },
      { type: "stop", stopReason: "tool_use", usage: { inputTokens: 125, outputTokens: 42, cacheReadInputTokens: 5, cacheCreationInputTokens: 20 } },
    ]);

    assert.equal(requests.length, 1);
    const [request] = requests;
    assert.deepEqual([request.method, request.url], ["POST", "/v1/messages"]);
    // SDK 1.x: API version 2026-10-21, and the key as a bearer token instead of x-api-key.
    assert.equal(request.headers["anthropic-version"], "2026-10-21");
    assert.equal(request.headers.authorization, `Bearer ${KEY}`);
    assert.equal(request.headers["x-api-key"], undefined);
    // That API version refuses the sampling parameters, so the request must never carry them.
    assert.deepEqual(Object.keys(request.body).sort(), ["max_tokens", "messages", "model", "stream", "system", "tools"]);
    assert.equal(request.body.stream, true);
    assert.deepEqual(request.body.system, [{ type: "text", text: "You are the creative director.", cache_control: { type: "ephemeral" } }]);
  });

  test("a rejected key ends the turn with the Settings message and never shows the key", async () => {
    const harness = agentHarness();
    cleanups.push(() => harness.cleanup());
    const requests = await serve((response) => {
      response.writeHead(401, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: `invalid key ${KEY}` } }));
    });
    const turn = await runTurn(harness, "Hello", anthropicModel({ apiKey: KEY }));
    assert.equal(turn.error, "The Anthropic key was rejected. Check it in Settings.");
    assert.equal(requests.length, 1, "a rejected key is not retried");
    assert.ok(!JSON.stringify(turn.events).includes(KEY));
  });

  test("a connection that drops mid-reply ends the turn with an error and is not sent again", async () => {
    const harness = agentHarness();
    cleanups.push(() => harness.cleanup());
    const requests = await serve((response) => {
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      sse(response, [
        START,
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Half a " } },
      ]);
      setTimeout(() => response.destroy(), 50);
    });
    const turn = await runTurn(harness, "Hello", anthropicModel({ apiKey: KEY }));
    assert.ok(turn.error, "the turn reports the failure");
    assert.ok(!turn.error.includes("127.0.0.1"), "the message names no host");
    assert.equal(requests.length, 1);
  });

  test("stopping a turn closes the connection to the model", async () => {
    const controller = new AbortController();
    let closed: Promise<void> | undefined;
    await serve((response) => {
      closed = new Promise((resolve) => response.on("close", resolve));
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      sse(response, [START, { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hi" } }]);
    });
    const seen: string[] = [];
    // The SDK may end an aborted stream quietly or throw; the loop reads the signal either way.
    try {
      for await (const event of anthropicModel({ apiKey: KEY }).stream({ ...params, signal: controller.signal })) {
        seen.push(event.type);
        controller.abort();
      }
    } catch {
      assert.ok(controller.signal.aborted);
    }
    assert.equal(seen[0], "text");
    await closed;
  });
});
