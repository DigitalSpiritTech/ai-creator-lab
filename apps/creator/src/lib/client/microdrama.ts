/**
 * Pure helpers for the Microdrama panels (D25) in the browser: the series document as a form draft
 * and back, the episode list (the outline merged with the planned episodes), the cast a beat can
 * name, the rules a beat's cast must meet before a save (said in plain words where they bite), and
 * where a server refusal belongs (a beat, or a field of the series form).
 *
 * Nothing here calls the server; the panels do, through the plugin tools and the roster.
 * @packageDocumentation
 */
import { type Series, SeriesSchema } from "@creator-lab/content-microdrama/series";
import { MAX_IN_FRAME } from "@creator-lab/core/domain/script";
import type { BeatType } from "@creator-lab/core/domain/script";
import type { ProjectView } from "@/lib/client/types";
import { formatSeconds } from "@/lib/client/video";
import { describeVoice } from "@/lib/client/voices";

/** The plugin piece type the series document is stored as (`SERIES_PIECE_TYPE`). */
export const SERIES_PIECE_TYPE = "series";

/** Every user-facing sentence the Microdrama panels show, in one place so the tests read the same words. */
export const MICRODRAMA_COPY = {
  seriesHeading: "Series",
  seriesIntro: "What the series is about, who is in it, and how each episode opens and ends. Saving generates nothing; every save is a version you can restore.",
  noSeries: "No series document yet. Write the logline and the premise, give each character a role, and save.",
  logline: "Logline (one sentence)",
  premise: "Premise",
  castHeading: "Cast and roles",
  castNone: "No character is linked yet. Link Avery Lane, Jonah Pike, or another character on the Assets tab.",
  castRoleHint: "Leave a role empty to keep that character out of the series cast.",
  unlinkedRole: "A character no longer linked to this project",
  removeRole: "Remove this role",
  outlineHeading: "Episode outline",
  outlineNone: "No episodes outlined yet. Add one below.",
  title: "Title",
  hook: "Hook (the first three seconds)",
  cliffhanger: "Cliffhanger (how it ends)",
  synopsis: "Synopsis (optional)",
  saveSeries: "Save series",
  allSaved: "All changes saved.",
  needsLogline: "Write the logline and the premise to save.",
  episodesHeading: "Episodes",
  episodesNone: "No episodes yet. Add one to the outline, then write its script.",
  addHeading: "Add an episode",
  addButton: (number: number) => `Add episode ${number}`,
  addNeedsSeries: "Save the series first; then add episodes.",
  addNeedsFields: "Give the episode a title, a hook, and a cliffhanger.",
  noScript: "No script yet",
  scriptNotPlanned: "Script written, shots not planned",
  exported: "Exported",
  notExported: "Not exported",
  openEpisode: (number: number) => `Open episode ${number}`,
  openScript: (number: number) => `Open episode ${number}'s script`,
  writeScript: (number: number) => `Write episode ${number}'s script`,
  // Cast on a beat.
  castColumn: "Cast",
  inFrame: "In frame",
  speaks: "Speaks",
  noSpeaker: "No one named",
  inFrameLimit: `At most ${MAX_IN_FRAME} in frame.`,
  twoInFrame: "Two in frame",
  needsSpeaker: "A talking beat needs a speaker: choose who says the line.",
  voiceOver: (name: string) => `${name} reads this line as a voice-over, so ${name} need not be in frame.`,
  readSlot: (name: string) => `The read in ${name}'s voice will be made here before the clip. Not available in this build yet.`,
} as const;

/** The project's series document: its piece (for the id and revision) and the parsed series, or null before the first save. */
export function seriesOf(view: Pick<ProjectView, "pieces">): { id: string; revision: number; series: Series } | null {
  const piece = view.pieces.find((entry) => entry.type === SERIES_PIECE_TYPE);
  if (!piece) return null;
  const parsed = SeriesSchema.safeParse(piece.body);
  return parsed.success ? { id: piece.id, revision: piece.revision, series: parsed.data } : null;
}

/** A character the cast controls can name: linked to the project, in link order. */
export interface CastChoice {
  id: string;
  name: string;
  archived: boolean;
}

/** The linked characters, in link order (the order `checkScriptCast` reads; the first unarchived one is the default). */
export function castChoices(view: Pick<ProjectView, "characters">): CastChoice[] {
  return view.characters.map(({ item }) => ({ id: item.id, name: item.bible.name, archived: item.archived }));
}

