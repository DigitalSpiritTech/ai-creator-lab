/**
 * Local media steps for Shorts (PRD F14), no model involved:
 *
 * - `attentionFocus`: where the subject sits across a horizontal still, from sharp's attention
 *   strategy. The still is resized to cover a 9:16 box at its own height with
 *   `position: sharp.strategy.attention`; the output info's `cropOffsetLeft` is the box's left edge
 *   (sharp reports it as a negative offset), so the focus is the box's center over the width.
 * - `commitCrop`: a horizontal clip cut to 9:16 at a focus with ffmpeg and saved as a new clip
 *   asset whose provenance names the source clip, the focus, and the crop box. Reused when the same
 *   clip was already cropped at the same box.
 * @packageDocumentation
 */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { type Asset, AssetSchema } from "@creator-lab/core/domain/asset";
import { fail } from "@creator-lab/core/domain/failure";
import { ffmpegPath } from "@creator-lab/executors/media";
import { childEnv } from "@creator-lab/executors/process";
import { reframeBox } from "@/server/assembly/reframe";
import { readAssetBytes, removeMedia } from "@/server/media/files";
import { resolveMediaPath, sha256 } from "@/server/media/paths";
import { verifyVideo } from "@/server/media/video";
import type { Store } from "@/server/store";

const execute = promisify(execFile);

/** Scratch space for crops under the data directory, removed after each one. */
const WORK_DIRECTORY = "crop-work";

/**
 * The subject's horizontal position in a still, 0 (left) to 1 (right), from sharp's attention crop
 * of a 9:16 box at the still's height. Null when the still is not wider than that box or cannot be
 * read; the caller falls back to the center.
 */
export async function attentionFocus(store: Store, still: Asset): Promise<number | null> {
  try {
    const bytes = await readAssetBytes(store.dataDir, still);
    const image = sharp(bytes, { limitInputPixels: 40_000_000 });
    // The decoded size (an SVG's own), not the recorded one, is what the offset is measured in.
    const { width, height } = await image.metadata();
    if (!width || !height) return null;
    const boxWidth = Math.round((height * 9) / 16);
    if (boxWidth >= width) return null;
    const { info } = await image.resize(boxWidth, height, { fit: "cover", position: sharp.strategy.attention }).toBuffer({ resolveWithObject: true });
    if (info.cropOffsetLeft === undefined) return null;
    const focus = (Math.abs(info.cropOffsetLeft) + boxWidth / 2) / width;
    return Math.round(Math.min(1, Math.max(0, focus)) * 1000) / 1000;
  } catch {
    return null;
  }
}

/**
 * Crops a horizontal clip to 9:16 at `focusX` (full height, even sizes, H.264 yuv420p at its own
 * frame rate, the sound copied as it is) and saves it as a clip asset in the clip's project, with
 * provenance `derived` / `crop_9x16`. An earlier crop of the same clip at the same box is reused.
 */
export async function commitCrop(store: Store, clip: Asset, focusX: number, context: { now: number; newId: () => string }): Promise<Asset> {
  if (clip.kind !== "video" || !clip.video) fail("invalid", "Only a clip can be cropped for a Short.");
  if (clip.state.state !== "active") fail("invalid", "Restore the clip before cropping it.");
  const box = reframeBox(clip.width, clip.height, focusX);
  const existing = store.assets
    .list({ projectId: clip.projectId ?? undefined, kind: "video", state: "active" })
    .find(
      (asset) =>
        asset.provenance.source === "derived" &&
        asset.provenance.method === "crop_9x16" &&
        asset.provenance.fromAssetId === clip.id &&
        asset.provenance.crop?.x === box.x &&
        asset.provenance.crop.width === box.width,
    );
  if (existing) return existing;
  const root = join(store.dataDir, WORK_DIRECTORY);
  await mkdir(root, { recursive: true });
  const work = await mkdtemp(join(root, "crop-"));
  const written: string[] = [];
  try {
    const source = join(work, "source.mp4");
    const output = join(work, "crop.mp4");
    const poster = join(work, "poster.png");
    await writeFile(source, await readAssetBytes(store.dataDir, clip), { flag: "wx" });
    const audio = clip.video.hasAudio ? ["-map", "0:a:0", "-c:a", "copy"] : ["-an"];
    await execute(
      ffmpegPath(),
      [
        ...["-nostdin", "-v", "error", "-y", "-noautorotate", "-i", source],
        ...["-map", "0:v:0", "-vf", `crop=${box.width}:${box.height}:${box.x}:${box.y},setsar=1`],
        ...audio,
        ...["-c:v", "libx264", "-preset", "fast", "-crf", "18", "-pix_fmt", "yuv420p", "-map_metadata", "-1", "-movflags", "+faststart", output],
      ],
      { env: childEnv(), timeout: 300_000, maxBuffer: 4_000_000 },
    ).catch(() => fail("invalid", "The clip could not be cropped. Check that FFmpeg is installed."));
    const probed = await verifyVideo(output, poster, { width: box.width, height: box.height });
    const bytes = await readFile(output);
    const id = context.newId();
    const relativePath = `media/${id}.mp4`;
    const posterPath = `media/${id}-poster.png`;
    await rename(output, resolveMediaPath(store.dataDir, relativePath));
    written.push(relativePath);
    await rename(poster, resolveMediaPath(store.dataDir, posterPath));
    written.push(posterPath);
    const asset = AssetSchema.parse({
      id,
      ownerId: clip.ownerId,
      projectId: clip.projectId,
      kind: "video",
      mime: "video/mp4",
      relativePath,
      width: box.width,
      height: box.height,
      sha256: sha256(bytes),
      provenance: { source: "derived", fromAssetId: clip.id, method: "crop_9x16", crop: { focusX, ...box } },
      state: { state: "active" },
      video: { durationSeconds: probed.durationSeconds, frameRate: probed.frameRate, frameCount: probed.frameCount, hasAudio: probed.hasAudio, posterPath },
      revision: 0,
      createdAt: context.now,
    });
    return store.assets.insert(asset);
  } catch (error) {
    await removeMedia(store.dataDir, written);
    throw error;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
