/**
 * The Video's flow as the creative director sees it (PRD F14, Video Studio): a horizontal 16:9
 * video up to about ten minutes, outlined and then saved whole (or a chapter at a time when asked),
 * and the vertical Shorts cut from it.
 * The character steps and per-beat steps are the Ad's (`stage-shared.ts`); what differs is the
 * long-form script, the Video's progress across many beats, and the Shorts step.
 *
 * Detection: a project is a Video when its App's content type (through the plugin registry) is
 * {@link VIDEO_CONTENT_TYPE}; `loadSnapshot` records it as `snapshot.contentType`. Fields that the
 * domain adds for F14 (a piece's `type`, `format`, `derivedFrom`, a shot's `reframe`, a beat's
 * `section`) are read defensively, so this module works before and after they exist.
 * @packageDocumentation
 */
import type { ContentPiece } from "@creator-lab/core/domain/content";
import type { Beat, Script } from "@creator-lab/core/domain/script";
import { serverPlugins } from "@/plugins/server";
import { type StepResolver, beatStage, referenceStage, running, short, waiting } from "@/server/agent/stage-shared";
import type { ProjectSnapshot, Stage } from "@/server/agent/state";

/** The content type id of a Video (plugin `video`, App "Video Studio"). */
export const VIDEO_CONTENT_TYPE = "video";

/** The Video's longest total length and beat count, and a Short's (the domain enforces them). */
export const VIDEO_LIMITS = { seconds: 600, beats: 64, shortSeconds: 60, shortBeats: 12 } as const;

/** The Video plugin's step ids, in flow order. */
export const VIDEO_STEP_IDS = ["brief", "character", "face", "body", "sheet", "product", "script", "shots", "stills", "clips", "voice", "assemble", "shorts"] as const;
export type VideoStepId = (typeof VIDEO_STEP_IDS)[number];

/** Numbers and titles used until the Video plugin is registered; the registry's own win. */
const FALLBACK_STEPS: Record<VideoStepId, { number: number; title: string }> = {
  brief: { number: 3, title: "Brief" },
  character: { number: 4, title: "Character" },
  face: { number: 5, title: "Face lock" },
  body: { number: 6, title: "Body reference" },
  sheet: { number: 7, title: "Reference sheet" },
  product: { number: 8, title: "Product" },
  script: { number: 9, title: "Script" },
  shots: { number: 10, title: "Shots" },
  stills: { number: 10, title: "Shots" },
  clips: { number: 11, title: "Clips" },
  voice: { number: 12, title: "Voice-overs" },
  assemble: { number: 13, title: "Assemble" },
  shorts: { number: 14, title: "Shorts" },
};

function isVideoStep(id: string): id is VideoStepId {
  return (VIDEO_STEP_IDS as readonly string[]).includes(id);
}

/** A Video stage's id, number, and title, from the registered Video plugin when there is one. */
export const videoStepOf: StepResolver = (id) => {
  if (!isVideoStep(id)) throw new Error(`The Video has no step ${id}.`);
  const registered = serverPlugins.step(VIDEO_CONTENT_TYPE, id);
  const step = registered ?? FALLBACK_STEPS[id];
  return { id, step: step.number, title: step.title };
};

/** A piece's type: "ad", "video", or "short" (every piece saved before F14 is an Ad). */
export function pieceType(piece: ContentPiece): string {
  const type = (piece as { type?: unknown }).type;
  return typeof type === "string" ? type : "ad";
}

export function isShort(piece: ContentPiece): boolean {
  return pieceType(piece) === "short";
}

/** The chapter title a beat starts, if it starts one. */
export function sectionOf(beat: Beat): string | undefined {
  const section = (beat as { section?: unknown }).section;
  return typeof section === "string" && section.trim() ? section.trim() : undefined;
}

interface DerivedFrom {
  contentId: string;
  beats: number[];
}

function derivedFrom(piece: ContentPiece): DerivedFrom | undefined {
  const value = (piece as { derivedFrom?: unknown }).derivedFrom;
  if (!value || typeof value !== "object") return undefined;
  const { contentId, beats } = value as { contentId?: unknown; beats?: unknown };
  return typeof contentId === "string" && Array.isArray(beats) ? { contentId, beats: beats.filter((beat): beat is number => typeof beat === "number") } : undefined;
}

