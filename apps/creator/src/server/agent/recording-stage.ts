/**
 * The Ad's second way to build (v0.2 F5, A19), as the creative director sees it: a recording with
 * cutaways. The creator says every line in one continuous talking recording (`generate_take`), it is
 * transcribed with word times (`transcribe_take`), the edit decision list is drafted from the
 * transcript (`save_edl`), each b-roll beat in a window gets an approved clip, and `assemble_ad` with
 * strategy `take_cutaways` cuts the clips into the recording, its sound untouched.
 *
 * Nothing records which build a person chose, so the path is read from what exists: a recording
 * (candidates, approved, or generating), an edit list, or an export of this kind means the recording
 * path; a talking beat's clip or a component export means the component build. With neither, once
 * every still is approved, the director offers both. Identifiers keep `take`; what the director says
 * is "recording" (docs/PRODUCT.md).
 * @packageDocumentation
 */
import type { ContentPiece } from "@creator-lab/core/domain/content";
import { type Edl, MAX_TAKE_SECONDS, estimatedBeats } from "@creator-lab/core/domain/edl";
import type { Script } from "@creator-lab/core/domain/script";
import { type ChainView, isChainFinal } from "@creator-lab/executors/chain";
import { latestTranscriptFor } from "@/server/assembly/edl";
import { chainView } from "@/server/generation/chain";
import type { Store } from "@/server/store";
import { type StepResolver, running, waiting } from "@/server/agent/stage-shared";
import type { ProjectSnapshot, Stage } from "@/server/agent/state";

/** What the director can see of an Ad's recording-with-cutaways path. */
export interface RecordingView {
  /** The approved recording, with its length, whether it has sound, and the recipe that made it (when generated). */
  approved?: { assetId: string; sha256: string; durationSeconds: number | null; hasAudio: boolean; recipeId?: string };
  /** Active recording candidates waiting for a decision (none once one is approved). */
  candidates: string[];
  /** The newest active transcript of the approved recording. */
  transcriptId?: string;
  /** The edit decision list's newest document version (null when none was saved). */
  edlVersion: number | null;
  /** The newest chained recording for this Ad that has not finished (running, paused, or stitching). */
  chain?: ChainView;
  /** Completed exports of this kind, newest first, with the edit list version each was cut from. */
  cutawayExports: { edlVersion: number }[];
  /** Completed component exports (one clip per beat). */
  componentExports: number;
}

/** Reads the recording path of an Ad from the store. */
export function loadRecording(store: Store, content: ContentPiece): RecordingView {
  const active = (id: string) => store.assets.get(id)?.state.state === "active";
  const take = content.take;
  let approved: RecordingView["approved"];
  let transcriptId: string | undefined;
  if (take.state === "approved") {
    const asset = store.assets.get(take.assetId);
    if (asset && asset.state.state === "active") {
      approved = {
        assetId: asset.id,
        sha256: asset.sha256,
        durationSeconds: asset.video?.durationSeconds ?? null,
        hasAudio: asset.video?.hasAudio ?? false,
        ...(asset.provenance.source === "generated" ? { recipeId: asset.provenance.recipeId } : {}),
      };
      transcriptId = latestTranscriptFor(store, asset)?.id;
    }
  }
  const chain = store.chains
    .listByProject(content.projectId)
    .filter((entry) => entry.target.kind === "take" && entry.target.contentId === content.id && !isChainFinal(entry))
    .at(-1);
  const exports = store.content.listExports(content.id).filter((record) => record.status === "completed");
  return {
    ...(approved ? { approved } : {}),
    candidates: take.state === "open" ? take.candidateIds.filter(active) : [],
    ...(transcriptId ? { transcriptId } : {}),
    edlVersion: store.documents.latest("edl", content.id)?.version ?? null,
    ...(chain ? { chain: chainView(chain) } : {}),
    cutawayExports: exports.flatMap((record) => (record.strategy === "take_cutaways" && record.edlVersion !== undefined ? [{ edlVersion: record.edlVersion }] : [])),
    componentExports: exports.filter((record) => record.strategy !== "take_cutaways").length,
  };
}

function seconds(value: number): string {
  return `${Math.round(value * 10) / 10} s`;
}

