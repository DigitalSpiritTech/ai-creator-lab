/**
 * Toasts for finished generations: which jobs just finished, what each toast says, and the panel it
 * links to (the one where that target's placeholder tile was drawn, so the link goes exactly where
 * the person would look).
 *
 * The shell never names a content type. Each content type registers where its targets land, by
 * target kind, from the app's composition file (`@/plugins/panels`), the same way the chat hints are
 * registered. A shot of a piece made in a mode (the Quick Ad) lands on that mode's panel, and any
 * kind a content type does not place lands on its default panel.
 * @packageDocumentation
 */
import { PIECE_LABELS } from "@creator-lab/core/domain/content";
import type { PluginRegistry, ResolvedContentType } from "@creator-lab/core/registry";
import type { ChainView } from "@creator-lab/executors/chain";
import { ASSET_KINDS } from "@/lib/client/format";
import type { GenerationTarget, Job, JobsView, ProjectView } from "@/lib/client/types";

export type TargetKind = GenerationTarget["kind"];

/** Where one content type's targets land: the panel id per target kind. */
export type JobPlaces = Partial<Record<TargetKind, string>>;

const places = new Map<string, JobPlaces>();

/** Registers where each content type's targets land; a later registration for the same id wins. */
export function registerJobPlaces(entries: Record<string, JobPlaces>): void {
  for (const [contentTypeId, entry] of Object.entries(entries)) places.set(contentTypeId, { ...entry });
}

/** The registered places of a content type (empty when it registered none). */
export function jobPlaces(contentTypeId: string): JobPlaces {
  return places.get(contentTypeId) ?? {};
}

const ERROR_LENGTH = 140;

/** Where a toast's button goes: a panel, and the piece and beat to show there. */
export interface ToastDestination {
  panelId: string;
  /** The tab's title from the registry ("Shots"). */
  panelTitle: string;
  contentId?: string;
  beatIndex?: number;
  /** The script to show on the Script tab. */
  scriptId?: string;
  /** The document to select on the Documents tab. */
  document?: DocumentFocus;
}

/** A document the Documents tab can select. */
export type DocumentFocus = { kind: "brief" } | { kind: "bible" | "product" | "edl"; id: string };

/** The words for what was made: "Still" or "4 stills", and where ("for beat 2"). */
export interface ToastSubject {
  one: string;
  many: string;
  place: string;
}

export interface JobToast {
  /**
   * One toast per place and outcome: later jobs for the same place add to its count, and a tool
   * called again in the same assistant turn replaces its toast.
   */
  key: string;
  /** `waiting` is a proposal waiting for the person's approval. */
  tone: "ok" | "error" | "waiting";
  /** A finished generation, an assistant tool call that saved something, or a proposal to review. */
  kind?: "job" | "tool" | "proposal";
  title: string;
  /** A failure's reason, shortened. */
  detail?: string;
  count: number;
  /** The jobs (or chained recordings, tool calls, proposals) this toast reports. */
  sources: string[];
  /** For generation toasts: the words the title is rebuilt from when jobs add up. */
  subject?: ToastSubject;
  destination: ToastDestination | null;
  /** A proposal toast's card: "Review" scrolls the chat to it. */
  review?: string;
}

/** What the toast helpers read from the project. */
export interface ToastProject {
  view: Pick<ProjectView, "contents" | "pieces" | "characters" | "products" | "scripts" | "assets">;
  contentTypeId: string | undefined;
  registry: Pick<PluginRegistry<unknown>, "contentType">;
}

/** A job poll as the jobs route returns it, chained recordings included. */
export type ToastJobsView = JobsView & { chains?: ChainView[] };

function isFinished(job: Pick<Job, "status">): boolean {
  return job.status === "completed" || job.status === "failed";
}

function isChainFinal(chain: Pick<ChainView, "status">): boolean {
  return chain.status === "completed" || chain.status === "failed";
}

function isChainLive(chain: Pick<ChainView, "status">): boolean {
  return chain.status === "running" || chain.status === "stitching" || chain.status === "paused";
}

function sameTarget(a: GenerationTarget, b: GenerationTarget): boolean {
  return targetKey(a) === targetKey(b);
}

