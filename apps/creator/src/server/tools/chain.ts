/**
 * The Chain step in the tools layer: whether a clip proposal is made in one run or as a chained
 * recording, decided per recipe by `resolveLengthStrategy` (native, a whole-recording workflow, or chained
 * segments), and what a chained candidate needs (segment prompts with continuity, the starting
 * still, an identity reference where the recipe takes one, and the voice recording as the audio spine).
 * `buildProposal` and `submit_proposal` both ask here, so the card, the price, and what runs agree.
 * @packageDocumentation
 */
import {
  type ChainPlan,
  LENGTH_LABELS,
  LENGTH_TOLERANCE_SECONDS,
  type LengthStrategy,
  type ReadCutPlan,
  type ReadPause,
  type Recipe,
  backendAllowsCustomGraphs,
  describeReadCuts,
  imageSlotNames,
  nativeMaxSeconds,
  planReadCuts,
  recipeFps,
  recipeMaxFrames,
  resolveLengthStrategy,
} from "@creator-lab/core/catalog";
import type { Asset } from "@creator-lab/core/domain/asset";
import { wordCount } from "@creator-lab/core/domain/common";
import { MAX_TAKE_SECONDS } from "@creator-lab/core/domain/edl";
import { fail } from "@creator-lab/core/domain/failure";
import type { EstimateSummary, GenerationInput, GenerationTarget } from "@creator-lab/core/domain/job";
import type { ClipSpec, ShotSpec, SpokenLine, TakeSpec } from "@creator-lab/core/domain/shot-spec";
import type { EstimateOutcome } from "@creator-lab/executors";
import { type ChainSegmentPrompt, renderChain } from "@creator-lab/recipes/chain";
import { renderPrompt } from "@creator-lab/recipes/render";
import { serverPlugins } from "@/plugins/server";
import { resolveMediaPath } from "@/server/media/paths";
import { readPauses } from "@/server/media/read";
import { assertReadMatches, pieceScript } from "@/server/tools/read";
import type { ToolContext } from "@/server/tools/registry";
import { requireGeneration } from "@/server/tools/registry";

/** A clip proposal made as a chained recording. */
export interface ChainedTake {
  strategy: Extract<LengthStrategy, { kind: "chained" }>;
  plan: ChainPlan;
  prompts: ChainSegmentPrompt[];
  /** The first frame of segment 1. */
  still: Asset;
  /** An identity reference passed beside each segment's start frame, when the recipe takes two images. */
  identity: Asset | null;
  /** The voice recording that is the clip's one audio track (and what speech-driven segments follow). */
  spine: Asset | null;
  /**
   * `cut` for a recording made from an approved read (A41): segments cut at the read's pauses,
   * trimmed to their slices and joined with hard cuts, the leveled read as the sound.
   */
  join?: "cut";
  /** For a recording made from a read: where it is cut, and that in words for the card. */
  cuts?: ReadCutPlan;
  cutNote?: string;
}

/** How many images one run of a recipe takes at most. */
function maxImages(recipe: Recipe): number {
  if (recipe.kind === "workflow") return imageSlotNames(recipe.sidecar).length;
  if (recipe.kind === "router") return recipe.fieldMap.images?.max ?? 0;
  return recipe.limits.maxReferences ?? 16;
}

/** Whether the backend a recipe is bound to runs custom graphs (Cloud and self-hosted ComfyUI). */
function customGraphs(context: ToolContext, recipe: Recipe): boolean {
  if (recipe.kind !== "workflow" || !recipe.backendId) return true;
  const backend = requireGeneration(context).routing?.().backends.find((entry) => entry.id === recipe.backendId);
  return backendAllowsCustomGraphs(backend?.kind);
}

/** The approved voice recording of a shot's beat, when the target is a shot and one is approved. */
function approvedVoice(context: ToolContext, target: GenerationTarget): Asset | null {
  if (target.kind !== "shot") return null;
  const shot = context.store.content.get(target.contentId)?.shots.find((entry) => entry.beatIndex === target.beatIndex);
  if (!shot || shot.voice.state !== "approved") return null;
  const asset = context.store.assets.get(shot.voice.assetId);
  return asset && asset.kind === "audio" && asset.audio && asset.state.state === "active" ? asset : null;
}

/** The project's character as an identity reference: the approved sheet, else the locked face. */
function identityReference(context: ToolContext, projectId: string): Asset | null {
  for (const link of context.store.library.listLinks(projectId)) {
    if (link.kind !== "character") continue;
    const item = context.store.library.get(link.itemId);
    if (!item || item.kind !== "character" || item.archived) continue;
    const id = link.sheetAssetId ?? item.bible.references.faceAssetId;
    const asset = id ? context.store.assets.get(id) : undefined;
    if (asset && asset.state.state === "active") return asset;
  }
  return null;
}

