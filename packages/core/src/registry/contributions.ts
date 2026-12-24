/**
 * What a content plugin contributes on the server, beside its data manifest: domain tools, the
 * schema of its piece body, and the assistant's prompt and step logic for its content type.
 *
 * A plugin package depends on core only, so it never touches the store. Its tools run against a
 * `PluginToolPort` the app implements over the store and the tools layer: read the project and its
 * pieces, save a piece (the body is checked with the plugin's schema and versioned in the document
 * history), and call the roster tools (`propose_candidates`, `get_project_state`, ...) exactly as
 * the assistant would. A spending step therefore returns the same proposal the gate submits.
 * @packageDocumentation
 */
import type { z } from "zod";
import type { Asset } from "../domain/asset";
import type { FieldProblem } from "../domain/failure";
import type { LinkedCharacter } from "../domain/cast";
import type { ContentPiece } from "../domain/content";
import type { Script } from "../domain/script";
import type { DocumentAuthor } from "../domain/document";
import type { PieceBody, PluginPiece, PluginPieceInput } from "../domain/piece";
import type { Project } from "../domain/project";

/** The project and tools layer as a plugin tool sees them. Expected failures throw `ServiceError`. */
export interface PluginToolPort {
  /** The owner the request acts for; pieces are created for it. */
  readonly ownerId: string;
  /** Who is calling: the assistant (chat, MCP) or a person in the app. */
  readonly author: DocumentAuthor;
  now(): number;
  newId(): string;
  /** Runs synchronous port work atomically. */
  transaction<T>(work: () => T): T;
  /** A project of this owner; `not_found` otherwise. */
  project(projectId: string): Project;
  /** The project's pieces of one of this plugin's types, newest first. */
  pieces(projectId: string, type: string): PluginPiece[];
  /** A piece of one of this plugin's types; `not_found` otherwise. */
  piece(contentId: string): PluginPiece;
  /** Inserts a new piece; its body is checked and saved as version 1 of its document. */
  createPiece(piece: PluginPieceInput): PluginPiece;
  /** Saves the piece's next revision; a changed body is checked and saved as a new document version. */
  savePiece(next: PluginPiece): PluginPiece;
  asset(assetId: string): Asset | undefined;
  /** Runs a roster tool in the same context and returns its output; a failure throws. */
  callTool<T = unknown>(name: string, input: Record<string, unknown>): Promise<T>;
}

/**
 * A domain tool a plugin adds. Its name starts with the plugin id in snake case (`memo_pad_`)
 * so it never collides with the core roster; input and output are Zod, like every roster tool.
 */
export interface PluginToolDefinition {
  name: string;
  /** The content type whose projects use it; the assistant is offered it there. */
  contentType: string;
  /** What the tool does, for the tools registry, MCP, and the assistant. */
  description: string;
  input: z.ZodObject;
  output: z.ZodType;
  /** Returns a proposal instead of running anything when it would spend; never submits. */
  run(port: PluginToolPort, input: unknown): Promise<unknown>;
  /**
   * Plain sentences for an input its schema refuses, one per field with the field's path, in place
   * of the schema library's text. Optional; without it the app answers as for any tool. Given the
   * port (A53), it may read the project to name things (the number an added episode would get).
   */
  explainInvalid?: (issues: readonly z.core.$ZodIssue[], input: unknown, port?: PluginToolPort) => FieldProblem[] | Promise<FieldProblem[]>;
}

/** Types a plugin tool's `run` against its own schemas. */
export function definePluginTool<I extends z.ZodObject, O extends z.ZodType>(definition: {
  name: string;
  contentType: string;
  description: string;
  input: I;
  output: O;
  run: (port: PluginToolPort, input: z.output<I>) => z.input<O> | Promise<z.input<O>>;
  explainInvalid?: (issues: readonly z.core.$ZodIssue[], input: unknown, port?: PluginToolPort) => FieldProblem[] | Promise<FieldProblem[]>;
}): PluginToolDefinition {
  return { ...definition, run: async (port, input) => definition.run(port, input as z.output<I>) };
}

