/**
 * What the model comparison (`./compare`, `npm run spike:compare`) runs, what each call may cost,
 * and the guards around it: which steps run, the refusals before any paid call (allowance, the
 * app's month, the data folder), the confirmation of the printed ceiling total, the ledger that
 * makes a run resumable without paying twice, and the word error count the report shows. No voice
 * is ever created: no planned call reaches a voice-clone node or route. No I/O, so the tests cover
 * it offline.
 *
 * Ceilings, in credits (210 to the dollar), are 1.5 times the published partner price
 * (https://docs.comfy.org/tutorials/partner-nodes/pricing, read December 17, 2026) rounded up, plus
 * an allowance for Comfy Cloud's own runtime on Cloud jobs, which the pricing page does not state.
 * Router may price a call differently from the partner node; a Router call reports what it cost in
 * its credits header, and the run's real total is the balance delta.
 * @packageDocumentation
 */
import { z } from "zod";
import { lineWords } from "@creator-lab/core/domain/transcript";

export const STEP_IDS = ["images", "voices"] as const;
export type StepId = (typeof STEP_IDS)[number];
export const DEFAULT_STEPS: readonly StepId[] = ["images", "voices"];

/** Credits per USD, as the ledger converts (AGENTS.md, Safety rules). */
export const CREDITS_PER_USD = 210;

/** `STEPS=images,voices`; the default is both. */
export function parseSteps(value: string | undefined): StepId[] {
  const raw = value?.trim();
  if (!raw) return [...DEFAULT_STEPS];
  const names = raw.split(",").map((name) => name.trim()).filter(Boolean);
  const unknown = names.filter((name) => !STEP_IDS.includes(name as StepId));
  if (unknown.length) throw new Error(`Unknown step ${unknown.join(", ")}. STEPS takes ${STEP_IDS.join(", ")}.`);
  return STEP_IDS.filter((id) => names.includes(id));
}

// The UGC line both voice providers read: about 14 s at a natural pace, with a number, the brand,
// and an aside. The invented persona and product only (docs/PRODUCT.md); the claims are the
// product's allowed ones.
export const SCRIPT_TEXT =
  "Okay, so this is the Ridgeline bottle. I filled it with ice at seven this morning and, honestly, I did not expect this, it's still cold after 24 hours in my car. It fits the cup holder, too.";
export type VoiceProvider = "fish" | "elevenlabs";
export const PROVIDER_NAMES: Record<VoiceProvider, string> = { fish: "Fish Audio", elevenlabs: "ElevenLabs" };

export interface VoiceChoice {
  provider: VoiceProvider;
  gender: "female" | "male";
  /** The preset's id in the provider's library, from the ComfyUI partner node sources. */
  voiceId: string;
  name: string;
}

/**
 * Two comparable preset voices per provider. ElevenLabs labels accents, so both are American
 * presets. Fish Audio's English presets carry no accent label; Sarah and Adrian are the plain
 * English female and male names among them, and their accent is not confirmed.
 */
export const VOICES: readonly VoiceChoice[] = [
  { provider: "fish", gender: "female", voiceId: "933563129e564b19a115bedd57b7406a", name: "Sarah (en)" },
  { provider: "fish", gender: "male", voiceId: "bf322df2096a46f18c579d0baa36f41d", name: "Adrian (en)" },
  { provider: "elevenlabs", gender: "female", voiceId: "EXAVITQu4vr4xnSDxMaL", name: "Sarah (female, American)" },
  { provider: "elevenlabs", gender: "male", voiceId: "iP95p4xoKVk53GoZ742B", name: "Chris (male, American)" },
];

export const ROUTER_TTS_MODELS: Record<VoiceProvider, string> = { fish: "fishaudio/s3-pro", elevenlabs: "elevenlabs/eleven_v4" };

