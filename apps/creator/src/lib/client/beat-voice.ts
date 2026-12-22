/**
 * Pure helpers for an episode's talking beat on the shots board (D25, after A48): the read of the
 * beat's line in its speaker's voice as its own step, then the clip made from it. The project view
 * carries the state (`summaries[].beatVoices`, one entry per talking beat of an episode); everything
 * here only reads it, says what each step says, and builds the requests the steps send.
 *
 * The pattern is the Ad's recording with a read (D22 to D24, `recording.ts`): the read is approved on
 * its own, the main clip action follows it, and a clip in the video model's own voice is a secondary
 * action on purpose. A speaker with a voice and no approved read never gets a clip button that only
 * earns the server's refusal: it is disabled, with the reason beside it.
 * @packageDocumentation
 */
import type { ProviderVoice } from "@creator-lab/core/domain/library";
import { callTool, getRecipeOptions } from "@/lib/client/api";
import { plain } from "@/lib/client/plain";
import { READ_COUNT, ownVoiceRecipe, voiceName } from "@/lib/client/recording";
import type { GenerationProposal, ProjectState, RecipeOptionsView } from "@/lib/client/types";

/** One talking beat of an episode as the project view carries it (A48). */
export type BeatVoice = NonNullable<ProjectState["summaries"][number]["beatVoices"]>[number];
type CastRef = BeatVoice["speaker"];

/** The beat's entry in the project view, or null (not an episode's talking beat, or a view without it). */
export function beatVoiceOf(view: Pick<ProjectState, "summaries">, contentId: string, beatIndex: number): BeatVoice | null {
  const summary = view.summaries.find((entry) => entry.contentId === contentId);
  return summary?.beatVoices?.find((entry) => entry.beatIndex === beatIndex) ?? null;
}

/** The server's sentence for a person (tool calls and record ids in parentheses left out); see `plain.ts`. */
export { plain };

/** Whether the beat's speaker has a voice of their own (hosted or a sample), even one that cannot run here. */
export function speakerHasVoice(beat: BeatVoice): boolean {
  return beat.voice.source !== "none";
}

/** The speaker's name for the sentences. */
export function speakerName(beat: BeatVoice): string {
  return beat.speaker?.name ?? "the speaker";
}

/** "Sarah's voice", or "Avery Lane's cloned voice" for a read cloned from a sample; null when neither is known. */
export function voiceWho(voice: ProviderVoice | null, speaker: CastRef): string | null {
  if (voice) return `${voice.label}'s voice`;
  return speaker ? `${speaker.name}'s cloned voice` : null;
}

/** The voice a new read of the beat would be in now: "Sarah's voice" or "Avery Lane's cloned voice". */
export function voiceNow(beat: BeatVoice): string {
  const hosted = beat.voice.hosted;
  return hosted ? `${hosted.label}'s voice` : `${speakerName(beat)}'s cloned voice`;
}

/** ", by Fish Audio S3 Pro voice on Comfy Router": the recipe the server would read the line with (A51), or "" when it names none. */
export function readBy(beat: BeatVoice): string {
  return beat.voice.recipeTitle ? `, by ${beat.voice.recipeTitle}` : "";
}

/** What the steps offer to fix a missing or unusable voice. */
export type VoiceFix = "settings_or_assets" | "assets" | null;

/**
 * Whose voice will read the beat and from where: a badge (the hosted voice by name and provider, or
 * "Voice sample"), the sentence, and the fix when the voice cannot run here or there is none.
 */
