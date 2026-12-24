/**
 * The project as the creative director sees it each turn: a compact snapshot read from the store,
 * the next step in the 13-step UGC Creator flow, and guidance for that step (the tools to call with
 * their ids, so the model never writes its own identity prompt). A Video Studio project (content
 * type `video`) follows the Video's flow in `video-stage.ts`; an Ad's second way to build, the
 * recording with cutaways, is in `recording-stage.ts`.
 * @packageDocumentation
 */
import type { ContentPiece } from "@creator-lab/core/domain/content";
import type { GenerationTarget } from "@creator-lab/core/domain/job";
import type { CharacterItem, CharacterLink, ProductItem, SetItem } from "@creator-lab/core/domain/library";
import type { ProjectPreferences } from "@creator-lab/core/domain/preferences";
import type { Project } from "@creator-lab/core/domain/project";
import { QUICK_AD, quickAdProgress } from "@creator-lab/core/domain/quick-ad";
import type { Script } from "@creator-lab/core/domain/script";
import { UGC_AD_STEPS, type UgcAdStepId } from "@creator-lab/content-ugc-ad";
import type { PluginRegistry } from "@creator-lab/core/registry";
import { serverPlugins } from "@/plugins/server";
import type { Store } from "@/server/store";
import { type RecordingView, loadRecording, oneVoiceStateLine, recordingStage, recordingStateLine } from "@/server/agent/recording-stage";
import { beatStage, referenceStage, running, short, waiting } from "@/server/agent/stage-shared";
import { type RecordingView as OneVoiceView, recordingView } from "@/server/tools/read";
import { VIDEO_CONTENT_TYPE, type VideoStepId, isShort, nextVideoStage, videoStateLines } from "@/server/agent/video-stage";

export interface ProjectSnapshot {
  project: Project;
  character?: { item: CharacterItem; link: CharacterLink };
  product?: ProductItem;
  sets: SetItem[];
  /** The newest script, at its newest version (in a Video Studio project, the newest one no Short uses). */
  script?: Script;
  /** The newest Ad (in a Video Studio project, the newest Video). */
  content?: ContentPiece;
  /** Finished exports of the newest Ad. */
  completedExports: number;
  /** The project's content type, from its App through the plugin registry ("ad", "video", ...). */
  contentType?: string;
  /** A Video Studio project's Shorts, newest first, each with its own script and finished exports. */
  shorts?: { piece: ContentPiece; script?: Script; completedExports: number }[];
  /** Which locked references are uploaded photos rather than generated images. */
  uploads: { face: boolean; body: boolean; sheet: boolean };
  /** Active candidates still waiting for a decision. */
  candidates: { face: string[]; body: string[]; sheet: string[] };
  /** Unfinished jobs and where their outputs land. */
  runningJobs: { id: string; target: GenerationTarget }[];
  /** Library items not linked to this project (archived ones left out). */
  libraryCharacters: CharacterItem[];
  libraryProducts: ProductItem[];
  /** This project's recipe preferences by capability. */
  preferences: ProjectPreferences;
  /** An Ad's recording-with-cutaways path: the recording, its transcript, the edit list's version, and exports of each kind. */
  recording?: RecordingView;
  /**
   * One voice for an Ad's recording (A40, A41), as the project view carries it: the read (state,
   * stale beats, the voice it was read in), whether the approved recording was made from it, and
   * the character's hosted voice.
   */
  oneVoice?: OneVoiceView;
  /**
   * Whether a transcription (speech to text) of the Ad's recording can run here, as `transcribe_take`
   * decides it (`transcriptionAvailability` in the tools layer: recipe choice, placement, and the
   * executor, so no Comfy key means not runnable). Set by the agent loop from the generation context
   * each turn; unknown (undefined) is read as runnable.
   */
  transcriptionRunnable?: boolean;
  /**
   * When `transcriptionRunnable` is false, why, in `transcriptionAvailability`'s own sentence (for
   * example what to set up in Settings), so the stage and `transcribe_take`'s refusal never disagree.
   */
  transcriptionReason?: string;
}