/** A stable key for a target: its kind and every field, in order. */
export function targetKey(target: GenerationTarget): string {
  return Object.entries(target)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${String(value)}`)
    .join("&");
}

/**
 * Whether a job is one segment of a chained recording: seen as a chain's current job, or aimed at
 * the target of a chain that is still going. Its chain toasts once, for the whole recording.
 */
export function isChainSegment(job: Pick<Job, "id" | "request">, chains: readonly ChainView[], segmentIds: ReadonlySet<string> = new Set()): boolean {
  if (segmentIds.has(job.id)) return true;
  return chains.some((chain) => chain.jobId === job.id || (isChainLive(chain) && sameTarget(chain.target, job.request.target)));
}

/**
 * The jobs that were unfinished on the previous poll (or were submitted in this session) and are
 * finished now, completed or failed. Jobs never seen running here are left out, so opening a
 * project never toasts old results, and chained recordings' segments are left to their chain.
 */
export function finishedSince(previousUnfinishedIds: ReadonlySet<string>, view: ToastJobsView, segmentIds: ReadonlySet<string> = new Set()): Job[] {
  const chains = view.chains ?? [];
  return view.recent.filter((job) => previousUnfinishedIds.has(job.id) && isFinished(job) && !isChainSegment(job, chains, segmentIds));
}

/** Chained recordings that were going on the previous poll and are completed or failed now. */
export function chainsFinishedSince(previousChainIds: ReadonlySet<string>, view: ToastJobsView): ChainView[] {
  return (view.chains ?? []).filter((chain) => previousChainIds.has(chain.id) && isChainFinal(chain));
}

/** What a session has seen running, so the next poll knows which finishes are new. */
export interface ToastWatch {
  jobs: ReadonlySet<string>;
  chains: ReadonlySet<string>;
  segments: ReadonlySet<string>;
}

export const EMPTY_WATCH: ToastWatch = { jobs: new Set(), chains: new Set(), segments: new Set() };

/**
 * One poll: the jobs and chained recordings that finished since the last one, and what to watch
 * next. A job toasted once is dropped from the watch, so the next poll (which still lists it under
 * `recent`) does not toast it again.
 */
export function observePoll(watch: ToastWatch, view: ToastJobsView): { jobs: Job[]; chains: ChainView[]; watch: ToastWatch } {
  const chainsNow = view.chains ?? [];
  const segments = new Set(watch.segments);
  for (const chain of chainsNow) if (chain.jobId) segments.add(chain.jobId);
  const jobs = finishedSince(watch.jobs, view, segments);
  const chains = chainsFinishedSince(watch.chains, view);
  const done = new Set(jobs.map((job) => job.id));
  // Every job this session watched that has now finished leaves the watch, toasted or not (a segment).
  for (const job of view.recent) if (isFinished(job)) done.add(job.id);
  const nextJobs = new Set([...watch.jobs].filter((id) => !done.has(id)));
  for (const job of view.unfinished) nextJobs.add(job.id);
  const nextChains = new Set([...watch.chains].filter((id) => !chains.some((chain) => chain.id === id)));
  for (const chain of chainsNow) if (!isChainFinal(chain)) nextChains.add(chain.id);
  return { jobs, chains, watch: { jobs: nextJobs, chains: nextChains, segments } };
}

/** Adds job ids the gate just submitted, so a job that finished before the next poll still toasts. */
export function watchSubmitted(watch: ToastWatch, jobIds: readonly string[]): ToastWatch {
  return { ...watch, jobs: new Set([...watch.jobs, ...jobIds]) };
}

/** A reason cut to its first sentence, or to about 140 characters at a word boundary. */
export function shortenError(message: string, length = ERROR_LENGTH): string {
  const text = message.replace(/\s+/g, " ").trim();
  const sentence = /^.+?[.!?](?=\s|$)/.exec(text)?.[0] ?? text;
  if (sentence.length <= length) return sentence;
  const cut = sentence.slice(0, length - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > length / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:]+$/, "")}…`;
}

/** "4 stills ready for beat 2", "Clip ready for beat 3 (Short: …)", "Still for beat 2 failed". */
export function toastTitle(subject: ToastSubject, count: number, tone: JobToast["tone"]): string {
  const what = count > 1 ? `${count} ${subject.many}` : subject.one;
  const place = subject.place ? ` ${subject.place}` : "";
  if (tone === "waiting") return `${what}${place} ${count > 1 ? "are" : "is"} waiting for your approval`;
  return tone === "error" ? `${what}${place} failed` : `${what} ready${place}`;
}

