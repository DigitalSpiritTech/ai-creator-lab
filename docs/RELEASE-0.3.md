# AI Creator Lab 0.3 (draft release notes)

Draft for the maintainer. Not tagged: `v0.3.0` is tagged on `main` by the maintainer after the release merge (CONTRIBUTING.md, Releases). Tagging, the merge to `main`, and the announcement are the maintainer's steps. This page covers items 11, 12, and 13. The 0.2 draft ([RELEASE-0.2.md](RELEASE-0.2.md)) listed items 11 and 12 as pending, and both have since merged; the maintainer decides whether they ship under 0.2 or 0.3, and the matching paragraphs move with them.

## Highlights

- Longer clips: a talking clip longer than one model run is made as a chained recording of segments, stitched with a seam check, priced as a whole, and held against the monthly budget before the first segment starts.
- Recording with cutaways: one continuous talking recording with the b-roll cut over it, from a transcript and an editable edit list. Re-exporting after an edit generates nothing.
- Video Studio: a horizontal 16:9 Video of up to about ten minutes (64 beats, 600 seconds), with chapters and a 1920 x 1080 export.
- Shorts: vertical 9:16 pieces cut from a Video in the same project, by reframe, upscale, or regenerate.
- Aspect ratio is something a recipe declares, and the app says when a ratio is offered but not verified yet.

## What changed

### Chain step and long recordings (item 11, F4)

Length is a capability of the model. LTX 2.5, MiniMax H3, and Wan 2.2 make about five seconds in one run, Kling 3.0 Omni up to 15, Wan 2.2 S2V up to 4.8. Each recipe resolves one length strategy: native (one run), a whole-recording workflow where the backend runs custom graphs, chained, or unsupported with the reason. A chained recording is segments of about five seconds, each started from the last moment of the one before, the line shared out across them, stitched with a short crossfade. When the beat has an approved voice recording, that recording is the whole clip's sound. Each seam is checked for black frames, a frozen or jumping picture, and a gap or click in the audio, and the finding leads the clip's prompt record. The proposal card prices the whole recording; the rest of the money stays reserved while it runs, and a recording that cannot go on pauses, keeps what it made, and releases what it held. Each segment is its own durable job, so a restart carries on. `generate_clip` takes a length up to 60 seconds. Offline acceptance in `tests/chain-take.test.ts`, `tests/chain-stitch.test.ts`, and `tests/chain-plan.test.ts`; the acceptance smoke makes a 10 s chained recording. Chained recordings on H3, LTX, and Kling have not had their first real runs logged yet. LTX's own extend mode is not wired in, so a long LTX clip is always chained. The proposal card has no Cancel button or segment counter yet (the server side is in place). Migration 9.

### Recording with cutaways (item 12, F5)

A second assembly strategy on the Export tab, beside the per-beat export. The Ad gains a recording slot (one continuous talking clip of the whole script, up to 60 seconds, chained when longer than one run), an edit decision list (a versioned document: windows for the b-roll and captions, in seconds on the recording), and a transcript (`speech_to_text`: each word with its time). The export keeps the recording's sound untouched, replaces the picture in each window with that beat's approved clip, and burns the captions in at their times. Three new roster tools: `generate_take`, `transcribe_take`, and `save_edl` (user-facing text says "recording"). Re-export after an edit regenerates nothing. Both transcription recipes (Whisper on Comfy Router and on Comfy Cloud) are planned and not runnable: neither has a verified request body or node, so transcription runs only on the mock recipe until a real one is written and logged in docs/VERIFICATION.md. Migration 10. Offline acceptance in `tests/assembly-cutaways.test.ts`, `tests/domain-edl.test.ts`, and `tests/tools-cutaways.test.ts`, and the smoke.

### Video Studio and Shorts (item 13, F14)

