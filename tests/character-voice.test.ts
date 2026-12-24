/**
 * One voice per character (A39): the provider voice on a Library character's references, how older
 * items read and are written, `set_character_voice` (set, replace, clear, refusals, owner), and every
 * path that must keep the voice: the bible save and restore, a reference lock, linking, starting a
 * project from Library refs or a gallery example, archiving and restoring, and delete everywhere.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import { afterEach, describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import {
  type CharacterItem,
  CharacterBibleSchema,
  CharacterItemSchema,
  CharacterReferencesSchema,
  LibraryItemSchema,
  type ProviderVoice,
  ProviderVoiceSchema,
  createCharacter,
  libraryItemForStorage,
  reviseCharacterBible,
  setLibraryItemArchived,
  setProviderVoice,
} from "@creator-lab/core/domain/library";
import type { GalleryExample } from "@creator-lab/core/domain/gallery";
import { GalleryExampleSchema } from "@creator-lab/core/domain/gallery";
import { type ToolContext, callTool, createToolContext } from "@/server/tools";
import { startProject } from "@/server/tools/project";
import { averyBible, clock, generateAssets, seedProject, tempStore } from "./support/domain-fixtures";

// `@/server/gallery` reaches modules that import `server-only`, which throws outside the React server build.
const empty = pathToFileURL(resolve("node_modules/server-only/empty.js")).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "server-only") return { url: empty, shortCircuit: true, format: "commonjs" };
    return next(specifier, context);
  },
});

const SARAH: ProviderVoice = { provider: "fishaudio", id: "933563129e564b19a115bedd57b7406a", label: "Sarah" };
const MAYA: ProviderVoice = { provider: "fishaudio", id: "b545c585f631496c914815291da4e893", label: "Maya" };
const NOW = 1_760_000_000_000;

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function setup(ownerId = "local") {
  const context = tempStore();
  cleanups.push(context.cleanup);
  const now = clock();
  const tools: ToolContext = { ...createToolContext(context.store, undefined, "user", ownerId), now, newId: randomUUID };
  return { ...context, now, tools, project: seedProject(context.store, now) };
}

async function ok<T>(tools: ToolContext, name: string, input: unknown): Promise<T> {
  const result = await callTool(tools, name, input);
  if (!result.ok) assert.fail(`${name} failed: ${result.failure.code} ${result.failure.message}`);
  return result.output as T;
}

async function refused(tools: ToolContext, name: string, input: unknown): Promise<{ code: string; message: string }> {
  const result = await callTool(tools, name, input);
  assert.equal(result.ok, false, `${name} should be refused`);
  return result.ok ? { code: "", message: "" } : result.failure;
}

function storedJson(store: ReturnType<typeof tempStore>["store"], id: string): string {
  const row = store.database.prepare("SELECT data FROM library_items WHERE id = ?").get(id) as { data: string };
  return row.data;
}

const voiceOf = (item: unknown) => (item as CharacterItem).bible.references.providerVoice;

/** What a build from before A39 reads: the same strict contract without `providerVoice`. */
const OlderCharacterItemSchema = CharacterItemSchema.extend({
  bible: CharacterBibleSchema.extend({ references: CharacterReferencesSchema.omit({ providerVoice: true }) }),
});