/** A character's name by id, or a plain stand-in when it is no longer linked. */
export function castName(cast: readonly CastChoice[], id: string): string {
  return cast.find((entry) => entry.id === id)?.name ?? "a character not linked to this project";
}

// ---------------------------------------------------------------------------------------------
// The series form.

export interface EpisodeDraft {
  number: number;
  title: string;
  hook: string;
  cliffhanger: string;
  synopsis: string;
}

export interface SeriesDraft {
  logline: string;
  premise: string;
  /** Role per character id; an empty role leaves the character out of the cast. */
  roles: Record<string, string>;
  /** Cast entries for characters no longer linked, kept until removed (the server refuses them). */
  orphanIds: string[];
  episodes: EpisodeDraft[];
}

/** The form's starting values: the saved series, with an empty role for every linked character not in its cast. */
export function seriesDraft(series: Series | null, cast: readonly CastChoice[]): SeriesDraft {
  const roles: Record<string, string> = {};
  for (const member of cast) roles[member.id] = "";
  for (const entry of series?.cast ?? []) roles[entry.characterId] = entry.role;
  const linked = new Set(cast.map((member) => member.id));
  return {
    logline: series?.logline ?? "",
    premise: series?.premise ?? "",
    roles,
    orphanIds: (series?.cast ?? []).map((entry) => entry.characterId).filter((id) => !linked.has(id)),
    episodes: (series?.episodes ?? []).map((episode) => ({ number: episode.number, title: episode.title, hook: episode.hook, cliffhanger: episode.cliffhanger, synopsis: episode.synopsis ?? "" })),
  };
}

/**
 * The series the form sends: trimmed, the cast in link order (orphans last) with every non-empty
 * role, the outline as edited. The server checks it again.
 */
export function seriesFromDraft(draft: SeriesDraft, cast: readonly CastChoice[]): Series {
  const order = [...cast.map((member) => member.id), ...draft.orphanIds];
  const roles = order.filter((id, index) => order.indexOf(id) === index).flatMap((id) => {
    const role = (draft.roles[id] ?? "").trim();
    return role ? [{ characterId: id, role }] : [];
  });
  return {
    logline: draft.logline.trim(),
    premise: draft.premise.trim(),
    cast: roles,
    episodes: draft.episodes.map((episode) => ({
      number: episode.number,
      title: episode.title.trim(),
      hook: episode.hook.trim(),
      cliffhanger: episode.cliffhanger.trim(),
      synopsis: episode.synopsis.trim(),
    })),
  };
}

/** Whether the draft differs from what is saved. */
export function seriesDirty(draft: SeriesDraft, saved: Series | null, cast: readonly CastChoice[]): boolean {
  return JSON.stringify(seriesFromDraft(draft, cast)) !== JSON.stringify(seriesFromDraft(seriesDraft(saved, cast), cast));
}

/** What keeps the form from saving, said before the save, or null when it can go to the server. */
export function seriesProblem(draft: SeriesDraft): string | null {
  if (!draft.logline.trim() || !draft.premise.trim()) return MICRODRAMA_COPY.needsLogline;
  const empty = draft.episodes.find((episode) => !episode.title.trim() || !episode.hook.trim() || !episode.cliffhanger.trim());
  if (empty) return `Episode ${empty.number} needs a title, a hook, and a cliffhanger.`;
  return null;
}

/** A field of the series form a server refusal can point at. */
export type SeriesField = "logline" | "premise" | "cast" | "episodes" | `episode:${number}:${"title" | "hook" | "cliffhanger" | "synopsis"}`;

/**
 * Where a refusal from `microdrama_save_series` belongs: the field its path names (the schema's
 * "→ at series.logline", "series.episodes.0.title"), the cast when it names a character's role, or
 * null for the Save button.
 */
export function seriesErrorField(message: string, draft: SeriesDraft): SeriesField | null {
  const path = /→ at series\.([\w.[\]]+)/.exec(message)?.[1];
  if (path) {
    // "episodes[0].title" or "episodes.0.title": the same path either way.
    const [head, index, field] = path.replace(/\[(\d+)\]/g, ".$1").split(".");
    if (head === "logline" || head === "premise") return head;
    if (head === "cast") return "cast";
    if (head === "episodes") {
      const episode = index !== undefined ? draft.episodes[Number(index)] : undefined;
      if (episode && (field === "title" || field === "hook" || field === "cliffhanger" || field === "synopsis")) return `episode:${episode.number}:${field}`;
      return "episodes";
    }
  }
  if (/\bseries cast\b|\bcast\b.*\brole\b|\brole\b.*\bcast\b/i.test(message)) return "cast";
  return null;
}

