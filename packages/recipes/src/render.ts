/**
 * Per-model prompt rendering: one shot spec in, the prompt in the recipe's own grammar out. Each
 * prompt style (see `PromptStyleSchema`) has a renderer per spec kind; a style without a renderer
 * for a kind uses the house (`standard`) one, which is what every model got before shot specs.
 *
 * | Style | Native renderers | Module |
 * | --- | --- | --- |
 * | standard | every kind | `prompts.ts` (Z-Image, Qwen Image Edit, FLUX.2, LTX and the other video models, the take, the read, Whisper's vocabulary) |
 * | krea | face | `prompts.ts` (`kreaFacePrompt`) |
 * | gemini-image | face, body, sheet, product photo, still, refine | `prompts-gemini-image.ts` |
 * | gpt-image | face, body, sheet, product photo, still, refine | `prompts-gpt-image.ts` |
 * | minimax-h3 | clip (start and first-last) | `prompts-minimax-h3.ts` via {@link h3ClipSpec} |
 *
 * Renderers are pure, never throw on content, and stay within the recipe's limit
 * ({@link promptLimit}); a spec that cannot be rendered for a model returns a readable error.
 * They reach the app through the plugin registry ({@link STARTER_RENDERERS}).
 * @packageDocumentation
 */
import { type PromptStyle, type PromptStyleSource, inferPromptStyle } from "@creator-lab/core/catalog";
import { readText } from "@creator-lab/core/domain/read";
import type { ClipSpec, ShotSpec } from "@creator-lab/core/domain/shot-spec";
import type { PromptRendererContribution, RendererTable, ShotRenderers } from "@creator-lab/core/registry";
import { geminiBodyPrompt, geminiFacePrompt, geminiProductPhotoPrompt, geminiRefinePrompt, geminiSheetPrompt, geminiStillPrompt } from "./prompts-gemini-image";
import { gptBodyPrompt, gptFacePrompt, gptProductPhotoPrompt, gptRefinePrompt, gptSheetPrompt, gptStillPrompt } from "./prompts-gpt-image";
import { H3_HORIZONTAL_STYLE, H3_PROMPT_LIMIT, type H3ShotSpecInput, renderH3SingleShot } from "./prompts-minimax-h3";
import { castShape, onCameraSpeaker, otherOf, singleToCamera } from "./cast-roles";
import {
  PROMPT_LIMIT,
  bodyPrompt,
  clipPrompt,
  facePrompt,
  kreaFacePrompt,
  productPhotoPrompt,
  referenceSheetPrompt,
  refinePrompt,
  stillPrompt,
  takePrompt,
  withoutProductName,
} from "./prompts";

export type RenderResult = { ok: true; prompt: string; style: PromptStyle } | { ok: false; style: PromptStyle; error: string };

const STANDARD: Required<ShotRenderers> = {
  face: (spec) => facePrompt(spec, spec.garment),
  body: (spec) => bodyPrompt(spec, spec.backdrop, { photographed: spec.photographed }),
  sheet: (spec) => referenceSheetPrompt(spec, spec.wardrobe, { photographed: spec.photographed }),
  product_photo: (spec) => productPhotoPrompt(spec.product, spec.setting),
  still: (spec) =>
    stillPrompt({
      beat: spec.beat,
      bible: spec.visualCore ? { visualCore: spec.visualCore } : undefined,
      wardrobe: spec.wardrobe,
      character: spec.character,
      product: spec.product,
      set: spec.set,
      format: spec.format,
      recompose: spec.recompose,
      ...(spec.cast ? { cast: spec.cast } : {}),
      ...(spec.episode ? { episode: true } : {}),
    }),
  refine: (spec) => refinePrompt(spec.instruction, spec.subject),
  clip: (spec) =>
    clipPrompt(spec.beat, { product: spec.product, speech: spec.mode === "speech", format: spec.format, ...(spec.cast ? { cast: spec.cast } : {}), ...(spec.episode ? { episode: true } : {}) }),
  speech: (spec) => spec.line,
  // The recording's read: each line its own sentence and paragraph, so the voice pauses between lines.
  read: (spec) => readText(spec.lines),
  take: (spec) => takePrompt({ setting: spec.setting, lines: spec.lines, product: spec.product }),
  // Whisper reads its prompt as earlier context, so the script's own words make the spelling stick.
  transcript: (spec) => spec.vocabulary,
  free: (spec) => spec.prompt,
};

/**
 * The renderers this package registers (through `starterRecipesPlugin`), one contribution per
 * prompt style. Another plugin can add the kinds a style does not render yet.
 */
