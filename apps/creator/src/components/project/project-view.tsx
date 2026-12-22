/**
 * The project page: chat (or manual mode) on the left, the workspace on the right with the panels
 * of the project's content type (from the plugin registry; for the Ad: Documents, Script, Shots,
 * Assets, and Export), a job strip while generations run, and a toast for each finished generation
 * that links to where its result landed.
 * @packageDocumentation
 */
"use client";

import { Loader2, MessageSquare, SlidersHorizontal } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PanelHost } from "@creator-lab/core/registry";
import { ChatPanel, proposalAutoApproves } from "@/components/project/chat-panel";
import { ToastStack, useJobToasts } from "@/components/project/job-toasts";
import { ManualPanel } from "@/components/project/manual-panel";
import { type ChatItem, ProjectContext, type ProjectContextValue, localId } from "@/components/project/project-context";
import { WorkspacePanels } from "@/components/project/workspace-panels";
import { Notice } from "@/components/shell/page-header";
import { Button } from "@creator-lab/ui/button";
import { useLoad } from "@/lib/client/use-load";
import { assetUrl, callTool, errorMessage, getJson, isProposal } from "@/lib/client/api";
import { describeJobStatus, describeTarget } from "@/lib/client/format";
import type { ProjectView as ProjectViewData } from "@/lib/client/types";
import { type StoredMessage, historyToItems } from "@/lib/client/chat";
import { type FocusedBeat, type FocusedDocument, type JobToast, type ToastProject, openDestination } from "@/lib/client/job-toasts";
import { proposalCardId, proposalToastFor, toolToastFor, waitingProposals } from "@/lib/client/tool-toasts";
import { useJobPolling } from "@/lib/client/use-job-polling";
import { appPlugins } from "@/plugins/panels";
import { appLabel } from "@/plugins/registry";

/** How long a beat a toast linked to stays highlighted. */
const BEAT_HIGHLIGHT_MS = 2500;