/** The image runs: the same beat rendered for each model, from text and as an edit of the sheet and product. */
export const IMAGE_RECIPES = {
  text_to_image: ["router-nano-banana-pro-t2i", "router-nano-banana-pro-3-t2i", "router-gpt-image-2.6-flare-t2i", "router-gpt-image-2.6-sunburst-t2i", "z-image-turbo-t2i"],
  image_edit: ["router-nano-banana-pro-edit", "router-nano-banana-pro-3-edit", "router-gpt-image-2.6-flare-edit", "router-gpt-image-2.6-sunburst-edit", "router-gpt-image-2-edit"],
} as const;

/** Cloud runtime per job, which the partner pricing page does not cover: an assumption, not a price. */
export const CLOUD_RUNTIME_CREDITS = 3;

/** Published partner prices in credits (pricing page, December 17, 2026). */
export const PRICES = {
  fishTtsPer1kBytes: 4.53,
  elevenTtsPer1kChars: 24.14,
  /** Standard rate; a launch rate of about 0.30 applies until January 1, 2027. */
  fishSttPerMinute: 0.8,
  elevenSttPerMinute: 1.54,
} as const;

const ceilingOf = (credits: number) => Math.ceil(credits * 1.5 * 100) / 100;
const whole = (credits: number) => Math.max(1, Math.ceil(credits));

/** UTF-8 length, which Fish Audio bills by. */
export function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

export function fishTtsCeiling(text: string): number {
  return whole(ceilingOf((utf8Bytes(text) / 1000) * PRICES.fishTtsPer1kBytes));
}

export function elevenTtsCeiling(text: string): number {
  return whole(ceilingOf((text.length / 1000) * PRICES.elevenTtsPer1kChars));
}

/** A transcription billed per started minute (the safe reading), plus the Cloud runtime allowance. */
export function sttCeiling(provider: VoiceProvider, seconds: number): number {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  const rate = provider === "fish" ? PRICES.fishSttPerMinute : PRICES.elevenSttPerMinute;
  return whole(ceilingOf(minutes * rate)) + CLOUD_RUNTIME_CREDITS;
}

export function usdToCeilingCredits(usd: number): number {
  return Math.ceil(usd * CREDITS_PER_USD - 1e-9);
}

export type CallTarget = "tools" | "router" | "cloud";

export interface PlannedCall {
  /** Stable within a run; also the idempotency key's suffix. */
  id: string;
  step: StepId;
  target: CallTarget;
  /** Recipe id for an image, Router model id for speech, partner node for a Cloud graph. */
  model: string;
  label: string;
  ceilingCredits: number;
  /** Calls whose output this one needs; it is skipped (and costs nothing) when one has none. */
  needs: string[];
  /** Where the ceiling comes from, for the table. */
  basis: string;
}

export interface PlanInputs {
  steps: readonly StepId[];
  /** Ceiling in USD per image recipe id (the recipe's `ceilingUsd`, or a live quote). */
  imageCeilingUsd: (recipeId: string) => number;
  /** Length of the ad's audio, for the transcription ceilings. */
  adSeconds: number;
  /** Expected length of a read of `SCRIPT_TEXT`. */
  scriptSeconds?: number;
}

