/**
 * The series document: what a Microdrama series is about and how its episodes run. It is the body of
 * the project's one plugin piece of type `series`, so every save is a version in the document
 * history (`list_document_versions` and `restore_document_version`, kind `piece`, the series
 * piece's id as the subject), like the brief, a bible, and a script.
 *
 * - `logline`: the series in one sentence.
 * - `premise`: the situation, the stakes, and how a season runs.
 * - `cast`: each character's role, by Library character id (each linked to the project).
 * - `episodes`: the outline, in episode order: number, title, the hook (the first seconds), the
 *   cliffhanger (the last beat), an optional synopsis, and the script written for it (`scriptId`,
 *   linked with `microdrama_link_script`). An episode's number here is the number its content piece
 *   takes when its shots are planned (`plan_shots` reads the link, or takes `episodeNumber`), and its
 *   title here is its piece's title (the app keeps the two the same).
 *
 * Pure: the tools in `./server` check the cast against the project's links.
 * @packageDocumentation
 */
import { z } from "zod";
import { IdSchema, optionalText, text } from "@creator-lab/core/domain/common";
import { MAX_EPISODES } from "@creator-lab/core/domain/content";
import { fail } from "@creator-lab/core/domain/failure";

/** The most characters a series casts (a small cast). */
export const MAX_CAST = 8;

/** One character's role in the series. */
export const SeriesRoleSchema = z
  .object({
    characterId: IdSchema,
    /** Who the character is in the story: "Avery, who finds the key; lives in 4B". */
    role: text(300),
  })
  .strict();
export type SeriesRole = z.infer<typeof SeriesRoleSchema>;

/** One episode in the outline. */
export const SeriesEpisodeSchema = z
  .object({
    number: z.number().int().min(1).max(MAX_EPISODES),
    title: text(120),
    /** What grabs the viewer in the first three seconds. */
    hook: text(300),
    /** How the episode ends on an open question. */
    cliffhanger: text(300),
    synopsis: optionalText(1000),
    /** The episode's script (a script of this project), once linked; absent before. */
    scriptId: IdSchema.optional(),
  })
  .strict();
export type SeriesEpisode = z.infer<typeof SeriesEpisodeSchema>;
export type SeriesEpisodeInput = z.input<typeof SeriesEpisodeSchema>;

const seriesFields = {
  logline: text(300),
  premise: text(2000),
  cast: z.array(SeriesRoleSchema).max(MAX_CAST).default([]),
  episodes: z.array(SeriesEpisodeSchema).max(MAX_EPISODES).default([]),
};

function checkSeries(series: { cast: SeriesRole[]; episodes: SeriesEpisode[] }, context: z.RefinementCtx): void {
  if (new Set(series.cast.map((role) => role.characterId)).size !== series.cast.length) {
    context.addIssue({ code: "custom", message: "Give each character one role in the cast.", path: ["cast"] });
  }
  if (new Set(series.episodes.map((episode) => episode.number)).size !== series.episodes.length) {
    context.addIssue({ code: "custom", message: "Each episode number appears once in the outline.", path: ["episodes"] });
  }
}

/** The series document as stored: the outline sorted by episode number. */
export const SeriesSchema = z
  .object(seriesFields)
  .strict()
  .superRefine(checkSeries)
  .refine((series) => series.episodes.every((episode, index) => index === 0 || series.episodes[index - 1].number < episode.number), "The outline lists episodes in order.");
export type Series = z.infer<typeof SeriesSchema>;

/** The series document as a tool takes it: the outline in any order (it is sorted on save). */
export const SeriesInputSchema = z.object(seriesFields).strict().superRefine(checkSeries);
export type SeriesInput = z.input<typeof SeriesInputSchema>;

/** A series as saved: checked, with its outline in episode order. */
export function normalizeSeries(input: SeriesInput): Series {
  const parsed = SeriesInputSchema.parse(input);
  return SeriesSchema.parse({ ...parsed, episodes: [...parsed.episodes].sort((a, b) => a.number - b.number) });
}

/** The number the next episode takes: one more than the highest in the outline or already planned. */
export function nextEpisodeNumber(series: Series, planned: readonly number[] = []): number {
  return Math.max(0, ...series.episodes.map((episode) => episode.number), ...planned) + 1;
}