/** The body schema of a piece type, so the app can check a body it did not write (a restore). */
export interface PieceTypeDefinition {
  /** A content type's `pieceType`, registered by the same plugin. */
  pieceType: string;
  body: z.ZodType<PieceBody>;
  /**
   * What a body asks of the project's Library links, checked where the app saves a body it did not
   * write (a restore from history): the plain sentence that refuses it, or null. `linked` is the
   * project's linked characters. Optional; a piece type without it is checked by its schema only.
   */
  checkLinks?: (body: PieceBody, linked: readonly LinkedCharacter[]) => string | null;
  /**
   * The episodes a document body outlines (the Microdrama series), when the piece type keeps an
   * outline of the project's core content pieces: each entry's number, title, and the script it is
   * linked to. The app keeps a planned piece's title the outline's, checks the links against the
   * project's scripts and planned pieces on every save, and `plan_shots` reads the link.
   */
  outline?: (body: PieceBody) => OutlineEntry[];
}

/** One episode of a document's outline, as the app reads it (`PieceTypeDefinition.outline`). */
export interface OutlineEntry {
  number: number;
  title: string;
  /** The script written for this episode, when one is linked. */
  scriptId?: string;
}

/** A character linked to the project, as `checkLinks` reads it (the cast rules' own type). */
export type { LinkedCharacter };

/** What the assistant's step logic reads: the project, its pieces of this content type, and its Library links. */
export interface AssistantView {
  project: Project;
  pieces: PluginPiece[];
  linked: { kind: "character" | "product" | "set"; id: string; name: string }[];
  /** The content type's document pieces (`documentPieceTypes`, such as the Microdrama series), newest first. */
  documents?: PluginPiece[];
  /**
   * The project's core content pieces of this content type's piece type, when it is a core one (an
   * `episode`), with the script version each was planned from, so a stage can read beats and casts.
   */
  contents?: { content: ContentPiece; script: Script | undefined }[];
  /**
   * Each linked character's state, in link order, for a content type made of core content pieces
   * with a cast (the Microdrama episode); absent for every other content type. A stage reads it to
   * choose the next cast step: face, body, wardrobe, reference sheet, and voice.
   */
  cast?: AssistantCastMember[];
  /**
   * Each episode's talking beats in their speakers' voices (A51), by the episode's content id, in
   * beat order: the voice a read would be made in now and on which recipe, the read and the clip
   * with every candidate and what it was made for, and the beat's planned and read seconds. The same
   * entries as `get_project_state.summaries[].beatVoices`. Set only for a series (piece type
   * `episode`); absent for every other content type.
   */
  beatVoices?: Record<string, readonly AssistantBeatVoice[]>;
  /**
   * Each episode's length (A51), by content id: planned from its script, and as its approved clips
   * and reads make it. Set only for a series, like `beatVoices`.
   */
  episodeLengths?: Record<string, AssistantEpisodeLength>;
  /**
   * Each episode's b-roll and text-card beats with a line (A55), by content id, in beat order: who
   * reads the off-screen voice-over (the beat's speaker, or the project's first character when it
   * names none), its state, the voice it was made in, and whether it still matches. The same entries
   * as `get_project_state.summaries[].voiceOvers`. Set only for a series, like `beatVoices`, which
   * keeps to talking beats.
   */
  voiceOvers?: Record<string, readonly AssistantVoiceOver[]>;
}

/** A character a read, clip, or beat names: its Library id and name. */
export interface AssistantCastRef {
  characterId: string;
  name: string;
}

/** A hosted voice: its provider, id, and label. */
export interface AssistantHostedVoice {
  provider: string;
  id: string;
  label: string;
}

