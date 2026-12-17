/**
 * Loads the repository root's local env file into `process.env` without printing anything, the way
 * `f14.ts` does; values already set win. Paid or live modes of the spikes only, never a dry run.
 * @packageDocumentation
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const LOCAL_ENV_FILE = ".env.local";

/** Whether the file existed. It is never created. */
export function loadEnvLocal(root: string): boolean {
  const path = resolve(root, LOCAL_ENV_FILE);
  if (!existsSync(path)) return false;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const match = line.match(/^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || process.env[match[1]]) continue;
    const quoted = match[2].match(/^(["'])(.*)\1$/);
    process.env[match[1]] = quoted ? quoted[2] : match[2];
  }
  return true;
}