export function ProjectView({ projectId, initialPanel = null }: { projectId: string; initialPanel?: string | null }) {
  const [view, setView] = useState<ProjectViewData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [items, setItems] = useState<ChatItem[]>([]);
  const [chosenPanel, setPanel] = useState<string | null>(initialPanel);
  const [mode, setMode] = useState<"chat" | "manual">("chat");
  const [selectedContentId, selectContent] = useState<string | null>(null);
  const [focusedBeat, setFocusedBeat] = useState<FocusedBeat | null>(null);
  const [focusedDocument, setFocusedDocument] = useState<FocusedDocument | null>(null);
  // Proposals approved, cancelled, or whose toast was dismissed: no "waiting" toast for them.
  const [settled, setSettled] = useState<ReadonlySet<string>>(() => new Set());
  const workspace = useRef<HTMLDivElement>(null);

  const refresh = useCallback(async () => {
    try {
      setView(await getJson<ProjectViewData>(`/api/projects/${projectId}`));
      setLoadError(null);
    } catch (cause) {
      setLoadError(errorMessage(cause));
    }
  }, [projectId]);

  useLoad(refresh);

  const loadHistory = useCallback(async () => {
    try {
      const { messages } = await getJson<{ messages: StoredMessage[] }>(`/api/projects/${projectId}/chat`);
      setItems((current) => (current.length ? current : historyToItems(messages)));
    } catch {
      // The transcript starts empty; the stored conversation still reaches the assistant.
    }
  }, [projectId]);
  useLoad(loadHistory);

  // The toasts read the latest project when a poll arrives.
  const latest = useRef<ToastProject | null>(null);
  useEffect(() => {
    latest.current = view ? { view, contentTypeId: appPlugins.contentTypeForApp(view.project.appId)?.id, registry: appPlugins } : null;
  }, [view]);
  const toastProject = useCallback(() => latest.current, []);
  const toasts = useJobToasts(toastProject);
  const jobs = useJobPolling(projectId, refresh, toasts.onView);
  const { kick } = jobs;
  const { watch, dismiss, add } = toasts;
  const submitted = useCallback(
    (jobIds?: readonly string[]) => {
      if (jobIds?.length) watch(jobIds);
      kick();
    },
    [watch, kick],
  );
  // The beat's highlight fades after a moment; the scroll happens once, when the row mounts or the nonce changes.
  const focusBeat = useCallback((focus: FocusedBeat) => {
    setFocusedBeat(focus);
    setTimeout(() => setFocusedBeat((current) => (current?.nonce === focus.nonce ? null : current)), BEAT_HIGHLIGHT_MS);
  }, []);
  const settle = useCallback((proposalId: string) => setSettled((current) => (current.has(proposalId) ? current : new Set([...current, proposalId]))), []);
  const toolFinished = useCallback(
    (turn: string, call: { id: string; name: string; input: unknown; output: unknown }) => {
      if (!view) return;
      const current = { view, contentTypeId: appPlugins.contentTypeForApp(view.project.appId)?.id, registry: appPlugins };
      const toast = toolToastFor(call.name, call.input, call.output, current, turn, call.id);
      if (toast) add([toast]);
    },
    [add, view],
  );
  const openToast = useCallback(
    (toast: JobToast) => {
      if (toast.review) {
        // The card stays; its toast goes away once the person approves or cancels it.
        setMode("chat");
        revealProposal(toast.review);
        return;
      }
      if (toast.destination) openDestination(toast.destination, { openPanel: setPanel, selectContent, focusBeat, focusDocument: setFocusedDocument });
      dismiss(toast.key);
    },
    [dismiss, focusBeat],
  );
  const dismissToast = useCallback(
    (key: string) => {
      const proposal = key.startsWith("proposal:") ? key.slice("proposal:".length) : null;
      if (proposal) settle(proposal);
      else dismiss(key);
    },
    [dismiss, settle],
  );

  const context = useMemo<ProjectContextValue | null>(
    () =>
      view && {
        projectId,
        view,
        refresh,
        propose: (proposal, source) => {
          setItems((current) =>
            current.some((item) => item.kind === "proposal" && item.proposal.id === proposal.id)
              ? current
              : [...current, { kind: "proposal", id: `proposal-${proposal.id}`, proposal, source }],
          );
          setMode("chat");
        },
        submitted,
        notify: (tone, text) => setItems((current) => [...current, { kind: "notice", id: localId("notice"), tone, text }]),
        jobs: { unfinished: jobs.unfinished, recent: jobs.recent },
        selectedContentId,
        selectContent,
        focusedBeat,
        focusedDocument,
        focusDocument: setFocusedDocument,
        toolFinished,
        proposalSettled: settle,
      },
    [projectId, view, refresh, submitted, jobs.unfinished, jobs.recent, selectedContentId, focusedBeat, focusedDocument, toolFinished, settle],
  );

  const contentTypeId = view ? appPlugins.contentTypeForApp(view.project.appId)?.id : undefined;
  // Until a tab is chosen, a project whose newest content piece was made in a mode (the Quick Ad)
  // opens on that mode's panel.
  const panel = chosenPanel ?? (view && contentTypeId ? modePanel(contentTypeId, view.contents[0]?.mode) : null);
  const notify = context?.notify;
  const propose = context?.propose;
  const host = useMemo<PanelHost | null>(
    () =>
      contentTypeId && notify && propose
        ? {
            projectId,
            contentTypeId,
            openPanel: setPanel,
            refresh,
            notify,
            // A panel's spending tool returns a proposal; it goes to the gate in the chat panel and
            // always waits for a click there, auto-approve or not.
            callTool: async <T,>(name: string, input: Record<string, unknown>) => {
              const output = await callTool<T>(name, input, projectId);
              if (isProposal(output)) propose(output, "panel");
              return output;
            },
            assetUrl: (assetId, options) => assetUrl(assetId, options),
          }
        : null,
    [projectId, contentTypeId, notify, propose, refresh],
  );

  if (!context) {
    return (
      <div className="p-8">
        {loadError ? (
          <Notice>
            {loadError} <Link className="underline" href="/projects">Back to projects</Link>
          </Notice>
        ) : (
          <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Loading project…</p>
        )}
      </div>
    );
  }

  const failed = jobs.recent.filter((job) => job.status === "failed");
  // Proposals waiting in the chat, as toasts: derived from the transcript, so approving or
  // cancelling a card (or dismissing its toast) is all it takes to clear one.
  const toastView = { view: context.view, contentTypeId, registry: appPlugins };
  const proposals = waitingProposals(
    items.filter((item): item is Extract<ChatItem, { kind: "proposal" }> => item.kind === "proposal"),
    (source) => proposalAutoApproves(context.view.autoApprove, source),
    settled,
  ).map((item) => proposalToastFor(item.proposal, toastView));
  const allToasts = [...toasts.toasts, ...proposals];
  const dismissAll = () => {
    toasts.dismissAll();
    for (const toast of proposals) if (toast.review) settle(toast.review);
  };

  return (
    <ProjectContext.Provider value={context}>
      <div className="flex h-screen min-h-0 flex-col">
        <header className="flex items-center justify-between gap-4 border-b px-5 py-3">
          <div className="min-w-0">
            <div className="text-xs text-muted-foreground"><Link href="/projects" className="hover:underline">Projects</Link> / {appLabel(context.view.project.appId, appPlugins)}</div>
            <h1 className="truncate text-lg font-semibold tracking-tight">{context.view.project.name}</h1>
          </div>
          {context.view.project.brief ? (
            <p className="line-clamp-2 max-w-xl text-xs text-muted-foreground">
              {context.view.project.brief.productSummary} · {context.view.project.brief.audience} · {context.view.project.brief.platforms.join(", ")} · {context.view.project.brief.tone}
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">No brief yet. Start in the chat.</p>
          )}
        </header>
        {jobs.unfinished.length || failed.length ? (
          <div className="flex flex-wrap items-center gap-3 border-b bg-muted/40 px-5 py-1.5 text-xs" role="status">
            {jobs.unfinished.length ? (
              <span className="flex items-center gap-1.5">
                <Loader2 className="size-3.5 animate-spin" aria-hidden />
                {jobs.unfinished.length} generation{jobs.unfinished.length === 1 ? "" : "s"} running
              </span>
            ) : null}
            {jobs.unfinished.slice(0, 4).map((job) => (
              <span key={job.id} className="text-muted-foreground">
                {describeTarget(job.request.target)}: {describeJobStatus(job.status)}
                {job.notice ? ` (${job.notice})` : ""}
              </span>
            ))}
            {failed.slice(0, 2).map((job) => (
              <span key={job.id} className="text-destructive">
                {describeTarget(job.request.target)} failed{job.status === "failed" ? `: ${job.error.message}` : ""}
              </span>
            ))}
          </div>
        ) : null}
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(340px,420px)_1fr]">
          <section className="flex min-h-0 flex-col border-r" aria-label={mode === "chat" ? "Chat" : "Manual mode"}>
            <div className="flex gap-1 border-b p-2" role="tablist">
              <Button size="sm" variant={mode === "chat" ? "secondary" : "ghost"} role="tab" aria-selected={mode === "chat"} onClick={() => setMode("chat")}>
                <MessageSquare /> Chat
              </Button>
              <Button size="sm" variant={mode === "manual" ? "secondary" : "ghost"} role="tab" aria-selected={mode === "manual"} onClick={() => setMode("manual")}>
                <SlidersHorizontal /> Manual
              </Button>
            </div>
            <div className="min-h-0 flex-1">
              {mode === "chat" ? <ChatPanel items={items} setItems={setItems} /> : <ManualPanel />}
            </div>
          </section>
          {/* The toasts sit top center of this column, just below its tab bar. */}
          <div ref={workspace} className="grid min-h-0 min-w-0">
            {contentTypeId && host ? (
              <WorkspacePanels contentTypeId={contentTypeId} active={panel} onSelect={setPanel} host={host} />
            ) : (
              <section className="p-5" aria-label="Workspace">
                <Notice>This project was made in {context.view.project.appId}, which is not installed here.</Notice>
              </section>
            )}
          </div>
        </div>
      </div>
      {allToasts.length ? <ToastStack toasts={allToasts} anchorRef={workspace} onOpen={openToast} onDismiss={dismissToast} onDismissAll={dismissAll} /> : null}
    </ProjectContext.Provider>
  );
}

/** Scrolls the chat to a proposal card and focuses its Approve button, once the chat has rendered it. */
function revealProposal(proposalId: string): void {
  requestAnimationFrame(() => {
    const card = document.getElementById(proposalCardId(proposalId));
    if (!card) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    card.scrollIntoView({ block: "center", behavior: still ? "auto" : "smooth" });
    card.querySelector<HTMLButtonElement>('[data-action="approve"]')?.focus({ preventScroll: true });
  });
}

/** The panel of a content type's mode, when `mode` is one of its registered modes. */
function modePanel(contentTypeId: string, mode: string | undefined): string | null {
  if (!mode) return null;
  return appPlugins.contentType(contentTypeId)?.modes.find((entry) => entry.id === mode)?.panel ?? null;
}
