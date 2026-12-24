/**
 * Pure helpers for the Microdrama panels (D25) in the browser: the series document as a form draft
 * and back, the episode list (the outline merged with the planned episodes), the cast a beat can
 * name, the rules a beat's cast must meet before a save (said in plain words where they bite), and
 * where a server refusal belongs (a beat, or a field of a form, from the server's field list).
 *
 * A script is tied to its outlined episode by the server's link (A49: `outline[]` and
 * `scriptEpisodes[]` in the project view, `microdrama_link_script`), never by its title, and an
 * episode's title is the outline's.
 *
 * Nothing here calls the server; the panels do, through the plugin tools and the roster.
 * @packageDocumentation
 */
import { NEAR_LIMIT_SECONDS } from "@creator-lab/content-microdrama";
import { plain } from "@/lib/client/plain";
import { type Series, SeriesSchema } from "@creator-lab/content-microdrama/series";
import { MAX_IN_FRAME } from "@creator-lab/core/domain/script";
import type { BeatType } from "@creator-lab/core/domain/script";
import type { FieldProblem } from "@creator-lab/core/domain/failure";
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
  notSaved: "Not saved: the fields above say what to change.",
  notAdded: "Not added: the fields above say what to change.",
  titleNote: "The episode's title everywhere. Renaming it here renames its planned episode when you save.",
  episodesHeading: "Episodes",
  episodesNone: "No episodes yet. Add one to the outline, then write its script.",
  addHeading: "Add an episode",
  addButton: (number: number) => `Add episode ${number}`,
  addNeedsSeries: "Save the series first; then add episodes.",
  addScript: "Its script (optional)",
  addScriptNone: "None yet",
  noScript: "No script yet",
  scriptNotPlanned: "Script written, shots not planned",
  exported: "Exported",
  notExported: "Not exported",
  openEpisode: (number: number) => `Open episode ${number}`,
  openScript: (number: number) => `Open episode ${number}'s script`,
  writeScript: (number: number) => `Write episode ${number}'s script`,
  // Scripts and their episodes (the server's link).
  looseHeading: "Scripts not tied to an episode",
  looseIntro: "Tie each to the episode it was written for; planning its shots then numbers and titles that episode from the outline.",
  linkTo: "Tie to episode",
  linkButton: (number: number) => `Tie to episode ${number}`,
  untie: "Untie",
  untieHint: (number: number) => `Untie this script from episode ${number}; the script is kept and listed with the scripts tied to no episode.`,
  linkNone: "Every outlined episode has a script. Add an episode to the outline to tie this one to it.",
  linked: (number: number) => `Tied to episode ${number}.`,
  noEpisode: "no episode",
  composingFor: (number: number, title: string) => `Episode ${number}: ${title}. Saving the script ties it to episode ${number}.`,
  scriptFor: (number: number, title: string) => `Episode ${number}: ${title}`,
  renameInOutline: "The episode's title is the outline's; rename it on the Series tab.",
  // Cast on a beat.
  castColumn: "Cast",
  inFrame: "In frame",
  speaks: "Speaks",
  noSpeaker: "No one named",
  inFrameLimit: `At most ${MAX_IN_FRAME} in frame.`,
  twoInFrame: "Two in frame",
  needsSpeaker: "A talking beat needs a speaker: choose who says the line.",
  voiceOver: (name: string) => `${name} reads this line as a voice-over, so ${name} need not be in frame.`,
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

/** A field of the series form a server refusal can be placed on. */
export type SeriesField = "logline" | "premise" | "cast" | "episodes" | `role:${string}` | `episode:${number}:${"title" | "hook" | "cliffhanger" | "synopsis"}`;

/** Server sentences placed on fields (several on one field are joined), and those that name no field of the form. */
export interface PlacedErrors<F extends string> {
  fields: Partial<Record<F, string>>;
  general: string[];
}

