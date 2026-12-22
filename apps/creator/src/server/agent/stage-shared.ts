/**
 * Stage guidance shared by the content types the built-in creative director guides (the Ad and the
 * Video): the character steps (bible, face, body, reference sheet) and the per-beat steps (stills,
 * clips, voice-overs). Each content type supplies its own step numbers and titles.
 * @packageDocumentation
 */
import type { ContentPiece } from "@creator-lab/core/domain/content";
import type { GenerationTarget } from "@creator-lab/core/domain/job";
import type { CharacterItem } from "@creator-lab/core/domain/library";
import type { Script } from "@creator-lab/core/domain/script";
import { BACKDROP_NAMES, BODY_REFERENCE, FACE_LOCK, backdropFor } from "@creator-lab/recipes/prompts";
import { checklistText } from "@/server/agent/prompts/checklists";
import type { ProjectSnapshot, Stage, StageId } from "@/server/agent/state";

/** A stage's id, flow step number, and title in one content type's flow. */
export type StepResolver = (id: StageId) => Pick<Stage, "id" | "step" | "title">;

export function running(snapshot: ProjectSnapshot, matches: (target: GenerationTarget) => boolean): number {
  return snapshot.runningJobs.filter((job) => matches(job.target)).length;
}

export function waiting(what: string, ids: string[], checklist: Parameters<typeof checklistText>[0], then: string): string {
  return [
    `${ids.length} ${what} candidate${ids.length === 1 ? " is" : "s are"} waiting for the user in the workspace: ${ids.join(", ")}.`,
    `Tell the user what to look for, briefly:\n${checklistText(checklist)}`,
    then,
  ].join("\n");
}

function bibleFields(item: CharacterItem): Record<string, unknown> {
  const { references, version, ...fields } = item.bible;
  void references;
  void version;
  return fields;
}

export function short(value: string, max = 120): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

const UPLOAD_FACE =
  "If this character is a real person the user has photos of, do not generate a face: ask them to upload a clear face photo to the face slot on the Assets tab (the chat is text only) and continue once it is locked.";

/**
 * The first unfinished character step (bible, face, body, reference sheet), or undefined when the
 * project's character is ready to be composed into stills.
 */
export function referenceStage(snapshot: ProjectSnapshot, stepOf: StepResolver): Stage | undefined {
  const { project, character, candidates } = snapshot;
  if (!character) {
    const library = snapshot.libraryCharacters.slice(0, 3);
    const reuse = library.length
      ? [
          `The Library already has ${library.map((item) => `${item.bible.name} (characterId ${item.id}, face ${item.bible.references.faceAssetId ? "locked" : "not locked"}, body ${item.bible.references.bodyAssetId ? "locked" : "not locked"})`).join("; ")}.`,
          "Offer to reuse one (default: the first) or build someone new. To reuse, call save_character_bible with characterId, this projectId, and the bible below copied exactly. Change nothing about identity unless the user asks.",
          ...library.map((item) => `Bible of ${item.bible.name}: ${JSON.stringify(bibleFields(item))}`),
        ].join("\n")
      : "";
    return {
      ...stepOf("character"),
      guidance: [
        reuse,
        "To build a new character, ask at most eight short questions with defaults (who would the buyer trust, age range, look, hair, style of dress, how they talk, one memorable detail, anything they must never do). Show the draft bible as a short list, then save_character_bible with projectId. The visualCore is one sentence under 60 words; boundaries always include no health-outcome claims and no competitor names unless the user says otherwise.",
      ]
        .filter(Boolean)
        .join("\n"),
    };
  }
  const { item, link } = character;
  const { faceAssetId, bodyAssetId } = item.bible.references;
  if (!faceAssetId) {
    if (candidates.face.length) {
      return { ...stepOf("face"), guidance: waiting("face", candidates.face, "face", 'When the user picks one, call select_reference with slot "face" and confirm the name.') };
    }
    if (running(snapshot, (target) => target.kind === "character_reference" && target.slot === "face")) {
      return { ...stepOf("face"), guidance: "Face candidates are generating. Say they will appear in the workspace and what to look for." };
    }
    return {
      ...stepOf("face"),
      guidance: `${UPLOAD_FACE} Otherwise propose the face lock: generate_face_candidates with projectId ${project.id} and characterId ${item.id} (${FACE_LOCK.count} ${FACE_LOCK.aspectRatio} candidates; the tool writes the face prompt from the bible in the chosen model's style).`,
    };
  }
  if (!bodyAssetId) {
    if (candidates.body.length) {
      return { ...stepOf("body"), guidance: waiting("body", candidates.body, "body", 'When the user picks one, call select_reference with slot "body".') };
    }
    if (running(snapshot, (target) => target.kind === "character_reference" && target.slot === "body")) {
      return { ...stepOf("body"), guidance: "Body candidates are generating. Say they will appear in the workspace and what to look for." };
    }
    const fromPhoto = snapshot.uploads.face;
    return {
      ...stepOf("body"),
      guidance: `${fromPhoto ? "The face is an uploaded photo of a real person. Suggest uploading a full-body photo to the body slot on the Assets tab; or, if they prefer," : "Propose the body reference:"} generate_body_reference with projectId ${project.id} and characterId ${item.id} (${BODY_REFERENCE.count} ${BODY_REFERENCE.aspectRatio} candidates from the locked face ${faceAssetId}; the tool writes the athleticwear prompt).`,
    };
  }
  if (!link.sheetAssetId) {
    const photoNote = snapshot.uploads.face
      ? "\nThe face is a real person's uploaded photo: say the sheet can still be generated from the photos and recommend it, so every shot matches; or they can upload their own sheet on the Assets tab."
      : "";
    if (!link.wardrobe) {
      return {
        ...stepOf("sheet"),
        guidance: `Pick this project's outfit. Suggest the one from the bible's wardrobe defaults that suits the brief and has a clear tone difference from gray (${item.bible.wardrobeDefaults.map((outfit) => `"${outfit}" (${BACKDROP_NAMES[backdropFor(outfit)]} background)`).join(", ")}) as the default, or the user names one. Then call generate_reference_sheet with projectId, characterId ${item.id}, and that wardrobe, and say which background the sheet uses.${photoNote}`,
      };
    }
    if (candidates.sheet.length) {
      return {
        ...stepOf("sheet"),
        guidance: waiting("reference sheet", candidates.sheet, "sheet", "Ask them to inspect at full size. When they choose, call approve with kind sheet. Small flaws: refine_still on that sheet instead of regenerating."),
      };
    }
    if (running(snapshot, (target) => target.kind === "reference_sheet")) {
      return { ...stepOf("sheet"), guidance: "Reference sheets are generating. Say they will appear in the workspace and what to look for." };
    }
    return {
      ...stepOf("sheet"),
      guidance: `Propose the reference sheet in "${link.wardrobe}": generate_reference_sheet with projectId ${project.id} and characterId ${item.id}.${photoNote}`,
    };
  }
  return undefined;
}

