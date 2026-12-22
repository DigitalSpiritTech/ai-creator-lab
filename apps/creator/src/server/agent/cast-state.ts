/**
 * Project facts a plugin assistant's stage cannot read from its view, added to the state block for
 * a content type made of core content pieces (beats with casts, scripts, exports: the Microdrama
 * episode). Each linked character as the cast (face, body, wardrobe, sheet, voice, the candidates
 * waiting, and the next step with its tool call); the Library characters not linked yet, with their
 * ids (so a character the user names is linked by its real id, never a made-up one); the saved
 * scripts not planned yet, or ahead of their piece; and the finished exports. The Microdrama stage
 * (`@creator-lab/content-microdrama/assistant`) refers to these lines by their names.
 * @packageDocumentation
 */
import type { ContentPiece } from "@creator-lab/core/domain/content";
import type { CharacterItem } from "@creator-lab/core/domain/library";
import type { AssistantBeatVoice } from "@creator-lab/core/registry";
import { FACE_LOCK } from "@creator-lab/recipes/prompts";
import type { Store } from "@/server/store";
import type { ToolContext } from "@/server/tools";
import { type WouldRead, beatVoiceViews } from "@/server/tools/beat-read";
import { castView, episodeViews } from "@/server/tools/project";
import { wouldReadIn } from "@/server/tools/voice";

function short(value: string, max = 120): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** Active generated candidates of this project waiting for a character's face, body, or sheet. */
function characterCandidates(store: Store, projectId: string): Map<string, { face: string[]; body: string[]; sheet: string[] }> {
  const targets = new Map(store.jobs.listByProject(projectId).map((job) => [job.id, job.request.target]));
  const out = new Map<string, { face: string[]; body: string[]; sheet: string[] }>();
  for (const asset of store.assets.list({ projectId, state: "active", limit: 500 })) {
    if (asset.provenance.source !== "generated") continue;
    const target = targets.get(asset.provenance.jobId);
    if (!target || !("characterId" in target)) continue;
    const entry = out.get(target.characterId) ?? { face: [], body: [], sheet: [] };
    if (target.kind === "character_reference") entry[target.slot].push(asset.id);
    if (target.kind === "reference_sheet") entry.sheet.push(asset.id);
    out.set(target.characterId, entry);
  }
  return out;
}

/** The running jobs' targets for a character (face, body, sheet). */
function runningFor(store: Store, projectId: string, characterId: string): Set<string> {
  const kinds = new Set<string>();
  for (const job of store.jobs.listByProject(projectId)) {
    if (job.status === "completed" || job.status === "failed") continue;
    const target = job.request.target;
    if (target.kind === "character_reference" && target.characterId === characterId) kinds.add(target.slot);
    if (target.kind === "reference_sheet" && target.characterId === characterId) kinds.add("sheet");
  }
  return kinds;
}

/** One cast member's line: what is locked, approved, and set, and the next step with its tool call. */
function memberLine(store: Store, projectId: string, member: ReturnType<typeof castView>[number], candidates: { face: string[]; body: string[]; sheet: string[] }, wouldRead?: WouldRead): string {
  const item = store.library.get(member.characterId) as CharacterItem | undefined;
  const name = member.name;
  const id = member.characterId;
  const running = runningFor(store, projectId, id);
  const voice = member.voice.hosted ? `hosted voice ${member.voice.hosted.label} (Fish Audio)` : member.voice.sampleAssetId ? "no hosted voice; a voice sample is set" : "no hosted voice";
  const facts = [
    `face ${member.faceAssetId ? `locked (${member.faceAssetId})` : "not locked"}`,
    `body ${member.bodyAssetId ? `locked (${member.bodyAssetId})` : "not locked"}`,
    `wardrobe for this series ${member.wardrobe ? `"${member.wardrobe}"` : "not chosen"}`,
    `reference sheet ${member.sheet.assetId ? `approved (${member.sheet.assetId})` : "not approved"}`,
    voice,
  ];
  const pick = (what: string, ids: string[], then: string) => `${ids.length} ${what} candidate${ids.length === 1 ? " is" : "s are"} waiting for the user: ${ids.join(", ")}; when they pick one, ${then} (only the one they chose).`;
  let next: string;
  if (member.archived) next = `${name} is archived in the Library: ask the user whether to restore ${name} (archive_library_item with restore true).`;
  else if (!member.faceAssetId) {
    next = candidates.face.length
      ? pick("face", candidates.face, `select_reference with characterId ${id}, slot face, and that assetId`)
      : running.has("face")
        ? "face candidates are generating."
        : `lock the face: generate_face_candidates with projectId ${projectId} and characterId ${id} (${FACE_LOCK.count} candidates), or the user uploads a face photo on the Assets tab.`;
  } else if (!member.bodyAssetId) {
    next = candidates.body.length
      ? pick("body", candidates.body, `select_reference with characterId ${id}, slot body, and that assetId`)
      : running.has("body")
        ? "body candidates are generating."
        : `the body reference: generate_body_reference with projectId ${projectId} and characterId ${id}.`;
  } else if (!member.sheet.assetId) {
    const outfits = item?.bible.wardrobeDefaults ?? [];
    next = !member.wardrobe
      ? `choose ${name}'s outfit for the series (${outfits.length ? `from the bible: ${outfits.map((outfit) => `"${outfit}"`).join(", ")}, ` : ""}or the user's words), then generate_reference_sheet with projectId ${projectId}, characterId ${id}, and that wardrobe.`
      : candidates.sheet.length
        ? pick("reference sheet", candidates.sheet, `approve with kind sheet, projectId ${projectId}, characterId ${id}, and that assetId`)
        : running.has("sheet")
          ? "reference sheets are generating."
          : `the reference sheet: generate_reference_sheet with projectId ${projectId} and characterId ${id}.`;
  } else if (!member.voice.hosted) {
    next = `ask which hosted voice ${name} speaks in, with a default: set_character_voice with characterId ${id} (a stock voice from its description, or a Fish Audio id the user gives).`;
  } else if (wouldRead?.source === "unavailable") {
    // The same judgement as the beats' voices (A51): a hosted voice nothing here can read, no sample.
    next = wouldRead.note ?? `${name}'s hosted voice cannot be read here and there is no voice sample to clone.`;
  } else next = "ready.";
  return `  ${name} (characterId ${id}): ${facts.join("; ")}. Next: ${next}`;
}

