/**
 * An episode's talking beat on the shots board (D25, after A48): the read of the beat's line in its
 * speaker's voice as its own step, approved on its own, then the clip made from it. The state comes
 * from `get_project_state.summaries[].beatVoices`; the words and requests from
 * `lib/client/beat-voice.ts`. The pattern is the Ad's recording with a read (`recording-steps.tsx`).
 *
 * `BeatReadStep` and `BeatClipStep` only draw a state, so each can be rendered on its own;
 * `BeatVoiceSteps` holds the requests and the errors.
 * @packageDocumentation
 */
"use client";

import Link from "next/link";
import { Clapperboard, Mic, Settings, UserRound } from "lucide-react";
import { useId, useRef, useState } from "react";
import { MICRODRAMA_PANELS } from "@creator-lab/content-microdrama";
import type { PanelHost } from "@creator-lab/core/registry";
import type { ContentPiece, Shot } from "@creator-lab/core/domain/content";
import { CandidateGrid } from "@/components/cards/candidate-grid";
import { useRecipeOptions } from "@/components/cards/recipe-picker";
import { type PendingTile, pendingTiles, useProject } from "@/components/project/project-context";
import { Notice } from "@/components/shell/page-header";
import { Badge } from "@creator-lab/ui/badge";
import { Button } from "@creator-lab/ui/button";
import { callTool, errorMessage } from "@/lib/client/api";
import {
  type BeatClipCopy,
  type BeatReadCopy,
  type BeatVoice,
  VOICE_FIX_COPY,
  type VoiceFix,
  OUT_OF_DATE,
  approveBeatRead,
  beatClipCopy,
  beatReadCopy,
  clipOutOfDate,
  hostedReader,
  plain,
  proposeBeatClip,
  proposeBeatRead,
  readOutOfDate,
  readSource,
  speakerName,
} from "@/lib/client/beat-voice";
import { type FocusTarget, busyProps } from "@/lib/client/focus";
import { characterAnchorId } from "@/lib/client/microdrama";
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

export interface BeatReadStepProps {
  beat: BeatVoice;
  copy: BeatReadCopy;
  reads: Asset[];
  pending: PendingTile[];
  busy: boolean;
  error: string | null;
  onMake: () => void;
  onApprove: (asset: Asset) => Promise<void>;
  /** Opens the Assets tab at the speaker (a series' panel host), when there is one. */
  onOpenAssets?: () => void;
  /** Where focus goes once a read is approved and its Approve is gone (D29): the clip step's next action. */
  focusAfterApprove?: FocusTarget[];
}

/** The mark on a candidate the server says is out of date: a badge and its sentence. */
export function OutOfDate({ problem }: { problem: string | null }) {
  if (!problem) return null;
  return (
    <div className="space-y-1" data-testid="candidate-out-of-date">
      <Badge variant="outline">{OUT_OF_DATE}</Badge>
      <p className="text-xs text-muted-foreground">{problem}</p>
    </div>
  );
}

/** The fix for a voice that cannot read here, or none at all: Settings (a Comfy key) and the Assets tab (a voice, a sample). */
function VoiceFixes({ fix, name, onOpenAssets, describedBy }: { fix: VoiceFix; name: string; onOpenAssets?: () => void; describedBy: string }) {
  if (!fix) return null;
  return (
    <>
      {fix === "settings_or_assets" ? (
        <Button asChild size="sm" variant="outline">
          <Link href="/settings" aria-describedby={describedBy}>
            <Settings /> {VOICE_FIX_COPY.settings}
          </Link>
        </Button>
      ) : null}
      {onOpenAssets ? (
        <Button size="sm" variant="outline" onClick={onOpenAssets} aria-describedby={describedBy}>
          <UserRound /> {VOICE_FIX_COPY.assets(name)}
        </Button>
      ) : null}
    </>
  );
}

