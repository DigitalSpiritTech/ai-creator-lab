/**
 * The comparison's paid run end to end, offline (B32): the real `paid()` in child processes
 * (`support/compare-harness.ts`) with a placeholder key and fake Router, Cloud, balance, and network,
 * against an empty output folder and a fresh app database. The preflight spends nothing; the
 * confirmed run is killed mid-image, mid-speech and mid-transcription and resumed each time; at the
 * end all 20 calls are done, every output and report link is on disk, the word times of both
 * providers' real shapes are read, nothing was submitted twice, the cap accepted every resume, and
 * the key appears in no output or file.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { LedgerSchema } from "../apps/creator/scripts/spike/compare-plan";
import { openStore } from "@/server/store";

const KEY = "comfyui-PLACEHOLDER-KEY-for-the-harness-0000";
const harness = new URL("./support/compare-harness.ts", import.meta.url).pathname;

interface Outcome {
  code: number | null;
  output: string;
}

function run(config: Record<string, unknown>, dir: string, killOnMarker?: string): Promise<Outcome> {
  const path = join(dir, `config-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(path, JSON.stringify(config));
  return new Promise((done, fail) => {
    // A minimal environment: no key or allowance from the test's own environment reaches the child.
    const childEnv: NodeJS.ProcessEnv = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", TMPDIR: process.env.TMPDIR ?? "" } as unknown as NodeJS.ProcessEnv;
    const child = spawn(process.execPath, ["--import", "tsx", "--conditions=react-server", harness, path], { env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
    const timer = killOnMarker
      ? setInterval(() => {
          if (existsSync(killOnMarker)) child.kill("SIGKILL");
        }, 50)
      : undefined;
    const limit = setTimeout(() => child.kill("SIGKILL"), 240_000);
    child.on("error", fail);
    child.on("exit", (code) => {
      if (timer) clearInterval(timer);
      clearTimeout(limit);
      done({ code, output });
    });
  });
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

test("the paid run completes all 20 calls, survives kills mid-image, mid-speech and mid-transcription, and never submits twice", { timeout: 900_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "compare-e2e-"));
  const outDir = join(dir, "compare");
  const appDir = join(dir, "app");
  const app = openStore(appDir);
  app.workspace.update({ monthlyBudgetUsd: 10 }, Date.now());
  app.close();
  const log = join(dir, "calls.jsonl");
  writeFileSync(log, "");
  const env = { COMFY_API_KEY: KEY, GENERATION_ALLOWANCE_USD: "10", APP_DATA_DIR: appDir, RUN: "e2e", BALANCE_SETTLE_MS: "0" };
  const outputs: string[] = [];
  const calls = () => readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { kind: string; model?: string; key?: string; id?: string; keyed?: boolean });
  const marker = (name: string) => `${log}.hang-${name.replace(/[^\w.-]+/g, "_")}`;

  /** The preflight, then the confirmed run with the total it printed. */
  async function confirmed(extra: Record<string, string>, hang?: string): Promise<Outcome> {
    const before = calls().length;
    const preflight = await run({ outDir, log, env: { ...env, ...extra } }, dir);
    outputs.push(preflight.output);
    assert.equal(preflight.code, 0, preflight.output);
    assert.equal(calls().length, before, "the preflight sends nothing");
    const total = /This run's ceiling total: ([\d.]+) credits/.exec(preflight.output)?.[1];
    assert.ok(total, preflight.output);
    assert.match(preflight.output, /Preflight only: nothing was sent/);
    const outcome = await run({ outDir, log, env: { ...env, ...extra, CONFIRM_CREDITS: total }, hang }, dir, hang ? marker(hang) : undefined);
    outputs.push(outcome.output);
    assert.doesNotMatch(outcome.output, /session cap|does not match|FAILED/, outcome.output);
    return outcome;
  }

  const first = await confirmed({}, "router:openai/gpt-image-2.6-flare");
  assert.equal(first.code, null, "killed mid-image");
  const second = await confirmed({}, "router:fishaudio/s3-pro");
  assert.equal(second.code, null, "killed mid-speech");
  assert.equal((await confirmed({}, "cloud-wait:stt-fish-elevenlabs-female")).code, null, "killed mid-transcription");
  // The killed speech call is uncertain: never resent by itself, only when named.
  const named = await confirmed({ RESEND_UNCERTAIN: "tts-fish-female" });
  assert.equal(named.code, 0, named.output);

  const runDir = join(outDir, "e2e");
  const ledger = LedgerSchema.parse(JSON.parse(readFileSync(join(runDir, "ledger.json"), "utf8")));
  const records = Object.values(ledger.calls);
  assert.equal(records.length, 20);
  assert.deepEqual(records.filter((record) => record.status !== "done").map((record) => `${record.id}: ${record.status} ${record.message}`), []);
  for (const record of records) for (const file of record.outputs) assert.ok(existsSync(join(runDir, file)), `${record.id} ${file}`);

  // Nothing submitted twice: one idempotency key per image and per speech call, one Cloud submit per job.
  const log2 = calls();
  const routerKeys = new Set(log2.filter((entry) => entry.kind === "router").map((entry) => entry.key));
  assert.equal(routerKeys.size, 13, "9 Router images and 4 reads, each under one key (Z-Image runs on Cloud)");
  const ttsKeys = log2.filter((entry) => entry.kind === "router" && /^compare-e2e-tts-/.test(entry.key ?? "")).map((entry) => entry.key);
  assert.deepEqual([...new Set(ttsKeys)].sort(), ["compare-e2e-tts-elevenlabs-female", "compare-e2e-tts-elevenlabs-male", "compare-e2e-tts-fish-female", "compare-e2e-tts-fish-male"]);
  const submits = log2.filter((entry) => entry.kind === "cloud-submit").map((entry) => entry.id);
  assert.equal(submits.length, new Set(submits).size, `no Cloud job submitted twice: ${submits.join(", ")}`);
  assert.equal(submits.filter((id) => id?.startsWith("stt|")).length, 6);
  assert.equal(submits.filter((id) => id?.startsWith("img|")).length, 1, "Z-Image submitted once");
  assert.ok(log2.filter((entry) => entry.kind === "cloud-submit" && entry.id?.startsWith("stt|")).every((entry) => entry.keyed), "partner nodes get the key per submit");
  assert.ok(log2.some((entry) => entry.kind === "cloud-get" && entry.id === "stt|stt-fish-elevenlabs-female"), "the killed transcription was collected, not resubmitted");

  // The report: every link resolves, and both providers' word times were read.
  const html = readFileSync(join(runDir, "index.html"), "utf8");
  const links = [...html.matchAll(/(?:src|href)="([^"#][^"]*)"/g)].map((match) => decodeURIComponent(match[1]));
  assert.equal(links.length, 26, "10 images, 4 voices, 6 transcript players, 6 raw word lists");
  for (const link of links) assert.ok(existsSync(join(runDir, link)), link);
  assert.doesNotMatch(html, /word times not read|PLACEHOLDER/);
  const cards = html.split('class="card transcript"').slice(1);
  assert.equal(cards.length, 6);
  for (const card of cards) assert.ok((card.match(/class="word"/g) ?? []).length >= 7, card.slice(0, 120));
  assert.match(outputs.at(-1)!, /Report: \/.*\/e2e\/index\.html/);

  // The key is in no output and no file.
  for (const text of outputs) assert.ok(!text.includes(KEY), "key in output");
  for (const file of walk(dir).filter((path) => !path.includes("config-"))) assert.ok(!readFileSync(file).includes(KEY), `key in ${file}`);
});
