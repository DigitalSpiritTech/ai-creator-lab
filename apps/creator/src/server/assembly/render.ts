/**
 * Renders a frozen export record into a verified MP4 and poster under `exports/`, sized by its
 * format; more than eight sources render in groups joined by stream copy.
 * Sources are read once, hash-checked, and copied into a private work folder, so originals are
 * never touched. Output goes through a temp file and a rename, then ffprobe verification.
 * @packageDocumentation
 */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { type Asset, AssetSchema, extensionFor } from "@creator-lab/core/domain/asset";
import { EXPORT_FPS, type ExportRecord } from "@creator-lab/core/domain/content";
import { exportSize } from "@creator-lab/core/domain/format";
import { fail } from "@creator-lab/core/domain/failure";
import { captionFontPath } from "@/server/assembly/captions";
import { type ExportFrame, MAX_GROUP_SEGMENTS, type Segment, planAssembly, planGroupedAssembly } from "@/server/assembly/graph";
import { ffmpegPath, probeVideo } from "@creator-lab/executors/media";
import { readAssetBytes, removeMedia } from "@/server/media/files";
import { resolveMediaPath, sha256 } from "@/server/media/paths";
import { checkVideoTools, verifyVideo } from "@/server/media/video";
import type { Store } from "@/server/store";
import { childEnv } from "@creator-lab/executors/process";

const execute = promisify(execFile);

/** Folder under the data directory for per-render scratch space; never referenced by records. */
export const WORK_DIRECTORY = "export-work";

const RENDER_TIMEOUT_MS = 600_000;

let drawtextKnownFor: string | null = null;

/**
 * Whether the configured ffmpeg was built with the `drawtext` filter (libfreetype). A yes is
 * remembered for the binary; a no is checked again next time, so installing a fuller FFmpeg
 * takes effect without a restart.
 */
export async function supportsDrawtext(): Promise<boolean> {
  const binary = ffmpegPath();
  if (drawtextKnownFor === binary) return true;
  const supported = await execute(binary, ["-hide_banner", "-filters"], { env: childEnv(), timeout: 10_000, maxBuffer: 4_000_000 })
    .then(({ stdout, stderr }) => /\sdrawtext\s/.test(`${stdout}\n${stderr}`))
    .catch(() => false);
  if (supported) drawtextKnownFor = binary;
  return supported;
}

/** The ffmpeg this process runs, as a hint in messages: the configured path, or "ffmpeg on PATH". */
function describeFfmpeg(): string {
  const binary = ffmpegPath();
  return binary === "ffmpeg" ? "ffmpeg on PATH" : binary;
}

function wantsCaptions(record: ExportRecord): boolean {
  return record.options.captions && record.sources.some((source) => source.onScreenText.trim().length > 0);
}

/**
 * Checks everything a render needs before an export record is saved: ffmpeg and ffprobe, and
 * for captions the font file and the drawtext filter. Returns the caption font path, if used.
 */
export async function preflightRender(options: { captions: boolean; texts: string[] }): Promise<string | undefined> {
  await checkVideoTools();
  if (!options.captions || !options.texts.some((text) => text.trim().length > 0)) return undefined;
  const font = captionFontPath();
  if (!font) {
    fail("invalid", "Captions need the bundled font at assets/fonts/DejaVuSans-Bold.ttf, or CAPTION_FONT_PATH set to a TTF file. Turn captions off to export without them.");
  }
  if (!(await supportsDrawtext())) {
    fail(
      "invalid",
      `The FFmpeg at ${describeFfmpeg()} has no drawtext filter, so captions cannot be burned in. Remove FFMPEG_PATH to use the bundled build (it has drawtext), or point FFMPEG_PATH and FFPROBE_PATH at a build with libfreetype, or turn captions off.`,
    );
  }
  return font;
}

/** Copies one export source into the work folder (hash-checked) and describes it for a plan. */
export async function prepareSegment(store: Store, record: ExportRecord, index: number, work: string): Promise<Segment> {
  const source = record.sources[index];
  const beat = `beat ${source.beatIndex}`;
  const asset = store.assets.get(source.assetId);
  if (!asset || asset.state.state === "deleted") fail("invalid", `The approved clip for ${beat} was deleted.`);
  if (asset.sha256 !== source.sha256) fail("conflict", `The clip for ${beat} changed after this export started.`);
  const bytes = await readAssetBytes(store.dataDir, asset);
  const frames = Math.round(source.durationSeconds * EXPORT_FPS);
  const caption = record.options.captions ? source.onScreenText : "";
  let voice: Segment["voice"];
  if (source.voice && !record.options.mute) {
    const take = store.assets.get(source.voice.assetId);
    if (!take || take.state.state === "deleted") fail("invalid", `The approved voice-over for ${beat} was deleted.`);
    if (take.sha256 !== source.voice.sha256) fail("conflict", `The voice-over for ${beat} changed after this export started.`);
    const path = join(work, `${index}-voice.${extensionFor(take.mime)}`);
    await writeFile(path, await readAssetBytes(store.dataDir, take), { flag: "wx" });
    voice = { path, durationSeconds: source.voice.durationSeconds };
  }
  const reframe = source.reframe ? { reframe: { focusX: source.reframe.focusX } } : {};
  if (asset.mime === "video/mp4") {
    const path = join(work, `${index}.mp4`);
    await writeFile(path, bytes, { flag: "wx" });
    const info = await probeVideo(path).catch(() => fail("invalid", `The clip for ${beat} could not be decoded.`));
    return { source: "video", path, hasAudio: info.hasAudio, frames, caption, width: info.width, height: info.height, speech: source.speech, voice, ...reframe, ...(source.leveled ? { leveled: true } : {}) };
  }
  const frame = exportSize(record.format);
  const scale = Math.min(frame.width / asset.width, frame.height / asset.height);
  const density = Math.min(2400, Math.max(1, Math.round(72 * scale)));
  const png = await sharp(bytes, { failOn: "warning", limitInputPixels: 40_000_000, ...(asset.mime === "image/svg+xml" ? { density } : {}) })
    .png()
    .toBuffer()
    .catch(() => fail("invalid", `The still for ${beat} could not be decoded.`));
  const path = join(work, `${index}.png`);
  await writeFile(path, png, { flag: "wx" });
  return { source: "still", path, hasAudio: false, frames, caption, width: asset.width, height: asset.height, voice, ...reframe };
}