/** Reads the snapshot. Returns undefined when the project does not exist. The content type comes from the project's App through `registry`. */
export function loadSnapshot(store: Store, projectId: string, registry: Pick<PluginRegistry, "contentTypeForApp"> = serverPlugins): ProjectSnapshot | undefined {
  const project = store.projects.get(projectId);
  if (!project) return undefined;
  let character: ProjectSnapshot["character"];
  let product: ProductItem | undefined;
  const sets: SetItem[] = [];
  const linked = new Set<string>();
  for (const link of store.library.listLinks(projectId)) {
    const item = store.library.get(link.itemId);
    if (!item || item.archived) continue;
    linked.add(item.id);
    if (!character && item.kind === "character" && link.kind === "character") character = { item, link };
    if (!product && item.kind === "product") product = item;
    if (item.kind === "set") sets.push(item);
  }
  const contentType = registry.contentTypeForApp(project.appId)?.id;
  const scripts = store.scripts.listByProject(projectId).sort((a, b) => b.updatedAt - a.updatedAt);
  const contents = store.content.listByProject(projectId).sort((a, b) => b.updatedAt - a.updatedAt);
  // A Video Studio project holds the Video and the Shorts cut from it, each with its own script.
  const video = contentType === VIDEO_CONTENT_TYPE;
  const shortPieces = video ? contents.filter(isShort) : [];
  const shortScripts = new Set(shortPieces.map((piece) => piece.scriptId));
  const script = video ? scripts.find((entry) => !shortScripts.has(entry.id)) : scripts[0];
  const content = video ? contents.find((piece) => !isShort(piece)) : contents[0];
  const completed = (piece: ContentPiece) => store.content.listExports(piece.id).filter((record) => record.status === "completed").length;
  const jobs = store.jobs.listByProject(projectId);
  const targetOf = new Map(jobs.map((job) => [job.id, job.request.target]));
  const candidates: ProjectSnapshot["candidates"] = { face: [], body: [], sheet: [] };
  if (character) {
    const { references } = character.item.bible;
    for (const asset of store.assets.list({ projectId, state: "active", limit: 500 })) {
      if (asset.provenance.source !== "generated") continue;
      const target = targetOf.get(asset.provenance.jobId);
      if (!target || !("characterId" in target) || target.characterId !== character.item.id) continue;
      if (target.kind === "character_reference" && target.slot === "face" && !references.faceAssetId) candidates.face.push(asset.id);
      if (target.kind === "character_reference" && target.slot === "body" && references.faceAssetId && !references.bodyAssetId) {
        candidates.body.push(asset.id);
      }
      if (target.kind === "reference_sheet" && !character.link.sheetAssetId) candidates.sheet.push(asset.id);
    }
  }
  const library = store.library.list({ includeArchived: false }).filter((item) => !linked.has(item.id));
  const uploaded = (assetId: string | null | undefined) => !!assetId && store.assets.get(assetId)?.provenance.source === "upload";
  return {
    project,
    character,
    product,
    sets,
    script,
    content,
    uploads: {
      face: uploaded(character?.item.bible.references.faceAssetId),
      body: uploaded(character?.item.bible.references.bodyAssetId),
      sheet: uploaded(character?.link.sheetAssetId),
    },
    completedExports: content ? completed(content) : 0,
    ...(contentType ? { contentType } : {}),
    ...(video
      ? {
          shorts: shortPieces.map((piece) => ({
            piece,
            script: scripts.find((entry) => entry.id === piece.scriptId),
            completedExports: completed(piece),
          })),
        }
      : {}),
    candidates,
    runningJobs: jobs.filter((job) => job.status !== "completed" && job.status !== "failed").map((job) => ({ id: job.id, target: job.request.target })),
    libraryCharacters: library.filter((item): item is CharacterItem => item.kind === "character"),
    libraryProducts: library.filter((item): item is ProductItem => item.kind === "product"),
    preferences: store.preferences.get(projectId),
    ...(content && !video ? { recording: loadRecording(store, content), oneVoice: recordingView(store, content, store.scripts.get(content.scriptId, content.scriptVersion)) } : {}),
  };
}

/**
 * The UGC Ad plugin's steps (`@creator-lab/content-ugc-ad`; a test checks the numbers and titles
 * match), and the Video's (brief to assemble, then shorts).
 */