function totalSeconds(script: Script): number {
  return script.beats.reduce((sum, beat) => sum + beat.durationSeconds, 0);
}

/** Why the edit list no longer matches the approved recording and script, or undefined when it does. */
export function edlStaleness(edl: Edl, content: ContentPiece, recording: RecordingView): string | undefined {
  if (!recording.approved || edl.take.assetId !== recording.approved.assetId) return "it was drafted for another recording";
  if (edl.take.sha256 !== recording.approved.sha256) return "the recording changed since it was drafted";
  if (edl.scriptVersion < content.scriptVersion) return `it was drafted for script version ${edl.scriptVersion} and the Ad is at version ${content.scriptVersion}`;
  return undefined;
}

/** Whether this Ad's script can be built as a recording with cutaways: a talking beat, a beat to cut to, and the length limits. */
export function recordingFits(script: Script): boolean {
  const talking = script.beats.some((beat) => beat.type === "talking" && beat.spokenLine.trim());
  const cutaway = script.beats.some((beat) => beat.type !== "talking");
  return talking && cutaway && script.beats.length <= 8 && totalSeconds(script) <= MAX_TAKE_SECONDS;
}

function recordingRunning(snapshot: ProjectSnapshot, content: ContentPiece): boolean {
  return running(snapshot, (target) => target.kind === "take" && target.slot === "clip" && target.contentId === content.id) > 0 || !!snapshot.recording?.chain;
}

/** The recording path has been started: a recording exists or is generating, an edit list exists, or one was exported. */
export function recordingStarted(snapshot: ProjectSnapshot, content: ContentPiece): boolean {
  const recording = snapshot.recording;
  return content.take.state !== "empty" || recordingRunning(snapshot, content) || content.edl !== null || (recording?.cutawayExports.length ?? 0) > 0;
}

/** The component build has been started: a talking beat has a clip (or one generating), or the Ad was exported clip by clip. */
function componentStarted(snapshot: ProjectSnapshot, content: ContentPiece, script: Script): boolean {
  const talking = new Set(script.beats.filter((beat) => beat.type === "talking").map((beat) => beat.index));
  const clip = content.shots.some((shot) => talking.has(shot.beatIndex) && shot.clip.state !== "empty");
  const generating = running(snapshot, (target) => target.kind === "shot" && target.slot === "clip" && target.contentId === content.id && talking.has(target.beatIndex)) > 0;
  return clip || generating || (snapshot.recording?.componentExports ?? 0) > 0;
}

/**
 * Why no transcription can run, as one sentence: `transcriptionAvailability`'s own reason when the
 * loop read it this turn (the tools layer keeps the only copy of that wording, such as the Comfy API
 * key in Settings and the plan with API access), or where to read it.
 */
function whyNoTranscription(snapshot: ProjectSnapshot): string {
  return snapshot.transcriptionReason
    ? `Why, in the app's words: ${snapshot.transcriptionReason}`
    : "list_recipes with capability speech_to_text says what each transcription recipe is waiting for.";
}

function noTranscription(snapshot: ProjectSnapshot): string {
  return `No transcription recipe can run here now, so a recording cannot be lined up with b-roll yet. ${whyNoTranscription(snapshot)} Do not propose transcribe_take again; if it was just refused, its message says the same: pass that on in plain words, with where to fix it when it says, then offer the clip-per-beat build below. Any approved recording is kept for later.`;
}

/** Step 1's warning when transcription cannot run: approving a recording now would leave the ad stuck after it. */
function noTranscriptionBeforeApproval(snapshot: ProjectSnapshot): string {
  return `Transcription cannot run here now, so a recording cannot be lined up with b-roll yet: one approved now would wait at the next step. ${whyNoTranscription(snapshot)} Before the user approves or makes a recording, say so in plain words, with where to fix it when the reason says, and offer one clip per beat as the way on (the default; see the last line). A recording made now is kept for when transcription can run.`;
}

/**
 * The offer of the two builds, once every still is approved: what each is good for and what each
 * asks the person to approve, in numbers from this script.
 */