// ---------------------------------------------------------------------------------------------
// The episode list.

type EpisodeView = NonNullable<ProjectView["episodes"]>[number];

/** One row of the episode list, in episode order. */
export type EpisodeRow =
  | { state: "planned"; number: number; title: string; hook: string | null; episode: EpisodeView }
  | { state: "script"; number: number; title: string; hook: string | null; scriptId: string }
  | { state: "outlined"; number: number; title: string; hook: string | null };

/** Titles compared without case or surrounding space. */
const sameTitle = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Every episode of the series in number order: an outlined or planned episode once. A planned one
 * carries its counts; an outlined one with no planned piece is matched to an unplanned script of the
 * same title (the script written for it), or shown as having no script yet. A script is tied to its
 * episode only when its shots are planned (`plan_shots` with `episodeNumber`), so the title is the
 * only link before then.
 */
export function episodeRows(series: Series | null, planned: readonly EpisodeView[], scripts: readonly { id: string; title: string }[]): EpisodeRow[] {
  const rows = new Map<number, EpisodeRow>();
  const plannedScripts = new Set(planned.map((episode) => episode.scriptId));
  const unplanned = scripts.filter((script) => !plannedScripts.has(script.id));
  for (const outline of series?.episodes ?? []) {
    const script = unplanned.find((entry) => sameTitle(entry.title, outline.title));
    rows.set(outline.number, script ? { state: "script", number: outline.number, title: outline.title, hook: outline.hook, scriptId: script.id } : { state: "outlined", number: outline.number, title: outline.title, hook: outline.hook });
  }
  for (const episode of planned) {
    const outline = series?.episodes.find((entry) => entry.number === episode.number);
    rows.set(episode.number, { state: "planned", number: episode.number, title: episode.title, hook: outline?.hook ?? null, episode });
  }
  return [...rows.values()].sort((a, b) => a.number - b.number);
}

/** "4 beats · 8 s · stills 4 of 4 approved · clips 2 of 4 approved". */
export function episodeProgress(episode: EpisodeView): string {
  const beats = `${episode.beatCount} beat${episode.beatCount === 1 ? "" : "s"}`;
  return `${beats} · ${formatSeconds(episode.totalSeconds)} · stills ${episode.stillsApproved} of ${episode.beatCount} approved · clips ${episode.clipsApproved} of ${episode.beatCount} approved`;
}

/** The number the next episode takes: one more than any outlined or planned (as `nextEpisodeNumber` does on the server). */
export function nextNumber(series: Series | null, planned: readonly { number: number }[]): number {
  return Math.max(0, ...(series?.episodes ?? []).map((episode) => episode.number), ...planned.map((episode) => episode.number)) + 1;
}

/**
 * What the export panel offers once an episode is exported: the next episode by number, planned
 * (open it), with a script (open the script), outlined (write its script), or none yet (add one on
 * the Series tab).
 */
export function nextEpisodeAfter(number: number, rows: readonly EpisodeRow[]): EpisodeRow | null {
  return rows.find((row) => row.number > number) ?? null;
}

/**
 * Outline episodes a script can be planned as: those with no planned piece. The default is the one
 * whose title matches the script's, else the lowest.
 */
export function planChoices(series: Series | null, planned: readonly { number: number }[], scriptTitle: string): { choices: { number: number; title: string }[]; preferred: number | null } {
  const taken = new Set(planned.map((episode) => episode.number));
  const choices = (series?.episodes ?? []).filter((episode) => !taken.has(episode.number)).map(({ number, title }) => ({ number, title }));
  const match = choices.find((choice) => sameTitle(choice.title, scriptTitle));
  return { choices, preferred: match?.number ?? choices[0]?.number ?? null };
}

/** "Episode 2: The note" for a piece of an episode, else the title alone. */
export function episodeLabel(content: { title: string; episode?: { number: number } }): string {
  return content.episode ? `Episode ${content.episode.number}: ${content.title}` : content.title;
}

// ---------------------------------------------------------------------------------------------
// A beat's cast.

/** The cast fields of a beat being edited. */
export interface BeatCastDraft {
  type: BeatType;
  inFrame?: string[];
  speakerId?: string;
}

/** What a beat's cast says before a save: a problem that blocks it, and a note that only explains. */
export interface BeatCastCheck {
  problem: string | null;
  note: string | null;
}

