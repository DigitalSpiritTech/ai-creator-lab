/**
 * The free Router price probe (`./quotes`, `npm run spike:quotes`, B31): which bodies it prices, the
 * fetch guard that lets it reach `POST https://api.comfy.org/v2/models/<provider>/<model>/estimate`
 * and nothing else, and the reading of each estimate's range. Pure apart from the fetch passed in,
 * so the tests cover it offline.
 *
 * Bodies are built by the real `buildRouterBody` from the starter recipes (and the Settings adapter
 * for Nano Banana 2.1 from text). The Gemini cases add `generationConfig.maxOutputTokens` after the
 * build, at each candidate limit, to see how the quoted range moves; no recipe is changed here.
 * @packageDocumentation
 */
import { z } from "zod";
import type { RouterRecipe } from "@creator-lab/core/catalog";
import { buildRouterBody, type PreparedImage } from "@creator-lab/executors/router-body";

export const ESTIMATE_ORIGIN = "https://api.comfy.org";
const ESTIMATE_PATH = /^\/v2\/models\/[\w.-]+\/[\w.-]+\/estimate$/;

/** Output-token limits to price, beside no limit. */
export const CANDIDATE_LIMITS = [4096, 8192, 16384, 32768] as const;
export const SIZE_TIERS = ["1K", "2K", "4K"] as const;

/** Why a request may not leave the probe, or null when it is an estimate. */
export function estimateOnlyRefusal(url: string, method: string | undefined): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "not a URL";
  }
  if (parsed.origin !== ESTIMATE_ORIGIN) return `not ${ESTIMATE_ORIGIN}`;
  if ((method ?? "GET").toUpperCase() !== "POST") return "not a POST";
  if (parsed.search || parsed.hash) return "has a query or fragment";
  if (!ESTIMATE_PATH.test(parsed.pathname)) return "not an estimate route";
  return null;
}

/** Wraps a fetch so only estimate requests pass; anything else throws before it is sent. */
export function estimateOnlyFetch(inner: typeof fetch): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? (typeof input === "object" && "method" in input ? input.method : undefined);
    const refusal = estimateOnlyRefusal(url, method);
    if (refusal) throw new Error(`The quote probe refused a request (${refusal}).`);
    return inner(input, init);
  }) as typeof fetch;
}

export interface QuoteCase {
  id: string;
  label: string;
  model: string;
  body: Record<string, unknown>;
}

export interface CaseInputs {
  /** Recipes by id: the starters plus the Nano Banana 2.1 adapter recipe from text. */
  recipe: (id: string) => RouterRecipe;
  /** Two references (sheet, product) for an edit; one (the frame) for a refine or a clip. */
  images: { two: PreparedImage[]; one: PreparedImage[] };
  prompts: { frame: string; refine: string; clip: string };
}

const GEMINI = [
  { name: "Nano Banana Pro", t2i: "router-nano-banana-pro-t2i", edit: "router-nano-banana-pro-edit" },
  { name: "Nano Banana Pro 3", t2i: "router-nano-banana-pro-3-t2i", edit: "router-nano-banana-pro-3-edit" },
  { name: "Nano Banana 2.1", t2i: "router-vertexai-gemini-nano-banana-2.1-text-to-image", edit: "router-nano-banana-2.1-edit" },
] as const;

function withLimit(body: Record<string, unknown>, limit: number | undefined): Record<string, unknown> {
  if (limit === undefined) return body;
  const copy = structuredClone(body) as { generationConfig?: Record<string, unknown> };
  copy.generationConfig = { ...(copy.generationConfig ?? {}), maxOutputTokens: limit };
  return copy as Record<string, unknown>;
}

