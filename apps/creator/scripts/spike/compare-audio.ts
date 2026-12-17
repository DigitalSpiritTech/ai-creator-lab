/**
 * Request bodies and graphs for the voice comparison (`./compare`): Router text to speech on Fish
 * Audio S3 Pro and ElevenLabs v4, and API-format Comfy Cloud graphs for the two transcription
 * partner nodes. Pure; the runner sends them. Nothing here creates a voice.
 *
 * Node inputs follow the ComfyUI partner node sources (`comfy_api_nodes/nodes_fishaudio.py` and
 * `nodes_elevenlabs.py`): a DynamicCombo's choice is `model` and its options are `model.<input>`
 * (`comfy_api/latest/_io.py`).
 * `SaveText` takes `text`, `filename_prefix`, and `format` (docs.comfy.org).
 * @packageDocumentation
 */
import { ROUTER_TTS_MODELS, type VoiceChoice, type VoiceProvider } from "./compare-plan";

export type ApiGraph = Record<string, { class_type: string; inputs: Record<string, unknown> }>;

/** The Router body for one read of `text` in a preset voice. */
export function ttsBody(voice: VoiceChoice, text: string): { model: string; body: Record<string, unknown> } {
  if (voice.provider === "fish") {
    return {
      model: ROUTER_TTS_MODELS.fish,
      body: { text, reference_id: voice.voiceId, format: "mp3", mp3_bitrate: 192, normalize: true, latency: "normal", temperature: 0.7, top_p: 0.7, prosody: { speed: 1, volume: 0 } },
    };
  }
  // eleven_v4 on Router is ElevenLabs' text-to-dialogue route: one input is a single-voice read.
  return {
    model: ROUTER_TTS_MODELS.elevenlabs,
    body: { inputs: [{ text, voice_id: voice.voiceId }], apply_text_normalization: "auto", language_code: "en", seed: 1, settings: { stability: 0.5 } },
  };
}

/** The node the runner binds the recording to (`LoadAudio.audio`), and the nodes it reads. */
export const LOAD_NODE = "1";
export const STT_TEXT_NODE = "3";
export const STT_WORDS_NODE = "4";

/** Transcription of one recording with word times, saving the text and the raw word list. */
export function sttGraph(provider: VoiceProvider, prefix: string): ApiGraph {
  const node =
    provider === "fish"
      ? { class_type: "FishAudioSpeechToText", inputs: { audio: [LOAD_NODE, 0], language: "en", precise_timestamps: true, model: "transcribe-2-pro" } }
      : {
          class_type: "ElevenLabsSpeechToText",
          inputs: {
            audio: [LOAD_NODE, 0],
            model: "scribe_v2",
            "model.tag_audio_events": false,
            "model.diarize": false,
            "model.diarization_threshold": 0.22,
            "model.temperature": 0,
            "model.timestamps_granularity": "word",
            language_code: "en",
            num_speakers: 0,
            seed: 1,
          },
        };
  return {
    [LOAD_NODE]: { class_type: "LoadAudio", inputs: { audio: "recording.flac" } },
    "2": node,
    [STT_TEXT_NODE]: { class_type: "SaveText", inputs: { text: ["2", 0], filename_prefix: `text/${prefix}`, format: "txt" } },
    // Output 2 is the word list: `segments_json` on Fish Audio, `words_json` on ElevenLabs.
    [STT_WORDS_NODE]: { class_type: "SaveText", inputs: { text: ["2", 2], filename_prefix: `text/${prefix}`, format: "json" } },
  };
}

/**
 * The inputs each node class needs and the outputs it has, from the node sources. Used to check a
 * graph for self-consistency offline; Cloud's own validation (before billing) is the real check.
 */
export const NODE_SHAPES: Record<string, { required: string[]; outputs: number }> = {
  LoadAudio: { required: ["audio"], outputs: 1 },
  SaveText: { required: ["text", "filename_prefix", "format"], outputs: 0 },
  FishAudioSpeechToText: { required: ["audio", "language", "precise_timestamps", "model"], outputs: 3 },
  ElevenLabsSpeechToText: {
    required: ["audio", "model", "model.tag_audio_events", "model.diarize", "model.diarization_threshold", "model.temperature", "model.timestamps_granularity", "language_code", "num_speakers", "seed"],
    outputs: 3,
  },
};

/** What is wrong with a graph by `NODE_SHAPES`: unknown classes, missing inputs, broken links. */
export function graphProblems(graph: ApiGraph): string[] {
  const problems: string[] = [];
  for (const [id, node] of Object.entries(graph)) {
    const shape = NODE_SHAPES[node.class_type];
    if (!shape) {
      problems.push(`node ${id}: unknown class ${node.class_type}`);
      continue;
    }
    for (const name of shape.required) if (!(name in node.inputs)) problems.push(`node ${id} (${node.class_type}): missing ${name}`);
    for (const [name, value] of Object.entries(node.inputs)) {
      if (!Array.isArray(value)) continue;
      const [from, slot] = value as [unknown, unknown];
      const source = typeof from === "string" ? graph[from] : undefined;
      if (!source) problems.push(`node ${id}.${name}: links to missing node ${String(from)}`);
      else if (typeof slot !== "number" || slot < 0 || slot >= (NODE_SHAPES[source.class_type]?.outputs ?? 0)) problems.push(`node ${id}.${name}: ${source.class_type} has no output ${String(slot)}`);
    }
  }
  return problems;
}