/**
 * The rules a beat's cast must meet, in the order the server checks them, said where they bite:
 * every named character is linked and not archived (any piece); in an episode, a talking beat names
 * its speaker, and the speaker is in frame (the project's first character when the beat leaves
 * "In frame" empty). A b-roll or text card speaker is a voice-over and only gets a note.
 */
export function checkBeatCast(pieceType: string, beat: BeatCastDraft, beatNumber: number, cast: readonly CastChoice[]): BeatCastCheck {
  for (const id of [...(beat.inFrame ?? []), ...(beat.speakerId ? [beat.speakerId] : [])]) {
    const member = cast.find((entry) => entry.id === id);
    if (!member) return { problem: `Beat ${beatNumber} names a character that is not linked to this project. Choose someone from the cast.`, note: null };
    if (member.archived) return { problem: `Beat ${beatNumber} names ${member.name}, who is archived in the Library. Restore ${member.name} or choose someone else.`, note: null };
  }
  if ((beat.inFrame?.length ?? 0) > MAX_IN_FRAME) return { problem: MICRODRAMA_COPY.inFrameLimit, note: null };
  const talking = beat.type === "talking";
  if (pieceType === "episode" && talking && !beat.speakerId) return { problem: MICRODRAMA_COPY.needsSpeaker, note: null };
  if (pieceType === "episode" && talking && beat.speakerId) {
    const first = cast.find((entry) => !entry.archived);
    const frame = beat.inFrame ?? (first ? [first.id] : []);
    if (!frame.includes(beat.speakerId)) {
      const name = castName(cast, beat.speakerId);
      return { problem: `${name} speaks this beat, so ${name} must be in frame. Add ${name} to "In frame", or choose a speaker who is in frame.`, note: null };
    }
  }
  if (!talking && beat.speakerId) return { problem: null, note: MICRODRAMA_COPY.voiceOver(castName(cast, beat.speakerId)) };
  return { problem: null, note: null };
}

/** Whether a beat names any of its cast (as `namesCast` in core). */
export function namesCast(beat: Pick<BeatCastDraft, "inFrame" | "speakerId">): boolean {
  return beat.inFrame !== undefined || beat.speakerId !== undefined;
}

/** Toggles one character in a beat's frame, keeping at most two; empty leaves "In frame" unset (the default). */
export function toggleInFrame(inFrame: readonly string[] | undefined, id: string, on: boolean): string[] | undefined {
  const current = inFrame ?? [];
  const next = on ? (current.includes(id) || current.length >= MAX_IN_FRAME ? [...current] : [...current, id]) : current.filter((entry) => entry !== id);
  return next.length ? next : undefined;
}

/**
 * A new beat for an episode: talking, with the speaker who did not speak the beat before (shot and
 * reverse shot), alone in frame.
 */
export function nextSpeaker(previous: string | undefined, cast: readonly CastChoice[]): string | undefined {
  const live = cast.filter((entry) => !entry.archived);
  if (!live.length) return undefined;
  const after = live.findIndex((entry) => entry.id === previous);
  return live[(after + 1) % live.length]?.id;
}

/** The beat number a server refusal names ("Beat 3 is a talking beat…", "Beat 3's speaker…"), or null. */
export function refusedBeat(message: string): number | null {
  const match = /\bBeat (\d+)\b/.exec(message);
  return match ? Number(match[1]) : null;
}

// ---------------------------------------------------------------------------------------------
// The cast on the Assets tab.

type CastView = NonNullable<ProjectView["cast"]>[number];

/** "Sheet approved", "No sheet yet", or "Choose a wardrobe, then make a sheet". */
export function sheetStateText(sheet: CastView["sheet"]): string {
  if (sheet.state === "approved") return "Sheet approved";
  if (sheet.state === "none") return "No sheet yet";
  return "No wardrobe chosen; choose one and make a sheet";
}

/** "Sarah (Fish Audio) · voice sample set", "No hosted voice · no voice sample". */
export function castVoiceText(voice: CastView["voice"]): string {
  const hosted = describeVoice(voice.hosted) ?? "No hosted voice";
  return `${hosted} · ${voice.sampleAssetId ? "voice sample set" : "no voice sample"}`;
}

/** The anchor id of a character's section on the Assets tab, so the cast list can jump to its sheet and voice. */
export function characterAnchorId(characterId: string): string {
  return `character-${characterId}`;
}