export type StageId = UgcAdStepId | VideoStepId;

export interface Stage {
  id: StageId;
  /** The step number in the project's flow (docs/PRODUCT.md). */
  step: number;
  title: string;
  guidance: string;
}

const STEPS = new Map<StageId, (typeof UGC_AD_STEPS)[number]>(UGC_AD_STEPS.map((step) => [step.id, step]));

/** A stage's id, flow step number, and title, as the UGC Ad plugin declares them. */
export function stepOf(id: StageId): Pick<Stage, "id" | "step" | "title"> {
  const step = STEPS.get(id);
  if (!step) throw new Error(`The UGC Ad plugin has no step ${id}.`);
  return { id, step: step.number, title: step.title };
}

/**
 * The Quick Ad's next step (an Ad in quick mode): the frame, the clip, then the export, each an
 * approval the person gives. Character, sheet, product, and voice-over steps are skipped.
 */
function quickStage(snapshot: ProjectSnapshot, content: ContentPiece): Stage {
  const { script, project } = snapshot;
  if (script && content.scriptId === script.id && content.scriptVersion !== script.version) {
    return { ...stepOf("shots"), guidance: `The Quick Ad's script is at version ${script.version} but the Ad uses ${content.scriptVersion}: call plan_shots with projectId ${project.id}, scriptId ${script.id}, and contentId ${content.id}.` };
  }
  const progress = quickAdProgress(content, snapshot.completedExports);
  const given = `${progress.approved.length} of ${QUICK_AD.approvals.length} approvals given`;
  if (progress.next === "frame") {
    const shot = content.shots.find((entry) => entry.still.state !== "approved")!;
    const title = `Quick Ad frame (${given})`;
    if (shot.still.state === "open") {
      return {
        ...stepOf("stills"),
        title,
        guidance: waiting(`beat ${shot.beatIndex} frame`, shot.still.candidateIds, "still", `When the user approves it (the Quick Ad tab's Approve, or a yes here), call approve with kind still, contentId ${content.id}, beatIndex ${shot.beatIndex}. Not right: compose_still again (count 1), or refine_still.`),
      };
    }
    if (running(snapshot, (target) => target.kind === "shot" && target.slot === "still" && target.contentId === content.id)) {
      return { ...stepOf("stills"), title, guidance: "The frame is generating. Say it will appear in the Quick Ad tab." };
    }
    return { ...stepOf("stills"), title, guidance: `Propose the frame: compose_still with contentId ${content.id}, beatIndex ${shot.beatIndex}, and count ${QUICK_AD.frameCount}. Say what it composes from (the linked character and product, or the brief in words) and its cost.` };
  }
  if (progress.next === "clip") {
    const shot = content.shots.find((entry) => entry.clip.state !== "approved")!;
    const title = `Quick Ad talking clip (${given})`;
    if (shot.clip.state === "open") {
      return {
        ...stepOf("clips"),
        title,
        guidance: waiting(`beat ${shot.beatIndex} clip`, shot.clip.candidateIds, "clip", `When the user approves it, call approve with kind clip, contentId ${content.id}, beatIndex ${shot.beatIndex}.`),
      };
    }
    if (running(snapshot, (target) => target.kind === "shot" && target.slot === "clip" && target.contentId === content.id)) {
      return { ...stepOf("clips"), title, guidance: "The talking clip is generating. Say it will appear in the Quick Ad tab." };
    }
    return { ...stepOf("clips"), title, guidance: `Propose the talking clip from the approved frame: generate_clip with contentId ${content.id} and beatIndex ${shot.beatIndex} (one ${QUICK_AD.durationSeconds} s clip with the line spoken).` };
  }
  if (progress.next === "export") {
    return { ...stepOf("assemble"), title: `Quick Ad export (${given})`, guidance: `The frame and the clip are approved. The last approval is the export: when the user says go (or clicks Export in the Quick Ad tab), call assemble_ad with contentId ${content.id} (captions on).` };
  }
  return { ...stepOf("next"), guidance: "The Quick Ad is exported. Offer another Quick Ad (start_quick_ad), or the full flow with a locked character for a longer ad." };
}

