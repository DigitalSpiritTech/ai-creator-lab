/**
 * The four remaining Nano Banana calls of the comparison (B32), one `ONLY=<id>` per invocation in
 * RUN=run-2026-12-17, through the real `paid()` in child processes (`support/compare-harness.ts`):
 * a ledger shaped like the real one (16 done, 89.73 credits admitted, first balances 4426.25 and
 * 4372.24); each call admitted only when admitted + its ceiling is at most 570; the
 * gemini-3-pro-image calls quoted and sent with maxOutputTokens 8192 and Pro 3 unchanged; an old
 * proposal priced without the limit re-priced; the report covering every call while the rows and
 * balances cover only their invocation; the refusal when an earlier call costs enough that the next
 * does not fit; and a truncated answer failed, counted, and never retried.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { type CallRecord, type Ledger, LedgerSchema, SCRIPT_TEXT, admittedCredits } from "../apps/creator/scripts/spike/compare-plan";
import { readEstimateNote } from "@creator-lab/core/domain/spend";
import { openStore } from "@/server/store";

const KEY = "comfyui-PLACEHOLDER-KEY-for-the-harness-0000";
const RUN = "run-2026-12-17";
const harness = new URL("./support/compare-harness.ts", import.meta.url).pathname;
const FOUR = ["image-t2i-router-nano-banana-pro-3-t2i", "image-edit-router-nano-banana-pro-3-edit", "image-t2i-router-nano-banana-pro-t2i", "image-edit-router-nano-banana-pro-edit"];

function run(config: Record<string, unknown>, dir: string): Promise<{ code: number | null; output: string }> {
  const path = join(dir, `config-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(path, JSON.stringify(config));
  return new Promise((done, fail) => {
    const env = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", TMPDIR: process.env.TMPDIR ?? "" } as unknown as NodeJS.ProcessEnv;
    const child = spawn(process.execPath, ["--import", "tsx", "--conditions=react-server", harness, path], { env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
    const limit = setTimeout(() => child.kill("SIGKILL"), 240_000);
    child.on("error", fail);
    child.on("exit", (code) => {
      clearTimeout(limit);
      done({ code, output });
    });
  });
}

function wav(): Buffer {
  const samples = 8000;
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write("RIFF", 0, "latin1");
  buffer.writeUInt32LE(36 + samples * 2, 4);
  buffer.write("WAVEfmt ", 8, "latin1");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(8000, 24);
  buffer.writeUInt32LE(16000, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, "latin1");
  buffer.writeUInt32LE(samples * 2, 40);
  return buffer;
}

/** The 16 calls that ran on December 17, as the real ledger records them (measured where Router reported a cost). */
const DONE: [id: string, step: "images" | "voices", target: "tools" | "router" | "cloud", model: string, ceiling: number, credits: number | null][] = [
  ["image-t2i-router-gpt-image-2.6-flare-t2i", "images", "tools", "router-gpt-image-2.6-flare-t2i", 8, 6.12],
  ["image-t2i-router-gpt-image-2.6-sunburst-t2i", "images", "tools", "router-gpt-image-2.6-sunburst-t2i", 8, 6.12],
  ["image-t2i-z-image-turbo-t2i", "images", "tools", "z-image-turbo-t2i", 7, null],
  ["image-edit-router-gpt-image-2.6-flare-edit", "images", "tools", "router-gpt-image-2.6-flare-edit", 84, 8.98],
  ["image-edit-router-gpt-image-2.6-sunburst-edit", "images", "tools", "router-gpt-image-2.6-sunburst-edit", 84, 8.98],
  ["image-edit-router-gpt-image-2-edit", "images", "tools", "router-gpt-image-2-edit", 84, 11.91],
  ["tts-fish-female", "voices", "router", "fishaudio/s3-pro", 2, 0.6],
  ["tts-fish-male", "voices", "router", "fishaudio/s3-pro", 2, 0.6],
  ["tts-elevenlabs-female", "voices", "router", "elevenlabs/eleven_v4", 7, 3.21],
  ["tts-elevenlabs-male", "voices", "router", "elevenlabs/eleven_v4", 7, 3.21],
  ["stt-fish-fish-female", "voices", "cloud", "FishAudioSpeechToText (transcribe-2-pro)", 5, null],
  ["stt-fish-elevenlabs-female", "voices", "cloud", "FishAudioSpeechToText (transcribe-2-pro)", 5, null],
  ["stt-fish-ad", "voices", "cloud", "FishAudioSpeechToText (transcribe-2-pro)", 5, null],
  ["stt-elevenlabs-fish-female", "voices", "cloud", "ElevenLabsSpeechToText (scribe_v2)", 6, null],
  ["stt-elevenlabs-elevenlabs-female", "voices", "cloud", "ElevenLabsSpeechToText (scribe_v2)", 6, null],
  ["stt-elevenlabs-ad", "voices", "cloud", "ElevenLabsSpeechToText (scribe_v2)", 6, null],
];

