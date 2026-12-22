/**
 * The read and recording steps of an Ad's recording panel (D22), as views: what each step says and
 * offers for the state the project view carries (`summaries[].recording`). The Export tab's
 * `CutawaysPanel` holds the state and the requests; these only draw it, so every state can be
 * rendered on its own.
 * @packageDocumentation
 */
"use client";

import { Clapperboard, Mic } from "lucide-react";
import { useId, useRef } from "react";
import { CandidateGrid } from "@/components/cards/candidate-grid";
import type { PendingTile } from "@/components/project/project-context";
import { Notice } from "@/components/shell/page-header";
import { Badge } from "@creator-lab/ui/badge";
import { Button } from "@creator-lab/ui/button";
import { type ReadStepState, type RecordingStepCopy, readStepCopy, voiceName } from "@/lib/client/recording";
import type { Asset } from "@/lib/client/types";

/** A step's error: the server's sentence, announced, with the id its controls point to. */
function StepError({ id, message }: { id: string; message: string | null }) {
  if (!message) return null;
  return (
    <div id={id}>
      <Notice>{message}</Notice>
    </div>
  );
}

export interface ReadStepProps {
  state: Exclude<ReadStepState, { kind: "none" }>;
  reads: Asset[];
  pending: PendingTile[];
  approvedId: string | null;
  busy: boolean;
  /** A refusal of the last request (making or approving a read), shown at this step. */
  error: string | null;
  onMake: () => void;
  onApprove: (asset: Asset) => Promise<void>;
}

/** Step 1: the read, every line of the Ad in the character's voice, approved before the recording. */
export function ReadStep({ state, reads, pending, approvedId, busy, error, onMake, onApprove }: ReadStepProps) {
  const id = useId();
  const headingId = `${id}-heading`;
  const errorId = `${id}-error`;
  const copy = readStepCopy(state);
  const voice = state.kind === "approved" ? (state.readVoice ?? state.voice) : state.voice;
  const leads = state.kind === "empty" || state.kind === "stale";
  const section = useRef<HTMLElement>(null);
  // After "Approve this read" (D29): the recording step's main button, the next action.
  const nextAction = () => section.current?.parentElement?.querySelector<HTMLButtonElement>('[data-testid="recording-step"] button') ?? null;
  return (
    <section ref={section} className="space-y-2 rounded-lg border bg-card p-3" aria-labelledby={headingId} data-testid="read-step">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={headingId} className="text-sm font-medium">
          1. The read
        </h3>
        {voice ? <Badge variant="secondary">{voiceName(voice)}</Badge> : null}
        {state.kind === "approved" ? <Badge className="bg-emerald-600 text-white">Approved</Badge> : null}
      </div>
      {state.kind === "stale" ? (
        <Notice tone="warn">{copy.status}</Notice>
      ) : (
        <p className="text-xs text-muted-foreground" role="status">
          {copy.status}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant={leads ? "default" : "outline"} disabled={busy} onClick={onMake} aria-describedby={error ? errorId : undefined}>
          <Mic /> {copy.action}
        </Button>
      </div>
      <StepError id={errorId} message={error} />
      <CandidateGrid assets={reads} pending={pending} approvedId={approvedId} approveLabel="Approve this read" onApprove={onApprove} compact className="lg:grid-cols-3" approveDescribedBy={error ? errorId : undefined} focusAfterApprove={[nextAction]} />
    </section>
  );
}

export interface RecordingStepProps {
  copy: RecordingStepCopy;
  /** Numbered "2." after a read step, unnumbered when the panel has none. */
  numbered: boolean;
  busy: boolean;
  error: string | null;
  onPrimary: () => void;
  onSecondary: () => void;
  /** The candidates grid and anything else under the buttons. */
  children?: React.ReactNode;
}

/** Step 2 (or the only step): the talking recording, and which voice it carries. */
export function RecordingStep({ copy, numbered, busy, error, onPrimary, onSecondary, children }: RecordingStepProps) {
  const id = useId();
  const headingId = `${id}-heading`;
  const errorId = `${id}-error`;
  const described = error ? errorId : undefined;
  return (
    <section className="space-y-2 rounded-lg border bg-card p-3" aria-labelledby={headingId} data-testid="recording-step">
      <h3 id={headingId} className="text-sm font-medium">
        {numbered ? "2. The recording" : "The talking recording"}
      </h3>
      {copy.status ? <p className="text-xs text-muted-foreground">{copy.status}</p> : null}
      {copy.approved ? <Notice tone="ok">{copy.approved}</Notice> : null}
      <div className="flex flex-wrap gap-2">
        {copy.primary ? (
          <Button size="sm" variant={copy.approved ? "outline" : "default"} disabled={busy} onClick={onPrimary} aria-describedby={described}>
            <Clapperboard /> {copy.primary}
          </Button>
        ) : null}
        {copy.secondary ? (
          <Button size="sm" variant="outline" disabled={busy} onClick={onSecondary} aria-describedby={described}>
            {copy.secondary}
          </Button>
        ) : null}
      </div>
      <StepError id={errorId} message={error} />
      {children}
    </section>
  );
}