/**
 * An Ad's full talking recording (recording with cutaways) as one long talking clip spec, so it is
 * chained like any long clip: every beat's line in order is the line shared out across segments,
 * the opening beat's visual and setting are the picture. The spec is not re-parsed as a whole (a
 * recording runs past a beat's 15 s); each segment's share is checked by `renderChain` as usual.
 */
export function takeAsClip(spec: TakeSpec): ClipSpec {
  return {
    kind: "clip",
    mode: "start",
    format: spec.format,
    durationSeconds: spec.durationSeconds,
    beat: {
      index: spec.lines[0]?.beatIndex ?? 1,
      type: "talking",
      purpose: "hook",
      spokenLine: spec.lines.map((line) => line.text.trim()).join(" "),
      onScreenText: "",
      visual: spec.visual,
      setting: spec.setting,
      productVisible: spec.product !== undefined,
      durationSeconds: Math.min(15, spec.durationSeconds),
      notes: "",
      section: "",
    },
    ...(spec.character ? { character: spec.character } : {}),
    ...(spec.product ? { product: spec.product } : {}),
  };
}

/** The clip spec a chained recording splits: a clip's own, or a talking recording's as one clip. */
function chainableSpec(shot: ShotSpec): ClipSpec | undefined {
  if (shot.kind === "clip") return shot;
  if (shot.kind === "take") return takeAsClip(shot);
  return undefined;
}

/** The pause left after the voice in a lip-synced clip (generate_clip mode speech). */
export const SPEECH_BREATH_SECONDS = 0.4;

/**
 * A lip-synced clip's length on the recipe that makes it (A52). generate_clip in mode speech asks for
 * the voice plus a breath ({@link SPEECH_BREATH_SECONDS}, within the beat); when the voice alone is
 * one run of this recipe but the breath would push it into a second, the breath is shortened to what
 * fits, so a 4.5 s line in a 5 s beat is one run of Wan 2.2 S2V (4.813 s) rather than two chained
 * segments. A length asked for past the breath is kept, and a voice longer than one run still chains.
 * Returns the length and a sentence for the card, or undefined when the length stands.
 */
export function speechClipLength(
  context: ToolContext,
  args: { recipe: Recipe; shot: ShotSpec; durationSeconds: number | undefined; assets: Asset[] },
): { durationSeconds: number; note: string } | undefined {
  const { recipe, shot, durationSeconds } = args;
  if (shot.kind !== "clip" || shot.mode !== "speech" || recipe.capability !== "speech_to_video" || durationSeconds === undefined) return undefined;
  const voice = args.assets.find((asset) => asset.kind === "audio")?.audio?.durationSeconds;
  if (voice === undefined || durationSeconds <= voice || durationSeconds - voice > SPEECH_BREATH_SECONDS + 0.01) return undefined;
  const graphs = { customGraphs: customGraphs(context, recipe) };
  if (resolveLengthStrategy(recipe, durationSeconds, graphs).kind !== "chained") return undefined;
  const one = resolveLengthStrategy(recipe, voice, graphs);
  if (one.kind !== "native") return undefined;
  // One run's stated length, to the millisecond (Wan 2.2 S2V: 77 frames at 16 fps, 4.813 s, still 77 frames).
  const fitted = Math.max(voice, Math.floor(one.maxSeconds * 1000) / 1000);
  if (resolveLengthStrategy(recipe, fitted, graphs).kind !== "native") return undefined;
  const pause = fitted - voice;
  return {
    durationSeconds: fitted,
    note: `The voice lasts ${voice.toFixed(2)} s; the pause after it is ${pause >= 0.005 ? `shortened to ${pause.toFixed(2)} s` : "left out"} so the clip is one run (${fitted.toFixed(2)} s).`,
  };
}

/**
 * Refuses a video proposal longer than one run of its recipe that is not a clip or talking-recording
 * spec (a hand-written prompt through propose_candidates): only those know the line to split into segments.
 */
export function assertOneRunLength(context: ToolContext, recipe: Recipe, shot: ShotSpec, durationSeconds: number | undefined): void {
  if (shot.kind === "clip" || shot.kind === "take" || durationSeconds === undefined || !recipe.capability.endsWith("_to_video")) return;
  const strategy = resolveLengthStrategy(recipe, durationSeconds, { customGraphs: customGraphs(context, recipe) });
  if (strategy.kind === "unsupported") fail("invalid", strategy.reason);
  if (strategy.kind === "chained") {
    fail("invalid", `${recipe.title} makes at most ${strategy.segmentMaxSeconds} s in one run. For a longer clip of a beat, use generate_clip with durationSeconds: it is made as a chained recording.`);
  }
}