/**
 * The voice a read of a character's line would be made in now, with no recipe named: the same
 * choice `generate_voice_over` makes (A51). `hosted` (on `recipeId`, which reads the hosted voice:
 * the project's preference, the hosted-voice recipe, or the Settings default), `sample` (a clone of
 * the voice sample on `recipeId`), `unavailable` (nothing here can read it: `note` says why and the
 * fix), or `none` (no hosted voice and no sample). `recipeId` and `recipeTitle` are null unless the
 * source is `hosted` or `sample`.
 */
export interface AssistantWouldRead {
  source: "hosted" | "sample" | "unavailable" | "none";
  hosted: AssistantHostedVoice | null;
  sampleAssetId: string | null;
  recipeId: string | null;
  recipeTitle: string | null;
  note: string | null;
}

/**
 * The voice a read or voice-over was made in (A55): a hosted voice (provider, id, label) or a clone
 * of a voice sample (the sample's asset id).
 */
export type AssistantReadVoice = { kind: "hosted"; provider: string; id: string; label: string } | { kind: "sample"; assetId: string; standsInFor?: { provider: string; id: string; label: string } };

/**
 * One b-roll or text-card beat of an episode with a line (`AssistantView.voiceOvers`, A55). `reader`
 * reads its voice-over off screen: the beat's speaker (`readerNamed` true), or the project's first
 * character (`readerNamed` false); null with no character. `state` is the `voice` slot's, `stale`
 * when the shown voice-over (the approved one, else the newest) no longer matches its line, its
 * reader, or the reader's voice, with `problem` saying why and the fix; the export refuses the
 * episode while an approved one is stale. `voiceLabel` is the hosted voice's label or "<name>'s
 * cloned voice".
 */
export interface AssistantVoiceOver {
  beatIndex: number;
  reader: AssistantCastRef | null;
  readerNamed: boolean;
  state: "none" | "candidates" | "approved" | "stale";
  assetId: string | null;
  candidateIds: readonly string[];
  voiceLabel: string | null;
  voiceMadeIn: AssistantReadVoice | null;
  problem: string | null;
  candidates: readonly { assetId: string; line: string | null; reader: AssistantCastRef | null; voiceMadeIn: AssistantReadVoice | null; seconds: number | null; matches: boolean; problem: string | null }[];
}

/** One talking beat of an episode as a stage reads it (`AssistantView.beatVoices`, A51). */
export interface AssistantBeatVoice {
  beatIndex: number;
  /** The beat's planned length in seconds, from its script version. */
  plannedSeconds: number;
  /** The approved read's length in seconds (the clip made from it runs as long); null without one. */
  readSeconds: number | null;
  speaker: AssistantCastRef | null;
  voice: AssistantWouldRead;
  /** The read: its state, the approved one, and every read with what it was made for. */
  read: {
    state: "none" | "candidates" | "approved" | "stale";
    assetId: string | null;
    candidateIds: readonly string[];
    problem: string | null;
    voice: AssistantHostedVoice | null;
    /** The voice the shown read was made in (A55): hosted or a cloned sample; null when it cannot be told. */
    voiceMadeIn: AssistantReadVoice | null;
    speaker: AssistantCastRef | null;
    /**
     * The read approved for this beat and then deleted everywhere (A58), while no read is approved
     * now; null otherwise. A clip made from it stands while that read's job still matches the beat.
     * Optional for stages built before A58; the project view always sets it.
     */
    deletedAssetId?: string | null;
    candidates: readonly { assetId: string; line: string | null; speaker: AssistantCastRef | null; voice: AssistantHostedVoice | null; voiceMadeIn: AssistantReadVoice | null; seconds: number | null; matches: boolean; problem: string | null }[];
  };
  /** The clip: its state, the approved one and the read it came from, and every clip with its read. */
  clip: {
    state: "empty" | "open" | "approved";
    assetId: string | null;
    /** Whether the clip was driven by audio (A58: a read, or any audio its job ran on); that audio is its sound. */
    fromRead: boolean;
    readAssetId: string | null;
    readVoice: AssistantHostedVoice | null;
    readSpeaker: AssistantCastRef | null;
    /**
     * Why the approved clip made from a read cannot stand for the beat now (A53): made from a read
     * that is not the beat's approved read, or from one that no longer matches the beat's line,
     * speaker, or voice, or (A58) from audio that is not a read of the beat's line. Null when it can,
     * with no approved clip, and for a clip driven by no audio.
     */
    problem: string | null;
    candidates: readonly { assetId: string; fromRead: boolean; readAssetId: string | null; readMatches: boolean | null; seconds: number | null; problem: string | null }[];
  };
}

