/**
 * Microdrama's pure contract (A47): the `episode` piece type and its limits, the drama beat
 * purposes, a beat's cast (`inFrame`, `speakerId`) and its rules, the signatures that decide which
 * approvals a cast change withdraws, the series document, and the registry's `documentPieceTypes`.
 * Every Ad, Video, and Short rule is shown unchanged alongside.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import { type LinkedCharacter, checkScriptCast, firstCharacter, namesCast, resolveBeatCast } from "@creator-lab/core/domain/cast";
import {
  ContentPieceSchema,
  EPISODE_NO_RECORDING,
  MAX_BEATS,
  MAX_SECONDS,
  PURPOSES,
  assertFitsRecording,
  checkScriptFits,
  formatFor,
  planShots,
} from "@creator-lab/core/domain/content";
import { ServiceError } from "@creator-lab/core/domain/failure";
import { type BeatInput, BeatInputSchema, BeatPurposeSchema, MAX_IN_FRAME, clipSignature, createScript, diffScripts, reviseScript, visualSignature, voiceSignature } from "@creator-lab/core/domain/script";
import { ShotSpecSchema } from "@creator-lab/core/domain/shot-spec";
import { createPluginRegistry, definePlugin } from "@creator-lab/core/registry";
import { MICRODRAMA_PANELS, MICRODRAMA_STEPS, MICRODRAMA_TOOLS, microdramaPlugin } from "@creator-lab/content-microdrama";
import { SeriesInputSchema, addEpisode, nextEpisodeNumber, normalizeSeries } from "@creator-lab/content-microdrama/series";
import { microdramaServerPlugin } from "@creator-lab/content-microdrama/server";
import { ridgelineBeats } from "./support/domain-fixtures";

const AVERY = "0b6f9a8e-1c2d-4e3f-8a9b-0c1d2e3f4a5b";
const JONAH = "1c7a0b9f-2d3e-4f50-9b0c-1d2e3f4a5b6c";
const LINKED: LinkedCharacter[] = [
  { id: AVERY, name: "Avery Lane", archived: false },
  { id: JONAH, name: "Jonah Pike", archived: false },
];

function message(work: () => unknown): string {
  try {
    work();
  } catch (error) {
    assert.ok(error instanceof ServiceError, `a domain failure, not ${String(error)}`);
    return error.message;
  }
  assert.fail("expected a refusal");
}

/** "The Spare Key", episode 1: four beats, alternating speakers, beat 3 with both in frame. */
function spareKeyBeats(): BeatInput[] {
  return [
    { type: "talking", purpose: "hook", spokenLine: "This key is not mine.", onScreenText: "", visual: "Avery holds up a brass key by her mailbox.", setting: "apartment hallway", productVisible: false, durationSeconds: 4, inFrame: [AVERY], speakerId: AVERY },
    { type: "talking", purpose: "setup", spokenLine: "Not mine either.", onScreenText: "", visual: "Jonah leans in his doorway across the hall.", setting: "apartment hallway", productVisible: false, durationSeconds: 3, inFrame: [JONAH], speakerId: JONAH },
    { type: "talking", purpose: "conflict", spokenLine: "Then whose door does it open?", onScreenText: "", visual: "Both in the hallway, the key between them.", setting: "apartment hallway", productVisible: false, durationSeconds: 4, inFrame: [AVERY, JONAH], speakerId: AVERY },
    { type: "broll", purpose: "cliffhanger", spokenLine: "", onScreenText: "Whose door?", visual: "The key turning slowly in an unmarked lock.", setting: "apartment hallway", productVisible: false, durationSeconds: 3 },
  ];
}

