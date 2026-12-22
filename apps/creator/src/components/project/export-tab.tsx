/**
 * Export tab: the build (one clip per beat, or a recording with cutaways), clip order (`set_cut_order`),
 * the recording-with-cutaways steps, mute and captions toggles, Export (`assemble_ad`), and a player with
 * download and source record for finished exports.
 * @packageDocumentation
 */
"use client";

import { ArrowDown, ArrowUp, Copy, Download, Film } from "lucide-react";
import { useState } from "react";
import { AssetMedia } from "@/components/media/asset-media";
import { CutawaysPanel, cutawaysReady } from "@/components/project/cutaways-panel";
import { selectedContent, useProject } from "@/components/project/project-context";
import { formatLabel, pieceOptionLabel } from "@/components/project/shots-tab";
import { EmptyState, Notice } from "@/components/shell/page-header";
import { Badge } from "@creator-lab/ui/badge";
import { Button } from "@creator-lab/ui/button";
import { NativeSelect, NativeSelectOption } from "@creator-lab/ui/native-select";
import { assetUrl, callTool, errorMessage } from "@/lib/client/api";
import { formatEdlTime } from "@/lib/client/edl-times";
import { formatDate } from "@/lib/client/format";
import type { ExportRecord } from "@/lib/client/types";
import { type AssemblyStrategy, type Chapter, PIECE_LABELS } from "@creator-lab/core/domain/content";
import { exportSize } from "@creator-lab/core/domain/format";
import { chapterLines, pieceTotals } from "@/lib/client/video";
import { episodeLabel } from "@/lib/client/microdrama";
import { clipProblem, outOfDateClips } from "@/lib/client/beat-voice";
import { approvedVoiceOverProblem, outOfDateVoiceOvers, voiceOversOf } from "@/lib/client/voice-over";
import { plain } from "@/lib/client/plain";
import { busyProps } from "@/lib/client/focus";
import { mixedVoiceSentence, mixedVoices } from "@/lib/client/heard-voices";
import { cn } from "@creator-lab/ui/utils";

/** A recording with cutaways is one recording of up to 60 s with up to 8 b-roll windows. */
const CUTAWAYS_MAX_SECONDS = 60;
const CUTAWAYS_MAX_BEATS = 8;

/**
 * "beat 1's approved clip is", "beat 3's voice-over is", "beat 1's approved clip and beat 3's
 * voice-over are": what blocks an episode's export, for the sentence before the button.
 */
export function blockerList(blockers: readonly { beatIndex: number; what: string }[]): string {
  const names = blockers.map((blocker) => `beat ${blocker.beatIndex}'s ${blocker.what}`);
  const joined = names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
  return `${joined} ${names.length === 1 ? "is" : "are"}`;
}

