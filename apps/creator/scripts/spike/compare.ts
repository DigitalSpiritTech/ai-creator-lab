/**
 * Model comparison for the maintainer (TASKS item 06): images from four premium models and the
 * Quick Ad's open-weights default, and Fish Audio against ElevenLabs on one UGC script with both
 * providers' transcription over the same recordings (the decision for roadmap item 12). Everything
 * lands in one self-contained report, `index.html`. No voice is created: no request reaches a
 * voice-clone node or route.
 *
 * Usage, from the repository root (the develop checkout):
 *   npm run spike:compare                      offline dry run: the network is blocked, no env file
 *                                              is loaded and no key is read; every proposal, body and
 *                                              graph is built and checked, the call table and
 *                                              ceilings are printed, and a placeholder report is
 *                                              written to .data/spike/compare/dry-run/index.html
 *   PAID=1 npm run spike:compare               preflight: loads .env.local, prints this month's spent,
 *                                              reserved and remaining from the app's spend policy and
 *                                              this run's ceiling total, then stops; nothing is sent
 *   PAID=1 CONFIRM_CREDITS=<total> npm run spike:compare
 *                                              the paid run, only when <total> equals the printed total
 *
 *   STEPS=images,voices         steps to run; default both
 *   ONLY=<call ids>             run only these calls from the table (comma separated)
 *   RUN=<name>                  resume a run folder; nothing finished, failed, or uncertain is sent again
 *   RESEND_UNCERTAIN=<call ids> resend these uncertain Router calls under their saved idempotency key
 *   APP_DATA_DIR=<folder>       the app's data folder; default the app's own (STUDIO_DATA_DIR or .data)
 *   AD_SCRIPT=<path>            the ad's spoken words, to count transcription errors on the ad too
 *   BALANCE_SETTLE_MS           wait before the closing balance read (default 65000)
 *
 * Paid mode loads .env.local from the repository root as f14.ts does (never in the dry run) and
 * prints none of it: not the key, not the allowance, no raw error objects. It needs COMFY_API_KEY,
 * GENERATION_ALLOWANCE_USD above zero (set by the maintainer), and a blank COMFY_BASE_URL (the
 * partner key goes to Comfy Cloud only). This month's spend comes from a copy of the app's database;
 * without one it fails closed. The remaining ceilings, plus this spike's earlier calls this month,
 * must fit what the app's spend policy leaves, and the comparison's ceilings may not pass the session cap
 * (`SESSION_CAP_CREDITS`, B32) counted across every run folder: over it the run is refused, never
 * trimmed, and a call already admitted in another folder is refused with that folder's name. Images go through the real tools and gate
 * (`compose_still`, `submit_proposal`, one admission each); the audio calls use no recipe, so this
 * script records intent and the idempotency key before each submit and the job or request id right
 * after, never resends an uncertain call by itself, and stops at the budget. A failure in one model
 * does not stop or repeat the others. Outputs go to .data/spike/compare/<run>/ under the repository
 * root, and the last line names index.html by its absolute path.
 */
import { resolve } from "node:path";
import { Comfy, comfy } from "@comfyorg/sdk";
import { CREDITS_PER_BALANCE_CENT, readCreditBalance } from "@creator-lab/executors/allowance";
import { dataDirectory } from "@/server/data-dir";
import { createGenerationContext } from "@/server/tools";
import { parseSteps } from "./compare-plan";
import { type CloudClientPort, type CompareDeps, REPOSITORY_ROOT, WORKFLOWS_DIR, dryRun, paid } from "./compare-run";
import { loadEnvLocal } from "./env-local";

const outDir = resolve(REPOSITORY_ROOT, ".data/spike/compare");

function realDeps(): CompareDeps {
  return {
    outDir,
    env: process.env,
    defaultDataDir: dataDirectory,
    router: (apiKey) => {
      comfy.config({ credentials: apiKey });
      return comfy.models;
    },
    cloud: (apiKey) => new Comfy({ apiKey, clientInfo: "ai-creator-lab-spike-compare" }) as unknown as CloudClientPort,
    balance: async (apiKey) => {
      try {
        const { cents } = await readCreditBalance(apiKey);
        return Math.round(cents * CREDITS_PER_BALANCE_CENT * 100) / 100;
      } catch {
        return null;
      }
    },
    generation: (store) => createGenerationContext(store, { workflowsDir: WORKFLOWS_DIR }),
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
  };
}

async function main(): Promise<void> {
  const steps = parseSteps(process.env.STEPS);
  if (process.env.PAID !== "1") return dryRun(steps, { outDir, env: process.env });
  // After the env is loaded, so STUDIO_DATA_DIR and the key from .env.local count. Never printed.
  loadEnvLocal(REPOSITORY_ROOT);
  await paid(steps, realDeps());
}

main().catch((error) => {
  // The message only: never an error object, which could carry request details.
  console.error("FAILED:", error instanceof Error ? error.message : String(error));
  process.exit(1);
});
