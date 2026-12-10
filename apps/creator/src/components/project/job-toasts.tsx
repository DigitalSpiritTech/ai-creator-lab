/**
 * The project's toasts: finished generations ("4 stills ready for beat 2"), what the assistant
 * saved ("Script saved: 6 beats, 30 s"), and proposals waiting for approval. The stack sits top
 * center of the workspace, just below its tab bar, so it never covers the header or any tabs.
 * A new toast arrives full size and collapses into a one-line pill after eight seconds (or when
 * the pointer leaves it, whichever is later); toasts stay until opened or dismissed, because the
 * person was looking elsewhere. While the browser tab is hidden, the page title counts the unread ones.
 * @packageDocumentation
 */
"use client";

import { AlertCircle, CheckCircle2, Clock, X } from "lucide-react";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { Button } from "@creator-lab/ui/button";
import { cn } from "@creator-lab/ui/utils";
import {
  EMPTY_WATCH,
  type JobToast,
  type ToastJobsView,
  type ToastProject,
  type ToastWatch,
  addToasts,
  chainToastFor,
  observePoll,
  titleWithCount,
  toastFor,
  watchSubmitted,
} from "@/lib/client/job-toasts";
import {
  EMPTY_STACK,
  type StackState,
  type StackView,
  actionLabel,
  blurStack,
  enterStack,
  focusStack,
  leaveStack,
  pillLabel,
  showStack,
  stackAnchor,
  stackView,
  syncStack,
} from "@/lib/client/toast-stack";

export interface ToastHandlers {
  /** Follows a toast's link: a panel (and dismisses the toast), or a proposal's card in the chat. */
  onOpen(toast: JobToast): void;
  onDismiss(key: string): void;
  onDismissAll(): void;
}

export interface ToastStackViewProps extends ToastHandlers {
  view: Pick<StackView, "expanded" | "collapsed">;
  /** "Show" was pressed: the pill offers the rest, if any, as "+N more". */
  showing?: boolean;
  onShow(): void;
  /** Where the stack sits; top center of the window when not measured yet. */
  anchor?: { top: number; left: number; width: number } | null;
  onPointerEnter?(): void;
  onPointerLeave?(): void;
  onFocus?(): void;
  onBlur?(event: React.FocusEvent<HTMLDivElement>): void;
}

const TONES = {
  ok: { icon: CheckCircle2, color: "text-emerald-600 dark:text-emerald-400" },
  error: { icon: AlertCircle, color: "text-destructive" },
  waiting: { icon: Clock, color: "text-amber-600 dark:text-amber-400" },
} as const;