/**
 * The chained recording for a clip proposal, or undefined when one run makes it (native, or a
 * whole-recording workflow). Refuses, with the reason, a length the recipe cannot reach.
 */
export function chainedTake(
  context: ToolContext,
  args: { projectId: string; recipe: Recipe; shot: ShotSpec; durationSeconds: number | undefined; target: GenerationTarget; assets: Asset[] },
): ChainedTake | undefined {
  const spec = chainableSpec(args.shot);
  if (!spec) return undefined;
  const seconds = args.durationSeconds ?? spec.durationSeconds;
  let strategy = resolveLengthStrategy(args.recipe, seconds, { customGraphs: customGraphs(context, args.recipe) });
  if (strategy.kind === "unsupported") fail("invalid", args.shot.kind === "take" ? `${strategy.reason} This talking recording is ${seconds} s.` : strategy.reason);
  if (strategy.kind !== "chained") return undefined;
  // The mock always makes a real recording for a talking-recording target, so it chains without MOCK_VIDEO.
  if (args.recipe.kind === "mock" && args.target.kind !== "take" && requireGeneration(context).executors.mock.video !== "mp4") {
    fail("invalid", "A chained recording hands frames from one segment to the next, and the mock makes storyboards. Start the app with MOCK_VIDEO=mp4 for real mock clips, or shorten the clip.");
  }
  const still = args.assets.find((asset) => asset.kind !== "audio") ?? fail("invalid", "A chained recording starts from the beat's approved still.");
  const voiceReference = args.assets.find((asset) => asset.kind === "audio") ?? null;
  // Speech to video follows the recording it was given; image to video uses the beat's approved voice-over as its audio.
  const spine = spec.mode === "speech" ? voiceReference : spec.beat.type === "talking" ? approvedVoice(context, args.target) : null;
  if (strategy.drive === "audio" && !spine) fail("invalid", "A speech to video clip follows a voice recording; approve one for this beat first.");
  // A52: a chain driven by the voice is stitched at its planned length, so the plan must reach the
  // end of the voice. A plan may come out up to half a second short of the length asked; when the
  // length asked covers the voice but the plan does not, it is planned again to cover the voice.
  const voiceSeconds = spine?.audio?.durationSeconds;
  if (strategy.drive === "audio" && voiceSeconds !== undefined && voiceSeconds > strategy.plan.totalSeconds && voiceSeconds <= seconds + 1e-9) {
    const covering = resolveLengthStrategy(args.recipe, Math.min(MAX_TAKE_SECONDS, voiceSeconds + LENGTH_TOLERANCE_SECONDS), { customGraphs: customGraphs(context, args.recipe) });
    if (covering.kind === "chained" && covering.plan.totalSeconds >= voiceSeconds) strategy = covering;
  }
  if (spine?.audio && spine.audio.durationSeconds > strategy.plan.totalSeconds + 0.05) {
    fail("invalid", `The beat's voice recording lasts ${spine.audio.durationSeconds.toFixed(1)} s; a ${strategy.plan.totalSeconds.toFixed(1)} s clip would cut it. Make the clip at least ${Math.ceil(spine.audio.durationSeconds + SPEECH_BREATH_SECONDS)} s.`);
  }
  const identity = maxImages(args.recipe) >= 2 && spec.beat.type === "talking" ? identityReference(context, args.projectId) : null;
  const rendered = renderChain(spec, strategy.plan, args.recipe, serverPlugins.renderers());
  if (!rendered.ok) fail("invalid", rendered.error);
  return { strategy, plan: strategy.plan, prompts: rendered.segments, still, identity: identity && identity.id !== still.id ? identity : null, spine };
}

/**
 * Each segment's share of the read's lines, for the record: the line boundaries are the read's pauses
 * when there is one between every two lines, else the read's length shared out by words; a line
 * belongs to the segment its middle falls in.
 */