function reframeOf(shot: ContentPiece["shots"][number]): number | undefined {
  const value = (shot as { reframe?: unknown }).reframe;
  if (!value || typeof value !== "object") return undefined;
  const focusX = (value as { focusX?: unknown }).focusX;
  return typeof focusX === "number" ? focusX : undefined;
}

function totalSeconds(script: Script): number {
  return script.beats.reduce((sum, beat) => sum + beat.durationSeconds, 0);
}

function chapters(script: Script): { title: string; from: number }[] {
  return script.beats.flatMap((beat) => {
    const title = sectionOf(beat);
    return title ? [{ title, from: beat.index }] : [];
  });
}

function seconds(value: number): string {
  return `${Math.round(value * 10) / 10} s`;
}

function scriptSummary(script: Script): string {
  const found = chapters(script);
  return `The script has ${script.beats.length} beats, ${seconds(totalSeconds(script))} of ${VIDEO_LIMITS.seconds} s, and ${found.length} chapter${found.length === 1 ? "" : "s"}${found.length ? ` (${found.map((chapter) => `"${chapter.title}" from beat ${chapter.from}`).join(", ")})` : ""}.`;
}

function count(content: ContentPiece, slot: "still" | "clip"): number {
  return content.shots.filter((shot) => shot[slot].state === "approved").length;
}

/** Why a beat suits each Shorts path, from what the assistant knows: the beat's type, visual, and approvals. */
export function shortsPath(beat: Beat, shot: ContentPiece["shots"][number] | undefined): { path: "reframe" | "upscale" | "regenerate"; why: string } | undefined {
  if (!shot || shot.still.state !== "approved") return undefined;
  const wide = /\b(wide|full[- ]body|whole room|across the|two people|both of|side by side|landscape|panorama)\b/i.test(beat.visual);
  if (beat.type === "textcard" || wide || shot.clip.state !== "approved") {
    const why = beat.type === "textcard" ? "a text card's layout needs a vertical frame" : wide ? "a vertical crop would cut the subject off" : "no approved clip to crop";
    return { path: "regenerate", why };
  }
  if (beat.type === "talking") return { path: "upscale", why: "the delivery and voice are kept, and the speaker is framed near the center" };
  return { path: "reframe", why: "a close b-roll shot crops well and costs nothing" };
}

/** A Short's next step: regenerated stills, then clips, then the export. */
function shortStage(snapshot: ProjectSnapshot, entry: NonNullable<ProjectSnapshot["shorts"]>[number]): Stage | undefined {
  const { piece } = entry;
  const label = `Short "${piece.title}" (contentId ${piece.id})`;
  const still = piece.shots.find((shot) => shot.still.state !== "approved");
  if (still) {
    if (still.still.state === "open") {
      return { ...videoStepOf("shorts"), guidance: waiting(`${label} beat ${still.beatIndex} vertical still`, still.still.candidateIds, "still", `When the user chooses, call approve with kind still, contentId ${piece.id}, beatIndex ${still.beatIndex}.`) };
    }
    if (running(snapshot, (target) => target.kind === "shot" && target.slot === "still" && target.contentId === piece.id)) {
      return { ...videoStepOf("shorts"), guidance: `${label}: a vertical still is generating. Say it will appear on the Shots tab.` };
    }
    return {
      ...videoStepOf("shorts"),
      guidance: `${label}: beat ${still.beatIndex} was picked to regenerate. Propose its vertical start frame: compose_still with contentId ${piece.id} and beatIndex ${still.beatIndex}; the tool recomposes it from the Video's approved still (same person, product, set, and moment).`,
    };
  }
  const clip = piece.shots.find((shot) => shot.clip.state !== "approved");
  if (clip) {
    if (clip.clip.state === "open") {
      return { ...videoStepOf("shorts"), guidance: waiting(`${label} beat ${clip.beatIndex} clip`, clip.clip.candidateIds, "clip", `When the user chooses, call approve with kind clip, contentId ${piece.id}, beatIndex ${clip.beatIndex}.`) };
    }
    if (running(snapshot, (target) => target.kind === "shot" && target.slot === "clip" && target.contentId === piece.id)) {
      return { ...videoStepOf("shorts"), guidance: `${label}: beat ${clip.beatIndex}'s clip is generating (an upscale or a new vertical clip). Say it will appear on the Shots tab.` };
    }
    return {
      ...videoStepOf("shorts"),
      guidance: [
        `${label}: beat ${clip.beatIndex} has an approved vertical still and no clip.`,
        "If it was an upscale pick, its upscale proposal is waiting on its card; if no upscaler can run yet, the Shorts tab can use the 9:16 crop as is (the same as a reframe).",
        `If it was a regenerate pick, propose its clip: generate_clip with contentId ${piece.id} and beatIndex ${clip.beatIndex}.`,
      ].join("\n"),
    };
  }
  if (entry.completedExports === 0) {
    return {
      ...videoStepOf("shorts"),
      guidance: `${label}: every beat has an approved clip. Offer to assemble it: assemble_ad with contentId ${piece.id} (a 1080 x 1920 export, captions on by default; reframed beats are cropped around their focus at export).`,
    };
  }
  return undefined;
}