/** An empty output folder with the real run's 16 done calls, their files, and a fresh app database. */
async function seed(): Promise<{ dir: string; outDir: string; runDir: string; env: Record<string, string>; log: string }> {
  const dir = mkdtempSync(join(tmpdir(), "compare-only-"));
  const outDir = join(dir, "compare");
  const runDir = join(outDir, RUN);
  for (const folder of ["images", "voices", "transcripts"]) mkdirSync(join(runDir, folder), { recursive: true });
  const calls: Record<string, CallRecord> = {};
  const now = Date.now();
  for (const [id, step, target, model, ceiling, credits] of DONE) {
    let outputs: string[];
    if (step === "images") {
      outputs = [`images/${id}.png`];
      await sharp({ create: { width: 54, height: 96, channels: 3, background: "#406080" } }).png().toFile(join(runDir, outputs[0]));
    } else if (target === "router") {
      outputs = [`voices/${id}.mp3`];
      writeFileSync(join(runDir, outputs[0]), wav());
    } else {
      outputs = [`transcripts/${id}.txt`, `transcripts/${id}.raw.json`];
      const words = SCRIPT_TEXT.split(" ").map((text, index) => ({ text, start: index * 0.1, end: index * 0.1 + 0.08 }));
      writeFileSync(join(runDir, outputs[0]), SCRIPT_TEXT);
      writeFileSync(join(runDir, outputs[1]), JSON.stringify(id.startsWith("stt-fish") ? words : words.flatMap((word) => [{ ...word, type: "word" }, { text: " ", start: word.end, end: word.end, type: "spacing" }])));
    }
    calls[id] = { id, step, target, model, ceilingCredits: ceiling, status: "done", idempotencyKey: `compare-${RUN}-${id}`, providerRef: `ref-${id}`, creditsUsed: credits, startedAt: now - 3_600_000, finishedAt: now - 3_590_000, outputs, message: null, sent: true };
  }
  const ledger: Ledger = { run: RUN, calls, balance: { before: 4426.25, after: 4372.24 }, invocations: [] };
  writeFileSync(join(runDir, "ledger.json"), JSON.stringify(ledger, null, 2));
  assert.equal(admittedCredits([{ folder: RUN, ledger }]), 89.73, "the real ledger's admitted total");
  const appDir = join(dir, "app");
  const app = openStore(appDir);
  app.workspace.update({ monthlyBudgetUsd: 10 }, Date.now());
  app.close();
  const log = join(dir, "calls.jsonl");
  writeFileSync(log, "");
  return { dir, outDir, runDir, log, env: { COMFY_API_KEY: KEY, GENERATION_ALLOWANCE_USD: "10", APP_DATA_DIR: appDir, RUN, BALANCE_SETTLE_MS: "0" } };
}

type Seeded = Awaited<ReturnType<typeof seed>>;
const calls = (log: string) => readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { kind: string; model?: string; body?: string; key?: string });
const ledgerOf = (runDir: string) => LedgerSchema.parse(JSON.parse(readFileSync(join(runDir, "ledger.json"), "utf8")));

