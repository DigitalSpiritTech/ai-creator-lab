/**
 * Builds a Router model's native request body from a recipe's semantic field map, so no model needs a
 * hand-written body type. The same inputs always produce the same body, which is what lets a lost
 * response be collected again under the same idempotency key. The one exception is an input uploaded
 * for a URL (`encoding: "url"`): each upload gets a new signed URL, so the executor saves the body it
 * sent with such an input and resends exactly that one.
 * @packageDocumentation
 */
import { open, readFile, stat } from "node:fs/promises";
import { extname } from "node:path";
import { type FieldTargets, type ImageField, type RouterRecipe, type VideoField, VoiceIdSchema, inputVoiceId } from "@creator-lab/core/catalog";
import { ExecutorFailure, jobError } from "./jobs";
import type { UploadFile } from "./router-upload";
import type { GenerationInput } from "./types";

export interface PreparedImage {
  /** Raw base64 of the file. */
  base64: string;
  mime: string;
  /** Short-lived fetchable URL, for models that take images by URL. */
  url?: string;
}

/** The one input clip, encoded the way the recipe's `fieldMap.video` asks. */
export interface PreparedVideo {
  mime: "video/mp4";
  /** Raw base64, for inline encodings. */
  base64?: string;
  /** Short-lived fetchable URL, for `encoding: "url"`. */
  url?: string;
}

/** Router refuses bodies over 100 MiB; base64 grows a file by a third, so about 75 MB goes inline. */
export const MAX_INLINE_VIDEO_BYTES = 75 * 1000 * 1000;

function invalid(message: string): ExecutorFailure {
  return new ExecutorFailure(jobError("invalid", message));
}

function segments(path: string): (string | number)[] {
  return path.split(".").map((segment) => (/^\d+$/.test(segment) ? Number(segment) : segment));
}

/** Reads a value at a dotted path, or undefined. */
export function getPath(body: unknown, path: string): unknown {
  let node: unknown = body;
  for (const segment of segments(path)) {
    if (node === null || typeof node !== "object") return undefined;
    node = (node as Record<string | number, unknown>)[segment];
  }
  return node;
}

/** Writes a value at a dotted path, creating objects and arrays along the way. */
export function setPath(body: Record<string, unknown>, path: string, value: unknown): void {
  const parts = segments(path);
  let node: Record<string | number, unknown> = body;
  for (const [index, segment] of parts.slice(0, -1).entries()) {
    const next = parts[index + 1];
    if (node[segment] === undefined || node[segment] === null || typeof node[segment] !== "object") {
      node[segment] = typeof next === "number" ? [] : {};
    }
    node = node[segment] as Record<string | number, unknown>;
  }
  node[parts[parts.length - 1]] = value;
}

function assign(body: Record<string, unknown>, targets: FieldTargets | undefined, value: string | number | undefined, field: string): void {
  if (targets === undefined || value === undefined) return;
  for (const target of Array.isArray(targets) ? targets : [targets]) {
    if (target.values) {
      const mapped = target.values[String(value)];
      if (mapped === undefined) throw invalid(`This model does not accept ${field} ${value}.`);
      setPath(body, target.path, mapped);
    } else {
      setPath(body, target.path, value);
    }
  }
}

/** Replaces "{data}" (whole string), "{mime}", and "{role}" placeholders in an image item template. */
function fill(template: unknown, data: string, mime: string, role: string): unknown {
  if (typeof template === "string") return template === "{data}" ? data : template.replaceAll("{mime}", mime).replaceAll("{role}", role);
  if (Array.isArray(template)) return template.map((item) => fill(item, data, mime, role));
  if (template && typeof template === "object") {
    return Object.fromEntries(Object.entries(template).map(([key, value]) => [key, fill(value, data, mime, role)]));
  }
  return template;
}

function encode(image: PreparedImage, encoding: ImageField["encoding"]): string {
  if (encoding === "base64") return image.base64;
  if (encoding === "data_url") return `data:${image.mime};base64,${image.base64}`;
  if (!image.url) throw invalid("This model takes images by URL; upload the reference first.");
  return image.url;
}

