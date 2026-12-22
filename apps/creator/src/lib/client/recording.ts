/**
 * Pure helpers for an Ad's recording panel with a read (D22): which step the read is at, what the
 * read step and the recording step say, and the requests they send. The project view carries the
 * state (`summaries[].recording`, A41); everything here only reads it.
 *
 * One voice per character: a character with a hosted voice has every line of the Ad read once in
 * it (the read), approved on its own, and the talking recording is then made to follow that read.
 * A recording made without a read carries the video model's own voice, and the panel says so.
 * @packageDocumentation
 */
import type { ProviderVoice } from "@creator-lab/core/domain/library";
import { beatList as coreBeatList } from "@creator-lab/core/domain/read";
import { callTool, getRecipeOptions } from "@/lib/client/api";
import type { GenerationProposal, ProjectState, RecipeOptionsView } from "@/lib/client/types";
import { VOICE_PROVIDER_LABELS } from "@/lib/client/voices";

/** An Ad's read and recording as the project view carries them. */
export type RecordingSummary = NonNullable<ProjectState["summaries"][number]["recording"]>;

/**
 * The approved recording as the panel reads it. `readVoice` is the voice of the read the approved
 * recording was made from (D24); it is optional so a view from before the server carried it still
 * parses, and a missing or null value never stands in for another read's voice.
 */
export type RecordingTakeView = RecordingSummary["take"] & { readVoice?: ProviderVoice | null };

/**
 * How the approved recording relates to the approved read: none approved (`none`), made from this
 * read (`follows`), made without any read in the video model's own voice (`own_voice`, A42), or made
 * from an earlier read that is no longer the approved one (`earlier`).
 */
export type TakeRelation = "none" | "follows" | "own_voice" | "earlier";

/** The voice of the read an approved recording was made from: its own `readVoice`, or the approved read's when it is that same read. */
export function takeReadVoice(recording: RecordingSummary): ProviderVoice | null {
  const take = recording.take as RecordingTakeView;
  if (take.state !== "approved" || !take.fromRead) return null;
  if (take.readVoice) return take.readVoice;
  return take.readAssetId !== null && take.readAssetId === recording.read.assetId ? recording.read.voice : null;
}

/** How many reads a "Make the read" click proposes, so there is a choice to listen to. */
export const READ_COUNT = 2;

/** "Sarah · Fish Audio": a hosted voice by name and provider. */
export function voiceName(voice: ProviderVoice): string {
  return `${voice.label} · ${VOICE_PROVIDER_LABELS[voice.provider] ?? voice.provider}`;
}

/** "Sarah's voice". */
export function voiceOf(voice: ProviderVoice): string {
  return `${voice.label}'s voice`;
}

/** "Beat 2", "Beats 2 and 4", "Beats 1, 3, and 4": the server's list, starting a sentence. */
export function beatList(beats: readonly number[]): string {
  const words = coreBeatList(beats);
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The server's sentence without the tool call it suggests to the assistant, for a person to read. */
export function forPerson(message: string): string {
  return message.replace(/\s*\((?:generate_voice_over|generate_take|approve)\b[^)]*\)/g, "");
}

/**
 * Where the read stands. `none`: the character has no hosted voice and the Ad has no read, so the
 * panel works as before. `stale`: the newest (or approved) read says lines the script no longer has.
 */
export type ReadStepState =
  | { kind: "none" }
  | { kind: "empty"; voice: ProviderVoice | null }
  | { kind: "candidates"; voice: ProviderVoice | null }
  | { kind: "stale"; voice: ProviderVoice | null; staleBeats: number[] }
  /**
   * `take`: how the approved recording relates to this read; `takeVoice`: the voice of the read it
   * was made from, when known (null for an earlier read whose voice the view does not carry).
   */
  | { kind: "approved"; voice: ProviderVoice | null; readVoice: ProviderVoice | null; take: TakeRelation; takeVoice: ProviderVoice | null };

