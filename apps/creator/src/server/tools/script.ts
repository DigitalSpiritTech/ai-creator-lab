/**
 * Script tools: save a versioned script (within the limits of the piece it is for), plan one shot
 * per beat as the project's content type (an Ad or a Video), order the cut, regenerate from a beat.
 * @packageDocumentation
 */
import { z } from "zod";
import { IdSchema, text } from "@creator-lab/core/domain/common";
import {
  ContentPieceSchema,
  type ContentPieceType,
  MAX_BEATS,
  SHORT_BEATS_FIXED,
  type Slot,
  checkScriptFits,
  checkShortBeatCount,
  planShots as planContentShots,
  settleReframe,
  syncShotsToScript,
  updateCut,
} from "@creator-lab/core/domain/content";
import { nextRevision } from "@creator-lab/core/domain/common";
import { fail } from "@creator-lab/core/domain/failure";
import type { PluginRegistry } from "@creator-lab/core/registry";
import {
  type BeatInput,
  BeatInputSchema,
  MAX_SCRIPT_BEATS,
  type Script,
  type ScriptChange,
  ScriptChangeSchema,
  ScriptSaveModeSchema,
  ScriptSchema,
  checkScriptSaveMode,
  createScript,
  diffScripts,
  mergeScriptBeats,
  reviseScript,
} from "@creator-lab/core/domain/script";
import { serverPlugins } from "@/plugins/server";
import type { Store } from "@/server/store";
import { type ToolContext, defineTool } from "@/server/tools/registry";
import { checkRevision } from "@/server/tools/shared";

const NO_BEATS = "A script needs at least one beat.";

export const saveScript = defineTool({
  name: "save_script",
  description:
    "Save a script as ordered beats (talking, broll, textcard), or a new version of an existing script (pass scriptId and baseVersion). Beats are numbered from 1 in the order given. To save part of a long script, pass mode \"append\" (beats added after the current ones) or \"replace_from\" with fromBeat (the beats from that number on replaced; an empty list drops them), each with scriptId and baseVersion; the whole result is checked and saved as the new version. The project's content type sets the limits: an Ad (UGC Creator) 15 to 30 s in at most 8 beats; a Video (Video Studio) at most 64 beats and 600 s, with a section (chapter title) on each beat that starts a chapter; a Short's script at most 12 beats and 60 s, and a new version keeps its number of beats (each is one of its Video's). Editing a beat's visual withdraws that beat's approved still and clip; editing only its spoken line or length withdraws only its clip; other edits (sections included) keep approvals.",
  input: z
    .object({
      projectId: IdSchema,
      scriptId: IdSchema.optional(),
      baseVersion: z.number().int().positive().optional().describe("The script version you edited; omit to overwrite. Required with mode append or replace_from."),
      title: text(120),
      mode: ScriptSaveModeSchema.default("replace").describe(
        'How beats are read: "replace" (the default) is the whole script; "append" adds them after the current beats; "replace_from" replaces the beats from fromBeat onward. The last two need scriptId and baseVersion.',
      ),
      fromBeat: z.number().int().positive().optional().describe('With mode "replace_from" only: the first beat replaced, 1 to the current beat count plus 1.'),
      beats: z
        .array(BeatInputSchema)
        .max(MAX_SCRIPT_BEATS)
        .describe('The whole script for mode "replace"; the beats to add for "append"; the new tail for "replace_from" (may be empty to drop it).'),
    })
    .strict(),
  output: z.object({
    script: ScriptSchema,
    change: ScriptChangeSchema.nullable(),
    updatedContentIds: z.array(IdSchema),
  }),
  run: ({ store, now, newId }, input) =>
    store.transaction(() => {
      const time = now();
      store.projects.getRequired(input.projectId);
      checkScriptSaveMode(input.mode, input.fromBeat);
      if (input.mode !== "replace" && (!input.scriptId || input.baseVersion === undefined)) {
        fail("invalid", `Mode "${input.mode}" changes a saved script: pass its scriptId and baseVersion (the version you read).`);
      }
      if (!input.scriptId) {
        if (input.beats.length === 0) fail("invalid", NO_BEATS);
        checkScriptFits(scriptPieceType(store, input.projectId), input.beats.map((beat) => BeatInputSchema.parse(beat)));
        const script = store.scripts.create(createScript(newId(), input.projectId, input.title, input.beats, time));
        return { script, change: null, updatedContentIds: [] };
      }
      const current = store.scripts.getRequired(input.scriptId);
      if (current.projectId !== input.projectId) fail("invalid", "This script belongs to another project.");
      checkRevision(current.version, input.baseVersion, "script");
      // A Short's script keeps one beat per source beat, so it takes only whole-script saves.
      if (input.mode !== "replace") for (const content of store.content.listByScript(current.id)) if (content.derivedFrom) fail("invalid", SHORT_BEATS_FIXED);
      const beats = mergeScriptBeats(current, input.mode, input.beats, input.fromBeat);
      if (beats.length === 0) fail("invalid", NO_BEATS);
      return saveScriptRevision({ store, now: () => time, newId }, current, input.title, beats);
    }),
});

/**
 * The kind of piece a script is written for, which sets its limits: a Short's when a Short uses it,
 * else the project's content type (a Video in Video Studio, an Ad anywhere else).
 */
export function scriptPieceType(store: Store, projectId: string, scriptId?: string, registry: Pick<PluginRegistry, "contentTypeForApp"> = serverPlugins): ContentPieceType {
  if (scriptId && store.content.listByScript(scriptId).some((content) => content.type === "short")) return "short";
  return projectPieceType(store, projectId, registry);
}

