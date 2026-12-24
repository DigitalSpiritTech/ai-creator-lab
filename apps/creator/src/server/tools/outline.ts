/**
 * A series outline and its episodes (A49): the episodes a project's document piece outlines (the
 * Microdrama series, through its piece type's `outline`), each with the script linked to it. One
 * place holds the rules every save and restore of the outline and every `plan_shots` of an episode
 * follow:
 * - a linked script is a script of the project, linked to one episode only;
 * - an episode planned from a script keeps that link: a script planned as episode 3 links only to
 *   episode 3, and episode 3, once planned, links only to the script it was planned from;
 * - the outline's title is the episode's title: a planned episode is renamed when its outlined title
 *   changes (on a save or a restore), and `plan_shots` titles a new outlined episode from it.
 * @packageDocumentation
 */
import { z } from "zod";
import { IdSchema } from "@creator-lab/core/domain/common";
import { type ContentPiece, renameContent } from "@creator-lab/core/domain/content";
import { fail } from "@creator-lab/core/domain/failure";
import type { PieceBody } from "@creator-lab/core/domain/piece";
import type { OutlineEntry, PluginRegistry } from "@creator-lab/core/registry";
import { serverPlugins } from "@/plugins/server";
import type { Store } from "@/server/store";

type Registry = Pick<PluginRegistry, "pieceType">;

/** The episodes a body of this piece type outlines, or undefined when the type keeps no outline. */
export function outlineOf(type: string, body: PieceBody, registry: Registry = serverPlugins): OutlineEntry[] | undefined {
  return registry.pieceType(type)?.outline?.(body);
}

/** The project's outline: the episodes its document piece outlines (empty without one). */
export function projectOutline(store: Store, projectId: string, registry: Registry = serverPlugins): OutlineEntry[] {
  for (const piece of store.pieces.listByProject(projectId)) {
    const outline = outlineOf(piece.type, piece.body, registry);
    if (outline) return outline;
  }
  return [];
}

function episodes(store: Store, projectId: string): ContentPiece[] {
  return store.content.listByProject(projectId).filter((content) => content.type === "episode" && content.episode);
}

/**
 * Refuses an outline whose links the project cannot keep, in plain words: a script that is not the
 * project's, a script linked to two episodes, a script planned as another episode, an episode
 * planned from another script, or (A53) a planned episode the outline had (`previous`, the outline
 * saved now) and drops. A planned episode never outlined is not dropped by leaving it out.
 */
export function checkOutline(store: Store, projectId: string, outline: readonly OutlineEntry[], previous: readonly OutlineEntry[] = []): void {
  const planned = episodes(store, projectId);
  const titleOf = (scriptId: string) => store.scripts.get(scriptId)?.title;
  // A planned episode stays in the outline (A53): dropped, its number could come back under another title.
  for (const content of planned) {
    const n = content.episode!.number;
    if (previous.some((entry) => entry.number === n) && !outline.some((entry) => entry.number === n)) {
      fail("invalid", `Episode ${n}, "${content.title}", is planned (its shots are made), so it stays in the outline. Save the outline with episode ${n} in it.`);
    }
  }
  const byScript = new Map<string, number[]>();
  for (const entry of outline) {
    if (!entry.scriptId) continue;
    const script = store.scripts.get(entry.scriptId);
    if (!script || script.projectId !== projectId) {
      fail("invalid", `Episode ${entry.number}'s script (${entry.scriptId}) is not a script of this series. Save the episode's script first (save_script), then link it with its scriptId.`);
    }
    byScript.set(entry.scriptId, [...(byScript.get(entry.scriptId) ?? []), entry.number]);
    const asPlanned = planned.find((content) => content.scriptId === entry.scriptId);
    if (asPlanned && asPlanned.episode!.number !== entry.number) {
      fail("invalid", `"${script.title}" is already planned as episode ${asPlanned.episode!.number}, so it cannot be episode ${entry.number}'s script. Link it to episode ${asPlanned.episode!.number}, or write episode ${entry.number} its own script.`);
    }
    const atNumber = planned.find((content) => content.episode!.number === entry.number);
    if (atNumber && atNumber.scriptId !== entry.scriptId) {
      fail("invalid", `Episode ${entry.number}'s shots are planned from "${titleOf(atNumber.scriptId) ?? atNumber.title}", so its script is that one. Link that script to episode ${entry.number}, or leave episode ${entry.number}'s script as it is.`);
    }
  }
  for (const [scriptId, numbers] of byScript) {
    if (numbers.length > 1) fail("invalid", `"${titleOf(scriptId)}" is linked to episodes ${numbers.join(" and ")}; each episode has its own script. Link it to one of them.`);
  }
}

