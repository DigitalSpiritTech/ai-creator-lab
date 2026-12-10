/**
 * Video, the horizontal content type (PRD F14), as a plugin: a 16:9 piece of up to 64 beats and
 * about ten minutes made in the Video Studio App, built from the same core roster as the Ad (brief,
 * character, face, body, sheet, optional product, script, shots, stills, clips, voice-overs,
 * assembly), plus a Shorts step: vertical Shorts cut from the Video in the same project, each beat
 * reframed, upscaled, or regenerated (`derive_short`, `set_reframe`).
 *
 * The declaration is data only. The panels' React components are registered on the client by the
 * app (`apps/creator/src/plugins/panels.tsx`); the Video's pieces are core content pieces (type
 * `video`, and `short` for its Shorts), so the plugin registers no piece body schema.
 * @packageDocumentation
 */
import { type StepInput, definePlugin } from "@creator-lab/core/registry";

export const VIDEO_PLUGIN_ID = "video";
export const VIDEO_CONTENT_TYPE = "video";
export const VIDEO_STUDIO_APP = { id: "video-studio", label: "Video Studio" } as const;

/** Panel ids, in tab order. */
export const VIDEO_PANELS = {
  documents: "video.documents",
  script: "video.script",
  shots: "video.shots",
  assets: "video.assets",
  export: "video.export",
  shorts: "video.shorts",
} as const;
export type VideoPanelId = (typeof VIDEO_PANELS)[keyof typeof VIDEO_PANELS];

type VideoStep = Omit<StepInput, "contentType" | "id" | "panel"> & { id: string; panel: VideoPanelId };

/**
 * The flow's steps in order, numbered like the Ad's (docs/PRODUCT.md) with Shorts after assembly.
 * The product is optional in a Video: the step is offered, never required.
 */
export const VIDEO_STEPS = [
  { id: "brief", number: 3, title: "Brief", tools: ["save_brief"], panel: VIDEO_PANELS.documents },
  { id: "character", number: 4, title: "Character", tools: ["save_character_bible", "link_library_item"], panel: VIDEO_PANELS.documents },
  { id: "face", number: 5, title: "Face lock", tools: ["generate_face_candidates", "select_reference"], panel: VIDEO_PANELS.assets },
  { id: "body", number: 6, title: "Body reference", tools: ["generate_body_reference", "select_reference"], panel: VIDEO_PANELS.assets },
  { id: "sheet", number: 7, title: "Reference sheet", tools: ["generate_reference_sheet", "approve"], panel: VIDEO_PANELS.assets },
  { id: "product", number: 8, title: "Product (optional)", tools: ["save_product", "generate_product_images", "approve"], panel: VIDEO_PANELS.documents },
  { id: "script", number: 9, title: "Script", tools: ["save_script"], panel: VIDEO_PANELS.script },
  { id: "shots", number: 10, title: "Shots", tools: ["plan_shots", "reset_shots"], panel: VIDEO_PANELS.shots },
  { id: "stills", number: 10, title: "Shots", tools: ["compose_still", "refine_still", "approve"], panel: VIDEO_PANELS.shots },
  { id: "clips", number: 11, title: "Clips", tools: ["generate_clip", "approve"], panel: VIDEO_PANELS.shots },
  { id: "voice", number: 12, title: "Voice-overs", tools: ["extract_voice_sample", "generate_voice_over", "approve"], panel: VIDEO_PANELS.shots },
  { id: "assemble", number: 13, title: "Assemble", tools: ["set_cut_order", "assemble_ad"], panel: VIDEO_PANELS.export },
  { id: "shorts", number: 14, title: "Shorts", tools: ["derive_short", "set_reframe", "compose_still", "generate_clip", "approve", "assemble_ad"], panel: VIDEO_PANELS.shorts },
] as const satisfies readonly VideoStep[];

export type VideoStepId = (typeof VIDEO_STEPS)[number]["id"];

export const videoPlugin = definePlugin({
  id: VIDEO_PLUGIN_ID,
  label: "Video",
  contentTypes: [
    {
      id: VIDEO_CONTENT_TYPE,
      label: "Video",
      app: VIDEO_STUDIO_APP,
      description: "A horizontal 16:9 video up to about ten minutes (1920 x 1080), built around one AI creator character, with Shorts cut from it.",
      pieceType: "video",
      defaultPanel: VIDEO_PANELS.documents,
    },
  ],
  steps: VIDEO_STEPS.map((step) => ({ ...step, tools: [...step.tools], contentType: VIDEO_CONTENT_TYPE })),
  panels: [
    { id: VIDEO_PANELS.documents, contentType: VIDEO_CONTENT_TYPE, title: "Documents", order: 10 },
    { id: VIDEO_PANELS.script, contentType: VIDEO_CONTENT_TYPE, title: "Script", order: 20 },
    { id: VIDEO_PANELS.shots, contentType: VIDEO_CONTENT_TYPE, title: "Shots", order: 30 },
    { id: VIDEO_PANELS.assets, contentType: VIDEO_CONTENT_TYPE, title: "Assets", order: 40 },
    { id: VIDEO_PANELS.export, contentType: VIDEO_CONTENT_TYPE, title: "Export", order: 50 },
    { id: VIDEO_PANELS.shorts, contentType: VIDEO_CONTENT_TYPE, title: "Shorts", order: 60 },
  ],
});