function place<F extends string>(problems: readonly FieldProblem[], message: string, fieldOf: (path: FieldProblem["path"]) => F | null): PlacedErrors<F> {
  // A refusal with no field list (a conflict, a link the project cannot keep) stays by the button.
  // Every sentence in the UI's words: no tool call or record id in parentheses (`plain`).
  if (!problems.length) return { fields: {}, general: [plain(message)] };
  const placed: PlacedErrors<F> = { fields: {}, general: [] };
  for (const { path, message: said } of problems) {
    const field = fieldOf(path);
    const text = plain(said);
    if (field === null) placed.general.push(text);
    else placed.fields[field] = placed.fields[field] ? `${placed.fields[field]} ${text}` : text;
  }
  return placed;
}

const EPISODE_FIELDS = ["title", "hook", "cliffhanger", "synopsis"] as const;
type EpisodeField = (typeof EPISODE_FIELDS)[number];
const isEpisodeField = (value: unknown): value is EpisodeField => EPISODE_FIELDS.includes(value as EpisodeField);

/**
 * Where each sentence of a refused `microdrama_save_series` belongs, from its path in the input the
 * form sent (`failure.fields`, A49): the logline, the premise, a linked character's role (by the
 * cast entry's position in what was sent), an outlined episode's field (by its position), the cast
 * or the outline as a whole, or beside the Save button. The message's text is never read for a field.
 */
export function placeSeriesErrors(problems: readonly FieldProblem[], message: string, draft: SeriesDraft, cast: readonly CastChoice[]): PlacedErrors<SeriesField> {
  const sent = seriesFromDraft(draft, cast);
  const linked = new Set(cast.map((member) => member.id));
  return place<SeriesField>(problems, message, (path) => {
    if (path[0] !== "series") return null;
    const [, head, index, field] = path;
    if ((head === "logline" || head === "premise") && path.length === 2) return head;
    if (head === "cast") {
      const id = typeof index === "number" ? sent.cast[index]?.characterId : undefined;
      return id && linked.has(id) ? `role:${id}` : "cast";
    }
    if (head === "episodes") {
      const episode = typeof index === "number" ? draft.episodes[index] : undefined;
      return episode && isEpisodeField(field) && path.length === 4 ? `episode:${episode.number}:${field}` : "episodes";
    }
    return null;
  });
}

/** A field of the Add an episode form. */
export type AddEpisodeField = EpisodeField | "scriptId";

/** Where each sentence of a refused `microdrama_add_episode` belongs (paths are the input's own fields). */
export function placeEpisodeErrors(problems: readonly FieldProblem[], message: string): PlacedErrors<AddEpisodeField> & { lead: string | null } {
  return sharedSubject(place<AddEpisodeField>(problems, message, (path) => (path.length === 1 && (isEpisodeField(path[0]) || path[0] === "scriptId") ? (path[0] as AddEpisodeField) : null)));
}

/**
 * The new episode's field sentences all name it ("The new episode (episode 4) needs a title.", "…
 * needs a hook …"). With two or more on the form, the subject is said once, beside the button ("Not
 * added: the new episode (episode 4) needs what the fields above say."), and each field keeps the
 * rest ("Needs a title."), so the form does not repeat it under every field. This only rewords what
 * is shown; where a sentence goes is the path's alone.
 */
function sharedSubject<F extends string>(placed: PlacedErrors<F>): PlacedErrors<F> & { lead: string | null } {
  const entries = Object.entries(placed.fields) as [F, string][];
  const split = entries.map(([field, text]) => [field, /^(.+?) needs (.+)$/.exec(text)] as const);
  const subject = split[0]?.[1]?.[1];
  if (entries.length < 2 || !subject || split.some(([, match]) => match?.[1] !== subject)) return { ...placed, lead: null };
  const fields: Partial<Record<F, string>> = {};
  for (const [field, match] of split) fields[field] = `Needs ${match![2]}`;
  return { fields, general: placed.general, lead: `Not added: ${subject.charAt(0).toLowerCase()}${subject.slice(1)} needs what the fields above say.` };
}

// ---------------------------------------------------------------------------------------------
// The episode list.