/** Every call the chosen steps make, in run order. */
export function planCalls(inputs: PlanInputs): PlannedCall[] {
  const calls: PlannedCall[] = [];
  const scriptSeconds = inputs.scriptSeconds ?? 20;
  if (inputs.steps.includes("images")) {
    for (const [capability, ids] of Object.entries(IMAGE_RECIPES)) {
      for (const recipeId of ids) {
        const usd = inputs.imageCeilingUsd(recipeId);
        calls.push({
          id: `image-${capability === "image_edit" ? "edit" : "t2i"}-${recipeId}`,
          step: "images",
          target: "tools",
          model: recipeId,
          label: `${capability === "image_edit" ? "edit (sheet + product)" : "from text"}, 9:16`,
          ceilingCredits: usdToCeilingCredits(usd),
          needs: [],
          basis: `recipe ceiling ${usd.toFixed(2)} USD`,
        });
      }
    }
  }
  if (inputs.steps.includes("voices")) {
    for (const voice of VOICES) {
      calls.push({
        id: ttsCallId(voice),
        step: "voices",
        target: "router",
        model: ROUTER_TTS_MODELS[voice.provider],
        label: `script, ${voice.name}`,
        ceilingCredits: voice.provider === "fish" ? fishTtsCeiling(SCRIPT_TEXT) : elevenTtsCeiling(SCRIPT_TEXT),
        needs: [],
        basis: voice.provider === "fish" ? `${utf8Bytes(SCRIPT_TEXT)} bytes at ${PRICES.fishTtsPer1kBytes}/1K x 1.5` : `${SCRIPT_TEXT.length} chars at ${PRICES.elevenTtsPer1kChars}/1K x 1.5`,
      });
    }
    for (const stt of ["fish", "elevenlabs"] as const) {
      for (const input of STT_INPUTS) {
        const seconds = input.id === "ad" ? inputs.adSeconds : scriptSeconds;
        calls.push({
          id: sttCallId(stt, input.id),
          step: "voices",
          target: "cloud",
          model: stt === "fish" ? "FishAudioSpeechToText (transcribe-2-pro)" : "ElevenLabsSpeechToText (scribe_v2)",
          label: `transcribe ${input.label}`,
          ceilingCredits: sttCeiling(stt, seconds),
          needs: input.from ? [input.from] : [],
          basis: `${Math.max(1, Math.ceil(seconds / 60))} min at ${stt === "fish" ? PRICES.fishSttPerMinute : PRICES.elevenSttPerMinute} x 1.5 + ${CLOUD_RUNTIME_CREDITS} Cloud runtime`,
        });
      }
    }
  }
  return calls;
}

export function ttsCallId(voice: Pick<VoiceChoice, "provider" | "gender">): string {
  return `tts-${voice.provider}-${voice.gender}`;
}

export function sttCallId(provider: VoiceProvider, input: string): string {
  return `stt-${provider}-${input}`;
}

/**
 * Spike-only request variants (B31): the two gemini-3-pro-image calls are sent with an output-token
 * limit, so their Router quote (an estimated range topped by the model's whole output allowance) is
 * priced on the body that is sent. The product recipes are unchanged. 8,192 covers one image (1,120
 * tokens at 1K, 2,000 at 4K) plus the about 2,600 thinking tokens a measured Pro edit implies.
 */
export const SPIKE_OUTPUT_LIMITS: Readonly<Record<string, number>> = { "vertexai/gemini-3-pro-image": 8192 };

/**
 * Voice creation is out of scope (a cloned voice is created under Comfy's provider account and the
 * proxy has no delete route): these node classes and proxy routes must never appear in a request.
 */
export const VOICE_CREATION_MARKERS = ["FishAudioInstantVoiceClone", "ElevenLabsInstantVoiceClone", "/proxy/fishaudio/model", "/proxy/elevenlabs/v1/voices/add"] as const;

/** The recordings both transcription models hear, so neither is judged only on its own voice. */
export const STT_INPUTS = [
  { id: "fish-female", label: "the Fish Audio female read", from: ttsCallId({ provider: "fish", gender: "female" }) },
  { id: "elevenlabs-female", label: "the ElevenLabs female read", from: ttsCallId({ provider: "elevenlabs", gender: "female" }) },
  { id: "ad", label: "the audio of docs/examples/07-ridgeline-ad.mp4", from: undefined },
] as const;

/** Credits per step and in all. */
export function planTotals(calls: readonly PlannedCall[]): { byStep: Record<string, number>; total: number } {
  const byStep: Record<string, number> = {};
  for (const call of calls) byStep[call.step] = Math.round(((byStep[call.step] ?? 0) + call.ceilingCredits) * 100) / 100;
  return { byStep, total: Math.round(calls.reduce((sum, call) => sum + call.ceilingCredits, 0) * 100) / 100 };
}

