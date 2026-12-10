/**
 * Shorts tab (PRD F14, panel `video.shorts`): cut a vertical Short from a horizontal Video in the
 * same project. Pick the source Video, tick its beats (each with its approved still and length,
 * at most 60 s and 12 beats in all), choose reframe, upscale, or regenerate per beat, and Create
 * Short (`derive_short`). Upscale proposals come back for the gate and are shown here with the
 * proposal card; an upscale beat can also use its 9:16 crop as is. Then the project's Shorts with
 * their progress, a focus slider for each reframed beat (`set_reframe`), and links to the Shots and
 * Export tabs with that Short selected.
 * @packageDocumentation
 */
"use client";

import { Check, Clapperboard, Film, ImagePlus, Maximize2, Scissors, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { VIDEO_PANELS } from "@creator-lab/content-video";
import type { PanelProps } from "@creator-lab/core/registry";
import { type ContentPiece, MAX_BEATS, type Shot, type ShortPath } from "@creator-lab/core/domain/content";
import { useRecipeOptions } from "@/components/cards/recipe-picker";
import { ProposalCard } from "@/components/cards/proposal-card";
import { AssetMedia } from "@/components/media/asset-media";
import { useProject } from "@/components/project/project-context";
import { EmptyState, Notice } from "@/components/shell/page-header";
import { Badge } from "@creator-lab/ui/badge";
import { Button } from "@creator-lab/ui/button";
import { Input } from "@creator-lab/ui/input";
import { NativeSelect, NativeSelectOption } from "@creator-lab/ui/native-select";
import { cn } from "@creator-lab/ui/utils";
import { callTool, errorMessage } from "@/lib/client/api";
import { submittedJobIds } from "@/lib/client/job-toasts";
import type { Asset, DeriveShortResult, GenerationProposal } from "@/lib/client/types";
import {
  type DraftPick,
  PATH_HINTS,
  REFRAME_STRETCH_WARNING,
  cropBox,
  cropToUpscale,
  defaultPath,
  describeStretch,
  formatSeconds,
  pathAvailability,
  shortProgress,
  shortTotals,
  totalsProblem,
  upscaleRequest,
  upscaleStatus,
} from "@/lib/client/video";

const PATHS: ShortPath[] = ["reframe", "upscale", "regenerate"];

export function ShortsTab({ host }: PanelProps) {
  const { view } = useProject();
  const videos = view.contents.filter((entry) => entry.type === "video");
  const shorts = view.contents.filter((entry) => entry.type === "short");
  const [latest, setLatest] = useState<DeriveShortResult | null>(null);
  if (videos.length === 0) {
    return <EmptyState title="No Video yet">Save a script and plan the Video&apos;s shots, then approve stills and clips. Shorts are cut from the Video&apos;s approved beats.</EmptyState>;
  }
  return (
    <div className="space-y-6">
      <NewShort videos={videos} count={shorts.length} onCreated={setLatest} />
      {latest ? <Created result={latest} onDismiss={() => setLatest(null)} /> : null}
      <ShortsList shorts={shorts} videos={videos} host={host} openFirst={latest?.content.id ?? null} />
    </div>
  );
}

function NewShort({ videos, count, onCreated }: { videos: ContentPiece[]; count: number; onCreated: (result: DeriveShortResult) => void }) {
  const { projectId, view, refresh } = useProject();
  const [sourceId, setSourceId] = useState(videos[0].id);
  const source = videos.find((entry) => entry.id === sourceId) ?? videos[0];
  const script = view.scripts.find((entry) => entry.id === source.scriptId);
  const beats = script?.beats ?? [];
  const assets = useMemo(() => new Map(view.assets.map((asset) => [asset.id, asset])), [view.assets]);
  const [title, setTitle] = useState("");
  const [picks, setPicks] = useState<DraftPick[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const totals = shortTotals(picks, beats);
  const problem = totalsProblem("short", totals);
  const wantsUpscale = picks.some((pick) => pick.path === "upscale");
  const { view: upscalers } = useRecipeOptions(projectId, { capability: "video_upscale", references: 0 }, wantsUpscale);
  const upscale = upscaleStatus(upscalers?.options ?? null);
  const defaultTitle = `${source.title}, Short ${count + 1}`;

  function changeSource(id: string) {
    setSourceId(id);
    setPicks([]);
  }

  function toggle(shot: Shot) {
    setPicks((current) => {
      if (current.some((pick) => pick.beatIndex === shot.beatIndex)) return current.filter((pick) => pick.beatIndex !== shot.beatIndex);
      const path = defaultPath(pathAvailability(shot));
      return path ? [...current, { beatIndex: shot.beatIndex, path }] : current;
    });
  }

  function choosePath(beatIndex: number, path: ShortPath) {
    setPicks((current) => current.map((pick) => (pick.beatIndex === beatIndex ? { ...pick, path } : pick)));
  }

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const result = await callTool<DeriveShortResult>(
        "derive_short",
        { projectId, sourceContentId: source.id, title: title.trim() || defaultTitle, picks: picks.map((pick) => ({ beatIndex: pick.beatIndex, path: pick.path })) },
        projectId,
      );
      onCreated(result);
      setPicks([]);
      setTitle("");
      await refresh();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-3" aria-label="New Short">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold">New Short</h2>
        <span className="text-xs text-muted-foreground">Vertical 9:16, up to {MAX_BEATS.short} beats and 60 s, cut from the horizontal Video.</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {videos.length > 1 ? (
          <NativeSelect value={source.id} onChange={(event) => changeSource(event.target.value)} aria-label="Source Video">
            {videos.map((entry) => <NativeSelectOption key={entry.id} value={entry.id}>{entry.title}</NativeSelectOption>)}
          </NativeSelect>
        ) : (
          <span className="text-sm">From <span className="font-medium">{source.title}</span></span>
        )}
        <Input value={title} onChange={(event) => setTitle(event.target.value)} placeholder={defaultTitle} aria-label="Short title" maxLength={120} className="max-w-xs" />
      </div>
      {script && script.version !== source.scriptVersion ? (
        <Notice tone="warn">The Video&apos;s script has a newer version than its shots. Update the shots from the Script tab before cutting a Short.</Notice>
      ) : null}
      <ol className="space-y-2">
        {source.shots.map((shot) => {
          const pickIndex = picks.findIndex((pick) => pick.beatIndex === shot.beatIndex);
          return (
            <BeatPick
              key={shot.id}
              shot={shot}
              beat={beats[shot.beatIndex - 1]}
              assets={assets}
              order={pickIndex >= 0 ? pickIndex + 1 : null}
              path={pickIndex >= 0 ? picks[pickIndex].path : null}
              upscaleNote={upscale}
              onToggle={() => toggle(shot)}
              onPath={(path) => choosePath(shot.beatIndex, path)}
            />
          );
        })}
      </ol>
      <div className="sticky bottom-0 flex flex-wrap items-center gap-3 border-t bg-background py-2">
        <span className={cn("text-xs", problem ? "text-destructive" : "text-muted-foreground")} data-testid="short-totals">
          Short: {totals.text}
        </span>
        {picks.length ? (
          <Button size="xs" variant="ghost" onClick={() => setPicks([])}>
            <X /> Clear
          </Button>
        ) : null}
        <Button size="sm" className="ml-auto" disabled={busy || picks.length === 0 || problem !== null} onClick={() => void create()} title={problem ?? (picks.length ? undefined : "Tick at least one beat")}>
          <Scissors /> Create Short
        </Button>
      </div>
      {problem ? <Notice tone="warn">{problem}</Notice> : null}
      {error ? <Notice>{error}</Notice> : null}
    </section>
  );
}

function BeatPick({
  shot,
  beat,
  assets,
  order,
  path,
  upscaleNote,
  onToggle,
  onPath,
}: {
  shot: Shot;
  beat?: { durationSeconds: number; spokenLine: string; visual: string; section?: string };
  assets: Map<string, Asset>;
  order: number | null;
  path: ShortPath | null;
  upscaleNote: string | null;
  onToggle: () => void;
  onPath: (path: ShortPath) => void;
}) {
  const availability = pathAvailability(shot);
  const still = shot.still.state === "approved" ? assets.get(shot.still.assetId) : undefined;
  const clip = shot.clip.state === "approved" ? assets.get(shot.clip.assetId) : undefined;
  const pickable = defaultPath(availability) !== null;
  const stretch = clip ? describeStretch(clip.width, clip.height) : null;
  const ticked = order !== null;
  return (
    <li className={cn("rounded-xl border p-2", ticked && "border-primary/60 bg-primary/5")} data-testid="short-beat">
      <div className="flex gap-3">
        <div className="w-40 shrink-0">
          {still && ticked && path !== "regenerate" ? (
            <CropPreview still={still} focusX={0.5} />
          ) : still ? (
            <AssetMedia asset={still} className="aspect-video w-full rounded-md" />
          ) : (
            <div className="flex aspect-video w-full items-center justify-center rounded-md border border-dashed text-xs text-muted-foreground">No approved still</div>
          )}
        </div>
        <div className="min-w-0 flex-1 space-y-1.5 text-xs">
          <label className={cn("flex items-center gap-2 text-sm", !pickable && "text-muted-foreground")}>
            <input type="checkbox" checked={ticked} disabled={!pickable && !ticked} onChange={onToggle} aria-label={`Use beat ${shot.beatIndex}`} />
            <span className="font-medium">Beat {shot.beatIndex}</span>
            <span className="text-xs text-muted-foreground">{formatSeconds(beat?.durationSeconds ?? 0)}</span>
            {beat?.section ? <Badge variant="outline">{beat.section}</Badge> : null}
            {order ? <Badge>#{order} in the Short</Badge> : null}
          </label>
          <p className="line-clamp-2 text-muted-foreground">{beat?.spokenLine ? `“${beat.spokenLine}” · ` : ""}{beat?.visual}</p>
          {!pickable ? <p className="text-muted-foreground">{availability.regenerate}</p> : null}
          {ticked ? (
            <fieldset className="space-y-1" aria-label={`Beat ${shot.beatIndex} path`}>
              {PATHS.map((option) => {
                const reason = availability[option];
                return (
                  <label key={option} className={cn("flex items-start gap-2", reason && "text-muted-foreground")}>
                    <input type="radio" name={`path-${shot.id}`} className="mt-0.5" checked={path === option} disabled={reason !== null} onChange={() => onPath(option)} />
                    <span>
                      <span className="font-medium">{PATH_HINTS[option].label}</span> · {reason ?? PATH_HINTS[option].hint}
                    </span>
                  </label>
                );
              })}
            </fieldset>
          ) : null}
          {ticked && path === "reframe" && stretch ? (
            <p className={stretch.soft ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground"}>
              Source clip {stretch.text}.{stretch.soft ? ` Above ${REFRAME_STRETCH_WARNING}x the beat looks soft; upscale or regenerate keeps it sharp.` : ""}
            </p>
          ) : null}
          {ticked && path === "upscale" && upscaleNote ? <p className="text-muted-foreground">{upscaleNote}</p> : null}
          {ticked && path !== "regenerate" ? <p className="text-muted-foreground">The box is centered for now; Create Short places it on the subject, and you can move it after.</p> : null}
        </div>
      </div>
    </li>
  );
}

/** The horizontal still with the 9:16 crop box at `focusX`; the sides outside it are dimmed. */
export function CropPreview({ still, focusX, className }: { still: Asset; focusX: number; className?: string }) {
  const box = cropBox(focusX, still.width, still.height);
  return (
    <div className={cn("relative aspect-video w-full overflow-hidden rounded-md", className)} data-testid="crop-preview">
      <AssetMedia asset={still} className="size-full" />
      <div className="pointer-events-none absolute inset-y-0 left-0 bg-black/55" style={{ width: `${box.left * 100}%` }} />
      <div className="pointer-events-none absolute inset-y-0 right-0 bg-black/55" style={{ width: `${(1 - box.left - box.width) * 100}%` }} />
      <div
        className="pointer-events-none absolute inset-y-0 border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.4)]"
        style={{ left: `${box.left * 100}%`, width: `${box.width * 100}%` }}
        aria-label={`Vertical crop at ${Math.round(focusX * 100)}% across`}
        role="img"
      />
    </div>
  );
}

/** What Create Short returned: subjects not found, the upscaler's state, and any upscale proposals for the gate. */
function Created({ result, onDismiss }: { result: DeriveShortResult; onDismiss: () => void }) {
  const { submitted } = useProject();
  const regenerate = result.picks.filter((pick) => pick.path === "regenerate").map((pick) => pick.beatIndex);
  return (
    <section className="space-y-2 rounded-xl border p-3" aria-label="Short created">
      <div className="flex items-center gap-2 text-sm">
        <Check className="size-4 text-emerald-600" aria-hidden />
        <span className="font-medium">Created {result.content.title}</span>
        <span className="text-xs text-muted-foreground">{result.content.shots.length} beats</span>
        <Button size="icon-xs" variant="ghost" className="ml-auto" onClick={onDismiss} aria-label="Dismiss">
          <X />
        </Button>
      </div>
      {result.fellBack.length ? (
        <Notice tone="warn">The subject could not be found in the still for source beat{result.fellBack.length === 1 ? "" : "s"} {result.fellBack.join(", ")}, so the crop is centered. Move it below.</Notice>
      ) : null}
      {result.upscale.note ? <Notice tone="muted">{result.upscale.note}</Notice> : null}
      {regenerate.length ? (
        <p className="text-xs text-muted-foreground">
          Beat{regenerate.length === 1 ? "" : "s"} {regenerate.join(", ")} regenerate: compose a vertical still, then a clip, from the Short&apos;s beats below or on the Shots tab.
        </p>
      ) : null}
      {result.upscaleProposals.map((proposal) => (
        <ProposalCard key={proposal.id} proposal={proposal} onSubmitted={(results) => submitted(submittedJobIds(results))} />
      ))}
    </section>
  );
}

function ShortsList({ shorts, videos, host, openFirst }: { shorts: ContentPiece[]; videos: ContentPiece[]; host: PanelProps["host"]; openFirst: string | null }) {
  const { view, selectContent } = useProject();
  // The Short just created starts with its beats open, until another is chosen.
  const [chosen, setOpen] = useState<string | null | undefined>(undefined);
  const open = chosen === undefined ? openFirst : chosen;
  if (shorts.length === 0) return <p className="text-xs text-muted-foreground">No Shorts yet.</p>;
  function go(contentId: string, panel: string) {
    selectContent?.(contentId);
    host.openPanel(panel);
  }
  return (
    <section className="space-y-2" aria-label="Shorts">
      <h2 className="text-sm font-semibold">Shorts</h2>
      <ul className="space-y-2">
        {shorts.map((short) => {
          const progress = shortProgress(short, view.exports);
          const source = videos.find((entry) => entry.id === short.derivedFrom?.contentId);
          const expanded = open === short.id;
          return (
            <li key={short.id} className="rounded-xl border" data-testid="short-row">
              <div className="flex flex-wrap items-center gap-2 p-2 text-sm">
                <span className="font-medium">{short.title}</span>
                <span className="text-xs text-muted-foreground">from {source?.title ?? "a Video"}</span>
                <Badge variant={progress.approved === progress.total ? "secondary" : "outline"}>{progress.approved} / {progress.total} approved</Badge>
                <Badge variant={progress.exported ? "secondary" : "outline"}>{progress.exported ? "Exported" : "Not exported"}</Badge>
                <div className="ml-auto flex gap-1">
                  <Button size="xs" variant="ghost" onClick={() => setOpen(expanded ? null : short.id)} aria-expanded={expanded}>
                    Beats
                  </Button>
                  <Button size="xs" variant="outline" onClick={() => go(short.id, VIDEO_PANELS.shots)}>
                    <ImagePlus /> Shots
                  </Button>
                  <Button size="xs" variant="outline" onClick={() => go(short.id, VIDEO_PANELS.export)}>
                    <Film /> Export
                  </Button>
                </div>
              </div>
              {expanded ? (
                <div className="space-y-2 border-t p-2">
                  {short.shots.map((shot) => (
                    <ShortBeat key={shot.id} short={short} shot={shot} source={source} />
                  ))}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** One beat of a Short: its path, and the controls that path needs (focus, use the crop, compose). */
function ShortBeat({ short, shot, source }: { short: ContentPiece; shot: Shot; source?: ContentPiece }) {
  const { projectId, view, refresh, notify, propose, jobs, submitted } = useProject();
  const assets = new Map(view.assets.map((asset) => [asset.id, asset]));
  const path = short.derivedFrom?.paths[shot.beatIndex - 1] ?? null;
  const sourceBeat = short.derivedFrom?.beats[shot.beatIndex - 1];
  const still = shot.still.state === "approved" ? assets.get(shot.still.assetId) : undefined;
  // A regenerate beat has no still of its own yet: show the Video's, which the vertical still is recomposed from.
  const sourceSlot = source?.shots.find((entry) => entry.beatIndex === sourceBeat)?.still;
  const sourceStill = !still && sourceSlot?.state === "approved" ? assets.get(sourceSlot.assetId) : undefined;
  const crop = shot.clip.state === "empty" ? undefined : shot.clip.candidateIds.map((id) => assets.get(id)).find((asset) => asset?.provenance.source === "derived" && asset.provenance.method === "crop_9x16");
  const [busy, setBusy] = useState(false);
  const [upscale, setUpscale] = useState<GenerationProposal | null>(null);
  const running = jobs.unfinished.some(({ request: { target } }) => target.kind === "shot" && target.contentId === short.id && target.beatIndex === shot.beatIndex && target.slot === "clip");
  const upscalable = path === "upscale" ? cropToUpscale(shot.clip, (id) => assets.get(id), running) : null;

  /** Rebuilds the upscale proposal `derive_short` made, for the gate here (it is not kept after leaving the tab). */
  async function proposeUpscale(cropAsset: NonNullable<typeof upscalable>) {
    setBusy(true);
    try {
      setUpscale(await callTool<GenerationProposal>("propose_candidates", upscaleRequest(projectId, short.id, shot.beatIndex, cropAsset), projectId));
    } catch (cause) {
      notify("error", errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function run(work: () => Promise<void>) {
    setBusy(true);
    try {
      await work();
      await refresh();
    } catch (cause) {
      notify("error", errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex gap-3 text-xs" data-testid="short-beat-detail">
      <div className="w-40 shrink-0">
        {still && shot.reframe ? (
          <FocusSlider short={short} shot={shot} still={still} />
        ) : still ? (
          <AssetMedia asset={still} className={cn("w-full rounded-md", still.width > still.height ? "aspect-video" : "aspect-[9/16] max-h-48")} />
        ) : sourceStill ? (
          <div className="space-y-0.5">
            <AssetMedia asset={sourceStill} className="aspect-video w-full rounded-md opacity-70" />
            <div className="text-muted-foreground">The Video&apos;s still</div>
          </div>
        ) : null}
      </div>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">Beat {shot.beatIndex}</span>
          {sourceBeat ? <span className="text-muted-foreground">from Video beat {sourceBeat}</span> : null}
          {path ? <Badge variant="outline">{PATH_HINTS[path].label}</Badge> : null}
          <span className="text-muted-foreground">{shot.clip.state === "approved" ? "Clip approved" : shot.still.state === "approved" ? "Needs a clip" : "Needs a vertical still"}</span>
        </div>
        {shot.reframe ? <p className="text-muted-foreground">Reframed at export. Drag the slider to move the vertical crop; export again to see it.</p> : null}
        {path === "upscale" && shot.clip.state !== "approved" ? (
          <div className="flex flex-wrap items-center gap-2">
            {crop ? (
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void run(async () => void (await callTool("approve", { kind: "clip", assetId: crop.id, contentId: short.id, beatIndex: shot.beatIndex }, projectId)))}
              >
                <Check /> Use the crop as is
              </Button>
            ) : null}
            {upscalable && !upscale ? (
              <Button size="xs" variant="outline" disabled={busy} onClick={() => void proposeUpscale(upscalable)}>
                <Maximize2 /> Upscale this crop
              </Button>
            ) : null}
            <span className="text-muted-foreground">
              {upscalable ? "Use the 9:16 crop as is, like a reframe, or send it to an upscaler (credits)." : "Approves the 9:16 crop without upscaling, like a reframe. Or wait for the upscaled clip on the Shots tab."}
            </span>
          </div>
        ) : null}
        {upscale ? (
          <div className="max-w-xl">
            <ProposalCard
              key={upscale.id}
              proposal={upscale}
              onSubmitted={(results) => {
                submitted(submittedJobIds(results));
                void refresh();
              }}
            />
          </div>
        ) : null}
        {path === "regenerate" && shot.clip.state !== "approved" ? (
          <div className="flex flex-wrap gap-2">
            <Button
              size="xs"
              variant={shot.still.state === "approved" ? "outline" : "default"}
              disabled={busy}
              onClick={() => void run(async () => propose(await callTool<GenerationProposal>("compose_still", { contentId: short.id, beatIndex: shot.beatIndex }, projectId), "workspace"))}
            >
              <ImagePlus /> Compose vertical still
            </Button>
            <Button
              size="xs"
              variant={shot.still.state === "approved" ? "default" : "outline"}
              disabled={busy || shot.still.state !== "approved"}
              title={shot.still.state === "approved" ? undefined : "Approve a vertical still on the Shots tab first"}
              onClick={() => void run(async () => propose(await callTool<GenerationProposal>("generate_clip", { contentId: short.id, beatIndex: shot.beatIndex }, projectId), "workspace"))}
            >
              <Clapperboard /> Make clip
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** The crop box on the still with a slider; the box moves live and `set_reframe` saves once the slider rests. */
function FocusSlider({ short, shot, still }: { short: ContentPiece; shot: Shot; still: Asset }) {
  const { projectId, refresh, notify } = useProject();
  const saved = shot.reframe?.focusX ?? 0.5;
  const [focus, setFocus] = useState(saved);
  const [loaded, setLoaded] = useState(saved);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  if (saved !== loaded) {
    setLoaded(saved);
    setFocus(saved);
  }
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  function move(value: number) {
    setFocus(value);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      void (async () => {
        try {
          await callTool("set_reframe", { contentId: short.id, beatIndex: shot.beatIndex, focusX: value }, projectId);
          await refresh();
        } catch (cause) {
          notify("error", errorMessage(cause));
        }
      })();
    }, 400);
  }

  return (
    <div className="space-y-1">
      <CropPreview still={still} focusX={focus} />
      <input
        type="range"
        min={0}
        max={1}
        step={0.01}
        value={focus}
        onChange={(event) => move(Number(event.target.value))}
        aria-label={`Beat ${shot.beatIndex} crop position`}
        className="w-full"
      />
    </div>
  );
}
