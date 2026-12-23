/**
 * Approval and asset lifecycle tools: approve, archive or restore, delete everywhere, list.
 * @packageDocumentation
 */
import { z } from "zod";
import { AssetKindSchema, AssetSchema } from "@creator-lab/core/domain/asset";
import { IdSchema, RecipeIdSchema, text } from "@creator-lab/core/domain/common";
import { type ContentPiece, ContentPieceSchema, type Shot, type ShortSource, approveCandidate, approveRead, approveTake } from "@creator-lab/core/domain/content";
import { beatReadProblem } from "@creator-lab/core/domain/read";
import type { Beat } from "@creator-lab/core/domain/script";
import { fail } from "@creator-lab/core/domain/failure";
import { CharacterLinkSchema, approveReferenceSheet } from "@creator-lab/core/domain/library";
import { PluginPieceSchema, SlotKeySchema, approvePieceCandidate } from "@creator-lab/core/domain/piece";
import { productContent } from "@creator-lab/core/domain/document";
import type { ProductItem } from "@creator-lab/core/domain/library";
import { AssetUsageSchema } from "@creator-lab/core/domain/usage";
import { attentionFocus } from "@/server/media/crop";
import { archiveStoredAsset, deleteAssetEverywhere, restoreStoredAsset } from "@/server/media/lifecycle";
import type { Store } from "@/server/store";
import { recordDocument } from "@/server/tools/documents";
import { assertReadMatches, assertRecordingMatches, pieceScript } from "@/server/tools/read";
import { assertBeatReadMatches, beatNow, beatReadOf, characterName, clipReadProblem, episodeCandidateProblem, isEpisodeTalking, isEpisodeVoiceOver, offScreenClipProblem, voiceOverProblem } from "@/server/tools/beat-read";
import { defineTool } from "@/server/tools/registry";
import { archiveUnselected, jobSiblings, requireActiveAsset } from "@/server/tools/shared";

const ApproveInputSchema = z
  .object({
    kind: z
      .enum(["still", "clip", "voice", "sheet", "slot", "take", "read"])
      .describe("still, clip, or voice (a voice-over recording) for a beat's shot; sheet for a project's character reference sheet; slot for a named slot of a plugin content piece (such as a 4:5 still); take for an Ad's full talking recording (recording with cutaways); read for the recording's read (every line in one voice), which the talking recording is then made from."),
    assetId: IdSchema,
    contentId: IdSchema.optional().describe("Required for still, clip, voice, slot, take, and read."),
    beatIndex: z.number().int().positive().optional().describe("Required for still, clip, and voice; beats start at 1."),
    slot: SlotKeySchema.optional().describe("Required for slot: the piece's slot key, such as 4:5."),
    projectId: IdSchema.optional().describe("Required for sheet."),
    characterId: IdSchema.optional().describe("Required for sheet."),
    archiveSiblings: z.boolean().default(true),
  })
  .strict()
  .superRefine((input, context) => {
    const needed =
      input.kind === "sheet"
        ? (["projectId", "characterId"] as const)
        : input.kind === "slot"
          ? (["contentId", "slot"] as const)
          : input.kind === "take" || input.kind === "read"
            ? (["contentId"] as const)
            : (["contentId", "beatIndex"] as const);
    for (const key of needed) {
      if (input[key] === undefined) context.addIssue({ code: "custom", message: `${key} is required for ${input.kind}.`, path: [key] });
    }
  });