/**
 * The facts lines for a series (or any content type made of core content pieces). Empty when the
 * project has none of them to say.
 */
export function coreContentLines(store: Store, projectId: string, pieceType: string, castVoices?: Record<string, WouldRead>): string[] {
  const lines: string[] = [];
  const cast = castView(store, projectId);
  const candidates = characterCandidates(store, projectId);
  if (cast.length) {
    lines.push("Cast (each linked character, what it has, and its next step):");
    for (const member of cast) lines.push(memberLine(store, projectId, member, candidates.get(member.characterId) ?? { face: [], body: [], sheet: [] }, castVoices?.[member.characterId]));
  } else lines.push("Cast: no character is linked to this project yet.");
  const linked = new Set(cast.map((member) => member.characterId));
  const library = store.library.list({ kind: "character", includeArchived: false }).filter((item) => !linked.has(item.id));
  lines.push(
    library.length
      ? `Library characters not linked to this project: ${library
          .slice(0, 12)
          .map((item) => `${item.kind === "character" ? item.bible.name : item.id} (characterId ${item.id})`)
          .join(", ")}. Link one (link_library_item) only when the user asks for that character.`
      : "Library characters not linked to this project: none.",
  );
  const contents: ContentPiece[] = store.content.listByProject(projectId).filter((content) => content.type === pieceType);
  const scripts = store.scripts.listByProject(projectId);
  const scriptLines: string[] = [];
  for (const script of scripts) {
    const piece = contents.find((content) => content.scriptId === script.id);
    const seconds = Math.round(script.beats.reduce((sum, beat) => sum + beat.durationSeconds, 0) * 100) / 100;
    if (!piece) scriptLines.push(`  "${short(script.title, 80)}" (scriptId ${script.id}, version ${script.version}, ${script.beats.length} beats, ${seconds} s) is saved and not planned yet: plan_shots with projectId ${projectId}, scriptId ${script.id}, and its episodeNumber.`);
    else if (piece.scriptVersion !== script.version) {
      scriptLines.push(`  "${short(script.title, 80)}" (scriptId ${script.id}) is at version ${script.version}; ${piece.episode ? `episode ${piece.episode.number}` : "its piece"} (contentId ${piece.id}) uses version ${piece.scriptVersion}: plan_shots with projectId ${projectId}, scriptId ${script.id}, and contentId ${piece.id} brings it up to date.`);
    }
  }
  if (scriptLines.length) lines.push("Scripts:", ...scriptLines);
  const exported = episodeViews(store, contents).filter((episode) => episode.exportAssetId);
  lines.push(exported.length ? `Exports: ${exported.map((episode) => `episode ${episode.number} exported (${episode.exportAssetId})`).join("; ")}.` : "Exports: none yet.");
  return lines;
}

/**
 * Each episode's talking beats' voices by content id, as `get_project_state` shows them
 * (`summaries[].beatVoices`, A48: the voice a read would be made in now, the read and whether it
 * still matches the beat, and the clip), with the approved read's length added, for the Microdrama
 * stage to pick a talking beat's next step and say why. Empty for a content type of other pieces.
 */
export async function episodeBeatVoices(context: ToolContext, projectId: string, pieceType: string): Promise<Record<string, AssistantBeatVoice[]>> {
  const { store } = context;
  if (pieceType !== "episode") return {};
  const voices = new Map<string, WouldRead>();
  const out: Record<string, AssistantBeatVoice[]> = {};
  for (const content of store.content.listByProject(projectId).filter((piece) => piece.type === pieceType)) {
    const script = store.scripts.get(content.scriptId, content.scriptVersion);
    const views = await beatVoiceViews(store, content, script, async (character) => {
      const known = voices.get(character.id) ?? (await wouldReadIn(context, projectId, character));
      voices.set(character.id, known);
      return known;
    });
    out[content.id] = views.map((view) => ({
      ...view,
      readSeconds: view.read.assetId ? (store.assets.get(view.read.assetId)?.audio?.durationSeconds ?? null) : null,
    }));
  }
  return out;
}
