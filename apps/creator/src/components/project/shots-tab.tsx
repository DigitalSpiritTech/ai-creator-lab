/**
 * Shots tab: one row per beat with its still and clip candidates, the approved still and clip,
 * status, and actions that ask for proposals (compose stills, make clip) through the gate. Each row
 * carries a `data-beat` anchor (and the id `beat-<piece>-<n>`); a finished-generation toast's link
 * scrolls its beat into view and highlights it.
 *
 * In an episode (and wherever a beat names its cast) each beat shows who is in frame and who speaks,
 * by name, and a two-person beat is marked. A talking beat of an episode makes its read in its
 * speaker's voice as its own step before the clip (`BeatVoiceSteps`, from the view's `beatVoices`),
 * in place of the clip and voice buttons an Ad's, a Video's, or a Short's beat has.
 * @packageDocumentation
 */
"use client";

import { ChevronDown, ChevronRight, Clapperboard, ImagePlus, Mic, UserRound } from "lucide-react";
import { plain } from "@/lib/client/plain";
import { useEffect, useRef, useState } from "react";
import { CandidateGrid } from "@/components/cards/candidate-grid";
import { AssetMedia } from "@/components/media/asset-media";
import { pendingTiles, selectedContent, useProject } from "@/components/project/project-context";
import { EmptyState, Notice } from "@/components/shell/page-header";
import { Badge } from "@creator-lab/ui/badge";
import { Button } from "@creator-lab/ui/button";
import { NativeSelect, NativeSelectOption } from "@creator-lab/ui/native-select";
import { callTool, errorMessage } from "@/lib/client/api";
import { assetKindInfo } from "@/lib/client/format";
import type { Asset, GenerationProposal } from "@/lib/client/types";
import { type ContentPiece, PIECE_LABELS, type Shot, type ShortPath, type Slot } from "@creator-lab/core/domain/content";
import type { ContentFormat } from "@creator-lab/core/domain/format";
import { GROUP_SHOTS_ABOVE, PATH_HINTS, aspectClass, formatSeconds, groupBySection, pieceTotals } from "@/lib/client/video";
import { MICRODRAMA_COPY, episodeLabel, episodeLength, episodeLengthWarning } from "@/lib/client/microdrama";
import { beatVoiceOf, episodeBeatStatus, outOfDateClips, readsNeededText } from "@/lib/client/beat-voice";
import { BeatVoiceSteps, OutOfDate } from "@/components/microdrama/beat-voice-steps";
import {
  VOICE_OVER_COPY,
  approvedVoiceOverProblem,
  voiceOverAction,
  voiceOverCandidateOutOfDate,
  voiceOverLine,
  voiceOverOf,
  voiceOverStatus,
  voiceOversOf,
  voiceOversOutOfDateText,
} from "@/lib/client/voice-over";
import { MICRODRAMA_PANELS } from "@creator-lab/content-microdrama";
import type { PanelHost, PanelProps } from "@creator-lab/core/registry";
import type { ProjectView } from "@/lib/client/types";

/** One beat's cast as `get_project_state` reports it (present in a series, or where a beat names one). */
export type BeatCastRow = NonNullable<ProjectView["beatCasts"]>[number]["beats"][number];

/**
 * "In frame: Avery Lane and Jonah Pike · Speaks: Avery Lane". The speaker of a b-roll or text card
 * line reads it as a voice-over; a beat with no line has no voice.
 */
export function castLine(cast: BeatCastRow, beat: { type: string; spokenLine: string } | undefined): string {
  const frame = cast.inFrame.length ? cast.inFrame.map((entry) => entry.name).join(" and ") : "no one";
  const talking = beat?.type === "talking";
  const silent = !beat?.spokenLine.trim();
  const speaker = !cast.speaker || (silent && !talking) ? "No line" : talking ? `Speaks: ${cast.speaker.name}` : `Voice-over: ${cast.speaker.name}`;
  return `In frame: ${frame} · ${speaker}`;
}
import { cn } from "@creator-lab/ui/utils";