export const STARTER_RENDERERS: readonly PromptRendererContribution[] = [
  { promptStyle: "standard", render: STANDARD, limit: PROMPT_LIMIT },
  { promptStyle: "krea", render: { face: (spec) => kreaFacePrompt(spec, spec.garment) } },
  {
    promptStyle: "gemini-image",
    render: {
      face: geminiFacePrompt,
      body: geminiBodyPrompt,
      sheet: geminiSheetPrompt,
      product_photo: geminiProductPhotoPrompt,
      still: geminiStillPrompt,
      refine: geminiRefinePrompt,
    },
  },
  {
    promptStyle: "gpt-image",
    render: {
      face: gptFacePrompt,
      body: gptBodyPrompt,
      sheet: gptSheetPrompt,
      product_photo: gptProductPhotoPrompt,
      still: gptStillPrompt,
      refine: gptRefinePrompt,
    },
  },
  { promptStyle: "minimax-h3", render: { clip: renderH3Clip }, limit: H3_PROMPT_LIMIT },
];

/** The starter renderers as a table: the default for callers that do not pass the registry's. */
export const STARTER_RENDERER_TABLE: RendererTable = Object.fromEntries(STARTER_RENDERERS.map(({ promptStyle, render, limit }) => [promptStyle, { render, limit }]));

/** The longest prompt a style's renderer may return (free prompts keep their own 8000 bound). */
export function promptLimit(style: PromptStyle, table: RendererTable = STARTER_RENDERER_TABLE): number {
  return table[style]?.limit ?? PROMPT_LIMIT;
}

/** Whether a style writes its own prompt for this kind of spec rather than the house prompt. */
export function rendersNatively(style: PromptStyle, kind: ShotSpec["kind"], table: RendererTable = STARTER_RENDERER_TABLE): boolean {
  return style === "standard" || table[style]?.render[kind] !== undefined;
}

/**
 * Renders a spec for a recipe in the recipe's prompt style. `table` is the plugin registry's
 * renderers (`registry.renderers()`); without one, the starter renderers.
 */
export function renderPrompt(spec: ShotSpec, recipe: PromptStyleSource, table: RendererTable = STARTER_RENDERER_TABLE): RenderResult {
  const style = inferPromptStyle(recipe);
  const own = table[style]?.render[spec.kind];
  const renderer = (own ?? table.standard?.render[spec.kind] ?? STANDARD[spec.kind]) as (value: ShotSpec) => string | { error: string };
  const used: PromptStyle = own ? style : "standard";
  const output = renderer(spec);
  if (typeof output !== "string") return { ok: false, style: used, error: output.error };
  const limit = spec.kind === "free" ? 8000 : promptLimit(used, table);
  if (output.length > limit) return { ok: false, style: used, error: `The ${used} prompt is ${output.length} characters; the limit is ${limit}. Shorten the beat's visual or the setting.` };
  return { ok: true, prompt: output, style: used };
}