export function readSource(beat: BeatVoice): { badge: string | null; line: string; fix: VoiceFix } {
  const name = speakerName(beat);
  const { source, hosted, note } = beat.voice;
  switch (source) {
    case "hosted":
      return { badge: hosted ? voiceName(hosted) : null, line: `Read in ${hosted?.label ?? "the hosted voice"}, ${name}'s hosted voice${readBy(beat)}. The line is sent as written.`, fix: null };
    case "sample":
      return { badge: "Voice sample", line: [`Read in ${name}'s cloned voice, from ${name}'s voice sample${readBy(beat)}. The line is sent as written.`, note ? plain(note) : ""].filter(Boolean).join(" "), fix: null };
    case "unavailable":
      return { badge: hosted ? voiceName(hosted) : null, line: plain(note ?? `${name}'s voice cannot be read here.`), fix: "settings_or_assets" };
    case "none":
      return {
        badge: null,
        line: plain(note ?? "This beat has no speaker with a voice, so its clip carries the video model's own voice, which can differ from beat to beat."),
        fix: beat.speaker ? "assets" : null,
      };
  }
}

/** The words on the fix buttons. */
export const VOICE_FIX_COPY = {
  settings: "Open Settings",
  assets: (name: string) => `Give ${name} a voice on the Assets tab`,
  settingsHint: "A Comfy API key in Settings lets the hosted voice read here; a voice sample on the Assets tab lets the cloned voice read instead.",
} as const;

/**
 * How the approved clip relates to the beat's read, as the server judges it (A53): none approved,
 * made from the beat's approved read that still matches (`follows`), out of date (`out_of_date`:
 * the server's `clip.problem` is set: made from another read, from a read no longer approved, or
 * from one whose line, speaker, or voice changed; it keeps its approval but blocks the export), or
 * made without a read in the video model's own voice (`own_voice`).
 */
export type ClipRelation = "none" | "follows" | "out_of_date" | "own_voice";

export function clipRelation(beat: BeatVoice): ClipRelation {
  const { clip } = beat;
  if (clip.state !== "approved") return "none";
  if (!clip.fromRead) return "own_voice";
  return clip.problem ? "out_of_date" : "follows";
}

/** The server's sentence for an approved clip that is out of date, for a person; null otherwise. */
export function clipProblem(beat: BeatVoice): string | null {
  return beat.clip.state === "approved" && beat.clip.problem ? plain(beat.clip.problem) : null;
}

/** The read step's words: the status line, its tone, and the main button (null when there is none to offer). */
export interface BeatReadCopy {
  status: string;
  tone: "muted" | "warn" | "ok";
  action: string | null;
}

/**
 * What the read step says, word for word. The server judges the voice by its recipe (A51), so a
 * voice it can read is `hosted` or `sample` with the recipe named. `reader` is asked for only where
 * the server still says `unavailable` (a hosted voice and no recipe the project, the hosted-voice
 * route, or Settings offers for it): a recipe that fits it when named for the run (the mock, with
 * `MOCK_RECIPES=1`, and no preference set).
 */
export function beatReadCopy(beat: BeatVoice, reader: { title: string } | null = null): BeatReadCopy {
  const n = beat.beatIndex;
  const name = speakerName(beat);
  const { read, voice } = beat;
  if (read.state === "stale") {
    return { status: plain(read.problem ?? `Beat ${n}'s read no longer matches the beat. Make a new read of beat ${n} and approve it.`), tone: "warn", action: voice.source === "hosted" || voice.source === "sample" ? "Make the read again" : reader ? `Make the read again with ${reader.title}` : null };
  }
  if (read.state === "approved") {
    const who = voiceWho(read.voice, read.speaker ?? beat.speaker);
    const relation = clipRelation(beat);
    const follows =
      relation === "follows"
        ? " The clip follows it."
        : relation === "own_voice"
          ? " The approved clip does not use it: it was made in the video model's own voice."
          : relation === "out_of_date"
            ? " The approved clip is out of date: make the clip again from this read."
            : ` Beat ${n}'s clip is made from it.`;
    const another = voice.source === "hosted" || voice.source === "sample" ? "Make another read" : reader ? `Make another read with ${reader.title}` : null;
    return { status: `Read approved${who ? ` in ${who}` : ""}.${follows}`, tone: "ok", action: another };
  }
  // The approved read was deleted everywhere (A58): the slot is empty, and the clip made from it
  // stands until another read is approved.
  if (read.state === "none" && read.deletedAssetId) {
    const clipStands = clipRelation(beat) === "follows" ? " The approved clip made from it still stands; once you approve a new read, make the clip again from it." : "";
    const action = voice.source === "hosted" || voice.source === "sample" ? "Make the read" : reader ? `Make the read with ${reader.title}` : null;
    return { status: `Beat ${n}'s approved read was deleted.${clipStands}${action ? "" : ` ${readSource(beat).line}`}`, tone: "warn", action };
  }
  if (voice.source === "none") {
    return { status: readSource(beat).line, tone: "muted", action: null };
  }
  if (voice.source === "unavailable") {
    const made = read.state === "candidates" ? (reader ? " Listen to the reads and approve one." : " Listen to the reads already made and approve one, or fix the voice to make another.") : "";
    return { status: `${readSource(beat).line}${made}`, tone: "warn", action: reader ? `${read.state === "candidates" ? "Make another read" : "Make the read"} with ${reader.title}` : null };
  }
  if (read.state === "candidates") {
    return { status: `Listen to the reads and approve one. Beat ${n}'s clip is made from the read you approve.`, tone: "muted", action: "Make another read" };
  }
  const who = voice.hosted ? `${voice.hosted.label}, ${name}'s hosted voice` : `${name}'s cloned voice`;
  return { status: `Beat ${n}'s line, read as written in ${who}. Approve a read before the clip is made, so ${name} sounds the same in every beat.`, tone: "muted", action: "Make the read" };
}