export const approve = defineTool({
  name: "approve",
  description:
    "Approve one candidate: a beat's still, a beat's clip (needs an approved still), a beat's voice-over recording, a project's character reference sheet (needs a wardrobe), a named slot of a plugin content piece (kind slot, such as its 4:5 still), an Ad's full talking recording (kind take, for a recording-with-cutaways export; refused when the script's lines changed since it was made), or the recording's read (kind read: every line in one voice; refused when the script's lines changed since it was made). The other candidates are archived with the reason 'not selected' unless archiveSiblings is false.",
  input: ApproveInputSchema,
  output: z.object({
    content: ContentPieceSchema.nullable(),
    link: CharacterLinkSchema.nullable(),
    /** The plugin content piece, for kind slot. */
    piece: PluginPieceSchema.nullable().default(null),
    archivedAssetIds: z.array(IdSchema),
  }),
  run: async ({ store, now }, input) => {
    const short = await shortSourceFor(store, input, now());
    return store.transaction(() => {
      const time = now();
      if (input.kind === "sheet") {
        const asset = requireActiveAsset(store, input.assetId, ["sheet"]);
        const link = store.library.getLink(input.projectId!, input.characterId!);
        if (!link || link.kind !== "character") fail("not_found", "This character is not linked to the project.");
        const saved = store.library.updateLink(approveReferenceSheet(link, asset, time));
        if (saved.kind !== "character") fail("storage", "The saved link is not a character link.");
        const archivedAssetIds = input.archiveSiblings ? archiveUnselected(store, jobSiblings(store, asset), time) : [];
        return { content: null, link: saved, archivedAssetIds };
      }
      if (input.kind === "slot") {
        const asset = requireActiveAsset(store, input.assetId, ["image", "video", "audio"]);
        const piece = store.pieces.getRequired(input.contentId!);
        const result = approvePieceCandidate(piece, input.slot!, asset.id, time);
        const saved = result.piece === piece ? piece : store.pieces.update(result.piece);
        const archivedAssetIds = input.archiveSiblings ? archiveUnselected(store, result.siblingIds, time) : [];
        return { content: null, link: null, piece: saved, archivedAssetIds };
      }
      if (input.kind === "take") {
        const asset = requireActiveAsset(store, input.assetId, ["video"]);
        const content = store.content.getRequired(input.contentId!);
        // A recording made for lines that changed since is never approved for the new ones (A45).
        assertRecordingMatches(store, asset, pieceScript(store, content));
        const result = approveTake(content, asset.id, time);
        const saved = result.content === content ? content : store.content.update(result.content);
        const archivedAssetIds = input.archiveSiblings ? archiveUnselected(store, result.siblingIds, time) : [];
        return { content: saved, link: null, archivedAssetIds };
      }
      if (input.kind === "read") {
        const asset = requireActiveAsset(store, input.assetId, ["audio"]);
        const content = store.content.getRequired(input.contentId!);
        // A read made from lines that changed since is never approved for the new ones.
        assertReadMatches(store, asset, pieceScript(store, content));
        const result = approveRead(content, asset.id, time);
        const saved = result.content === content ? content : store.content.update(result.content);
        const archivedAssetIds = input.archiveSiblings ? archiveUnselected(store, result.siblingIds, time) : [];
        return { content: saved, link: null, archivedAssetIds };
      }
      const kinds = input.kind === "still" ? (["image"] as const) : input.kind === "voice" ? (["audio"] as const) : (["video", "storyboard"] as const);
      const content = store.content.getRequired(input.contentId!);
      // An episode's talking beat (A48): a read of words, a speaker, or a voice (A53) the beat no
      // longer has is never approved, nor a clip made from another read than the beat's approved one.
      const beat = content.type === "episode" ? pieceScript(store, content).beats[input.beatIndex! - 1] : undefined;
      const talking = !!beat && isEpisodeTalking(content, beat);
      // A b-roll or text-card beat's off-screen voice-over, judged the same way (A55).
      const voiceOver = input.kind === "voice" && !!beat && isEpisodeVoiceOver(content, beat);
      // An off-screen beat with no line takes no voice-over (A59): the export would mix it in unjudged.
      if (beat && !talking && !voiceOver && input.kind === "voice") {
        fail("invalid", `Beat ${beat.index} has no line, so it takes no voice-over. Add a line to the script first, then make the voice-over (generate_voice_over with beatIndex ${beat.index}).`);
      }
      if ((talking || voiceOver) && input.kind === "voice") refuseArchivedRead(store, content, beat!, input.assetId);
      const asset = requireActiveAsset(store, input.assetId, [...kinds]);
      if (talking && input.kind === "voice") assertBeatReadMatches(store, content, beat!, asset);
      if (voiceOver) {
        const problem = voiceOverProblem(store, content, beat!, asset);
        if (problem) fail("conflict", problem);
      }
      if (talking && input.kind === "clip") {
        const problem = clipReadProblem(store, content, beat!, asset);
        if (problem) fail("conflict", problem);
      }
      // An off-screen beat's clip is never driven by audio (A59).
      if (beat && !talking && input.kind === "clip") {
        const problem = offScreenClipProblem(store, content, beat, asset);
        if (problem) fail("invalid", problem);
      }
      // An episode's slot takes only what the app's tools make for it, judged from the job record (A60).
      if (beat) {
        const problem = episodeCandidateProblem(store, content, beat, input.kind, asset);
        if (problem) fail("invalid", problem);
      }
      // Another read approved: a clip made from the old one keeps its approval and is flagged (its
      // view's `problem`, and the export refuses it) until it is made again from this read (A53).
      const result = approveCandidate(content, input.beatIndex!, input.kind, asset.id, time, short);
      const saved = result.content === content ? content : store.content.update(result.content);
      const archivedAssetIds = input.archiveSiblings ? archiveUnselected(store, result.siblingIds, time) : [];
      return { content: saved, link: null, archivedAssetIds };
    });
  },
});

/**
 * For a still or clip approval on a Short: its source Video, so a beat that is given the Video's
 * clip back is reframed again, and then the focus found on the subject in its approved still (the
 * same attention crop derive_short uses). Undefined for anything else; a refused approval is left
 * to the transaction to report.
 */
