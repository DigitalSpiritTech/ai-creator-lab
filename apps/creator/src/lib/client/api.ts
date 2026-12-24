/**
 * Browser helpers for the local API: JSON requests with readable errors, tool calls, the spending
 * gate, and asset URLs.
 * @packageDocumentation
 */
import type { FieldProblem } from "@creator-lab/core/domain/failure";
import type { Asset, GenerationProposal, RecipeOptionsView, SettingsView, SubmitResponse } from "@/lib/client/types";

export class ApiError extends Error {
  readonly status: number;
  /** The fields a refused input names, one sentence each (the Microdrama tools, A49); absent elsewhere. */
  readonly fields?: FieldProblem[];

  constructor(status: number, message: string, fields?: FieldProblem[]) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    if (fields?.length) this.fields = fields;
  }
}

/** The fields a refusal names (`{ error, fields }` over HTTP), or none. */
export function fieldsOf(cause: unknown): FieldProblem[] {
  const fields = typeof cause === "object" && cause !== null && "fields" in cause ? (cause as { fields: unknown }).fields : undefined;
  return Array.isArray(fields) ? fields.filter((field): field is FieldProblem => typeof field?.message === "string" && Array.isArray(field?.path)) : [];
}

async function parse<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => null)) as { error?: string; signIn?: string; fields?: FieldProblem[] } | null;
  // The session ended (signed out elsewhere, expired): go to the sign-in page and come back here.
  if (response.status === 401 && body?.signIn === "/login" && typeof window !== "undefined") {
    window.location.replace(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
  }
  if (!response.ok) throw new ApiError(response.status, body?.error ?? "The studio could not complete this request.", Array.isArray(body?.fields) ? body.fields : undefined);
  return body as T;
}

export async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  return parse<T>(await fetch(path, { cache: "no-store", signal }));
}

export async function sendJson<T>(path: string, body: unknown, method: "POST" | "PUT" | "DELETE" = "POST"): Promise<T> {
  return parse<T>(
    await fetch(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  );
}

/** Calls one roster tool, scoped to a project when `projectId` is given. */
export function callTool<T = unknown>(name: string, input: Record<string, unknown>, projectId?: string): Promise<T> {
  const path = projectId ? `/api/projects/${projectId}/tools/${name}` : `/api/tools/${name}`;
  return sendJson<T>(path, input);
}

/** The spending gate: submit a proposal the user approved. */
export function submitProposal(proposal: GenerationProposal, confirmUnquoted = false): Promise<SubmitResponse> {
  return sendJson(`/api/projects/${proposal.projectId}/proposals/submit`, { proposal, confirmUnquoted });
}

/**
 * "Add to this month": raises only the current budget period, up to the operator ceiling. `id` makes
 * a repeated click add once; `periodKey` is the period the person saw.
 */
export function extendBudget(request: { id: string; periodKey: string; amountUsd: number }): Promise<SettingsView & { created: boolean }> {
  return sendJson("/api/settings/budget", request);
}

export const UPLOAD_TYPES = "image/png,image/jpeg,image/webp";
export const AUDIO_UPLOAD_TYPES = "audio/flac,audio/wav,audio/x-wav,audio/mpeg,audio/mp4,audio/x-m4a,audio/aac,audio/ogg,audio/webm,.flac,.wav,.mp3,.m4a,.aac,.ogg";

/** Uploads one voice recording (any format ffmpeg reads; trimmed to 30 s) as an audio asset. */
export async function uploadVoice(file: File, projectId?: string | null): Promise<{ asset: Asset }> {
  const form = new FormData();
  form.set("audio", file);
  if (projectId) form.set("projectId", projectId);
  return parse(await fetch("/api/uploads?as=voice", { method: "POST", body: form }));
}

/** Uploads one image as an asset; `as: "sheet"` stores it as a reference sheet (needs a project). */
export async function uploadImage(file: File, projectId?: string | null, options: { as?: "sheet" } = {}): Promise<{ asset: Asset }> {
  const form = new FormData();
  form.set("image", file);
  if (projectId) form.set("projectId", projectId);
  return parse(await fetch(`/api/uploads${options.as ? `?as=${options.as}` : ""}`, { method: "POST", body: form }));
}

/** Whether a tool output is a generation proposal (the shape every spending tool returns). */
export function isProposal(value: unknown): value is GenerationProposal {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<Record<keyof GenerationProposal, unknown>>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.projectId === "string" &&
    typeof candidate.recipeId === "string" &&
    typeof candidate.count === "number" &&
    typeof candidate.estimate === "object" &&
    candidate.estimate !== null &&
    typeof candidate.target === "object" &&
    candidate.target !== null
  );
}

export function assetUrl(id: string, options: { poster?: boolean; download?: boolean } = {}): string {
  const query = [options.poster ? "poster" : "", options.download ? "download" : ""].filter(Boolean).join("&");
  return `/api/assets/${id}${query ? `?${query}` : ""}`;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return "Something went wrong.";
}

/**
 * The proposal card's recipe selector: the same proposal for another recipe. The server renders the
 * prompt in that model's style and makes the estimate; nothing runs.
 */
export function rerenderProposal(proposal: GenerationProposal, recipeId: string, count?: number): Promise<GenerationProposal> {
  return sendJson(`/api/projects/${proposal.projectId}/proposals/rerender`, { proposal, recipeId, ...(count ? { count } : {}) });
}

/**
 * A recipe selector query: a capability, reference count, and (optionally) the aspect ratio, the voice
 * sample, or the hosted voice a voice-over is read in (`voiceId`, so cloning recipes are not offered
 * for it), or a candidate's own job.
 */
export type RecipeOptionsQuery = { capability: string; references: number; aspectRatio?: string; voiceAssetId?: string; refTextGiven?: boolean; voiceId?: string } | { assetId: string };

/** The query string for `getRecipeOptions`. */
export function recipeOptionsParams(query: RecipeOptionsQuery): string {
  if ("assetId" in query) return new URLSearchParams({ assetId: query.assetId }).toString();
  return new URLSearchParams({ capability: query.capability, references: String(query.references), ...(query.aspectRatio ? { aspectRatio: query.aspectRatio } : {}), ...(query.voiceAssetId ? { voiceAssetId: query.voiceAssetId } : {}), ...(query.voiceId ? { voiceId: query.voiceId } : {}), ...(query.refTextGiven ? { refTextGiven: "1" } : {}) }).toString();
}

/** What the recipe selector lists: for a capability, reference count, and ratio, or for a candidate's own job. */
export function getRecipeOptions(projectId: string, query: RecipeOptionsQuery): Promise<RecipeOptionsView> {
  const params = recipeOptionsParams(query);
  return getJson(`/api/projects/${projectId}/recipe-options?${params}`);
}