export function slotStatus(slot: Slot, noun: string): string {
  if (slot.state === "approved") return `${noun} approved`;
  if (slot.state === "open") return `${slot.candidateIds.length} ${noun} candidate${slot.candidateIds.length === 1 ? "" : "s"}`;
  return `No ${noun} yet`;
}

/** Whether a beat's line is read as a voice-over (b-roll and text cards with a line). */
export function hasVoiceOver(beat?: { type: string; spokenLine: string }): boolean {
  return !!beat && beat.type !== "talking" && beat.spokenLine.trim().length > 0;
}

/** How a Short's beat is made (reframe, upscale, regenerate), or null for a beat of an Ad or a Video. */
export function shortPathOf(content: Pick<ContentPiece, "derivedFrom">, beatIndex: number): ShortPath | null {
  return content.derivedFrom?.paths[beatIndex - 1] ?? null;
}

export function shotStatus(shot: Shot, beat?: { type: string; spokenLine: string }): string {
  if (shot.clip.state === "approved") {
    if (hasVoiceOver(beat) && shot.voice.state !== "approved") return shot.voice.state === "open" ? "Choose a voice-over" : "Needs a voice-over";
    return "Ready";
  }
  if (shot.still.state === "approved") return shot.clip.state === "open" ? "Choose a clip" : "Needs a clip";
  return shot.still.state === "open" ? "Choose a still" : "Needs a still";
}

/** The anchor id of a beat's row in the Shots tab. */
export function beatAnchorId(contentId: string, beatIndex: number): string {
  return `beat-${contentId}-${beatIndex}`;
}

export function ShotsTab({ host }: Partial<PanelProps>) {
  const { view, selectedContentId, selectContent, focusedBeat } = useProject();
  const [localId, setLocalId] = useState<string | null>(null);
  const content = selectedContent(view.contents, selectContent ? selectedContentId : localId);
  if (!content) {
    return <EmptyState title="No shots planned">Save a script, then choose Plan shots on the Script tab (or ask the assistant).</EmptyState>;
  }
  const choose = (id: string) => (selectContent ? selectContent(id) : setLocalId(id));
  const script = view.scripts.find((entry) => entry.id === content.scriptId);
  const beats = script?.beats ?? [];
  const assets = new Map(view.assets.map((asset) => [asset.id, asset]));
  const totals = pieceTotals(content.type, content.shots.map((shot) => ({ durationSeconds: beats[shot.beatIndex - 1]?.durationSeconds ?? 0 })));
  const focus = focusedBeat?.contentId === content.id ? focusedBeat : null;
  // An episode: how many talking beats still need a read.
  const beatVoices = content.type === "episode" ? view.summaries.find((entry) => entry.contentId === content.id)?.beatVoices : undefined;
  // With the episode's voice-overs out of date (A55): not done either.
  const reads = content.type === "episode" ? [readsNeededText(beatVoices), voiceOversOutOfDateText(voiceOversOf(view, content.id))].filter(Boolean).join(" · ") || null : null;
  // An episode's approved clips the server says are out of date (A53): not counted as done.
  const staleClips = new Set(outOfDateClips(beatVoices).map((beat) => beat.beatIndex));
  // An episode: its length as made beside the planned one, and a warning past or near the limit (A51).
  const episodeView = content.type === "episode" ? view.episodes?.find((entry) => entry.contentId === content.id) : undefined;
  const lengthWarning = episodeView ? episodeLengthWarning(episodeView) : null;
  // Each beat's cast, when the server reports it for this script's current version.
  const casts = view.beatCasts?.find((entry) => entry.scriptId === content.scriptId && entry.version === script?.version)?.beats;
  const castOf = (beatIndex: number) => {
    const cast = casts?.find((entry) => entry.beatIndex === beatIndex);
    return cast && (content.type === "episode" || cast.named) ? cast : undefined;
  };
  const rows = (shots: Shot[]) =>
    shots.map((shot) => (
      <ShotRow key={shot.id} shot={shot} content={content} beat={beats[shot.beatIndex - 1]} cast={castOf(shot.beatIndex)} assets={assets} focusNonce={focus?.beatIndex === shot.beatIndex ? focus.nonce : undefined} host={host} />
    ));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {view.contents.length > 1 ? (
          <NativeSelect value={content.id} onChange={(event) => choose(event.target.value)} aria-label="Content piece">
            {view.contents.map((entry) => <NativeSelectOption key={entry.id} value={entry.id}>{pieceOptionLabel(entry)}</NativeSelectOption>)}
          </NativeSelect>
        ) : <h2 className="text-sm font-medium">{episodeLabel(content)}</h2>}
        <Badge variant="outline">{PIECE_LABELS[content.type]} · {formatLabel(content.format)}</Badge>
        <span className="text-xs text-muted-foreground">Script version {content.scriptVersion} · {totals.text}</span>
        {episodeView && episodeLength(episodeView) !== formatSeconds(episodeView.plannedSeconds) ? (
          // The planned length is the totals beside it; the made one follows once they differ.
          <span className="text-xs text-muted-foreground" data-testid="episode-made-length">
            · {formatSeconds(episodeView.madeSeconds)} as made
          </span>
        ) : null}
        {reads ? (
          <span className="text-xs text-muted-foreground" data-testid="reads-needed">
            · {reads}
          </span>
        ) : null}
      </div>
      {lengthWarning ? (
        lengthWarning.tone === "warn" ? (
          <div data-testid="episode-length-warning"><Notice tone="warn">{lengthWarning.text}</Notice></div>
        ) : (
          <p className="text-xs text-muted-foreground" data-testid="episode-length-warning">{lengthWarning.text}</p>
        )
      ) : null}
      {script && script.version !== content.scriptVersion ? (
        <Notice tone="warn">The script has a newer version ({script.version}). Update the shots from the Script tab.</Notice>
      ) : null}
      {content.shots.length > GROUP_SHOTS_ABOVE ? <SectionGroups key={content.id} content={content} beats={beats} render={rows} focusBeat={focus?.beatIndex} staleClips={staleClips} /> : rows(content.shots)}
    </div>
  );
}

