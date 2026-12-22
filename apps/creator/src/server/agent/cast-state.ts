/**
 * Project facts a plugin assistant's stage cannot read from its view (`AssistantView`), added to the
 * state block for a content type made of core content pieces (the Microdrama episode). The view
 * carries the cast, each episode with its script, each talking beat's voice and read, and each
 * episode's length (A49, A51), and the Microdrama stage writes those lines itself. What it does not
 * carry, and these lines say:
 * - the Library characters not linked yet, with their ids (so a character the user names is linked
 *   by its real id, never a made-up one);
 * - the saved scripts not planned yet, with the outlined episode each is linked to (or none), and
 *   the scripts ahead of their planned piece;
 * - the finished exports.
 * The Microdrama stage (`@creator-lab/content-microdrama/assistant`) refers to these lines by their names.
 * @packageDocumentation
 */
import type { ContentPiece } from "@creator-lab/core/domain/content";
import type { Store } from "@/server/store";
import { castMembers } from "@/server/tools/cast";
import { outlineViews } from "@/server/tools/outline";
import { episodeViews } from "@/server/tools/project";

function short(value: string, max = 120): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/**
 * The facts lines for a series (or any content type made of core content pieces): the Library
 * characters not linked, the scripts, and the exports.
 */
export function coreContentLines(store: Store, projectId: string, pieceType: string): string[] {
  const lines: string[] = [];
  const linked = new Set(castMembers(store, projectId).map(({ item }) => item.id));
  // The project's owner's characters only (A53, A36): another owner's Library is not this one's to offer.
  const owner = store.projects.getRequired(projectId).ownerId;
  const library = store.library.list({ kind: "character", includeArchived: false }).filter((item) => !linked.has(item.id) && item.ownerId === owner);
  lines.push(
    library.length
      ? `Library characters not linked to this project: ${library
          .slice(0, 12)
          .map((item) => `${item.kind === "character" ? item.bible.name : item.id} (characterId ${item.id})`)
          .join(", ")}. Link one (link_library_item) only when the user asks for that character.`
      : "Library characters not linked to this project: none.",
  );
  const contents: ContentPiece[] = store.content.listByProject(projectId).filter((content) => content.type === pieceType);
  const series = pieceType === "episode";
  const episodeOf = new Map(series ? outlineViews(store, projectId).scriptEpisodes.map((entry) => [entry.scriptId, entry.episodeNumber]) : []);
  const scriptLines: string[] = [];
  for (const script of store.scripts.listByProject(projectId)) {
    const piece = contents.find((content) => content.scriptId === script.id);
    const seconds = Math.round(script.beats.reduce((sum, beat) => sum + beat.durationSeconds, 0) * 100) / 100;
    const about = `"${short(script.title, 80)}" (scriptId ${script.id}, version ${script.version}, ${script.beats.length} beats, ${seconds} s)`;
    if (!piece) {
      const number = episodeOf.get(script.id);
      scriptLines.push(
        !series
          ? `  ${about} is saved and not planned yet: plan_shots with projectId ${projectId} and scriptId ${script.id}.`
          : number
            ? `  ${about} is linked to episode ${number} in the outline and not planned yet: plan_shots with projectId ${projectId} and scriptId ${script.id} (episodeNumber and title left out; the outline numbers and titles it).`
            : `  ${about} is saved, not linked to an outlined episode, and not planned yet: link it first (${LINK_TOOL} with projectId ${projectId}, the episode's number, and scriptId ${script.id}), then plan_shots with projectId ${projectId} and scriptId ${script.id}.`,
      );
    } else if (piece.scriptVersion !== script.version) {
      scriptLines.push(`  "${short(script.title, 80)}" (scriptId ${script.id}) is at version ${script.version}; ${piece.episode ? `episode ${piece.episode.number}` : "its piece"} (contentId ${piece.id}) uses version ${piece.scriptVersion}: plan_shots with projectId ${projectId}, scriptId ${script.id}, and contentId ${piece.id} brings it up to date.`);
    }
  }
  if (scriptLines.length) lines.push("Scripts:", ...scriptLines);
  const exported = episodeViews(store, contents).filter((episode) => episode.exportAssetId);
  lines.push(exported.length ? `Exports: ${exported.map((episode) => `episode ${episode.number} exported (${episode.exportAssetId})`).join("; ")}.` : "Exports: none yet.");
  return lines;
}

/** The Microdrama plugin's tool that links a script to its outlined episode (A49). */
const LINK_TOOL = "microdrama_link_script";
