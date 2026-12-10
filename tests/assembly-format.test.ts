/**
 * Assembly by format (PRD F14): 9:16 plans unchanged byte for byte (golden fixture recorded before
 * formats), 16:9 plans and captions, the reframe crop, grouped long renders, and real renders of a
 * 1920 x 1080 Video with chapters, a nine-beat grouped export, and a Short with a reframed beat.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, describe, test } from "node:test";
import type { Asset } from "@creator-lab/core/domain/asset";
import { type ContentPiece, type ExportRecord, addCandidates, approveCandidate, planShots } from "@creator-lab/core/domain/content";
import { type BeatInput, createScript } from "@creator-lab/core/domain/script";
import { deriveShort } from "@creator-lab/core/domain/short";
import { probeVideo } from "@creator-lab/executors/media";
import { captionArea, captionFilters, layoutCaption } from "@/server/assembly/captions";
import { planCutaways } from "@/server/assembly/cutaway";
import { MAX_GROUP_SEGMENTS, canvasFilters, planAssembly, planGroupedAssembly } from "@/server/assembly/graph";
import { reframeBox, reframeFilter } from "@/server/assembly/reframe";
import { renderTimeoutMs } from "@/server/assembly/render";
import { resolveMediaPath } from "@/server/media/paths";
import type { Store } from "@/server/store";
import { callTool, createToolContext } from "@/server/tools";
import { beatsWith, frameAt, importClip, importStill, meanColor } from "./support/assembly-fixtures";
import { clock, seedProject, tempStore } from "./support/domain-fixtures";
import { goldenPlans } from "./support/golden-plans";

const WIDE = { width: 1920, height: 1080 };
const FONT = "/fonts/caption.ttf";

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

describe("plans by format", () => {
  test("every 9:16 plan is the one recorded before formats, byte for byte", () => {
    const recorded = JSON.parse(readFileSync(new URL("./fixtures/assembly/plans-9x16.json", import.meta.url), "utf8"));
    assert.deepEqual(goldenPlans(), recorded);
  });

  test("a 16:9 plan fills 1920 x 1080 and letterboxes a vertical source", () => {
    const plan = planAssembly(
      [
        { source: "video", path: "wide.mp4", hasAudio: true, frames: 48, caption: "", width: 1280, height: 720 },
        { source: "video", path: "tall.mp4", hasAudio: true, frames: 24, caption: "", width: 720, height: 1280 },
      ],
      { mute: false, output: "out.mp4", frame: WIDE },
    );
    assert.match(plan.filterGraph, /\[0:v:0\]setpts=PTS-STARTPTS,scale=1920:1080:force_original_aspect_ratio=increase[^;]*,crop=1920:1080,/);
    assert.match(plan.filterGraph, /\[1:v:0\]setpts=PTS-STARTPTS,scale=1920:1080:force_original_aspect_ratio=decrease[^;]*,pad=1920:1080:/);
    assert.match(plan.summary, /pad 1920x1080/);
  });

  test("16:9 captions sit in the lower third with margins scaled by width", () => {
    assert.deepEqual(captionArea(), { safeWidth: 960, baseline: 1498 }, "vertical numbers unchanged");
    assert.deepEqual(captionArea(WIDE), { safeWidth: 1728, baseline: 929 });
    const layout = layoutCaption("Keeps drinks cold twenty four hours", WIDE)!;
    assert.deepEqual(layout.lines, ["Keeps drinks cold twenty four hours"], "one line fits a wide frame");
    assert.deepEqual(layout.baselines, [929]);
    assert.match(captionFilters("Fold it.", FONT, undefined, WIDE), /y=929-ascent/);
  });

  test("the reframe crop is 9:16 at the clip's full height, centered on the focus and clamped inside", () => {
    assert.deepEqual(reframeBox(1280, 720, 0), { x: 0, y: 0, width: 404, height: 720 });
    assert.deepEqual(reframeBox(1280, 720, 0.5), { x: 438, y: 0, width: 404, height: 720 });
    assert.deepEqual(reframeBox(1280, 720, 1), { x: 876, y: 0, width: 404, height: 720 });
    assert.equal(reframeFilter(0, { width: 1920, height: 1080 }), "crop=606:1080:0:0");
    assert.equal(reframeFilter(0.5, { width: 1920, height: 1080 }), "crop=606:1080:657:0");
    assert.equal(reframeFilter(1, { width: 1920, height: 1080 }), "crop=606:1080:1314:0");
    assert.equal(reframeFilter(0.25), "crop=w=trunc(ih*9/16/2)*2:h=trunc(ih/2)*2:x='clip(0.2500*iw-ow/2,0,iw-ow)':y=0", "unknown size: the expression keeps x inside");
    const filters = canvasFilters({ width: 1280, height: 720, frames: 24, reframe: { focusX: 1 } });
    assert.deepEqual(filters.slice(0, 4), [
      "setpts=PTS-STARTPTS",
      "crop=404:720:876:0",
      "scale=1080:1920:force_original_aspect_ratio=increase:force_divisible_by=2:flags=lanczos",
      "crop=1080:1920",
    ]);
  });

  test("more than eight segments plan as groups of eight joined by the concat demuxer with stream copy", () => {
    const segments = Array.from({ length: 10 }, (_, index) => ({ source: "video" as const, path: `${index}.mp4`, hasAudio: true, frames: 24 + index, caption: `Beat ${index + 1}` }));
    const plan = planGroupedAssembly(segments, { mute: false, fontPath: FONT, output: "/work/export.mp4", frame: WIDE, work: "/work" });
    assert.equal(MAX_GROUP_SEGMENTS, 8);
    assert.deepEqual(plan.groups.map((group) => group.totalFrames), [24 + 25 + 26 + 27 + 28 + 29 + 30 + 31, 32 + 33]);
    assert.equal(plan.totalFrames, segments.reduce((sum, segment) => sum + segment.frames, 0));
    assert.deepEqual(plan.groups.map((group) => group.args.at(-1)), ["/work/group-1.mp4", "/work/group-2.mp4"]);
    assert.equal(plan.list.body, "file '/work/group-1.mp4'\nfile '/work/group-2.mp4'\n");
    const encoder = (args: string[]) => args.slice(args.indexOf("-c:v"), args.indexOf("-t"));
    assert.deepEqual(encoder(plan.groups[0].args), encoder(plan.groups[1].args), "one encoder setting for every group");
    assert.ok(plan.groups.every((group) => group.filterGraph.includes("drawtext")), "captions are burned in per group");
    assert.deepEqual(plan.joinArgs.slice(4, 12), ["-f", "concat", "-safe", "0", "-i", "/work/groups.txt", "-c", "copy"]);
    assert.equal(plan.joinArgs.at(-1), "/work/export.mp4");
  });

  test("the render timeout is ten minutes or four times the length", () => {
    assert.equal(renderTimeoutMs(30), 600_000);
    assert.equal(renderTimeoutMs(600), 2_400_000);
  });

  test("a 16:9 recording-with-cutaways plan uses the wide frame", () => {
    const plan = planCutaways({ path: "take.mp4", frames: 48, width: 1280, height: 720, audio: "copy" }, [], [{ start: 0.2, end: 1.5, text: "Fold it." }], { fontPath: FONT, output: "out.mp4", frame: WIDE });
    assert.match(plan.filterGraph, /scale=1920:1080/);
    assert.match(plan.filterGraph, /y=929-ascent/);
  });
});

/** A Video (16:9) in the store with every beat's still and clip approved. */
async function storedVideo(store: Store, projectId: string, beats: BeatInput[], clips: Asset[], now: () => number): Promise<ContentPiece> {
  const script = store.scripts.create(createScript(randomUUID(), projectId, "Carry-on for a week", beats, now()));
  let video = planShots(randomUUID(), script, script.title, now(), randomUUID, "full", "video");
  const still = await importStill(store, projectId, "#808080", now());
  for (const [index, clip] of clips.entries()) {
    video = approveCandidate(addCandidates(video, index + 1, "still", [still.id], now()), index + 1, "still", still.id, now()).content;
    video = approveCandidate(addCandidates(video, index + 1, "clip", [clip.id], now()), index + 1, "clip", clip.id, now()).content;
  }
  return store.content.create(video);
}