function placeImages(body: Record<string, unknown>, field: ImageField, images: PreparedImage[]): void {
  if (images.length < field.min) throw invalid(`This model needs at least ${field.min} reference image${field.min === 1 ? "" : "s"}.`);
  if (images.length > field.max) throw invalid(`This model takes at most ${field.max} reference image${field.max === 1 ? "" : "s"}.`);
  if (!images.length) return;
  const roles = field.roles ?? [];
  const items = images.map((image, index) => fill(field.item, encode(image, field.encoding), image.mime, roles[Math.min(index, roles.length - 1)] ?? ""));
  if (field.mode === "set") {
    setPath(body, field.path, items[0]);
    return;
  }
  if (field.mode === "indexed") {
    const paths = field.paths ?? [];
    if (items.length > paths.length) throw invalid(`This model takes at most ${paths.length} reference image${paths.length === 1 ? "" : "s"}.`);
    items.forEach((item, index) => setPath(body, paths[index], item));
    return;
  }
  const existing = getPath(body, field.path);
  setPath(body, field.path, [...(Array.isArray(existing) ? existing : []), ...items]);
}

/** What a length refusal calls the clip, by the shot spec it was rendered from. */
export function lengthSubject(kind: string | undefined): string {
  if (kind === "take") return "this recording";
  if (kind === "clip") return "this beat";
  return "the requested clip";
}

/** "whole seconds from 3 to 15" for a consecutive list, otherwise the list itself. */
export function describeDurations(durations: number[]): string {
  const sorted = [...durations].sort((a, b) => a - b);
  const consecutive = sorted.length > 2 && sorted.every((value, index) => Number.isInteger(value) && (index === 0 || value === sorted[index - 1] + 1));
  if (consecutive) return `whole seconds from ${sorted[0]} to ${sorted[sorted.length - 1]}`;
  return `${sorted.join(", ")} seconds`;
}

function encodeVideo(video: PreparedVideo, field: VideoField): string {
  if (field.encoding === "url") {
    if (!video.url) throw invalid("This model takes the clip by URL; upload it first.");
    return video.url;
  }
  if (!video.base64) throw invalid("The clip was not read.");
  return field.encoding === "data_url" ? `data:${video.mime};base64,${video.base64}` : video.base64;
}

/**
 * Builds the native body for one request. Images (and the clip, for a recipe with `fieldMap.video`)
 * must already be read and encoded. `subject` names what the length belongs to in a refusal ("this
 * beat", "this recording"); see `lengthSubject`.
 */
export function buildRouterBody(recipe: RouterRecipe, input: GenerationInput, images: PreparedImage[], subject = "this beat", video?: PreparedVideo): Record<string, unknown> {
  const map = recipe.fieldMap;
  const voiceId = map.voiceId ? routerVoiceId(recipe, input) : undefined;
  const body = structuredClone(map.template) as Record<string, unknown>;
  const aspectRatio = input.aspectRatio ?? recipe.defaults.aspectRatio;
  if (aspectRatio && recipe.limits.aspectRatios && !recipe.limits.aspectRatios.includes(aspectRatio)) {
    throw invalid(`${recipe.title} does not offer ${aspectRatio}.`);
  }
  const duration = input.durationSeconds ?? recipe.defaults.durationSeconds;
  if (duration !== undefined && recipe.limits.durations && !recipe.limits.durations.includes(duration)) {
    throw invalid(`${recipe.title} makes clips of ${describeDurations(recipe.limits.durations)}; ${subject} is ${duration} s.`);
  }
  if (!map.images && images.length) throw invalid(`${recipe.title} does not take reference images.`);
  if (map.video && !video) throw invalid(`${recipe.title} needs the clip it works on.`);
  if (!map.video && (video || input.video)) throw invalid(`${recipe.title} does not take a clip.`);
  assign(body, map.prompt, input.prompt, "prompt");
  if (map.images) placeImages(body, map.images, images);
  if (map.video && video) setPath(body, map.video.path, encodeVideo(video, map.video));
  assign(body, map.aspectRatio, aspectRatio, "aspect ratio");
  assign(body, map.sizeTier, input.sizeTier ?? recipe.defaults.sizeTier, "size");
  assign(body, map.duration, duration, "duration");
  assign(body, map.seed, input.seed, "seed");
  assign(body, map.voiceId, voiceId, "voice");
  return body;
}

