/**
 * Where the build reads class names from (TASKS A37). Every script runs from the repository root,
 * and a Tailwind import with no base takes that root: docs, tests, examples, and any other checkout
 * kept inside the folder are then read on every build, and webpack watches all of it. One symlink
 * with an absolute target in such a folder stopped `next build` inside webpack's cache
 * (`WasmHash._updateWithBuffer`). The stylesheet therefore names its base, and every source it
 * lists stays inside the app's src folder or the workspace packages.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const sheet = path.join(repoRoot, "apps/creator/src/app/globals.css");
const allowedRoots = [path.join(repoRoot, "apps/creator/src"), path.join(repoRoot, "packages")];

/** True when `folder` is one of the allowed roots or lies inside one. */
function insideAllowedRoot(folder: string): boolean {
  return allowedRoots.some((root) => folder === root || folder.startsWith(root + path.sep));
}

test("the stylesheet reads class names from the app's src and the workspace packages, never the repository root", () => {
  const css = readFileSync(sheet, "utf8");

  const tailwindImport = /@import\s+"tailwindcss"([^;]*);/.exec(css);
  assert.ok(tailwindImport, "globals.css imports tailwindcss");
  const base = /\bsource\("([^"]+)"\)/.exec(tailwindImport[1] ?? "");
  assert.ok(
    base,
    'the tailwindcss import names its base with source("..."); without it the base is the folder the build runs from, the repository root',
  );

  const listed = [...css.matchAll(/@source\s+"([^"]+)"\s*;/g)].map((match) => match[1] ?? "");
  const folders = [base[1] ?? "", ...listed].map((relative) =>
    path.resolve(path.dirname(sheet), relative),
  );
  assert.ok(folders.length >= 2, "the base and the workspace packages are both listed");
  for (const folder of folders) {
    assert.ok(
      insideAllowedRoot(folder),
      `${path.relative(repoRoot, folder) || "the repository root"} is outside apps/creator/src and packages`,
    );
  }
  assert.ok(
    folders.includes(path.join(repoRoot, "packages")),
    "the workspace packages (shared primitives and content plugins) are still read",
  );
});