/**
 * An episode's length (A51): `plannedSeconds` adds up its script's beats; `madeSeconds` adds up, per
 * beat, the approved clip's length (as the export cuts it), else the approved read's (the clip made
 * from it will run as long), else the planned length. `beats` counts the beats each source decided.
 * `overLimit` is `madeSeconds` past `limitSeconds` (180): the export is not refused for it, it runs
 * as long as its clips.
 */
export interface AssistantEpisodeLength {
  plannedSeconds: number;
  madeSeconds: number;
  limitSeconds: number;
  overLimit: boolean;
  beats: { clip: number; read: number; planned: number };
}

/** A slot of a character's that is locked or approved, waiting on candidates, generating, or empty. */
export interface AssistantCastSlot {
  state: "locked" | "candidates" | "generating" | "none";
  /** The locked or approved asset, or null. */
  assetId: string | null;
  /** Active candidates made for the slot and not chosen, newest first (empty once locked). */
  candidateIds: string[];
}

/** One linked character as a stage sees it (`AssistantView.cast`). */
export interface AssistantCastMember {
  characterId: string;
  name: string;
  archived: boolean;
  /** The bible's outfits, for choosing this project's wardrobe. */
  wardrobeOptions: string[];
  face: AssistantCastSlot;
  body: AssistantCastSlot;
  /** This project's outfit for the character, or null before one is chosen. */
  wardrobe: string | null;
  /** The reference sheet in this project; `no_wardrobe` until a wardrobe is chosen. */
  sheet: { state: "approved" | "candidates" | "generating" | "none" | "no_wardrobe"; assetId: string | null; candidateIds: string[] };
  /**
   * The hosted voice (Fish Audio and its id) and the voice sample, either or both null. `wouldRead`
   * (A51) is the voice a read of the character's line would be made in now and on which recipe, the
   * same judgement as each of the character's beats' `beatVoices[].voice`; set with `beatVoices`.
   */
  voice: { hosted: { provider: string; id: string; label: string } | null; sampleAssetId: string | null; wouldRead?: AssistantWouldRead };
}

/** The next step and what the assistant should do there, plus lines describing the pieces. */
export interface AssistantStage {
  /** One of the content type's step ids. */
  stepId: string;
  guidance: string;
  /** Lines for the project state block. */
  state: string[];
}

/**
 * The assistant for a content type: its system prompt (stable, so it caches) and a pure function
 * from the project to the next step. A content type without one gets the app's built-in assistant.
 */
/**
 * A plugin's guidance for core tools in its content type's terms (A51), for a client with no stage
 * to tell it which content type a project is (the MCP server): each listed tool's description gets
 * `lead` and the text appended, after the tool's own. `tools` names core tools (`generate_clip`);
 * a name the roster does not have is ignored. The in-app assistant is unaffected: it gets its own
 * descriptions per content type.
 */
export interface ToolGuidanceContribution {
  /** The content type the guidance is for (one of the plugin's). */
  contentType: string;
  /** The lead before the guidance, such as "In a Microdrama series:". */
  lead: string;
  /** Guidance by tool name. */
  tools: Readonly<Record<string, string>>;
}

export interface ContentAssistantDefinition {
  contentType: string;
  systemPrompt: string;
  stage(view: AssistantView): AssistantStage;
}