/**
 * The voice id for a recipe that reads in a hosted voice (`fieldMap.voiceId`), from `slots.voiceId`.
 * Refused, before anything is read or sent, when there is none, when it is not an id, or when a voice
 * sample came instead: such a recipe never clones.
 */
export function routerVoiceId(recipe: RouterRecipe, input: Pick<GenerationInput, "slots" | "audio">): string {
  if (input.audio) throw invalid(`${recipe.title} reads in a voice chosen by its id and does not take a voice sample. Send the voice id without the sample, or pick a recipe that clones the sample.`);
  const id = inputVoiceId(input.slots);
  if (!id) throw invalid(`${recipe.title} needs a voice to read in, and none was chosen. Choose a voice for the character, or pick a recipe that clones the character's voice sample.`);
  if (!VoiceIdSchema.safeParse(id).success) throw invalid(`${recipe.title} needs a voice id of letters, digits, dashes, and underscores; the one given is not.`);
  return id;
}

function sniffMime(bytes: Uint8Array, path: string): string {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (Buffer.from(bytes.subarray(0, 4)).toString("latin1") === "RIFF" && Buffer.from(bytes.subarray(8, 12)).toString("latin1") === "WEBP") return "image/webp";
  const extension = extname(path).toLowerCase();
  throw invalid(`Reference images must be PNG, JPEG, or WebP${extension ? `, not ${extension}` : ""}.`);
}

/** Whether a file starts like an ISO media file (MP4 or MOV): a size, then the `ftyp` box type. */
async function looksLikeMp4(path: string): Promise<boolean> {
  const handle = await open(path, "r");
  try {
    const header = Buffer.alloc(12);
    const { bytesRead } = await handle.read(header, 0, 12, 0);
    return bytesRead === 12 && header.toString("latin1", 4, 8) === "ftyp";
  } finally {
    await handle.close();
  }
}

/**
 * Reads the input clip for a recipe with `fieldMap.video`: an MP4, uploaded through `upload` when the
 * recipe takes it by URL, else read as base64 within Router's body cap. Undefined when the recipe takes
 * no clip and none was given.
 */
export async function prepareVideo(path: string | undefined, recipe: RouterRecipe, upload?: UploadFile): Promise<PreparedVideo | undefined> {
  const field = recipe.fieldMap.video;
  if (!path) return undefined;
  if (!field) throw invalid(`${recipe.title} does not take a clip.`);
  const size = await stat(path).then(
    (info) => info.size,
    () => {
      throw invalid("The clip file is missing.");
    },
  );
  if (!(await looksLikeMp4(path))) throw invalid("The clip must be an MP4.");
  if (field.encoding === "url") {
    if (!upload) throw invalid("This model takes the clip by URL, and no upload is configured.");
    return { mime: "video/mp4", url: await upload(path, "video/mp4") };
  }
  if (size > MAX_INLINE_VIDEO_BYTES) throw invalid("The clip is too large to send inline to Router (about 75 MB at most).");
  return { mime: "video/mp4", base64: (await readFile(path)).toString("base64") };
}

/** Reads reference files and, when the recipe takes URLs, uploads them through `assetUrl`. */
export async function prepareImages(paths: string[], recipe: RouterRecipe, assetUrl?: (path: string) => Promise<string>): Promise<PreparedImage[]> {
  const prepared: PreparedImage[] = [];
  for (const path of paths) {
    const bytes = await readFile(path).catch(() => {
      throw invalid("A reference image file is missing.");
    });
    const image: PreparedImage = { base64: bytes.toString("base64"), mime: sniffMime(bytes, path) };
    if (recipe.fieldMap.images?.encoding === "url") {
      if (!assetUrl) throw invalid("This model takes images by URL, and no upload is configured.");
      image.url = await assetUrl(path);
    }
    prepared.push(image);
  }
  return prepared;
}
