# Starter workflows

This folder is `packages/recipes/workflows/` in the repository (it was `workflows/` at the root before the repository became an npm workspace).

These are API-format ComfyUI workflows, each with a small sidecar file that tells AI Creator Lab which node inputs to fill. All but one use open weights hosted on Comfy Cloud, and each of those was run there on the date shown. The exception is the Fish Audio transcription workflow: it calls a partner node, a hosted model billed to the Comfy account, so it runs on Comfy Cloud only. Most were built from the official ComfyUI workflow templates (converted to API format against Cloud's node definitions, with prompt enhancers and style LoRAs switched off and the sizes, lengths and seeds exposed as slots).The dates and costs come from `docs/VERIFICATION.md`.

| Workflow | Capability | Needs on Cloud | Verified |
| --- | --- | --- | --- |
| `z-image-turbo-t2i.api.json` | text_to_image | z_image_turbo_bf16, qwen_3_4b, ae.safetensors (all in the Cloud library) | 2026-10-26, 1024x1024, about 2 to 3 credits; 9:16 at 576x1024 through the app on 2026-12-23 (`docs/TASKS.md` B42, an episode's b-roll still), about 3 credits |
| `qwen-image-edit-2511-2ref.api.json` | image_edit (2 references) | qwen_image_edit_2511_bf16, qwen_2.5_vl_7b_fp8_scaled, qwen_image_vae, Qwen-Image-Edit-2511-Lightning-4steps LoRA | 2026-10-26, 768x1344, about 7 credits; on 2026-12-23 through the app (`docs/TASKS.md` B42), two people in one still from their two reference sheets at 768x1344, about 5.5 credits a candidate, and reference sheets at about 6 |
| `qwen-image-edit-2511-1ref.api.json` | image_edit (1 reference: body from a face, refine) | same as the two-reference graph | 2026-10-27, 768x1344, about 6 credits; on 2026-12-23 through the app (`docs/TASKS.md` B42), 4 to 5 credits for a single still from a reference sheet or one text-guided edit |
| `qwen-image-edit-2511-3ref.api.json` | image_edit (3 references: sheet, product, set) | same as the two-reference graph | 2026-10-27, 768x1344, about 6 credits |
| `qwen-image-2512-t2i.api.json` | text_to_image | qwen_image_2512_fp8_e4m3fn, qwen_2.5_vl_7b_fp8_scaled, qwen_image_vae, Qwen-Image-2512-Lightning-4steps LoRA | 2026-10-27, 992x1760, about 3 credits |
| `flux-2-dev-t2i.api.json` | text_to_image | flux2_dev_fp8mixed, mistral_3_small_flux2_bf16, flux2-vae | 2026-10-27, 864x1536, about 12 credits (20 steps) |
| `flux-2-dev-edit-1ref.api.json`, `-2ref`, `-3ref` | image_edit (1 to 3 references, chained ReferenceLatent) | same as FLUX.2 text to image | 2026-10-27 (one and three references), 864x1536, about 16 credits |
| `krea-2-turbo-t2i.api.json` | text_to_image | krea2_turbo_fp8_scaled, qwen3vl_4b_fp8_scaled, qwen_image_vae | 2026-10-27, 768x1344, about 3 credits (8 steps) |
| `krea-2-turbo-style-reference.api.json` | image_edit (1 reference: style, not identity) | Krea 2 Turbo plus the krea2_style_reference LoRA | 2026-10-27, 768x1344, about 4 credits |
| `minimax-h3-t2i.api.json` | text_to_image | minimax_h3_fl2va_pruned_int8_convrot, qwen3vl_32b_minimax_h3_nvfp4_awq, minimax_h3_video_vae_fp16 | 2026-10-27, 768x1344, about 6 credits |
| `wan-2.2-t2v.api.json` | text_to_video | wan2.2_t2v high and low noise 14B fp8, umt5_xxl fp8, wan_2.1_vae, lightx2v 4-step LoRAs | 2026-10-27, 720x1280, 81 frames at 16 fps, about 20 credits |
| `wan-2.2-i2v.api.json` | image_to_video | wan2.2_i2v high and low noise 14B fp8, same encoders, lightx2v i2v 4-step LoRAs | 2026-10-27, 720x1280, 81 frames, about 22 credits |
| `wan-2.2-flf2v.api.json` | first_last_to_video | the i2v experts with the lightx2v LoRAs | 2026-10-27, 720x1280, 81 frames, about 23 credits |
| `minimax-h3-t2v.api.json` | text_to_video (with sound) | minimax_h3_fl2va, qwen3vl_32b_minimax_h3, video and audio VAEs, fl2v turbo 8-step LoRA | 2026-10-27, 736x1312, 124 frames at 24 fps, about 20 credits |
| `minimax-h3-i2v.api.json` | image_to_video (with sound) | same | 2026-10-27, 736x1312, 124 frames, about 21 credits |
| `minimax-h3-flf2v.api.json` | first_last_to_video (with sound) | same | 2026-10-27, 736x1312, 124 frames, about 23 credits |
| `minimax-h3-multiframe.api.json` | references_to_video (3 references, with sound): image1 is the identity and first frame, image2 and image3 are keyframes pinned at `image2Frame` and `image3Frame` (frames at 24 fps) | minimax_h3_ref2va_pruned_int8_convrot, qwen3vl_32b_minimax_h3_nvfp4_awq, minimax_h3_video_vae_int8_convrot, minimax_h3_audio_vae_fp32 (20 steps, no turbo LoRA, the template default) | not yet run; converted by hand from the official multi-frame template, first run in the v0.2 spike (`docs/TASKS.md` B25) |
| `ltx-2.5-i2v.api.json` | image_to_video | ltx-2.5-22b-distilled-transformer-comfy-int8-convrot, gemma4-12b-with-proj-ltx-2.5-bf16, ltx-2.5 video and audio VAEs | 2026-10-26, 576x1024, 121 frames, 24 fps, audio, about 10 credits |
| `wan-2.2-s2v.api.json` | speech_to_video (lip sync) | wan2.2_s2v_14B_fp8_scaled, umt5_xxl, wan_2.1_vae, wav2vec2_large_english_fp16, the lightx2v 4-step LoRA | 2026-10-28, 720x1280, 49 and 65 frames at 16 fps from 2.7 s and 3.6 s takes, about 12 credits |
| `ltx-2.5-a2v.api.json` | speech_to_video (lip sync from a supplied recording) | the same four files as `ltx-2.5-i2v` (transformer, Gemma encoder, video and audio VAEs) and only core nodes (`LoadAudio`, `LTXVAudioVAEEncode`, `SolidMask`, `SetLatentNoiseMask`, `LTXVConcatAVLatent`); 576x1024 only, the length covers the recording (8n+1 at 24 fps, at most 121 frames) | 2026-12-22, through the app (`docs/TASKS.md` B41): a recording from a read at 576x1024, three runs of 121, 73, and 81 frames at 24 fps, about 13 credits in all. 2026-12-23, through the app (`docs/TASKS.md` B42): a Microdrama beat's clip from its read, three in one run (8 credits for a 71-frame clip) and one 7.55 s read in two runs (episode 2's three runs of 61, 61, and 121 frames, 10 credits). The same graph ran on 2026-12-21 in the voice spike (`docs/TASKS.md` B40): clips of 65 and 73 frames for 1.89 to 7.49 credits |
| `chatterbox-turbo-tts.api.json` | text_to_speech (voice clone) | a voice sample longer than 5.0 s (the node returns one silent sample otherwise), the FL_ChatterboxTurboTTS custom node, model downloaded on first run | 2026-10-28, a 13-word line in 4.0 s, FLAC 24 kHz mono, about 4 credits |
| `qwen3-tts-voice-clone.api.json` | text_to_speech (voice clone) | the words spoken in the voice sample in `refText` (x_vector_only is false), the FB_Qwen3TTSVoiceClone custom node, 1.7B model | 2026-10-28, the same line in 4.0 s, about 2 credits |
| `fish-audio-transcribe-2-pro.api.json` | speech_to_text (word timestamps for a recording with cutaways) | the FishAudioSpeechToText partner node (`transcribe-2-pro`), so a Comfy Cloud plan with API access and the Comfy key sent with the run; Comfy Cloud only. The app uploads the recording's sound as mono 44.1 kHz FLAC; node 4 saves the word list (JSON, without punctuation) and node 3 the plain text | 2026-12-20, through `transcribe_take` (`npm run spike:transcribe`, `docs/TASKS.md` B32): 16.99 s of an ad's soundtrack, 35 words with times, all four lines aligned, 0.08 credits (about 0.28 a minute); not yet run on a recording past one minute, a chained recording, speech under music, or a language but English |

Running these needs a Comfy Cloud plan with API access. Without one, use the hosted Router models, which need only credits.

## Open a workflow in ComfyUI or Comfy Cloud

1. Open ComfyUI on your machine, or open Comfy Cloud in your browser.
2. Choose File, then Open, and pick the `.api.json` file from this folder. You can also drag the file onto the canvas.
3. The graph appears with its nodes and settings. On Comfy Cloud the model files above are already in the library. On a local ComfyUI you must have the same model files installed under the same names.

If a node shows a missing model, the name in the file does not match a model in your library. Pick the model you have in that node's dropdown, run it once to check it works, and export again (below).

### LTX 2.5 audio to video

`ltx-2.5-a2v.api.json` makes a talking clip from a still and a speech recording you supply, so the voice is exactly the recording and the lips follow it. It is the LTX 2.5 image-to-video graph with one change: instead of generating sound, it loads the recording (node 30, `LoadAudio`), encodes it with the LTX audio VAE, and freezes it with a zero noise mask, so the model makes only the picture. The recording itself is the clip's sound.

It needs nothing beyond the LTX 2.5 image-to-video files above. To try it in ComfyUI or Comfy Cloud, open the file as described above, pick your still in the `LoadImage` node (22) and your recording in the `LoadAudio` node (30), and set `length` on the `EmptyLTXVLatentVideo` node (8) to cover the recording: seconds times 24, rounded up to the next 8n+1 (65 for a 2.6 s line, 121 for 5 s, the most it makes in one run). Keep the size at 576x1024.

In the app it is the default recipe for the talking recording made from an approved read (a hosted voice on the character, then "1. The read" and "2. The recording" on the Export tab). The read is cut in its pauses into runs of at most 5.04 s; each run is one job of this graph with its own slice of the read as `voice` and the last frame of the run before as `image`, and the runs are joined with hard cuts. The recording's sound is the read, encoded once to AAC, not the clip's own track. Every run sends the same prompt, the one the December 21, 2026 spike sent (`docs/VERIFICATION.md`, 12:41): the start image as the first frame, the person looking into the phone camera and talking naturally with mouth and expression following the voice and small natural head movement, then (when the Ad has a product) the sentence that keeps the product's shape and front toward the camera, then the framing (handheld phone framing with a subtle natural sway, no cuts, natural real-time speed; a 16:9 Video gets a steady eye-level tripod framing and "the camera"). It names no words and no ambient sound, because the sound is the recording. Whether naming the words helps is untried (`docs/TASKS.md` C20).

Status: verified on 2026-12-22 through the app (`docs/VERIFICATION.md`, 13:01), with 9:16 recorded as its verified aspect ratio: a recording from an 11.00 s read in three runs of 121, 73, and 81 frames at 576x1024, each passing on its first try, about 13 credits in all by the balance (about 5.7 for a full run of 121 frames). Its ceiling stays 0.09 USD a run (about 18.9 credits); the spike's runs cost 1.89 to 7.49 credits for 65 to 73 frames. Hard cuts and the read's pauses are what hide the joins; nobody has listened to either recording yet, and lip sync was judged from still frames.

On 2026-12-23 it made a Microdrama beat's clip from its read through the app (`docs/VERIFICATION.md`, 13:01; `docs/TASKS.md` B42), not only an Ad's recording: three clips of 71, 76, and 61 frames in one run each, and a 7.55 s read in two runs (61 and 121 frames) cut in its pause at 2.54 s, with face, jacket, and pose carried across the cut. Each clip is as long as its read within one frame, and its sound is the read. By the balance, 8 credits for the 71-frame clip (about 13.6 for a full run at that rate, still under the ceiling) and 10 for one 61-frame clip and the two runs together. Nobody has listened to these either.

The read itself comes from Fish Audio S3 Pro on Comfy Router (`router-fish-s3-pro`), a hosted model rather than a workflow in this folder, so it has no sidecar. It takes a voice id (Sarah, Adrian, or another Fish voice) and no sample. It was verified on 2026-12-22 through the app: two reads in Sarah of 11.00 and 11.55 s, 0.47 credits each. On 2026-12-23 it read a Microdrama's lines through the app in a second stock voice too (`docs/TASKS.md` B42): five one-line reads, three in Sarah and two in Adrian, 1.85 to 7.55 s, under 1 credit together (live quotes of 0.09 to 0.36 each, 0.84 in all).

## Change a workflow and export it again

1. Edit the graph in ComfyUI: swap a model, change steps, add a LoRA, change the sampler.
2. Run it once in ComfyUI to confirm it produces what you expect.
3. Export it in API format: File, then Export (API). The normal Save and Export formats are not the same thing and will not work here. The API format is a flat list of nodes keyed by id.
4. Save the exported file in this folder, replacing the old `.api.json` or under a new name.
5. Keep the node ids that the sidecar points at, or update the sidecar to match (next section). If you added or removed nodes, ComfyUI may have renumbered them.

## The sidecar format

For every workflow `name.api.json` there is a `name.slots.json` next to it. The sidecar says what the workflow does and where the app should put each value. Here is the real sidecar for the text-to-image workflow, `z-image-turbo-t2i.slots.json`:

```json
{
  "workflow": "z-image-turbo-t2i.api.json",
  "capability": "text_to_image",
  "openWeights": true,
  "outputNode": "9",
  "slots": {
    "prompt": { "node": "4", "input": "text" },
    "width": { "node": "6", "input": "width" },
    "height": { "node": "6", "input": "height" },
    "seed": { "node": "8", "input": "seed" }
  },
  "limits": {
    "sizes": [[1024, 1024], [1024, 576], [576, 1024], [896, 1152], [1152, 896], [896, 1120], [1120, 896]],
    "multipleOf": 32
  },
  "notes": "Z-Image Turbo, 8 steps, CFG 1. Model files verified present on Comfy Cloud 2026-10-26."
}
```

What each field means:

- `workflow`: the API-format file this sidecar belongs to.
- `capability`: what the workflow can do for a step. The starter set uses `text_to_image`, `image_edit`, `image_to_video`, `first_last_to_video`, `text_to_video`, `references_to_video`, `speech_to_video`, `text_to_speech`, and `speech_to_text`.
- `openWeights`: true when the models are open weights.
- `outputNode`: the id of the node whose output is the finished image or video. For `speech_to_text` it is the `SaveText` node with the word list: a JSON array of `{ "text", "start", "end" }` in seconds, one entry per word (Fish's shape), or an object with `words` (or Whisper's `segments`) that the transcript parser reads. A list with no words, or with sentence-long entries instead of words, fails the run without a retry.
- `textNode` (optional, `speech_to_text`): the `SaveText` node with the plain text, kept as the transcript's text because it has punctuation that the word list lacks.
- `partnerNodes` (optional): the partner node classes in the graph, such as `FishAudioSpeechToText`. Such a workflow runs on Comfy Cloud only, with the Comfy key sent with the submission; on a self-hosted ComfyUI it would bill the Comfy account signed in there, so the app never places it on one, probed or not, and never sends the key anywhere but Comfy Cloud.
- `slots`: the values the app fills in. Each slot names a node id and an input name on that node. Common slots are `prompt`, `width`, `height`, `seed`, and for edits and video the input images (`image`, `image1`, `image2`). Image slots carry `"kind": "image"`; a voice sample for a text-to-speech workflow is a slot with `"kind": "audio"` on a `LoadAudio` node (the voice-clone sidecars call it `voice`, and Qwen3-TTS also takes `refText`, the words in the sample). A transcription workflow has one audio slot for the recording (`recording` in the Fish sidecar) and a `prompt` slot only if its node takes a vocabulary. A slot can also be a list when one value must be written to several nodes; the video workflow does this for `length`, which sets the frame count in two places. Video also has `imageStrength`.
- `limits`: the sizes the workflow is known to handle, and rules such as `multipleOf`. The edit workflow also records `maxReferences` and the video workflow a frame count rule (8n+1) and the frame rate. `"cover": true` in `limits.length` (LTX 2.5 audio to video and Wan 2.2 S2V) rounds the frame count up so it covers the requested length instead of to the nearest, and refuses a length past `max` instead of cutting it. The sizes are also the aspect ratios the workflow offers: each size counts as the named ratio (9:16, 16:9, 1:1, 4:5, 3:4, 4:3, 2:3, 3:2, 21:9) it is within 2 percent of, and a step that asks for a ratio with no matching size is refused before anything runs. 768x1344 counts as 9:16; 480x832 is 2.6 percent off and counts as none. To offer a ratio, add a size of that ratio.
- `verifiedAspectRatios` (optional): the ratios a real run of this workflow has passed at, for example `["9:16"]`. Other offered ratios show as not verified yet. The starter set records these in `packages/recipes/src/defaults.ts` from `docs/VERIFICATION.md`.
- `notes`: free text shown with the recipe.

### The rule: node ids must match

Every `node` and `input` in the sidecar must exist in the `.api.json` file, and `outputNode` must be a real node id. When the app loads the catalog it checks each sidecar against its graph, and a sidecar that does not match is skipped with a problem message instead of being offered as a recipe. After any re-export, open the `.api.json`, find the node ids for your prompt, size, seed, input images, and output, and make the sidecar agree.

## Add your own workflow

1. Build or adapt a workflow in ComfyUI and run it once.
2. Export it with Export (API) and save it here as `my-workflow.api.json`.
3. Copy one of the existing `.slots.json` files to `my-workflow.slots.json`, set `workflow` and `capability`, and fill `slots` with the node ids from your file. Set `outputNode`.
4. Restart the app. Workflows that are not part of the starter set load as unverified, and they show that label until you have run them yourself.
5. In Settings, choose it as the default recipe for its capability, or pick it by hand on a proposal.

Test a new workflow with a single candidate first. Cloud bills by GPU time, so an unfamiliar workflow can cost more than you expect.

## Verification

All three starter workflows ran successfully on Comfy Cloud on 2026-10-26 with the model files listed above, and then ran again inside the full three-beat ad on the same day. Nothing in this folder has been verified on a local ComfyUI or a Comfy API deployment yet.

To run them on your own ComfyUI, add it under Settings, Backends. The app reads its `object_info` and shows, per workflow, the node classes and model files it is missing (for example, a ComfyUI without the LTX nodes lists `LTXVConditioning`, `LTXVPreprocess` and the others for both LTX workflows). Install what is listed, press Check, and the workflow shows as Compatible. The first finished run on that backend marks it Verified there. The model file names must match exactly, so the Cloud names above are the ones to install. Until then, those workflows run on Comfy Cloud, and each proposal says so.

## Not on Cloud yet

Qwen-Image 2.1 (text to image and edit) has native nodes on Comfy Cloud but its weights were not in the Cloud library on October 27, 2026, so no workflow ships for it.

## Lengths and long recordings

A video workflow's one-run length is its known-good frame count (the sidecar's `limits.length.default`, or `max` when it declares one) at its frame rate: about 5 s for LTX 2.5 (121 frames), MiniMax H3 (124) and Wan 2.2 (81 at 16 fps), 4.8 s for Wan 2.2 S2V (77 at 16 fps, a declared limit). LTX 2.5 audio to video makes at most 5.04 s (121 frames) and has no half second of slack: its frames must cover the recording it follows, so a longer recording is chained, each segment following its own slice of the recording. Wan 2.2 S2V covers its recording the same way (`docs/TASKS.md` B43), so past 77 frames it chains too. A longer clip on an image-to-video or speech-to-video workflow is made as a chained recording of segments of that length; a first-and-last-frame workflow keeps one run up to 15 s, as before. A recipe can declare its length in the catalog (`length` in `WORKFLOW_META`: `nativeMaxSeconds`, the mechanism, and `longer: "workflow"` for a community workflow that makes a whole long recording in one graph, which then runs as one job on Comfy Cloud or a self-hosted ComfyUI). `minimax-h3-multiframe` is declared at 8 s, the length the v0.2 spike runs, until a real run measures how long it holds identity and speech. No LTX extend workflow ships yet (`ltx_extension` is a named mechanism with no recipe), so long LTX clips are chained.
