/**
 * Transcription (`speech_to_text`): a take's words with start and end times, which a
 * take-then-cutaways Ad aligns its beats to.
 *
 * The runnable recipe is Fish Audio transcribe-2-pro, a partner node in a Comfy Cloud workflow
 * (`workflows/fish-audio-transcribe-2-pro.*`, chosen after the December 17 comparison; verified by the
 * December 20, 2026 run in docs/VERIFICATION.md, its ceiling and cost hint in `./defaults`). It replaces the October plan of hosted Whisper on Comfy Router,
 * which is dropped: no Whisper model was in the Router catalog, and Fish runs today.
 *
 * Open-weights Whisper on Comfy Cloud stays planned and is never guessed at: the repository records
 * no Cloud node that transcribes with word timestamps. Tests and the acceptance smoke transcribe on
 * the mock (`mock-speech-to-text`, `MOCK_RECIPES=1`).
 * @packageDocumentation
 */
import { type PlannedRecipe, PlannedRecipeSchema } from "@creator-lab/core/catalog";

/** The Fish Audio workflow recipe (its id is the sidecar's file name). */
export const FISH_TRANSCRIBE_ID = "fish-audio-transcribe-2-pro";
export const CLOUD_WHISPER_ID = "whisper-transcribe-cloud";

export const PLANNED_TRANSCRIPTION_RECIPES: readonly PlannedRecipe[] = [
  PlannedRecipeSchema.parse({
    id: CLOUD_WHISPER_ID,
    title: "Whisper (open weights) on Comfy Cloud",
    capability: "speech_to_text",
    kind: "workflow",
    openWeights: true,
    verified: null,
    costHint: "Not measured. Expected a few credits for a 30 s recording on Whisper large-v3.",
    ceilingUsd: 0.05,
    candidate: "a Whisper large-v3 transcription node with word timestamps, to be chosen from Cloud's object_info",
    pending:
      "The node choice is pending verification: the repository records no Comfy Cloud node that transcribes with word timestamps. To finish: confirm a node in Cloud's object_info (the backend probe lists missing node classes), write the API-format workflow and its slot sidecar (the recording on a LoadAudio audio slot, the plain text on textNode and the word list on outputNode, as the Fish Audio workflow does), then one maintainer run logged in docs/VERIFICATION.md. Fish Audio transcribe-2-pro on Comfy Cloud is the transcription recipe meanwhile.",
  }),
];

/** A planned recipe by id, for a refusal that says what is pending. */
export function plannedRecipe(id: string): PlannedRecipe | undefined {
  return PLANNED_TRANSCRIPTION_RECIPES.find((recipe) => recipe.id === id);
}
