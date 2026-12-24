/**
 * Candidate grid: thumbnails with Select, Approve, Archive, Refine, and Regenerate with. Approve is
 * supplied by the caller (lock a face or body, approve a sheet, a still, or a clip); Refine asks
 * `refine_still` and Regenerate with asks `regenerate_with` (the candidate's own shot spec for
 * another recipe) for a proposal that lands in the chat panel's gate.
 * @packageDocumentation
 */
"use client";

import { AlertTriangle, Archive, Check, Loader2, Maximize2, RefreshCw, Wand2 } from "lucide-react";
import { useRef, useState } from "react";
import { RecipePicker, useRecipeOptions } from "@/components/cards/recipe-picker";
import { AssetMedia } from "@/components/media/asset-media";
import { type PendingTile, useProject } from "@/components/project/project-context";
import { Badge } from "@creator-lab/ui/badge";
import { Button } from "@creator-lab/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@creator-lab/ui/dialog";
import { Input } from "@creator-lab/ui/input";
import { callTool, errorMessage } from "@/lib/client/api";
import { type FocusTarget, busyProps, focusedControl, keepFocus } from "@/lib/client/focus";
import type { Asset, GenerationProposal } from "@/lib/client/types";
import { cn } from "@creator-lab/ui/utils";
import type { ContentFormat } from "@creator-lab/core/domain/format";

export interface CandidateGridProps {
  assets: Asset[];
  approvedId?: string | null;
  approveLabel?: string;
  onApprove?: (asset: Asset) => Promise<void>;
  /** Shown under the full-size view, for example the reference sheet checklist. */
  inspection?: React.ReactNode;
  /** Jobs still running (or just failed) for this grid: one placeholder tile each, where the result will land. */
  pending?: PendingTile[];
  /** Extra controls under a card, for example "Use as" on a loose asset. */
  extra?: (asset: Asset) => React.ReactNode;
  /** Short placeholder tiles, for audio takes rather than 9:16 images. */
  compact?: boolean;
  /** The tiles' shape: vertical 9:16 (the default) or horizontal 16:9 for a Video's stills and clips. */
  format?: ContentFormat;
  className?: string;
  /** The id of a message about approving (such as a refusal), tied to each Approve button. */
  approveDescribedBy?: string;
  /** Whether a candidate can be approved (default: every one); one that cannot shows no Approve. */
  canApprove?: (asset: Asset) => boolean;
  /**
   * Where keyboard focus goes after an approval removes the pressed Approve (D29), first that can take
   * it: for example the step's next action. Then the approved card's Select, then the grid's first button.
   */
  focusAfterApprove?: FocusTarget[];
}

function tileClass(format: ContentFormat): string {
  return format === "16:9" ? "aspect-video" : "aspect-[9/16] max-h-64";
}