export function ExportTab() {
  const { projectId, view, refresh, selectedContentId, selectContent } = useProject();
  const [localId, setLocalId] = useState<string | null>(null);
  const content = selectedContent(view.contents, selectContent ? selectedContentId : localId);
  const choose = (id: string) => (selectContent ? selectContent(id) : setLocalId(id));
  const [mute, setMute] = useState<boolean | null>(null);
  const [captions, setCaptions] = useState<boolean | null>(null);
  const [strategy, setStrategy] = useState<AssemblyStrategy | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ tone: "ok" | "error" | "warn"; text: string } | null>(null);
  if (!content) return <EmptyState title="Nothing to export yet">Plan shots and approve a clip for every beat first.</EmptyState>;

  const script = view.scripts.find((entry) => entry.id === content.scriptId);
  const shots = new Map(content.shots.map((shot) => [shot.id, shot]));
  const size = exportSize(content.format);
  const totals = pieceTotals(content.type, content.shots.map((shot) => ({ durationSeconds: script?.beats[shot.beatIndex - 1]?.durationSeconds ?? 0 })));
  // A Video or Short takes a recording with cutaways only within one recording's limits; the
  // server refuses a longer one (an Ad keeps its own checks).
  const cutawaysFit = content.type === "ad" || (content.shots.length <= CUTAWAYS_MAX_BEATS && totals.seconds <= CUTAWAYS_MAX_SECONDS);
  // An episode is one clip per beat, each in its speaker's voice: it takes no recording with cutaways.
  const oneBuild = content.type === "episode";
  // A drafted EDL means the person chose take then cutaways for this Ad, until they switch back.
  const build: AssemblyStrategy = oneBuild ? "component" : (strategy ?? (content.edl ? "take_cutaways" : "component"));
  const cutaways = build === "take_cutaways";
  const ready = cutaways ? cutawaysReady(content) : content.shots.every((shot) => shot.clip.state === "approved");
  const exports = view.exports.filter((record) => record.contentId === content.id);
  const finished = exports.find((record) => record.status === "completed");
  const muteValue = mute ?? content.cut.mute;
  // An episode: the beats whose approved clip the server says is out of date (A53) block the export.
  // Said before the click, from the state; the export is not held back, and the server's refusal
  // lands by the button.
  // With an episode's approved voice-overs out of date (A55), named the same way.
  const blockers = oneBuild
    ? [
        ...outOfDateClips(view.summaries.find((entry) => entry.contentId === content.id)?.beatVoices).map((beat) => ({ beatIndex: beat.beatIndex, what: "approved clip", problem: clipProblem(beat) ?? "" })),
        ...outOfDateVoiceOvers(voiceOversOf(view, content.id)).map((entry) => ({ beatIndex: entry.beatIndex, what: "voice-over", problem: approvedVoiceOverProblem(entry) ?? "" })),
      ].sort((a, b) => a.beatIndex - b.beatIndex)
    : [];
  const captionsValue = captions ?? content.cut.captions;
  // An episode: a character heard in more than one voice in its approved sound (D30, after A58). The
  // server lets a stand-in clone and the hosted voice it stands in for both match; said, not blocked.
  const mixed = oneBuild ? mixedVoices(view.summaries.find((entry) => entry.contentId === content.id)?.beatVoices, voiceOversOf(view, content.id)) : [];

  async function move(position: number, by: number) {
    if (!content) return;
    const order = [...content.cut.order];
    const [shotId] = order.splice(position, 1);
    order.splice(position + by, 0, shotId);
    setBusy(true);
    setResult(null);
    try {
      await callTool("set_cut_order", { contentId: content.id, shotIds: order }, projectId);
      await refresh();
    } catch (cause) {
      setResult({ tone: "error", text: errorMessage(cause) });
    } finally {
      setBusy(false);
    }
  }

  async function exportAd() {
    if (!content || busy) return;
    setBusy(true);
    setResult(null);
    try {
      const { export: record } = await callTool<{ export: ExportRecord }>("assemble_ad", { contentId: content.id, mute: muteValue, captions: captionsValue, strategy: build }, projectId);
      setResult(
        record.status === "completed"
          ? { tone: "ok", text: "Export finished." }
          : record.status === "failed"
            ? { tone: "error", text: record.error }
            : { tone: "ok", text: cutaways ? `Cutting ${record.sources.length} b-roll windows into the recording.` : `Rendering ${record.sources.length} clips in order.` },
      );
      await refresh();
    } catch (cause) {
      setResult({ tone: "error", text: oneBuild ? plain(errorMessage(cause)) : errorMessage(cause) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        {view.contents.length > 1 ? (
          <NativeSelect value={content.id} onChange={(event) => choose(event.target.value)} aria-label="Content piece">
            {view.contents.map((entry) => <NativeSelectOption key={entry.id} value={entry.id}>{pieceOptionLabel(entry)}</NativeSelectOption>)}
          </NativeSelect>
        ) : <h2 className="text-sm font-medium">{episodeLabel(content)}</h2>}
        <Badge variant="outline" data-testid="export-format">{PIECE_LABELS[content.type]} · {formatLabel(content.format)} · {size.width} x {size.height}</Badge>
        <span className="text-xs text-muted-foreground">{totals.text}</span>
      </div>
      {/* An episode has one build, so no choice is shown. */}
      {oneBuild ? null : (
        <section className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-semibold">Build</span>
          <NativeSelect value={build} onChange={(event) => setStrategy(event.target.value as AssemblyStrategy)} aria-label="Build">
            <NativeSelectOption value="component">One clip per beat</NativeSelectOption>
            <NativeSelectOption value="take_cutaways" disabled={!cutawaysFit && build !== "take_cutaways"}>
              {cutawaysFit ? "Recording with cutaways" : "Recording with cutaways (up to 60 s and 8 beats)"}
            </NativeSelectOption>
          </NativeSelect>
        </section>
      )}
      {cutaways && !cutawaysFit ? <Notice tone="warn">A recording with cutaways covers up to 60 s and 8 beats. Export this {PIECE_LABELS[content.type]} one clip per beat.</Notice> : null}
      {cutaways ? <CutawaysPanel content={content} /> : null}
      <section className={cutaways ? "hidden" : undefined}>
        <h2 className="mb-2 text-sm font-semibold">Order</h2>
        <ol className="space-y-1 text-xs">
          {content.cut.order.map((shotId, position) => {
            const shot = shots.get(shotId);
            const beat = shot ? script?.beats[shot.beatIndex - 1] : undefined;
            return (
              <li key={shotId} className="flex items-center gap-2 rounded-md border px-2 py-1.5">
                <span className="w-5 text-muted-foreground">{position + 1}</span>
                <span className="font-medium">Beat {shot?.beatIndex}</span>
                <span className="truncate text-muted-foreground">{beat?.onScreenText || beat?.visual}</span>
                <span className="ml-auto">{shot?.clip.state === "approved" ? (
                    blockers.some((blocker) => blocker.beatIndex === shot.beatIndex && blocker.what === "approved clip") ? (
                      <Badge variant="outline">Clip out of date</Badge>
                    ) : blockers.some((blocker) => blocker.beatIndex === shot.beatIndex) ? (
                      <Badge variant="outline">Voice-over out of date</Badge>
                    ) : (
                      <Badge variant="secondary">Clip approved</Badge>
                    )
                  ) : <Badge variant="outline">No clip</Badge>}</span>
                <Button size="icon-xs" variant="ghost" disabled={busy || position === 0} onClick={() => void move(position, -1)} aria-label={`Move beat ${shot?.beatIndex} earlier`}><ArrowUp /></Button>
                <Button size="icon-xs" variant="ghost" disabled={busy || position === content.cut.order.length - 1} onClick={() => void move(position, 1)} aria-label={`Move beat ${shot?.beatIndex} later`}><ArrowDown /></Button>
              </li>
            );
          })}
        </ol>
      </section>
      {blockers.length ? (
        <div id="export-blockers" data-testid="episode-export-blockers">
          <Notice tone="warn">
            <p>
              The episode cannot be exported yet: {blockerList(blockers)} out of date. {blockers.length === 1 ? "Make it again" : "Make them again"} on the Shots tab.
            </p>
            <ul className="mt-1 list-disc pl-5">
              {blockers.map((blocker) => (
                <li key={`${blocker.beatIndex}-${blocker.what}`}>{blocker.problem}</li>
              ))}
            </ul>
          </Notice>
        </div>
      ) : null}
      {mixed.length ? (
        <div id="export-voices" data-testid="episode-export-voices">
          <Notice tone="warn">
            {mixed.map((entry) => (
              <p key={entry.characterId}>{mixedVoiceSentence(entry)}</p>
            ))}
          </Notice>
        </div>
      ) : null}
      <section className="flex flex-wrap items-center gap-4 text-sm">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={muteValue} onChange={(event) => setMute(event.target.checked)} /> Mute audio
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={captionsValue} onChange={(event) => setCaptions(event.target.checked)} /> Burn on-screen text
        </label>
        <Button
          onClick={() => void exportAd()}
          // Busy, it stays focusable (D29): the answer lands by the button and focus stays on it.
          disabled={!ready}
          {...busyProps(busy)}
          title={ready ? undefined : cutaways ? "Approve a talking recording and draft its edit decision list" : "Every beat needs an approved clip"}
          aria-describedby={[blockers.length ? "export-blockers" : "", mixed.length ? "export-voices" : "", oneBuild && result ? "export-result" : ""].filter(Boolean).join(" ") || undefined}
        >
          <Film /> Export {size.width} x {size.height}
        </Button>
      </section>
      {oneBuild && result ? (
        // The server's answer by the button (an episode's refusal names the beat that blocks it).
        <div id="export-result">
          <Notice tone={result.tone}>{result.text}</Notice>
        </div>
      ) : null}
      {!ready ? (
        <Notice tone="muted">
          {cutaways ? "Approve a talking recording, transcribe it, and draft its edit decision list before export. Every b-roll beat with a window needs an approved clip." : "Every beat needs an approved clip before export."}
        </Notice>
      ) : null}
      {result && !oneBuild ? <Notice tone={result.tone}>{result.text}</Notice> : null}
      {finished && finished.status === "completed" ? (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold">Latest export</h2>
          <AssetMedia
            asset={view.assets.find((asset) => asset.id === finished.assetId) ?? { id: finished.assetId, kind: "export", mime: "video/mp4", video: undefined }}
            controls
            className={cn("rounded-lg", finished.format === "16:9" ? "aspect-video w-full max-w-2xl" : "aspect-[9/16] w-64")}
          />
          <div className="flex gap-2">
            <Button asChild size="sm" variant="outline">
              <a href={assetUrl(finished.assetId, { download: true })}><Download /> Download</a>
            </Button>
          </div>
          {finished.chapters.length ? <Chapters chapters={finished.chapters} /> : content.type === "video" ? (
            <p className="text-xs text-muted-foreground">No chapters: YouTube needs at least three, each 10 s or longer. Add chapter titles to beats on the Script tab.</p>
          ) : null}
          <SourceRecord record={finished} />
        </section>
      ) : null}
      {exports.length ? (
        <section>
          <h2 className="mb-2 text-sm font-semibold">Exports</h2>
          <ul className="space-y-1 text-xs">
            {exports.map((record) => (
              <li key={record.id} className="flex gap-2">
                <Badge variant={record.status === "failed" ? "destructive" : "secondary"}>{record.status}</Badge>
                {formatDate(record.createdAt)} · {record.strategy === "take_cutaways" ? `recording with ${record.sources.length} cutaways (list v${record.edlVersion})` : `${record.sources.length} clips`} · {record.options.mute ? "muted" : "with audio"} · {record.options.captions ? "captions" : "no captions"}
                {record.brokenAssetIds.length ? <span className="text-destructive">source deleted</span> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

/** The export's YouTube chapters, with a button that copies them as description lines. */
export function Chapters({ chapters }: { chapters: readonly Chapter[] }) {
  const [copied, setCopied] = useState<"ok" | "failed" | null>(null);
  const text = chapterLines(chapters);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied("ok");
    } catch {
      setCopied("failed");
    }
  }
  return (
    <div className="space-y-1 text-xs" data-testid="chapters">
      <div className="flex items-center gap-2">
        <h3 className="font-semibold">Chapters</h3>
        <Button size="xs" variant="outline" onClick={() => void copy()}>
          <Copy /> Copy chapters
        </Button>
        {copied === "ok" ? <span className="text-muted-foreground">Copied. Paste them into the YouTube description.</span> : null}
        {copied === "failed" ? <span className="text-destructive">The browser blocked the clipboard; select the lines below.</span> : null}
      </div>
      <pre className="max-w-md rounded-md border bg-muted/30 p-2 font-mono text-[11px] whitespace-pre-wrap select-all">{text}</pre>
    </div>
  );
}

function SourceRecord({ record }: { record: ExportRecord }) {
  return (
    <details className="text-xs">
      <summary className="cursor-pointer text-muted-foreground">Source record</summary>
      <ul className="mt-1 space-y-0.5 font-mono text-[11px]">
        {record.take ? <li>recording {record.take.assetId.slice(0, 8)} · sha256 {record.take.sha256.slice(0, 12)} · {record.take.durationSeconds.toFixed(2)} s · edit decision list v{record.edlVersion}</li> : null}
        {record.sources.map((source) => (
          <li key={source.shotId}>
            beat {source.beatIndex} · clip {source.assetId.slice(0, 8)} · sha256 {source.sha256.slice(0, 12)}
            {source.reframe ? ` · reframed at ${Math.round(source.reframe.focusX * 100)}%` : ""}
            {source.window ? ` · ${formatEdlTime(source.window.start)} to ${formatEdlTime(source.window.end)} s` : ""}
          </li>
        ))}
      </ul>
    </details>
  );
}