function shortsOffer(snapshot: ProjectSnapshot, content: ContentPiece, script: Script): Stage {
  const made = snapshot.shorts?.length ?? 0;
  const options = script.beats.flatMap((beat) => {
    const path = shortsPath(beat, content.shots[beat.index - 1]);
    return path ? [`  beat ${beat.index} (${beat.type}/${beat.purpose}, ${seconds(beat.durationSeconds)}): ${path.path}, because ${path.why}. ${short(beat.spokenLine || beat.visual, 80)}`] : [];
  });
  return {
    ...videoStepOf("shorts"),
    guidance: [
      made ? `${made} Short${made === 1 ? " is" : "s are"} exported. Offer another Short from other beats, or a new Video with the same character.` : "The Video is exported. Offer a vertical Short cut from it.",
      `Suggest 3 to 6 strong, self-contained beats (the hook, a punchy point, the reveal or result), at most ${VIDEO_LIMITS.shortBeats} beats and ${VIDEO_LIMITS.shortSeconds} s in total, and the path for each with its reason; the user decides. Then derive_short with projectId ${snapshot.project.id}, sourceContentId ${content.id}, a title, and the picks in the Short's order.`,
      options.length ? `Beats that can be picked, with a suggested path from their type and visual (you have not seen the frames):\n${options.join("\n")}` : "No beat has an approved still yet, so nothing can be picked.",
    ].join("\n"),
  };
}

/** The first unfinished step of the Video's flow, then its Shorts. */
export function nextVideoStage(snapshot: ProjectSnapshot): Stage {
  const { project, character, product, script, content } = snapshot;
  if (!project.brief) {
    return {
      ...videoStepOf("brief"),
      guidance:
        "Find out what the video is about, who watches it, where it runs (YouTube by default), and the tone. Take what they already said, ask for the rest one question at a time with a default, then call save_brief (productSummary is what the video is about, or what it shows).",
    };
  }
  const reference = referenceStage(snapshot, videoStepOf);
  if (reference || !character) return reference ?? { ...videoStepOf("character"), guidance: "" };
  const productNote = product
    ? ""
    : "No product is linked. A Video does not need one; if it features a product, save_product first (claims come only from its card), otherwise go on.";
  if (!script) {
    return {
      ...videoStepOf("script"),
      guidance: [
        productNote,
        "Draft the outline first (see Writing a video script): the hook, the intro, each chapter's title and point with a rough length, and the outro with its call to action, with the total against 600 s, and wait for the user's OK. Once they agree, write the whole script and save it with one save_script call in the same reply. Go a chapter at a time (mode replace, then mode append) only when the user asks or the script runs past about 30 beats.",
      ]
        .filter(Boolean)
        .join("\n"),
    };
  }
  if (!content || content.scriptId !== script.id) {
    return {
      ...videoStepOf("shots"),
      guidance: [
        scriptSummary(script),
        `If the outline has chapters still to write, write the next one and save only its beats: save_script mode append, scriptId ${script.id}, baseVersion ${script.version}. To revise from beat n on, mode replace_from with fromBeat n. When the script is complete and the user agrees, create the Video: plan_shots with projectId ${project.id} and scriptId ${script.id}.`,
      ].join("\n"),
    };
  }
  if (content.scriptVersion !== script.version) {
    return { ...videoStepOf("shots"), guidance: `The script is at version ${script.version} but the Video uses ${content.scriptVersion}: call plan_shots with contentId ${content.id} to bring it up to date.` };
  }
  // A Short the user has started comes first: it was cut from approved beats, so the Video's own
  // remaining steps (voice-overs, the export) can wait until it is finished.
  for (const entry of snapshot.shorts ?? []) {
    const stage = shortStage(snapshot, entry);
    if (stage) return stage;
  }
  const beat = beatStage(snapshot, content, script, character.item, videoStepOf);
  if (beat) {
    const total = content.shots.length;
    const progress = `Video progress: ${count(content, "still")} of ${total} stills and ${count(content, "clip")} of ${total} clips approved. With many beats, propose several in one reply (one call per beat, at most 8 tool calls per reply), a chapter at a time.`;
    return { ...beat, guidance: `${progress}\n${beat.guidance}` };
  }
  if (snapshot.completedExports === 0) {
    return {
      ...videoStepOf("assemble"),
      guidance: `Every beat has an approved clip. Offer to assemble: assemble_ad with contentId ${content.id} (a 1920 x 1080 export, captions on by default). The export lists YouTube chapter lines from the sections when there are at least three chapters of 10 s or more. A recording with cutaways only fits pieces up to 60 s, so a longer Video uses the default component export.`,
    };
  }
  for (const entry of snapshot.shorts ?? []) {
    const stage = shortStage(snapshot, entry);
    if (stage) return stage;
  }
  return shortsOffer(snapshot, content, script);
}