describe("provider voice contract", () => {
  test("the schema takes a Fish voice and refuses malformed ids in plain words", () => {
    assert.deepEqual(ProviderVoiceSchema.parse(SARAH), SARAH);
    assert.deepEqual(ProviderVoiceSchema.parse({ ...SARAH, id: " voice_01-a ", label: " Sarah " }), { ...SARAH, id: "voice_01-a", label: "Sarah" });
    for (const id of ["", "has space", "slash/es", "dots.not.allowed", "x".repeat(65), "émile"]) {
      const result = ProviderVoiceSchema.safeParse({ ...SARAH, id });
      assert.equal(result.success, false, id);
      assert.match(result.error!.issues[0].message, /A voice id is 1 to 64 letters, digits, underscores, or hyphens/);
    }
    assert.equal(ProviderVoiceSchema.safeParse({ ...SARAH, provider: "elevenlabs" }).success, false);
    assert.equal(ProviderVoiceSchema.safeParse({ ...SARAH, label: " " }).success, false);
    assert.equal(ProviderVoiceSchema.safeParse({ ...SARAH, extra: 1 }).success, false, "strict");
  });

  test("an item saved before the key reads as null and is written back byte for byte", () => {
    const fresh = createCharacter(randomUUID(), averyBible(), NOW);
    assert.equal(fresh.bible.references.providerVoice, null);
    const older = JSON.stringify(OlderCharacterItemSchema.parse(libraryItemForStorage(fresh)));
    assert.equal(older.includes("providerVoice"), false);
    const loaded = LibraryItemSchema.parse(JSON.parse(older));
    assert.equal(voiceOf(loaded), null);
    assert.equal(JSON.stringify(libraryItemForStorage(loaded)), older);
  });

  test("setProviderVoice sets, replaces, and clears, bumping the bible version and nothing else", () => {
    const character = createCharacter(randomUUID(), averyBible(), NOW);
    const set = setProviderVoice(character, SARAH, NOW + 1);
    assert.deepEqual(set.bible.references, { ...character.bible.references, providerVoice: SARAH });
    assert.equal(set.bible.version, character.bible.version + 1);
    assert.equal(set.revision, character.revision + 1);
    assert.equal(set.updatedAt, NOW + 1);
    assert.equal(setProviderVoice(set, { ...SARAH }, NOW + 2), set, "the same voice is a no-op");
    const replaced = setProviderVoice(set, MAYA, NOW + 3);
    assert.deepEqual(voiceOf(replaced), MAYA);
    const relabeled = setProviderVoice(replaced, { ...MAYA, label: "Maya, calm" }, NOW + 4);
    assert.equal(voiceOf(relabeled)?.label, "Maya, calm");
    const cleared = setProviderVoice(relabeled, null, NOW + 5);
    assert.equal(voiceOf(cleared), null);
    assert.equal(setProviderVoice(cleared, null, NOW + 6), cleared);
    assert.throws(() => setProviderVoice(character, { ...SARAH, id: "no spaces please" }, NOW), /A voice id is/);
  });

  test("a bible revision and archiving keep the voice", () => {
    const voiced = setProviderVoice(createCharacter(randomUUID(), averyBible(), NOW), SARAH, NOW + 1);
    assert.deepEqual(voiceOf(reviseCharacterBible(voiced, { ...averyBible(), build: "Tall and lean" }, NOW + 2)), SARAH);
    const archived = setLibraryItemArchived(voiced, true, NOW + 3);
    assert.deepEqual(voiceOf(archived), SARAH);
    assert.deepEqual(voiceOf(setLibraryItemArchived(archived, false, NOW + 4)), SARAH);
  });

  test("a build from before the key reads a voiceless item and refuses one that carries a voice", () => {
    const fresh = createCharacter(randomUUID(), averyBible(), NOW);
    assert.equal(OlderCharacterItemSchema.safeParse(JSON.parse(JSON.stringify(libraryItemForStorage(fresh)))).success, true);
    const voiced = setProviderVoice(fresh, SARAH, NOW + 1);
    assert.equal(OlderCharacterItemSchema.safeParse(JSON.parse(JSON.stringify(libraryItemForStorage(voiced)))).success, false);
  });
});

describe("the store", () => {
  test("an older row loads with no voice, saves unchanged, and gains the key only while a voice is set", async () => {
    const { store, tools } = setup();
    const id = randomUUID();
    const legacy = JSON.stringify(OlderCharacterItemSchema.parse(libraryItemForStorage(createCharacter(id, averyBible(), NOW))));
    store.database.prepare("INSERT INTO library_items(id, kind, data) VALUES (?, 'character', ?)").run(id, legacy);

    const loaded = store.library.getRequired(id);
    assert.equal(voiceOf(loaded), null);
    store.library.update(loaded);
    assert.equal(storedJson(store, id), legacy, "saving an unchanged older item writes the same bytes");
    assert.equal(store.library.list().length, 1);

    const { character } = await ok<{ character: CharacterItem }>(tools, "set_character_voice", { characterId: id, voice: SARAH });
    assert.deepEqual(character.bible.references.providerVoice, SARAH);
    assert.deepEqual(JSON.parse(storedJson(store, id)).bible.references.providerVoice, SARAH);
    assert.deepEqual(voiceOf(store.library.getRequired(id)), SARAH);

    await ok(tools, "set_character_voice", { characterId: id, voice: null });
    assert.equal(storedJson(store, id).includes("providerVoice"), false, "a cleared voice leaves no key behind");
    assert.equal(voiceOf(store.library.getRequired(id)), null);
  });
});