function offerStage(snapshot: ProjectSnapshot, content: ContentPiece, script: Script, stepOf: StepResolver, component: Stage): Stage {
  const beats = script.beats;
  const cutaways = beats.filter((beat) => beat.type !== "talking");
  const voiced = cutaways.filter((beat) => beat.spokenLine.trim()).length;
  const opening = beats.find((beat) => beat.type === "talking")!;
  const moved = beats.filter((beat) => beat.type === "talking" && beat.index !== opening.index && beat.setting.trim() && beat.setting.trim() !== opening.setting.trim());
  const length = seconds(totalSeconds(script));
  return {
    ...stepOf("clips"),
    title: "Clips: two ways to build this ad",
    guidance: [
      "Every beat has an approved still. Before the first clip, explain the two ways to build this ad in plain words and ask which they want, with the clip-per-beat build as the default:",
      `- One clip per beat (the standard build): each beat gets its own clip, and b-roll lines get voice-overs. Good for control: any beat can be redone alone, and each talking beat keeps its own frame. Approvals: ${beats.length} clips, ${voiced} voice-over${voiced === 1 ? "" : "s"}, then the export.`,
      `- A recording with cutaways: the creator says the whole script in one continuous talking recording (${length}) from beat ${opening.index}'s still, and the b-roll is cut over it where those lines are said, with captions at the words' times. Good for a natural delivery in one voice. Approvals: the recording, its transcription (a small spend on its own card), a look at the edit list, ${cutaways.length} b-roll clip${cutaways.length === 1 ? "" : "s"}, then the export. Changing a line later means a new recording.`,
      moved.length ? `Say that with the recording, the talking parts all stay in beat ${opening.index}'s frame, so ${moved.map((beat) => `beat ${beat.index}'s setting (${beat.setting.trim()})`).join(" and ")} would not appear.` : "",
      `If they pick the recording, propose it: generate_take with contentId ${content.id} (leave recipeId out unless they named a model). It shows in the Export tab under Recording with cutaways. If they already chose in this conversation, follow that choice; if its proposal card is already waiting, wait for them.`,
      `If they pick one clip per beat: ${component.guidance}`,
    ]
      .filter(Boolean)
      .join("\n"),
  };
}

/** A b-roll beat in a window that still needs its still or clip approved, as the next step. */
function windowBeatStage(snapshot: ProjectSnapshot, content: ContentPiece, beatIndex: number, stepOf: StepResolver, review: string): Stage | undefined {
  const shot = content.shots[beatIndex - 1];
  if (!shot) return undefined;
  const title = `Recording with cutaways: beat ${beatIndex}'s b-roll`;
  const lead = `${review}\nEach beat in a window needs an approved clip; beat ${beatIndex} does not have one yet.`;
  if (shot.still.state !== "approved") {
    if (shot.still.state === "open") {
      return { ...stepOf("stills"), title, guidance: `${lead}\n${waiting(`beat ${beatIndex} still`, shot.still.candidateIds, "still", `When the user chooses, call approve with kind still, contentId ${content.id}, beatIndex ${beatIndex}.`)}` };
    }
    return { ...stepOf("stills"), title, guidance: `${lead}\nPropose its start frame first: compose_still with contentId ${content.id} and beatIndex ${beatIndex}.` };
  }
  if (shot.clip.state === "approved") return undefined;
  if (shot.clip.state === "open") {
    return { ...stepOf("clips"), title, guidance: `${lead}\n${waiting(`beat ${beatIndex} clip`, shot.clip.candidateIds, "clip", `When the user chooses, call approve with kind clip, contentId ${content.id}, beatIndex ${beatIndex}.`)}` };
  }
  if (running(snapshot, (target) => target.kind === "shot" && target.slot === "clip" && target.contentId === content.id && target.beatIndex === beatIndex)) {
    return { ...stepOf("clips"), title, guidance: `${lead}\nIts clip is generating. Say it will appear on the Shots tab.` };
  }
  return { ...stepOf("clips"), title, guidance: `${lead}\nPropose it: generate_clip with contentId ${content.id} and beatIndex ${beatIndex} (ambient sound only; the recording's sound plays over it). Several missing clips can be proposed in one reply, one call per beat.` };
}

/**
 * An approved recording with no sound (an image-to-video recipe that makes no audio): it cannot be
 * transcribed (`transcribe_take` refuses it), so the two ways on are a new recording from a recipe
 * that makes sound, or one clip per beat. `approve` accepts a silent recording, so this is a state
 * the director can meet.
 */