function slotState(slot: ContentPiece["shots"][number]["still"]): string {
  return slot.state === "approved" ? "approved" : slot.state === "open" ? `${slot.candidateIds.length} candidates` : "empty";
}

/** The Video Studio part of the project state: the script by chapter, the Video's progress, and the Shorts. */
export function videoStateLines(snapshot: ProjectSnapshot): string[] {
  const { script, content } = snapshot;
  const lines: string[] = [];
  if (script) {
    lines.push(`Script: "${script.title}" (scriptId ${script.id}, version ${script.version}), ${script.beats.length} beats, ${seconds(totalSeconds(script))} of ${VIDEO_LIMITS.seconds} s:`);
    for (const beat of script.beats) {
      const section = sectionOf(beat);
      if (section) lines.push(` Chapter "${section}":`);
      const spoken = beat.spokenLine ? ` ${beat.type === "talking" ? "says" : "voice-over"} "${short(beat.spokenLine, 100)}"` : " (silent)";
      lines.push(`  ${beat.index}. ${beat.type}/${beat.purpose}, ${seconds(beat.durationSeconds)}${spoken} | ${short(beat.visual, 80)}`);
    }
  } else {
    lines.push("Script: none yet.");
  }
  if (content) {
    const total = content.shots.length;
    const waitingOn = content.shots.flatMap((shot) => [
      ...(shot.still.state === "open" ? [`beat ${shot.beatIndex} still`] : []),
      ...(shot.clip.state === "open" ? [`beat ${shot.beatIndex} clip`] : []),
      ...(shot.voice.state === "open" ? [`beat ${shot.beatIndex} voice-over`] : []),
    ]);
    lines.push(
      `Video: "${content.title}" (contentId ${content.id}, script v${content.scriptVersion}, horizontal 16:9): ${count(content, "still")} of ${total} stills and ${count(content, "clip")} of ${total} clips approved${waitingOn.length ? `; candidates waiting: ${waitingOn.join(", ")}` : ""}. Exports: ${snapshot.completedExports}.`,
    );
  }
  for (const { piece, completedExports } of snapshot.shorts ?? []) {
    const source = derivedFrom(piece);
    const shots = piece.shots.map((shot) => {
      const focus = reframeOf(shot);
      const from = source?.beats[shot.beatIndex - 1];
      const origin = from === undefined ? "" : ` (Video beat ${from})`;
      return focus === undefined ? `beat ${shot.beatIndex}${origin} still ${slotState(shot.still)}, clip ${slotState(shot.clip)}` : `beat ${shot.beatIndex}${origin} reframe at focus ${focus.toFixed(2)}`;
    });
    lines.push(`Short: "${piece.title}" (contentId ${piece.id}, vertical 9:16${source ? `, from Video ${source.contentId}` : ""}): ${shots.join("; ")}. Exports: ${completedExports}.`);
  }
  return lines;
}