describe("renders by format", () => {
  function setup() {
    const context = tempStore();
    cleanups.push(context.cleanup);
    const now = clock();
    return { ...context, now, project: seedProject(context.store, now), tools: createToolContext(context.store) };
  }

  async function assemble(tools: ReturnType<typeof createToolContext>, contentId: string): Promise<{ export: ExportRecord; asset: Asset }> {
    const result = await callTool(tools, "assemble_ad", { contentId, captions: true });
    if (!result.ok) assert.fail(`assemble_ad: ${result.failure.message}`);
    const output = result.output as { export: ExportRecord; asset: Asset };
    assert.equal(output.export.status, "completed", JSON.stringify(output.export).slice(0, 400));
    return output;
  }

  test("a nine-beat Video renders in two groups at 1920 x 1080 with its chapters and every frame", async () => {
    const { store, now, project, tools } = setup();
    const colors = ["red", "blue", "lime", "yellow", "red", "blue", "lime", "yellow", "white"];
    const clips: Asset[] = [];
    for (const color of colors) clips.push(await importClip(store, project.id, { color, width: 320, height: 180, rate: 24, seconds: 4, audio: color !== "lime" }, now()));
    const beats = beatsWith(colors.map((_, index) => `Beat ${index + 1}`), colors.map(() => 4)).map((beat, index) => ({ ...beat, section: { 0: "Why one bag", 3: "The fold", 6: "Packing order" }[index] ?? "" }));
    const video = await storedVideo(store, project.id, beats, clips, now);
    const { export: record, asset } = await assemble(tools, video.id);
    assert.equal(record.format, "16:9");
    assert.deepEqual(record.chapters, [
      { start: 0, title: "Why one bag" },
      { start: 12, title: "The fold" },
      { start: 24, title: "Packing order" },
    ]);
    assert.match(record.status === "completed" ? record.filterSummary : "", /9 segments in 2 groups of up to 8/);
    assert.deepEqual([asset.width, asset.height], [1920, 1080]);
    const path = resolveMediaPath(store.dataDir, asset.relativePath);
    const info = await probeVideo(path);
    assert.deepEqual([info.width, info.height, info.fps], [1920, 1080, 24]);
    assert.equal(info.frames, 9 * 4 * 24, "every frame of both groups");
    assert.equal(info.hasAudio, true);
    const center = { x: 950, y: 300, width: 20, height: 20 };
    const ninth = meanColor(await frameAt(path, 34, center));
    assert.ok(ninth.every((channel) => channel > 200), `the ninth beat (white, from the second group) plays at 34 s: ${ninth}`);
  });

  test("a Short plays its reframed beat cropped at the focus, at 1080 x 1920", async () => {
    const { store, now, project, tools } = setup();
    const split = await importClip(store, project.id, { color: "split:red:blue", width: 640, height: 360, rate: 24, seconds: 2, audio: true }, now());
    const plain = await importClip(store, project.id, { color: "lime", width: 640, height: 360, rate: 24, seconds: 2, audio: false }, now());
    const beats = beatsWith(["One.", "Two."], [5, 5]);
    const video = await storedVideo(store, project.id, beats, [split, plain], now);
    const derived = deriveShort({
      id: randomUUID(),
      scriptId: randomUUID(),
      source: video,
      sourceScript: store.scripts.get(video.scriptId, video.scriptVersion)!,
      picks: [{ beatIndex: 1, path: "reframe", focusX: 1 }],
      title: "Blue side",
      now: now(),
      newId: randomUUID,
      findAsset: (id) => store.assets.get(id),
    });
    store.scripts.create(derived.script);
    const short = store.content.create(derived.content);
    const right = await assemble(tools, short.id);
    assert.deepEqual([right.asset.width, right.asset.height], [1080, 1920]);
    assert.deepEqual(right.export.sources[0].reframe, { focusX: 1 });
    const path = resolveMediaPath(store.dataDir, right.asset.relativePath);
    assert.deepEqual(await probeVideo(path).then((info) => [info.width, info.height]), [1080, 1920]);
    const center = { x: 530, y: 900, width: 20, height: 20 };
    const blue = meanColor(await frameAt(path, 1, center));
    assert.ok(blue[2] > 200 && blue[0] < 40, `focus 1 shows the right (blue) half: ${blue}`);

    const moved = await callTool(tools, "set_reframe", { contentId: short.id, beatIndex: 1, focusX: 0 });
    assert.ok(moved.ok);
    const left = await assemble(tools, short.id);
    const red = meanColor(await frameAt(resolveMediaPath(store.dataDir, left.asset.relativePath), 1, center));
    assert.ok(red[0] > 200 && red[2] < 40, `focus 0 shows the left (red) half: ${red}`);
  });
});