/** Step 1: the read, the beat's line as written in its speaker's voice, approved before the clip. */
export function BeatReadStep({ beat, copy, reads, pending, busy, error, onMake, onApprove, onOpenAssets, focusAfterApprove }: BeatReadStepProps) {
  const id = useId();
  const headingId = `${id}-heading`;
  const statusId = `${id}-status`;
  const errorId = `${id}-error`;
  const source = readSource(beat);
  const n = beat.beatIndex;
  const leads = beat.read.state === "none" || beat.read.state === "stale";
  const described = [statusId, error ? errorId : ""].filter(Boolean).join(" ");
  return (
    <section className="space-y-2 rounded-lg border bg-card p-3" aria-labelledby={headingId} data-testid="beat-read-step" data-state={beat.read.state} data-voice={beat.voice.source}>
      <div className="flex flex-wrap items-center gap-2">
        <h4 id={headingId} className="text-sm font-medium">
          1. The read<span className="sr-only"> of beat {n}</span>
        </h4>
        {source.badge ? <Badge variant="secondary">{source.badge}</Badge> : null}
        {beat.read.state === "approved" ? <Badge className="bg-emerald-600 text-white">Approved</Badge> : null}
        {beat.read.state === "stale" ? <Badge variant="outline">Out of date</Badge> : null}
      </div>
      {beat.voice.source === "hosted" || beat.voice.source === "sample" ? <p className="text-xs text-muted-foreground" data-testid="read-source">{source.line}</p> : null}
      <div id={statusId}>
        {copy.tone === "muted" ? (
          <p className="text-xs text-muted-foreground" role="status">
            {copy.status}
          </p>
        ) : (
          <Notice tone={copy.tone}>{copy.status}</Notice>
        )}
      </div>
      {source.fix === "settings_or_assets" ? <p className="text-xs text-muted-foreground">{VOICE_FIX_COPY.settingsHint}</p> : null}
      <div className="flex flex-wrap gap-2">
        {copy.action ? (
          <Button size="sm" variant={leads ? "default" : "outline"} {...busyProps(busy)} onClick={() => !busy && onMake()} aria-describedby={described}>
            <Mic /> {copy.action}
            <span className="sr-only"> for beat {n}</span>
          </Button>
        ) : null}
        <VoiceFixes fix={source.fix} name={speakerName(beat)} onOpenAssets={onOpenAssets} describedBy={statusId} />
      </div>
      <StepError id={errorId} message={error} />
      {reads.length || pending.length ? (
        // A read the server says was made for another line or speaker is refused at approval, so it is
        // marked with the server's sentence and offers no Approve: the way on is a new read.
        <CandidateGrid
          assets={reads}
          pending={pending}
          approvedId={beat.read.assetId}
          approveLabel="Approve this read"
          onApprove={onApprove}
          canApprove={(asset) => readOutOfDate(beat, asset.id) === null}
          extra={(asset) => <OutOfDate problem={readOutOfDate(beat, asset.id)} />}
          compact
          className="lg:grid-cols-3"
          approveDescribedBy={error ? errorId : undefined}
          focusAfterApprove={focusAfterApprove}
        />
      ) : null}
    </section>
  );
}

export interface BeatClipStepProps {
  beatIndex: number;
  copy: BeatClipCopy;
  busy: boolean;
  error: string | null;
  onPrimary: () => void;
  onSecondary: () => void;
  /** Shown when the speaker has no voice: the way to give them one. */
  onOpenAssets?: () => void;
  speaker?: string;
  /** The step's main button, for focus after an approval (D29). */
  primaryRef?: React.Ref<HTMLButtonElement>;
  /** The step's word on the approved clip (or its status line), for focus after a clip approval (D29). */
  outcomeRef?: React.Ref<HTMLDivElement>;
  /** The clip candidates under the buttons; `errorId` is the id a refused approval is shown under. */
  children?: React.ReactNode | ((errorId: string | undefined) => React.ReactNode);
}