/** "Spring kitchen video (Video)" in the piece selectors; an episode is "Episode 1: The key". */
export function pieceOptionLabel(content: Pick<ContentPiece, "title" | "type"> & { episode?: { number: number } }): string {
  return content.episode ? episodeLabel(content) : `${content.title} (${PIECE_LABELS[content.type]})`;
}

/** "horizontal 16:9" or "vertical 9:16". */
export function formatLabel(format: ContentFormat): string {
  return format === "16:9" ? "horizontal 16:9" : "vertical 9:16";
}

/** A long piece's shots in collapsible groups, one per section (chapter); the first group starts open. */
function SectionGroups({
  content,
  beats,
  render,
  focusBeat,
  staleClips,
}: {
  /** Beats whose approved clip is out of date (an episode's, A53): not counted as approved. */
  staleClips?: ReadonlySet<number>;
  content: ContentPiece;
  beats: readonly { section?: string; durationSeconds: number }[];
  render: (shots: Shot[]) => React.ReactNode;
  /** A beat a toast linked to: its group opens so the row can scroll into view. */
  focusBeat?: number;
}) {
  const groups = groupBySection(content.shots, beats);
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set([groups[0]?.first ?? 1]));
  const [opened, setOpened] = useState<number | undefined>(undefined);
  if (focusBeat !== opened) {
    setOpened(focusBeat);
    const group = focusBeat ? groups.find((entry) => focusBeat >= entry.first && focusBeat <= entry.last) : undefined;
    if (group && !open.has(group.first)) setOpen(new Set([...open, group.first]));
  }
  const toggle = (first: number) =>
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(first)) next.delete(first);
      else next.add(first);
      return next;
    });
  return (
    <div className="space-y-3">
      <div className="flex gap-2 text-xs">
        <Button size="xs" variant="ghost" onClick={() => setOpen(new Set(groups.map((group) => group.first)))}>Expand all</Button>
        <Button size="xs" variant="ghost" onClick={() => setOpen(new Set())}>Collapse all</Button>
      </div>
      {groups.map((group) => {
        const expanded = open.has(group.first);
        const ready = group.items.filter((shot) => shot.clip.state === "approved" && !staleClips?.has(shot.beatIndex)).length;
        return (
          <section key={group.first} className="rounded-xl border" data-testid="section-group">
            <button type="button" className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm" onClick={() => toggle(group.first)} aria-expanded={expanded}>
              {expanded ? <ChevronDown className="size-4 shrink-0" aria-hidden /> : <ChevronRight className="size-4 shrink-0" aria-hidden />}
              <span className="min-w-0 truncate font-medium">{group.title ?? "Before the first chapter"}</span>
              <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                {group.last !== group.first ? `Beats ${group.first} to ${group.last}` : `Beat ${group.first}`} · {formatSeconds(group.seconds)} · {ready} of {group.items.length} clips approved
              </span>
            </button>
            {expanded ? <div className="space-y-3 border-t p-3">{render(group.items)}</div> : null}
          </section>
        );
      })}
    </div>
  );
}