export function CandidateGrid({ assets, approvedId, approveLabel = "Approve", onApprove, inspection, pending = [], extra, compact = false, format = "9:16", className, approveDescribedBy, canApprove, focusAfterApprove }: CandidateGridProps) {
  const [selected, setSelected] = useState<string | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  // The grid's first button, when the card that held focus is gone (archived, or approved out of the grid).
  const firstButton = () => grid.current?.querySelector<HTMLButtonElement>("button") ?? null;
  const [viewing, setViewing] = useState<Asset | null>(null);
  if (assets.length === 0 && pending.length === 0) return null;
  return (
    <>
      <div ref={grid} className={cn("grid grid-cols-2 gap-3 lg:grid-cols-4", className)}>
        {pending.map((tile) => <PendingCard key={tile.id} tile={tile} compact={compact} format={format} />)}
        {assets.map((asset) => (
          <CandidateCard
            key={asset.id}
            asset={asset}
            approved={asset.id === approvedId}
            selected={asset.id === selected}
            onSelect={() => setSelected((current) => (current === asset.id ? null : asset.id))}
            onView={() => setViewing(asset)}
            approveLabel={approveLabel}
            onApprove={canApprove && !canApprove(asset) ? undefined : onApprove}
            extra={extra?.(asset)}
            format={format}
            approveDescribedBy={approveDescribedBy}
            focusAfterApprove={focusAfterApprove}
            firstButton={firstButton}
          />
        ))}
      </div>
      <Dialog open={viewing !== null} onOpenChange={(open) => !open && setViewing(null)}>
        <DialogContent className="sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>Full size</DialogTitle>
            <DialogDescription>Inspect the candidate before approving it.</DialogDescription>
          </DialogHeader>
          {viewing ? <AssetMedia asset={viewing} controls className="max-h-[70vh] w-full rounded-lg" /> : null}
          {inspection}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Where a candidate will appear: a spinner and the recipe while the job runs, the error when it failed. */
function PendingCard({ tile, compact = false, format }: { tile: PendingTile; compact?: boolean; format: ContentFormat }) {
  return (
    <div
      className={cn("flex flex-col overflow-hidden rounded-xl border bg-card text-xs", tile.failed ? "border-destructive/50" : "border-dashed")}
      data-testid="pending-card"
      role="status"
      aria-live="polite"
    >
      <div className={cn("flex w-full flex-col items-center justify-center gap-2 bg-muted/60 p-3 text-center", compact ? "min-h-24" : tileClass(format))}>
        {tile.failed ? <AlertTriangle className="size-5 text-destructive" aria-hidden /> : <Loader2 className="size-5 animate-spin text-muted-foreground" aria-hidden />}
        <span className={cn("font-medium", tile.failed && "text-destructive")}>{tile.failed ? "Failed" : tile.status}</span>
        <span className="line-clamp-4 text-muted-foreground">{tile.failed ?? "The result lands here."}</span>
      </div>
      <div className="p-2">
        <span className="truncate text-muted-foreground" title={tile.label}>{tile.label}</span>
      </div>
    </div>
  );
}

function CandidateCard({
  asset,
  approved,
  selected,
  onSelect,
  onView,
  approveLabel,
  onApprove,
  extra,
  format,
  approveDescribedBy,
  focusAfterApprove = [],
  firstButton,
}: {
  asset: Asset;
  approved: boolean;
  selected: boolean;
  onSelect: () => void;
  onView: () => void;
  approveLabel: string;
  onApprove?: (asset: Asset) => Promise<void>;
  extra?: React.ReactNode;
  format: ContentFormat;
  approveDescribedBy?: string;
  focusAfterApprove?: FocusTarget[];
  firstButton: () => HTMLButtonElement | null;
}) {
  const { refresh, propose, notify } = useProject();
  const [busy, setBusy] = useState<string | null>(null);
  const [refining, setRefining] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [swapping, setSwapping] = useState(false);
  const selectButton = useRef<HTMLButtonElement>(null);
  const madeBy = asset.provenance.source === "generated" ? asset.provenance.recipeId : null;
  const { view: options } = useRecipeOptions(asset.projectId ?? undefined, { assetId: asset.id }, swapping);
  const recipe = asset.provenance.source === "generated" ? asset.provenance.recipeId : asset.provenance.source;
  const still = asset.kind === "image" || asset.kind === "sheet";
  const audio = asset.kind === "audio";

  async function act(label: string, work: () => Promise<void>) {
    if (busy !== null) return;
    // The pressed button stays focusable while the request runs (aria-disabled), so a refusal leaves
    // focus on it; an approval or an archive removes it, and focus goes to what replaced it.
    const origin = focusedControl();
    setBusy(label);
    try {
      await work();
      await refresh();
    } catch (cause) {
      notify("error", errorMessage(cause));
    } finally {
      setBusy(null);
    }
    if (label === "approve") void keepFocus(origin, [...focusAfterApprove, () => selectButton.current, firstButton]);
    if (label === "archive") void keepFocus(origin, [firstButton]);
  }

  return (
    <div
      className={cn(
        "flex flex-col overflow-hidden rounded-xl border bg-card text-xs",
        selected && "ring-2 ring-primary",
        approved && "border-emerald-500 ring-2 ring-emerald-500/40",
      )}
      data-testid="candidate-card"
    >
      {audio ? (
        <div className="p-2 pb-0">
          <AssetMedia asset={asset} />
        </div>
      ) : (
        <button type="button" onClick={onView} className={cn("group relative w-full bg-muted", tileClass(format))} aria-label="View full size">
          <AssetMedia asset={asset} className="size-full" />
          <Maximize2 className="absolute top-2 right-2 size-4 text-white opacity-0 drop-shadow group-hover:opacity-100" aria-hidden />
        </button>
      )}
      <div className="flex flex-col gap-2 p-2">
        <div className="flex items-center justify-between gap-1">
          <span className="truncate text-muted-foreground" title={recipe}>{recipe}</span>
          {approved ? <Badge className="bg-emerald-600 text-white">Approved</Badge> : null}
          {asset.provenance.source === "generated" && asset.provenance.mock ? <Badge variant="outline">Mock</Badge> : null}
        </div>
        <div className="flex flex-wrap gap-1">
          <Button ref={selectButton} size="xs" variant={selected ? "secondary" : "outline"} onClick={onSelect} aria-pressed={selected}>
            {selected ? "Selected" : "Select"}
          </Button>
          {onApprove && !approved ? (
            <Button size="xs" {...busyProps(busy !== null)} aria-describedby={approveDescribedBy} onClick={() => void act("approve", () => onApprove(asset))}>
              <Check /> {approveLabel}
            </Button>
          ) : null}
          {!approved ? (
            <Button
              size="xs"
              variant="ghost"
              {...busyProps(busy !== null)}
              onClick={() => void act("archive", async () => void (await callTool("archive_asset", { assetId: asset.id }, asset.projectId ?? undefined)))}
            >
              <Archive /> Archive
            </Button>
          ) : null}
          {still && asset.projectId ? (
            <Button size="xs" variant="ghost" onClick={() => setRefining((open) => !open)} aria-expanded={refining}>
              <Wand2 /> Refine
            </Button>
          ) : null}
          {madeBy && asset.projectId && !approved && !audio ? (
            <Button size="xs" variant="ghost" onClick={() => setSwapping((open) => !open)} aria-expanded={swapping}>
              <RefreshCw /> Regenerate with…
            </Button>
          ) : null}
        </div>
        {swapping && madeBy ? (
          <RecipePicker
            view={options}
            value={madeBy}
            currentTitle={madeBy}
            excludeCurrent
            disabled={busy !== null}
            label="Regenerate with another recipe"
            onChange={(recipeId) =>
              void act("regenerate", async () => {
                const proposal = await callTool<GenerationProposal>("regenerate_with", { assetId: asset.id, projectId: asset.projectId ?? undefined, recipeId }, asset.projectId ?? undefined);
                propose(proposal, "workspace");
                setSwapping(false);
              })
            }
          />
        ) : null}
        {refining ? (
          <form
            className="flex gap-1"
            onSubmit={(event) => {
              event.preventDefault();
              if (!instruction.trim()) return;
              void act("refine", async () => {
                const proposal = await callTool<GenerationProposal>("refine_still", { assetId: asset.id, instruction: instruction.trim() }, asset.projectId ?? undefined);
                propose(proposal, "workspace");
                setInstruction("");
                setRefining(false);
              });
            }}
          >
            <Input value={instruction} onChange={(event) => setInstruction(event.target.value)} placeholder="Warmer light, bottle label facing camera" className="h-7 text-xs" aria-label="Refine instruction" />
            <Button size="xs" type="submit" disabled={busy !== null || !instruction.trim()}>Propose</Button>
          </form>
        ) : null}
        {extra}
      </div>
    </div>
  );
}
