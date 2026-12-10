/**
 * The finished-generation toasts: a stack at the top center of the window, newest first, one toast per place
 * a result landed ("4 stills ready for beat 2"), each with a button to that panel. Toasts stay until
 * dismissed, because the person was looking elsewhere when the job finished. While the tab is
 * hidden, the page title counts the unread ones.
 * @packageDocumentation
 */
"use client";

import { AlertCircle, CheckCircle2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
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
  visibleToasts,
  watchSubmitted,
} from "@/lib/client/job-toasts";

export interface ToastStackProps {
  toasts: readonly JobToast[];
  /** Follows a toast's link (and dismisses it). */
  onOpen(toast: JobToast): void;
  onDismiss(key: string): void;
  onDismissAll(): void;
}

/** The stack itself; no state of its own. */
export function ToastStack({ toasts, onOpen, onDismiss, onDismissAll }: ToastStackProps) {
  const { shown, hidden } = visibleToasts(toasts);
  return (
    <div
      className="pointer-events-none fixed top-4 left-1/2 z-50 flex w-96 max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-col gap-2"
      role="status"
      aria-live="polite"
      aria-label="Finished generations"
      data-testid="toast-stack"
    >
      {[...shown].reverse().map((toast) => {
        const failed = toast.tone === "error";
        const Icon = failed ? AlertCircle : CheckCircle2;
        return (
          <div
            key={toast.key}
            data-testid="job-toast"
            data-tone={toast.tone}
            className={cn(
              "pointer-events-auto rounded-xl border bg-popover p-3 text-sm text-popover-foreground shadow-lg ring-1 ring-primary/20 animate-in fade-in-0 slide-in-from-top-4 duration-300 motion-reduce:animate-none",
              failed && "border-destructive/40 ring-destructive/30",
            )}
          >
            <div className="flex items-start gap-2">
              <Icon className={cn("mt-0.5 size-4 shrink-0", failed ? "text-destructive" : "text-emerald-600 dark:text-emerald-400")} aria-hidden />
              <div className="min-w-0 flex-1">
                <p className={cn("font-medium", failed && "text-destructive")}>{toast.title}</p>
                {toast.detail ? <p className="mt-0.5 text-xs text-muted-foreground">{toast.detail}</p> : null}
                {toast.destination ? (
                  <Button size="xs" variant={failed ? "destructive" : "secondary"} className="mt-2" onClick={() => onOpen(toast)}>
                    View in {toast.destination.panelTitle}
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
      {hidden ? (
        <div className="pointer-events-auto flex items-center justify-between gap-2 rounded-lg border bg-popover px-3 py-1.5 text-xs text-muted-foreground shadow-sm">
          <span>+{hidden} more</span>
          <Button size="xs" variant="ghost" onClick={onDismissAll}>Dismiss all</Button>
        </div>
      ) : null}
    </div>
  );
}

export interface JobToasts {
  toasts: JobToast[];
  /** Hand to `useJobPolling`: reads every poll for finished jobs. */
  onView(view: ToastJobsView): void;
  /** Watches jobs the gate just submitted, so one that finished before the next poll still toasts. */
  watch(jobIds: readonly string[]): void;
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

  const onView = useCallback(
    (view: ToastJobsView) => {
      const seen = observePoll(watched.current, view);
      watched.current = seen.watch;
      const current = project();
      if (!current || (!seen.jobs.length && !seen.chains.length)) return;
      const incoming = [...seen.jobs.map((job) => toastFor(job, current)), ...seen.chains.map((chain) => chainToastFor(chain, current))];
      setToasts((existing) => addToasts(existing, incoming));
      // Unread counts toasts, not jobs: four one-still jobs for one beat are one toast.
      if (document.visibilityState === "hidden") {
        for (const toast of incoming) unreadKeys.current.add(toast.key);
        setUnread(unreadKeys.current.size);
      }
    },
    [project],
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

  return { toasts, onView, watch, dismiss, dismissAll };
}
