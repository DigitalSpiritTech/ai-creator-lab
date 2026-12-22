/**
 * The Microdrama Series panel (D25), the default tab of a series: the series document (logline,
 * premise, each linked character's role, and each outlined episode's title, hook, and cliffhanger)
 * saved through `microdrama_save_series`, with its version history and restore (document kind
 * `piece`); below it the episodes in order, each with where it stands and a way to open it; and
 * "Add an episode" (`microdrama_add_episode`), and the scripts tied to no episode with a way to tie
 * each (`microdrama_link_script`). A refused save is placed field by field from the server's field
 * list (A49), each sentence next to its control and tied to it with `aria-describedby`; a sentence
 * that names no field of the form stays beside the button. The episodes, their scripts, and their
 * titles come from the server's outline view (`outline`, `scriptEpisodes`), never from a title match.
 * @packageDocumentation
 */
"use client";

import { FilePlus2, FileText, Link2, Plus, Save, Trash2 } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { PanelProps } from "@creator-lab/core/registry";
import { MICRODRAMA_PANELS, MICRODRAMA_TOOLS } from "@creator-lab/content-microdrama";
import { clipsOutOfDateCount, readsNeededText } from "@/lib/client/beat-voice";
import { voiceOversOutOfDateCount } from "@/lib/client/voice-over";
import { plain } from "@/lib/client/plain";
import { busyProps, focusedControl, keepFocus } from "@/lib/client/focus";
import type { Series } from "@creator-lab/content-microdrama/series";
import { VersionHistory } from "@/components/project/documents-tab";
import { useProject } from "@/components/project/project-context";
import { EmptyState, Notice } from "@/components/shell/page-header";
import { Badge } from "@creator-lab/ui/badge";
import { Button } from "@creator-lab/ui/button";
import { cn } from "@creator-lab/ui/utils";
import { Input } from "@creator-lab/ui/input";
import { Textarea } from "@creator-lab/ui/textarea";
import { NativeSelect, NativeSelectOption } from "@creator-lab/ui/native-select";
import { callTool, errorMessage, fieldsOf } from "@/lib/client/api";
import { tieScript } from "@/lib/client/episode-link";
import {
  type AddEpisodeField,
  type CastChoice,
  type EpisodeDraft,
  type EpisodeRow,
  MICRODRAMA_COPY as COPY,
  type PlacedErrors,
  type ScriptEpisode,
  type SeriesDraft,
  type SeriesField,
  castChoices,
  episodeLengthWarning,
  episodeProgress,
  episodeRows,
  linkChoices,
  looseScripts,
  nextNumber,
  placeEpisodeErrors,
  placeSeriesErrors,
  seriesDirty,
  seriesDraft,
  seriesFromDraft,
  seriesOf,
} from "@/lib/client/microdrama";

/** Where the Series panel's links go: another panel, with an episode chosen or a script to open. */
export interface SeriesNavigation {
  openEpisode(contentId: string): void;
  openScript(target: { scriptId: string } | { newEpisode: { number: number; title: string } }): void;
}

export function SeriesPanel({ host }: Partial<PanelProps>) {
  const { view, selectContent, focusDocument } = useProject();
  const navigation: SeriesNavigation = {
    openEpisode(contentId) {
      selectContent?.(contentId);
      host?.openPanel(MICRODRAMA_PANELS.shots);
    },
    openScript(target) {
      focusDocument?.({ ...target, nonce: Date.now() });
      host?.openPanel(MICRODRAMA_PANELS.script);
    },
  };
  const saved = seriesOf(view);
  const cast = castChoices(view);
  // The form starts over when the saved series changes (a save here, the assistant's, or a restore).
  const key = saved ? `${saved.id}:${saved.revision}` : "none";
  return (
    <div className="space-y-8">
      <SeriesForm key={`${key}:${cast.map((member) => member.id).join()}`} saved={saved} cast={cast} />
      {saved ? <VersionHistory key={`series-history:${saved.revision}`} kind="piece" subjectId={saved.id} /> : null}
      <EpisodeList series={saved?.series ?? null} navigation={navigation} />
      <LooseScripts navigation={navigation} />
      <AddEpisode series={saved?.series ?? null} revision={saved?.revision ?? null} />
    </div>
  );
}

