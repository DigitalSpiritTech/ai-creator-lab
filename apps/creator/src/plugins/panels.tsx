/**
 * Attaches a component to each installed panel in the browser and re-exports the app registry
 * with them. The project shell imports the registry from here so the components are in place.
 *
 * A plugin package that ships its own panels exports a `Record<panelId, PanelComponent>` that is
 * registered here (Social Post's). UGC Ad's and Video's panels are app components because they
 * share the project context and the candidate cards.
 * @packageDocumentation
 */
"use client";

import { SOCIAL_POST_CHAT_HINTS, SOCIAL_POST_JOB_PLACES, SOCIAL_POST_PANEL_COMPONENTS } from "@creator-lab/content-social-post/panels";
import { UGC_AD_CONTENT_TYPE, UGC_AD_PANELS } from "@creator-lab/content-ugc-ad";
import { VIDEO_CONTENT_TYPE, VIDEO_PANELS } from "@creator-lab/content-video";
import { registerChatHints } from "@/lib/client/chat-hints";
import { type JobPlaces, type TargetKind, registerJobPlaces } from "@/lib/client/job-toasts";
import type { PanelProps } from "@creator-lab/core/registry";
import { AssetsTab } from "@/components/project/assets-tab";
import { DocumentsTab } from "@/components/project/documents-tab";
import { ExportTab } from "@/components/project/export-tab";
import { QuickAdTab } from "@/components/project/quick-ad-tab";
import { ScriptTab } from "@/components/project/script-tab";
import { ShortsTab } from "@/components/project/shorts-tab";
import { ShotsTab } from "@/components/project/shots-tab";
import { type PanelComponent, appPlugins } from "@/plugins/registry";

function UgcAdDocuments({ host }: PanelProps) {
  return <DocumentsTab openScript={() => host.openPanel(UGC_AD_PANELS.script)} />;
}

const UGC_AD_PANEL_COMPONENTS: Record<string, PanelComponent> = {
  [UGC_AD_PANELS.documents]: UgcAdDocuments,
  [UGC_AD_PANELS.script]: ScriptTab,
  [UGC_AD_PANELS.shots]: ShotsTab,
  [UGC_AD_PANELS.assets]: AssetsTab,
  [UGC_AD_PANELS.export]: ExportTab,
  [UGC_AD_PANELS.quick]: QuickAdTab,
};

function VideoDocuments({ host }: PanelProps) {
  return <DocumentsTab openScript={() => host.openPanel(VIDEO_PANELS.script)} />;
}

/**
 * The Video's panels draw with the Ad's components (the same shots, script, assets, and export; each
 * follows the piece's format), plus the Shorts tab.
 */
const VIDEO_PANEL_COMPONENTS: Record<string, PanelComponent> = {
  [VIDEO_PANELS.documents]: VideoDocuments,
  [VIDEO_PANELS.script]: ScriptTab,
  [VIDEO_PANELS.shots]: ShotsTab,
  [VIDEO_PANELS.assets]: AssetsTab,
  [VIDEO_PANELS.export]: ExportTab,
  [VIDEO_PANELS.shorts]: ShortsTab,
};

appPlugins.registerPanelComponents(UGC_AD_PANEL_COMPONENTS);
appPlugins.registerPanelComponents(VIDEO_PANEL_COMPONENTS);
appPlugins.registerPanelComponents(SOCIAL_POST_PANEL_COMPONENTS);

// The empty chat's example per content type; the Ad's line is the shell's default.
registerChatHints({
  [VIDEO_CONTENT_TYPE]:
    "Tell the assistant what the video covers, who watches it, and the tone; it outlines the chapters first, then writes the beats. For example: “A ten-minute YouTube video where Avery Lane shows how the Ridgeline 32 oz stays cold through a week of commutes, calm and practical, in four chapters.”",
});
registerChatHints(SOCIAL_POST_CHAT_HINTS);

/**
 * Where each generation target's placeholder tile is drawn, by the component that draws it (the one
 * mapping the finished-job toasts follow). Faces, bodies, reference sheets, product photos, and
 * loose results are in the Assets tab; a beat's still, clip, and voice-over in the Shots tab (a
 * Short's too, with the Short selected; a Quick Ad's beat is on its mode's panel, from the
 * registry); an Ad's recording and its transcript in the Export tab (the cutaways section). A
 * plugin piece's slot (`piece`) is placed by its plugin.
 */
const TILE_COMPONENTS: Partial<Record<TargetKind, PanelComponent>> = {
  character_reference: AssetsTab,
  reference_sheet: AssetsTab,
  product_image: AssetsTab,
  loose: AssetsTab,
  shot: ShotsTab,
  take: ExportTab,
};

/** A content type's places: for each target kind, the panel holding the component that draws its tile. */
export function placesFrom(components: Readonly<Record<string, PanelComponent>>, tiles: Partial<Record<TargetKind, PanelComponent>> = TILE_COMPONENTS): JobPlaces {
  const found: JobPlaces = {};
  for (const [kind, component] of Object.entries(tiles) as [TargetKind, PanelComponent][]) {
    const panelId = Object.keys(components).find((id) => components[id] === component);
    if (panelId) found[kind] = panelId;
  }
  return found;
}

registerJobPlaces({
  [UGC_AD_CONTENT_TYPE]: placesFrom(UGC_AD_PANEL_COMPONENTS),
  [VIDEO_CONTENT_TYPE]: placesFrom(VIDEO_PANEL_COMPONENTS),
});
registerJobPlaces(SOCIAL_POST_JOB_PLACES);

export { appPlugins };
