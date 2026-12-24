/**
 * Attaches a component to each installed panel in the browser and re-exports the app registry
 * with them. The project shell imports the registry from here so the components are in place.
 *
 * A plugin package that ships its own panels exports a `Record<panelId, PanelComponent>` that is
 * registered here (Social Post's). UGC Ad's, Video's, and Microdrama's panels are app components
 * because they share the project context and the candidate cards.
 * @packageDocumentation
 */
"use client";

import { SOCIAL_POST_CHAT_HINTS, SOCIAL_POST_JOB_PLACES, SOCIAL_POST_PANEL_COMPONENTS, SOCIAL_POST_TOOL_PLACES } from "@creator-lab/content-social-post/panels";
import { UGC_AD_CONTENT_TYPE, UGC_AD_PANELS } from "@creator-lab/content-ugc-ad";
import { VIDEO_CONTENT_TYPE, VIDEO_PANELS } from "@creator-lab/content-video";
import { MICRODRAMA_CONTENT_TYPE, MICRODRAMA_PANELS, MICRODRAMA_TOOLS } from "@creator-lab/content-microdrama";
import { EpisodeExportTab } from "@/components/microdrama/episode-export";
import { SeriesPanel } from "@/components/microdrama/series-panel";
import { registerChatHints } from "@/lib/client/chat-hints";
import { type TargetKind, registerJobPlaces } from "@/lib/client/job-toasts";
import { registerToolPlaces } from "@/lib/client/tool-toasts";
import type { PanelProps } from "@creator-lab/core/registry";
import { AssetsTab, CastAssetsTab } from "@/components/project/assets-tab";
import { DocumentsTab } from "@/components/project/documents-tab";
import { ExportTab } from "@/components/project/export-tab";
import { QuickAdTab } from "@/components/project/quick-ad-tab";
import { ScriptTab } from "@/components/project/script-tab";
import { ShortsTab } from "@/components/project/shorts-tab";
import { ShotsTab } from "@/components/project/shots-tab";
import { type PanelComponent, appPlugins } from "@/plugins/registry";

/**
 * The Documents panel of the Ad and the Video: its "Script" entry opens the panel that draws the
 * Script tab in the same content type. One component for both, so the toast places can find it.
 */
function CoreDocuments({ host }: PanelProps) {
  const script = appPlugins.resolvePanels(host.contentTypeId).find(({ component }) => component === ScriptTab)?.panel.id;
  return <DocumentsTab openScript={() => (script ? host.openPanel(script) : undefined)} />;
}

const UGC_AD_PANEL_COMPONENTS: Record<string, PanelComponent> = {
  [UGC_AD_PANELS.documents]: CoreDocuments,
  [UGC_AD_PANELS.script]: ScriptTab,
  [UGC_AD_PANELS.shots]: ShotsTab,
  [UGC_AD_PANELS.assets]: AssetsTab,
  [UGC_AD_PANELS.export]: ExportTab,
  [UGC_AD_PANELS.quick]: QuickAdTab,
};


/**
 * The Video's panels draw with the Ad's components (the same shots, script, assets, and export; each
 * follows the piece's format), plus the Shorts tab.
 */
const VIDEO_PANEL_COMPONENTS: Record<string, PanelComponent> = {
  [VIDEO_PANELS.documents]: CoreDocuments,
  [VIDEO_PANELS.script]: ScriptTab,
  [VIDEO_PANELS.shots]: ShotsTab,
  [VIDEO_PANELS.assets]: AssetsTab,
  [VIDEO_PANELS.export]: ExportTab,
  [VIDEO_PANELS.shorts]: ShortsTab,
};

/**
 * A Microdrama series' panels (D25): the Series tab (the series document and the episodes), the
 * Ad's script editor with each beat's cast, the Ad's shots board with each beat's cast, the cast on
 * the Assets tab, and the Ad's component export per episode with the next episode offered.
 */
const MICRODRAMA_PANEL_COMPONENTS: Record<string, PanelComponent> = {
  [MICRODRAMA_PANELS.series]: SeriesPanel,
  [MICRODRAMA_PANELS.script]: ScriptTab,
  [MICRODRAMA_PANELS.shots]: ShotsTab,
  [MICRODRAMA_PANELS.assets]: CastAssetsTab,
  [MICRODRAMA_PANELS.export]: EpisodeExportTab,
};

appPlugins.registerPanelComponents(UGC_AD_PANEL_COMPONENTS);
appPlugins.registerPanelComponents(VIDEO_PANEL_COMPONENTS);
appPlugins.registerPanelComponents(MICRODRAMA_PANEL_COMPONENTS);
appPlugins.registerPanelComponents(SOCIAL_POST_PANEL_COMPONENTS);

