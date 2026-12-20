/**
 * Inbound context (F8): what something outside a project hands in to start one. The gallery's
 * "start from example" (item 10) sends a brief and the Library items the example uses; an import or
 * an API caller can send the same. The app creates the project, saves the brief as its first
 * document version, and links the Library items, all in one transaction.
 * @packageDocumentation
 */
import { z } from "zod";
import { IdSchema, text } from "./common";
import { fail } from "./failure";
import { type LibraryItem, type LibraryKind, type ProjectLink, chooseWardrobe } from "./library";
import { BriefSchema, CreateProjectSchema, ProjectOriginSchema } from "./project";

/** Only a character ref has a wardrobe; on a product or set ref the key is refused with this message. */
const noWardrobe = {
  error: (issue: { code?: string; keys?: readonly string[] }) =>
    issue.code === "unrecognized_keys" && issue.keys?.includes("wardrobe") ? "Only a character takes a wardrobe; a product or set ref has none." : undefined,
};

/**
 * A Library character named by id, with an optional wardrobe: the outfit this project uses (usually
 * one of the bible's `wardrobeDefaults`), recorded on the project's character link as it is made.
 * The Library item itself is never changed.
 */
export const CharacterRefSchema = z
  .object({
    kind: z.literal("character"),
    id: IdSchema,
    wardrobe: text(300).optional(),
  })
  .strict();
export const ProductRefSchema = z.strictObject({ kind: z.literal("product"), id: IdSchema }, noWardrobe);
export const SetRefSchema = z.strictObject({ kind: z.literal("set"), id: IdSchema }, noWardrobe);

/**
 * A Library item named by kind and id, so a wrong kind is caught before anything is linked. Only a
 * character ref takes a `wardrobe`; a `{ kind, id }` ref from before the wardrobe parses unchanged.
 */
export const LibraryRefSchema = z.discriminatedUnion("kind", [CharacterRefSchema, ProductRefSchema, SetRefSchema]);
export type LibraryRef = z.infer<typeof LibraryRefSchema>;
export type CharacterRef = z.infer<typeof CharacterRefSchema>;

export const InboundContextSchema = z
  .object({
    brief: BriefSchema.optional(),
    libraryRefs: z.array(LibraryRefSchema).max(12).default([]),
    source: ProjectOriginSchema,
  })
  .strict()
  .refine((inbound) => new Set(inbound.libraryRefs.map((ref) => ref.id)).size === inbound.libraryRefs.length, "Name each Library item once.");
export type InboundContext = z.infer<typeof InboundContextSchema>;
export type InboundContextInput = z.input<typeof InboundContextSchema>;

/** A project to create, seeded from an inbound context. */
export const SeedProjectSchema = CreateProjectSchema.extend({ inbound: InboundContextSchema }).strict();
export type SeedProject = z.input<typeof SeedProjectSchema>;

/**
 * The Library items an inbound context names, in order: each must exist, be of the kind named,
 * belong to `ownerId`, and not be archived. `lookup` reads a Library item by id.
 */
export function resolveLibraryRefs(
  refs: readonly LibraryRef[],
  ownerId: string,
  lookup: (id: string) => LibraryItem | undefined,
): LibraryItem[] {
  return refs.map((ref) => {
    const item = lookup(ref.id);
    if (!item || item.ownerId !== ownerId) fail("not_found", `The Library ${ref.kind} ${ref.id} could not be found.`);
    if (item.kind !== ref.kind) fail("invalid", `Library item ${ref.id} is a ${item.kind}, not a ${ref.kind satisfies LibraryKind}.`);
    if (item.archived) fail("invalid", `Library ${ref.kind} ${ref.id} is archived. Restore it before starting a project from it.`);
    return item;
  });
}

/**
 * A new project link as an inbound ref seeds it: a character ref's wardrobe is recorded on the
 * character link through `chooseWardrobe` (so its rules hold: the same wardrobe is a no-op, a
 * different one withdraws an approved reference sheet). Without a wardrobe the link is unchanged.
 */
export function seedLink(link: ProjectLink, ref: LibraryRef, now: number): ProjectLink {
  if (link.itemId !== ref.id) fail("invalid", `This link is for ${link.itemId}, not ${ref.id}.`);
  if (ref.kind !== "character" || ref.wardrobe === undefined) return link;
  if (link.kind !== "character") fail("invalid", `Library item ${ref.id} is linked as a ${link.kind}, so it has no wardrobe.`);
  return chooseWardrobe(link, ref.wardrobe, now);
}
