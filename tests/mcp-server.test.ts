/**
 * The MCP server in-process over the SDK's in-memory transport, on a temp data directory with the
 * mock executor. No network, no credits.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterEach, describe, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { APPROVE_AND_GENERATE, createMcpServer, mcpPermissions } from "@/server/mcp/server";
import { INTERNAL_TOOLS, ROSTER_TOOLS, TOOLS, type ToolContext, createGenerationContext } from "@/server/tools";
import { clock, generateAssets, seedProject, tempStore } from "./support/domain-fixtures";

const workflowsDir = fileURLToPath(new URL("../packages/recipes/workflows", import.meta.url));
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function connect(permissions: { spend: boolean; delete: boolean } = { spend: true, delete: false }) {
  const context = tempStore();
  cleanups.push(context.cleanup);
  const now = clock();
  const tools: ToolContext = { store: context.store, now, newId: randomUUID, generation: createGenerationContext(context.store, { workflowsDir }) };
  const lines: string[] = [];
  const server = createMcpServer(tools, { log: (line) => lines.push(line), permissions });
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(async () => {
    await client.close();
    await server.close();
  });
  return { ...context, now, client, lines, project: seedProject(context.store, now) };
}

function json(result: unknown): unknown {
  const [first] = (result as { content: { type: string; text: string }[] }).content;
  assert.equal(first.type, "text");
  return JSON.parse(first.text);
}

describe("MCP server", () => {
  test("lists every roster tool plus approve_and_generate when spending is allowed, never the internal name, and no deletion by default", async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    assert.ok(TOOLS.length >= 22);
    // The 40 core tools first, then the installed plugins' tools.
    const expected = ROSTER_TOOLS.filter((tool) => tool.name !== "delete_asset_everywhere").map((tool) => tool.name);
    assert.deepEqual(expected.slice(0, TOOLS.length - 1), TOOLS.filter((tool) => tool.name !== "delete_asset_everywhere").map((tool) => tool.name));
    assert.equal(tools.length, expected.length + 1);
    assert.deepEqual(tools.map((tool) => tool.name), [...expected, APPROVE_AND_GENERATE]);
    for (const internal of INTERNAL_TOOLS) assert.equal(tools.some((tool) => tool.name === internal.name), false);
    const gate = tools.find((tool) => tool.name === APPROVE_AND_GENERATE)!;
    assert.match(gate.description ?? "", /Spends Comfy credits\. This is the human's approval step/);
    assert.equal(gate.inputSchema.type, "object");
    assert.ok(tools.every((tool) => tool.inputSchema.type === "object" && (tool.description ?? "").length > 20));
  });

  test("without MCP_ALLOW_SPEND and MCP_ALLOW_DELETE, spending and deleting are neither listed nor callable", async () => {
    const { client, project } = await connect({ spend: false, delete: false });
    const { tools } = await client.listTools();
    assert.equal(tools.some((tool) => tool.name === APPROVE_AND_GENERATE || tool.name === "delete_asset_everywhere"), false);
    // Choosing a character's voice spends nothing, so it needs neither flag.
    assert.ok(tools.some((tool) => tool.name === "set_character_voice"));
    const noCharacter = await client.callTool({ name: "set_character_voice", arguments: { characterId: project.id, voice: null } });
    assert.equal(noCharacter.isError, true);
    assert.match(JSON.stringify(noCharacter.content), /could not be found/);
    const refused = await client.callTool({ name: APPROVE_AND_GENERATE, arguments: { proposal: {} } });
    assert.equal(refused.isError, true);
    assert.match(JSON.stringify(refused.content), /no tool named approve_and_generate/);
    const noDelete = await client.callTool({ name: "delete_asset_everywhere", arguments: { assetId: project.id, confirm: true } });
    assert.equal(noDelete.isError, true);
    const { tools: allowed } = await (await connect({ spend: true, delete: true })).client.listTools();
    assert.ok(allowed.some((tool) => tool.name === "delete_asset_everywhere") && allowed.some((tool) => tool.name === APPROVE_AND_GENERATE));
    assert.deepEqual(mcpPermissions({ MCP_ALLOW_SPEND: "1" }), { spend: true, delete: false });
    assert.deepEqual(mcpPermissions({}), { spend: false, delete: false });
  });

  test("get_project_state, propose_candidates, and approve_and_generate run through callTool", async () => {
    const { client, project, lines } = await connect();
    const state = json(await client.callTool({ name: "get_project_state", arguments: { projectId: project.id } })) as { project: { name: string } };
    assert.equal(state.project.name, project.name);

    const proposal = json(
      await client.callTool({
        name: "propose_candidates",
        arguments: { projectId: project.id, capability: "text_to_image", prompt: "Avery Lane portrait, head turned about thirty degrees.", count: 2 },
      }),
    ) as { recipeId: string; estimate: { kind: string } };
    assert.equal(proposal.recipeId, "mock-text-to-image");
    assert.equal(proposal.estimate.kind, "free");

    const generated = json(await client.callTool({ name: APPROVE_AND_GENERATE, arguments: { proposal, wait: true } })) as { results: { outcome: string }[] };
    assert.deepEqual(generated.results.map((result) => result.outcome), ["completed", "completed"]);

    const invalid = await client.callTool({ name: "save_brief", arguments: { projectId: "nope" } });
    assert.equal(invalid.isError, true);
    assert.equal((json(invalid) as { code: string }).code, "invalid");
    const unknown = await client.callTool({ name: "submit_proposal", arguments: { proposal } });
    assert.equal(unknown.isError, true, "the internal name is not callable over MCP");
    assert.deepEqual(lines.slice(0, 3), ["[mcp] get_project_state: ok", "[mcp] propose_candidates: ok", `[mcp] ${APPROVE_AND_GENERATE}: ok`]);
    assert.ok(lines.every((line) => !line.includes("Avery")), "logs carry no inputs");
  });

  test("the Quick Ad over MCP, as in docs/MCP.md: start_quick_ad, two approve_and_generate calls, two approvals, and the export", async () => {
    const { client, project, lines } = await connect();
    const { tools } = await client.listTools();
    assert.ok(tools.some((tool) => tool.name === "start_quick_ad"), "the Quick Ad tool is offered with or without spending");
    const call = async <T,>(name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args });
      assert.notEqual(result.isError, true, `${name}: ${JSON.stringify(result.content)}`);
      return json(result) as T;
    };
    const started = await call<{ content: { id: string } }>("start_quick_ad", {
      projectId: project.id,
      brief: { productSummary: "Ridgeline 32 oz insulated bottle, keeps drinks cold 24 hours", audience: "Commuters who leave a drink in the car, on TikTok" },
    });
    const contentId = started.content.id;
    const frame = await call<{ count: number }>("compose_still", { contentId, beatIndex: 1 });
    assert.equal(frame.count, 1);
    const frames = await call<{ results: { assetIds: string[] }[] }>(APPROVE_AND_GENERATE, { proposal: frame, wait: true });
    await call("approve", { kind: "still", contentId, beatIndex: 1, assetId: frames.results[0].assetIds[0] });
    const clip = await call<object>("generate_clip", { contentId, beatIndex: 1 });
    const clips = await call<{ results: { assetIds: string[] }[] }>(APPROVE_AND_GENERATE, { proposal: clip, wait: true });
    await call("approve", { kind: "clip", contentId, beatIndex: 1, assetId: clips.results[0].assetIds[0] });
    const exported = await call<{ export: { status: string }; asset: { width: number; height: number } }>("assemble_ad", { contentId, captions: true });
    assert.equal(exported.export.status, "completed");
    assert.deepEqual([exported.asset.width, exported.asset.height], [1080, 1920]);
    assert.deepEqual(
      lines.map((line) => line.replace("[mcp] ", "").replace(": ok", "")),
      ["start_quick_ad", "compose_still", APPROVE_AND_GENERATE, "approve", "generate_clip", APPROVE_AND_GENERATE, "approve", "assemble_ad"],
    );
  });

  test("project state and asset files are readable as resources", async () => {
    const { client, project, store, now } = await connect();
    const { resourceTemplates } = await client.listResourceTemplates();
    assert.deepEqual(resourceTemplates.map((template) => template.uriTemplate), ["project://{id}/state", "asset://{id}"]);
    const { resources } = await client.listResources();
    assert.deepEqual(resources.map((resource) => resource.uri), [`project://${project.id}/state`]);

    const { assetIds } = await generateAssets(store, now, { projectId: project.id });
    const stateRead = await client.readResource({ uri: `project://${project.id}/state` });
    const [stateContent] = stateRead.contents as { mimeType: string; text: string }[];
    assert.equal(stateContent.mimeType, "application/json");
    assert.ok((JSON.parse(stateContent.text) as { assets: { id: string }[] }).assets.some((asset) => asset.id === assetIds[0]));

    const asset = store.assets.getRequired(assetIds[0]);
    const fileRead = await client.readResource({ uri: `asset://${asset.id}` });
    const [file] = fileRead.contents as { mimeType: string; blob: string }[];
    assert.equal(file.mimeType, "image/png");
    assert.equal(Buffer.from(file.blob, "base64").toString(), `image-${asset.provenance.source === "generated" ? asset.provenance.jobId : ""}-0`);

    await assert.rejects(client.readResource({ uri: `asset://${randomUUID()}` }), /could not be found/);
    await assert.rejects(client.readResource({ uri: "file:///etc/passwd" }), /project:\/\/\{id\}\/state or asset:\/\/\{id\}/);
  });
});