/** The stack as drawn; no state of its own. */
export function ToastStackView({ view, showing = false, anchor, onOpen, onDismiss, onDismissAll, onShow, onPointerEnter, onPointerLeave, onFocus, onBlur }: ToastStackViewProps) {
  const { expanded, collapsed } = view;
  const single = collapsed.length === 1 ? collapsed[0]! : null;
  const singleAction = single ? actionLabel(single) : null;
  return (
    <div
      className={cn("pointer-events-none fixed z-50 flex flex-col items-center gap-2", anchor ? null : "top-4 left-1/2 w-96 max-w-[calc(100vw-2rem)] -translate-x-1/2")}
      style={anchor ? { top: anchor.top, left: anchor.left, width: anchor.width } : undefined}
      role="status"
      aria-live="polite"
      aria-label="Notifications"
      data-testid="toast-stack"
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onFocus={onFocus}
      onBlur={onBlur}
    >
      {expanded.map((toast) => {
        const tone = TONES[toast.tone];
        const failed = toast.tone === "error";
        const action = actionLabel(toast);
        return (
          <div
            key={toast.key}
            data-testid="job-toast"
            data-tone={toast.tone}
            className={cn(
              "pointer-events-auto w-full rounded-xl border bg-popover p-3 text-sm text-popover-foreground shadow-lg ring-1 ring-primary/20 animate-in fade-in-0 slide-in-from-top-4 duration-300 motion-reduce:animate-none",
              failed && "border-destructive/40 ring-destructive/30",
            )}
          >
            <div className="flex items-start gap-2">
              <tone.icon className={cn("mt-0.5 size-4 shrink-0", tone.color)} aria-hidden />
              <div className="min-w-0 flex-1">
                <p className={cn("font-medium break-words", failed && "text-destructive")}>{toast.title}</p>
                {toast.detail ? <p className="mt-0.5 text-xs break-words text-muted-foreground">{toast.detail}</p> : null}
                {action ? (
                  <Button size="xs" variant={failed ? "destructive" : "secondary"} className="mt-2" onClick={() => onOpen(toast)}>
                    {action}
                  </Button>
                ) : null}
              </div>
              <Button size="icon-xs" variant="ghost" aria-label={`Dismiss: ${toast.title}`} onClick={() => onDismiss(toast.key)}>
                <X />
              </Button>
            </div>
          </div>
        );
      })}
      {collapsed.length ? (
        <div
          data-testid="toast-pill"
          className="pointer-events-auto flex h-8 max-w-full min-w-0 items-center gap-1 rounded-full border bg-popover py-1 pr-1 pl-3 text-xs text-popover-foreground shadow-md ring-1 ring-primary/20 animate-in fade-in-0 duration-300 motion-reduce:animate-none"
        >
          {showing ? (
            <>
              <span className="truncate text-muted-foreground">+{collapsed.length} more</span>
              <Button size="xs" variant="ghost" className="shrink-0" onClick={onDismissAll}>Dismiss all</Button>
            </>
          ) : single ? (
            <>
              <span className={cn("min-w-0 truncate", single.tone === "error" && "text-destructive")} title={single.title}>{pillLabel(collapsed)}</span>
              {singleAction ? (
                <>
                  <span className="shrink-0 text-muted-foreground" aria-hidden>·</span>
                  <Button size="xs" variant="ghost" className="shrink-0" onClick={() => onOpen(single)}>{singleAction}</Button>
                </>
              ) : null}
              <Button size="icon-xs" variant="ghost" className="shrink-0" aria-label={`Dismiss: ${single.title}`} onClick={() => onDismiss(single.key)}>
                <X />
              </Button>
            </>
          ) : (
            <>
              <span className="truncate">{pillLabel(collapsed)}</span>
              <span className="shrink-0 text-muted-foreground" aria-hidden>·</span>
              <Button size="xs" variant="ghost" className="shrink-0" onClick={onShow}>Show</Button>
              <Button size="icon-xs" variant="ghost" className="shrink-0" aria-label="Dismiss all" onClick={onDismissAll}>
                <X />
              </Button>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

type StackAction =
  | { type: "sync"; toasts: readonly JobToast[]; now: number }
  | { type: "enter" | "leave" | "focus" | "blur" | "show" | "tick"; now: number };

function reduceStack(state: StackState & { now: number }, action: StackAction): StackState & { now: number } {
  const { now } = action;
  switch (action.type) {
    case "sync":
      return { ...syncStack(state, action.toasts, now), now };
    case "enter":
      return { ...enterStack(state, now), now };
    case "leave":
      return { ...leaveStack(state, now), now };
    case "focus":
      return { ...focusStack(state, now), now };
    case "blur":
      return { ...blurStack(state, now), now };
    case "show":
      return { ...showStack(state, now), now };
    case "tick":
      return { ...state, now };
  }
}

export interface ToastStackProps extends ToastHandlers {
  toasts: readonly JobToast[];
  /** The element whose tab bar the stack sits under (the workspace), measured on resize and scroll. */
  anchorRef?: RefObject<HTMLElement | null>;
}

/** The stack with its timing: arrive full size, collapse after eight seconds, hover and focus hold it. */
export function ToastStack({ toasts, anchorRef, ...handlers }: ToastStackProps) {
  const [state, dispatch] = useReducer(reduceStack, undefined, () => ({ ...EMPTY_STACK, now: Date.now() }));
  const anchor = useStackAnchor(anchorRef);

  useEffect(() => {
    dispatch({ type: "sync", toasts, now: Date.now() });
  }, [toasts]);

  const view = stackView(toasts, state, state.now);
  useEffect(() => {
    if (view.nextChange === null) return;
    const timer = setTimeout(() => dispatch({ type: "tick", now: Date.now() }), Math.max(0, view.nextChange - Date.now()) + 20);
    return () => clearTimeout(timer);
  }, [view.nextChange]);

  if (!toasts.length) return null;
  return (
    <ToastStackView
      {...handlers}
      view={view}
      showing={state.showing}
      anchor={anchor}
      onShow={() => dispatch({ type: "show", now: Date.now() })}
      onPointerEnter={() => dispatch({ type: "enter", now: Date.now() })}
      onPointerLeave={() => dispatch({ type: "leave", now: Date.now() })}
      onFocus={() => dispatch({ type: "focus", now: Date.now() })}
      onBlur={(event) => {
        // Focus moving between the stack's own buttons keeps it held.
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        dispatch({ type: "blur", now: Date.now() });
      }}
    />
  );
}

/**
 * Measures where the stack goes: centered on the workspace, just below its tab bar (the element's
 * first `[role=tablist]`), kept inside the viewport. Re-measured on resize and scroll.
 */
function useStackAnchor(anchorRef: RefObject<HTMLElement | null> | undefined): { top: number; left: number; width: number } | null {
  const [anchor, setAnchor] = useState<{ top: number; left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const element = anchorRef?.current;
    if (!element) return;
    const measure = () => {
      const box = element.getBoundingClientRect();
      const tabs = element.querySelector('[role="tablist"]')?.getBoundingClientRect();
      const next = stackAnchor(box, tabs ? tabs.bottom : box.top, window.innerWidth);
      setAnchor((current) => (current && current.top === next.top && current.left === next.left && current.width === next.width ? current : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [anchorRef]);
  return anchor;
}

export interface JobToasts {
  toasts: JobToast[];
  /** Hand to `useJobPolling`: reads every poll for finished jobs. */
  onView(view: ToastJobsView): void;
  /** Watches jobs the gate just submitted, so one that finished before the next poll still toasts. */
  watch(jobIds: readonly string[]): void;
  /** Adds toasts made elsewhere (what the assistant saved). */
  add(incoming: readonly JobToast[]): void;
  dismiss(key: string): void;
  dismissAll(): void;
}

/**
 * The toasts of one project page. `project` returns the latest project (the view and its content
 * type) when a poll arrives, or null before it has loaded.
 */
export function useJobToasts(project: () => ToastProject | null): JobToasts {
  const [toasts, setToasts] = useState<JobToast[]>([]);
  const [unread, setUnread] = useState(0);
  const watched = useRef<ToastWatch>(EMPTY_WATCH);
  const unreadKeys = useRef(new Set<string>());

  const add = useCallback((incoming: readonly JobToast[]) => {
    if (!incoming.length) return;
    setToasts((existing) => addToasts(existing, incoming));
    // Unread counts toasts, not jobs: four one-still jobs for one beat are one toast.
    if (document.visibilityState === "hidden") {
      for (const toast of incoming) unreadKeys.current.add(toast.key);
      setUnread(unreadKeys.current.size);
    }
  }, []);

  const onView = useCallback(
    (view: ToastJobsView) => {
      const seen = observePoll(watched.current, view);
      watched.current = seen.watch;
      const current = project();
      if (!current) return;
      add([...seen.jobs.map((job) => toastFor(job, current)), ...seen.chains.map((chain) => chainToastFor(chain, current))]);
    },
    [project, add],
  );

  const watch = useCallback((jobIds: readonly string[]) => {
    watched.current = watchSubmitted(watched.current, jobIds);
  }, []);
  const dismiss = useCallback((key: string) => setToasts((existing) => existing.filter((toast) => toast.key !== key)), []);
  const dismissAll = useCallback(() => setToasts([]), []);

  useEffect(() => {
    document.title = titleWithCount(document.title, unread);
  }, [unread]);

  useEffect(() => {
    const seen = () => {
      if (document.visibilityState !== "visible") return;
      unreadKeys.current.clear();
      setUnread(0);
    };
    document.addEventListener("visibilitychange", seen);
    return () => {
      document.removeEventListener("visibilitychange", seen);
      document.title = titleWithCount(document.title, 0);
    };
  }, []);

  return { toasts, onView, watch, add, dismiss, dismissAll };
}