/** A labelled field with its error (the server's sentence) and an optional hint, tied to the control by `aria-describedby`. */
function Field({ label, error, hint, children }: { label: string; error?: string | null; hint?: string; children: (props: { id: string; "aria-describedby"?: string; "aria-invalid"?: true }) => React.ReactNode }) {
  const id = useId();
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const described = [error ? errorId : "", hint ? hintId : ""].filter(Boolean).join(" ");
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-xs font-medium">{label}</label>
      {children({ id, ...(described ? { "aria-describedby": described } : {}), ...(error ? { "aria-invalid": true as const } : {}) })}
      {hint ? <p id={hintId} className="text-xs text-muted-foreground">{hint}</p> : null}
      {error ? <p id={errorId} className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}

/** What the line beside a form's button says: the sentences that name no field, else the fallback ("" for none). */
export function generalText(errors: readonly string[], fallback: string): string {
  return errors.length ? errors.join(" ") : fallback;
}

/**
 * The sentences that name no field, beside the form's button. Always rendered (a live region), and
 * the button points to it only while it says something (D29). Focus can land on it (not in the tab
 * order) when a save leaves the button disabled.
 */
function GeneralErrors({ id, errors, fallback, testId }: { id: string; errors: string[]; fallback: string; testId?: string }) {
  return (
    <span
      id={id}
      tabIndex={-1}
      className={cn("rounded-sm text-xs outline-none focus-visible:ring-3 focus-visible:ring-ring/50", errors.length ? "text-destructive" : "text-muted-foreground")}
      role={errors.length ? "alert" : "status"}
      data-testid={testId}
    >
      {generalText(errors, fallback)}
    </span>
  );
}

function SeriesForm({ saved, cast }: { saved: { id: string; revision: number; series: Series } | null; cast: CastChoice[] }) {
  const { projectId, view, refresh } = useProject();
  const [draft, setDraft] = useState<SeriesDraft>(() => seriesDraft(saved?.series ?? null, cast));
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<PlacedErrors<SeriesField> | null>(null);
  const dirty = seriesDirty(draft, saved?.series ?? null, cast);
  const saveStatusId = useId();
  const saveFallback = errors && Object.keys(errors.fields).length ? COPY.notSaved : saved && !dirty ? COPY.allSaved : "";
  const set = (patch: Partial<SeriesDraft>) => setDraft((current) => ({ ...current, ...patch }));
  const setEpisode = (number: number, patch: Partial<EpisodeDraft>) => set({ episodes: draft.episodes.map((episode) => (episode.number === number ? { ...episode, ...patch } : episode)) });
  const fieldError = (field: SeriesField) => errors?.fields[field] ?? null;
  // Which planned episodes an outline title names, so its field says the planned episode follows.
  const plannedNumbers = new Set((view.episodes ?? []).map((episode) => episode.number));

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    // A save starts the form over (it is keyed by the revision) and leaves Save disabled until the next
    // change, so focus goes to the new form's line ("All saved"); a refusal leaves it on Save (D29).
    const origin = focusedControl();
    setBusy(true);
    setErrors(null);
    try {
      await callTool(MICRODRAMA_TOOLS.saveSeries, { projectId, series: seriesFromDraft(draft, cast), ...(saved ? { revision: saved.revision } : {}) }, projectId);
      await refresh();
    } catch (cause) {
      // Each sentence on the field its path names; the text itself is never searched for a field.
      setErrors(placeSeriesErrors(fieldsOf(cause), errorMessage(cause), draft, cast));
    } finally {
      setBusy(false);
    }
    void keepFocus(origin, [() => document.querySelector<HTMLElement>('[data-testid="series-save-status"]')]);
  }

  return (
    <form onSubmit={save} className="space-y-4 text-sm" aria-labelledby={`${saveStatusId}-heading`} data-testid="series-form">
      <div>
        <h2 id={`${saveStatusId}-heading`} className="text-sm font-semibold">{COPY.seriesHeading}</h2>
        <p className="text-xs text-muted-foreground">{COPY.seriesIntro}</p>
      </div>
      {!saved ? <Notice tone="muted">{COPY.noSeries}</Notice> : null}
      <Field label={COPY.logline} error={fieldError("logline")}>
        {(props) => <Textarea {...props} rows={2} maxLength={300} value={draft.logline} onChange={(event) => set({ logline: event.target.value })} />}
      </Field>
      <Field label={COPY.premise} error={fieldError("premise")}>
        {(props) => <Textarea {...props} rows={4} maxLength={2000} value={draft.premise} onChange={(event) => set({ premise: event.target.value })} />}
      </Field>
      <fieldset className="space-y-2" aria-describedby={fieldError("cast") ? `${saveStatusId}-cast-error` : `${saveStatusId}-cast-hint`} data-testid="series-cast">
        <legend className="text-xs font-semibold">{COPY.castHeading}</legend>
        {cast.length === 0 && draft.orphanIds.length === 0 ? <p className="text-xs text-muted-foreground">{COPY.castNone}</p> : null}
        {cast.map((member) => (
          <Field key={member.id} label={`${member.name}'s role`} error={fieldError(`role:${member.id}`)}>
            {(props) => (
              <Input
                {...props}
                maxLength={300}
                value={draft.roles[member.id] ?? ""}
                placeholder={member.archived ? "Archived in the Library" : undefined}
                onChange={(event) => set({ roles: { ...draft.roles, [member.id]: event.target.value } })}
              />
            )}
          </Field>
        ))}
        {draft.orphanIds.map((id) => (
          <div key={id} className="flex items-center gap-2 text-xs">
            <span className="min-w-0 flex-1 truncate">{COPY.unlinkedRole}: “{draft.roles[id]}”</span>
            <Button type="button" size="xs" variant="ghost" onClick={() => set({ orphanIds: draft.orphanIds.filter((entry) => entry !== id), roles: { ...draft.roles, [id]: "" } })}>
              <Trash2 /> {COPY.removeRole}
            </Button>
          </div>
        ))}
        <p id={`${saveStatusId}-cast-hint`} className="text-xs text-muted-foreground">{COPY.castRoleHint}</p>
        {fieldError("cast") ? <p id={`${saveStatusId}-cast-error`} className="text-xs text-destructive">{fieldError("cast")}</p> : null}
      </fieldset>
      <fieldset className="space-y-3" data-testid="series-outline">
        <legend className="text-xs font-semibold">{COPY.outlineHeading}</legend>
        {draft.episodes.length === 0 ? <p className="text-xs text-muted-foreground">{COPY.outlineNone}</p> : null}
        {draft.episodes.map((episode) => (
          <div key={episode.number} className="space-y-2 rounded-lg border p-3" role="group" aria-label={`Episode ${episode.number} in the outline`}>
            <div className="text-xs font-medium">Episode {episode.number}</div>
            <Field label={COPY.title} error={fieldError(`episode:${episode.number}:title`)} hint={plannedNumbers.has(episode.number) ? COPY.titleNote : undefined}>
              {(props) => <Input {...props} maxLength={120} value={episode.title} onChange={(event) => setEpisode(episode.number, { title: event.target.value })} />}
            </Field>
            <div className="grid gap-2 sm:grid-cols-2">
              <Field label={COPY.hook} error={fieldError(`episode:${episode.number}:hook`)}>
                {(props) => <Textarea {...props} rows={2} maxLength={300} value={episode.hook} onChange={(event) => setEpisode(episode.number, { hook: event.target.value })} />}
              </Field>
              <Field label={COPY.cliffhanger} error={fieldError(`episode:${episode.number}:cliffhanger`)}>
                {(props) => <Textarea {...props} rows={2} maxLength={300} value={episode.cliffhanger} onChange={(event) => setEpisode(episode.number, { cliffhanger: event.target.value })} />}
              </Field>
            </div>
            <Field label={COPY.synopsis} error={fieldError(`episode:${episode.number}:synopsis`)}>
              {(props) => <Textarea {...props} rows={2} maxLength={1000} value={episode.synopsis} onChange={(event) => setEpisode(episode.number, { synopsis: event.target.value })} />}
            </Field>
          </div>
        ))}
        {fieldError("episodes") ? <p className="text-xs text-destructive" role="alert">{fieldError("episodes")}</p> : null}
      </fieldset>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" disabled={!dirty} {...busyProps(busy)} aria-describedby={generalText(errors?.general ?? [], saveFallback) ? saveStatusId : undefined}>
          <Save /> {COPY.saveSeries}
        </Button>
        <GeneralErrors id={saveStatusId} errors={errors?.general ?? []} fallback={saveFallback} testId="series-save-status" />
      </div>
    </form>
  );
}