/** " (Short: Ridgeline in 30 s)" for a Short, and for any piece when the project has more than one. */
function pieceSuffix(project: ToastProject, contentId: string): string {
  const pieces = project.view.contents;
  const piece = pieces.find((entry) => entry.id === contentId);
  if (!piece) return "";
  if (piece.type !== "short" && pieces.length < 2) return "";
  return ` (${PIECE_LABELS[piece.type]}: ${piece.title})`;
}

function beatType(project: ToastProject, contentId: string, beatIndex: number): string | undefined {
  const piece = project.view.contents.find((entry) => entry.id === contentId);
  const script = piece ? project.view.scripts.find((entry) => entry.id === piece.scriptId) : undefined;
  return script?.beats[beatIndex - 1]?.type;
}

/** What was made and where, in product words. */
export function toastSubject(target: GenerationTarget, project: ToastProject, outputIds: readonly string[] = []): ToastSubject {
  switch (target.kind) {
    case "character_reference": {
      const name = project.view.characters.find(({ item }) => item.id === target.characterId)?.item.bible.name;
      const place = name ? `for ${name}` : "";
      return target.slot === "face" ? { one: "Face candidate", many: "face candidates", place } : { one: "Body reference", many: "body references", place };
    }
    case "reference_sheet":
      return { one: "Reference sheet", many: "reference sheets", place: "" };
    case "product_image":
      return { one: "Product photo", many: "product photos", place: "" };
    case "shot": {
      const place = `for beat ${target.beatIndex}${pieceSuffix(project, target.contentId)}`;
      if (target.slot === "still") return { one: "Still", many: "stills", place };
      if (target.slot === "clip") return { one: "Clip", many: "clips", place };
      return beatType(project, target.contentId, target.beatIndex) === "talking"
        ? { one: "Voice recording", many: "voice recordings", place }
        : { one: "Voice-over", many: "voice-overs", place };
    }
    case "piece":
      return { one: "Still", many: "stills", place: `in ${target.slot}` };
    case "take":
      if (target.slot === "read") return { one: "Read of every line", many: "reads of every line", place: "" };
      return target.slot === "clip" ? { one: "Recording", many: "recordings", place: "" } : { one: "Transcript", many: "transcripts", place: "" };
    case "loose": {
      const kind = project.view.assets.find((asset) => asset.id === outputIds[0])?.kind;
      if (!kind) return { one: "Result", many: "results", place: "" };
      const info = ASSET_KINDS[kind];
      return { one: info.label, many: info.plural.toLowerCase(), place: "" };
    }
  }
}

function panelOf(type: ResolvedContentType, panelId: string | undefined) {
  return type.panels.find((panel) => panel.id === panelId) ?? type.panels.find((panel) => panel.id === type.defaultPanel) ?? type.panels[0];
}

/**
 * The panel where a target's placeholder tile is drawn: the content type's registered place for the
 * kind, the mode's panel for a shot of a piece made in a mode, else the default panel. A target
 * of a core content piece carries the piece (and a shot its beat) so the panel opens on it.
 */
export function destinationFor(target: GenerationTarget, project: ToastProject): ToastDestination | null {
  const type = project.contentTypeId ? project.registry.contentType(project.contentTypeId) : undefined;
  if (!type) return null;
  let panelId = jobPlaces(type.id)[target.kind];
  const piece = "contentId" in target ? project.view.contents.find((entry) => entry.id === target.contentId) : undefined;
  if (target.kind === "shot" && piece) {
    const mode = type.modes.find((entry) => entry.id === piece.mode);
    if (mode) panelId = mode.panel;
  }
  const panel = panelOf(type, panelId);
  if (!panel) return null;
  return {
    panelId: panel.id,
    panelTitle: panel.title,
    ...(piece ? { contentId: piece.id } : {}),
    ...(target.kind === "shot" ? { beatIndex: target.beatIndex } : {}),
  };
}

function buildToast(source: string, target: GenerationTarget, tone: JobToast["tone"], outputIds: readonly string[], error: string | undefined, project: ToastProject): JobToast {
  const subject = toastSubject(target, project, outputIds);
  const count = tone === "ok" ? Math.max(1, outputIds.length) : 1;
  return {
    key: `${tone}:${targetKey(target)}`,
    tone,
    kind: "job",
    title: toastTitle(subject, count, tone),
    ...(error ? { detail: shortenError(error) } : {}),
    count,
    sources: [source],
    subject,
    destination: destinationFor(target, project),
  };
}

