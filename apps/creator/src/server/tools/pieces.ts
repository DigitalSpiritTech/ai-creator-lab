/**
 * Saving plugin content pieces: every body is checked with the schema its plugin registered for the
 * piece type, and every saved body is a version in the document history (kind `piece`), so the
 * artifact panel's history and restore work for a plugin's piece body exactly as for a brief.
 * @packageDocumentation
 */
import { z } from "zod";
import { fail } from "@creator-lab/core/domain/failure";
import { type PieceBody, type PluginPiece, type PluginPieceInput, PluginPieceSchema } from "@creator-lab/core/domain/piece";
import type { PluginRegistry } from "@creator-lab/core/registry";
import { serverPlugins } from "@/plugins/server";
import { recordDocument } from "@/server/tools/documents";
import type { ToolContext } from "@/server/tools/registry";
import { checkOutline, outlineOf, syncEpisodeTitles } from "@/server/tools/outline";

/** Checks a piece body with its plugin's schema; an unknown piece type or a bad body is refused. */
export function checkPieceBody(type: string, body: unknown, registry: Pick<PluginRegistry, "pieceType"> = serverPlugins): PieceBody {
  const definition = registry.pieceType(type) ?? fail("invalid", `No installed plugin keeps ${type} content pieces.`);
  const parsed = definition.body.safeParse(body);
  if (!parsed.success) fail("invalid", z.prettifyError(parsed.error));
  return parsed.data;
}

/**
 * A body that outlines the project's episodes (the Microdrama series, A49): its script links are
 * checked against the project's scripts and planned episodes, and the planned episodes take its
 * titles. Every other body is left as it is.
 */
function keepOutline(context: ToolContext, piece: Pick<PluginPiece, "id" | "type" | "projectId">, body: PieceBody): void {
  const outline = outlineOf(piece.type, body);
  if (!outline) return;
  const saved = context.store.pieces.get(piece.id);
  checkOutline(context.store, piece.projectId, outline, saved ? (outlineOf(saved.type, saved.body) ?? []) : []);
  syncEpisodeTitles(context.store, piece.projectId, outline, context.now());
}

/** Inserts a new piece and records its body as version 1. */
export function insertPiece(context: ToolContext, input: PluginPieceInput): PluginPiece {
  return context.store.transaction(() => {
    const piece = PluginPieceSchema.parse(input);
    const body = checkPieceBody(piece.type, piece.body);
    keepOutline(context, piece, body);
    const created = context.store.pieces.create({ ...piece, body });
    recordDocument(context, "piece", created.id, created.body);
    return created;
  });
}

/** Saves a piece's next revision; a changed body is checked and recorded as a new version. */
export function savePiece(context: ToolContext, next: PluginPiece, restoredFrom: number | null = null): PluginPiece {
  return context.store.transaction(() => {
    const body = checkPieceBody(next.type, next.body);
    keepOutline(context, next, body);
    const saved = context.store.pieces.update({ ...next, body });
    recordDocument(context, "piece", saved.id, saved.body, restoredFrom);
    return saved;
  });
}
