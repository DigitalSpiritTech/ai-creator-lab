/**
 * Polls a project's jobs route every two seconds while it has unfinished jobs, and calls `onChange`
 * when the set of unfinished jobs changes (a job finished or a new one started). Stops when idle;
 * `kick()` restarts it after a submit. A chained recording that is still going keeps it polling
 * between its segments, and `onView` sees every poll (the finished-job toasts read it).
 * @packageDocumentation
 */
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getJson } from "@/lib/client/api";
import { shouldPoll } from "@/lib/client/format";
import type { ToastJobsView } from "@/lib/client/job-toasts";
import type { Job } from "@/lib/client/types";

export const POLL_INTERVAL_MS = 2000;

/** Whether a chained recording is still going (between segments no job is unfinished). */
export function chainGoing(view: ToastJobsView): boolean {
  return (view.chains ?? []).some((chain) => chain.status === "running" || chain.status === "stitching");
}

export function useJobPolling(projectId: string, onChange: () => void, onView?: (view: ToastJobsView) => void): { unfinished: Job[]; recent: Job[]; kick: () => void } {
  const [view, setView] = useState<ToastJobsView>({ unfinished: [], recent: [] });
  const [active, setActive] = useState(true);
  const signature = useRef("");
  const changed = useRef(onChange);
  const viewed = useRef(onView);
  useEffect(() => {
    changed.current = onChange;
    viewed.current = onView;
  }, [onChange, onView]);

  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      try {
        const next = await getJson<ToastJobsView>(`/api/projects/${projectId}/jobs`);
        if (stopped) return;
        setView(next);
        viewed.current?.(next);
        const key = next.unfinished.map((job) => `${job.id}:${job.status}`).join(",");
        if (key !== signature.current) {
          signature.current = key;
          changed.current();
        }
        if (!shouldPoll(next.unfinished) && !chainGoing(next)) {
          setActive(false);
          return;
        }
      } catch {
        // Keep polling through transient errors.
      }
      if (!stopped) timer = setTimeout(tick, POLL_INTERVAL_MS);
    };
    void tick();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [projectId, active]);

  const kick = useCallback(() => setActive(true), []);
  return { unfinished: view.unfinished, recent: view.recent, kick };
}