/** The clip step's words: the status, the approved clip's line, and the two buttons. */
export interface BeatClipCopy {
  status: string;
  /** "Clip approved: …", or null when no clip is approved or the approved one is out of date. */
  approved: string | null;
  /** The server's sentence for an approved clip that is out of date (A53), for a person; null otherwise. */
  outOfDate: string | null;
  primary: { label: string; disabledReason: string | null };
  /** The clip in the video model's own voice, on purpose; null when the speaker has no voice. */
  secondary: { label: string; disabledReason: string | null } | null;
  /** Whether the main button makes the clip from the approved read (no recipe named). */
  fromRead: boolean;
}

export function beatClipCopy(beat: BeatVoice, options: { stillApproved: boolean; hasCandidates: boolean }): BeatClipCopy {
  const n = beat.beatIndex;
  const name = speakerName(beat);
  const relation = clipRelation(beat);
  const voiced = speakerHasVoice(beat);
  const clipWho = voiceWho(beat.clip.readVoice, beat.clip.readSpeaker);
  const outOfDate = clipProblem(beat);
  let approved: string | null = null;
  if (relation === "follows") approved = `Clip approved: made from the read${clipWho ? ` in ${clipWho}` : ""}.`;
  else if (relation === "own_voice") approved = `Clip approved: it carries the video model's own voice${voiced ? `, not a read in ${voiceNow(beat)}` : ""}.`;
  const noStill = options.stillApproved ? null : "Approve a still first.";
  const readApproved = beat.read.state === "approved";
  if (readApproved) {
    const readWho = voiceWho(beat.read.voice, beat.read.speaker ?? beat.speaker) ?? "the read's voice";
    const status =
      relation === "own_voice"
        ? `The approved clip was made without the read. A clip made from the read carries ${readWho} and runs as long as the read.`
        : relation === "out_of_date"
          ? `A clip made again from the approved read carries ${readWho} and runs as long as the read.`
          : `The clip is made from the approved read: it carries ${readWho} and runs as long as the read.`;
    const label = relation === "out_of_date" ? "Make the clip again from the approved read" : options.hasCandidates && relation !== "own_voice" ? "Another clip from the read" : "Make the clip from the read";
    return { status, approved, outOfDate, primary: { label, disabledReason: noStill }, secondary: { label: "Make it in the model's own voice instead", disabledReason: noStill }, fromRead: true };
  }
  if (!voiced) {
    return {
      status: `${name === "the speaker" ? "This beat's speaker" : name} has no voice, so this clip carries the video model's own voice, which can differ from beat to beat.`,
      approved,
      outOfDate,
      primary: { label: options.hasCandidates ? "Another clip" : "Make clip", disabledReason: noStill },
      secondary: null,
      fromRead: false,
    };
  }
  // The approved clip was made from a read since deleted everywhere (A58): it stands as the server judges it.
  const status =
    beat.read.deletedAssetId && relation === "follows"
      ? `The approved clip was made from beat ${n}'s deleted read and still stands. To change it, approve a new read of beat ${n}, then make the clip again from it.`
      : `Approve a read of beat ${n} first, so the clip carries ${voiceNow(beat)}. A clip made without one carries the video model's own voice.`;
  return {
    status,
    approved,
    outOfDate,
    // A read out of date (its line, speaker, or voice changed) is not one to make the clip from.
    primary: { label: "Make the clip from the read", disabledReason: noStill ?? (beat.read.state === "stale" ? `Beat ${n}'s read is out of date; make the read again first.` : `Beat ${n} has no approved read yet.`) },
    secondary: { label: "Make the clip without the read", disabledReason: noStill },
    fromRead: false,
  };
}