/** Renames each planned episode whose outlined title differs; returns the renamed pieces' ids. */
export function syncEpisodeTitles(store: Store, projectId: string, outline: readonly OutlineEntry[], now: number): string[] {
  const renamed: string[] = [];
  for (const content of episodes(store, projectId)) {
    const entry = outline.find((candidate) => candidate.number === content.episode!.number);
    if (!entry || entry.title === content.title) continue;
    store.content.update(renameContent(content, entry.title, now));
    renamed.push(content.id);
  }
  return renamed;
}

/**
 * What `plan_shots` takes from the outline for a new episode planned from `scriptId`: its number
 * (the link's, or the one asked for) and its title (the outline's when the number is outlined).
 * Refuses a number or a title that disagrees with the outline, naming the fix. `defaultNumber`
 * gives the next free number when neither the link nor the request names one.
 */
export function plannedEpisode(
  store: Store,
  projectId: string,
  scriptId: string,
  requested: { number?: number; title?: string },
  defaultNumber: (skip: ReadonlySet<number>) => number,
): { number: number; title?: string } {
  const outline = projectOutline(store, projectId);
  const linked = outline.find((entry) => entry.scriptId === scriptId);
  if (linked && requested.number !== undefined && requested.number !== linked.number) {
    fail("invalid", `This script is linked to episode ${linked.number} in the outline. Leave episodeNumber out to plan it as episode ${linked.number}, or link it to episode ${requested.number} first (microdrama_link_script).`);
  }
  // Numbers whose outline entry is linked to another script are kept for that script.
  const reserved = new Set(outline.filter((entry) => entry.scriptId && entry.scriptId !== scriptId).map((entry) => entry.number));
  const number = linked?.number ?? requested.number ?? defaultNumber(reserved);
  const entry = outline.find((candidate) => candidate.number === number);
  if (entry?.scriptId && entry.scriptId !== scriptId) {
    const other = store.scripts.get(entry.scriptId)?.title ?? entry.scriptId;
    fail("invalid", `Episode ${number} is linked to another script ("${other}") in the outline. Plan that script, or link this one to episode ${number} first (microdrama_link_script).`);
  }
  if (entry && requested.title !== undefined && requested.title.trim() !== entry.title) {
    fail("invalid", `Episode ${number} is titled "${entry.title}" in the outline, and an episode has one title. Leave title out, or rename the episode in the outline (microdrama_save_series); its planned episode follows.`);
  }
  return { number, ...(entry ? { title: entry.title } : {}) };
}

/** One outlined episode with its script and planned piece (`get_project_state.outline`). */
export const OutlineEpisodeViewSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  /** The script linked to it, else the script its planned piece was made from, else null. */
  scriptId: IdSchema.nullable(),
  /** That script's current version, or null. */
  scriptVersion: z.number().int().positive().nullable(),
  /** The planned episode, or null before its shots are planned. */
  contentId: IdSchema.nullable(),
});

/** One script of a series with the episode it is for (`get_project_state.scriptEpisodes`). */
export const ScriptEpisodeViewSchema = z.object({
  scriptId: IdSchema,
  title: z.string(),
  version: z.number().int().positive(),
  /** The episode it is linked to in the outline or planned as, or null. */
  episodeNumber: z.number().int().positive().nullable(),
  /** The episode planned from it, or null while its shots are not planned. */
  contentId: IdSchema.nullable(),
});

/** Each outlined episode with its script and planned piece, and each script with its episode. */
export function outlineViews(store: Store, projectId: string): { outline: z.infer<typeof OutlineEpisodeViewSchema>[]; scriptEpisodes: z.infer<typeof ScriptEpisodeViewSchema>[] } {
  const outline = projectOutline(store, projectId);
  const planned = episodes(store, projectId);
  const scripts = store.scripts.listByProject(projectId);
  return {
    outline: outline.map((entry) => {
      const piece = planned.find((content) => content.episode!.number === entry.number);
      const scriptId = entry.scriptId ?? piece?.scriptId ?? null;
      return {
        number: entry.number,
        title: entry.title,
        scriptId,
        scriptVersion: scriptId ? (scripts.find((script) => script.id === scriptId)?.version ?? null) : null,
        contentId: piece?.id ?? null,
      };
    }),
    scriptEpisodes: scripts.map((script) => {
      const piece = planned.find((content) => content.scriptId === script.id);
      const linked = outline.find((entry) => entry.scriptId === script.id);
      return {
        scriptId: script.id,
        title: script.title,
        version: script.version,
        episodeNumber: piece?.episode?.number ?? linked?.number ?? null,
        contentId: piece?.id ?? null,
      };
    }),
  };
}
