/**
 * The gallery (v0.2 F10): the examples folder schema, the shipped examples (published ones with files
 * that match their recorded hashes), the loader's problems, the static site (drafts "not yet
 * generated"), and "Start from this example" through the routes: the example's Library items into
 * this Library, then `POST /api/projects` with the inbound context.
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { type GalleryExampleInput, GalleryExampleSchema, exampleInbound, exampleLibraryItems, exampleStatusLabel } from "@creator-lab/core/domain/gallery";
import { InboundContextSchema } from "@creator-lab/core/domain/inbound";
import { loadGallery } from "@/server/gallery";
import { SITE_EXPORT_HEIGHT, SITE_OUTPUT_HEIGHT, escapeHtml, renderExamplePage, renderGallerySite } from "@/server/gallery-site";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EXPORT_HEIGHT, ExampleOutputs, OUTPUT_HEIGHT } from "@/components/gallery/gallery-page";

// Route modules import `server-only`; outside the React server build it would throw on import.
const empty = pathToFileURL(resolve("node_modules/server-only/empty.js")).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "server-only") return { url: empty, shortCircuit: true, format: "commonjs" };
    return next(specifier, context);
  },
});

const EXAMPLES = resolve("examples");
const SHA = "a".repeat(64);

/** The shipped Quick Ad example as it was before its real run: a draft, with no outputs, cost, or flaws. */
async function shippedDraft(): Promise<GalleryExampleInput> {
  const { examples } = await loadGallery(EXAMPLES);
  const shipped = examples.find((example) => example.id === "ridgeline-quick-ad");
  assert.ok(shipped, "the Quick Ad example ships in examples/");
  return { ...shipped, status: "draft", cost: null, outputs: [], flaws: [] };
}

function published(base: GalleryExampleInput): GalleryExampleInput {
  return {
    ...base,
    id: "ridgeline-published",
    status: "published",
    cost: { balanceBeforeCredits: 4000, balanceAfterCredits: 3850, credits: 150, usd: 0.71, measuredOn: "2026-11-12", verificationRow: "docs/VERIFICATION.md, 2026-11-12 10:00" },
    outputs: [
      { kind: "still", file: "frame.jpg", caption: "The approved frame", sha256: SHA, width: 1080, height: 1920 },
      { kind: "export", file: "ad.mp4", caption: "The Quick Ad <with captions>", sha256: SHA, width: 1080, height: 1920, durationSeconds: 4 },
    ],
    flaws: ["The cap reads slightly lighter than the product photo."],
  };
}