/**
 * Why a read candidate is no longer the beat's (A51): the server's `problem` when the read was made
 * for another line or another speaker than the beat has now (`matches` false), else null. A read
 * the view does not list is not judged here; the server still checks it at approval.
 */
export function readOutOfDate(beat: BeatVoice, assetId: string): string | null {
  const candidate = beat.read.candidates.find((entry) => entry.assetId === assetId);
  return candidate && !candidate.matches ? plain(candidate.problem ?? `This read is not of beat ${beat.beatIndex}'s line as it is now.`) : null;
}

/**
 * Why a clip candidate is no longer the beat's (A51): the server's `problem` when it was made from a
 * read that no longer matches the beat's line or speaker (`readMatches` false), else null. A clip
 * not made from a read, or not in the view, is not judged here.
 */
export function clipOutOfDate(beat: BeatVoice, assetId: string): string | null {
  const candidate = beat.clip.candidates.find((entry) => entry.assetId === assetId);
  return candidate && candidate.readMatches === false ? plain(candidate.problem ?? `This clip was made from a read that is not of beat ${beat.beatIndex}'s line as it is now.`) : null;
}

/** The badge on an out-of-date read or clip candidate; the server's sentence is shown under it. */
export const OUT_OF_DATE = "Out of date";

/** What the beat's row says in its status, for an episode's talking beat. */
export function episodeBeatStatus(beat: BeatVoice, stillApproved: boolean, fallback: string): string {
  if (beat.clip.state === "approved") return beat.clip.problem ? "Clip out of date" : "Ready";
  if (!stillApproved || !speakerHasVoice(beat) || beat.read.state === "approved") return fallback;
  if (beat.read.state === "stale") return "Read out of date";
  return beat.read.state === "candidates" ? "Choose a read" : "Needs a read";
}

/**
 * How many of an episode's talking beats still need a read, how many have no voice, and how many
 * approved clips the server says are out of date (A53; not done, and they block the export).
 */
export function readsNeeded(beats: readonly BeatVoice[]): { talking: number; voiced: number; needed: number; noVoice: number; clipsOutOfDate: number } {
  const voiced = beats.filter(speakerHasVoice);
  return {
    talking: beats.length,
    voiced: voiced.length,
    needed: voiced.filter((beat) => beat.read.state !== "approved").length,
    noVoice: beats.length - voiced.length,
    clipsOutOfDate: outOfDateClips(beats).length,
  };
}

/** The talking beats whose approved clip the server says is out of date (A53), in beat order. */
export function outOfDateClips(beats: readonly BeatVoice[] | undefined): BeatVoice[] {
  return (beats ?? []).filter((beat) => clipProblem(beat) !== null);
}

/** "1 approved clip is out of date", from a count (the server's `episodes[].clipsOutOfDate`, A58); null for none. */
export function clipsOutOfDateCount(count: number): string | null {
  return count ? `${count} approved clip${count === 1 ? " is" : "s are"} out of date` : null;
}