/** Every body the probe prices, in print order. */
export function quoteCases(inputs: CaseInputs): QuoteCase[] {
  const cases: QuoteCase[] = [];
  for (const family of GEMINI) {
    for (const mode of ["t2i", "edit"] as const) {
      const recipe = inputs.recipe(family[mode]);
      const images = mode === "edit" ? inputs.images.two : [];
      for (const tier of SIZE_TIERS) {
        const body = buildRouterBody(recipe, { prompt: inputs.prompts.frame, images: images.map(() => "ref"), aspectRatio: "9:16", sizeTier: tier }, images);
        for (const limit of [undefined, ...CANDIDATE_LIMITS]) {
          cases.push({
            id: `${recipe.id}|${tier}|${limit ?? "none"}`,
            label: `${family.name} ${mode === "edit" ? "edit, 2 refs" : "from text"}, ${tier}, limit ${limit ?? "none"}`,
            model: recipe.model,
            body: withLimit(body, limit),
          });
        }
      }
    }
  }
  // The Quick Ad as it is sent: its frames and refine (Sunburst), the former Nano Banana defaults, and the clip.
  const edit = inputs.recipe("router-nano-banana-2.1-edit");
  // The Quick Ad's frames now default to GPT Image 2.6 Sunburst; the Nano Banana cases are the former defaults, for comparison.
  const sunT2i = inputs.recipe("router-gpt-image-2.6-sunburst-t2i");
  const sunEdit = inputs.recipe("router-gpt-image-2.6-sunburst-edit");
  cases.push({ id: "quick-ad|sunburst-frame-t2i", label: "Quick Ad frame from text: GPT Image 2.6 Sunburst, 9:16", model: sunT2i.model, body: buildRouterBody(sunT2i, { prompt: inputs.prompts.frame, images: [], aspectRatio: "9:16" }, []) });
  cases.push({ id: "quick-ad|sunburst-frame-edit", label: "Quick Ad frame: GPT Image 2.6 Sunburst edit, 2 refs, 9:16", model: sunEdit.model, body: buildRouterBody(sunEdit, { prompt: inputs.prompts.frame, images: ["a", "b"], aspectRatio: "9:16" }, inputs.images.two) });
  cases.push({ id: "quick-ad|sunburst-refine", label: "Quick Ad refine: GPT Image 2.6 Sunburst edit, 1 ref, 9:16", model: sunEdit.model, body: buildRouterBody(sunEdit, { prompt: inputs.prompts.refine, images: ["a"], aspectRatio: "9:16" }, inputs.images.one) });
  cases.push({ id: "quick-ad|frame-edit", label: "Former Quick Ad frame: Nano Banana 2.1 edit, 2 refs, 1K", model: edit.model, body: buildRouterBody(edit, { prompt: inputs.prompts.frame, images: ["a", "b"], aspectRatio: "9:16" }, inputs.images.two) });
  cases.push({ id: "quick-ad|refine", label: "Former Quick Ad refine: Nano Banana 2.1 edit, 1 ref, 1K", model: edit.model, body: buildRouterBody(edit, { prompt: inputs.prompts.refine, images: ["a"], aspectRatio: "9:16" }, inputs.images.one) });
  const kling = inputs.recipe("router-kling-3-omni-i2v");
  cases.push({ id: "quick-ad|clip", label: "Quick Ad clip: Kling 3.0 Omni image to video, 4 s, 9:16", model: kling.model, body: buildRouterBody(kling, { prompt: inputs.prompts.clip, images: ["a"], aspectRatio: "9:16", durationSeconds: 4 }, inputs.images.one) });
  return cases;
}

const DecimalSchema = z.string().regex(/^\d{1,5}(\.\d{1,8})?$/);
const EstimateSchema = z.discriminatedUnion("source", [
  z.object({ source: z.literal("exact"), amount: DecimalSchema, currency: z.literal("USD") }).passthrough(),
  z.object({ source: z.literal("estimated"), min_amount: DecimalSchema, max_amount: DecimalSchema, currency: z.literal("USD") }).passthrough(),
  z.object({ source: z.literal("unknown"), reason: z.string() }).passthrough(),
]);

export type QuoteResult = { kind: "range"; minUsd: number; maxUsd: number; exact: boolean } | { kind: "none"; reason: string };

/**
 * What a failed request prints: the guard's own refusal, else only the error's class name. A raw
 * message could carry what a library put in it (headers, the URL), and output lands in a transcript.
 */
function describeFailure(error: unknown): string {
  if (error instanceof Error && error.message.startsWith("The quote probe refused a request")) return error.message;
  return `request failed (${error instanceof Error ? error.name : "unknown error"})`;
}

/** Prices one body through the guard. The key goes only in the request header and is never in the result. */
export async function quoteOne(apiKey: string, item: QuoteCase, fetchImpl: typeof fetch): Promise<QuoteResult> {
  const guarded = estimateOnlyFetch(fetchImpl);
  const response = await guarded(`${ESTIMATE_ORIGIN}/v2/models/${item.model}/estimate`, {
    method: "POST",
    headers: { "X-API-Key": apiKey, "Content-Type": "application/json" },
    body: JSON.stringify(item.body),
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  }).catch((error: unknown) => ({ failed: describeFailure(error) }));
  if ("failed" in response) return { kind: "none", reason: response.failed };
  if (!response.ok) {
    await response.body?.cancel();
    return { kind: "none", reason: `HTTP ${response.status}` };
  }
  const parsed = EstimateSchema.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) return { kind: "none", reason: "estimate not understood" };
  if (parsed.data.source === "unknown") return { kind: "none", reason: `unknown: ${parsed.data.reason.slice(0, 120)}` };
  if (parsed.data.source === "exact") return { kind: "range", minUsd: Number(parsed.data.amount), maxUsd: Number(parsed.data.amount), exact: true };
  return { kind: "range", minUsd: Number(parsed.data.min_amount), maxUsd: Number(parsed.data.max_amount), exact: false };
}

/** One printed line per case; the credits column uses 210 credits per USD. */
export function quoteLine(item: QuoteCase, result: QuoteResult | null): string {
  if (!result) return `| ${item.label} | ${item.model} | (dry run) | | |`;
  if (result.kind === "none") return `| ${item.label} | ${item.model} | no quote: ${result.reason.replaceAll("|", "/")} | | |`;
  const credits = (usd: number) => Math.round(usd * 210 * 100) / 100;
  return `| ${item.label} | ${item.model} | ${result.exact ? "exact" : "range"} | ${result.minUsd} to ${result.maxUsd} USD | ${credits(result.minUsd)} to ${credits(result.maxUsd)} credits |`;
}
