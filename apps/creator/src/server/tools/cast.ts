/**
 * The project's cast as the tools read it: its linked Library characters in link order, and each
 * beat's cast (`inFrame`, `speakerId`) resolved against them with the rules in
 * `@creator-lab/core/domain/cast`. A beat that names no cast resolves to the project's first
 * character, exactly as the tools behaved before casts existed.
 * @packageDocumentation
 */
import { type BeatCast, type BeatCastFields, type LibraryLookup, type LinkedCharacter, checkScriptCast, resolveBeatCast } from "@creator-lab/core/domain/cast";
import type { ContentPieceType } from "@creator-lab/core/domain/content";
import { fail } from "@creator-lab/core/domain/failure";
import { type CharacterItem, type CharacterLink, libraryItemName } from "@creator-lab/core/domain/library";
import type { Store } from "@/server/store";

/** A linked character with its Library item and this project's link (wardrobe, sheet). */
export interface CastMember {
  item: CharacterItem;
  link: CharacterLink;
}

/** The project's linked characters in link order, archived ones included (they are refused where named). */
export function castMembers(store: Store, projectId: string): CastMember[] {
  const members: CastMember[] = [];
  for (const link of store.library.listLinks(projectId)) {
    if (link.kind !== "character") continue;
    const item = store.library.get(link.itemId);
    if (item && item.kind === "character") members.push({ item, link });
  }
  return members;
}

/** The project's linked characters as the pure cast rules see them. */
export function linkedCharacters(store: Store, projectId: string): LinkedCharacter[] {
  return castMembers(store, projectId).map(({ item }) => ({ id: item.id, name: item.bible.name, archived: item.archived }));
}

/** What the Library says about an id that is not linked (for the refusal's wording). */
export function libraryLookup(store: Store): LibraryLookup {
  return (id) => {
    const item = store.library.get(id);
    return item ? { name: libraryItemName(item), kind: item.kind, archived: item.archived } : undefined;
  };
}

/** Refuses beats whose cast breaks the rules for this kind of piece (see `checkScriptCast`). */
export function checkCastFor(store: Store, projectId: string, type: ContentPieceType, beats: readonly BeatCastFields[]): void {
  if (type !== "episode" && !beats.some((beat) => beat.inFrame !== undefined || beat.speakerId !== undefined)) return;
  checkScriptCast(type, beats, linkedCharacters(store, projectId), libraryLookup(store));
}

/** One beat's cast resolved against the project's links, refusing a named character that is gone. */
export function beatCastIn(store: Store, projectId: string, beat: BeatCastFields): BeatCast {
  return resolveBeatCast(beat, linkedCharacters(store, projectId), libraryLookup(store));
}

/** A linked, unarchived character by id, with its link. */
export function castMember(store: Store, projectId: string, characterId: string): CastMember {
  const member = castMembers(store, projectId).find(({ item }) => item.id === characterId);
  if (!member) fail("not_found", "This character is not linked to the project.");
  const name = member.item.bible.name;
  if (member.item.archived) fail("invalid", `${name} is archived in the Library. Restore ${name} (archive_library_item with restore true) before making anything with ${name}.`);
  return member;
}