/** The episodes in order, with where each stands and a way to open it. */
export function EpisodeList({ series, navigation }: { series: Series | null; navigation: SeriesNavigation }) {
  const { view } = useProject();
  const rows = episodeRows(series, view.outline ?? [], view.episodes ?? []);
  return (
    <section className="space-y-3" aria-labelledby="episodes-heading" data-testid="episode-list">
      <h2 id="episodes-heading" className="text-sm font-semibold">{COPY.episodesHeading}</h2>
      {rows.length === 0 ? (
        <EmptyState title={COPY.episodesNone} />
      ) : (
        <ol className="space-y-2">
          {rows.map((row) => <EpisodeItem key={row.number} row={row} navigation={navigation} />)}
        </ol>
      )}
    </section>
  );
}

/** The made length past or near the limit (A51), in plain words, with what brings it back. */
function LengthWarning({ episode }: { episode: Parameters<typeof episodeLengthWarning>[0] }) {
  const warning = episodeLengthWarning(episode);
  if (!warning) return null;
  return (
    <p className={warning.tone === "warn" ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground"} data-testid="episode-length-warning">
      {warning.text}
    </p>
  );
}

function EpisodeItem({ row, navigation }: { row: EpisodeRow; navigation: SeriesNavigation }) {
  const { view, projectId, refresh } = useProject();
  // A planned episode: how many of its talking beats still need a read (A48), and what is out of date:
  // its approved clips and voice-overs, as the server counts them for the episode list (A58).
  const voices = row.state === "planned" ? view.summaries.find((entry) => entry.contentId === row.episode.contentId)?.beatVoices : undefined;
  const reads =
    row.state === "planned"
      ? [readsNeededText(voices, { clipsOutOfDate: row.episode.clipsOutOfDate }) ?? (row.episode.clipsOutOfDate ? clipsOutOfDateCount(row.episode.clipsOutOfDate) : null), voiceOversOutOfDateCount(row.episode.voiceOversOutOfDate)].filter(Boolean).join(" · ") || null
      : null;
  const [untieError, setUntieError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const errorId = useId();
  const actions = useRef<HTMLDivElement>(null);

  /** Unties an outlined episode's script (`microdrama_link_script` with scriptId null); the script is kept. */
  async function untie() {
    if (busy) return;
    // Untied, the row offers "Write episode N's script" in Untie's place: focus goes there (D29).
    const origin = focusedControl();
    setBusy(true);
    setUntieError(null);
    try {
      await tieScript(projectId, row.number, null);
      await refresh();
    } catch (cause) {
      setUntieError(plain(errorMessage(cause)));
    } finally {
      setBusy(false);
    }
    void keepFocus(origin, [() => actions.current?.querySelector<HTMLButtonElement>("button") ?? null]);
  }
  return (
    <li className="flex flex-wrap items-start gap-3 rounded-lg border p-3 text-xs" data-testid="episode-row" data-state={row.state}>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium">Episode {row.number}: {row.title}</span>
          {row.state === "planned" ? (
            <Badge variant={row.episode.exportAssetId ? "secondary" : "outline"}>{row.episode.exportAssetId ? COPY.exported : COPY.notExported}</Badge>
          ) : (
            <Badge variant="outline">{row.state === "script" ? COPY.scriptNotPlanned : COPY.noScript}</Badge>
          )}
        </div>
        {row.state === "planned" ? <p className="text-muted-foreground">{episodeProgress(row.episode)}</p> : null}
        {row.state === "planned" ? <LengthWarning episode={row.episode} /> : null}
        {reads ? (
          <p className="text-muted-foreground" data-testid="episode-reads">
            {reads}
          </p>
        ) : null}
        {row.hook ? <p className="text-muted-foreground">Hook: {row.hook}</p> : null}
      </div>
      <div ref={actions} className="flex gap-2">
        {row.state === "planned" ? (
          <>
            <Button size="sm" onClick={() => navigation.openEpisode(row.episode.contentId)}>{COPY.openEpisode(row.number)}</Button>
            <Button size="sm" variant="outline" onClick={() => navigation.openScript({ scriptId: row.episode.scriptId })}>
              <FileText /> Script
            </Button>
          </>
        ) : row.state === "script" ? (
          <>
            <Button size="sm" variant="outline" onClick={() => navigation.openScript({ scriptId: row.scriptId })}>
              <FileText /> {COPY.openScript(row.number)}
            </Button>
            <Button size="sm" variant="ghost" {...busyProps(busy)} onClick={() => void untie()} title={COPY.untieHint(row.number)} aria-describedby={untieError ? errorId : undefined}>
              {COPY.untie}
              <span className="sr-only">{` episode ${row.number}'s script`}</span>
            </Button>
          </>
        ) : (
          <Button size="sm" variant="outline" onClick={() => navigation.openScript({ newEpisode: { number: row.number, title: row.title } })}>
            <FilePlus2 /> {COPY.writeScript(row.number)}
          </Button>
        )}
      </div>
      {untieError ? (
        <p id={errorId} className="basis-full text-destructive" role="alert">
          {untieError}
        </p>
      ) : null}
    </li>
  );
}

/** The scripts tied to no episode, each with a way to tie it to an outlined episode that has none. */
export function LooseScripts({ navigation }: { navigation: SeriesNavigation }) {
  const { view } = useProject();
  const loose = looseScripts(view.scriptEpisodes ?? []);
  if (!loose.length) return null;
  return (
    <section className="space-y-3" aria-labelledby="loose-scripts-heading" data-testid="loose-scripts">
      <div>
        <h2 id="loose-scripts-heading" className="text-sm font-semibold">{COPY.looseHeading}</h2>
        <p className="text-xs text-muted-foreground">{COPY.looseIntro}</p>
      </div>
      <ul className="space-y-2">
        {loose.map((entry) => <LooseScript key={entry.scriptId} entry={entry} navigation={navigation} />)}
      </ul>
    </section>
  );
}

function LooseScript({ entry, navigation }: { entry: ScriptEpisode; navigation: SeriesNavigation }) {
  const { projectId, view, refresh } = useProject();
  const choices = linkChoices(view.outline ?? []);
  const [number, setNumber] = useState<number | null>(choices[0]?.number ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const chosen = choices.some((choice) => choice.number === number) ? number : (choices[0]?.number ?? null);

  async function link() {
    if (chosen === null || busy) return;
    setBusy(true);
    setError(null);
    try {
      await tieScript(projectId, chosen, entry.scriptId);
      await refresh();
    } catch (cause) {
      // The server's sentence, where the choice was made, in the UI's words.
      setError(plain(errorMessage(cause)));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="flex flex-wrap items-center gap-2 rounded-lg border p-3 text-xs" data-testid="loose-script">
      <span className="min-w-0 flex-1 text-sm font-medium">{entry.title}</span>
      <Button size="sm" variant="ghost" onClick={() => navigation.openScript({ scriptId: entry.scriptId })}>
        <FileText /> Script<span className="sr-only">: {entry.title}</span>
      </Button>
      {chosen !== null ? (
        <>
          <NativeSelect size="sm" value={String(chosen)} onChange={(event) => setNumber(Number(event.target.value))} aria-label={`${COPY.linkTo}: ${entry.title}`} aria-describedby={error ? `${id}-error` : undefined}>
            {choices.map((choice) => (
              <NativeSelectOption key={choice.number} value={String(choice.number)}>Episode {choice.number}: {choice.title}</NativeSelectOption>
            ))}
          </NativeSelect>
          <Button size="sm" variant="outline" {...busyProps(busy)} onClick={() => void link()} aria-describedby={error ? `${id}-error` : undefined}>
            <Link2 /> {COPY.linkButton(chosen)}<span className="sr-only">: {entry.title}</span>
          </Button>
        </>
      ) : (
        <span className="text-muted-foreground">{COPY.linkNone}</span>
      )}
      {error ? (
        <p id={`${id}-error`} className="basis-full text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </li>
  );
}

/**
 * "Add an episode": its title, hook, cliffhanger, synopsis, and optionally a script already written
 * for it (tied at once, `scriptId`), added to the outline as the next number. A refusal is placed on
 * the field it names.
 */
export function AddEpisode({ series, revision }: { series: Series | null; revision: number | null }) {
  const { projectId, view, refresh } = useProject();
  const [draft, setDraft] = useState({ title: "", hook: "", cliffhanger: "", synopsis: "", scriptId: "" });
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<(PlacedErrors<AddEpisodeField> & { lead: string | null }) | null>(null);
  const statusId = useId();
  const number = nextNumber(series, view.episodes ?? []);
  const loose = looseScripts(view.scriptEpisodes ?? []);
  const blocked = revision === null ? COPY.addNeedsSeries : null;
  const set = (patch: Partial<typeof draft>) => setDraft((current) => ({ ...current, ...patch }));
  const fieldError = (field: AddEpisodeField) => errors?.fields[field] ?? null;
  const addFallback = blocked ?? (errors && Object.keys(errors.fields).length ? (errors.lead ?? COPY.notAdded) : "");

  async function add(event: React.FormEvent) {
    event.preventDefault();
    if (blocked || busy) return;
    setBusy(true);
    setErrors(null);
    try {
      await callTool(
        MICRODRAMA_TOOLS.addEpisode,
        {
          projectId,
          title: draft.title.trim(),
          hook: draft.hook.trim(),
          cliffhanger: draft.cliffhanger.trim(),
          ...(draft.synopsis.trim() ? { synopsis: draft.synopsis.trim() } : {}),
          ...(draft.scriptId ? { scriptId: draft.scriptId } : {}),
          ...(revision !== null ? { revision } : {}),
        },
        projectId,
      );
      setDraft({ title: "", hook: "", cliffhanger: "", synopsis: "", scriptId: "" });
      await refresh();
    } catch (cause) {
      setErrors(placeEpisodeErrors(fieldsOf(cause), errorMessage(cause)));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={add} className="space-y-3 rounded-xl border p-4 text-sm" aria-labelledby={`${statusId}-heading`} data-testid="add-episode">
      <h2 id={`${statusId}-heading`} className="text-sm font-semibold">{COPY.addHeading}</h2>
      <Field label={COPY.title} error={fieldError("title")}>{(props) => <Input {...props} maxLength={120} value={draft.title} onChange={(event) => set({ title: event.target.value })} />}</Field>
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label={COPY.hook} error={fieldError("hook")}>{(props) => <Textarea {...props} rows={2} maxLength={300} value={draft.hook} onChange={(event) => set({ hook: event.target.value })} />}</Field>
        <Field label={COPY.cliffhanger} error={fieldError("cliffhanger")}>{(props) => <Textarea {...props} rows={2} maxLength={300} value={draft.cliffhanger} onChange={(event) => set({ cliffhanger: event.target.value })} />}</Field>
      </div>
      <Field label={COPY.synopsis} error={fieldError("synopsis")}>{(props) => <Textarea {...props} rows={2} maxLength={1000} value={draft.synopsis} onChange={(event) => set({ synopsis: event.target.value })} />}</Field>
      {loose.length ? (
        <Field label={COPY.addScript} error={fieldError("scriptId")}>
          {(props) => (
            <NativeSelect {...props} size="sm" value={draft.scriptId} onChange={(event) => set({ scriptId: event.target.value })}>
              <NativeSelectOption value="">{COPY.addScriptNone}</NativeSelectOption>
              {loose.map((entry) => (
                <NativeSelectOption key={entry.scriptId} value={entry.scriptId}>{entry.title}</NativeSelectOption>
              ))}
            </NativeSelect>
          )}
        </Field>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" variant="outline" disabled={blocked !== null} {...busyProps(busy)} aria-describedby={generalText(errors?.general ?? [], addFallback) ? statusId : undefined}>
          <Plus /> {COPY.addButton(number)}
        </Button>
        <GeneralErrors id={statusId} errors={errors?.general ?? []} fallback={addFallback} />
      </div>
    </form>
  );
}