async function preflight(seeded: Seeded, only: string, extra: Record<string, unknown> = {}) {
  return run({ outDir: seeded.outDir, log: seeded.log, env: { ...seeded.env, ONLY: only }, quotes: true, ...extra }, seeded.dir);
}

/** One invocation the way the maintainer runs it: the preflight, then CONFIRM_CREDITS with its printed total. */
async function confirmed(seeded: Seeded, only: string, extra: Record<string, unknown> = {}): Promise<{ total: number; output: string; code: number | null }> {
  const first = await preflight(seeded, only, extra);
  assert.equal(first.code, 0, first.output);
  const total = Number(/This run's ceiling total: ([\d.]+) credits/.exec(first.output)?.[1]);
  const second = await run({ outDir: seeded.outDir, log: seeded.log, env: { ...seeded.env, ONLY: only, CONFIRM_CREDITS: String(total) }, quotes: true, ...extra }, seeded.dir);
  return { total, output: second.output, code: second.code };
}

test("the four Nano Banana calls run one at a time in order, each within 570, with Pro quoted and sent at 8192 output tokens", { timeout: 900_000 }, async () => {
  const seeded = await seed();
  const credits = { "vertexai/gemini-nano-banana-pro-3": "14.2", "vertexai/gemini-3-pro-image": "36.1" };
  // An old proposal priced on the body without the limit (764 credits) must not be reused.
  const old = await preflight(seeded, FOUR[2], { credits });
  assert.match(old.output, /This run's ceiling total: 208 credits/);
  const saved = JSON.parse(readFileSync(join(seeded.runDir, "proposals.json"), "utf8")) as Record<string, { estimate: { usd: number; credits: number } }>;
  const variant = saved["router-nano-banana-pro-t2i@maxOutputTokens=8192"];
  assert.ok(variant, "the variant is saved under its own key");
  saved["router-nano-banana-pro-t2i"] = { ...variant, estimate: { ...variant.estimate, usd: 3.633937, credits: 763.13 } };
  delete saved["router-nano-banana-pro-t2i@maxOutputTokens=8192"];
  writeFileSync(join(seeded.runDir, "proposals.json"), JSON.stringify(saved));

  const totals: number[] = [];
  for (const only of FOUR) {
    const outcome = await confirmed(seeded, only, { credits });
    assert.equal(outcome.code, 0, outcome.output);
    totals.push(outcome.total);
    assert.equal(ledgerOf(seeded.runDir).calls[only]?.status, "done", only);
    // The rows cover only this invocation's call.
    const rows = readFileSync(join(seeded.runDir, "verification-rows.md"), "utf8");
    assert.match(rows, new RegExp(`spike compare \\(${only}\\)`));
    assert.equal((rows.match(/spike compare \((image|tts|stt)-/g) ?? []).length, 1, rows);
    assert.match(rows, /this invocation\) \| router \+ cloud \| image-/);
  }
  assert.deepEqual(totals, [259, 259, 208, 210], "Pro 3 at its live range, Pro re-priced on the 8192-token body");
  // B34: the expected reservation applied to these proposals (it is in their notes), yet the 570 cap
  // and the per-image caps counted Router's worst case, the estimate's usd.
  const priced = JSON.parse(readFileSync(join(seeded.runDir, "proposals.json"), "utf8")) as Record<string, { estimate: { usd: number; note: string } }>;
  for (const [key, top, expected] of [
    ["router-nano-banana-pro-3-t2i", 1.229355, 0.06],
    ["router-nano-banana-pro-3-edit", 1.232916, 0.1],
    ["router-nano-banana-pro-t2i@maxOutputTokens=8192", 0.99, 0.26],
    ["router-nano-banana-pro-edit@maxOutputTokens=8192", 1.0, 0.28],
  ] as const) {
    const reading = readEstimateNote(priced[key].estimate.note);
    assert.deepEqual([priced[key].estimate.usd, reading?.kind === "expected" ? reading.expectedUsd : null], [top, expected], key);
  }

  const ledger = ledgerOf(seeded.runDir);
  assert.equal(Object.values(ledger.calls).filter((record) => record.status === "done").length, 20);
  assert.equal(admittedCredits([{ folder: RUN, ledger }]), 190.33, "89.73 + 2 x 14.2 + 2 x 36.1, each at its measured cost");
  assert.deepEqual(ledger.balance, { before: 4426.25, after: 4372.24 }, "the first run's balances are kept");
  assert.equal(ledger.invocations.length, 4);
  for (const [index, entry] of ledger.invocations.entries()) assert.deepEqual([entry.calls, entry.before, entry.after], [[FOUR[index]], 1000, 1000]);

  // What was quoted is what was sent; only gemini-3-pro-image carries the limit.
  const log = calls(seeded.log);
  for (const model of ["vertexai/gemini-3-pro-image", "vertexai/gemini-nano-banana-pro-3"]) {
    const sent = log.filter((entry) => entry.kind === "router" && entry.model === model).map((entry) => entry.body);
    assert.equal(sent.length, 2, `${model} sent twice in all, once per call`);
    const quoted = new Set(log.filter((entry) => entry.kind === "quote" && entry.model === model).map((entry) => entry.body));
    for (const body of sent) {
      assert.ok(quoted.has(body), `${model}: the sent body was quoted`);
      assert.equal(body!.includes('"maxOutputTokens":8192'), model === "vertexai/gemini-3-pro-image", model);
    }
  }

  // The report covers every call in the ledger, and every link resolves.
  const html = readFileSync(join(seeded.runDir, "index.html"), "utf8");
  for (const id of Object.keys(ledger.calls)) assert.ok(html.includes(id) || html.includes(ledger.calls[id].model), id);
  assert.equal(html.split('class="card transcript"').length - 1, 6);
  for (const link of [...html.matchAll(/(?:src|href)="([^"#][^"]*)"/g)].map((match) => decodeURIComponent(match[1]))) assert.ok(existsSync(join(seeded.runDir, link)), link);
  assert.match(html, /Later invocation .*image-edit-router-nano-banana-pro-edit\): balance before 1000, after 1000/);
});

test("a call is refused when an earlier one cost enough that it no longer fits, and a truncated answer is failed, counted and never retried", { timeout: 900_000 }, async () => {
  const seeded = await seed();
  const credits = { "vertexai/gemini-nano-banana-pro-3": "250", "vertexai/gemini-3-pro-image": "9.1" };
  assert.equal((await confirmed(seeded, FOUR[0], { credits })).code, 0);
  // 89.73 + 250 = 339.73 admitted; Pro 3 edit's 259 would make 598.73.
  const refused = await preflight(seeded, FOUR[1], { credits });
  assert.equal(refused.code, 1);
  assert.match(refused.output, /598\.73 credits \(339\.73 already admitted across all run folders, 259 to run\), over the session cap of 570\. Nothing was sent\./);
  assert.equal(ledgerOf(seeded.runDir).calls[FOUR[1]], undefined, "nothing recorded for the refused call");

  // Pro from text still fits (339.73 + 208 = 547.73) and comes back truncated: MAX_TOKENS, no image.
  const truncated = await confirmed(seeded, FOUR[2], { credits, truncate: "vertexai/gemini-3-pro-image" });
  assert.equal(truncated.code, 2, truncated.output);
  const record = ledgerOf(seeded.runDir).calls[FOUR[2]]!;
  assert.equal(record.status, "failed");
  assert.equal(record.creditsUsed, 9.1, "counted at what Router charged");
  assert.match(record.message ?? "", /no image: a truncated or empty answer; counted, not retried/);
  assert.equal(admittedCredits([{ folder: RUN, ledger: ledgerOf(seeded.runDir) }]), 348.83);
  const again = await confirmed(seeded, FOUR[2], { credits, truncate: "vertexai/gemini-3-pro-image" });
  assert.match(again.output, /failed earlier .*not retried/);
  assert.equal(again.total, 0);
  assert.equal(calls(seeded.log).filter((entry) => entry.kind === "router" && entry.model === "vertexai/gemini-3-pro-image").length, 1, "never sent again");
});
