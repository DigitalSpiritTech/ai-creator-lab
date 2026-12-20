/**
 * Reads what a transcription workflow saved into this app's transcript shape. A transcription
 * partner node saves two text outputs through SaveText: the plain text (punctuation included) and a
 * word list with times. Fish Audio's `segments_json` with `precise_timestamps` on is a bare JSON
 * array of `{ text, start, end }`, one entry per word, in seconds, with no punctuation; `parseTranscript`
 * does not take a bare array, so it is wrapped here with the text beside it. A word list that is
 * already an object (this app's transcript, or a Whisper shape) goes to `parseTranscript` as it is.
 *
 * Every refusal is a non-retryable failure with words a person can act on: a result without word
 * timestamps, or with no words at all, would make an edit decision list of guesses.
 * @packageDocumentation
 */
import { z } from "zod";
import { type Transcript, parseTranscript } from "@creator-lab/core/domain/transcript";
import { ExecutorFailure, jobError } from "./jobs";

/** The provider code on a transcription result that cannot be used. */
export const UNUSABLE_TRANSCRIPT_CODE = "unusable_transcript";

/** Largest word list or text output read into memory (a 10 minute recording is well under it). */
export const MAX_TRANSCRIPT_OUTPUT_BYTES = 4 * 1024 * 1024;

const WordEntrySchema = z
  .object({
    text: z.string().optional(),
    word: z.string().optional(),
    start: z.number().finite(),
    end: z.number().finite(),
    /** ElevenLabs-style lists interleave `spacing` and `audio_event` entries with the words. */
    type: z.string().optional(),
  })
  .passthrough();

function unusable(message: string): ExecutorFailure {
  return new ExecutorFailure(jobError("provider", message, false, UNUSABLE_TRANSCRIPT_CODE));
}

/** The text of a word entry, trimmed. */
function entryText(entry: z.infer<typeof WordEntrySchema>): string {
  return (entry.text ?? entry.word ?? "").trim();
}

/**
 * A transcript from a transcription workflow's two outputs: `wordsJson` (the word list) and `text`
 * (the plain text, when the workflow saved it). `durationSeconds` is the recording's own length,
 * when it could be read; without it the last word's end stands in.
 * Throws an `ExecutorFailure` (non-retryable) when the result has no word timestamps or no words.
 */
export function transcriptFromWorkflow(wordsJson: string, text: string | undefined, durationSeconds: number | undefined): Transcript {
  let parsed: unknown;
  try {
    parsed = JSON.parse(wordsJson);
  } catch {
    throw unusable("The transcription's word list is not JSON, so the words have no times. Transcribe the recording again.");
  }
  const plain = text?.trim() ?? "";
  let raw: unknown = parsed;
  if (Array.isArray(parsed)) {
    if (parsed.length === 0) {
      if (plain) throw unusable("The transcription returned text but no word timestamps, so the beats cannot be placed on the recording.");
      throw unusable("The transcription found no words in the recording. Check that it has speech, then transcribe it again.");
    }
    const entries = z.array(WordEntrySchema).safeParse(parsed);
    if (!entries.success) throw unusable("The transcription's word list has no word timestamps (an entry without a start or an end time).");
    const words = entries.data.filter((entry) => (entry.type ?? "word") === "word" && entryText(entry).length > 0);
    // With precise timestamps off, Fish returns one entry per sentence: times, but not per word.
    if (words.some((entry) => /\s/.test(entryText(entry)))) {
      throw unusable("The transcription returned sentence timestamps, not word timestamps, so the beats cannot be placed word by word.");
    }
    // The container's length can be a few milliseconds shorter than the decoded audio Fish heard
    // (AAC priming), so times are held inside the recording; words are put in time order.
    const inside = (seconds: number) => Math.min(Math.max(0, seconds), durationSeconds ?? Number.POSITIVE_INFINITY);
    raw = {
      ...(plain ? { text: plain } : {}),
      words: words
        .map((entry) => ({ text: entryText(entry), start: inside(entry.start), end: inside(Math.max(entry.start, entry.end)) }))
        .sort((a, b) => a.start - b.start),
    };
  }
  try {
    return parseTranscript(raw, durationSeconds);
  } catch (cause) {
    // The parser's words are meant for a person ("found no words in the recording"); keep them.
    throw unusable(cause instanceof Error ? cause.message.slice(0, 900) : "The transcription result could not be read.");
  }
}