export function segmentLines(lines: readonly SpokenLine[], pauses: readonly ReadPause[], readSeconds: number, segments: readonly { startSeconds: number; durationSeconds: number }[]): string[] {
  const bounds: number[] = [];
  if (pauses.length === lines.length - 1) {
    for (const pause of pauses) bounds.push((pause.start + pause.end) / 2);
  } else {
    const words = lines.map((line) => Math.max(1, wordCount(line.text)));
    const total = words.reduce((sum, value) => sum + value, 0);
    let elapsed = 0;
    for (const count of words.slice(0, -1)) bounds.push((readSeconds * (elapsed += count)) / total);
  }
  const shares = segments.map(() => [] as string[]);
  lines.forEach((line, index) => {
    const middle = ((index === 0 ? 0 : bounds[index - 1]) + (index === lines.length - 1 ? readSeconds : bounds[index])) / 2;
    const at = segments.findIndex((segment) => middle < segment.startSeconds + segment.durationSeconds);
    shares[at === -1 ? segments.length - 1 : at].push(line.text.trim());
  });
  return shares.map((share) => share.join(" ").slice(0, 300));
}

/**
 * A talking recording made from an approved read (A41): a speech to video recipe follows the read
 * in segments of at most one run, cut in the read's pauses (`planReadCuts`), each started from the
 * last frame of the one before and lip-synced to its slice. Every segment's prompt is the speech
 * clip prompt exactly as the B40 spike sent it (it never quotes the words: the model follows the
 * sound), with no continuity sentences: the spike verified that paragraph on a cut chain (C19).
 * A read within one run is one segment. Refuses a read longer than a recording may be, or one the
 * recipe cannot follow, in plain words.
 */
export async function readTake(
  context: ToolContext,
  args: { projectId: string; recipe: Recipe; shot: ShotSpec; assets: Asset[]; target: GenerationTarget },
): Promise<ChainedTake | undefined> {
  if (args.shot.kind !== "take" || args.recipe.capability !== "speech_to_video") return undefined;
  const read = args.assets.find((asset) => asset.kind === "audio");
  if (!read) return undefined;
  // A card made before the lines changed is never run with the old read (A40).
  const content = args.target.kind === "take" ? context.store.content.get(args.target.contentId) : undefined;
  if (content) assertReadMatches(context.store, read, pieceScript(context.store, content));
  const still = args.assets.find((asset) => asset.kind !== "audio") ?? fail("invalid", "A recording starts from the first talking beat's approved still.");
  const maxSeconds = nativeMaxSeconds(args.recipe) ?? fail("invalid", `${args.recipe.title} does not make video of a set length.`);
  const fps = recipeFps(args.recipe) ?? 24;
  const { readSeconds, pauses } = await readPauses(resolveMediaPath(context.store.dataDir, read.relativePath));
  if (readSeconds > MAX_TAKE_SECONDS) fail("invalid", `The read lasts ${readSeconds.toFixed(1)} s; a recording is at most ${MAX_TAKE_SECONDS} s. Shorten the lines and make a new read.`);
  const planned = planReadCuts({ readSeconds, pauses, fps, maxSeconds, maxFrames: recipeMaxFrames(args.recipe) });
  if (!planned.ok) fail("invalid", `${planned.reason} Pick a model that makes longer runs, or shorten the lines.`);
  const cuts = planned.plan;
  const plan: ChainPlan = {
    totalSeconds: cuts.totalSeconds,
    overlapSeconds: 0,
    segments: cuts.segments.map(({ index, startSeconds, durationSeconds }) => ({ index, startSeconds, durationSeconds })),
  };
  const take = args.shot;
  const whole = takeAsClip(take);
  const lines = segmentLines(take.lines, pauses, readSeconds, plan.segments);
  const prompts: ChainSegmentPrompt[] = plan.segments.map((segment, position) => {
    const spec: ClipSpec = {
      ...whole,
      mode: "speech",
      durationSeconds: segment.durationSeconds,
      beat: { ...whole.beat, spokenLine: lines[position], durationSeconds: Math.min(15, segment.durationSeconds) },
    };
    const rendered = renderPrompt(spec, args.recipe, serverPlugins.renderers());
    if (!rendered.ok) fail("invalid", `Segment ${segment.index}: ${rendered.error}`);
    return { index: segment.index, line: lines[position], prompt: rendered.prompt, spec };
  });
  const identity = maxImages(args.recipe) >= 2 ? identityReference(context, args.projectId) : null;
  return {
    strategy: { kind: "chained", drive: "audio", segmentMaxSeconds: maxSeconds, plan },
    plan,
    prompts,
    still,
    identity: identity && identity.id !== still.id ? identity : null,
    spine: read,
    join: "cut",
    cuts,
    cutNote: describeReadCuts(cuts, maxSeconds),
  };
}