/**
 * The first unfinished step of the project's flow, with what to do there: the Ad's flow, or the
 * Video's ({@link nextVideoStage}) when the project's content type is `video`.
 */
export function nextStage(snapshot: ProjectSnapshot): Stage {
  if (snapshot.contentType === VIDEO_CONTENT_TYPE) return nextVideoStage(snapshot);
  const { project, character, product, script, content } = snapshot;
  if (content?.mode === "quick") return quickStage(snapshot, content);
  if (!project.brief) {
    return {
      ...stepOf("brief"),
      guidance:
        "Find out what they are selling, who buys it, where the ad will run, and the tone. Take what they already said, ask for the rest one question at a time with a default, then call save_brief. If they want a Quick Ad (two lines, one frame, one talking clip), call start_quick_ad with projectId and the two lines instead.",
    };
  }
  const reference = referenceStage(snapshot, stepOf);
  if (reference || !character) return reference ?? { ...stepOf("character"), guidance: "" };
  if (!product) {
    const library = snapshot.libraryProducts.slice(0, 3);
    return {
      ...stepOf("product"),
      guidance: [
        library.length ? `The Library has ${library.map((entry) => `${entry.name} (productId ${entry.id})`).join("; ")}; offer to reuse it with save_product (productId, projectId, its fields unchanged).` : "",
        "Ask for the product name, the link, and the exact claims they are allowed to make, then save_product with projectId. Product photos are uploaded in the workspace.",
        `No photo? Ask what it looks like (color, material, shape, cap or lid), save it as the card's appearance with save_product, then call generate_product_images with projectId and productId (count 2). The user approves one on the product card in the workspace, which adds it to the card's images.`,
      ]
        .filter(Boolean)
        .join("\n"),
    };
  }
  if (!script) {
    return {
      ...stepOf("script"),
      guidance: "Draft the script (see Writing scripts), show it as a short beat list, and save it with save_script once the user agrees or asks you to go ahead.",
    };
  }
  if (!content || content.scriptId !== script.id) {
    return { ...stepOf("shots"), guidance: `Create the Ad from the script: plan_shots with projectId ${project.id} and scriptId ${script.id}.` };
  }
  if (content.scriptVersion !== script.version) {
    return { ...stepOf("shots"), guidance: `The script is at version ${script.version} but the Ad uses ${content.scriptVersion}: call plan_shots with contentId ${content.id} to bring it up to date.` };
  }
  // The component build: a clip per beat, voice-overs, then the export.
  const component = (): Stage => {
    const beat = beatStage(snapshot, content, script, character.item, stepOf);
    if (beat) return beat;
    if (snapshot.completedExports === 0) {
      return { ...stepOf("assemble"), guidance: `Every beat has an approved clip${content.shots.some((shot) => shot.voice.state === "approved") ? " and the voice-overs are approved" : ""}. Offer to assemble: assemble_ad with contentId ${content.id} (captions on by default).` };
    }
    return { ...stepOf("next"), guidance: "Offer another ad in this project, or a new project with the same character." };
  };
  // The recording with cutaways, when it was chosen or is offered beside the component build.
  return recordingStage(snapshot, content, script, stepOf, component) ?? component();
}

/** The character's hosted voice for the state block: its name and provider, or that none is set. */
function hostedVoice(item: CharacterItem): string {
  const voice = item.bible.references.providerVoice;
  return voice ? `${voice.label} (Fish Audio)` : "none set";
}

