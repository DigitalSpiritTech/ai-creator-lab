/**
 * Library tools: character bible, face and body reference lock, product card.
 * @packageDocumentation
 */
import { z } from "zod";
import { IdSchema, RevisionSchema, text } from "@creator-lab/core/domain/common";
import { fail } from "@creator-lab/core/domain/failure";
import {
  type CharacterItem,
  type LibraryItem,
  CharacterBibleFieldsSchema,
  CharacterItemSchema,
  CharacterLinkSchema,
  type ProductItem,
  ProductFieldsSchema,
  ProductItemSchema,
  LibraryItemSchema,
  ProjectLinkSchema,
  ProviderVoiceSchema,
  type SetItem,
  SetFieldsSchema,
  SetItemSchema,
  chooseWardrobe,
  createSet,
  libraryItemName,
  setLibraryItemArchived,
  createCharacter,
  createProduct,
  linkToProject,
  reviseCharacterBible,
  setCharacterReference,
  setProviderVoice,
  updateProduct,
} from "@creator-lab/core/domain/library";
import { bibleContent, productContent } from "@creator-lab/core/domain/document";
import type { Script } from "@creator-lab/core/domain/script";
import type { Store } from "@/server/store";
import { recordDocument } from "@/server/tools/documents";
import { type ToolContext, defineTool, ownerOf } from "@/server/tools/registry";
import { archiveUnselected, checkRevision, jobSiblings, libraryItemAssetIds, ownedLibraryItem, requireActiveAsset } from "@/server/tools/shared";

/** A Library item of the request's owner; another owner's item is not found, as if it did not exist (A36). */
function ownedItem(context: ToolContext, itemId: string): LibraryItem {
  return ownedLibraryItem(context.store, ownerOf(context), itemId);
}

function requireCharacter(context: ToolContext, id: string): CharacterItem {
  const item = ownedItem(context, id);
  if (item.kind !== "character") fail("invalid", "Choose a character from the Library.");
  return item;
}

function requireProduct(context: ToolContext, id: string): ProductItem {
  const item = ownedItem(context, id);
  if (item.kind !== "product") fail("invalid", "Choose a product from the Library.");
  return item;
}

export const saveCharacterBible = defineTool({
  name: "save_character_bible",
  description:
    "Create a Library character from a bible, or revise an existing one (pass characterId). The visualCore is one dense sentence under 60 words that starts every image prompt. With projectId, the character is linked to that project; with wardrobe, that outfit is recorded for the project's reference sheet.",
  input: z
    .object({
      characterId: IdSchema.optional(),
      revision: RevisionSchema.optional(),
      projectId: IdSchema.optional(),
      wardrobe: text(300).optional().describe("The outfit this project uses, usually one of wardrobeDefaults."),
      bible: CharacterBibleFieldsSchema,
    })
    .strict()
    .refine((input) => input.wardrobe === undefined || input.projectId !== undefined, "A wardrobe needs a projectId."),
  output: z.object({ character: CharacterItemSchema, link: CharacterLinkSchema.nullable() }),
  run: (context, input) =>
    context.store.transaction(() => {
      const { store, now, newId } = context;
      const time = now();
      let character: CharacterItem;
      if (input.characterId) {
        const current = requireCharacter(context, input.characterId);
        checkRevision(current.revision, input.revision, "character");
        character = store.library.update(reviseCharacterBible(current, input.bible, time)) as CharacterItem;
      } else {
        character = store.library.create(createCharacter(newId(), input.bible, time, ownerOf(context))) as CharacterItem;
      }
      recordDocument(context, "bible", character.id, bibleContent(character));
      if (!input.projectId) return { character, link: null };
      store.projects.getRequired(input.projectId);
      const linked = store.library.link(linkToProject(input.projectId, character, time));
      if (linked.kind !== "character") fail("invalid", "This link is not a character link.");
      const link = input.wardrobe ? store.library.updateLink(chooseWardrobe(linked, input.wardrobe, time)) : linked;
      return { character, link: CharacterLinkSchema.parse(link) };
    }),
});

export const selectReference = defineTool({
  name: "select_reference",
  description:
    "Lock a character's face or body reference to one image, or its voice reference to one audio recording, bump the bible version, and archive the other candidates from the same generation with the reason 'not selected'. The face must be locked before the body. Every voice-over is cloned from the voice reference.",
  input: z
    .object({
      characterId: IdSchema,
      slot: z.enum(["face", "body", "voice"]),
      assetId: IdSchema,
      archiveSiblings: z.boolean().default(true),
    })
    .strict(),
  output: z.object({ character: CharacterItemSchema, archivedAssetIds: z.array(IdSchema) }),
  run: (context, input) =>
    context.store.transaction(() => {
      const { store, now } = context;
      const time = now();
      const current = requireCharacter(context, input.characterId);
      const asset = requireActiveAsset(store, input.assetId, input.slot === "voice" ? ["audio"] : ["image"], ownerOf(context));
      const character = store.library.update(setCharacterReference(current, input.slot, asset, time)) as CharacterItem;
      const archivedAssetIds = input.archiveSiblings ? archiveUnselected(store, jobSiblings(store, asset), time) : [];
      return { character, archivedAssetIds };
    }),
});