/** How long one render may take: ten minutes, or four times the export's length when that is longer. */
export function renderTimeoutMs(totalSeconds: number): number {
  return Math.max(RENDER_TIMEOUT_MS, Math.ceil(totalSeconds * 4 * 1000));
}

/**
 * Runs the plan for a set of segments: one ffmpeg run for up to eight, else groups of up to eight
 * rendered into intermediates in `work` (with the same encoder settings) and joined by stream copy.
 * The intermediates live in `work`, which the caller removes on success and on failure.
 */
async function runPlan(
  segments: Segment[],
  options: { mute: boolean; fontPath?: string; output: string; frame: ExportFrame; work: string },
): Promise<{ totalFrames: number; durationSeconds: number; summary: string }> {
  const timeout = renderTimeoutMs(segments.reduce((sum, segment) => sum + segment.frames, 0) / EXPORT_FPS);
  if (segments.length <= MAX_GROUP_SEGMENTS) {
    const plan = planAssembly(segments, options);
    await execute(ffmpegPath(), plan.args, { env: childEnv(), timeout, maxBuffer: 4_000_000 });
    return plan;
  }
  const plan = planGroupedAssembly(segments, options);
  for (const group of plan.groups) await execute(ffmpegPath(), group.args, { env: childEnv(), timeout, maxBuffer: 4_000_000 });
  await writeFile(plan.list.path, plan.list.body);
  await execute(ffmpegPath(), plan.joinArgs, { env: childEnv(), timeout, maxBuffer: 4_000_000 });
  return plan;
}

export interface RenderedExport {
  asset: Asset;
  durationSeconds: number;
  filterSummary: string;
  /** Media paths written into the data directory, for cleanup if the commit loses. */
  files: string[];
}

/**
 * Renders and verifies one export. The new asset is not saved; the caller commits it with the
 * finished export record. Throws ServiceError for expected problems and plain errors otherwise.
 */
export async function renderExport(
  store: Store,
  record: ExportRecord,
  context: { now: number; newId: () => string; fontPath?: string },
): Promise<RenderedExport> {
  const root = join(store.dataDir, WORK_DIRECTORY);
  await mkdir(root, { recursive: true });
  const work = await mkdtemp(join(root, `${record.id}-`));
  const written: string[] = [];
  try {
    const segments: Segment[] = [];
    for (let index = 0; index < record.sources.length; index++) segments.push(await prepareSegment(store, record, index, work));
    const output = join(work, "export.mp4");
    const fontPath = wantsCaptions(record) ? context.fontPath : undefined;
    if (wantsCaptions(record) && !fontPath) fail("invalid", "Captions need a font file.");
    const frame = exportSize(record.format);
    const plan = await runPlan(segments, { mute: record.options.mute, fontPath, output, frame, work });
    const poster = join(work, "poster.png");
    const probed = await verifyVideo(output, poster, {
      width: frame.width,
      height: frame.height,
      frameRate: EXPORT_FPS,
      frameCount: plan.totalFrames,
      durationSeconds: plan.durationSeconds,
      requireAudio: !record.options.mute,
    });
    if (record.options.mute && probed.hasAudio) fail("storage", "The muted export still has an audio track.");
    const bytes = await readFile(output);
    const id = context.newId();
    const relativePath = `exports/${id}.mp4`;
    const posterPath = `exports/${id}-poster.png`;
    await rename(poster, resolveMediaPath(store.dataDir, posterPath));
    written.push(posterPath);
    await rename(output, resolveMediaPath(store.dataDir, relativePath));
    written.push(relativePath);
    const asset = AssetSchema.parse({
      id,
      ownerId: store.projects.get(record.projectId)?.ownerId,
      projectId: record.projectId,
      kind: "export",
      mime: "video/mp4",
      relativePath,
      width: frame.width,
      height: frame.height,
      sha256: sha256(bytes),
      provenance: { source: "export", exportId: record.id, contentId: record.contentId },
      state: { state: "active" },
      video: {
        durationSeconds: plan.durationSeconds,
        frameRate: EXPORT_FPS,
        frameCount: plan.totalFrames,
        hasAudio: probed.hasAudio,
        posterPath,
      },
      revision: 0,
      createdAt: context.now,
    });
    return { asset, durationSeconds: plan.durationSeconds, filterSummary: plan.summary, files: [...written] };
  } catch (error) {
    await removeMedia(store.dataDir, written);
    throw error;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