/**
 * "2 of 3 talking beats still need a read · 1 talking beat has no voice", "Reads approved on all 3
 * talking beats", or null for an episode with no talking beat.
 */
export function readsNeededText(beats: readonly BeatVoice[] | undefined, counts: { clipsOutOfDate?: number } = {}): string | null {
  if (!beats?.length) return null;
  const { voiced, needed, noVoice } = readsNeeded(beats);
  // The server's count when the caller has it (the episode list, A58); else the beats' own flags.
  const clipsOutOfDate = counts.clipsOutOfDate ?? readsNeeded(beats).clipsOutOfDate;
  const parts: string[] = [];
  if (voiced) {
    parts.push(
      needed
        ? `${needed} of ${voiced} talking beat${voiced === 1 ? "" : "s"} still need${needed === 1 ? "s" : ""} a read`
        : voiced === 1
          ? "Read approved on the talking beat"
          : `Reads approved on all ${voiced} talking beats`,
    );
  }
  if (noVoice) parts.push(`${noVoice} talking beat${noVoice === 1 ? " has" : "s have"} no voice (the model's own)`);
  const stale = clipsOutOfDateCount(clipsOutOfDate);
  if (stale) parts.push(stale);
  return parts.join(" · ");
}

type Call = typeof callTool;

/** The beat's read, proposed for the gate; `recipeId` only when a recipe is chosen for this run. */
export function proposeBeatRead(projectId: string, contentId: string, beatIndex: number, recipeId?: string | null, call: Call = callTool): Promise<GenerationProposal> {
  return call<GenerationProposal>("generate_voice_over", { projectId, contentId, beatIndex, count: READ_COUNT, ...(recipeId ? { recipeId } : {}) }, projectId);
}

/** Approves a beat's read; a refusal comes back as the server's sentence for a person. */
export async function approveBeatRead(projectId: string, contentId: string, beatIndex: number, assetId: string, call: Call = callTool): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    await call("approve", { kind: "voice", contentId, beatIndex, assetId }, projectId);
    return { ok: true };
  } catch (cause) {
    return { ok: false, message: cause instanceof Error ? plain(cause.message) : "The read could not be approved." };
  }
}

export interface BeatClipDeps {
  call?: Call;
  options?: typeof getRecipeOptions;
}

/**
 * The beat's clip. From the read (or, for a speaker with no voice, as before): `generate_clip` with
 * no mode and no recipe, the server's choice. In the model's own voice: an image to video recipe
 * named for this run (A48), so the read stays approved and is not used.
 */
export async function proposeBeatClip(projectId: string, content: { id: string; format: string }, beatIndex: number, ownVoice: boolean, deps: BeatClipDeps = {}): Promise<GenerationProposal> {
  const call = deps.call ?? callTool;
  if (!ownVoice) return call<GenerationProposal>("generate_clip", { contentId: content.id, beatIndex }, projectId);
  const view = await (deps.options ?? getRecipeOptions)(projectId, { capability: "image_to_video", references: 1, aspectRatio: content.format });
  const recipeId = ownVoiceRecipe(view);
  if (!recipeId) throw new Error("No image to video recipe can make this clip here, so it cannot be made in the model's own voice.");
  return call<GenerationProposal>("generate_clip", { contentId: content.id, beatIndex, recipeId }, projectId);
}

/**
 * A text to speech recipe that can read this hosted voice here though the view says it cannot (the
 * view weighs only the recipes that read hosted voices by id): the first that fits, verified and
 * real ones before mocks. Null when none fits.
 */
export function hostedReader(view: RecipeOptionsView): { id: string; title: string } | null {
  const fitting = view.options.filter((option) => option.fits);
  const rank = (option: (typeof fitting)[number]) => (option.kind === "mock" ? 2 : option.verified ? 0 : 1);
  const best = [...fitting].sort((a, b) => rank(a) - rank(b))[0];
  return best ? { id: best.id, title: best.title } : null;
}
