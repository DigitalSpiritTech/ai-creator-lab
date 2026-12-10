/**
 * Router's queued delivery, for models that run only that way (Pruna P-Video Upscale and the other
 * long video jobs listed as queued-only at
 * https://docs.comfy.org/development/comfy-router/limitations, "Ten models are queued-only").
 *
 * The routes, from https://docs.comfy.org/development/comfy-router/queue (read December 10, 2026),
 * reached through `@comfyorg/sdk` 0.5.0 (`comfy.models.submit`, `comfy.models.handle`,
 * `RequestHandle.status` and `.get`):
 *
 * - `POST /v2/models/{provider}/{model}/requests` with the model's native body and an
 *   `Idempotency-Key`: `201` with `request_id`, `status` (`IN_QUEUE`), `queue_position`, and three URLs.
 *   A resend under the same key returns the original handle (`Idempotent-Replayed: true`) and queues
 *   nothing; the key with a different body is refused `409` / `invalid_input`.
 * - `GET .../requests/{request_id}/status`: `status` is `IN_QUEUE`, `IN_PROGRESS` or `COMPLETED`, with
 *   `queue_position` and a `Retry-After` hint. A failed or cancelled request is `COMPLETED` carrying
 *   `error_type` (the same buckets as the synchronous route, plus `cancelled` and `queue_timeout`).
 * - `GET .../requests/{request_id}`: the model's native output once finished, byte for byte what the
 *   synchronous route returns. Collecting again costs nothing.
 * - A finished request is kept 24 hours; after that status and result answer `410`.
 * - The queued result carries no `X-Comfy-Credits-Used` in the contract, so a queued job usually
 *   settles at its reservation (the recipe's ceiling for its length), as B14 does for Kling.
 *
 * The job's `providerRef` holds the request id the moment Router admits the run. Until then the job is
 * `submitting` or `uncertain`, and recovery resends the same saved body under the same key (the job
 * id), which returns the original request if it was admitted and never queues a second one.
 * @packageDocumentation
 */
import { ComfyError, routerErrors, type RunResult } from "@comfyorg/sdk";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ExecutorFailure, jobError } from "./jobs";
import type { JobError } from "./types";

/** One observation of a queued request, the fields of the SDK's `QueueUpdate` this executor reads. */
export interface RouterQueueUpdate {
  /** `IN_QUEUE`, `IN_PROGRESS`, `COMPLETED`, or a status a newer server adds (treated as not finished). */
  status: string;
  completed: boolean;
  queuePosition: number | null;
  /** The failure bucket a completion carries; null on success. */
  errorType: string | null;
  /** The server's `Retry-After`, in milliseconds, uncapped. */
  retryAfterMs: number | null;
}

/** A queued request rebuilt from the model id and its request id (`comfy.models.handle`). */
export interface RouterRequestPort {
  status(options?: { timeoutMs?: number | null }): Promise<RouterQueueUpdate>;
  get(options?: { timeoutMs?: number | null }): Promise<RunResult>;
}

/** Waits between polls: the server's hint, kept between 2 s and a minute. */
export function queuePollDelay(retryAfterMs: number | null, fallbackMs: number): number {
  const wanted = retryAfterMs ?? fallbackMs;
  return Math.min(60_000, Math.max(2000, wanted));
}

/** What a queued request reports while it waits, in words for the person. */
export function queueNotice(update: Pick<RouterQueueUpdate, "status" | "queuePosition">): string {
  if (update.status === "IN_QUEUE") {
    const ahead = update.queuePosition && update.queuePosition > 0 ? `, ${update.queuePosition} ahead` : "";
    return `Queued at Router${ahead}. The request is saved, so it is collected after a restart and never sent twice.`;
  }
  return "Router is generating. The request is saved, so it is collected after a restart and never sent twice.";
}

export type QueueClassified = { outcome: "failed"; error: JobError } | { outcome: "transient"; notice: string };

/** Router's word for a failure bucket, for a completion's `error_type` or a refused call. */
export function queueErrorFor(errorType: string, reason = ""): QueueClassified {
  const failed = (error: JobError): QueueClassified => ({ outcome: "failed", error });
  const detail = reason ? `: ${reason.slice(0, 300)}` : ".";
  switch (errorType) {
    case "content_policy_violation":
      return failed(jobError("provider", `The provider declined this request${detail}`, false, errorType));
    case "invalid_input":
      return failed(jobError("invalid", `Router rejected these settings${detail}`, false, errorType));
    case "insufficient_credits":
      return failed(jobError("budget", "Your Comfy account needs more credits before this model can run.", false, errorType));
    case "unauthorized":
    case "forbidden":
      return failed(jobError("provider", "Comfy rejected the API key, or it is not allowed to use this model.", false, errorType));
    case "not_enabled":
      return failed(jobError("provider", "Router's queue is not enabled for this key. Queued models need a key created in a Comfy workspace.", false, errorType));
    case "model_not_found":
      return failed(jobError("provider", "Router does not list this model any more. Pick another recipe.", false, errorType));
    case "request_not_found":
      return failed(jobError("provider", "Router has no queued request with this id for this key.", false, errorType));
    case "provider_error":
    case "provider_timeout":
      return failed(jobError("provider", `The provider reported an error${detail}`, true, errorType));
    case "cancelled":
      return failed(jobError("provider", "The request was cancelled at Router.", false, errorType));
    case "queue_timeout":
      return failed(jobError("provider", "Router's queue timed out before the run started, so nothing was generated. Try again.", true, errorType));
    default:
      return { outcome: "transient", notice: "Router did not answer this time. The request is saved and checked again; it is never sent twice." };
  }
}