/** The plan as a Markdown table with the totals per step, as the dry run prints it. */
export function planTable(calls: readonly PlannedCall[]): string {
  const rows = calls.map((call) => `| ${call.id} | ${call.step} | ${call.target} | ${call.model} | ${call.label} | ${call.ceilingCredits} | ${call.basis} |`);
  const { byStep, total } = planTotals(calls);
  const totals = Object.entries(byStep).map(([step, credits]) => `| ${step} total | | | | | ${credits} | ${(credits / CREDITS_PER_USD).toFixed(2)} USD |`);
  return [
    "| Call | Step | Target | Model | What | Ceiling (credits) | Basis |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...rows,
    ...totals,
    `| all steps | | | | | ${total} | ${(total / CREDITS_PER_USD).toFixed(2)} USD |`,
  ].join("\n");
}

// ---------------------------------------------------------------------------------------------
// Refusals before the first paid call.

export interface PaidEnvironment {
  /** `readAllowanceUsd()`: the maintainer's operator ceiling, zero when unset. */
  allowanceUsd: number;
  /** APP_DATA_DIR, else the app's own data folder (`dataDirectory()`). */
  appDataDir: string | undefined;
  /** Whether the app's database file exists in `appDataDir`. */
  appDatabaseFound: boolean;
  apiKeyPresent: boolean;
  /** `COMFY_BASE_URL`: must be blank, so the key and the partner key go only to Comfy Cloud. */
  baseUrl: string | undefined;
}

/** Why a paid run cannot start, or null. Checked before anything is read from the network. */
export function environmentRefusal(env: PaidEnvironment): string | null {
  if (!env.appDataDir?.trim()) return "The app's data folder is not known (set APP_DATA_DIR): this month's spend is read from a copy of its database. Nothing was sent.";
  if (!env.appDatabaseFound) return `No app database in ${env.appDataDir}. The month's spend cannot be checked, so nothing was sent.`;
  if (!(env.allowanceUsd > 0)) return "The operator allowance is not above zero, so paid runs are off. Only the maintainer sets it. Nothing was sent.";
  if (!env.apiKeyPresent) return "COMFY_API_KEY is not set. Nothing was sent.";
  if (env.baseUrl?.trim()) return "Leave COMFY_BASE_URL blank: this run sends the partner key to Comfy Cloud only. Nothing was sent.";
  return null;
}

export interface MonthPolicy {
  /** The app's remaining budget this month (its spend policy, capped by the operator ceiling). */
  remainingUsd: number;
  /** The operator ceiling and what its calendar month holds, every run at its worst case (B34). */
  ceilingUsd: number;
  ceilingSpentUsd: number;
  ceilingReservedUsd: number;
}

export interface BudgetCheck {
  policy: MonthPolicy;
  /** Spike calls already made this month (UTC), measured where known, else at their ceilings. */
  earlierCredits: number;
  /** Ceilings of every call still to run in this invocation. */
  remainingCeilingCredits: number;
}

/** The credits this invocation may spend, or the refusal. The app's database does not see the spike, so its calls are counted here. */
export function budgetDecision(check: BudgetCheck): { ok: true; budgetCredits: number } | { ok: false; reason: string } {
  const room = Math.floor((check.policy.remainingUsd * CREDITS_PER_USD - check.earlierCredits) * 100) / 100;
  if (check.remainingCeilingCredits > room) {
    return {
      ok: false,
      reason: `The calls still to run have ${check.remainingCeilingCredits} credits of ceilings; this month leaves ${Math.max(0, room)} (the app's remaining ${(check.policy.remainingUsd * CREDITS_PER_USD).toFixed(2)} less ${check.earlierCredits} already used by this spike). Nothing was sent.`,
    };
  }
  return { ok: true, budgetCredits: room };
}

/**
 * The hard cap on this comparison's ceilings (B32), across every run folder and invocation: 570
 * credits, approved by the maintainer for the 20 planned calls, once each. A change is an edit
 * here, not an environment setting.
 */
export const SESSION_CAP_CREDITS = 570;

/**
 * Refuses when the calls already admitted in any run folder, plus the calls about to run, pass the
 * session cap. Nothing is trimmed, and a new run folder does not reset it.
 */