type EpisodeView = NonNullable<ProjectView["episodes"]>[number];
/** One outlined episode with its linked script and planned piece, as the server reports it. */
export type OutlineEpisode = NonNullable<ProjectView["outline"]>[number];
/** One script of the series with the episode it is tied to, as the server reports it. */
export type ScriptEpisode = NonNullable<ProjectView["scriptEpisodes"]>[number];

/** One row of the episode list, in episode order. */
export type EpisodeRow =
  | { state: "planned"; number: number; title: string; hook: string | null; episode: EpisodeView }
  | { state: "script"; number: number; title: string; hook: string | null; scriptId: string }
  | { state: "outlined"; number: number; title: string; hook: string | null };

/**
 * Every episode of the series in number order, from the server's outline view (A49): planned (its
 * counts), tied to a script whose shots are not planned, or outlined with no script yet; and an
 * episode planned under a number the outline does not have. The link is the server's; no title is
 * compared.
 */
export function episodeRows(series: Series | null, outline: readonly OutlineEpisode[], planned: readonly EpisodeView[]): EpisodeRow[] {
  const rows = new Map<number, EpisodeRow>();
  const hookOf = (number: number) => series?.episodes.find((entry) => entry.number === number)?.hook ?? null;
  for (const entry of outline) {
    const episode = entry.contentId ? planned.find((candidate) => candidate.contentId === entry.contentId) : undefined;
    const base = { number: entry.number, title: entry.title, hook: hookOf(entry.number) };
    rows.set(entry.number, episode ? { ...base, state: "planned", episode } : entry.scriptId ? { ...base, state: "script", scriptId: entry.scriptId } : { ...base, state: "outlined" });
  }
  for (const episode of planned) {
    if (!rows.has(episode.number)) rows.set(episode.number, { state: "planned", number: episode.number, title: episode.title, hook: hookOf(episode.number), episode });
  }
  return [...rows.values()].sort((a, b) => a.number - b.number);
}

/** The scripts tied to no episode (neither linked in the outline nor planned). */
export function looseScripts(scripts: readonly ScriptEpisode[]): ScriptEpisode[] {
  return scripts.filter((entry) => entry.episodeNumber === null);
}

/** Outlined episodes a script can be tied to: those with no script and no planned piece yet. */
export function linkChoices(outline: readonly OutlineEpisode[]): { number: number; title: string }[] {
  return outline.filter((entry) => !entry.scriptId && !entry.contentId).map(({ number, title }) => ({ number, title }));
}

/** The outlined episode a script is written for, by the server's link (or its planned piece), else null. */
export function episodeOfScript(scriptId: string, outline: readonly OutlineEpisode[], scripts: readonly ScriptEpisode[]): { number: number; title: string | null; planned: boolean } | null {
  const entry = scripts.find((candidate) => candidate.scriptId === scriptId);
  if (!entry || entry.episodeNumber === null) return null;
  const outlined = outline.find((candidate) => candidate.number === entry.episodeNumber);
  return { number: entry.episodeNumber, title: outlined?.title ?? null, planned: entry.contentId !== null };
}

/**
 * The script chooser's label: "Episode 1: The key" (its outline title, or its planned episode's),
 * "… (shots not planned)" before planning, and "Draft (no episode)" for a script tied to none.
 */
export function scriptChoiceLabel(entry: ScriptEpisode, outline: readonly OutlineEpisode[], contents: readonly { id: string; title: string }[]): string {
  if (entry.episodeNumber === null) return `${entry.title} (${MICRODRAMA_COPY.noEpisode})`;
  const title = outline.find((candidate) => candidate.number === entry.episodeNumber)?.title ?? contents.find((content) => content.id === entry.contentId)?.title ?? entry.title;
  return `Episode ${entry.episodeNumber}: ${title}${entry.contentId ? "" : " (shots not planned)"}`;
}