/** The result is past Router's 24-hour retention: nothing can be collected any more. */
export const EXPIRED_ERROR = jobError("provider", "Router's 24-hour output retention has passed; this output can no longer be downloaded.", false, "expired");

/**
 * Maps a failure of the queued surface (the SDK raises `routerErrors.*` there, not `ComfyError`) to a
 * terminal failure or a transient one that is checked again. Anything unrecognized is transient: the
 * request id or the saved body lets the next check find out what really happened.
 */
export function classifyQueueError(cause: unknown): QueueClassified {
  if (cause instanceof ExecutorFailure) return { outcome: "failed", error: cause.failure };
  if (cause instanceof routerErrors.RouterError) {
    if (cause.httpStatus === 410) return { outcome: "failed", error: EXPIRED_ERROR };
    return queueErrorFor(cause.errorType, cause.message);
  }
  if (cause instanceof ComfyError) {
    if (cause.httpStatus === 410) return { outcome: "failed", error: EXPIRED_ERROR };
    if (cause.code && cause.code !== "internal_error" && cause.code !== "service_unavailable") {
      const mapped = queueErrorFor(cause.code, cause.message);
      if (mapped.outcome === "failed") return mapped;
    }
  }
  return { outcome: "transient", notice: "Router did not answer this time. The request is saved and checked again; it is never sent twice." };
}

/** Router refusing for load (rate limit, a key still being admitted, a full backlog): wait and resend the same key. */
export function isQueueBusy(cause: unknown): boolean {
  if (!(cause instanceof routerErrors.RouterError)) return false;
  return cause.httpStatus === 429 || ["rate_limited", "concurrency_limit_exceeded", "queue_backlog_full"].includes(cause.errorType);
}

/**
 * A refusal for load that queued nothing (a rate limit or a full backlog). Unlike
 * `concurrency_limit_exceeded` (the same key still being admitted), the request is certainly not queued.
 * That error type is checked first: it usually comes on a 429, and it must stay uncertain whatever the
 * status, because the request may have been admitted.
 */
export function isQueueOverloaded(cause: unknown): boolean {
  if (!(cause instanceof routerErrors.RouterError)) return false;
  if (cause.errorType === "concurrency_limit_exceeded") return false;
  return cause.httpStatus === 429 || cause.errorType === "rate_limited" || cause.errorType === "queue_backlog_full";
}

/**
 * The body a queued job sent, kept until the job ends. A body that carries an uploaded input's signed
 * URL differs on every upload, so a resend under the same key must be this saved body, not a rebuilt one.
 */
export interface SentBodyStore {
  get(jobId: string): Promise<Record<string, unknown> | undefined>;
  put(jobId: string, body: Record<string, unknown>): Promise<void>;
  remove(jobId: string): Promise<void>;
  /**
   * Removes bodies saved more than `olderThanMs` before `now` whose job `isLive` does not claim, and
   * returns their job ids. Without `isLive` the sweep goes by age alone.
   */
  sweep?(options: SweepOptions): Promise<string[]>;
}

export interface SweepOptions {
  now: number;
  olderThanMs: number;
  isLive?: (jobId: string) => boolean;
}

/**
 * How old a saved body must be before a sweep removes it: Router's 24 hours. By then its signed clip
 * URL has expired and its job is past the 23-hour recovery window, so it is never sent again.
 */
export const SENT_BODY_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Sent bodies as files under `<root>/router-requests/`, written atomically, readable by the owner only. */
export function fileSentBodies(root: string): SentBodyStore {
  const folder = join(root, "router-requests");
  const file = (jobId: string) => {
    if (!/^[\w-]{1,80}$/.test(jobId)) throw new ExecutorFailure(jobError("invalid", "A job id must be a plain id."));
    return join(folder, `${jobId}.json`);
  };
  return {
    async get(jobId) {
      let text: string;
      try {
        text = await readFile(file(jobId), "utf8");
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw cause;
      }
      const body: unknown = JSON.parse(text);
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new ExecutorFailure(jobError("invalid", "The saved Router request could not be read."));
      return body as Record<string, unknown>;
    },
    async put(jobId, body) {
      const target = file(jobId);
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const temporary = `${target}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, JSON.stringify(body), { mode: 0o600, flag: "wx" });
        await rename(temporary, target);
      } finally {
        await rm(temporary, { force: true });
      }
    },
    async remove(jobId) {
      await rm(file(jobId), { force: true });
    },
    async sweep({ now, olderThanMs, isLive }) {
      let names: string[];
      try {
        names = await readdir(folder);
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw cause;
      }
      const removed: string[] = [];
      for (const name of names) {
        // `<job id>.json`, or the temporary file of a write a crash interrupted.
        const match = /^([\w-]{1,80})\.json(?:\.[\w-]+\.tmp)?$/.exec(name);
        if (!match) continue;
        const path = join(folder, name);
        const info = await lstat(path).catch(() => undefined);
        if (!info?.isFile() || now - info.mtimeMs <= olderThanMs) continue;
        if (isLive?.(match[1])) continue;
        await rm(path, { force: true });
        removed.push(match[1]);
      }
      return removed;
    },
  };
}

/** Sent bodies in memory, for tests. */
export function memorySentBodies(): SentBodyStore & { bodies: Map<string, Record<string, unknown>> } {
  const bodies = new Map<string, Record<string, unknown>>();
  return {
    bodies,
    async get(jobId) {
      const body = bodies.get(jobId);
      return body ? structuredClone(body) : undefined;
    },
    async put(jobId, body) {
      bodies.set(jobId, structuredClone(body));
    },
    async remove(jobId) {
      bodies.delete(jobId);
    },
  };
}