export function sessionCapDecision(admittedCredits: number, remainingCeilingCredits: number, cap = SESSION_CAP_CREDITS): { ok: true } | { ok: false; reason: string } {
  const total = Math.round((admittedCredits + remainingCeilingCredits) * 100) / 100;
  if (total <= cap) return { ok: true };
  return {
    ok: false,
    reason: `This comparison's ceilings come to ${total} credits (${admittedCredits} already admitted across all run folders, ${remainingCeilingCredits} to run), over the session cap of ${cap}. Nothing was sent.`,
  };
}

export interface RunLedger {
  folder: string;
  ledger: Ledger;
}

/** Whether a record counts as admitted: it may have reached a provider (done, failed after sending, or uncertain). */
export function admitted(record: CallRecord): boolean {
  return record.sent && record.status !== "skipped";
}

/** Credits admitted across every run folder: measured where known, else the ceiling. */
export function admittedCredits(ledgers: readonly RunLedger[]): number {
  return Math.round(ledgers.reduce((sum, { ledger }) => sum + ledgerCredits(ledger), 0) * 100) / 100;
}

/**
 * The approval covers each planned call once: a call already admitted in another run folder is
 * refused here, naming the folder to resume with RUN.
 */
export function repeatDecision(current: string, callIds: readonly string[], ledgers: readonly RunLedger[]): { ok: true } | { ok: false; reason: string } {
  const repeats: string[] = [];
  for (const id of callIds) {
    const other = ledgers.find(({ folder, ledger }) => folder !== current && ledger.calls[id] && admitted(ledger.calls[id]));
    if (other) repeats.push(`${id} (RUN=${other.folder})`);
  }
  if (!repeats.length) return { ok: true };
  return { ok: false, reason: `Already admitted in another run folder, and approved once only: ${repeats.join(", ")}. Resume that folder with RUN instead. Nothing was sent.` };
}

/** `ONLY=<call ids>`: an explicit subset of the plan; an unknown id is refused rather than ignored. */
export function selectCalls<T extends { id: string }>(calls: readonly T[], only: string | undefined): T[] {
  const ids = (only ?? "").split(",").map((id) => id.trim()).filter(Boolean);
  if (!ids.length) return [...calls];
  const unknown = ids.filter((id) => !calls.some((call) => call.id === id));
  if (unknown.length) throw new Error(`ONLY names calls that are not in the plan: ${unknown.join(", ")}.`);
  return calls.filter((call) => ids.includes(call.id));
}

/**
 * The second step of a paid run: it proceeds only when `CONFIRM_CREDITS` equals the ceiling total
 * the preflight printed for the calls still to run. Anything else stops before the first paid call.
 */
export function confirmDecision(confirm: string | undefined, totalCredits: number): { ok: true } | { ok: false; reason: string } {
  const value = confirm?.trim();
  if (!value) return { ok: false, reason: `Preflight only: nothing was sent. To run these calls, run again with CONFIRM_CREDITS=${totalCredits}.` };
  if (Number(value) !== totalCredits) return { ok: false, reason: `CONFIRM_CREDITS=${value} does not match this run's ceiling total of ${totalCredits} credits (the plan changed, or a call finished). Nothing was sent.` };
  return { ok: true };
}

/**
 * Share of the operator ceiling used this month, in percent, counting this spike's calls. The
 * ceiling is the cap the 50 and 80 percent notes are about, so this reads its worst-case totals, not
 * the monthly budget's expected ones.
 */
export function monthShare(policy: Pick<MonthPolicy, "ceilingUsd" | "ceilingSpentUsd" | "ceilingReservedUsd">, spikeCredits: number): number {
  if (!(policy.ceilingUsd > 0)) return 100;
  return Math.round(((policy.ceilingSpentUsd + policy.ceilingReservedUsd + spikeCredits / CREDITS_PER_USD) / policy.ceilingUsd) * 100);
}

/** The 50 and 80 percent notes a share crosses, highest first. */
export function shareNotes(share: number): string[] {
  return [80, 50].filter((mark) => share >= mark).map((mark) => `NOTE: past ${mark} percent of this month's operator ceiling.`);
}

// ---------------------------------------------------------------------------------------------
// The ledger: intent before each submit, the provider's reference right after, the result last.