/** The snapshot as compact text for the system prompt, ids included so tools can be called. */
export function renderSnapshot(snapshot: ProjectSnapshot): string {
  const { project, character, product, script, content } = snapshot;
  const lines = [`Project "${project.name}" (projectId ${project.id}).`];
  lines.push(
    project.brief
      ? `Brief: ${snapshot.contentType === VIDEO_CONTENT_TYPE ? "about" : "selling"} ${short(project.brief.productSummary)}; audience ${short(project.brief.audience)}; platforms ${project.brief.platforms.join(", ")}; tone ${short(project.brief.tone)}.`
      : "Brief: not saved yet.",
  );
  if (character) {
    const { item, link } = character;
    const { faceAssetId, bodyAssetId } = item.bible.references;
    const locked = (id: string, photo: boolean) => `locked ${photo ? "from an uploaded photo" : "(generated)"} (${id})`;
    const { uploads } = snapshot;
    lines.push(
      `Character: ${item.bible.name} (characterId ${item.id}, revision ${item.revision}, bible v${item.bible.version}). Face ${faceAssetId ? locked(faceAssetId, uploads.face) : "not locked"}. Body ${bodyAssetId ? locked(bodyAssetId, uploads.body) : "not locked"}. Wardrobe for this project: ${link.wardrobe ?? "not chosen"}. Reference sheet: ${link.sheetAssetId ? `approved${uploads.sheet ? ", uploaded by the user" : ""} (${link.sheetAssetId})` : "not approved"}.`,
      `visualCore: ${item.bible.visualCore}`,
      `Voice: ${short(item.bible.voice.style)}. Hosted voice: ${hostedVoice(item)}. Boundaries: ${item.bible.boundaries.join("; ") || "none listed"}.`,
    );
  } else {
    lines.push("Character: none linked to this project yet.");
  }
  if (product) {
    lines.push(
      `Product: ${product.name} (productId ${product.id}, revision ${product.revision}). Allowed claims: ${product.allowedClaims.length ? product.allowedClaims.map((claim) => `"${claim}"`).join(", ") : "none saved"}. Photos: ${product.imageAssetIds.length}. Link: ${product.link ?? "none"}.`,
    );
  } else {
    lines.push("Product: none linked to this project yet.");
  }
  if (snapshot.sets.length) {
    lines.push(`Sets: ${snapshot.sets.map((set) => `${set.name} (setId ${set.id}, ${set.imageAssetIds.length} photo${set.imageAssetIds.length === 1 ? "" : "s"})`).join("; ")}. A beat whose setting names a set uses its photo.`);
  }
  if (snapshot.contentType === VIDEO_CONTENT_TYPE) {
    lines.push(...videoStateLines(snapshot));
  } else if (script) {
    lines.push(`Script: "${script.title}" (scriptId ${script.id}, version ${script.version}), ${script.beats.length} beats:`);
    for (const beat of script.beats) {
      const spoken = beat.spokenLine ? ` ${beat.type === "talking" ? "says" : "voice-over"} "${beat.spokenLine}"` : " (silent)";
      const onScreen = beat.onScreenText ? ` | on screen "${beat.onScreenText}"` : "";
      lines.push(`  ${beat.index}. ${beat.type}/${beat.purpose}${spoken}${onScreen} | ${short(beat.visual, 100)}`);
    }
  } else {
    lines.push("Script: none yet.");
  }
  if (content && snapshot.contentType !== VIDEO_CONTENT_TYPE) {
    const shots = content.shots.map((shot) => {
      const describe = (slot: typeof shot.still) => (slot.state === "approved" ? "approved" : slot.state === "open" ? `${slot.candidateIds.length} candidates` : "empty");
      const beat = script?.beats[shot.beatIndex - 1];
      const voice = beat && beat.type !== "talking" && beat.spokenLine ? `, voice-over ${describe(shot.voice)}` : "";
      return `beat ${shot.beatIndex} still ${describe(shot.still)}, clip ${describe(shot.clip)}${voice}`;
    });
    lines.push(`${content.mode === "quick" ? "Quick Ad" : "Ad"}: "${content.title}" (contentId ${content.id}, script v${content.scriptVersion}): ${shots.join("; ")}.`);
    const voice = oneVoiceStateLine(snapshot, content);
    if (voice) lines.push(voice);
    const recording = recordingStateLine(snapshot, content);
    if (recording) lines.push(recording);
  }
  const preferred = Object.entries(snapshot.preferences.recipes);
  if (preferred.length) {
    lines.push(`Recipe preferences for this project: ${preferred.map(([capability, recipeId]) => `${capability} uses ${recipeId}`).join("; ")}. Proposals of those capabilities use them unless a recipeId is passed.`);
  }
  if (snapshot.runningJobs.length) lines.push(`Generating now: ${snapshot.runningJobs.length} job(s).`);
  return lines.join("\n");
}