function slotAssets(slot: Slot, assets: Map<string, Asset>): Asset[] {
  if (slot.state === "empty") return [];
  return slot.candidateIds.map((id) => assets.get(id)).filter((asset): asset is Asset => !!asset);
}

function ShotRow({
  shot,
  content,
  beat,
  cast,
  assets,
  focusNonce,
  host,
}: {
  shot: Shot;
  content: ContentPiece;
  beat?: { type: string; purpose: string; spokenLine: string; visual: string; onScreenText: string; section?: string };
  /** Who is in frame and who speaks, when the beat names its cast or the piece is an episode. */
  cast?: BeatCastRow;
  assets: Map<string, Asset>;
  /** Set while a toast's link points at this beat: the row scrolls into view and is highlighted. */
  focusNonce?: number;
  /** The panel host of a plugin's workspace (a series opens its Assets tab from a beat). */
  host?: PanelHost;
}) {
  const row = useRef<HTMLDivElement>(null);
  // Where focus goes after an approval removes the pressed Approve (D29): the beat's next action.
  const clipButton = useRef<HTMLButtonElement>(null);
  const voiceButton = useRef<HTMLButtonElement>(null);
  const voiceOverLineRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (focusNonce === undefined) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    row.current?.scrollIntoView({ block: "start", behavior: still ? "auto" : "smooth" });
  }, [focusNonce]);
  const contentId = content.id;
  const format = content.format;
  const path = shortPathOf(content, shot.beatIndex);
  const { projectId, view, jobs, propose, notify } = useProject();
  const [busy, setBusy] = useState(false);
  const stills = slotAssets(shot.still, assets);
  const clips = slotAssets(shot.clip, assets);
  const title = (id: string) => view.recipes[id] ?? id;
  const voices = slotAssets(shot.voice, assets);
  const forSlot = (slot: "still" | "clip" | "voice") =>
    pendingTiles(jobs, (target) => target.kind === "shot" && target.contentId === contentId && target.beatIndex === shot.beatIndex && target.slot === slot, title);
  const stillPending = forSlot("still");
  const clipPending = forSlot("clip");
  const voicePending = forSlot("voice");
  const approvedStill = shot.still.state === "approved" ? shot.still.assetId : null;
  const approvedClip = shot.clip.state === "approved" ? shot.clip.assetId : null;
  const approvedVoice = shot.voice.state === "approved" ? shot.voice.assetId : null;
  const voiceOver = hasVoiceOver(beat);
  const hasVoiceSample = view.characters.some(({ item }) => !!item.bible.references.voiceAssetId);
  // A talking beat can take the cloned voice too; its clip is then lip-synced to the take.
  const talkingTake = beat?.type === "talking" && beat.spokenLine.trim().length > 0 && (hasVoiceSample || voices.length > 0 || voicePending.length > 0);
  const lipSync = beat?.type === "talking" && !!approvedVoice;
  // An episode's talking beat: the read, then the clip from it, as their own steps (A48).
  const beatVoice = content.type === "episode" && beat?.type === "talking" ? beatVoiceOf(view, contentId, shot.beatIndex) : null;
  const readFirst = !!beatVoice;
  // An episode's b-roll or text-card beat with a line: its off-screen voice-over (A55), on the beat's own controls.
  const voiceOverView = content.type === "episode" && voiceOver ? voiceOverOf(view, contentId, shot.beatIndex) : null;
  const voiceOverProblem = voiceOverView ? approvedVoiceOverProblem(voiceOverView) ?? (voiceOverView.state === "stale" ? voiceOverView.problem : null) : null;
  const noReader = !!voiceOverView && !voiceOverView.reader;

  async function ask(tool: "compose_still" | "generate_clip" | "generate_voice_over") {
    setBusy(true);
    try {
      const input =
        tool === "generate_voice_over"
          ? { projectId, contentId, beatIndex: shot.beatIndex }
          : tool === "generate_clip" && lipSync
            ? { contentId, beatIndex: shot.beatIndex, mode: "speech" }
            : { contentId, beatIndex: shot.beatIndex };
      propose(await callTool<GenerationProposal>(tool, input, projectId), "workspace");
    } catch (cause) {
      notify("error", errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function approve(kind: "still" | "clip" | "voice", asset: Asset) {
    await callTool("approve", { kind, assetId: asset.id, contentId, beatIndex: shot.beatIndex }, projectId);
  }

  return (
    <div
      ref={row}
      id={beatAnchorId(contentId, shot.beatIndex)}
      data-beat={shot.beatIndex}
      className={cn("scroll-mt-4 rounded-xl border p-3 motion-safe:transition-all motion-safe:duration-500", focusNonce !== undefined && "bg-primary/5 ring-2 ring-primary")}
      data-testid="shot-row"
    >
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-sm font-medium">
            Beat {shot.beatIndex}
            {beat ? <Badge variant="outline">{beat.type === "broll" ? "b-roll" : beat.type}</Badge> : null}
            {beat ? <Badge variant="secondary">{beat.purpose}</Badge> : null}
            {path ? <Badge variant="outline">{PATH_HINTS[path].label}</Badge> : null}
            {cast && cast.inFrame.length >= 2 ? <Badge variant="outline" data-testid="two-in-frame">{MICRODRAMA_COPY.twoInFrame}</Badge> : null}
            <span className="text-xs font-normal text-muted-foreground">
              {beatVoice ? episodeBeatStatus(beatVoice, !!approvedStill, shotStatus(shot, beat)) : voiceOverView ? voiceOverStatus(voiceOverView, shotStatus(shot, beat)) : shotStatus(shot, beat)}
            </span>
          </div>
          {beat ? (
            <p className="mt-1 max-w-2xl text-xs text-muted-foreground">
              {beat.spokenLine ? `${beat.type === "talking" ? "" : "Voice-over: "}“${beat.spokenLine}” · ` : ""}{beat.visual}
            </p>
          ) : null}
          {cast ? (
            <p className="mt-1 text-xs" data-testid="beat-cast-line">
              {castLine(cast, beat)}
            </p>
          ) : null}
          {cast?.problem ? <p className="mt-1 text-xs text-destructive">{cast.problem}</p> : null}
          {voiceOverView ? (
            <div className="mt-1 space-y-1" data-testid="voice-over-status" data-state={voiceOverView.state}>
              {/* Focus lands here after a voice-over approval (D29); not in the tab order. */}
              <p ref={voiceOverLineRef} tabIndex={-1} id={`voice-over-${contentId}-${shot.beatIndex}`} className="flex flex-wrap items-center gap-2 rounded-sm text-xs text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
                {voiceOverProblem ? <Badge variant="outline">Out of date</Badge> : null}
                {voiceOverLine(voiceOverView)}
              </p>
              {voiceOverProblem ? (
                <div id={`voice-over-problem-${contentId}-${shot.beatIndex}`}>
                  <Notice tone="warn">{plain(voiceOverProblem)}</Notice>
                </div>
              ) : null}
              {noReader && host ? (
                <Button size="sm" variant="outline" onClick={() => host.openPanel(MICRODRAMA_PANELS.assets)} aria-describedby={`voice-over-${contentId}-${shot.beatIndex}`}>
                  <UserRound /> {VOICE_OVER_COPY.openAssets}
                </Button>
              ) : null}
            </div>
          ) : null}
          {shot.reframe ? (
            <p className="mt-1 text-xs text-muted-foreground">
              Plays the Video&apos;s horizontal clip, reframed to vertical at export around {Math.round(shot.reframe.focusX * 100)}% across. Move the crop on the Shorts tab.
            </p>
          ) : null}
          {shot.brokenAssetIds.length ? <p className="mt-1 text-xs text-destructive">An approved file was deleted; choose again.</p> : null}
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant={!approvedStill && !stills.length && !stillPending.length ? "default" : "outline"} disabled={busy} onClick={() => void ask("compose_still")}>
            <ImagePlus /> {stills.length || stillPending.length ? "More stills" : "Compose stills"}
          </Button>
          {readFirst ? null : (
          <Button
            ref={clipButton}
            size="sm"
            variant={approvedStill && !approvedClip && !clips.length && !clipPending.length ? "default" : "outline"}
            disabled={busy || !approvedStill}
            onClick={() => void ask("generate_clip")}
            title={approvedStill ? (lipSync ? "Lip-synced to the approved voice recording (Wan 2.2 S2V, 4.8 s at most)" : undefined) : "Approve a still first"}
          >
            <Clapperboard /> {clips.length || clipPending.length ? "Another clip" : lipSync ? "Lip-sync clip" : "Make clip"}
          </Button>
          )}
          {!readFirst && (voiceOver || talkingTake) ? (
            <Button
              ref={voiceButton}
              size="sm"
              variant={(voiceOver && approvedClip && !approvedVoice && !voices.length && !voicePending.length) || voiceOverProblem ? "default" : "outline"}
              disabled={busy || noReader}
              onClick={() => void ask("generate_voice_over")}
              aria-describedby={voiceOverView ? [voiceOverProblem ? `voice-over-problem-${contentId}-${shot.beatIndex}` : "", `voice-over-${contentId}-${shot.beatIndex}`].filter(Boolean).join(" ") : undefined}
              title={
                voiceOverView
                  ? undefined
                  : voiceOver
                    ? "Read the line in the creator's voice, cloned from the first approved talking clip or the character's voice recording"
                    : "Read this line in the cloned voice; the clip is then lip-synced to it, so every talking beat shares one voice"
              }
            >
              <Mic /> {voiceOverView ? voiceOverAction(voiceOverView) : voices.length || voicePending.length ? "Another recording" : voiceOver ? "Voice-over" : "Voice recording"}
            </Button>
          ) : null}
        </div>
      </div>
      <div className={cn("grid gap-4", format === "16:9" ? "grid-cols-[200px_200px_minmax(0,1fr)]" : "grid-cols-[160px_160px_minmax(0,1fr)]")}>
        <ApprovedSlot label="Approved still" asset={approvedStill ? assets.get(approvedStill) : undefined} format={format} />
        <div className="space-y-2">
          <ApprovedSlot label="Approved clip" asset={approvedClip ? assets.get(approvedClip) : undefined} format={format} />
          {!readFirst && (voiceOver || approvedVoice) ? (
            <div>
              <div className="mb-1 text-xs text-muted-foreground">{voiceOver ? "Approved voice-over" : "Approved voice recording"}</div>
              {approvedVoice && assets.get(approvedVoice) ? (
                <AssetMedia asset={assets.get(approvedVoice)!} />
              ) : (
                <div className="rounded-lg border border-dashed p-2 text-xs text-muted-foreground">None</div>
              )}
            </div>
          ) : null}
        </div>
        <div className="min-w-0 space-y-3">
          {stills.length || stillPending.length ? (
            <div>
              <div className="mb-1 text-xs text-muted-foreground">{slotStatus(shot.still, "still")}</div>
              <CandidateGrid
                assets={stills}
                pending={stillPending}
                approvedId={approvedStill}
                onApprove={(asset) => approve("still", asset)}
                format={format}
                className="lg:grid-cols-3"
                // Next: the clip (an episode's talking beat: its clip step, else its read).
                focusAfterApprove={readFirst ? [() => row.current?.querySelector<HTMLButtonElement>('[data-testid="beat-clip-step"] button') ?? null, () => row.current?.querySelector<HTMLButtonElement>('[data-testid="beat-read-step"] button') ?? null] : [() => clipButton.current]}
              />
            </div>
          ) : null}
          {!readFirst && (clips.length || clipPending.length) ? (
            <div>
              <div className="mb-1 text-xs text-muted-foreground">{slotStatus(shot.clip, "clip")}</div>
              <CandidateGrid
                assets={clips}
                pending={clipPending}
                approvedId={approvedClip}
                onApprove={(asset) => approve("clip", asset)}
                format={format}
                className="lg:grid-cols-3"
                // Next on a beat with a voice-over line: the voice-over.
                focusAfterApprove={voiceOver ? [() => voiceButton.current] : undefined}
              />
            </div>
          ) : null}
          {!readFirst && (voices.length || voicePending.length) ? (
            <div>
              <div className="mb-1 text-xs text-muted-foreground">{slotStatus(shot.voice, voiceOver ? "voice-over" : "voice recording")}</div>
              <CandidateGrid
                assets={voices}
                pending={voicePending}
                approvedId={approvedVoice}
                onApprove={(asset) => approve("voice", asset)}
                // An episode's voice-over the server says is out of date is refused at approval (A55): marked, no Approve.
                canApprove={voiceOverView ? (asset) => voiceOverCandidateOutOfDate(voiceOverView, asset.id) === null : undefined}
                extra={voiceOverView ? (asset) => <OutOfDate problem={voiceOverCandidateOutOfDate(voiceOverView, asset.id)} /> : undefined}
                compact
                className="lg:grid-cols-2"
                // An episode's voice-over: its line, which now says the approved voice-over's voice.
                focusAfterApprove={voiceOverView ? [() => voiceOverLineRef.current] : undefined}
              />
            </div>
          ) : null}
          {!stills.length && !stillPending.length && (readFirst || (!clips.length && !voices.length && !clipPending.length && !voicePending.length)) ? <p className="text-xs text-muted-foreground">No candidates yet.</p> : null}
        </div>
      </div>
      {beatVoice ? <BeatVoiceSteps beat={beatVoice} shot={shot} content={content} assets={assets} host={host} /> : null}
    </div>
  );
}

/** An approved still or clip in its own shape (a Short's reframed beat shows the horizontal source), else the piece's. */
function ApprovedSlot({ label, asset, format = "9:16" }: { label: string; asset?: Asset; format?: ContentFormat }) {
  const shape: ContentFormat = asset && asset.width > 0 ? (asset.width > asset.height ? "16:9" : "9:16") : format;
  return (
    <div>
      <div className="mb-1 text-xs text-muted-foreground">{label}</div>
      {asset ? (
        <AssetMedia asset={asset} controls={assetKindInfo(asset.kind).playable} className={cn("w-full rounded-lg", aspectClass(shape))} />
      ) : (
        <div className={cn("flex w-full items-center justify-center rounded-lg border border-dashed text-xs text-muted-foreground", aspectClass(format))}>None</div>
      )}
    </div>
  );
}