/** The input segment `index` would run with, for pricing before anything is written. */
export function pricingInput(take: ChainedTake, index: number, base: Pick<GenerationInput, "aspectRatio" | "seed" | "slots">): GenerationInput {
  const segment = take.plan.segments[index];
  return {
    prompt: take.prompts[index].prompt,
    images: [take.still.relativePath, ...(take.identity ? [take.identity.relativePath] : [])],
    ...(take.strategy.drive === "audio" && take.spine ? { audio: take.spine.relativePath } : {}),
    ...(base.aspectRatio ? { aspectRatio: base.aspectRatio } : {}),
    durationSeconds: segment.durationSeconds,
    ...(base.slots && Object.keys(base.slots).length ? { slots: base.slots } : {}),
    ...(base.seed !== undefined ? { seed: base.seed } : {}),
  };
}

/** One estimate for the whole recording: every segment priced by the executor and added up. */
export function combineEstimates(take: ChainedTake, recipe: Recipe, estimates: EstimateOutcome[]): EstimateSummary {
  const { plan } = take;
  const span = `${plan.segments.length} segments of ${plan.segments[0].durationSeconds.toFixed(2)} s with ${plan.overlapSeconds.toFixed(2)} s crossfades, ${plan.totalSeconds.toFixed(2)} s in all`;
  const audio = take.spine ? ", the beat's approved voice recording as the one audio track" : ", each segment's own sound crossfaded at the seams";
  // A voice recording shorter than the clip leaves its end without a voice; the card says so.
  const quiet = take.spine?.audio && take.spine.audio.durationSeconds < plan.totalSeconds - 0.5 ? ` The voice recording runs ${take.spine.audio.durationSeconds.toFixed(1)} s, so the last ${(plan.totalSeconds - take.spine.audio.durationSeconds).toFixed(1)} s have no voice.` : "";
  const head =
    take.join === "cut"
      ? `Recording from the approved read: ${take.cutNote ?? ""}${plan.segments.length > 1 ? " Each segment starts from the last frame of the one before, and they are joined with hard cuts." : ""} The read is the sound, encoded once to AAC and leveled to the export's voice level. ${plan.segments.length > 1 ? "The whole recording is reserved before segment 1 starts." : ""}`.trim()
      : `Chained recording: ${span}, each segment started from the one before${audio}.${quiet} The whole recording is reserved before segment 1 starts.`;
  const rejected = estimates.find((estimate) => estimate.kind === "rejected");
  if (rejected && rejected.kind === "rejected") return { kind: "rejected", usd: null, credits: null, note: `${head} ${rejected.error.message}`.slice(0, 600) };
  if (estimates.every((estimate) => estimate.kind === "free")) return { kind: "free", usd: 0, credits: 0, note: `${head} ${estimates[0].kind === "free" ? estimates[0].note : ""}`.trim().slice(0, 600) };
  const usd = (estimate: EstimateOutcome) => (estimate.kind === "quoted" ? estimate.usd : estimate.kind === "unquoted" ? (estimate.ceilingUsd ?? recipe.ceilingUsd ?? null) : 0);
  const amounts = estimates.map(usd);
  const total = amounts.some((amount) => amount === null) ? null : Math.round(amounts.reduce((sum: number, amount) => sum + (amount ?? 0), 0) * 1e6) / 1e6;
  const money = total === null ? "" : ` $${total.toFixed(2)} for the recording.`;
  const unquoted = estimates.find((estimate) => estimate.kind === "unquoted");
  if (unquoted && unquoted.kind === "unquoted") return { kind: "unquoted", usd: total, credits: null, note: `${head}${money} ${unquoted.note}`.slice(0, 600) };
  const quoted = estimates.filter((estimate) => estimate.kind === "quoted");
  const credits = quoted.reduce((sum, estimate) => sum + (estimate.kind === "quoted" ? estimate.credits : 0), 0);
  const live = quoted.every((estimate) => estimate.kind === "quoted" && estimate.source === "live");
  const first = quoted[0];
  return { kind: "quoted", usd: total ?? 0, credits, source: live ? "live" : "hint", note: `${head}${money} ${first && first.kind === "quoted" ? first.note : ""}`.trim().slice(0, 600) };
}

/** The strategy in a few words, for notes and the docs table. */
export function strategyLabel(strategy: LengthStrategy): string {
  if (strategy.kind === "native") return `native (${LENGTH_LABELS[strategy.mechanism]}, up to ${strategy.maxSeconds} s)`;
  if (strategy.kind === "workflow") return "one whole-recording workflow";
  if (strategy.kind === "chained") return `chained (${strategy.plan.segments.length} segment${strategy.plan.segments.length === 1 ? "" : "s"}, ${strategy.drive === "audio" ? "each following its slice of the voice recording" : "each from the previous last frame"})`;
  return "unsupported";
}