/**
 * Adds one episode to the outline: at `number`, or (left out) the next number after every episode
 * outlined or planned. A number already in the outline is refused, naming that episode.
 */
export function addEpisode(series: Series, episode: Omit<SeriesEpisodeInput, "number"> & { number?: number }, planned: readonly number[] = []): { series: Series; episode: SeriesEpisode } {
  const number = episode.number ?? nextEpisodeNumber(series, planned);
  if (number > MAX_EPISODES) fail("invalid", `A series has at most ${MAX_EPISODES} episodes.`);
  const existing = series.episodes.find((entry) => entry.number === number);
  if (existing) {
    fail("invalid", `Episode ${number} is already in the outline ("${existing.title}"). Change it with microdrama_save_series, or leave number out to add episode ${nextEpisodeNumber(series, planned)}.`);
  }
  const added = SeriesEpisodeSchema.parse({ ...episode, number });
  return { series: normalizeSeries({ ...series, episodes: [...series.episodes, added] }), episode: added };
}

/** The character ids the cast names. */
export function castIds(series: Pick<Series, "cast">): string[] {
  return series.cast.map((role) => role.characterId);
}

/** What the link rules read besides the outline: the scripts' titles and the planned episodes' numbers. */
export interface LinkFacts {
  titleOf?: (scriptId: string) => string | undefined;
  planned?: readonly number[];
}

/**
 * Refuses tying an outlined, unplanned episode that already links one script to another (A53),
 * naming the episode and the script it is linked to. A planned episode's link is checked by the app
 * against its planned shots instead.
 */
function refuseRelink(episode: SeriesEpisode, scriptId: string, facts: LinkFacts): void {
  if (!episode.scriptId || episode.scriptId === scriptId || facts.planned?.includes(episode.number)) return;
  const title = facts.titleOf?.(episode.scriptId);
  const linked = title ? `"${title}" (scriptId ${episode.scriptId})` : `the script ${episode.scriptId}`;
  fail(
    "invalid",
    `Episode ${episode.number} is already linked to ${linked}. Untie it first (microdrama_link_script with episodeNumber ${episode.number} and scriptId null), or link the other script to another episode.`,
  );
}

/**
 * A new outline keeping each episode's script link: an episode saved without `scriptId` keeps the
 * script the same number was linked to before (a whole-document save never drops a link by leaving
 * it out; `linkScript` with null clears one). An unplanned episode saved with another script than
 * the one it links is refused (A53): untie it first.
 */
export function keepScriptLinks(next: Series, previous: Series | undefined, facts: LinkFacts = {}): Series {
  if (!previous) return next;
  return {
    ...next,
    episodes: next.episodes.map((episode) => {
      const before = previous.episodes.find((entry) => entry.number === episode.number);
      if (episode.scriptId) {
        if (before) refuseRelink(before, episode.scriptId, facts);
        return episode;
      }
      return before?.scriptId ? { ...episode, scriptId: before.scriptId } : episode;
    }),
  };
}

/**
 * Links (or with null unlinks) an outlined episode's script; an episode not in the outline is
 * refused, and so is an unplanned episode that already links another script (A53: untie it first).
 */
export function linkScript(series: Series, number: number, scriptId: string | null, facts: LinkFacts = {}): Series {
  const episode = series.episodes.find((entry) => entry.number === number);
  if (!episode) fail("invalid", `Episode ${number} is not in the outline. Add it first (microdrama_add_episode), then link its script.`);
  if (scriptId) refuseRelink(episode, scriptId, facts);
  return {
    ...series,
    episodes: series.episodes.map((entry) => {
      if (entry.number !== number) return entry;
      const rest: SeriesEpisode = { ...entry };
      delete rest.scriptId;
      return scriptId ? { ...rest, scriptId } : rest;
    }),
  };
}

/** The outline as the app reads it: each episode's number, title, and linked script. */
export function seriesOutline(series: Pick<Series, "episodes">): { number: number; title: string; scriptId?: string }[] {
  return series.episodes.map((episode) => ({ number: episode.number, title: episode.title, ...(episode.scriptId ? { scriptId: episode.scriptId } : {}) }));
}