/** Text H3 reads as free text: no double quotes (they render as on-screen text) and no tags. */
function plain(value: string): string {
  return value.replace(/["“”]/g, "").replace(/<[^<>]*>/g, "").replace(/\s{2,}/g, " ").trim();
}

/**
 * Text cut to an H3 field's limit at a word boundary, without a trailing comma or ellipsis (H3
 * reads an ellipsis as trailing speech). The script and bible allow longer fields than H3 does.
 */
export function clampWords(value: string, max: number): string {
  if (value.length <= max) return value;
  const cut = value.slice(0, max + 1);
  const space = cut.lastIndexOf(" ");
  return (space > max / 2 ? cut.slice(0, space) : value.slice(0, max)).replace(/[\s,;:.\-]+$/, "");
}

/** The H3 spec's field limits for text that comes from the script and the bible. */
const H3_LIMITS = { name: 60, description: 600, wardrobe: 200, voice: 200, shows: 300, setting: 300 } as const;

function speakerId(name: string): string {
  const first = name.trim().split(/\s+/)[0]?.toLowerCase().replace(/[^a-z0-9-]/g, "") ?? "";
  return /^[a-z]/.test(first) ? first.slice(0, 40) : "creator";
}

/**
 * The H3 shot spec for one beat's clip: the approved still is <Picture 1> (the first frame), the
 * ending still <Picture 2> for first and last frame. The base modes anchor to <Picture 1>, so the
 * character's look and the product's appearance are carried by the image; the bible and card text
 * are passed only because the schema defines subjects with them. Talking beats carry the line as
 * dialogue; b-roll and text cards are ambient (their voice-over is mixed in at export).
 *
 * The format sets the look: a vertical piece is handheld phone video (the default style), a
 * horizontal one is a steady eye-level camera, and the talking creator looks into the lens of either.
 */
export function h3ClipSpec(spec: ClipSpec): H3ShotSpecInput {
  const shape = castShape(spec);
  if (shape !== "plain") return h3CastClipSpec(spec, spec.cast!, shape === "drama");
  const { beat, character, product } = spec;
  const horizontal = spec.format === "16:9";
  const talking = beat.type === "talking" && !!character;
  const id = character ? speakerId(character.name) : "creator";
  const name = character ? clampWords(character.name.trim().split(/\s+/)[0], H3_LIMITS.name) : "";
  const visual = clampWords(plain(product ? withoutProductName(beat.visual, product) : beat.visual), H3_LIMITS.shows);
  const setting = clampWords(plain(beat.setting), H3_LIMITS.setting) || "the setting shown in <Picture 1>";
  const subjects = talking ? [id] : [];
  return {
    ...(horizontal ? { style: H3_HORIZONTAL_STYLE } : {}),
    durationSeconds: spec.durationSeconds,
    subjects: talking ? [{ id, name, description: clampWords(plain(character.visualCore), H3_LIMITS.description), wardrobe: clampWords(plain(character.wardrobe), H3_LIMITS.wardrobe), ...(character.voice ? { voice: clampWords(plain(character.voice), H3_LIMITS.voice) } : {}) }] : [],
    pictures: [
      { index: 1, role: "first_frame", shot: 1, ...(talking ? { subject: id } : {}), shows: visual },
      ...(spec.mode === "first_last" ? [{ index: 2, role: "last_frame" as const, shot: 1, ...(talking ? { subject: id } : {}), shows: "the same shot a few seconds later" }] : []),
    ],
    shots: [
      {
        startSeconds: 0,
        endSeconds: spec.durationSeconds,
        framing: beat.type === "talking" ? "medium close-up" : beat.type === "broll" ? "close-up" : "medium shot",
        setting,
        lighting: "the light shown in <Picture 1>",
        subjects,
        action:
          beat.type === "talking"
            ? `${talking ? name : "The person"} looks into the ${horizontal ? "camera" : "phone camera"} and talks with an easy smile and small natural head movement`
            : beat.type === "broll"
              ? "The action shown in <Picture 1> continues in one simple, smooth motion"
              : "The scene stays almost still with very subtle natural motion",
        camera:
          beat.type === "talking"
            ? horizontal
              ? { move: "static", detail: "at eye level, keeping the framing of <Picture 1>" }
              : { move: "shake_slightly", amplitude: "small" }
            : beat.type === "broll"
              ? { move: "push_in", amplitude: "small", speed: "slow" }
              : { move: "static" },
        ...(product && beat.productVisible ? { product: "facing the camera" } : {}),
      },
    ],
    dialogue: talking && beat.spokenLine ? [{ speaker: id, shot: 1, text: plain(beat.spokenLine).replace(/\.\.\.|…/g, ","), ...(character.voice ? {} : { tone: "in a relaxed, natural voice" }) }] : [],
    ...(product ? { product: { name: product.name, ...(product.appearance ? { appearance: product.appearance } : {}) } } : {}),
    soundscape: `Quiet ambient sound of ${setting.replace(/^the setting shown in <Picture 1>$/, "the room")}.`,
    music: "N/A",
  };
}

/** A drama shot's look in H3's "uses a ... style" phrase: a scene, not a creator's phone video. */
const H3_SCENE_STYLE = { "9:16": "live-action, candid vertical drama", "16:9": "live-action, candid horizontal 16:9 drama" } as const;

/**
 * The H3 shot spec for a beat whose named cast shapes it (`./cast-roles`): every person in frame is a
 * subject <Picture 1> shows (so the base mode points at the image instead of restating them), and
 * only the speaker has a line (the renderer keeps every subject without one silent: "lips remain
 * closed"). In an episode (`drama`), a drama scene's look: with two in frame the speaker turns to the
 * listener; one person talking looks just off camera at the person they talk to, never into the lens.
 * Outside one (two in frame), the piece's own look: the speaker looks into the camera as its creator
 * would, in its own camera, and the other stays quiet beside them.
 */
function h3CastClipSpec(spec: ClipSpec, cast: NonNullable<ClipSpec["cast"]>, drama = true): H3ShotSpecInput {
  const { beat, product } = spec;
  const horizontal = spec.format === "16:9";
  const two = cast.length > 1;
  const ids: string[] = [];
  for (const member of cast) {
    const base = speakerId(member.name);
    ids.push(ids.includes(base) ? `${base.slice(0, 37)}-${ids.length + 1}` : base);
  }
  const names = cast.map((member) => clampWords(member.name.trim().split(/\s+/)[0], H3_LIMITS.name));
  const speaker = onCameraSpeaker(cast, beat.type);
  const lead = Math.max(0, speaker);
  const visual = clampWords(plain(product ? withoutProductName(beat.visual, product) : beat.visual), H3_LIMITS.shows);
  const setting = clampWords(plain(beat.setting), H3_LIMITS.setting) || "the setting shown in <Picture 1>";
  const shown = { subject: ids[lead], ...(two ? { subjects: ids } : {}) };
  const talker = speaker >= 0 ? cast[speaker] : undefined;
  // Outside an episode the pair is in the piece's look: its style, its talking camera, its tone.
  const style = drama ? { style: H3_SCENE_STYLE[horizontal ? "16:9" : "9:16"] } : horizontal ? { style: H3_HORIZONTAL_STYLE } : {};
  const talkingCamera = drama || horizontal ? ({ move: "static", detail: "at eye level, keeping the framing of <Picture 1>" } as const) : ({ move: "shake_slightly", amplitude: "small" } as const);
  return {
    ...style,
    durationSeconds: spec.durationSeconds,
    subjects: cast.map((member, index) => ({
      id: ids[index],
      name: names[index],
      description: clampWords(plain(member.visualCore), H3_LIMITS.description),
      wardrobe: clampWords(plain(member.wardrobe), H3_LIMITS.wardrobe),
      ...(index === speaker && member.voice ? { voice: clampWords(plain(member.voice), H3_LIMITS.voice) } : {}),
    })),
    pictures: [
      { index: 1, role: "first_frame", shot: 1, ...shown, shows: visual },
      ...(spec.mode === "first_last" ? [{ index: 2, role: "last_frame" as const, shot: 1, ...shown, shows: "the same shot a few seconds later" }] : []),
    ],
    shots: [
      {
        startSeconds: 0,
        endSeconds: spec.durationSeconds,
        framing: two ? "medium two-shot" : speaker === 0 ? "medium close-up" : beat.type === "textcard" ? "medium shot" : "close-up",
        setting,
        lighting: "the light shown in <Picture 1>",
        subjects: ids,
        action:
          speaker >= 0 && !two
            ? singleToCamera(cast, beat)
              ? `${names[0]} looks straight into the lens and talks with small natural head movement`
              : `${names[0]} looks just off camera at the person they are talking to and talks with small natural head movement, never into the lens`
            : speaker >= 0 && !drama
              ? `${names[speaker]} looks into the ${horizontal ? "camera" : "phone camera"} and talks with an easy smile and small natural head movement while ${names[otherOf(speaker)]} stays quiet beside them`
              : speaker >= 0
                ? `${names[speaker]} turns to ${names[otherOf(speaker)]} and talks with small natural head movement while ${names[otherOf(speaker)]} listens, eyes on ${names[speaker]}`
              : beat.type === "textcard"
                ? "The scene stays almost still with very subtle natural motion"
                : `The moment shown in <Picture 1> continues in one simple, smooth motion, ${two ? "both people reacting in silence" : `${names[0]} reacting in silence`}`,
        // A drama shot is filmed at eye level, never as a handheld phone (H3's shake_slightly says "phone").
        camera:
          speaker >= 0 || beat.type === "talking"
            ? talkingCamera
            : beat.type === "broll"
              ? { move: "push_in", amplitude: "small", speed: "slow" }
              : { move: "static" },
        ...(product && beat.productVisible ? { product: "facing the camera" } : {}),
      },
    ],
    dialogue:
      talker && beat.spokenLine
        ? [{ speaker: ids[speaker], shot: 1, text: plain(beat.spokenLine).replace(/\.\.\.|…/g, ","), ...(talker.voice ? {} : { tone: drama ? "in a natural, conversational voice" : "in a relaxed, natural voice" }) }]
        : [],
    ...(product ? { product: { name: product.name, ...(product.appearance ? { appearance: product.appearance } : {}) } } : {}),
    soundscape: `Quiet ambient sound of ${setting.replace(/^the setting shown in <Picture 1>$/, "the room")}.`,
    music: "N/A",
  };
}

/** The H3 base-mode prompt for a clip spec; speech-driven clips are not an H3 mode. */
export function renderH3Clip(spec: ClipSpec): string | { error: string } {
  if (spec.mode === "speech") return { error: "MiniMax H3 does not lip-sync to a recording; use a speech to video recipe." };
  const rendered = renderH3SingleShot(h3ClipSpec(spec));
  // The H3 schema's messages are plain sentences behind a field path; the path means nothing to a person.
  if (!rendered.ok) return { error: `MiniMax H3 cannot render beat ${spec.beat.index}: ${rendered.errors[0].replace(/^[\w.]+: /, "")}` };
  return rendered.prompt;
}
