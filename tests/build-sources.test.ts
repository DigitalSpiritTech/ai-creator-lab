/**
 * Where the build reads class names from (TASKS A37). Every script runs from the repository root,
 * and a Tailwind import with no base takes that root: docs, tests, examples, and any other checkout
 * kept inside the folder are then read on every build, and webpack watches all of it. One symlink
 * with an absolute target in such a folder stopped `next build` inside webpack's cache
 * (`WasmHash._updateWithBuffer`). Every stylesheet that imports Tailwind therefore names its base,
 * and every source it lists stays inside the app's src folder or the workspace packages.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const allowedRoots = [path.join(repoRoot, "apps/creator/src"), path.join(repoRoot, "packages")];

/** True when `folder` is one of the allowed roots or lies inside one. */
function insideAllowedRoot(folder: string): boolean {
  return allowedRoots.some((root) => folder === root || folder.startsWith(root + path.sep));
}

/** The stylesheets of the app and the workspace packages that import Tailwind, as repository paths. */
function tailwindStylesheets(): string[] {
  const listed = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "--", "apps/creator/src", "packages"],
    { cwd: repoRoot, encoding: "utf8" },
  );
  return listed
    .split("\n")
    .filter((file) => file.endsWith(".css"))
    .filter((file) => /@import\s+["']tailwindcss["']/.test(readFileSync(path.join(repoRoot, file), "utf8")));
}

test("every stylesheet that imports Tailwind reads class names from the app's src and the workspace packages, never the repository root", () => {
  const sheets = tailwindStylesheets();
  assert.ok(sheets.includes("apps/creator/src/app/globals.css"), "the app's stylesheet imports tailwindcss");

  const allFolders: string[] = [];
  for (const sheet of sheets) {
    const css = readFileSync(path.join(repoRoot, sheet), "utf8");
    const tailwindImport = /@import\s+["']tailwindcss["']([^;]*);/.exec(css);
    assert.ok(tailwindImport, `${sheet} imports tailwindcss`);
    const base = /\bsource\(\s*["']([^"']+)["']\s*\)/.exec(tailwindImport[1] ?? "");
    assert.ok(
      base,
      `${sheet}: the tailwindcss import names its base with source("..."); without it the base is the folder the build runs from, the repository root`,
    );

    const listed = [...css.matchAll(/@source\s+["']([^"']+)["']\s*;/g)].map((match) => match[1] ?? "");
    const folders = [base[1] ?? "", ...listed].map((relative) =>
      path.resolve(path.dirname(path.join(repoRoot, sheet)), relative),
    );
    for (const folder of folders) {
      assert.ok(
        insideAllowedRoot(folder),
        `${sheet}: ${path.relative(repoRoot, folder) || "the repository root"} is outside apps/creator/src and packages`,
      );
    }
    allFolders.push(...folders);
  }

  assert.ok(
    allFolders.includes(path.join(repoRoot, "packages")),
    "the workspace packages (shared primitives and content plugins) are still read",
  );
});