/** The toast for one finished job: its title, tone, and destination. */
export function toastFor(job: Job, project: ToastProject): JobToast {
  if (job.status === "failed") return buildToast(job.id, job.request.target, "error", [], job.error.message, project);
  return buildToast(job.id, job.request.target, "ok", job.status === "completed" ? job.outputs : [], undefined, project);
}

/** The toast for a finished chained recording: one for the whole recording, never per segment. */
export function chainToastFor(chain: ChainView, project: ToastProject): JobToast {
  if (chain.status === "failed") return buildToast(chain.id, chain.target, "error", [], chain.notice ?? chain.summary, project);
  return buildToast(chain.id, chain.target, "ok", chain.outputAssetId ? [chain.outputAssetId] : [], undefined, project);
}

/**
 * Adds new toasts, newest last. A toast for a place that already has an open toast with the same
 * outcome adds to it ("4 stills ready for beat 2" from four one-still jobs) and moves to the end.
 */
export function addToasts(current: readonly JobToast[], incoming: readonly JobToast[]): JobToast[] {
  let next = [...current];
  for (const toast of incoming) {
    const existing = next.find((entry) => entry.key === toast.key);
    if (existing?.sources.some((source) => toast.sources.includes(source))) continue;
    if (!existing) {
      next = [...next, toast];
      continue;
    }
    // A tool called again in the same turn: its latest result replaces the toast.
    const count = toast.subject ? existing.count + toast.count : toast.count;
    const merged: JobToast = {
      ...toast,
      count,
      title: toast.subject ? toastTitle(toast.subject, count, toast.tone) : toast.title,
      sources: [...existing.sources, ...toast.sources],
      ...(toast.detail ?? existing.detail ? { detail: toast.detail ?? existing.detail } : {}),
    };
    next = [...next.filter((entry) => entry.key !== toast.key), merged];
  }
  return next;
}

const COUNT_PREFIX = /^\(\d+\) /;

/** The page title with "(2) " in front while toasts are unread, and without it otherwise. */
export function titleWithCount(title: string, unread: number): string {
  const base = title.replace(COUNT_PREFIX, "");
  return unread > 0 ? `(${unread}) ${base}` : base;
}

/** The beat a toast's link brought into view; `nonce` lets the same beat be revealed twice. */
export interface FocusedBeat {
  contentId: string;
  beatIndex: number;
  nonce: number;
}

/** A document or script a toast's link asked a tab to show; `nonce` lets the same one be asked for twice. */
export interface FocusedDocument {
  document?: DocumentFocus;
  scriptId?: string;
  /** A Microdrama series' outlined episode whose script is to be written: the Script tab opens a new script for it. */
  newEpisode?: { number: number; title: string };
  nonce: number;
}

/** What following a toast's link does in the project shell. */
export interface DestinationActions {
  openPanel(panelId: string): void;
  selectContent?(contentId: string): void;
  focusBeat?(focus: FocusedBeat): void;
  focusDocument?(focus: FocusedDocument): void;
}

/**
 * Opens the panel, selects the piece, asks the panel to scroll the beat into view, and selects the
 * document or script the toast is about.
 */
export function openDestination(destination: ToastDestination, actions: DestinationActions, nonce = Date.now()): void {
  actions.openPanel(destination.panelId);
  if (destination.contentId) actions.selectContent?.(destination.contentId);
  if (destination.contentId && destination.beatIndex) actions.focusBeat?.({ contentId: destination.contentId, beatIndex: destination.beatIndex, nonce });
  if (destination.document || destination.scriptId) {
    actions.focusDocument?.({ ...(destination.document ? { document: destination.document } : {}), ...(destination.scriptId ? { scriptId: destination.scriptId } : {}), nonce });
  }
}

/** The job ids a gate submission started (or finished at once), for the toast watch. */
export function submittedJobIds(results: readonly { outcome: string; job: { id: string } | null }[]): string[] {
  return results.flatMap((result) => (result.job && (result.outcome === "started" || result.outcome === "existing" || result.outcome === "completed") ? [result.job.id] : []));
}