async function shortSourceFor(store: Store, input: z.infer<typeof ApproveInputSchema>, time: number): Promise<ShortSource | undefined> {
  if ((input.kind !== "still" && input.kind !== "clip") || !input.contentId || input.beatIndex === undefined) return undefined;
  const content = store.content.get(input.contentId);
  const video = content?.derivedFrom ? store.content.get(content.derivedFrom.contentId) : undefined;
  if (!content || !video) return undefined;
  const short: ShortSource = { video };
  let after: Shot | undefined;
  try {
    after = approveCandidate(content, input.beatIndex, input.kind, input.assetId, time, short).content.shots.find((shot) => shot.beatIndex === input.beatIndex);
  } catch {
    return short;
  }
  const before = content.shots.find((shot) => shot.beatIndex === input.beatIndex);
  if (before?.reframe || !after?.reframe || after.still.state !== "approved") return short;
  const still = store.assets.get(after.still.assetId);
  const focusX = still ? await attentionFocus(store, still) : null;
  return focusX === null ? short : { video, focus: { focusX, source: "attention" } };
}

export const archiveAssetTool = defineTool({
  name: "archive_asset",
  description:
    "Move an asset to the Archive (restorable), or restore it with restore: true. Approved references, sheets, and shots cannot be archived until they are replaced.",
  input: z
    .object({
      assetId: IdSchema,
      reason: text(200).default("Archived by user"),
      restore: z.boolean().default(false),
    })
    .strict(),
  output: AssetSchema,
  run: ({ store, now }, input) =>
    input.restore ? restoreStoredAsset(store, input.assetId) : archiveStoredAsset(store, input.assetId, input.reason, now()),
});

export const deleteAssetEverywhereTool = defineTool({
  name: "delete_asset_everywhere",
  description:
    "Permanently delete an asset's file and remove it from every Library item, reference sheet, shot, and export that uses it; those are marked broken. Only after the user explicitly confirms. Refused when an export depends on the asset unless force is true, which also needs the user's explicit confirmation.",
  input: z
    .object({
      assetId: IdSchema,
      confirm: z.literal(true).describe("Must be true: the user confirmed this deletion."),
      force: z.boolean().default(false),
    })
    .strict(),
  output: z.object({ asset: AssetSchema, usage: z.array(AssetUsageSchema) }),
  run: async (context, input) => {
    const result = await deleteAssetEverywhere(context.store, input.assetId, { force: input.force, now: context.now() });
    // A product photo removed here changes the product card, so the panel's history records it.
    const productIds = new Set(result.usage.flatMap((use) => (use.kind === "library_image" ? [use.itemId] : [])));
    context.store.transaction(() => {
      for (const id of productIds) {
        const item = context.store.library.get(id);
        if (item?.kind === "product") recordDocument(context, "product", id, productContent(item as ProductItem));
      }
    });
    return result;
  },
});

export const listAssets = defineTool({
  name: "list_assets",
  description: "List assets, newest first, filtered by project, kind, state (active by default), or recipe.",
  input: z
    .object({
      projectId: IdSchema.optional(),
      kind: AssetKindSchema.optional(),
      state: z.enum(["active", "archived", "deleted", "any"]).default("active"),
      recipeId: RecipeIdSchema.optional(),
      limit: z.number().int().min(1).max(500).default(100),
    })
    .strict(),
  output: z.object({ assets: z.array(AssetSchema) }),
  run: ({ store }, input) => ({ assets: store.assets.list(input) }),
});

/**
 * Refuses an archived read of an episode's talking beat in its own words (A53): when it no longer
 * matches the beat, why (restoring it would not help); else that it is archived and how to restore it.
 */
function refuseArchivedRead(store: Store, content: ContentPiece, beat: Beat, assetId: string): void {
  const asset = store.assets.get(assetId);
  if (!asset || asset.state.state === "active" || asset.kind !== "audio") return;
  const n = beat.index;
  const read = beatReadOf(store, asset);
  let problem: string | null = null;
  try {
    problem = read ? beatReadProblem(read, beatNow(store, content.projectId, beat), characterName(store)) : null;
  } catch {
    problem = null;
  }
  if (beat.type !== "talking") {
    fail("conflict", problem ? `This voice-over is archived and no longer matches beat ${n}. ${problem}` : `This voice-over of beat ${n} is archived. Restore it first (archive_asset with restore true, or on the Archive page), then approve it, or make a new one (generate_voice_over with beatIndex ${n}).`);
  }
  fail("conflict", problem ? `This read is archived and no longer matches beat ${n}. ${problem}` : `This read of beat ${n} is archived. Restore it first (archive_asset with restore true, or on the Archive page), then approve it, or make a new read (generate_voice_over with beatIndex ${n}).`);
}