export const setCharacterVoice = defineTool({
  name: "set_character_voice",
  description:
    "Set the hosted voice a Library character's lines are read in ({ provider: \"fishaudio\", id, label }: the provider's voice id and the name a person sees), or clear it with voice null. Nothing is generated and nothing is spent. The bible and the voice sample are not changed; setting the voice the character already has changes nothing.",
  input: z
    .object({
      characterId: IdSchema,
      voice: ProviderVoiceSchema.nullable().describe("The voice, or null to clear it."),
      revision: RevisionSchema.optional().describe("The character revision you read; omit to overwrite."),
    })
    .strict(),
  output: z.object({ character: CharacterItemSchema }),
  run: (context, input) =>
    context.store.transaction(() => {
      const { store, now } = context;
      // Another owner's item is not found, as on the inbound path and the plugin port.
      const current = requireCharacter(context, input.characterId);
      checkRevision(current.revision, input.revision, "character");
      const next = setProviderVoice(current, input.voice, now());
      return { character: next === current ? current : (store.library.update(next) as CharacterItem) };
    }),
});

export const saveProduct = defineTool({
  name: "save_product",
  description:
    "Create or update (pass productId) a Library product card: name, link, the claims the ad is allowed to make, and product image asset ids. Only claims listed here may appear in a script. With projectId, the product is linked to that project.",
  input: z
    .object({
      productId: IdSchema.optional(),
      revision: RevisionSchema.optional(),
      projectId: IdSchema.optional(),
      product: ProductFieldsSchema,
    })
    .strict(),
  output: z.object({ product: ProductItemSchema, link: ProjectLinkSchema.nullable() }),
  run: (context, input) =>
    context.store.transaction(() => {
      const { store, now, newId } = context;
      const time = now();
      for (const assetId of input.product.imageAssetIds ?? []) requireActiveAsset(store, assetId, ["image"], ownerOf(context));
      let product: ProductItem;
      if (input.productId) {
        const current = requireProduct(context, input.productId);
        checkRevision(current.revision, input.revision, "product");
        product = store.library.update(updateProduct(current, input.product, time)) as ProductItem;
      } else {
        product = store.library.create(createProduct(newId(), input.product, time, ownerOf(context))) as ProductItem;
      }
      recordDocument(context, "product", product.id, productContent(product));
      if (!input.projectId) return { product, link: null };
      store.projects.getRequired(input.projectId);
      return { product, link: store.library.link(linkToProject(input.projectId, product, time)) };
    }),
});

export const linkLibraryItem = defineTool({
  name: "link_library_item",
  description:
    "Attach an existing Library character, product, or set to a project so it can be used there. The item itself is not changed and the bible version stays the same. Linking again is a no-op. Archived items cannot be linked until restored.",
  input: z.object({ projectId: IdSchema, itemId: IdSchema }).strict(),
  output: ProjectLinkSchema,
  run: (context, input) =>
    context.store.transaction(() => {
      const { store, now } = context;
      store.projects.getRequired(input.projectId);
      const item = ownedItem(context, input.itemId);
      if (item.archived) fail("invalid", `${libraryItemName(item)} is archived. Restore it before linking.`);
      return store.library.link(linkToProject(input.projectId, item, now()));
    }),
});

/** Every asset an asset was made from, following provenance inputs a few generations back. */
function ancestry(store: Store, assetId: string): Set<string> {
  const seen = new Set<string>([assetId]);
  let frontier = [assetId];
  for (let depth = 0; depth < 6 && frontier.length; depth++) {
    const next: string[] = [];
    for (const id of frontier) {
      const asset = store.assets.get(id);
      if (asset?.provenance.source !== "generated") continue;
      for (const input of asset.provenance.inputs) {
        if (!seen.has(input.assetId)) {
          seen.add(input.assetId);
          next.push(input.assetId);
        }
      }
    }
    frontier = next;
  }
  return seen;
}

/**
 * Refuses unlinking a character that a beat names (in frame or speaking) in the current version of
 * one of the project's scripts, or in the version a content piece was planned from: the beat would
 * name a character the project no longer has. The sentence names the script, the beat, and the
 * character, and what to change.
 */
