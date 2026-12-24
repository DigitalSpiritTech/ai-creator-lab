/**
 * A series' Export tab (D25): the Ad's export panel on the chosen episode (the component export,
 * one clip per beat; an episode takes no recording with cutaways), headed by the episode's number
 * and title, and once that episode is exported, the next episode offered: open it when its shots
 * are planned, open its script when one is written, write its script when it is only outlined, or
 * add it on the Series tab when the outline has no next episode.
 * @packageDocumentation
 */
"use client";

import { ArrowRight } from "lucide-react";
import type { PanelProps } from "@creator-lab/core/registry";
import { MICRODRAMA_PANELS } from "@creator-lab/content-microdrama";
import { selectedContent, useProject } from "@/components/project/project-context";
import { ExportTab } from "@/components/project/export-tab";
import { Button } from "@creator-lab/ui/button";
import { Notice } from "@/components/shell/page-header";
import { type EpisodeRow, episodeExportNote, episodeRows, nextEpisodeAfter, seriesOf } from "@/lib/client/microdrama";

export function EpisodeExportTab({ host }: Partial<PanelProps>) {
  const { view, selectedContentId, selectContent, focusDocument } = useProject();
  const content = selectedContent(view.contents, selectedContentId);
  const episode = content?.episode ? (view.episodes ?? []).find((entry) => entry.contentId === content.id) : undefined;
  const rows = episodeRows(seriesOf(view)?.series ?? null, view.outline ?? [], view.episodes ?? []);
  const next = episode ? nextEpisodeAfter(episode.number, rows) : null;
  return (
    <div className="space-y-6">
      {episode && episodeExportNote(episode) ? (
        // Said before the export; the export still runs (the server does not refuse it).
        <div data-testid="episode-export-length">
          <Notice tone="warn">{episodeExportNote(episode)}</Notice>
        </div>
      ) : null}
      <ExportTab />
      {episode?.exportAssetId ? (
        <NextEpisode
          after={episode.number}
          next={next}
          open={(row) => {
            if (row.state === "planned") {
              selectContent?.(row.episode.contentId);
              return;
            }
            focusDocument?.({ ...(row.state === "script" ? { scriptId: row.scriptId } : { newEpisode: { number: row.number, title: row.title } }), nonce: Date.now() });
            host?.openPanel(MICRODRAMA_PANELS.script);
          }}
          openSeries={() => host?.openPanel(MICRODRAMA_PANELS.series)}
        />
      ) : null}
    </div>
  );
}

/** What comes after an exported episode, as one button. */
export function NextEpisode({ after, next, open, openSeries }: { after: number; next: EpisodeRow | null; open(row: EpisodeRow): void; openSeries(): void }) {
  return (
    <section className="space-y-2 rounded-xl border p-4 text-sm" aria-labelledby="next-episode-heading" data-testid="next-episode">
      <h2 id="next-episode-heading" className="text-sm font-semibold">Next episode</h2>
      {next ? (
        <>
          <p className="text-xs text-muted-foreground">
            Episode {after} is exported. Episode {next.number}, “{next.title}”,{" "}
            {next.state === "planned" ? "has its shots planned." : next.state === "script" ? "has a script; plan its shots next." : "is outlined with no script yet."}
          </p>
          <Button size="sm" onClick={() => open(next)}>
            {next.state === "planned" ? `Open episode ${next.number}` : next.state === "script" ? `Open episode ${next.number}'s script` : `Write episode ${next.number}'s script`} <ArrowRight />
          </Button>
        </>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">Episode {after} is exported and the outline has no episode after it yet.</p>
          <Button size="sm" variant="outline" onClick={openSeries}>
            Add the next episode on the Series tab <ArrowRight />
          </Button>
        </>
      )}
    </section>
  );
}