export function readStepState(recording: RecordingSummary | null | undefined): ReadStepState {
  if (!recording) return { kind: "none" };
  const { read, voice } = recording;
  if (!voice && read.state === "empty") return { kind: "none" };
  if (read.state !== "empty" && read.staleBeats.length) return { kind: "stale", voice, staleBeats: [...read.staleBeats] };
  if (read.state === "approved") {
    const take = recording.take;
    const relation: TakeRelation = take.state !== "approved" ? "none" : !take.fromRead ? "own_voice" : take.readAssetId === read.assetId ? "follows" : "earlier";
    return { kind: "approved", voice, readVoice: read.voice, take: relation, takeVoice: takeReadVoice(recording) };
  }
  if (read.state === "open" && read.candidateIds.length) return { kind: "candidates", voice };
  return { kind: "empty", voice };
}

/** Whether an approved read still matches the script, so the recording can follow it. */
export function readReady(state: ReadStepState): boolean {
  return state.kind === "approved";
}

/** What the read step says in each state, word for word. */
export function readStepCopy(state: ReadStepState): { status: string; action: string } {
  const who = (voice: ProviderVoice | null) => (voice ? voiceOf(voice) : "the creator's cloned voice");
  switch (state.kind) {
    case "none":
      return { status: "", action: "" };
    case "empty":
      return {
        status: `Every line of the Ad, read once in ${who(state.voice)} as one recording. Approve a read before any video is made, so one voice carries the whole recording.`,
        action: "Make the read",
      };
    case "candidates":
      return { status: "Listen to the reads and approve one. The recording will follow the one you approve.", action: "Make another read" };
    case "stale":
      return {
        status: `${beatList(state.staleBeats)} changed since this read was made, so it no longer says the script's lines. Make the read again.`,
        action: "Make the read again",
      };
    case "approved": {
      const made = state.readVoice ? ` in ${voiceOf(state.readVoice)}` : " in the creator's cloned voice";
      const moved =
        state.voice && state.readVoice && state.voice.id !== state.readVoice.id
          ? ` The character's voice is now ${state.voice.label}; make the read again to use it.`
          : "";
      const follows =
        state.take === "own_voice"
          ? " The approved recording does not use it: it was made in the video model's own voice."
          : state.take === "earlier"
            ? ` The approved recording was made from an earlier read${state.takeVoice ? ` in ${voiceOf(state.takeVoice)}` : ""}; making the recording again will use this read.`
            : " The recording follows it.";
      return { status: `Read approved${made}.${follows}${moved}`, action: "Make another read" };
    }
  }
}

/** The recording step: whether its main button makes the recording from the read, and what it says. */
export interface RecordingStepCopy {
  /** The line above the buttons, or "" for none. */
  status: string;
  /** The approved recording's line ("Recording approved: …"), or null when none is approved. */
  approved: string | null;
  /** The main button, or null when the step only offers the secondary one (read first). */
  primary: string | null;
  /** The secondary button (a recording in the video model's own voice), or null. */
  secondary: string | null;
}

/** Where a voice can be chosen, for a character without one. */
export const NO_VOICE_LINE = "For one voice from the first line to the last, choose a hosted voice for the character on the Assets tab; the lines are then read in it before the recording is made.";

export function recordingStepCopy(recording: RecordingSummary | null | undefined, state: ReadStepState, hasCandidates: boolean): RecordingStepCopy {
  const voice = recording?.voice ?? null;
  const take = recording?.take;
  const readVoice = state.kind === "approved" ? state.readVoice : null;
  const earlier = state.kind === "approved" && state.take === "earlier";
  // The voice of the read the approved recording was made from, never the approved read's unless it is that read.
  const madeIn = recording ? takeReadVoice(recording) : null;
  let approved: string | null = null;
  if (take?.state === "approved") {
    if (take.fromRead) approved = `Recording approved: made from ${earlier ? "an earlier read" : "the read"}${madeIn ? ` in ${voiceOf(madeIn)}` : ""}.`;
    else approved = `Recording approved: it carries the video model's own voice, not a read${voice ? ` in ${voiceOf(voice)}` : ""}.`;
  }
  const another = hasCandidates;
  if (state.kind === "none") {
    return { status: NO_VOICE_LINE, approved, primary: another ? "Another recording" : "Make the talking recording", secondary: null };
  }
  if (state.kind === "approved") {
    const carried = readVoice ? voiceOf(readVoice) : "the read's voice";
    return {
      // An approved recording made without the read (A42) is not what the read step offers; say how to get back to it.
      status:
        state.take === "own_voice"
          ? `The approved recording was made without the read. A recording made from the read carries ${carried} from the first line to the last.`
          : state.take === "earlier"
            ? `The approved recording was made from an earlier read${madeIn ? ` in ${voiceOf(madeIn)}` : ""}. A recording made from the approved read carries ${carried} from the first line to the last.`
            : `The recording follows the approved read, so it carries ${carried} from the first line to the last.`,
      approved,
      primary: state.take === "earlier" ? "Make the recording again from the approved read" : another && state.take !== "own_voice" ? "Another recording from the read" : "Make the recording from the read",
      secondary: "Make it in the model's own voice instead",
    };
  }
  const who = voice ? voiceOf(voice) : "one voice";
  return {
    status: `Approve a read first, so the recording carries ${who}. A recording made without one carries the video model's own voice.`,
    approved,
    primary: null,
    secondary: "Make the recording without the read",
  };
}

