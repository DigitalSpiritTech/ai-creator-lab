/**
 * The model comparison spike (`npm run spike:compare`) offline: the plan and its ceilings, every
 * refusal before a paid call (zero allowance, no data folder, no app database, over budget, no
 * matching CONFIRM_CREDITS), resuming a run without paying twice, no voice-creation request, the
 * word error count, the providers' word lists, the graphs and bodies, and the report's escaping.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkAgainstSchema, requestBodySchema } from "@creator-lab/core/catalog";
import { parseTranscript } from "@creator-lab/core/domain/transcript";
import { ROUTER_RECIPES, WORKFLOW_META } from "@creator-lab/recipes/defaults";
import { graphProblems, sttGraph, ttsBody } from "../apps/creator/scripts/spike/compare-audio";
import {
  type CallRecord,
  IMAGE_RECIPES,
  type Ledger,
  SCRIPT_TEXT,
  VOICES,
  budgetDecision,
  comparableWords,
  confirmDecision,
  SESSION_CAP_CREDITS,
  selectCalls,
  sessionCapDecision,
  admittedCredits,
  repeatDecision,
  VOICE_CREATION_MARKERS,
  environmentRefusal,
  ledgerCredits,
  monthShare,
  nextAction,
  parseSteps,
  planCalls,
  planTable,
  planTotals,
  shareNotes,
  utcMonthStart,
  wordErrors,
  wrapProviderWords,
} from "../apps/creator/scripts/spike/compare-plan";
import { escapeHtml, renderReport, safeRelative, type ReportData } from "../apps/creator/scripts/spike/compare-report";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/router/${name}`, import.meta.url), "utf8")).document;
const ceilingUsd = (id: string) => ROUTER_RECIPES.find((recipe) => recipe.id === id)?.ceilingUsd ?? WORKFLOW_META[id]?.ceilingUsd ?? 0;
const policy = { remainingUsd: 10, ceilingUsd: 20, ceilingSpentUsd: 8, ceilingReservedUsd: 2 };

function record(patch: Partial<CallRecord> & Pick<CallRecord, "id" | "target">): CallRecord {
  return {
    step: "voices",
    model: "m",
    ceilingCredits: 5,
    status: "submitting",
    idempotencyKey: `compare-run-${patch.id}`,
    providerRef: null,
    creditsUsed: null,
    startedAt: Date.UTC(2026, 11, 17),
    finishedAt: null,
    outputs: [],
    message: null,
    sent: true,
    ...patch,
  };
}

test("steps default to images and voices; anything else, clone included, is refused", () => {
  assert.deepEqual(parseSteps(undefined), ["images", "voices"]);
  assert.deepEqual(parseSteps(" "), ["images", "voices"]);
  assert.deepEqual(parseSteps("voices"), ["voices"]);
  assert.deepEqual(parseSteps("voices, images"), ["images", "voices"]);
  assert.throws(() => parseSteps("images,video"), /Unknown step video/);
  assert.throws(() => parseSteps("clone"), /Unknown step clone/);
});

test("the plan has every call the steps make, each with a ceiling, and the table carries the totals", () => {
  const calls = planCalls({ steps: ["images", "voices"], imageCeilingUsd: ceilingUsd, adSeconds: 18.18 });
  const images = calls.filter((call) => call.step === "images");
  assert.deepEqual(images.map((call) => call.model), [...IMAGE_RECIPES.text_to_image, ...IMAGE_RECIPES.image_edit]);
  assert.ok(images.every((call) => call.target === "tools" && call.ceilingCredits > 0));
  assert.equal(images.find((call) => call.model === "router-gpt-image-2.6-flare-edit")!.ceilingCredits, 84, "0.40 USD at 210 credits per USD");
  assert.equal(images.find((call) => call.model === "z-image-turbo-t2i")!.ceilingCredits, 7);
  const voices = calls.filter((call) => call.step === "voices");
  assert.equal(voices.filter((call) => call.target === "router").length, 4, "two voices on each provider");
  assert.equal(voices.filter((call) => call.target === "cloud").length, 6, "two transcription models over three recordings");
  assert.deepEqual(calls.find((call) => call.id === "stt-elevenlabs-fish-female")!.needs, ["tts-fish-female"], "each model hears the other provider's voice too");
  assert.deepEqual(calls.find((call) => call.id === "stt-fish-ad")!.needs, []);
  const { byStep, total } = planTotals(calls);
  assert.equal(total, Object.values(byStep).reduce((sum, value) => sum + value, 0));
  const table = planTable(calls);
  assert.match(table, /\| images total \| .* \| 519 \|/);
  assert.match(table, new RegExp(`\\| all steps \\| .* \\| ${total} \\|`));
  assert.equal(new Set(calls.map((call) => call.id)).size, calls.length, "call ids are unique (they key the ledger)");
  assert.equal(total, 570);
});

test("no planned call, body, or graph reaches a voice-creation node or route", () => {
  const sent = JSON.stringify([planCalls({ steps: ["images", "voices"], imageCeilingUsd: ceilingUsd, adSeconds: 18 }), VOICES.map((voice) => ttsBody(voice, SCRIPT_TEXT)), sttGraph("fish", "p"), sttGraph("elevenlabs", "p")]);
  for (const marker of VOICE_CREATION_MARKERS) assert.ok(!sent.includes(marker), marker);
});

test("one run's ceilings may not pass the 570-credit session cap; over it the run is refused, never trimmed", () => {
  assert.equal(SESSION_CAP_CREDITS, 570);
  const calls = planCalls({ steps: ["images", "voices"], imageCeilingUsd: ceilingUsd, adSeconds: 18 });
  assert.equal(calls.length, 20);
  assert.deepEqual(sessionCapDecision(0, planTotals(calls).total), { ok: true }, "the approved plan (570) fits exactly");
  assert.deepEqual(sessionCapDecision(0, 570), { ok: true });
  const over = sessionCapDecision(0, 571);
  assert.equal(over.ok, false, "571, for example after a live quote, is refused");
  assert.match(!over.ok ? over.reason : "", /571 credits .* across all run folders.* over the session cap of 570\. Nothing was sent\./);
  assert.equal(sessionCapDecision(520, 51).ok, false, "calls already admitted count on a resume");
  assert.deepEqual(sessionCapDecision(519, 51), { ok: true });
  const chosen = selectCalls(calls, "tts-fish-female, stt-fish-ad");
  assert.deepEqual(chosen.map((call) => call.id), ["tts-fish-female", "stt-fish-ad"]);
  assert.equal(selectCalls(calls, undefined).length, calls.length);
  assert.throws(() => selectCalls(calls, "tts-fish-female,clone-fish"), /not in the plan: clone-fish/);
});

test("a second run folder cannot get past the cap or repeat a call admitted in another folder", () => {
  const ledger = (calls: CallRecord[]): Ledger => ({ run: "r", balance: { before: null, after: null }, invocations: [], calls: Object.fromEntries(calls.map((call) => [call.id, call])) });
  const first = {
    folder: "run-2026-12-17",
    ledger: ledger([
      record({ id: "image-edit-router-gpt-image-2-edit", target: "tools", step: "images", status: "done", ceilingCredits: 84 }),
      record({ id: "tts-fish-female", target: "router", status: "done", creditsUsed: 1.1 }),
      record({ id: "stt-fish-ad", target: "cloud", status: "failed", ceilingCredits: 5 }),
      record({ id: "stt-elevenlabs-ad", target: "cloud", ceilingCredits: 6 }),
      record({ id: "tts-elevenlabs-male", target: "router", status: "failed", sent: false, ceilingCredits: 7 }),
      record({ id: "stt-fish-fish-female", target: "cloud", status: "skipped", sent: false, ceilingCredits: 5 }),
    ]),
  };
  // Done (ceiling or measured), failed after sending, and uncertain count; refused-before-send and skipped do not.
  assert.equal(admittedCredits([first]), 96.1);
  const second = { folder: "run-new", ledger: ledger([]) };
  const cap = sessionCapDecision(admittedCredits([first, second]), 570 - 84);
  assert.equal(cap.ok, false, "a new RUN name does not reset the cap");
  const repeat = repeatDecision("run-new", ["tts-fish-female", "tts-elevenlabs-male", "stt-fish-fish-female", "stt-elevenlabs-ad"], [first, second]);
  assert.equal(repeat.ok, false);
  assert.match(!repeat.ok ? repeat.reason : "", /tts-fish-female \(RUN=run-2026-12-17\), stt-elevenlabs-ad \(RUN=run-2026-12-17\)\. Resume that folder with RUN/);
  assert.deepEqual(repeatDecision("run-new", ["tts-elevenlabs-male", "stt-fish-fish-female"], [first, second]), { ok: true }, "never admitted, so allowed once");
  assert.deepEqual(repeatDecision("run-2026-12-17", ["stt-elevenlabs-ad"], [first, second]), { ok: true }, "resuming the same folder is fine");
});

test("a paid run stops after the preflight unless CONFIRM_CREDITS equals the printed ceiling total", () => {
  const preflight = confirmDecision(undefined, 570);
  assert.equal(preflight.ok, false);
  assert.match(!preflight.ok ? preflight.reason : "", /Preflight only: nothing was sent.*CONFIRM_CREDITS=570/);
  assert.equal(confirmDecision(" ", 570).ok, false);
  const stale = confirmDecision("628", 570);
  assert.match(!stale.ok ? stale.reason : "", /does not match .* 570 credits.*Nothing was sent/);
  assert.equal(confirmDecision("yes", 570).ok, false);
  assert.deepEqual(confirmDecision("570", 570), { ok: true });
  assert.deepEqual(confirmDecision("51.5", 51.5), { ok: true });
});

test("a paid run is refused before any network call without APP_DATA_DIR, its database, the allowance, the key, or with another base URL", () => {
  const ok = { allowanceUsd: 5, appDataDir: "/data", appDatabaseFound: true, apiKeyPresent: true, baseUrl: "" };
  assert.equal(environmentRefusal(ok), null);
  assert.match(environmentRefusal({ ...ok, appDataDir: undefined })!, /data folder is not known \(set APP_DATA_DIR\)/);
  assert.match(environmentRefusal({ ...ok, appDataDir: "  " })!, /set APP_DATA_DIR/);
  assert.match(environmentRefusal({ ...ok, appDatabaseFound: false })!, /No app database/);
  assert.match(environmentRefusal({ ...ok, allowanceUsd: 0 })!, /allowance is not above zero/);
  assert.match(environmentRefusal({ ...ok, apiKeyPresent: false })!, /COMFY_API_KEY/);
  assert.match(environmentRefusal({ ...ok, baseUrl: "http://127.0.0.1:8189" })!, /COMFY_BASE_URL blank/);
  for (const refusal of [environmentRefusal({ ...ok, appDataDir: undefined }), environmentRefusal({ ...ok, allowanceUsd: 0 })]) assert.match(refusal!, /Nothing was sent/);
});

test("the remaining ceilings plus this spike's earlier calls must fit the app's month, or nothing is sent", () => {
  // 10 USD left is 2,100 credits.
  assert.deepEqual(budgetDecision({ policy, earlierCredits: 0, remainingCeilingCredits: 628 }), { ok: true, budgetCredits: 2100 });
  assert.deepEqual(budgetDecision({ policy, earlierCredits: 1500, remainingCeilingCredits: 600 }), { ok: true, budgetCredits: 600 });
  const over = budgetDecision({ policy, earlierCredits: 1500, remainingCeilingCredits: 601 });
  assert.equal(over.ok, false);
  assert.match(!over.ok ? over.reason : "", /601 credits of ceilings; this month leaves 600 .*less 1500 already used by this spike.*Nothing was sent/);
  const spent = budgetDecision({ policy: { ...policy, remainingUsd: 0 }, earlierCredits: 0, remainingCeilingCredits: 1 });
  assert.equal(spent.ok, false);
});

test("the month share notes 50 and 80 percent of the operator ceiling at worst case, counting the spike", () => {
  assert.equal(monthShare(policy, 0), 50);
  assert.deepEqual(shareNotes(50), ["NOTE: past 50 percent of this month's operator ceiling."]);
  // 10 USD spent or reserved plus 1,260 credits (6 USD) of the spike is 16 of 20 USD.
  assert.equal(monthShare(policy, 1260), 80);
  assert.deepEqual(shareNotes(monthShare(policy, 1260)), ["NOTE: past 80 percent of this month's operator ceiling.", "NOTE: past 50 percent of this month's operator ceiling."]);
  assert.deepEqual(shareNotes(49), []);
  // The monthly budget counts expected costs (B34), so its totals and limit are not what the notes measure.
  const budgetSide = { ...policy, effectiveLimitUsd: 100, spentUsd: 1, reservedUsd: 0 };
  assert.equal(monthShare(budgetSide, 0), 50);
  assert.equal(monthShare({ ...policy, ceilingUsd: 0 }, 0), 100);
});

test("resuming a run never pays twice: finished and failed calls are skipped, uncertain ones wait for the maintainer, saved Cloud jobs are collected", () => {
  assert.deepEqual(nextAction(undefined), { kind: "submit" });
  assert.equal(nextAction(record({ id: "tts-fish-female", target: "router", status: "done", creditsUsed: 1.2 })).kind, "skip");
  const failed = nextAction(record({ id: "tts-elevenlabs-male", target: "router", status: "failed", message: "refused: 400" }));
  assert.equal(failed.kind, "skip");
  assert.match(failed.kind === "skip" ? failed.reason : "", /not retried/);
  // A Router call that left the process without an answer: never resent by itself.
  const lost = record({ id: "tts-fish-male", target: "router" });
  const uncertain = nextAction(lost);
  assert.equal(uncertain.kind, "uncertain");
  assert.match(uncertain.kind === "uncertain" ? uncertain.reason : "", /RESEND_UNCERTAIN=tts-fish-male/);
  assert.deepEqual(nextAction(lost, ["tts-fish-male"]), { kind: "submit" }, "named by the maintainer: resent under the same key");
  assert.equal(nextAction(lost, ["other"]).kind, "uncertain");
  // A Cloud job whose id was saved right after submit is collected, which is free.
  assert.deepEqual(nextAction(record({ id: "stt-fish-ad", target: "cloud", status: "submitted", providerRef: "job-1" })), { kind: "collect" });
  assert.deepEqual(nextAction(record({ id: "stt-fish-ad", target: "cloud", providerRef: "job-1" })), { kind: "collect" });
  // No job id saved: it may exist on Cloud, so it is not sent again, even when named.
  assert.equal(nextAction(record({ id: "stt-elevenlabs-ad", target: "cloud" }), ["stt-elevenlabs-ad"]).kind, "uncertain");
  // An image resubmits its saved proposal; the app finds the job by its request id and resumes it.
  assert.deepEqual(nextAction(record({ id: "image-edit-router-gpt-image-2-edit", target: "tools", step: "images" })), { kind: "collect" });
  assert.deepEqual(nextAction(record({ id: "stt-fish-fish-female", target: "cloud", status: "skipped", sent: false })), { kind: "submit" }, "a call skipped before sending may run later");
});

test("the ledger counts what may have been spent: measured where known, else the ceiling; not-sent and skipped calls count nothing", () => {
  const december = Date.UTC(2026, 11, 17);
  const ledger: Ledger = {
    run: "r",
    balance: { before: null, after: null },
    invocations: [],
    calls: {
      a: record({ id: "a", target: "router", status: "done", creditsUsed: 1.25 }),
      b: record({ id: "b", target: "cloud", status: "done", ceilingCredits: 6 }),
      c: record({ id: "c", target: "router", ceilingCredits: 7 }),
      d: record({ id: "d", target: "router", status: "failed", sent: false, ceilingCredits: 7 }),
      e: record({ id: "e", target: "cloud", status: "skipped", sent: false }),
      f: record({ id: "f", target: "router", status: "done", creditsUsed: 9, startedAt: Date.UTC(2026, 10, 30) }),
    },
  };
  assert.equal(ledgerCredits(ledger), 23.25);
  assert.equal(ledgerCredits(ledger, utcMonthStart(december)), 14.25, "only this UTC month");
  assert.equal(utcMonthStart(Date.UTC(2026, 11, 31, 23, 59)), Date.UTC(2026, 11, 1));
});

test("word errors count against the script, with spelled numbers matching digits", () => {
  assert.deepEqual(comparableWords("Twenty-four hours, seven a.m."), ["24", "hours", "7", "am"]);
  assert.deepEqual(comparableWords("twenty four"), ["24"]);
  assert.equal(wordErrors(SCRIPT_TEXT, SCRIPT_TEXT).errors, 0);
  assert.equal(wordErrors(SCRIPT_TEXT, SCRIPT_TEXT.replace("24", "twenty-four").replace("seven", "7")).errors, 0);
  // "it is" heard as "it's" (one substitution and one missing word), a wrong number, an extra word.
  const heard = wordErrors("it is still cold after 24 hours", "it's still cold after 20 hours today");
  assert.deepEqual(heard, { referenceWords: 7, substitutions: 2, deletions: 1, insertions: 1, errors: 4 });
  const missing = wordErrors("fits the cup holder too", "fits the holder");
  assert.deepEqual([missing.deletions, missing.errors], [2, 2]);
});

test("the providers' bare word arrays become transcripts; ElevenLabs spacing entries are dropped", () => {
  const fish = wrapProviderWords("fish", JSON.stringify([{ text: "Okay,", start: 0.1, end: 0.4 }, { text: "so", start: 0.45, end: 0.6 }]), "Okay, so");
  assert.deepEqual(parseTranscript(fish, 1).words.map((word) => word.text), ["Okay,", "so"]);
  const eleven = wrapProviderWords(
    "elevenlabs",
    JSON.stringify([
      { text: "Okay,", start: 0.1, end: 0.4, type: "word", logprob: -0.1 },
      { text: " ", start: 0.4, end: 0.45, type: "spacing" },
      { text: "(laughs)", start: 0.45, end: 0.5, type: "audio_event" },
      { text: "so", start: 0.5, end: 0.6, type: "word" },
    ]),
    "Okay, so",
  );
  assert.deepEqual(eleven.words.map((word) => word.word), ["Okay,", "so"]);
  assert.equal(parseTranscript(eleven, 1).words[1].start, 0.5);
  assert.throws(() => parseTranscript([{ text: "a", start: 0, end: 1 }]), "the raw array is not a transcript unwrapped");
  assert.throws(() => wrapProviderWords("fish", JSON.stringify({ segments: [] }), ""), /not a word list/);
});

test("speech bodies fit the saved Router schemas, and the Cloud graphs are consistent", () => {
  for (const voice of VOICES) {
    const { model, body } = ttsBody(voice, SCRIPT_TEXT);
    const document = fixture(model === "fishaudio/s3-pro" ? "schema-fishaudio__s3-pro.json" : "schema-elevenlabs__eleven_v4.json");
    assert.deepEqual(checkAgainstSchema(body, requestBodySchema(document)!, document), [], `${model} ${voice.name}`);
  }
  const eleven = fixture("schema-elevenlabs__eleven_v4.json");
  assert.match(checkAgainstSchema({ inputs: [] }, requestBodySchema(eleven)!, eleven).join(" "), /needs at least 1 items/);
  for (const provider of ["fish", "elevenlabs"] as const) {
    assert.deepEqual(graphProblems(sttGraph(provider, "p")), []);
  }
  assert.equal(sttGraph("fish", "p")["2"].inputs.precise_timestamps, true);
  assert.equal(sttGraph("elevenlabs", "p")["2"].inputs["model.timestamps_granularity"], "word");
  const broken = sttGraph("fish", "p");
  broken["4"].inputs.text = ["2", 5];
  delete broken["2"].inputs.model;
  assert.deepEqual(graphProblems(broken), ["node 2 (FishAudioSpeechToText): missing model", "node 4.text: FishAudioSpeechToText has no output 5"]);
});

test("the report escapes provider text, refuses unsafe paths, labels placeholders, and loads nothing external", () => {
  const evil = `<img src=x onerror=alert(1)>"'&`;
  const data: ReportData = {
    run: "r",
    generatedAt: "now",
    placeholder: true,
    script: SCRIPT_TEXT,
    imagePrompt: "beat",
    images: [{ callId: "i", group: "t2i", recipeId: "z", model: evil, path: "https://example.com/x.png", width: 1, height: 1, status: "done", wallSeconds: 2, cost: { credits: 3, kind: "ceiling" } }],
    voices: [{ callId: "v", provider: "Fish Audio", voiceName: evil, gender: "female", model: "fishaudio/s3-pro", audio: "../secret.mp3", durationSeconds: 1, status: "done", wallSeconds: 1, cost: { credits: 1.2, kind: "measured" } }],
    transcripts: [{ callId: "t", sttProvider: "ElevenLabs", sttModel: "scribe_v2", inputLabel: "female read", inputProvider: "Fish Audio", audio: "voices/a b.mp3", text: evil, words: [{ text: evil, start: 0, end: 0.5 }], reference: SCRIPT_TEXT, errors: wordErrors(SCRIPT_TEXT, evil), rawPath: "transcripts/t.raw.json", status: "done", wallSeconds: 1, cost: { credits: 6, kind: "ceiling" } }],
    balance: { before: 100, after: 90 },
    notes: [],
  };
  const html = renderReport(data);
  assert.ok(!html.includes(evil), "provider text is escaped");
  assert.ok(html.includes(escapeHtml(evil)));
  assert.match(html, /PLACEHOLDER REPORT/);
  assert.match(html, /up to 3\.00 credits \(ceiling, not measured\)/);
  assert.match(html, /1\.20 credits \(measured\)/);
  assert.match(html, /delta 10\.00 \(measured, whole run\)/);
  assert.match(html, /src="voices\/a%20b\.mp3"/);
  assert.ok(!/src="(https?:|\.\.)/.test(html), "no external or parent paths in src");
  assert.ok(!/<link|https?:\/\//.test(html), "no external resources");
  assert.match(html, /id="blind"/);
  assert.equal(safeRelative("../x"), null);
  assert.equal(safeRelative("/etc/passwd"), null);
  assert.equal(safeRelative("file:///x"), null);
  assert.equal(safeRelative("images/a.png"), "images/a.png");
  assert.doesNotMatch(renderReport({ ...data, placeholder: false }), /PLACEHOLDER REPORT/);
});
