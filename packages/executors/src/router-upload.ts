/**
 * Short-lived uploads for Router inputs a provider fetches by URL (a video upscale's clip). The file
 * goes to Comfy's customer storage, the route ComfyUI's own partner nodes use for their video inputs
 * (`upload_file_to_comfyapi` in ComfyUI's `comfy_api_nodes/util/upload_helpers.py`):
 *
 * 1. `POST https://api.comfy.org/customers/storage` with `X-API-Key` and JSON
 *    `{ file_name, content_type, size }` (operation `CreateCustomerStorageResource` in
 *    https://api.comfy.org/openapi, read December 10, 2026). The answer carries `upload_url` (a signed
 *    PUT), `download_url` (a signed GET), `expires_at`, and, because `size` is set,
 *    `required_headers` the PUT must carry. The stored file expires after 24 hours.
 * 2. `PUT upload_url` with exactly `size` bytes and every required header.
 * 3. `download_url` is what the request body carries.
 *
 * A signed URL is a bearer credential for the file, so neither URL appears in a log or an error. The
 * Comfy key goes only to api.comfy.org, never to the storage host.
 * @packageDocumentation
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { ExecutorFailure, jobError } from "./jobs";

/** Uploads a local file and returns a URL the provider can read for about a day. */
export type UploadFile = (path: string, mime: string) => Promise<string>;

/** Pruna reads at most 512 MiB; nothing larger is worth sending anywhere. */
export const MAX_UPLOAD_BYTES = 512 * 1024 * 1024;

const COMFY_API_ORIGIN = "https://api.comfy.org";

const HttpsUrlSchema = z.string().refine((value) => {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
});

const StorageResourceSchema = z
  .object({
    upload_url: HttpsUrlSchema,
    download_url: HttpsUrlSchema,
    required_headers: z.record(z.string(), z.string()).optional(),
    expires_at: z.string().optional(),
  })
  .passthrough();

function failure(message: string, retryable = true): ExecutorFailure {
  return new ExecutorFailure(jobError("provider", message, retryable));
}

const EXTENSIONS: Record<string, string> = { "video/mp4": "mp4", "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

/**
 * The Comfy storage uploader for one API key. `fetchImpl` is injectable for offline tests; the
 * production fetch refuses redirects on both calls.
 */
export function comfyStorageUpload(apiKey: string, fetchImpl: typeof fetch = fetch): UploadFile {
  return async (path, mime) => {
    const extension = EXTENSIONS[mime];
    if (!extension) throw new ExecutorFailure(jobError("invalid", `Files of type ${mime} are not uploaded for providers.`));
    const bytes = await readFile(path).catch(() => {
      throw new ExecutorFailure(jobError("invalid", "The file to upload is missing."));
    });
    if (bytes.length === 0) throw new ExecutorFailure(jobError("invalid", "The file to upload is empty."));
    if (bytes.length > MAX_UPLOAD_BYTES) throw new ExecutorFailure(jobError("invalid", "The file is larger than the 512 MiB a provider reads."));
    const created = await fetchImpl(`${COMFY_API_ORIGIN}/customers/storage`, {
      method: "POST",
      headers: { "X-API-Key": apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ file_name: `${randomUUID()}.${extension}`, content_type: mime, size: bytes.length }),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(30_000),
    }).catch(() => undefined);
    if (!created) throw failure("Comfy's upload storage could not be reached. Nothing was generated; try again.");
    if (!created.ok) {
      await created.body?.cancel();
      if (created.status === 401 || created.status === 403) throw failure("Comfy rejected the API key for uploads.", false);
      throw failure(`Comfy's upload storage refused the file (${created.status}). Nothing was generated; try again.`, created.status >= 500 || created.status === 429);
    }
    const resource = StorageResourceSchema.safeParse(await created.json().catch(() => undefined));
    if (!resource.success) throw failure("Comfy's upload storage answered in a shape this app does not know. Nothing was generated.", false);
    const headers: Record<string, string> = { "Content-Type": mime, ...resource.data.required_headers };
    const put = await fetchImpl(resource.data.upload_url, {
      method: "PUT",
      headers,
      body: new Uint8Array(bytes),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(300_000),
    }).catch(() => undefined);
    if (!put) throw failure("The upload to Comfy's storage did not finish. Nothing was generated; try again.");
    await put.body?.cancel();
    if (!put.ok) throw failure(`Comfy's storage refused the upload (${put.status}). Nothing was generated; try again.`, put.status >= 500 || put.status === 429 || put.status === 408);
    return resource.data.download_url;
  };
}
