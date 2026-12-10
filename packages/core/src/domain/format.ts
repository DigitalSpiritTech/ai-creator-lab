/**
 * The shape a content piece is made in (PRD F14): vertical 9:16 (the Ad, a Short) or horizontal
 * 16:9 (a Video). Stills and clips are generated at the piece's format and the export is sized
 * from it.
 * @packageDocumentation
 */
import { z } from "zod";

export const ContentFormatSchema = z.enum(["9:16", "16:9"]);
export type ContentFormat = z.infer<typeof ContentFormatSchema>;

/** The export frame for a format: 1080 x 1920 vertical, 1920 x 1080 horizontal. */
export function exportSize(format: ContentFormat): { width: number; height: number } {
  return format === "16:9" ? { width: 1920, height: 1080 } : { width: 1080, height: 1920 };
}

/** A Short's still regenerated from a horizontal one: the same moment recomposed as a vertical frame. */
export const RecomposeSchema = z.literal("16:9->9:16");
export type Recompose = z.infer<typeof RecomposeSchema>;