export const CallRecordSchema = z.object({
  id: z.string(),
  step: z.enum(STEP_IDS),
  target: z.enum(["tools", "router", "cloud"]),
  model: z.string(),
  ceilingCredits: z.number(),
  /** `submitting` is written before the request leaves; a record left there is uncertain. */
  status: z.enum(["submitting", "submitted", "done", "failed", "skipped"]),
  idempotencyKey: z.string(),
  /** Cloud job id, Router request id, or the app job id for an image. */
  providerRef: z.string().nullable().default(null),
  /** The proposal an image call submits, saved before it is sent so a resume sends the same one. */
  proposal: z.unknown().optional(),
  creditsUsed: z.number().nullable().default(null),
  startedAt: z.number(),
  finishedAt: z.number().nullable().default(null),
  outputs: z.array(z.string()).default([]),
  message: z.string().nullable().default(null),
  /** False when the call ended before anything left the process (a local check refused it); it costs nothing. */
  sent: z.boolean().default(true),
});
export type CallRecord = z.infer<typeof CallRecordSchema>;

export const LedgerSchema = z.object({
  run: z.string(),
  calls: z.record(z.string(), CallRecordSchema).default({}),
  /** The first invocation's balance before and after; never overwritten by a later one. */
  balance: z.object({ before: z.number().nullable().default(null), after: z.number().nullable().default(null) }).default({ before: null, after: null }),
  /** Every confirmed invocation after the first (an ONLY run, a resume): its calls and its own balances. */
  invocations: z
    .array(z.object({ startedAt: z.number(), calls: z.array(z.string()), before: z.number().nullable(), after: z.number().nullable() }))
    .default([]),
});
export type Ledger = z.infer<typeof LedgerSchema>;

export type NextAction =
  | { kind: "submit" }
  | { kind: "collect" }
  | { kind: "skip"; reason: string }
  | { kind: "uncertain"; reason: string };

/**
 * What to do with a planned call given its record. Nothing finished, failed, or uncertain is sent
 * again: a failure is final for this run (no paid retry), and an uncertain call is resent only when
 * the maintainer names it in `RESEND_UNCERTAIN`, once, under the same idempotency key; if Router
 * refuses that key the call stays uncertain. A Cloud job with an id is collected, which is free.
 */
export function nextAction(record: CallRecord | undefined, resendUncertain: readonly string[] = []): NextAction {
  if (!record) return { kind: "submit" };
  if (record.status === "done") return { kind: "skip", reason: "done in an earlier invocation" };
  if (record.status === "failed") return { kind: "skip", reason: `failed earlier (${record.message ?? "no reason"}); not retried` };
  if (record.status === "skipped") return { kind: "submit" };
  if (record.status === "submitted") return record.target === "cloud" && record.providerRef ? { kind: "collect" } : { kind: "uncertain", reason: "submitted, result not saved" };
  // `submitting`: the request may have left the process.
  if (record.target === "tools") return { kind: "collect" };
  if (record.target === "cloud" && record.providerRef) return { kind: "collect" };
  if (resendUncertain.includes(record.id) && record.target === "router") return { kind: "submit" };
  return {
    kind: "uncertain",
    reason:
      record.target === "router"
        ? `sent without a confirmed answer; set RESEND_UNCERTAIN=${record.id} to resend it once under the same idempotency key (if Router refuses that key, it stays uncertain)`
        : "sent without a saved job id; check the Comfy Cloud job list before running it again under a new RUN",
  };
}

/**
 * Credits a ledger's calls count against the month: measured where known, else the ceiling. Skipped
 * calls and calls refused before sending count nothing; a call that may have been sent counts.
 */
export function ledgerCredits(ledger: Ledger, from = 0): number {
  let total = 0;
  for (const record of Object.values(ledger.calls)) {
    if (record.status === "skipped" || !record.sent || record.startedAt < from) continue;
    total += record.creditsUsed ?? record.ceilingCredits;
  }
  return Math.round(total * 100) / 100;
}

/** Start of the current calendar month in UTC, the operator ceiling's period. */
export function utcMonthStart(now: number): number {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
}