// The empty chat's example per content type; the Ad's line is the shell's default.
registerChatHints({
  [VIDEO_CONTENT_TYPE]:
    "Tell the assistant what the video covers, who watches it, and the tone; it outlines the chapters first, then writes the beats. For example: “A ten-minute YouTube video where Avery Lane shows how the Ridgeline 32 oz stays cold through a week of commutes, calm and practical, in four chapters.”",
});
registerChatHints(SOCIAL_POST_CHAT_HINTS);
registerChatHints({
  [MICRODRAMA_CONTENT_TYPE]:
    "Tell the assistant what the series is about, who is in it, and how the first episode ends. For example: “The Spare Key: Avery Lane finds a key that is not hers in her mailbox, and her neighbor Jonah Pike says it is not his either. Short episodes, a cliffhanger on each.”",
});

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

/**
 * Where each roster tool the assistant calls shows what it saved, by the component that draws it:
 * the brief, bible, product card, and a restored version in Documents; the script in Script; the
 * shots in Shots; a Short in Shorts; the clip order and the edit decision list in Export (the
 * cutaways section holds the list's editor); the Quick Ad in its panel; sets, linked Library
 * items, and a character's hosted voice in Assets. A content type whose panels lack the component gets no toast for that tool.
 */
const TOOL_COMPONENTS: Record<string, PanelComponent> = {
  save_brief: CoreDocuments,
  save_character_bible: CoreDocuments,
  save_product: CoreDocuments,
  restore_document_version: CoreDocuments,
  save_script: ScriptTab,
  plan_shots: ShotsTab,
  reset_shots: ShotsTab,
  derive_short: ShortsTab,
  set_cut_order: ExportTab,
  save_edl: ExportTab,
  start_quick_ad: QuickAdTab,
  create_set: AssetsTab,
  link_library_item: AssetsTab,
  set_character_voice: AssetsTab,
};

/** For each key (a target kind or a tool), the panel holding the component that draws it. */
export function placesFrom<K extends string>(components: Readonly<Record<string, PanelComponent>>, drawn: Partial<Record<K, PanelComponent>>): Partial<Record<K, string>> {
  const found: Partial<Record<K, string>> = {};
  for (const [key, component] of Object.entries(drawn) as [K, PanelComponent][]) {
    const panelId = Object.keys(components).find((id) => components[id] === component);
    if (panelId) found[key] = panelId;
  }
  return found;
}

registerJobPlaces({
  [UGC_AD_CONTENT_TYPE]: placesFrom(UGC_AD_PANEL_COMPONENTS, TILE_COMPONENTS),
  [VIDEO_CONTENT_TYPE]: placesFrom(VIDEO_PANEL_COMPONENTS, TILE_COMPONENTS),
});
registerJobPlaces({
  [MICRODRAMA_CONTENT_TYPE]: placesFrom(MICRODRAMA_PANEL_COMPONENTS, { ...TILE_COMPONENTS, character_reference: CastAssetsTab, reference_sheet: CastAssetsTab, product_image: CastAssetsTab, loose: CastAssetsTab }),
});
registerJobPlaces(SOCIAL_POST_JOB_PLACES);

registerToolPlaces({
  [UGC_AD_CONTENT_TYPE]: placesFrom(UGC_AD_PANEL_COMPONENTS, TOOL_COMPONENTS) as Record<string, string>,
  [VIDEO_CONTENT_TYPE]: placesFrom(VIDEO_PANEL_COMPONENTS, TOOL_COMPONENTS) as Record<string, string>,
});
registerToolPlaces({
  [MICRODRAMA_CONTENT_TYPE]: {
    ...(placesFrom(MICRODRAMA_PANEL_COMPONENTS, {
      ...TOOL_COMPONENTS,
      save_brief: SeriesPanel,
      save_character_bible: CastAssetsTab,
      restore_document_version: SeriesPanel,
      set_cut_order: EpisodeExportTab,
      create_set: CastAssetsTab,
      link_library_item: CastAssetsTab,
      set_character_voice: CastAssetsTab,
    }) as Record<string, string>),
    [MICRODRAMA_TOOLS.saveSeries]: { panel: MICRODRAMA_PANELS.series, title: "Series saved" },
    [MICRODRAMA_TOOLS.addEpisode]: { panel: MICRODRAMA_PANELS.series, title: "Episode added to the outline" },
  },
});
registerToolPlaces(SOCIAL_POST_TOOL_PLACES);

export { appPlugins };
