/**
 * Pure helpers for a character's hosted voice in the browser (D21): the stock voices on offer, what
 * the control shows for the voice that is set, the `set_character_voice` request for set and clear,
 * and a refusal from the server placed at the field it names.
 *
 * The stock list is a copy of `FISH_STOCK_VOICES` (`@creator-lab/recipes/voices`), as
 * `UPSCALE_PROMPT` is a copy of the server's: the recipes package stays out of the client bundle,
 * and `tests/ui-provider-voice.test.ts` holds the two lists equal.
 * @packageDocumentation
 */
import type { ProviderVoice } from "@creator-lab/core/domain/library";
import { callTool } from "@/lib/client/api";

/** The provider's name as a person sees it. */
export const VOICE_PROVIDER_LABELS: Record<ProviderVoice["provider"], string> = { fishaudio: "Fish Audio" };

/** Fish Audio's stock voices this repository has run, by their Fish ids (the same list as `FISH_STOCK_VOICES`). */
export const STOCK_VOICES: readonly ProviderVoice[] = [
  { provider: "fishaudio", id: "933563129e564b19a115bedd57b7406a", label: "Sarah" },
  { provider: "fishaudio", id: "bf322df2096a46f18c579d0baa36f41d", label: "Adrian" },
];

/** The choice value for a pasted voice id. */
export const OTHER_VOICE = "other";

/** What the voice control says about the voice that is set. */
export const VOICE_COPY = {
  heading: "Hosted voice",
  none: "No hosted voice set.",
  explain:
    "Lines are read in this voice. Choosing one spends nothing. The voice sample is a different thing: a recording of the creator that voice-overs are cloned from.",
  choose: "Voice",
  other: "Another Fish voice",
  idLabel: "Fish voice id",
  nameLabel: "Name",
  save: "Use this voice",
  clear: "Clear",
  reload: "Load the latest version",
} as const;

/** "Sarah (Fish Audio)", or null when no voice is set. */
export function describeVoice(voice: ProviderVoice | null | undefined): string | null {
  if (!voice) return null;
  return `${voice.label} (${VOICE_PROVIDER_LABELS[voice.provider] ?? voice.provider})`;
}

/** The stock voice with this id, if there is one. */
export function stockVoice(id: string): ProviderVoice | undefined {
  return STOCK_VOICES.find((voice) => voice.id === id);
}

/** The draft the control opens with: the stock voice that is set, the pasted one, or the first stock voice. */
export function initialVoiceDraft(voice: ProviderVoice | null | undefined): VoiceDraft {
  if (voice && stockVoice(voice.id)) return { choice: voice.id, id: "", label: "" };
  if (voice) return { choice: OTHER_VOICE, id: voice.id, label: voice.label };
  return { choice: STOCK_VOICES[0]?.id ?? OTHER_VOICE, id: "", label: "" };
}

/** What the person has chosen: a stock voice's id or `OTHER_VOICE` with the pasted id and name. */
export interface VoiceDraft {
  choice: string;
  id: string;
  label: string;
}

/** The voice a draft stands for: the stock voice, or the pasted id and name (trimmed; the server checks them). */
export function voiceFromDraft(draft: VoiceDraft): ProviderVoice {
  const stock = draft.choice === OTHER_VOICE ? undefined : stockVoice(draft.choice);
  if (stock) return { ...stock };
  return { provider: "fishaudio", id: draft.id.trim(), label: draft.label.trim() };
}

/** The `set_character_voice` input: the voice, or null to clear it, with the revision the person saw. */
export function voiceRequest(characterId: string, revision: number | undefined, voice: ProviderVoice | null): { characterId: string; voice: ProviderVoice | null; revision?: number } {
  return { characterId, voice, ...(revision !== undefined ? { revision } : {}) };
}

/**
 * Sets (or with null clears) a character's hosted voice through `set_character_voice`, on the
 * project's tool route when a project page asks. Nothing is generated and nothing is spent.
 */
export function setCharacterVoice(characterId: string, revision: number | undefined, voice: ProviderVoice | null, projectId?: string | null): Promise<unknown> {
  return callTool("set_character_voice", voiceRequest(characterId, revision, voice), projectId ?? undefined);
}

/** Which field a refusal belongs to: the pasted id, the name, or the control as a whole. */
export type VoiceErrorField = "id" | "label" | null;

/** A refusal shown in the control: its sentences by field, and whether the character changed underneath. */
export interface VoiceError {
  id: string | null;
  label: string | null;
  general: string | null;
  conflict: boolean;
}

export const NO_VOICE_ERROR: VoiceError = { id: null, label: null, general: null, conflict: false };

/**
 * A refusal in plain words, at its field. A schema report ("✖ A voice id is ... → at voice.id")
 * loses its marks and path, and each sentence goes to the field its path names; a domain sentence
 * stays whole. A 409 is a conflict: the character changed since the page read it.
 */
export function voiceError(message: string, status?: number): VoiceError {
  const error: VoiceError = { ...NO_VOICE_ERROR, conflict: status === 409 };
  if (!message.includes("✖")) return { ...error, general: message };
  const entries: { text: string; field: VoiceErrorField }[] = [];
  for (const line of message.split("\n").map((entry) => entry.trim())) {
    if (line.startsWith("✖")) {
      const text = line.slice(1).replace(/\s*→ at .*$/, "").trim();
      const inline = /→ at (\S+)/.exec(line)?.[1];
      entries.push({ text, field: fieldOf(inline) });
    } else if (line.startsWith("→ at ") && entries.length) {
      const last = entries[entries.length - 1];
      last.field = fieldOf(line.slice(5).trim());
    }
  }
  const join = (field: VoiceErrorField) => entries.filter((entry) => entry.field === field).map((entry) => entry.text).join(" ") || null;
  return { ...error, id: join("id"), label: join("label"), general: join(null) };
}

function fieldOf(path: string | undefined): VoiceErrorField {
  if (path === "voice.id") return "id";
  if (path === "voice.label") return "label";
  return null;
}

/**
 * What the voice sample is used for. Without a hosted voice, voice-overs are cloned from it; with one,
 * they are read in the hosted voice while it can run (a Comfy key), and the sample is the fallback.
 */
export function voiceSampleLine(hosted: ProviderVoice | null | undefined): string {
  if (!hosted) return "Voice-overs on b-roll beats are read in this voice.";
  return `With a Comfy key, voice-overs are read in ${hosted.label}, the hosted voice below; this sample is cloned only when that voice cannot run.`;
}
