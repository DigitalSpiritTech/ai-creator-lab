/**
 * A voice-over's sample in the tools layer: how long it really is, the words spoken in it, the slots
 * a recipe gets from it, and the words for a recipe that cannot use it. The transcript always comes
 * from the pinned asset (or a refText given for the run), never from what another recipe's card or
 * job happened to keep.
 * @packageDocumentation
 */
import { type Recipe, VOICE_ID_SLOT, type VoiceSample, type VoiceSampleGap, inputVoiceId, recipeVoiceInput, sampleLength, voiceSampleGap } from "@creator-lab/core/catalog";
import type { Asset } from "@creator-lab/core/domain/asset";
import type { Capability } from "@creator-lab/core/domain/capability";
import { fail } from "@creator-lab/core/domain/failure";
import type { GenerationInput } from "@creator-lab/core/domain/job";
import { decodedAudioSeconds } from "@creator-lab/executors/media";
import { resolveMediaPath } from "@/server/media/paths";
import type { ToolContext } from "@/server/tools/registry";

type Slots = GenerationInput["slots"];

function words(value: unknown): string | undefined {
  return (typeof value === "string" && value.trim()) || undefined;
}

/**
 * The sample of a voice-over, or undefined for any other step. FLAC and WAV store their length
 * exactly; an MP3 is decoded, because its stored length counts encoder padding.
 */
export async function voiceSampleOf(context: ToolContext, assets: Asset[], capability: Capability, slots: Slots): Promise<VoiceSample | undefined> {
  if (capability !== "text_to_speech") return undefined;
  const asset = assets.find((entry) => entry.kind === "audio");
  if (!asset?.audio) return undefined;
  const seconds =
    asset.mime === "audio/mpeg"
      ? await decodedAudioSeconds(resolveMediaPath(context.store.dataDir, asset.relativePath)).catch(() =>
          fail("invalid", "The voice sample's length could not be read. Upload the recording again on the Assets tab."),
        )
      : asset.audio.durationSeconds;
  const transcript = words(slots?.refText) ?? words(asset.audio.transcript);
  return { seconds, ...(transcript ? { transcript } : {}) };
}

/**
 * The slots this recipe has, of those given, with refText filled from the sample. A recipe that
 * reads in a hosted voice (`recipeVoiceInput` "id"), and the mock text to speech standing in for
 * one, keep the voice id (`slots.voiceId`); every other Router or mock recipe takes no slots.
 */
export function slotsFor(recipe: Recipe, given: Slots, sample: VoiceSample | undefined): NonNullable<Slots> {
  if (recipe.kind !== "workflow") {
    const voiceId = inputVoiceId(given);
    const readsId = recipeVoiceInput(recipe) === "id" || (recipe.kind === "mock" && recipe.capability === "text_to_speech");
    return readsId && voiceId ? { [VOICE_ID_SLOT]: voiceId } : {};
  }
  const slots = { ...given, ...(sample?.transcript ? { refText: sample.transcript } : {}) };
  return Object.fromEntries(Object.entries(slots).filter(([name]) => name in recipe.sidecar.slots));
}

/** A recipe's name without where it runs. */
function modelName(recipe: Recipe): string {
  return recipe.title.replace(/ on Comfy (Cloud|Router)$/, "");
}

/** What a recipe needs that the sample lacks, to follow the recipe's name. */
function needs(gap: VoiceSampleGap): string {
  return gap.kind === "short" ? `needs one longer than ${gap.overSeconds.toFixed(1)} s` : "needs the words spoken in it";
}

/**
 * The refusal for a recipe that cannot use this sample, with the fix. `takesIt` is a recipe that
 * can; without one, `unable` are all the recipes that could run but for the sample.
 */
export function sampleRefusal(recipe: Recipe, sample: VoiceSample, takesIt: Recipe | undefined, unable: Recipe[]): string {
  const length = sampleLength(sample.seconds);
  const gap = voiceSampleGap(recipe, sample)!;
  const gaps = unable.map((entry) => ({ entry, gap: voiceSampleGap(entry, sample)! }));
  const short = gaps.find((found) => found.gap.kind === "short")?.gap;
  if (!takesIt && short?.kind === "short" && gaps.some((found) => found.gap.kind === "transcript")) {
    const each = gaps.map((found) => `${modelName(found.entry)} ${needs(found.gap)}`).join(", and ");
    return `The voice sample is ${length} and has no transcript, so no voice recipe can use it: ${each}. Upload a recording longer than ${short.overSeconds} seconds on the Assets tab, or take the sample from an approved talking clip, whose line becomes its transcript.`;
  }
  const pick = takesIt ? `Pick ${modelName(takesIt)}` : "";
  if (gap.kind === "transcript") {
    const take = "take the sample from an approved talking clip, whose line becomes its transcript";
    const fix = pick ? `${pick}, or ${take}` : `${take[0].toUpperCase()}${take.slice(1)}`;
    return `${recipe.title} needs the words spoken in the voice sample, and this ${length} sample has no transcript (an uploaded recording has none). ${fix}.`;
  }
  const upload = pick ? `${pick}, upload` : "Upload";
  return `The voice sample is ${length}; ${recipe.title} ${needs(gap)}. ${upload} a longer recording on the Assets tab, or take the sample from a longer talking clip (the assistant can, when you name the clip).`;
}

/** The card's line when the recipe that would have been picked cannot use this sample. */
export function sampleSkipNote(wanted: Recipe, picked: Recipe, sample: VoiceSample): string {
  const gap = voiceSampleGap(wanted, sample);
  if (!gap) return "";
  const state = gap.kind === "short" ? `is ${sampleLength(sample.seconds)}` : "has no transcript";
  return `The voice sample ${state}, and ${modelName(wanted)} ${needs(gap)}, so ${modelName(picked)} reads the line.`;
}

/** The recipe selector's reason on an option that cannot use this sample. */
export function sampleOptionReason(recipe: Recipe, sample: VoiceSample | undefined): string | null {
  const gap = voiceSampleGap(recipe, sample);
  if (!gap || !sample) return null;
  return gap.kind === "short"
    ? `Needs a sample longer than ${gap.overSeconds.toFixed(1)} s; this one is ${sampleLength(sample.seconds)}.`
    : "Needs the words spoken in the sample; this one has no transcript.";
}