/**
 * The first beat of a content piece still missing an approved still, clip, or voice-over (in that
 * order across all beats), or undefined when every beat is ready to assemble.
 */
export function beatStage(snapshot: ProjectSnapshot, content: ContentPiece, script: Script, item: CharacterItem, stepOf: StepResolver): Stage | undefined {
  const { project } = snapshot;
  const stillBeat = content.shots.find((shot) => shot.still.state !== "approved");
  if (stillBeat) {
    const slot = stillBeat.still;
    if (slot.state === "open") {
      return {
        ...stepOf("stills"),
        guidance: waiting(`beat ${stillBeat.beatIndex} still`, slot.candidateIds, "still", `When the user chooses, call approve with kind still, contentId ${content.id}, beatIndex ${stillBeat.beatIndex}. Close but not right: refine_still.`),
      };
    }
    return { ...stepOf("stills"), guidance: `Propose the start frame for beat ${stillBeat.beatIndex}: compose_still with contentId ${content.id} and beatIndex ${stillBeat.beatIndex}.` };
  }
  const clipBeat = content.shots.find((shot) => shot.clip.state !== "approved");
  if (clipBeat) {
    const slot = clipBeat.clip;
    if (slot.state === "open") {
      return {
        ...stepOf("clips"),
        guidance: waiting(`beat ${clipBeat.beatIndex} clip`, slot.candidateIds, "clip", `When the user chooses, call approve with kind clip, contentId ${content.id}, beatIndex ${clipBeat.beatIndex}.`),
      };
    }
    return { ...stepOf("clips"), guidance: `Propose the clip for beat ${clipBeat.beatIndex}: generate_clip with contentId ${content.id} and beatIndex ${clipBeat.beatIndex}.` };
  }
  const voiceBeat = content.shots.find((shot) => {
    const beat = script.beats[shot.beatIndex - 1];
    return beat && beat.type !== "talking" && beat.spokenLine.trim().length > 0 && shot.voice.state !== "approved";
  });
  if (voiceBeat) {
    const slot = voiceBeat.voice;
    if (slot.state === "open") {
      return {
        ...stepOf("voice"),
        guidance: waiting(`beat ${voiceBeat.beatIndex} voice-over`, slot.candidateIds, "voice", `When the user chooses, call approve with kind voice, contentId ${content.id}, beatIndex ${voiceBeat.beatIndex}. Say the recording plays on the Shots tab.`),
      };
    }
    if (running(snapshot, (target) => target.kind === "shot" && target.slot === "voice" && target.beatIndex === voiceBeat.beatIndex)) {
      return { ...stepOf("voice"), guidance: `Beat ${voiceBeat.beatIndex}'s voice-over is generating. Say it will appear on the Shots tab.` };
    }
    const sample = item.bible.references.voiceAssetId ? "the character's voice sample" : "the first approved talking clip's voice";
    const hosted = item.bible.references.providerVoice;
    const voice = hosted ? `read in ${hosted.label}, the character's hosted voice; repeat what the card says about the voice` : `cloned from ${sample}`;
    return {
      ...stepOf("voice"),
      guidance: `Beat ${voiceBeat.beatIndex} is ${script.beats[voiceBeat.beatIndex - 1]?.type === "broll" ? "b-roll" : "a text card"} with a line and no approved voice-over. Propose it: generate_voice_over with projectId ${project.id} and beatIndex ${voiceBeat.beatIndex} (${voice}). If the user would rather skip voice-overs, go on to assembling; those beats keep ambient sound only.`,
    };
  }
  return undefined;
}