/** Step 2: the clip, from the approved read, or in the model's own voice on purpose. */
export function BeatClipStep({ beatIndex, copy, busy, error, onPrimary, onSecondary, onOpenAssets, speaker, primaryRef, outcomeRef, children }: BeatClipStepProps) {
  const id = useId();
  const headingId = `${id}-heading`;
  const statusId = `${id}-status`;
  const reasonId = `${id}-reason`;
  const errorId = `${id}-error`;
  const outOfDateId = `${id}-out-of-date`;
  const primaryReason = copy.primary.disabledReason;
  // A reason that is not already the status line is said beside the buttons.
  const reason = primaryReason && primaryReason !== copy.status ? primaryReason : null;
  // The reason beside the buttons is the main button's; a control points to it only when it is its own reason too.
  const describe = (disabledReason: string | null) => [copy.outOfDate ? outOfDateId : "", statusId, reason && disabledReason === reason ? reasonId : "", error ? errorId : ""].filter(Boolean).join(" ");
  return (
    <section className="space-y-2 rounded-lg border bg-card p-3" aria-labelledby={headingId} data-testid="beat-clip-step">
      <div className="flex flex-wrap items-center gap-2">
        <h4 id={headingId} className="text-sm font-medium">
          2. The clip<span className="sr-only"> of beat {beatIndex}</span>
        </h4>
        {copy.outOfDate ? <Badge variant="outline">{OUT_OF_DATE}</Badge> : null}
      </div>
      {copy.outOfDate ? (
        // The approved clip keeps its approval but stands for the beat no more (A53): the server's
        // sentence first, then the way out, the step's main button.
        <div id={outOfDateId} data-testid="clip-out-of-date">
          <Notice tone="warn">{copy.outOfDate}</Notice>
        </div>
      ) : null}
      {/* Focus lands here after a clip approval (D29): the approved clip's line and the status. Not in the tab order. */}
      <div ref={outcomeRef} tabIndex={-1} className="space-y-2 rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50" data-testid="clip-outcome">
        <p id={statusId} className="text-xs text-muted-foreground">
          {copy.status}
        </p>
        {copy.approved ? <Notice tone="ok">{copy.approved}</Notice> : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button ref={primaryRef} size="sm" variant={copy.approved ? "outline" : "default"} disabled={!!primaryReason} {...busyProps(busy)} onClick={() => !busy && onPrimary()} aria-describedby={describe(primaryReason)}>
          <Clapperboard /> {copy.primary.label}
          <span className="sr-only"> for beat {beatIndex}</span>
        </Button>
        {copy.secondary ? (
          <Button size="sm" variant="outline" disabled={!!copy.secondary.disabledReason} {...busyProps(busy)} onClick={() => !busy && onSecondary()} aria-describedby={describe(copy.secondary.disabledReason)}>
            {copy.secondary.label}
            <span className="sr-only"> for beat {beatIndex}</span>
          </Button>
        ) : onOpenAssets && speaker ? (
          <Button size="sm" variant="outline" onClick={onOpenAssets} aria-describedby={statusId}>
            <UserRound /> {VOICE_FIX_COPY.assets(speaker)}
          </Button>
        ) : null}
        {reason ? (
          <span id={reasonId} className="text-xs text-muted-foreground" data-testid="clip-disabled-reason">
            {reason}
          </span>
        ) : null}
      </div>
      <StepError id={errorId} message={error} />
      {typeof children === "function" ? children(error ? errorId : undefined) : children}
    </section>
  );
}

/** Both steps for one talking beat of an episode, with their requests. */
export function BeatVoiceSteps({ beat, shot, content, assets, host }: { beat: BeatVoice; shot: Shot; content: ContentPiece; assets: Map<string, Asset>; host?: PanelHost }) {
  const { projectId, view, jobs, propose, refresh } = useProject();
  const [busy, setBusy] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [clipError, setClipError] = useState<string | null>(null);
  const clipPrimary = useRef<HTMLButtonElement>(null);
  const clipOutcome = useRef<HTMLDivElement>(null);
  const title = (id: string) => view.recipes[id] ?? id;
  const forSlot = (slot: "clip" | "voice") =>
    pendingTiles(jobs, (target) => target.kind === "shot" && target.contentId === content.id && target.beatIndex === shot.beatIndex && target.slot === slot, title);
  const readPending = forSlot("voice");
  const clipPending = forSlot("clip");
  const pick = (ids: readonly string[]) => ids.map((assetId) => assets.get(assetId)).filter((asset): asset is Asset => !!asset);
  const reads = pick(beat.read.candidateIds);
  const clips = pick(shot.clip.state === "empty" ? [] : shot.clip.candidateIds);
  // Only where the server still says a hosted voice cannot be read here: a recipe that fits it when named for the run (the mock, with MOCK_RECIPES=1).
  const unavailable = beat.voice.source === "unavailable" && !!beat.voice.hosted;
  const { view: readers } = useRecipeOptions(unavailable ? projectId : undefined, { capability: "text_to_speech", references: 0, voiceId: beat.voice.hosted?.id }, unavailable);
  const reader = unavailable && readers ? hostedReader(readers) : null;
  const readCopy = beatReadCopy(beat, reader);
  const clipCopy = beatClipCopy(beat, { stillApproved: shot.still.state === "approved", hasCandidates: clips.length > 0 || clipPending.length > 0 });
  const speaker = beat.speaker;
  const openAssets =
    host && speaker
      ? () => {
          host.openPanel(MICRODRAMA_PANELS.assets);
          // The Assets tab renders on the next frame; then its character section is brought into view.
          requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById(characterAnchorId(speaker.characterId))?.scrollIntoView({ block: "start" })));
        }
      : undefined;

  async function makeRead() {
    setBusy(true);
    setReadError(null);
    try {
      propose(await proposeBeatRead(projectId, content.id, beat.beatIndex, reader?.id), "workspace");
    } catch (cause) {
      setReadError(plain(errorMessage(cause)));
    } finally {
      setBusy(false);
    }
  }

  async function approveRead(asset: Asset) {
    setReadError(null);
    const result = await approveBeatRead(projectId, content.id, beat.beatIndex, asset.id);
    if (!result.ok) setReadError(result.message);
    await refresh();
  }

  async function makeClip(ownVoice: boolean) {
    setBusy(true);
    setClipError(null);
    try {
      propose(await proposeBeatClip(projectId, content, beat.beatIndex, ownVoice), "workspace");
    } catch (cause) {
      setClipError(plain(errorMessage(cause)));
    } finally {
      setBusy(false);
    }
  }

  async function approveClip(asset: Asset) {
    setClipError(null);
    try {
      await callTool("approve", { kind: "clip", contentId: content.id, beatIndex: beat.beatIndex, assetId: asset.id }, projectId);
    } catch (cause) {
      setClipError(plain(errorMessage(cause)));
    }
    await refresh();
  }

  const showRead = beat.voice.source !== "none" || beat.read.state !== "none" || reads.length > 0 || readPending.length > 0;
  return (
    <div className="mt-3 space-y-3" data-testid="beat-voice-steps">
      {showRead ? (
        <BeatReadStep beat={beat} copy={readCopy} reads={reads} pending={readPending} busy={busy} error={readError} onMake={() => void makeRead()} onApprove={approveRead} onOpenAssets={openAssets} focusAfterApprove={[() => clipPrimary.current, () => clipOutcome.current]} />
      ) : (
        <section className="space-y-2 rounded-lg border border-dashed p-3" aria-label={`Voice for beat ${beat.beatIndex}`} data-testid="beat-no-voice">
          <p className="text-xs text-muted-foreground">{readSource(beat).line}</p>
        </section>
      )}
      <BeatClipStep
        beatIndex={beat.beatIndex}
        copy={clipCopy}
        busy={busy}
        error={clipError}
        onPrimary={() => void makeClip(false)}
        onSecondary={() => void makeClip(true)}
        onOpenAssets={showRead ? undefined : openAssets}
        speaker={speaker?.name}
        primaryRef={clipPrimary}
        outcomeRef={clipOutcome}
      >
        {(errorId: string | undefined) =>
          clips.length || clipPending.length ? (
            <CandidateGrid
              assets={clips}
              pending={clipPending}
              approvedId={shot.clip.state === "approved" ? shot.clip.assetId : null}
              onApprove={approveClip}
              // A clip the server says was made from a read that no longer matches is refused at approval, so it offers no Approve.
              canApprove={(asset) => clipOutOfDate(beat, asset.id) === null}
              extra={(asset) => <OutOfDate problem={clipOutOfDate(beat, asset.id)} />}
              format={content.format}
              className="lg:grid-cols-4"
              approveDescribedBy={errorId}
              focusAfterApprove={[() => clipOutcome.current]}
            />
          ) : null
        }
      </BeatClipStep>
    </div>
  );
}