describe("the episode piece type", () => {
  test("an episode is vertical, at most 32 beats and 180 s, and carries its number; no other piece carries one", () => {
    assert.equal(MAX_BEATS.episode, 32);
    assert.equal(MAX_SECONDS.episode, 180);
    assert.equal(formatFor("episode"), "9:16");
    const script = createScript(randomUUID(), randomUUID(), "The key", spareKeyBeats(), 1);
    const episode = planShots(randomUUID(), script, "The key", 2, randomUUID, "full", "episode", { number: 1 });
    assert.equal(episode.type, "episode");
    assert.equal(episode.format, "9:16");
    assert.deepEqual(episode.episode, { number: 1 });
    assert.equal(episode.shots.length, 4);

    const ad = planShots(randomUUID(), createScript(randomUUID(), randomUUID(), "Ad", ridgelineBeats(), 1), "Ad", 2, randomUUID);
    assert.equal("episode" in ad, false, "an Ad has no episode key, so its record is unchanged");
    assert.match(message(() => planShots(randomUUID(), script, "x", 2, randomUUID, "full", "episode")), /needs its number/);
    const adScript = createScript(randomUUID(), randomUUID(), "Ad", ridgelineBeats(), 1);
    assert.match(message(() => planShots(randomUUID(), adScript, "x", 2, randomUUID, "full", "ad", { number: 1 })), /Only an episode/);
    assert.match(message(() => planShots(randomUUID(), script, "x", 2, randomUUID)), /Beat 2's purpose "setup" does not belong in an Ad\./, "an episode's script does not become an Ad");
    assert.equal(ContentPieceSchema.safeParse({ ...ad, episode: { number: 2 } }).success, false);
    assert.equal(ContentPieceSchema.safeParse({ ...episode, episode: undefined }).success, false);
  });

  test("the beat and length limits name the episode, and the Ad's and Video's messages are unchanged", () => {
    const beat = { durationSeconds: 6 };
    assert.doesNotThrow(() => checkScriptFits("episode", Array.from({ length: 30 }, () => beat)));
    assert.match(message(() => checkScriptFits("episode", Array.from({ length: 33 }, () => ({ durationSeconds: 1 })))), /^An episode holds at most 32 beats; this script has 33\.$/);
    assert.match(message(() => checkScriptFits("episode", Array.from({ length: 31 }, () => beat))), /^An episode runs at most 180 s; these beats add up to 186 s\./);
    assert.equal(
      message(() => checkScriptFits("ad", Array.from({ length: 9 }, () => beat))),
      "An Ad holds at most 8 beats; this script has 9. Cut it to eight beats, or make a Video in Video Studio for a longer piece.",
    );
  });

  test("an episode takes no recording with cutaways, whatever its length", () => {
    const script = createScript(randomUUID(), randomUUID(), "The key", spareKeyBeats(), 1);
    const episode = planShots(randomUUID(), script, "The key", 2, randomUUID, "full", "episode", { number: 1 });
    assert.equal(message(() => assertFitsRecording(episode, script)), EPISODE_NO_RECORDING);
  });
});

describe("drama beat purposes", () => {
  test("setup, conflict, twist, and cliffhanger are added; an episode takes the dramatic ones and an Ad, Video, or Short keeps its own", () => {
    assert.deepEqual(BeatPurposeSchema.options, ["hook", "problem", "reveal", "proof", "cta", "intro", "point", "outro", "setup", "conflict", "twist", "cliffhanger"]);
    assert.deepEqual(PURPOSES.episode, ["hook", "setup", "conflict", "reveal", "twist", "cliffhanger"]);
    for (const type of ["ad", "video", "short"] as const) {
      assert.deepEqual(PURPOSES[type], ["hook", "problem", "reveal", "proof", "cta", "intro", "point", "outro"]);
      assert.match(message(() => checkScriptFits(type, [{ durationSeconds: 3, purpose: "cliffhanger" }])), /Beat 1's purpose "cliffhanger" does not belong in an? (Ad|Video|Short)\./);
    }
    assert.match(message(() => checkScriptFits("episode", [{ durationSeconds: 3, purpose: "cta" }])), /Beat 1's purpose "cta" does not belong in an episode\. Its beats use hook, setup, conflict, reveal, twist, cliffhanger\./);
    assert.doesNotThrow(() => checkScriptFits("ad", ridgelineBeats().map((beat) => BeatInputSchema.parse(beat))));
  });
});

describe("a beat's cast", () => {
  test("inFrame holds one or two characters, each once; both fields are optional and left out of storage when unset", () => {
    const [first] = ridgelineBeats();
    assert.equal(MAX_IN_FRAME, 2);
    const plain = BeatInputSchema.parse(first);
    assert.equal("inFrame" in plain || "speakerId" in plain, false);
    assert.equal(JSON.stringify(createScript(randomUUID(), randomUUID(), "Ad", ridgelineBeats(), 1)).includes("inFrame"), false);
    assert.deepEqual(BeatInputSchema.parse({ ...first, inFrame: [AVERY, JONAH], speakerId: JONAH }).inFrame, [AVERY, JONAH]);
    const three = BeatInputSchema.safeParse({ ...first, inFrame: [AVERY, JONAH, randomUUID()] });
    assert.equal(three.success, false);
    assert.match(three.error!.issues[0].message, /at most 2 characters in frame/);
    assert.match(BeatInputSchema.safeParse({ ...first, inFrame: [] }).error!.issues[0].message, /at least one character/);
    assert.match(BeatInputSchema.safeParse({ ...first, inFrame: [AVERY, AVERY] }).error!.issues[0].message, /each character in frame once/);
  });

  test("unset means the project's first unarchived character, as before", () => {
    assert.equal(firstCharacter([{ ...LINKED[0], archived: true }, LINKED[1]])?.id, JONAH);
    const talking = resolveBeatCast({ index: 1, type: "talking" }, LINKED);
    assert.deepEqual(talking, { inFrame: [{ id: AVERY, name: "Avery Lane" }], speaker: { id: AVERY, name: "Avery Lane" }, named: false });
    const broll = resolveBeatCast({ index: 2, type: "broll" }, LINKED);
    assert.deepEqual(broll, { inFrame: [], speaker: { id: AVERY, name: "Avery Lane" }, named: false });
    assert.deepEqual(resolveBeatCast({ index: 1, type: "talking" }, []), { inFrame: [], speaker: null, named: false });
    const named = resolveBeatCast({ index: 3, type: "broll", inFrame: [JONAH, AVERY], speakerId: JONAH }, LINKED);
    assert.deepEqual(named.inFrame.map((entry) => entry.name), ["Jonah Pike", "Avery Lane"]);
    assert.equal(named.speaker?.name, "Jonah Pike");
    assert.equal(namesCast({ speakerId: JONAH }), true);
    assert.equal(namesCast({}), false);
  });

  test("an episode's talking beat names a speaker who is in frame; every named character is linked and not archived", () => {
    const beats = spareKeyBeats().map((beat, position) => ({ ...BeatInputSchema.parse(beat), index: position + 1 }));
    assert.doesNotThrow(() => checkScriptCast("episode", beats, LINKED));
    const noSpeaker = beats.map((beat) => (beat.index === 2 ? { ...beat, speakerId: undefined } : beat));
    assert.equal(
      message(() => checkScriptCast("episode", noSpeaker, LINKED)),
      "Beat 2 is a talking beat with no speaker. In an episode every talking beat names who speaks: set its speakerId to one of the linked characters (Avery Lane, Jonah Pike).",
    );
    assert.doesNotThrow(() => checkScriptCast("ad", noSpeaker, LINKED), "an Ad's talking beat may leave its speaker to the default");
    const voiceOver = [{ index: 1, type: "broll" as const, speakerId: JONAH }];
    assert.doesNotThrow(() => checkScriptCast("episode", voiceOver, LINKED), "a b-roll line is read off screen, so its speaker need not be in frame");
    const offFrame = beats.map((beat) => (beat.index === 2 ? { ...beat, inFrame: [AVERY] } : beat));
    assert.equal(message(() => checkScriptCast("episode", offFrame, LINKED)), "Beat 2's speaker, Jonah Pike, is not in frame. Add Jonah Pike to beat 2's inFrame, or make a character in frame the speaker.");
    const defaultFrame = beats.map((beat) => (beat.index === 2 ? { ...beat, inFrame: undefined } : beat));
    assert.equal(
      message(() => checkScriptCast("episode", defaultFrame, LINKED)),
      "Beat 2's speaker, Jonah Pike, is not in frame (with no inFrame, the frame holds Avery Lane only). Add Jonah Pike to beat 2's inFrame, or make a character in frame the speaker.",
    );
    const archived = [LINKED[0], { ...LINKED[1], archived: true }];
    assert.equal(message(() => checkScriptCast("ad", beats, archived)), "Beat 2 names Jonah Pike, who is archived in the Library. Restore Jonah Pike (archive_library_item with restore true), or take Jonah Pike out of beat 2.");
    const lookup = (id: string) => (id === JONAH ? { name: "Jonah Pike", kind: "character" as const, archived: false } : id === AVERY ? undefined : { name: "Ridgeline bottle", kind: "product" as const, archived: false });
    assert.equal(message(() => checkScriptCast("ad", beats, [LINKED[0]], lookup)), "Beat 2 names Jonah Pike, who is not linked to this project. Link Jonah Pike first (link_library_item), or take Jonah Pike out of beat 2.");
    const product = randomUUID();
    assert.equal(
      message(() => checkScriptCast("ad", [{ index: 1, type: "broll", inFrame: [product] }], LINKED, lookup)),
      "Beat 1 names Ridgeline bottle, which is a product, not a character. Only characters go in inFrame and speakerId.",
    );
    assert.match(message(() => checkScriptCast("ad", [{ index: 1, type: "broll", speakerId: product }], LINKED)), /^Beat 1 names a character \(.+\) that is not in the Library\. Use a character linked to this project: Avery Lane, Jonah Pike\.$/);
    assert.doesNotThrow(() => resolveBeatCast({ index: 1, type: "talking" }, archived), "an unnamed beat never refuses");
    assert.throws(() => resolveBeatCast(beats[1], archived), /archived in the Library/);
  });

  test("a cast change withdraws only what it changes; a beat without a cast signs exactly as before", () => {
    const [beat] = createScript(randomUUID(), randomUUID(), "Ad", ridgelineBeats(), 1).beats;
    assert.equal(visualSignature(beat), JSON.stringify([beat.type, beat.visual, beat.setting, beat.productVisible]));
    assert.equal(clipSignature(beat), JSON.stringify([beat.spokenLine, beat.durationSeconds]));
    assert.equal(voiceSignature(beat), JSON.stringify([beat.spokenLine]));

    const script = createScript(randomUUID(), randomUUID(), "The key", spareKeyBeats(), 1);
    const edited = spareKeyBeats();
    edited[0] = { ...edited[0], inFrame: [AVERY, JONAH] }; // who is in frame: still and clip
    edited[2] = { ...edited[2], speakerId: JONAH }; // who speaks a talking beat: clip and voice
    edited[3] = { ...edited[3], speakerId: JONAH }; // who reads a b-roll voice-over: voice only
    const { change } = reviseScript(script, script.title, edited, 2);
    assert.deepEqual(change, diffScripts(script, reviseScript(script, script.title, edited, 2).script));
    assert.deepEqual(change.stillInvalidated, [1]);
    assert.deepEqual(change.clipInvalidated, [1, 3]);
    assert.deepEqual(change.voiceInvalidated, [3, 4]);
  });

  test("a still spec holds up to two cast members beside the legacy first character", () => {
    const base = { kind: "still", beat: createScript(randomUUID(), randomUUID(), "t", spareKeyBeats(), 1).beats[2], format: "9:16" };
    const member = (name: string, image: number) => ({ name, visualCore: `${name}, a person.`, wardrobe: "a jacket", character: { mode: "sheet", image, photographed: false }, speaks: image === 1 });
    assert.ok(ShotSpecSchema.safeParse({ ...base, cast: [member("Avery Lane", 1), member("Jonah Pike", 2)] }).success);
    assert.equal(ShotSpecSchema.safeParse({ ...base, cast: [member("A", 1), member("B", 2), member("C", 3)] }).success, false);
    const legacy = ShotSpecSchema.parse(base);
    assert.equal("cast" in legacy, false, "a spec without a cast is unchanged");
  });
});

describe("the series document", () => {
  const series = { logline: "A key that belongs to no one.", premise: "Avery finds a key that is not hers in her mailbox, and Jonah says it is not his either." };

  test("the outline is kept in episode order; a cast role and an episode number each appear once", () => {
    const saved = normalizeSeries({
      ...series,
      cast: [{ characterId: AVERY, role: "Finds the key" }],
      episodes: [
        { number: 2, title: "The lock", hook: "A door with no number.", cliffhanger: "It opens." },
        { number: 1, title: "The key", hook: "A key in the mailbox.", cliffhanger: "Not his either." },
      ],
    });
    assert.deepEqual(saved.episodes.map((episode) => episode.number), [1, 2]);
    assert.equal(SeriesInputSchema.safeParse({ ...series, cast: [{ characterId: AVERY, role: "a" }, { characterId: AVERY, role: "b" }] }).success, false);
    assert.equal(SeriesInputSchema.safeParse({ ...series, episodes: [1, 1].map((number) => ({ number, title: "t", hook: "h", cliffhanger: "c" })) }).success, false);
    assert.deepEqual(normalizeSeries(series), { ...series, cast: [], episodes: [] });
  });

  test("adding an episode takes the next number after those outlined and planned, and refuses one already outlined", () => {
    const empty = normalizeSeries(series);
    assert.equal(nextEpisodeNumber(empty), 1);
    const first = addEpisode(empty, { title: "The key", hook: "A key in the mailbox.", cliffhanger: "Not his either." });
    assert.equal(first.episode.number, 1);
    assert.equal(addEpisode(first.series, { title: "t", hook: "h", cliffhanger: "c" }, [4]).episode.number, 5);
    assert.equal(
      message(() => addEpisode(first.series, { number: 1, title: "t", hook: "h", cliffhanger: "c" })),
      'Episode 1 is already in the outline ("The key"). Change it with microdrama_save_series, or leave number out to add episode 2.',
    );
  });
});

describe("the Microdrama plugin manifest", () => {
  test("ids, steps numbered like the Ad's with the series first, panels, and the document piece type", () => {
    assert.equal(microdramaPlugin.id, "microdrama");
    const [type] = microdramaPlugin.contentTypes;
    assert.deepEqual({ id: type.id, pieceType: type.pieceType, app: type.app, documentPieceTypes: type.documentPieceTypes }, { id: "episode", pieceType: "episode", app: { id: "microdrama", label: "Microdrama" }, documentPieceTypes: ["series"] });
    assert.deepEqual(MICRODRAMA_STEPS.map((step) => `${step.number} ${step.id}`), ["3 series", "4 cast", "5 face", "6 body", "7 sheet", "9 script", "10 shots", "10 stills", "11 clips", "12 voice", "13 assemble", "14 next"]);
    assert.deepEqual(Object.values(MICRODRAMA_PANELS), ["microdrama.series", "microdrama.script", "microdrama.shots", "microdrama.assets", "microdrama.export"]);
    assert.deepEqual(Object.values(MICRODRAMA_TOOLS), ["microdrama_save_series", "microdrama_add_episode", "microdrama_link_script"]);
    assert.deepEqual(microdramaServerPlugin.tools?.map((tool) => tool.name), Object.values(MICRODRAMA_TOOLS));
    assert.deepEqual(microdramaServerPlugin.pieces?.map((piece) => piece.pieceType), ["series"]);
    assert.equal("tools" in microdramaPlugin, false, "the browser half is data only");
  });

  test("the registry takes documentPieceTypes and refuses one that repeats a piece type", () => {
    const registry = createPluginRegistry();
    registry.registerPlugin(microdramaServerPlugin);
    assert.equal(registry.contentType("episode")?.documentPieceTypes?.[0], "series");
    const clash = definePlugin({
      id: "clash",
      label: "Clash",
      contentTypes: [{ id: "clash", label: "Clash", app: { id: "clash", label: "Clash" }, description: "A test content type.", pieceType: "clash", documentPieceTypes: ["clash"], defaultPanel: "clash.main" }],
      panels: [{ id: "clash.main", contentType: "clash", title: "Main", order: 1 }],
    });
    assert.throws(() => createPluginRegistry().registerPlugin(clash), /clash/);
  });
});