/** The piece type plan_shots makes in a project: `video` in Video Studio, `ad` otherwise. */
export function projectPieceType(store: Store, projectId: string, registry: Pick<PluginRegistry, "contentTypeForApp"> = serverPlugins): "ad" | "video" {
  const project = store.projects.getRequired(projectId);
  return registry.contentTypeForApp(project.appId)?.pieceType === "video" ? "video" : "ad";
}

/**
 * Saves the next version of a script and brings every Ad that used the previous version up to
 * it, withdrawing approvals only where `diffScripts` says so. Run inside a store transaction.
 * Refused when the beats no longer fit the kind of piece the script is for (`scriptPieceType`).
 */
export function saveScriptRevision(
  { store, now, newId }: Pick<ToolContext, "store" | "now" | "newId">,
  current: Script,
  title: string,
  beats: BeatInput[],
): { script: Script; change: ScriptChange; updatedContentIds: string[] } {
  const time = now();
  // A Short's script keeps one beat per source beat: refused before anything is written.
  for (const content of store.content.listByScript(current.id)) checkShortBeatCount(content, beats.length);
  checkScriptFits(scriptPieceType(store, current.projectId, current.id), beats.map((beat) => BeatInputSchema.parse(beat)));
  const revised = reviseScript(current, title, beats, time);
  const script = store.scripts.saveVersion(revised.script);
  const updatedContentIds: string[] = [];
  for (const content of store.content.listByScript(script.id)) {
    if (content.scriptVersion !== current.version) continue;
    store.content.update(syncShotsToScript(content, script, revised.change, time, newId, current));
    updatedContentIds.push(content.id);
  }
  return { script, change: revised.change, updatedContentIds };
}

export const planShots = defineTool({
  name: "plan_shots",
  description:
    "Create the project's content piece with one shot per beat of the script's current version (an Ad in a UGC Creator project, a horizontal 16:9 Video in a Video Studio project), or (with contentId) bring an existing piece up to the script's current version without losing approvals for unchanged beats.",
  input: z
    .object({
      projectId: IdSchema,
      scriptId: IdSchema,
      contentId: IdSchema.optional(),
      title: text(120).optional(),
    })
    .strict(),
  output: ContentPieceSchema,
  run: ({ store, now, newId }, input) =>
    store.transaction(() => {
      const time = now();
      const script = store.scripts.getRequired(input.scriptId);
      if (script.projectId !== input.projectId) fail("invalid", "This script belongs to another project.");
      if (!input.contentId) {
        if (store.content.listByScript(script.id).some((content) => content.type === "short")) {
          fail("invalid", "This script belongs to a Short. Pass the Short's contentId to bring it up to date.");
        }
        const type = projectPieceType(store, input.projectId);
        return store.content.create(planContentShots(newId(), script, input.title ?? script.title, time, newId, "full", type));
      }
      const content = store.content.getRequired(input.contentId);
      if (content.projectId !== input.projectId || content.scriptId !== script.id) {
        fail("invalid", "This content piece uses a different script.");
      }
      if (content.scriptVersion === script.version) return content;
      checkShortBeatCount(content, script.beats.length);
      const before = store.scripts.get(script.id, content.scriptVersion);
      if (!before) fail("storage", "The script version this content piece used is missing.");
      return store.content.update(syncShotsToScript(content, script, diffScripts(before, script), time, newId, before));
    }),
});

export const setCutOrder = defineTool({
  name: "set_cut_order",
  description:
    "Set the order the approved clips play in the export: every shot id of the content piece exactly once. assemble_ad joins clips in this order.",
  input: z
    .object({
      contentId: IdSchema,
      shotIds: z.array(IdSchema).min(1).max(MAX_BEATS.video),
    })
    .strict(),
  output: ContentPieceSchema,
  run: ({ store, now }, input) =>
    store.transaction(() => {
      const content = store.content.getRequired(input.contentId);
      const ids = new Set(content.shots.map((shot) => shot.id));
      if (input.shotIds.some((id) => !ids.has(id))) fail("invalid", "Order only this content piece's shots.");
      if (input.shotIds.length === content.cut.order.length && input.shotIds.every((id, index) => id === content.cut.order[index])) return content;
      return store.content.update(updateCut(content, { order: input.shotIds }, now()));
    }),
});

const reopen = (slot: Slot): Slot => (slot.state === "approved" ? { state: "open", candidateIds: slot.candidateIds, selectedId: null } : slot);

export const resetShots = defineTool({
  name: "reset_shots",
  description:
    "Regenerate from here: withdraw the approved still and clip of one beat and every beat after it. Candidates stay, so earlier choices can be approved again.",
  input: z.object({ contentId: IdSchema, fromBeatIndex: z.number().int().positive() }).strict(),
  output: z.object({ content: ContentPieceSchema, resetBeats: z.array(z.number().int().positive()) }),
  run: ({ store, now }, input) =>
    store.transaction(() => {
      const content = store.content.getRequired(input.contentId);
      if (!content.shots.some((shot) => shot.beatIndex === input.fromBeatIndex)) fail("not_found", `Beat ${input.fromBeatIndex} has no shot in this content piece.`);
      const resetBeats = content.shots
        .filter((shot) => shot.beatIndex >= input.fromBeatIndex && (shot.still.state === "approved" || shot.clip.state === "approved"))
        .map((shot) => shot.beatIndex);
      if (resetBeats.length === 0) return { content, resetBeats };
      const next = ContentPieceSchema.parse({
        ...nextRevision(content, now()),
        shots: content.shots.map((shot) => (shot.beatIndex >= input.fromBeatIndex ? settleReframe({ ...shot, still: reopen(shot.still), clip: reopen(shot.clip) }) : shot)),
      });
      return { content: store.content.update(next), resetBeats };
    }),
});