// ---------------------------------------------------------------------------------------------
// Transcripts and word errors.

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

/**
 * Words as compared: lower case, letters and digits, hyphens split, spelled numbers under 100 as
 * digits ("twenty four" and "24" match; "seven" and "7" match).
 */
export function comparableWords(text: string): string[] {
  const words = lineWords(text.replaceAll("’", "'").replace(/'/g, ""));
  const out: string[] = [];
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    const ten = TENS.indexOf(word);
    if (ten >= 2) {
      const next = ONES.indexOf(words[index + 1] ?? "");
      if (next >= 1 && next <= 9) {
        out.push(String(ten * 10 + next));
        index += 1;
        continue;
      }
      out.push(String(ten * 10));
      continue;
    }
    const one = ONES.indexOf(word);
    out.push(one >= 0 ? String(one) : word);
  }
  return out;
}

export interface WordErrors {
  referenceWords: number;
  substitutions: number;
  deletions: number;
  insertions: number;
  errors: number;
}

/** Word-level edit distance between a known script and a transcript. */
export function wordErrors(reference: string, hypothesis: string): WordErrors {
  const ref = comparableWords(reference);
  const hyp = comparableWords(hypothesis);
  type Cell = { cost: number; s: number; d: number; i: number };
  let previous: Cell[] = Array.from({ length: hyp.length + 1 }, (_, j) => ({ cost: j, s: 0, d: 0, i: j }));
  for (let i = 1; i <= ref.length; i += 1) {
    const current: Cell[] = [{ cost: i, s: 0, d: i, i: 0 }];
    for (let j = 1; j <= hyp.length; j += 1) {
      const same = ref[i - 1] === hyp[j - 1];
      const diagonal = previous[j - 1];
      const options: Cell[] = [
        { ...diagonal, cost: diagonal.cost + (same ? 0 : 1), s: diagonal.s + (same ? 0 : 1) },
        { ...previous[j], cost: previous[j].cost + 1, d: previous[j].d + 1 },
        { ...current[j - 1], cost: current[j - 1].cost + 1, i: current[j - 1].i + 1 },
      ];
      current.push(options.reduce((best, option) => (option.cost < best.cost ? option : best)));
    }
    previous = current;
  }
  const last = previous[hyp.length];
  return { referenceWords: ref.length, substitutions: last.s, deletions: last.d, insertions: last.i, errors: last.cost };
}

const FishSegmentSchema = z.object({ text: z.string().optional(), start: z.number(), end: z.number() }).passthrough();
const ElevenWordSchema = z.object({ text: z.string(), start: z.number().optional(), end: z.number().optional(), type: z.string().optional() }).passthrough();

/**
 * The raw word list a transcription node returns, as the shape `parseTranscript` reads. Both nodes
 * return a bare JSON array, which `parseTranscript` does not take unwrapped: Fish Audio's
 * `segments_json` is `[{ text, start, end }]` (word level with precise timestamps), and ElevenLabs'
 * `words_json` interleaves `spacing` (and `audio_event`) entries with the words, which are dropped.
 */
export function wrapProviderWords(provider: VoiceProvider, rawJson: string, text: string): { text: string; words: { word: string; start: number; end: number }[] } {
  const parsed: unknown = JSON.parse(rawJson);
  if (!Array.isArray(parsed)) throw new Error(`${PROVIDER_NAMES[provider]} returned ${typeof parsed}, not a word list.`);
  if (provider === "fish") {
    const segments = z.array(FishSegmentSchema).parse(parsed);
    return { text, words: segments.map((segment) => ({ word: (segment.text ?? "").trim(), start: segment.start, end: segment.end })).filter((word) => word.word) };
  }
  const entries = z.array(ElevenWordSchema).parse(parsed);
  return {
    text,
    words: entries
      .filter((entry) => (entry.type ?? "word") === "word" && entry.start !== undefined && entry.end !== undefined)
      .map((entry) => ({ word: entry.text.trim(), start: entry.start!, end: entry.end! }))
      .filter((word) => word.word),
  };
}