- The Video Studio App (`packages/content-video`) makes a Video: 16:9, 1920 x 1080, up to 64 beats and 600 seconds. The Ad keeps its eight beats. Beats gain an optional section title (a chapter), and intro, point, and outro as purposes. With three or more chapters of at least 10 seconds each, the export record keeps YouTube chapter lines; otherwise none. The assistant works outline first, then the beats a chapter at a time.
- Long exports render in groups of eight beats with the existing filter graph, then the groups are joined with stream copy. The 9:16 filter graph is unchanged, byte for byte, and the render timeout is the longer of 600 seconds and four times the length.
- A Short is a second content piece in the same project as its Video, marked with the Video, the script version, the beats, and each beat's path. It is vertical, up to 12 beats and 60 seconds. Two new roster tools, `derive_short` and `set_reframe` (39 roster tools in all); neither spends.
  - Reframe: the Video's approved clip is cropped to 9:16 at export, centered on the subject found in the approved still. Free; softer than the original (a 9:16 crop of an LTX clip is 324 x 576, enlarged about 3.3 times).
  - Upscale: the clip is cropped locally, then enlarged to 1080 x 1920 by a `video_upscale` recipe (a new capability; one video input). Credits. Pruna P-Video Upscale on Comfy Router is runnable but unverified (listed only when its Router model is switched on in Settings, ranked after verified recipes, settled at its ceiling of 0.65 USD per 15 s because the queued route reports no cost); the other six upscalers stay planned. The crop always waits in the clip slot and can be approved as it is, or sent with "Upscale this crop". The Router executor now takes one video input (uploaded to Comfy storage first) and supports the queued `/requests` route, with durable polling and a resend that cannot double-spend. `npm run spike:upscale` is the B29 verification run: it checks everything offline unless `PAID=1` is set.
  - Regenerate: a new vertical still is composed from the Video's approved still (a 16:9 to 9:16 recompose), then a new clip. Credits.
- Aspect ratio is a recipe capability. Each recipe declares the ratios it can make (`limits.aspectRatios`, or the sizes in its sidecar) and `verifiedAspectRatios`, the ratios a real run in docs/VERIFICATION.md passed at. A default skips a recipe that cannot make the ratio, an explicit choice of one is refused by name, and the proposal card and `recipe_options` mark a supported ratio that is not verified ("not verified yet") and never hide it. Prompts are format-aware: a 16:9 still or clip is asked for in horizontal framing, with the same candid creator look.
- The Shorts tab picks the Video, the beats, and a path for each beat, with a focus slider on each reframed beat after creation; the Shots tab groups a long piece by chapter; the Script tab shows the total against 600 s and 64 beats; and the Export tab shows the format, plays 16:9 in a 16:9 frame, and has a Copy chapters button. The chat's empty-state hint follows the content type (the Ad's is unchanged; Video and Social Post have their own).
- No migration: pieces saved before this release parse unchanged as vertical Ads.
- Offline acceptance in `tests/domain-video.test.ts`, `tests/tools-shorts.test.ts`, `tests/assembly-format.test.ts`, `tests/catalog-aspect.test.ts`, `tests/catalog-upscale.test.ts`, `tests/prompts-format.test.ts`, and the Video Studio evals; the acceptance smoke makes a Video and a Short with the mock executor and checks both files with ffprobe.

## Known limits

- A21, long-form recording with cutaways. A recording with cutaways covers at most 60 seconds and 8 beats. A longer Video, or a Short over those limits, is refused with a message that names the per-beat (component) export. Lifting the limits is task A21.
- B29, the 16:9 and upscale verification runs, are pending (they spend credits and are the maintainer's). The Video's 16:9 stills and clips are supported by the starter recipes' declared sizes and tested offline on the mock, but not verified on a real run, with one exception: the October 26, 2026 reference sheet was made at 16:9 with Qwen Image Edit 2511 (two references). Still to run and log: one 16:9 still on the default still recipe, one 16:9 LTX clip from it, and one 9:16 recompose of that still. Until then `verifiedAspectRatios` does not list 16:9 for them. The upscale run is `PAID=1 npm run spike:upscale`.
- Pruna upscale unverified; B29 pending. The upscale run (`PAID=1 npm run spike:upscale`) has not been made, so `router-pruna-p-video-upscale` stays `verified: null`. Its clip is uploaded through a Comfy storage route that is not in the public Router docs (it follows what ComfyUI's own upload helper calls), so that upload is the first thing to check if the paid run fails. The other six upscalers (three on Router, three on Comfy Cloud, two of those open weights) are planned; the Cloud ones also need a video slot kind on a LoadVideo node in the sidecar format.
- Chained recordings on real models, transcription on a real model, and chained recordings priced at the catalog's ceilings are all assumed until their real runs are logged.
- Reframe on a small source looks soft; the Shorts tab warns above a 1.5 times stretch.
- `npm run build` may stop on its first run with a security advisory from Next.js 16.4.2 and pass when run again. The upgrade is the maintainer's decision.

## Upgrading from 0.2

Run `npm ci`. The database migrates on start (schema 10: the chains table from item 11, and a wider document kind check for the edit list from item 12); no data folder changes are needed. Saved Ads, scripts, exports, and settings read as before.

## Not in this release

Tagging, the merge to `main`, publishing to npm, the paid verification runs (B29, item 11's real runs, a real transcription run), and the announcement posts are the maintainer's steps.