function refuseWhileCast(store: Store, projectId: string, characterId: string, name: string): void {
  const versions = new Map<string, Script>();
  for (const script of store.scripts.listByProject(projectId)) versions.set(`${script.id}:${script.version}`, script);
  for (const content of store.content.listByProject(projectId)) {
    const script = store.scripts.get(content.scriptId, content.scriptVersion);
    if (script) versions.set(`${script.id}:${script.version}`, script);
  }
  for (const script of versions.values()) {
    for (const beat of script.beats) {
      const inFrame = beat.inFrame?.includes(characterId) ?? false;
      const speaks = beat.speakerId === characterId;
      if (!inFrame && !speaks) continue;
      const role = inFrame && speaks ? "in frame and speaking" : inFrame ? "in frame" : "speaking";
      fail("invalid", `Beat ${beat.index} of "${script.title}" names ${name} (${role}). Change that beat's cast in the script before unlinking ${name}.`);
    }
  }
}

export const unlinkLibraryItem = defineTool({
  name: "unlink_library_item",
  description:
    "Detach a Library item from a project. The item stays in the Library unchanged. Refused while an approved still or clip in the project was made from the item's images (or the project's reference sheet), so approved shots never lose their source, and while a beat of one of the project's scripts names the character in frame or as its speaker.",
  input: z.object({ projectId: IdSchema, itemId: IdSchema }).strict(),
  output: z.object({ projectId: IdSchema, itemId: IdSchema, unlinked: z.literal(true) }),
  run: (context, input) =>
    context.store.transaction(() => {
      const { store } = context;
      const item = ownedItem(context, input.itemId);
      const link = store.library.getLink(input.projectId, input.itemId) ?? fail("not_found", "This Library item is not linked to the project.");
      if (item.kind === "character") refuseWhileCast(store, input.projectId, item.id, item.bible.name);
      const held = new Set(libraryItemAssetIds(item));
      if (link.kind === "character" && link.sheetAssetId) held.add(link.sheetAssetId);
      for (const content of store.content.listByProject(input.projectId)) {
        for (const shot of content.shots) {
          for (const slot of ["still", "clip", "voice"] as const) {
            const state = shot[slot];
            if (state.state !== "approved") continue;
            if ([...ancestry(store, state.assetId)].some((id) => held.has(id))) {
              fail(
                "invalid",
                `Beat ${shot.beatIndex}'s approved ${slot} in "${content.title}" was made from ${libraryItemName(item)}'s images. Replace or archive that ${slot} before unlinking.`,
              );
            }
          }
        }
      }
      for (const piece of store.pieces.listByProject(input.projectId)) {
        for (const [slot, state] of Object.entries(piece.slots)) {
          if (state.state === "approved" && [...ancestry(store, state.assetId)].some((id) => held.has(id))) {
            fail("invalid", `The approved ${slot} in "${piece.title}" was made from ${libraryItemName(item)}'s images. Replace or archive it before unlinking.`);
          }
        }
      }
      store.library.unlink(input.projectId, input.itemId);
      return { projectId: input.projectId, itemId: input.itemId, unlinked: true as const };
    }),
});

export const archiveLibraryItem = defineTool({
  name: "archive_library_item",
  description:
    "Archive a Library character, product, or set so it is hidden from new selections (it cannot be linked or picked for new stills), or restore it with restore: true. Its assets and existing links are kept.",
  input: z.object({ itemId: IdSchema, restore: z.boolean().default(false) }).strict(),
  output: LibraryItemSchema,
  run: (context, input) =>
    context.store.transaction(() => {
      const { store, now } = context;
      const item = ownedItem(context, input.itemId);
      const next = setLibraryItemArchived(item, !input.restore, now());
      return next === item ? item : store.library.update(next);
    }),
});

export const createSetTool = defineTool({
  name: "create_set",
  description:
    "Create a Library set (a location): name, notes, and reference image asset ids. With projectId it is linked to that project. A beat whose setting names the set uses its first image as a location reference in stills.",
  input: z
    .object({
      projectId: IdSchema.optional(),
      set: SetFieldsSchema,
    })
    .strict(),
  output: z.object({ set: SetItemSchema, link: ProjectLinkSchema.nullable() }),
  run: (context, input) =>
    context.store.transaction(() => {
      const { store, now, newId } = context;
      const time = now();
      for (const assetId of input.set.imageAssetIds ?? []) requireActiveAsset(store, assetId, ["image"], ownerOf(context));
      const set = store.library.create(createSet(newId(), input.set, time, ownerOf(context))) as SetItem;
      if (!input.projectId) return { set, link: null };
      store.projects.getRequired(input.projectId);
      return { set, link: store.library.link(linkToProject(input.projectId, set, time)) };
    }),
});
