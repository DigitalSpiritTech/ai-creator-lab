/**
 * Request shapes shared by the starter Router recipes (`./defaults`) and the Settings adapters
 * (`./router-adapters`): the Gemini image body (Nano Banana family) and the OpenAI GPT Image body.
 * Pure data; both modules build their recipes from these so a starter and an adapter for the same
 * model send the same body.
 * @packageDocumentation
 */
import type { AspectRatio } from "@creator-lab/core/catalog";

export const GEMINI_RATIOS = ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "9:16", "16:9", "21:9"] as const satisfies readonly AspectRatio[];

/**
 * The Gemini image request shape (Nano Banana family on Vertex AI): prompt text plus inline reference
 * parts; with no `references` the recipe generates from the prompt alone.
 */
export function geminiImageFieldMap(references?: { min: number; max: number }) {
  return {
    template: {
      contents: [{ role: "user", parts: [] }],
      generationConfig: { responseModalities: ["IMAGE"], imageConfig: { imageOutputOptions: { mimeType: "image/png" } } },
      uploadImagesToStorage: true,
    },
    prompt: { path: "contents.0.parts.0.text" },
    ...(references
      ? {
          images: {
            path: "contents.0.parts",
            mode: "append",
            encoding: "base64",
            item: { inlineData: { mimeType: "{mime}", data: "{data}" } },
            min: references.min,
            max: references.max,
          },
        }
      : {}),
    aspectRatio: { path: "generationConfig.imageConfig.aspectRatio" },
    sizeTier: { path: "generationConfig.imageConfig.imageSize" },
    seed: { path: "generationConfig.seed" },
    output: "gemini",
  };
}

/**
 * The three standard GPT Image sizes, by the ratio each one is. Models before GPT Image 2 (1.5 and
 * earlier) take only these, so they offer only 1:1, 2:3 and 3:2: 1024x1536 sent for 9:16 comes back
 * 2:3, which the retrieval check (3 percent) refuses after the run is paid for.
 */
export const OPENAI_STANDARD_SIZES = { "1:1": "1024x1024", "2:3": "1024x1536", "3:2": "1536x1024" } as const satisfies Partial<Record<AspectRatio, string>>;

/**
 * Sizes for GPT Image 2, 2.5 and 2.6 (Flare and Sunburst), which take a custom size: each side a
 * multiple of 16, at most 3:1, and 655,360 to 8,294,400 pixels in all. Every size here is exactly
 * its ratio and about as many pixels as the standard 1024x1536, so the price stays near the
 * standard one.
 */
export const OPENAI_CUSTOM_SIZES = {
  ...OPENAI_STANDARD_SIZES,
  "9:16": "864x1536",
  "16:9": "1536x864",
  "4:5": "1024x1280",
  "3:4": "960x1280",
  "4:3": "1280x960",
} as const satisfies Partial<Record<AspectRatio, string>>;

/** At most 16 images in `image` (one data URI or an array of them), per the published schema. */
export const OPENAI_MAX_IMAGES = 16;

/** Whether a GPT Image model takes custom sizes: GPT Image 2 and later. */
export function openaiTakesCustomSizes(model: string): boolean {
  const name = model.split("/")[1]?.toLowerCase() ?? "";
  const version = /^gpt-image-(\d+(?:\.\d+)?)/.exec(name)?.[1];
  return version !== undefined && Number(version) >= 2;
}

/** The sizes a GPT Image model is sent, by ratio. */
export function openaiSizes(model: string): Partial<Record<AspectRatio, string>> {
  return openaiTakesCustomSizes(model) ? { ...OPENAI_CUSTOM_SIZES } : { ...OPENAI_STANDARD_SIZES };
}

/**
 * The OpenAI GPT Image body: one model id serves generation and edit, and the presence of `image`
 * (data URIs, one to 16) selects the edit. Medium quality, PNG, one image.
 */
export function openaiImageFieldMap(model: string, references?: { min: number; max: number }) {
  return {
    template: { n: 1, quality: "medium", output_format: "png" },
    prompt: { path: "prompt" },
    ...(references ? { images: { path: "image", mode: "append", encoding: "data_url", item: "{data}", min: references.min, max: references.max } } : {}),
    aspectRatio: { path: "size", values: openaiSizes(model) },
    output: "openai",
  };
}