/** "4 beats · 8 s · stills 4 of 4 approved · clips 2 of 4 approved". */
export function episodeProgress(episode: EpisodeView, clipsOutOfDate = episode.clipsOutOfDate): string {
  const beats = `${episode.beatCount} beat${episode.beatCount === 1 ? "" : "s"}`;
  // An approved clip the server says is out of date (A53) is not done: it is counted apart, from the
  // server's own count on the episode list (A58).
  const done = Math.max(0, episode.clipsApproved - clipsOutOfDate);
  const stale = clipsOutOfDate ? ` (${clipsOutOfDate} more out of date)` : "";
  return `${beats} · ${episodeLength(episode)} · stills ${episode.stillsApproved} of ${episode.beatCount} approved · clips ${done} of ${episode.beatCount} approved${stale}`;
}

/** How close to the limit an episode's made length counts as near it: the plugin's one figure (A53). */
export { NEAR_LIMIT_SECONDS };

type EpisodeLength = Pick<EpisodeView, "plannedSeconds" | "madeSeconds" | "limitSeconds" | "overLimit">;

/** Whether the made length differs from the planned one enough to say both (a tenth of a second). */
function madeDiffers(episode: EpisodeLength): boolean {
  return Math.abs(episode.madeSeconds - episode.plannedSeconds) >= 0.05;
}

/**
 * The episode's length (A51): "12 s" while what is made runs as planned, else "12 s planned · 14.2 s
 * as made", the made length taking each beat's approved clip, else its approved read, else its
 * planned seconds, as the server counts it.
 */
export function episodeLength(episode: EpisodeLength): string {
  return madeDiffers(episode) ? `${formatSeconds(episode.plannedSeconds)} planned · ${formatSeconds(episode.madeSeconds)} as made` : formatSeconds(episode.plannedSeconds);
}

/** What brings an episode back under its limit, in the warnings. */
const BRING_BACK = "To bring it back under, shorten lines or remove beats on the Script tab, then make those beats' reads and clips again.";

/**
 * The warning for an episode's made length (A51): past the limit (the server's `overLimit`), or
 * within `NEAR_LIMIT_SECONDS` of it; null otherwise. Both say what brings it back.
 */
export function episodeLengthWarning(episode: EpisodeLength & { number: number }): { tone: "warn" | "muted"; text: string } | null {
  const made = formatSeconds(episode.madeSeconds);
  const limit = formatSeconds(episode.limitSeconds);
  if (episode.overLimit) {
    return { tone: "warn", text: `Episode ${episode.number} runs ${made} as made, ${formatSeconds(episode.madeSeconds - episode.limitSeconds)} past the ${limit} an episode allows. ${BRING_BACK}` };
  }
  const left = episode.limitSeconds - episode.madeSeconds;
  if (left <= NEAR_LIMIT_SECONDS) {
    return { tone: "muted", text: `Episode ${episode.number} runs ${made} as made, ${formatSeconds(left)} under the ${limit} an episode allows. Longer reads or more beats would pass it; shorter lines keep it under.` };
  }
  return null;
}

/**
 * What the Export tab says before an episode that runs past its limit is exported: it will run as
 * long as its clips, and it is not refused. Null when the episode is within the limit.
 */
export function episodeExportNote(episode: EpisodeLength & { number: number }): string | null {
  if (!episode.overLimit) return null;
  return `This export will run ${formatSeconds(episode.madeSeconds)}, past the ${formatSeconds(episode.limitSeconds)} an episode allows: it runs as long as its clips. You can export it as it is. ${BRING_BACK}`;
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
 * What a script's plan control offers when its shots are not planned. A script tied to an episode
 * plans as that episode (the server takes the number and the title from the link, so none is sent).
 * One tied to none chooses: an outlined episode with no script yet (the first by default), or the
 * next number, which the outline does not have.
 */
export function planChoices(scriptId: string, outline: readonly OutlineEpisode[], scripts: readonly ScriptEpisode[], next: number): { linked: number | null; choices: { number: number; title: string | null }[]; preferred: number } {
  const tied = episodeOfScript(scriptId, outline, scripts);
  if (tied) return { linked: tied.number, choices: [], preferred: tied.number };
  const open = linkChoices(outline);
  const choices: { number: number; title: string | null }[] = [...open, ...(open.some((choice) => choice.number === next) ? [] : [{ number: next, title: null }])];
  return { linked: null, choices, preferred: choices[0]?.number ?? next };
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