function silentStage(snapshot: ProjectSnapshot, content: ContentPiece, approved: NonNullable<RecordingView["approved"]>, stepOf: StepResolver, component: Stage, transcribable: boolean): Stage {
  const length = approved.durationSeconds ? `, ${seconds(approved.durationSeconds)}` : "";
  const other = approved.recipeId ? ` and a recipeId other than ${approved.recipeId}, which made this one` : "";
  return {
    ...stepOf("clips"),
    title: "Recording with cutaways: the recording has no sound",
    guidance: [
      `The approved recording (${approved.assetId}${length}) has no sound, so its words cannot be transcribed and the b-roll cannot be lined up with its lines. Do not propose transcribe_take: it refuses a recording with no sound. Say so in plain words (the model that made it made no audio), then offer the two ways on and ask which, with one clip per beat as the default:`,
      `- Make the recording again with a model that makes sound with the picture: generate_take with contentId ${content.id}${other} (list_recipes with capability image_to_video lists them; ask which if the user has not named one). Approving the new recording replaces this one.${transcribable ? "" : ` It would also wait for transcription, which cannot run here now. ${whyNoTranscription(snapshot)}`}`,
      `- One clip per beat: ${component.guidance}`,
    ].join("\n"),
  };
}

/** Where the edit list is reviewed, what it holds, and what the draft could not place. */
function reviewText(content: ContentPiece, script: Script, edl: Edl, version: number | null): string {
  const windows = edl.windows.map((window) => `beat ${window.beatIndex} from ${window.start.toFixed(1)} to ${window.end.toFixed(1)} s`);
  const placed = new Set(edl.windows.map((window) => window.beatIndex));
  const unplaced = script.beats.filter((beat) => beat.type !== "talking" && !placed.has(beat.index)).map((beat) => beat.index);
  const estimated = estimatedBeats(edl);
  return [
    `The edit list${version ? ` (version ${version})` : ""} is drafted for the approved recording: ${windows.length ? windows.join(", ") : "no windows, so the recording plays through"}; ${edl.captions.length} caption${edl.captions.length === 1 ? "" : "s"}.`,
    `Right after drafting it, tell the user where to review it: the Documents tab, "Edit list: ${content.title}" (windows and captions in seconds on the recording; the Export tab lists the windows too). An edit there, or save_edl with windows or captions, is a new version and generates nothing.`,
    unplaced.length ? `Beat${unplaced.length === 1 ? "" : "s"} ${unplaced.join(", ")} got no window (no line, or a line the recording never says), so ${unplaced.length === 1 ? "it is" : "they are"} not shown; say so, and offer to add a window by hand with save_edl.` : "",
    estimated.length ? `Beat${estimated.length === 1 ? "" : "s"} ${estimated.join(", ")} ${estimated.length === 1 ? "was" : "were"} placed by estimate (none of the words heard); suggest checking ${estimated.length === 1 ? "its window" : "those windows"}.` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * The recording path's next step, or the component build's when the recording path has not been
 * chosen (or cannot finish because nothing can transcribe). `component` is the component build's
 * next step (per-beat clips and voice-overs, then the export), computed only when needed.
 */
export function recordingStage(snapshot: ProjectSnapshot, content: ContentPiece, script: Script, stepOf: StepResolver, component: () => Stage): Stage | undefined {
  if (content.type !== "ad" || content.mode === "quick") return undefined;
  const recording = snapshot.recording;
  if (!recording) return undefined;
  const transcribable = snapshot.transcriptionRunnable !== false;
  const started = recordingStarted(snapshot, content);
  if (!started) {
    if (content.shots.some((shot) => shot.still.state !== "approved")) return undefined;
    if (!recordingFits(script) || componentStarted(snapshot, content, script) || snapshot.completedExports > 0) return undefined;
    const next = component();
    if (!transcribable) {
      return {
        ...next,
        guidance: `A recording with cutaways cannot be made here yet: no transcription recipe can run. ${whyNoTranscription(snapshot)} Build one clip per beat; mention the recording only if the user asks for one continuous delivery, and then pass that reason on in plain words.\n${next.guidance}`,
      };
    }
    return offerStage(snapshot, content, script, stepOf, next);
  }

  const switchNote = "If the user would rather build one clip per beat now, that works: propose the remaining clips per beat (generate_clip) and export with assemble_ad, strategy component; the recording stays in the Export tab.";
  const take = content.take;
  const edl = content.edl;
  const label = (what: string) => `Recording with cutaways: ${what}`;

  // 1. The talking recording: generating, waiting for a pick, or still to propose.
  if (take.state !== "approved" || !recording.approved) {
    const chain = recording.chain;
    const generating = recordingRunning(snapshot, content);
    const withdrawn = take.state === "open" && !!edl && take.candidateIds.includes(edl.take.assetId);
    const lines: string[] = [];
    if (withdrawn) {
      lines.push(
        `The script's lines changed after the recording was approved (the Ad is at script version ${content.scriptVersion}), so its approval was withdrawn: it no longer says every line. ${transcribable ? `Propose a new recording (generate_take with contentId ${content.id}); approving` : "Approving"} the old one again would put the old words under the new script.`,
      );
    }
    if (chain?.status === "paused") {
      lines.push(
        `The chained recording is paused (${chain.summary}). Tell the user why in plain words. Resubmitting its card checks the budget again and resumes; never extend the budget or suggest a value for it: adding to this month is the user's click in Settings or on the card.`,
      );
    } else if (generating) {
      lines.push(`The talking recording is generating${chain ? ` as a chained recording (${chain.summary})` : ""}. Say it will appear in the Export tab under Recording with cutaways; do not say it is done.`);
    }
    if (recording.candidates.length && !withdrawn) {
      lines.push(
        waiting("talking recording", recording.candidates, "recording", `When the user approves one (the Export tab's Approve, or a yes here), call approve with kind take, contentId ${content.id}, and that assetId. Not right: generate_take again.`),
      );
    }
    if (!lines.length && !transcribable) {
      lines.push(`Do not propose a new recording while transcription cannot run. If the user still wants one, propose it (generate_take with contentId ${content.id}) and say it waits for transcription.`);
    } else if (!lines.length) {
      lines.push(
        `Propose the talking recording: generate_take with contentId ${content.id} (leave recipeId out unless the user named a model). Say what the card makes: one continuous recording of every line, its length, the recipe, and the estimate; if the result says it is chained, say it is made in segments and priced as a whole. A recipe that cannot make the length is refused with the ones that can: offer one of those. Nothing runs until they accept the card.`,
      );
    }
    if (take.state === "approved" && !recording.approved) lines.unshift(`The approved recording is missing or archived${transcribable ? ": propose a new one." : "."}`);
    if (!transcribable) lines.unshift(noTranscriptionBeforeApproval(snapshot));
    return { ...stepOf("clips"), title: label("the talking recording"), guidance: [...lines, switchNote].join("\n") };
  }

  // 2. The transcript and the edit list for this recording and script version.
  const stale = edl ? edlStaleness(edl, content, recording) : "none is drafted yet";
  if (stale) {
    if (!recording.transcriptId) {
      if (running(snapshot, (target) => target.kind === "take" && target.slot === "transcript" && target.contentId === content.id)) {
        return { ...stepOf("assemble"), title: label("transcription"), guidance: "The approved recording is being transcribed. Say the edit list is drafted from it as soon as it lands; do not say it is done." };
      }
      if (!recording.approved.hasAudio) return silentStage(snapshot, content, recording.approved, stepOf, component(), transcribable);
      if (!transcribable) {
        const next = component();
        return { ...next, guidance: `${noTranscription(snapshot)}\n${next.guidance}` };
      }
      return {
        ...stepOf("assemble"),
        title: label("transcription"),
        guidance: [
          `The recording is approved${recording.approved.durationSeconds ? ` (${seconds(recording.approved.durationSeconds)})` : ""} and not transcribed${edl ? ` (the edit list is out of date: ${stale})` : ""}. Propose the transcription: transcribe_take with contentId ${content.id} (leave recipeId out). It finds when each word is said, so the b-roll can be placed on the lines; a small spend on its own card. Nothing runs until they accept it.`,
          "If it is refused because no transcription recipe can run, say so with what it is waiting for, do not call it again, and offer the clip-per-beat build instead.",
          switchNote,
        ].join("\n"),
      };
    }
    return {
      ...stepOf("assemble"),
      title: label("the edit list"),
      guidance: [
        `The approved recording is transcribed (transcript ${recording.transcriptId}).${edl ? ` The current edit list is out of date: ${stale}.` : ""} Draft the edit decision list: save_edl with contentId ${content.id} and draft true. Nothing is generated.`,
        edl && edl.scriptVersion < content.scriptVersion
          ? "If a spoken line changed since the recording was made, it does not say the new words: say so, and offer a new recording (generate_take) before drafting."
          : "",
        `Then tell the user where to review it: the Documents tab, "Edit list: ${content.title}" (windows and captions in seconds on the recording; the Export tab lists the windows). Say which beats got a window, and any the result lists as unplaced or placed by estimate.`,
      ]
        .filter(Boolean)
        .join("\n"),
    };
  }

  // 3. Each window's b-roll clip, then the export.
  const current = edl!;
  const review = reviewText(content, script, current, recording.edlVersion);
  for (const window of current.windows) {
    const stage = windowBeatStage(snapshot, content, window.beatIndex, stepOf, review);
    if (stage) return stage;
  }
  const newest = recording.cutawayExports[0];
  if (!newest || (recording.edlVersion !== null && newest.edlVersion < recording.edlVersion)) {
    return {
      ...stepOf("assemble"),
      title: label("export"),
      guidance: [
        review,
        `${current.windows.length ? "Every window's clip is approved. " : ""}${newest ? `The edit list changed since the last export (version ${newest.edlVersion}). ` : ""}Offer the export: assemble_ad with contentId ${content.id} and strategy take_cutaways (captions on by default, at the transcript's times; the recording's sound plays untouched). It spends nothing.`,
      ].join("\n"),
    };
  }
  return {
    ...stepOf("next"),
    title: label("exported"),
    guidance: `The recording with cutaways is exported (from edit list version ${newest.edlVersion}). To move a cut, edit the windows (save_edl with windows) and export again with strategy take_cutaways: nothing is regenerated. Or offer another ad in this project, or a new project with the same character.`,
  };
}

/** The recording path as a line of the project state, when it has been started. */
export function recordingStateLine(snapshot: ProjectSnapshot, content: ContentPiece): string | undefined {
  const recording = snapshot.recording;
  if (!recording || !recordingStarted(snapshot, content)) return undefined;
  const parts: string[] = [];
  if (recording.approved) {
    const { assetId, durationSeconds, hasAudio } = recording.approved;
    parts.push(`recording approved (${assetId}${durationSeconds ? `, ${seconds(durationSeconds)}` : ""}${hasAudio ? ", with sound" : ", no sound"})`);
  } else if (recording.candidates.length) {
    parts.push(`${recording.candidates.length} recording candidate${recording.candidates.length === 1 ? "" : "s"} waiting`);
  } else {
    parts.push("no recording yet");
  }
  if (recording.chain) parts.push(`chained recording ${recording.chain.status}: ${recording.chain.summary}`);
  if (recording.approved) parts.push(recording.transcriptId ? `transcript ${recording.transcriptId}` : recording.approved.hasAudio ? "not transcribed" : "cannot be transcribed (no sound)");
  const edl = content.edl;
  if (edl) {
    const stale = edlStaleness(edl, content, recording);
    const windows = edl.windows.map((window) => `beat ${window.beatIndex} ${window.start.toFixed(1)}-${window.end.toFixed(1)} s`).join(", ");
    parts.push(`edit list${recording.edlVersion ? ` v${recording.edlVersion}` : ""} for script v${edl.scriptVersion}${stale ? ` (out of date: ${stale})` : ""}: ${windows || "no windows"}, ${edl.captions.length} captions`);
  } else {
    parts.push("no edit list");
  }
  parts.push(`exports as a recording with cutaways: ${recording.cutawayExports.length}${recording.cutawayExports[0] ? ` (newest from edit list v${recording.cutawayExports[0].edlVersion})` : ""}`);
  return `Recording with cutaways: ${parts.join("; ")}. In this build talking beats need no clips of their own and b-roll needs no voice-overs: the recording's picture and sound cover them.`;
}