describe("gallery schema", () => {
  test("the shipped examples all pass: a published one has its cost, an export, flaws, and files that match their hashes; a draft has none; only the invented persona", async () => {
    const { examples, problems } = await loadGallery(EXAMPLES);
    assert.deepEqual(problems, []);
    assert.ok(examples.length >= 1);
    for (const example of examples) {
      for (const character of example.library.characters) assert.equal(character.bible.name, "Avery Lane", `${example.id} uses the invented persona`);
      if (example.status === "draft") {
        assert.equal(example.cost, null);
        assert.deepEqual(example.outputs, []);
        continue;
      }
      assert.ok(example.cost, `${example.id} records its cost`);
      assert.ok(example.flaws.length > 0, `${example.id} lists its flaws`);
      assert.ok(example.outputs.some((output) => output.kind === "export"), `${example.id} includes its export`);
      for (const output of example.outputs) {
        const hash = createHash("sha256").update(readFileSync(join(EXAMPLES, example.id, output.file))).digest("hex");
        assert.equal(hash, output.sha256, `${example.id}/${output.file} matches its recorded SHA-256`);
      }
    }
    const draft = await shippedDraft();
    assert.equal(exampleStatusLabel({ status: "draft" }), "Not yet generated");
    assert.equal(exampleStatusLabel({ status: "published" }), "Generated");
    assert.deepEqual(exampleLibraryItems(GalleryExampleSchema.parse(draft)).map((item) => item.name), ["Avery Lane", "Ridgeline 32 oz insulated bottle", "Bright kitchen counter"]);
  });

  test("drafts cannot carry outputs or cost; published examples need the cost from the balance, an export, and flaws", async () => {
    const draft = await shippedDraft();
    const full = published(draft);
    assert.ok(GalleryExampleSchema.safeParse(full).success);
    const issues = (input: unknown) => {
      const parsed = GalleryExampleSchema.safeParse(input);
      return parsed.success ? [] : parsed.error.issues.map((issue) => issue.message);
    };
    assert.match(issues({ ...draft, outputs: full.outputs }).join(), /A draft has no outputs/);
    assert.match(issues({ ...draft, cost: full.cost }).join(), /no settled cost/);
    assert.match(issues({ ...full, cost: null }).join(), /balance before and after/);
    assert.match(issues({ ...full, outputs: full.outputs!.slice(0, 1) }).join(), /includes its export/);
    assert.match(issues({ ...full, flaws: [] }).join(), /lists its flaws/);
    assert.match(issues({ ...full, cost: { ...full.cost!, credits: 120 } }).join(), /balance before minus the balance after/);
    assert.match(issues({ ...full, outputs: [{ ...full.outputs![1], file: "../../secrets.json" }] }).join(), /example's folder/);
    assert.match(issues({ ...full, outputs: [full.outputs![1], full.outputs![1]] }).join(), /each output file once/);
  });

  test("an example becomes an inbound context with this Library's ids", async () => {
    const draft = GalleryExampleSchema.parse(await shippedDraft());
    const ids = { "character:avery-lane": "c1", "product:ridgeline-32": "p1", "set:kitchen-counter": "s1" };
    assert.deepEqual(exampleInbound(draft, ids), {
      brief: draft.brief,
      libraryRefs: [
        { kind: "character", id: "c1", wardrobe: "Olive utility jacket over a white tee" },
        { kind: "product", id: "p1" },
        { kind: "set", id: "s1" },
      ],
      source: { kind: "gallery", ref: "ridgeline-quick-ad" },
    });
    const uuids = { "character:avery-lane": randomUUID(), "product:ridgeline-32": randomUUID(), "set:kitchen-counter": randomUUID() };
    assert.ok(InboundContextSchema.safeParse(exampleInbound(draft, uuids)).success, "the inbound context the start route returns parses");
    const bare = GalleryExampleSchema.parse({ ...draft, library: { ...draft.library, characters: draft.library.characters.map((entry) => ({ key: entry.key, bible: entry.bible })) } });
    assert.deepEqual(exampleInbound(bare, ids).libraryRefs?.[0], { kind: "character", id: "c1" }, "a character without a wardrobe sends none");
    assert.throws(() => exampleInbound(draft, {}), /No Library character for avery-lane/);
  });
});

describe("gallery loader and site", () => {
  const dir = mkdtempSync(join(tmpdir(), "creator-lab-gallery-"));
  after(() => rmSync(dir, { recursive: true, force: true }));

  test("a broken folder is reported with its first problem, never hidden", async () => {
    const draft = await shippedDraft();
    const write = (folder: string, body: unknown) => {
      mkdirSync(join(dir, folder), { recursive: true });
      writeFileSync(join(dir, folder, "example.json"), typeof body === "string" ? body : JSON.stringify(body));
    };
    write("ridgeline-quick-ad", draft);
    write("not-json", "{");
    write("wrong-name", { ...draft, id: "something-else" });
    write("ridgeline-published", published(draft));
    const { examples, problems } = await loadGallery(dir);
    assert.deepEqual(examples.map((example) => example.id), ["ridgeline-quick-ad"]);
    assert.deepEqual(
      problems.map((problem) => problem.folder),
      ["not-json", "ridgeline-published", "wrong-name"],
    );
    assert.match(problems.find((problem) => problem.folder === "ridgeline-published")!.message, /frame\.jpg is not in the folder/);
    writeFileSync(join(dir, "ridgeline-published", "frame.jpg"), "x");
    writeFileSync(join(dir, "ridgeline-published", "ad.mp4"), "x");
    const again = await loadGallery(dir);
    assert.deepEqual(again.examples.map((example) => example.status), ["published", "draft"], "published first");
  });

  test("the site shows a draft as not yet generated with no media, and a published example with its outputs, cost, and flaws", async () => {
    const draft = GalleryExampleSchema.parse(await shippedDraft());
    const full = GalleryExampleSchema.parse(published(draft));
    const draftPage = renderExamplePage(draft);
    assert.match(draftPage, /Not yet generated/);
    assert.doesNotMatch(draftPage, /<video|<img/);
    assert.match(draftPage, /router-gpt-image-2\.6-sunburst-t2i/);
    const page = renderExamplePage(full);
    assert.match(page, /<video src="files\/ad\.mp4"/);
    assert.match(page, /150 credits \(0\.71 USD\), settled from the balance \(4000 before, 3850 after\)/);
    assert.match(page, /The cap reads slightly lighter/);
    assert.match(page, /The Quick Ad &lt;with captions&gt;/, "captions are escaped");
    assert.equal(escapeHtml(`<a href="x">'`), "&lt;a href=&quot;x&quot;&gt;&#39;");
    const site = renderGallerySite([full, draft], { repoUrl: "https://example.com/repo" });
    assert.deepEqual(site.pages.map((entry) => entry.path), ["index.html", "examples/ridgeline-published/index.html", "examples/ridgeline-quick-ad/index.html"]);
    assert.deepEqual(site.copies.map((copy) => copy.to), ["examples/ridgeline-published/files/frame.jpg", "examples/ridgeline-published/files/ad.mp4"]);
    assert.match(site.pages[0].html, /Not yet generated/);
    assert.match(site.pages[0].html, /<a href="https:\/\/example\.com\/repo">AI Creator Lab<\/a>/);
    assert.doesNotMatch(renderGallerySite([draft], { repoUrl: "javascript:alert(1)" }).pages[0].html, /javascript:/);
  });
});

describe("gallery outputs in their own shape", () => {
  /** A published example whose export and stills have the given sizes (a Video Studio export, a Short, or four Social Post ratios). */
  async function shaped(exportSize: [number, number], stills: [number, number][]) {
    const base = published(await shippedDraft());
    return GalleryExampleSchema.parse({
      ...base,
      outputs: [
        ...stills.map(([width, height], index) => ({ kind: "still", file: `still-${index}.jpg`, caption: `Still ${width}x${height}`, sha256: SHA, width, height })),
        { kind: "export", file: "export.mp4", caption: "The export", sha256: SHA, width: exportSize[0], height: exportSize[1], durationSeconds: 8 },
      ],
    });
  }
  const tag = (html: string, name: string, attribute: string, value: string) => html.match(new RegExp(`<${name}[^>]*${attribute}="${value}"[^>]*>`))?.[0] ?? "";

  test("the site shows a 16:9 export wide and a 9:16 export tall, sized before the file loads, with its controls and label", async () => {
    const wide = renderExamplePage(await shaped([1920, 1080], [[1024, 576]]));
    const wideVideo = tag(wide, "video", "src", "files/export\\.mp4");
    assert.ok(wideVideo, "the export renders as a video");
    assert.match(wideVideo, /width="1920" height="1080"/);
    assert.match(wideVideo, new RegExp(`width:min\\(${Math.round((SITE_EXPORT_HEIGHT * 16) / 9)}px,100%\\);aspect-ratio:1920/1080`));
    assert.match(wideVideo, / controls /);
    assert.match(wideVideo, /preload="metadata"/);
    assert.match(wideVideo, /aria-label="The export"/);

    const tall = renderExamplePage(await shaped([1080, 1920], [[576, 1024]]));
    const tallVideo = tag(tall, "video", "src", "files/export\\.mp4");
    assert.match(tallVideo, /width="1080" height="1920"/);
    assert.match(tallVideo, new RegExp(`width:min\\(${Math.round((SITE_EXPORT_HEIGHT * 9) / 16)}px,100%\\);aspect-ratio:1080/1920`));
    assert.doesNotMatch(tall, /height:\s*\d+px/, "no fixed height that would letterbox a shape");
    assert.ok(tall.indexOf("<video") < tall.indexOf("<img"), "the export comes first even when listed after the stills");
  });

  test("the site gives every still in four ratios the same height and a width from its ratio, never wider than the row", async () => {
    const page = renderExamplePage(await shaped([1920, 1080], [[1024, 1024], [1024, 1280], [576, 1024], [1024, 576]]));
    for (const [width, height] of [[1024, 1024], [1024, 1280], [576, 1024], [1024, 576]]) {
      const img = tag(page, "img", "alt", `Still ${width}x${height}`);
      assert.match(img, new RegExp(`width="${width}" height="${height}"`));
      assert.match(img, new RegExp(`width:min\\(${Math.round((SITE_OUTPUT_HEIGHT * width) / height)}px,100%\\);aspect-ratio:${width}/${height}`));
    }
    assert.match(page, /<div class="outputs"><video[^>]*><\/video><div class="rest"><img/);
    assert.match(page, /\.outputs img,\.outputs video\{[^}]*max-width:100%;height:auto/);
  });

  test("the app's Gallery page shapes each output from its recorded size, export first, with controls, labels, and alt text", async () => {
    const example = await shaped([1920, 1080], [[1024, 1024], [1024, 1280], [576, 1024], [1024, 576]]);
    const html = renderToStaticMarkup(createElement(ExampleOutputs, { exampleId: example.id, outputs: example.outputs }));
    const video = tag(html, "video", "aria-label", "The export");
    assert.match(video, /width="1920" height="1080"/);
    assert.match(video, new RegExp(`width:min\\(${Math.round((EXPORT_HEIGHT * 16) / 9)}px, 100%\\);aspect-ratio:1920 / 1080`));
    assert.match(video, /controls=""/);
    assert.match(video, /preload="metadata"/);
    assert.doesNotMatch(html, /aspect-\[9\/16\]/, "no fixed portrait box");
    assert.ok(html.indexOf("<video") < html.indexOf("<img"), "the export comes first");
    for (const [width, height] of [[1024, 1024], [1024, 1280], [576, 1024], [1024, 576]]) {
      const img = tag(html, "img", "alt", `Still ${width}x${height}`);
      assert.match(img, new RegExp(`width="${width}" height="${height}"`));
      assert.match(img, new RegExp(`width:min\\(${Math.round((OUTPUT_HEIGHT * width) / height)}px, 100%\\);aspect-ratio:${width} / ${height}`));
    }
    const tall = await shaped([1080, 1920], []);
    const short = renderToStaticMarkup(createElement(ExampleOutputs, { exampleId: tall.id, outputs: tall.outputs }));
    assert.match(short, new RegExp(`width:min\\(${Math.round((EXPORT_HEIGHT * 9) / 16)}px, 100%\\);aspect-ratio:1080 / 1920`));
  });
});

describe("gallery routes: start from this example", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "creator-lab-gallery-api-"));
  const savedEnv = { ...process.env };
  let routes: {
    gallery: typeof import("@/app/api/gallery/route");
    start: typeof import("@/app/api/gallery/[id]/start/route");
    file: typeof import("@/app/api/gallery/[id]/files/[name]/route");
    projects: typeof import("@/app/api/projects/route");
    project: typeof import("@/app/api/projects/[id]/route");
    library: typeof import("@/app/api/library/route");
    tools: typeof import("@/app/api/projects/[id]/tools/[name]/route");
    runtime: typeof import("@/server/runtime");
  };
  const post = (path: string, body: unknown) => new Request(`http://localhost:3000${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const params = <T>(value: T) => ({ params: Promise.resolve(value) });

  before(async () => {
    process.env.STUDIO_DATA_DIR = dataDir;
    delete process.env.STUDIO_EXAMPLES_DIR;
    // No keys and the mock recipes: compose_still below only builds a proposal; nothing runs or spends.
    for (const name of ["COMFY_API_KEY", "ANTHROPIC_API_KEY", "LLM_MODEL", "GENERATION_ALLOWANCE_USD", "COMFY_BASE_URL"]) delete process.env[name];
    process.env.MOCK_RECIPES = "1";
    routes = {
      gallery: await import("@/app/api/gallery/route"),
      start: await import("@/app/api/gallery/[id]/start/route"),
      file: await import("@/app/api/gallery/[id]/files/[name]/route"),
      projects: await import("@/app/api/projects/route"),
      project: await import("@/app/api/projects/[id]/route"),
      library: await import("@/app/api/library/route"),
      tools: await import("@/app/api/projects/[id]/tools/[name]/route"),
      runtime: await import("@/server/runtime"),
    };
  });
  after(() => {
    routes?.runtime.closeStore();
    process.env = savedEnv;
    rmSync(dataDir, { recursive: true, force: true });
  });

  test("lists the example with its status and serves its files, seeds a project from it, and reuses the Library items the second time", async () => {
    const listed = (await (await routes.gallery.GET(new Request("http://localhost:3000/api/gallery"))).json()) as { examples: { id: string; status: string; statusLabel: string; outputs: { file: string }[] }[]; problems: unknown[] };
    assert.deepEqual(listed.problems, []);
    const shipped = listed.examples.find((example) => example.id === "ridgeline-quick-ad");
    assert.ok(shipped);
    assert.equal(shipped.statusLabel, shipped.status === "draft" ? "Not yet generated" : "Generated");
    for (const output of shipped.outputs) {
      const served = await routes.file.GET(new Request(`http://localhost:3000/api/gallery/ridgeline-quick-ad/files/${output.file}`), params({ id: "ridgeline-quick-ad", name: output.file }));
      assert.equal(served.status, 200, `${output.file} is served`);
      await served.arrayBuffer();
    }

    const startOnce = async () => {
      const prepared = await routes.start.POST(post("/api/gallery/ridgeline-quick-ad/start", {}), params({ id: "ridgeline-quick-ad" }));
      assert.equal(prepared.status, 200);
      const body = (await prepared.json()) as { name: string; appId: string; inbound: { libraryRefs: { kind: string; id: string }[] }; panel: string | null; created: string[]; reused: string[] };
      const created = await routes.projects.POST(post("/api/projects", { name: body.name, appId: body.appId, inbound: body.inbound }));
      assert.equal(created.status, 201);
      const project = (await created.json()) as { project: { id: string; brief: { productSummary: string }; origin: { kind: string; ref: string } }; links: { itemId: string }[] };
      return { body, project };
    };
    const first = await startOnce();
    assert.equal(first.body.panel, "ugc-ad.quick", "a Quick Ad example opens on the Quick Ad tab");
    assert.equal(first.body.created.length, 3);
    assert.deepEqual(first.project.project.origin, { kind: "gallery", ref: "ridgeline-quick-ad" });
    assert.equal(first.project.project.brief.productSummary, "Ridgeline 32 oz insulated bottle, keeps drinks cold 24 hours");
    assert.deepEqual(first.project.links.map((link) => link.itemId), first.body.inbound.libraryRefs.map((ref) => ref.id));

    const second = await startOnce();
    assert.deepEqual(second.body.created, []);
    assert.deepEqual(second.body.reused.sort(), first.body.created.sort(), "the same Library items, not copies");
    const library = (await (await routes.library.GET(new Request("http://localhost:3000/api/library"))).json()) as { items: unknown[] };
    assert.equal(library.items.length, 3);
  });

  test("the example's wardrobe reaches the project's character link, get_project_state, and the Quick Ad frame's still spec (A30)", async () => {
    const WARDROBE = "Olive utility jacket over a white tee";
    const prepared = (await (await routes.start.POST(post("/api/gallery/ridgeline-quick-ad/start", {}), params({ id: "ridgeline-quick-ad" }))).json()) as {
      name: string;
      appId: string;
      inbound: { libraryRefs: { kind: string; id: string; wardrobe?: string }[] };
    };
    const characterRef = prepared.inbound.libraryRefs.find((ref) => ref.kind === "character");
    assert.equal(characterRef?.wardrobe, WARDROBE, "the start route passes the example's wardrobe");
    assert.deepEqual(prepared.inbound.libraryRefs.filter((ref) => ref.kind !== "character").map((ref) => ref.wardrobe), [undefined, undefined], "products and sets carry none");
    const created = await routes.projects.POST(post("/api/projects", { name: prepared.name, appId: prepared.appId, inbound: prepared.inbound }));
    assert.equal(created.status, 201);
    const { project, links } = (await created.json()) as { project: { id: string }; links: { kind: string; itemId: string; wardrobe?: string | null }[] };
    assert.equal(links.find((link) => link.kind === "character")?.wardrobe, WARDROBE);

    const tool = async <T>(name: string, input: unknown): Promise<T> => {
      const response = await routes.tools.POST(post(`/api/projects/${project.id}/tools/${name}`, input), params({ id: project.id, name }));
      const body = (await response.json()) as unknown;
      assert.equal(response.status, 200, `${name}: ${JSON.stringify(body)}`);
      return body as T;
    };
    const state = await tool<{ characters: { item: { id: string }; link: { wardrobe: string | null } }[] }>("get_project_state", { projectId: project.id });
    assert.deepEqual(state.characters.map((entry) => [entry.item.id, entry.link.wardrobe]), [[characterRef!.id, WARDROBE]]);

    const started = await tool<{ content: { id: string } }>("start_quick_ad", {
      projectId: project.id,
      brief: { productSummary: "Ridgeline 32 oz insulated bottle, keeps drinks cold 24 hours", audience: "Commuters who leave a drink in the car, on TikTok" },
    });
    const frame = await tool<{ count: number; spec?: { kind: string; wardrobe?: string | null; visualCore?: string } }>("compose_still", { contentId: started.content.id, beatIndex: 1 });
    assert.equal(frame.count, 1);
    assert.equal(frame.spec?.kind, "still");
    assert.equal(frame.spec?.wardrobe, WARDROBE, "the frame is told what she wears");
    assert.match(frame.spec?.visualCore ?? "", /^Avery Lane/);
  });

  test("the gallery routes refuse cross-site requests like every other route", async () => {
    const crossSite = { origin: "https://elsewhere.example", "sec-fetch-site": "cross-site", "content-type": "application/json" };
    const start = await routes.start.POST(new Request("http://localhost:3000/api/gallery/ridgeline-quick-ad/start", { method: "POST", headers: crossSite, body: "{}" }), params({ id: "ridgeline-quick-ad" }));
    assert.equal(start.status, 403);
    const listed = await routes.gallery.GET(new Request("http://localhost:3000/api/gallery", { headers: { "sec-fetch-site": "cross-site" } }));
    assert.equal(listed.status, 403);
    const file = await routes.file.GET(new Request("http://evil.example/api/gallery/ridgeline-quick-ad/files/ad.mp4", { headers: { host: "evil.example" } }), params({ id: "ridgeline-quick-ad", name: "ad.mp4" }));
    assert.equal(file.status, 403, "a DNS-rebinding host is refused");
  });

  test("an unknown example or a file the example does not list is a 404", async () => {
    assert.equal((await routes.start.POST(post("/api/gallery/nope/start", {}), params({ id: "nope" }))).status, 404);
    assert.equal((await routes.start.POST(post("/api/gallery/..%2F/start", {}), params({ id: "../" }))).status, 404);
    const file = await routes.file.GET(new Request("http://localhost:3000/api/gallery/ridgeline-quick-ad/files/ad.mp4"), params({ id: "ridgeline-quick-ad", name: "ad.mp4" }));
    assert.equal(file.status, 404);
    const escape = await routes.file.GET(new Request("http://localhost:3000/x"), params({ id: "ridgeline-quick-ad", name: "../example.json" }));
    assert.equal(escape.status, 404);
  });
});
