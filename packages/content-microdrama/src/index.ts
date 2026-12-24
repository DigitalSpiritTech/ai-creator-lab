/**
 * Microdrama (item 14, v1) as a plugin: a vertical series made in the Microdrama App. A series is a
 * project; each episode is a core content piece of type `episode` (9:16, up to 32 beats and 180 s,
 * numbered within the project), made with the same still-then-clip flow as an Ad, beat by beat.
 * Each beat names who is in frame (`inFrame`, up to two linked characters) and one speaker
 * (`speakerId`), so dialogue is shot and reverse shot. The series itself is one versioned document
 * per project (a plugin piece of type `series`: logline, premise, the cast's roles, an outline per
 * episode with its hook and cliffhanger), kept beside the episodes (`documentPieceTypes`).
 *
 * This entry is data only, because it reaches the browser. The tools and the series body schema are
 * in `./server` (and the series contract in `./series`). The panels' components are the app's
 * (task D25); none are registered yet, and the shell says so on each tab.
 * @packageDocumentation
 */
import { MAX_BEATS, MAX_SECONDS } from "@creator-lab/core/domain/content";
import { type StepInput, definePlugin } from "@creator-lab/core/registry";

export const MICRODRAMA_PLUGIN_ID = "microdrama";
/** The content type, named like its piece type, as the Ad's and the Video's are. */
export const MICRODRAMA_CONTENT_TYPE = "episode";
/** The core content piece `type` an episode is stored as. */
export const EPISODE_PIECE_TYPE = "episode";
/** An episode's limits (core's, for this package's readers): at most 32 beats and 180 s. */
export const EPISODE_MAX_BEATS = MAX_BEATS.episode;
export const EPISODE_MAX_SECONDS = MAX_SECONDS.episode!;
/**
 * How close to the episode limit, in seconds, an episode's made length counts as near it (A53): the
 * assistant says so before the next read or the export, and the UI shows it. One figure for both.
 */
export const NEAR_LIMIT_SECONDS = 15;
/** The plugin piece `type` the series document is stored as (one per project). */
export const SERIES_PIECE_TYPE = "series";
export const MICRODRAMA_APP = { id: "microdrama", label: "Microdrama" } as const;

/** Panel ids, in tab order. */
export const MICRODRAMA_PANELS = {
  series: "microdrama.series",
  script: "microdrama.script",
  shots: "microdrama.shots",
  assets: "microdrama.assets",
  export: "microdrama.export",
} as const;
export type MicrodramaPanelId = (typeof MICRODRAMA_PANELS)[keyof typeof MICRODRAMA_PANELS];

/** The plugin's own tools (the rest of each step is the core roster). */
export const MICRODRAMA_TOOLS = {
  saveSeries: "microdrama_save_series",
  addEpisode: "microdrama_add_episode",
  linkScript: "microdrama_link_script",
} as const;

type MicrodramaStep = Omit<StepInput, "contentType" | "id" | "panel"> & { id: string; panel: MicrodramaPanelId };

/**
 * The flow's steps in order, numbered like the Ad's in docs/PRODUCT.md where they match: the series
 * takes the brief's place (3) and comes first, the cast takes the character's (4: every character
 * of the series, linked or created, each with its hosted voice), and face, body, and sheet (5 to 7)
 * are made per character. There is no product step. Script to assembly (9 to 13) run once per
 * episode, and the next episode (14) goes back to the series outline.
 */
export const MICRODRAMA_STEPS = [
  { id: "series", number: 3, title: "Series", tools: [MICRODRAMA_TOOLS.saveSeries, MICRODRAMA_TOOLS.addEpisode, "save_brief"], panel: MICRODRAMA_PANELS.series },
  { id: "cast", number: 4, title: "Cast", tools: ["save_character_bible", "link_library_item", "set_character_voice"], panel: MICRODRAMA_PANELS.assets },
  { id: "face", number: 5, title: "Face lock", tools: ["generate_face_candidates", "select_reference"], panel: MICRODRAMA_PANELS.assets },
  { id: "body", number: 6, title: "Body reference", tools: ["generate_body_reference", "select_reference"], panel: MICRODRAMA_PANELS.assets },
  { id: "sheet", number: 7, title: "Reference sheets", tools: ["generate_reference_sheet", "approve"], panel: MICRODRAMA_PANELS.assets },
  { id: "script", number: 9, title: "Episode script", tools: ["save_script", MICRODRAMA_TOOLS.linkScript], panel: MICRODRAMA_PANELS.script },
  { id: "shots", number: 10, title: "Shots", tools: ["plan_shots", "reset_shots"], panel: MICRODRAMA_PANELS.shots },
  { id: "stills", number: 10, title: "Shots", tools: ["compose_still", "refine_still", "approve"], panel: MICRODRAMA_PANELS.shots },
  { id: "clips", number: 11, title: "Clips", tools: ["generate_clip", "approve"], panel: MICRODRAMA_PANELS.shots },
  { id: "voice", number: 12, title: "Voices", tools: ["extract_voice_sample", "generate_voice_over", "approve"], panel: MICRODRAMA_PANELS.shots },
  { id: "assemble", number: 13, title: "Assemble", tools: ["set_cut_order", "assemble_ad"], panel: MICRODRAMA_PANELS.export },
  { id: "next", number: 14, title: "Next episode", tools: [MICRODRAMA_TOOLS.addEpisode], panel: MICRODRAMA_PANELS.series },
] as const satisfies readonly MicrodramaStep[];

export type MicrodramaStepId = (typeof MICRODRAMA_STEPS)[number]["id"];

export const microdramaPlugin = definePlugin({
  id: MICRODRAMA_PLUGIN_ID,
  label: "Microdrama",
  contentTypes: [
    {
      id: MICRODRAMA_CONTENT_TYPE,
      label: "Episode",
      app: MICRODRAMA_APP,
      description: "A vertical series (1080 x 1920): episodes of up to 32 beats and three minutes each, a small cast, and dialogue cut as shot and reverse shot.",
      pieceType: EPISODE_PIECE_TYPE,
      documentPieceTypes: [SERIES_PIECE_TYPE],
      defaultPanel: MICRODRAMA_PANELS.series,
    },
  ],
  steps: MICRODRAMA_STEPS.map((step) => ({ ...step, tools: [...step.tools], contentType: MICRODRAMA_CONTENT_TYPE })),
  panels: [
    { id: MICRODRAMA_PANELS.series, contentType: MICRODRAMA_CONTENT_TYPE, title: "Series", order: 10 },
    { id: MICRODRAMA_PANELS.script, contentType: MICRODRAMA_CONTENT_TYPE, title: "Script", order: 20 },
    { id: MICRODRAMA_PANELS.shots, contentType: MICRODRAMA_CONTENT_TYPE, title: "Shots", order: 30 },
    { id: MICRODRAMA_PANELS.assets, contentType: MICRODRAMA_CONTENT_TYPE, title: "Assets", order: 40 },
    { id: MICRODRAMA_PANELS.export, contentType: MICRODRAMA_CONTENT_TYPE, title: "Export", order: 50 },
  ],
});