describe("set_character_voice", () => {
  test("sets, replaces, and clears through the tool; the project view carries it; nothing is spent", async () => {
    const { store, tools, project } = setup();
    const { character } = await ok<{ character: CharacterItem }>(tools, "save_character_bible", { projectId: project.id, bible: averyBible() });

    const set = await ok<{ character: CharacterItem }>(tools, "set_character_voice", { characterId: character.id, voice: SARAH, revision: character.revision });
    assert.deepEqual(set.character.bible.references.providerVoice, SARAH);
    assert.equal(set.character.bible.version, character.bible.version + 1);
    const view = await ok<{ characters: { item: CharacterItem }[] }>(tools, "get_project_state", { projectId: project.id });
    assert.deepEqual(view.characters[0].item.bible.references.providerVoice, SARAH);

    const again = await ok<{ character: CharacterItem }>(tools, "set_character_voice", { characterId: character.id, voice: SARAH });
    assert.equal(again.character.revision, set.character.revision, "the same voice changes nothing");

    const replaced = await ok<{ character: CharacterItem }>(tools, "set_character_voice", { characterId: character.id, voice: MAYA });
    assert.deepEqual(replaced.character.bible.references.providerVoice, MAYA);
    const stale = await refused(tools, "set_character_voice", { characterId: character.id, voice: SARAH, revision: set.character.revision });
    assert.equal(stale.code, "conflict");

    const cleared = await ok<{ character: CharacterItem }>(tools, "set_character_voice", { characterId: character.id, voice: null });
    assert.equal(cleared.character.bible.references.providerVoice, null);
    const after = await ok<{ characters: { item: CharacterItem }[] }>(tools, "get_project_state", { projectId: project.id });
    assert.equal(after.characters[0].item.bible.references.providerVoice, null);

    assert.equal(store.jobs.listByProject(project.id).length, 0, "no job was made");
    assert.equal(store.documents.list("bible", character.id).length, 1, "the bible's document history is unchanged");
  });

  test("refuses a malformed id, a missing voice, a product, and another owner's character", async () => {
    const { store, tools, now } = setup();
    const { character } = await ok<{ character: CharacterItem }>(tools, "save_character_bible", { bible: averyBible() });

    const bad = await refused(tools, "set_character_voice", { characterId: character.id, voice: { ...SARAH, id: "Sarah from the list" } });
    assert.equal(bad.code, "invalid");
    assert.match(bad.message, /A voice id is 1 to 64 letters, digits, underscores, or hyphens, with no spaces/);
    assert.equal((await refused(tools, "set_character_voice", { characterId: character.id })).code, "invalid", "voice is required (null clears)");
    assert.equal((await refused(tools, "set_character_voice", { characterId: character.id, voice: { ...SARAH, provider: "other" } })).code, "invalid");

    const { product } = await ok<{ product: { id: string } }>(tools, "save_product", { product: { name: "Ridgeline 32 oz bottle" } });
    assert.match((await refused(tools, "set_character_voice", { characterId: product.id, voice: SARAH })).message, /Choose a character/);
    assert.equal((await refused(tools, "set_character_voice", { characterId: randomUUID(), voice: SARAH })).code, "not_found");

    const theirs = store.library.create(createCharacter(randomUUID(), averyBible(), now(), "team-a"));
    const notFound = await refused(tools, "set_character_voice", { characterId: theirs.id, voice: SARAH });
    assert.deepEqual(notFound, { code: "not_found", message: "This Library item could not be found." });
    const theirProduct = store.library.create({ ...store.library.getRequired(product.id), id: randomUUID(), ownerId: "team-a", revision: 0 });
    assert.equal((await refused(tools, "set_character_voice", { characterId: theirProduct.id, voice: SARAH })).code, "not_found", "no hint of what another owner's item is");
    assert.equal(voiceOf(store.library.getRequired(theirs.id)), null);

    const owner = { ...tools, ownerId: "team-a" };
    assert.deepEqual(voiceOf((await ok<{ character: CharacterItem }>(owner, "set_character_voice", { characterId: theirs.id, voice: SARAH })).character), SARAH);
  });
});