type Call = typeof callTool;

/** The read: every line of the Ad as one recording, proposed for the gate. */
export function proposeRead(projectId: string, contentId: string, call: Call = callTool): Promise<GenerationProposal> {
  return call<GenerationProposal>("generate_voice_over", { projectId, contentId, read: true, count: READ_COUNT }, projectId);
}

/** The outcome of approving a read: approved, or the server's sentence (a conflict names the changed beats). */
export type ApproveReadResult = { ok: true } | { ok: false; message: string; conflict: boolean };

export async function approveRead(projectId: string, contentId: string, assetId: string, call: Call = callTool): Promise<ApproveReadResult> {
  try {
    await call("approve", { kind: "read", contentId, assetId }, projectId);
    return { ok: true };
  } catch (cause) {
    const status = typeof cause === "object" && cause !== null && "status" in cause ? (cause as { status: unknown }).status : undefined;
    const message = cause instanceof Error ? forPerson(cause.message) : "The read could not be approved.";
    return { ok: false, message, conflict: status === 409 };
  }
}

/**
 * The image to video recipe a recording in the model's own voice uses while a read is approved (the
 * per-run choice of A42): this project's preference, then the Settings default, then the first
 * recipe that fits (a verified, non-mock one first). Null when none fits.
 */
export function ownVoiceRecipe(view: RecipeOptionsView): string | null {
  const fitting = view.options.filter((option) => option.fits);
  const ids = new Set(fitting.map((option) => option.id));
  if (view.preference && ids.has(view.preference)) return view.preference;
  if (view.settingsDefault && ids.has(view.settingsDefault)) return view.settingsDefault;
  const rank = (option: (typeof fitting)[number]) => (option.kind === "mock" ? 2 : option.verified ? 0 : 1);
  return [...fitting].sort((a, b) => rank(a) - rank(b))[0]?.id ?? null;
}

export interface TakeRequestDeps {
  call?: Call;
  options?: typeof getRecipeOptions;
}

/**
 * The recording's proposal. `fromRead` (or no read at all): `generate_take` as the server chooses.
 * `ownVoice` with a read approved: an image to video recipe named for this run, so the recording is
 * made in the video model's own voice and the read stays approved (A42). Without an approved read the
 * server already makes it in the model's own voice, so no recipe is named.
 */
export async function proposeTake(
  projectId: string,
  content: { id: string; format: string },
  how: { ownVoice: boolean; readApproved: boolean },
  deps: TakeRequestDeps = {},
): Promise<GenerationProposal> {
  const call = deps.call ?? callTool;
  if (!how.ownVoice || !how.readApproved) return call<GenerationProposal>("generate_take", { contentId: content.id }, projectId);
  const view = await (deps.options ?? getRecipeOptions)(projectId, { capability: "image_to_video", references: 1, aspectRatio: content.format });
  const recipeId = ownVoiceRecipe(view);
  if (!recipeId) throw new Error("No image to video recipe can make this recording here, so it cannot be made in the model's own voice.");
  return call<GenerationProposal>("generate_take", { contentId: content.id, recipeId }, projectId);
}
