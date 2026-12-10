/**
 * How the toast stack behaves over time, as pure functions: a new toast arrives full size and
 * collapses into a one-line pill after eight seconds, or when the pointer leaves it after a hover,
 * whichever is later. Hovering or keyboard focus keeps the expanded ones open; "Show" opens them
 * all again until the pointer leaves plus eight seconds. Nothing here dismisses a toast.
 *
 * Also where the stack sits: top center of the workspace, just below its tab bar.
 * @packageDocumentation
 */
import type { JobToast } from "@/lib/client/job-toasts";

/** How long a new toast stays full size. */
export const COLLAPSE_AFTER_MS = 8000;
/** Full-size toasts drawn at once; the rest count in the pill. */
export const MAX_EXPANDED = 4;

export interface StackState {
  /** Per toast: when it last arrived or changed, its size (sources) then, and until when it stays open. */
  toasts: Record<string, { at: number; version: number; until: number }>;
  hover: boolean;
  focus: boolean;
  /** The toasts open when the hover or focus began: they stay open while it lasts. */
  held: string[];
  /** "Show" was pressed: every toast is open until the pointer leaves plus eight seconds. */
  showing: boolean;
}

export const EMPTY_STACK: StackState = { toasts: {}, hover: false, focus: false, held: [], showing: false };

/** Registers new toasts (and ones that grew, such as a fifth still for the same beat) as arriving now; forgets dismissed ones. */
export function syncStack(state: StackState, toasts: readonly Pick<JobToast, "key" | "sources">[], now: number): StackState {
  const next: StackState["toasts"] = {};
  let changed = Object.keys(state.toasts).length !== toasts.length;
  for (const toast of toasts) {
    const known = state.toasts[toast.key];
    if (known && known.version === toast.sources.length) {
      next[toast.key] = known;
      continue;
    }
    changed = true;
    next[toast.key] = { at: now, version: toast.sources.length, until: now + COLLAPSE_AFTER_MS };
  }
  return changed ? { ...state, toasts: next, held: state.held.filter((key) => key in next) } : state;
}

function holding(state: StackState): boolean {
  return state.hover || state.focus;
}

/** Whether a toast is drawn full size now. */
export function isExpanded(state: StackState, key: string, now: number): boolean {
  const entry = state.toasts[key];
  // Not registered yet: it arrived this render, so it is drawn full size.
  if (!entry) return true;
  return state.showing || (holding(state) && state.held.includes(key)) || now < entry.until;
}

function hold(state: StackState, now: number, patch: Partial<StackState>): StackState {
  const held = holding(state) ? state.held : Object.keys(state.toasts).filter((key) => isExpanded(state, key, now));
  return { ...state, ...patch, held };
}

function release(state: StackState, now: number, patch: Partial<StackState>): StackState {
  const next = { ...state, ...patch };
  if (holding(next)) return next;
  if (!next.showing) return { ...next, held: [] };
  // After "Show", everything stays open for eight more seconds once the pointer (or focus) leaves.
  const toasts = Object.fromEntries(Object.entries(next.toasts).map(([key, entry]) => [key, { ...entry, until: Math.max(entry.until, now + COLLAPSE_AFTER_MS) }]));
  return { ...next, toasts, showing: false, held: [] };
}

export const enterStack = (state: StackState, now: number) => hold(state, now, { hover: true });
export const leaveStack = (state: StackState, now: number) => release(state, now, { hover: false });
export const focusStack = (state: StackState, now: number) => hold(state, now, { focus: true });
export const blurStack = (state: StackState, now: number) => release(state, now, { focus: false });

/** "Show": every toast open again. */
export function showStack(state: StackState, now: number): StackState {
  return { ...hold(state, now, {}), showing: true, held: Object.keys(state.toasts) };
}

export interface StackView {
  /** Full-size toasts, newest first, at most four. */
  expanded: JobToast[];
  /** Collapsed toasts and the full-size ones past four, newest first: the pill counts them. */
  collapsed: JobToast[];
  /** When the next toast collapses, for the stack's timer; null when none will on its own. */
  nextChange: number | null;
}

/** What the stack draws now. */
export function stackView(toasts: readonly JobToast[], state: StackState, now: number, max = MAX_EXPANDED): StackView {
  const at = (toast: JobToast) => state.toasts[toast.key]?.at ?? now;
  const newest = [...toasts].sort((a, b) => at(b) - at(a));
  const open = newest.filter((toast) => isExpanded(state, toast.key, now));
  const expanded = open.slice(0, max);
  const collapsed = newest.filter((toast) => !expanded.includes(toast));
  const pending = Object.values(state.toasts)
    .map((entry) => entry.until)
    .filter((until) => until > now);
  return { expanded, collapsed, nextChange: pending.length ? Math.min(...pending) : null };
}

/** The pill's words: "<title>" for one toast, else "3 finished", "2 waiting", or "4 updates". */
export function pillLabel(collapsed: readonly Pick<JobToast, "title" | "kind">[]): string {
  if (collapsed.length === 1) return collapsed[0]!.title;
  const waiting = collapsed.filter((toast) => toast.kind === "proposal").length;
  if (waiting === collapsed.length) return `${collapsed.length} waiting`;
  if (waiting === 0) return `${collapsed.length} finished`;
  return `${collapsed.length} updates`;
}

/** A toast's button: "View in Shots", or "Review" for a proposal waiting in the chat. */
export function actionLabel(toast: Pick<JobToast, "destination" | "review">): string | null {
  if (toast.review) return "Review";
  return toast.destination ? `View in ${toast.destination.panelTitle}` : null;
}

/** The widest the stack gets, in pixels (Tailwind `w-96`). */
export const STACK_WIDTH = 384;
const MARGIN = 16;
const GAP = 8;

/**
 * Where the stack sits: centered on the workspace, just below its tab bar, and never past either
 * edge of the viewport (the workspace can be wider than a narrow window, or partly off screen).
 */
export function stackAnchor(workspace: { left: number; right: number }, tabsBottom: number, viewportWidth: number): { top: number; left: number; width: number } {
  const width = Math.max(0, Math.min(STACK_WIDTH, viewportWidth - 2 * MARGIN));
  const center = (workspace.left + workspace.right) / 2;
  const left = Math.min(Math.max(center - width / 2, MARGIN), viewportWidth - MARGIN - width);
  return { top: Math.round(tabsBottom + GAP), left: Math.round(Math.max(left, MARGIN)), width: Math.round(width) };
}