describe("nothing loses the voice by accident", () => {
  test("bible save, version restore, reference lock, link, archive and restore, and delete everywhere keep it", async () => {
    const { store, tools, project, now } = setup();
    const { character } = await ok<{ character: CharacterItem }>(tools, "save_character_bible", { bible: averyBible() });
    await ok(tools, "set_character_voice", { characterId: character.id, voice: SARAH });

    const saved = await ok<{ character: CharacterItem }>(tools, "save_character_bible", {
      characterId: character.id,
      projectId: project.id,
      bible: { ...averyBible(), build: "Tall and lean, runner's build" },
    });
    assert.deepEqual(voiceOf(saved.character), SARAH, "a bible save keeps it");

    const restored = await ok<{ restoredFrom: number }>(tools, "restore_document_version", { kind: "bible", subjectId: character.id, version: 1 });
    assert.equal(restored.restoredFrom, 1);
    assert.equal((store.library.getRequired(character.id) as CharacterItem).bible.build, averyBible().build);
    assert.deepEqual(voiceOf(store.library.getRequired(character.id)), SARAH, "a version restore keeps it");

    const { assetIds } = await generateAssets(store, now, { projectId: project.id, kind: "audio" });
    const locked = await ok<{ character: CharacterItem }>(tools, "select_reference", { characterId: character.id, slot: "voice", assetId: assetIds[0], archiveSiblings: false });
    assert.equal(locked.character.bible.references.voiceAssetId, assetIds[0]);
    assert.deepEqual(voiceOf(locked.character), SARAH, "the voice sample and the provider voice live side by side");

    const other = seedProject(store, now, "Second project");
    await ok(tools, "link_library_item", { projectId: other.id, itemId: character.id });
    assert.deepEqual(voiceOf(store.library.getRequired(character.id)), SARAH, "linking keeps it");

    await ok(tools, "archive_library_item", { itemId: character.id });
    assert.deepEqual(voiceOf(store.library.getRequired(character.id)), SARAH);
    await ok(tools, "archive_library_item", { itemId: character.id, restore: true });
    assert.deepEqual(voiceOf(store.library.getRequired(character.id)), SARAH, "archive and restore keep it");

    await ok(tools, "delete_asset_everywhere", { assetId: assetIds[0], confirm: true });
    const afterDelete = store.library.getRequired(character.id) as CharacterItem;
    assert.equal(afterDelete.bible.references.voiceAssetId, null, "the deleted sample is gone");
    assert.deepEqual(afterDelete.bible.references.providerVoice, SARAH, "the provider voice is not a file and stays");
  });

  test("starting a project from Library refs or a gallery example keeps the character's voice", async () => {
    const { store, tools } = setup();
    const { character } = await ok<{ character: CharacterItem }>(tools, "save_character_bible", { bible: averyBible() });
    await ok(tools, "set_character_voice", { characterId: character.id, voice: SARAH });
    const before = storedJson(store, character.id);

    const started = startProject(tools, {
      name: "Seeded",
      appId: "ugc-creator",
      inbound: { source: { kind: "api", ref: "a test client" }, libraryRefs: [{ kind: "character", id: character.id, wardrobe: "Oatmeal knit sweater and jeans" }] },
    });
    assert.equal(started.links.length, 1);
    assert.equal(storedJson(store, character.id), before, "the item itself is untouched");
    const view = await ok<{ characters: { item: CharacterItem }[] }>(tools, "get_project_state", { projectId: started.project.id });
    assert.deepEqual(view.characters[0].item.bible.references.providerVoice, SARAH);

    const { prepareExampleInbound } = await import("@/server/gallery");
    const example = { library: { characters: [{ key: "avery", bible: averyBible() }], products: [], sets: [] } } as unknown as GalleryExample;
    const prepared = prepareExampleInbound(tools, example);
    assert.deepEqual(prepared.reused, [character.id], "the Library's Avery is reused unchanged");
    assert.equal(storedJson(store, character.id), before);

    // A character the example creates has no voice: examples carry editable fields only.
    store.library.update(setLibraryItemArchived(store.library.getRequired(character.id), true, Date.now() + 1));
    const fresh = prepareExampleInbound(tools, example);
    assert.equal(fresh.created.length, 1);
    assert.equal(voiceOf(store.library.getRequired(fresh.created[0])), null);
    assert.equal(storedJson(store, fresh.created[0]).includes("providerVoice"), false);
  });

  test("the shipped gallery examples still validate", async () => {
    const { readdirSync, readFileSync, existsSync } = await import("node:fs");
    const root = resolve("examples");
    const folders = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory());
    let checked = 0;
    for (const folder of folders) {
      const file = resolve(root, folder.name, "example.json");
      if (!existsSync(file)) continue;
      GalleryExampleSchema.parse(JSON.parse(readFileSync(file, "utf8")));
      checked++;
    }
    assert.ok(checked >= 6, `${checked} examples`);
  });
});
