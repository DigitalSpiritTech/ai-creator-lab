# Driving the studio from Claude Code (MCP)

The studio ships an MCP server over the same tools the in-app assistant uses, so Claude Code (or Claude Desktop, or any MCP client) can make an ad with you from a terminal. This page has the setup, the two permission flags, and a sample Quick Ad session. The README's "MCP server" section has the same setup in brief.

## Setup

The server is a stdio process started from the clone: `npm run --silent mcp` (the `--silent` matters: npm's banner on stdout would break the protocol). It opens the same data folder as the app (`STUDIO_DATA_DIR`, default `.data` in the clone), so projects you make over MCP show up in the app and the other way round. Keys come from `.env.local` (loaded when present) or from the `secrets.json` Settings writes in the data folder. The app does not need to be running.

The repository does not ship a `.mcp.json`. To add the server for your clone only, create `.mcp.json` in the clone's root (Claude Code reads it when you start `claude` there, and asks you to approve the server the first time). This one allows spending; leave out the `env` block for a server that can only propose:

```json
{
  "mcpServers": {
    "ai-creator-lab": {
      "command": "npm",
      "args": ["run", "--silent", "mcp"],
      "env": {
        "MCP_ALLOW_SPEND": "1"
      }
    }
  }
}
```

Or add it from the command line, in the clone:

```sh
claude mcp add ai-creator-lab -e MCP_ALLOW_SPEND=1 -- npm run --silent mcp
```

Leave out `MCP_ALLOW_SPEND` to start with a server that can only propose (below). Claude Desktop does not start in the clone, so give it the folder: `"args": ["--prefix", "/path/to/ai-creator-lab", "run", "--silent", "mcp"]` and `"env": { "STUDIO_DATA_DIR": "/path/to/ai-creator-lab/.data" }`.

## The two flags

An MCP client has no proposal card to click, so the two actions that cannot be undone are off unless the person starting the server turns them on.

| Flag | Off (default) | On (`=1`) |
| --- | --- | --- |
| `MCP_ALLOW_SPEND` | `approve_and_generate` is not offered and not callable. Generation tools (`compose_still`, `generate_clip`, `propose_candidates`, `generate_take`, `transcribe_take`, `start_quick_ad`'s next steps) still return proposals with the recipe, prompt, and estimated cost; you run them from the app, where each waits for your click. | `approve_and_generate` is offered. It is the spending gate: the client should call it only after you have read a proposal and said yes. It is held to the same monthly budget as the app, capped by `GENERATION_ALLOWANCE_USD` (zero blocks every paid run). It cannot add to a month; only a click in the app does that. Submitting the same proposal twice never runs it twice. |
| `MCP_ALLOW_DELETE` | `delete_asset_everywhere` is not offered. `archive_asset` (restorable from the Archive page) is. | `delete_asset_everywhere` is offered: it removes a file for good and breaks every reference to it. Keep it off unless you are cleaning up on purpose. |

The other tools are always offered: every roster tool (40 core tools, including `start_quick_ad`, the recording-with-cutaways tools `generate_take`, `transcribe_take`, and `save_edl`, the Shorts tools `derive_short` and `set_reframe`, and `set_character_voice`, which sets or clears a Library character's hosted voice and spends nothing; with a hosted voice, `generate_voice_over` with `read: true` and `approve` with `kind: "read"` make and approve the Ad's read, and `generate_take` then follows it) and the installed plugins' tools, under their own names (`social_post_save_copy`, `social_post_propose_still`, and `social_post_export` for Social Post; `microdrama_save_series`, `microdrama_add_episode`, and `microdrama_link_script` for Microdrama). Two resources let the client look at the work: `project://{id}/state` (the whole project as JSON) and `asset://{id}` (a candidate's file).

## Sample session: a Quick Ad

With `MCP_ALLOW_SPEND=1`, from the clone. What you type is quoted; the tool calls are what Claude Code runs. The ids are shortened here.

> "Make a Quick Ad in a new project called Ridgeline quick: Ridgeline 32 oz insulated bottle, keeps drinks cold 24 hours, for commuters who leave a drink in the car, on TikTok."

There is no project-creation tool over MCP; projects are made in the app (Projects, Quick Ad) or with `POST /api/projects` on a running app. So first create the project in the app and give Claude its id from the address bar, or ask it to use an existing one: the server lists every project as a `project://{id}/state` resource (the MCP resources list, which Claude Code can read), and reading one returns that project's state.

1. `start_quick_ad` with `projectId` and the two lines as `brief.productSummary` and `brief.audience`. It saves the brief, a one-beat four-second talking script (the spoken line and caption from the first line), and the Ad in quick mode, and returns `contentId` and the plan: a frame (`text_to_image` with nothing in the Library, `image_edit` with a linked character or product photo) and an `image_to_video` clip, one candidate each. Nothing has spent.
2. `compose_still` with `contentId` and `beatIndex: 1`. It returns a proposal: recipe (with a Comfy key, GPT Image 2.6 Sunburst on Comfy Router unless you chose another), prompt, one candidate, estimate. The estimate is what will be reserved, not the likely cost: about 0.03 USD from text (the top of a live range), or 0.40 for a composed frame or a Refine, which have no live price and cost about 0.04 when measured with two references. If you chose a Nano Banana model, the estimate's `usd` is Router's worst case (the range top), which the operator ceiling holds until the run reports its cost, and its `note` names the lower expected reservation your monthly budget counts ("Expected reservation $0.26 against your budget"); a refusal on the ceiling says it was the worst case. Claude shows it to you and stops.

   > "Go ahead."

3. `approve_and_generate` with that proposal and `wait: true`, plus `confirmUnquoted: true` when the estimate has no live price (`kind: "unquoted"`) and you agreed to the amount it reserves. The frame is made and lands on the beat. Claude can read it as `asset://{id}`; you can look at it in the app's Quick Ad tab.

   > "Approve that frame."

4. `approve` with `kind: "still"`, `contentId`, `beatIndex: 1`, and the asset id. Approval 1 of 3.
5. `generate_clip` with `contentId` and `beatIndex: 1`: a proposal for one four-second clip with the line spoken (Kling 3.0 Omni by default with a key: 0.56 USD at Router's live price, or 0.64 reserved when Router cannot price it, which makes the composed path 1.04 USD). After your yes, `approve_and_generate` as in step 3, then after you have watched it, `approve` with `kind: "clip"`. Approval 2 of 3.

   > "Export it."

6. `assemble_ad` with `contentId` (captions on by default). Approval 3 of 3. It returns the export record and the MP4 asset, 1080 x 1920 with the caption burned in; it is on the Assets page and in the Quick Ad tab.

Without `MCP_ALLOW_SPEND`, steps 3 and 5 are yours in the app: the proposals Claude made are not submitted, so open the project, press Compose the frame or Make the clip in the Quick Ad tab, and approve the card. Everything else in the session is the same.

The offline test `tests/mcp-server.test.ts` runs this exact sequence against the mock executor.

## Sample session: a Short from a Video

`derive_short` and `set_reframe` never spend, so they work with or without `MCP_ALLOW_SPEND`. They need a Video that already has approved stills and clips (made in a Video Studio project, in the app or over MCP). A proposal that follows, such as an upscale or a regenerated frame, needs the spend flag to run, as any proposal does. The ids are shortened here.

> "In the carry-on project, make a Short called Zip test from the Video: beat 1 reframed, beat 4 upscaled, and beat 9 regenerated."

1. `get_project_state` with `projectId`. Its `summaries` list each piece's type, format, beat count, and length; the Video's `contentId` is there.
2. `derive_short` with `projectId`, `sourceContentId`, `title: "Zip test"`, and `picks`:

   ```json
   [
     { "beatIndex": 1, "path": "reframe" },
     { "beatIndex": 4, "path": "upscale" },
     { "beatIndex": 9, "path": "regenerate" }
   ]
   ```

   It saves the Short (vertical, up to 12 beats and 60 s) and its own script, and returns the pick list. For the reframe and the upscale, the crop's `focusX` is found from the subject in the approved still (`fellBack` names any beat where it could not be found, and the crop is centered there). The upscale pick has its local 9:16 crop in `cropAssetId`. Nothing has been generated.
3. The result's `upscale` says whether an upscaler can run. The only runnable one is Pruna P-Video Upscale on Comfy Router, which needs a Comfy key. With one set, `upscaleProposals` holds its proposal (priced at its ceiling of 0.54 USD per 15 s) and you can run it with `approve_and_generate` after reading it. Without it, `available` is false and `upscaleProposals` is empty. Either way the crop waits in the beat's clip slot, and Claude can approve it as it is (`approve` with `kind: "clip"` and the crop's asset id), which comes to the same as a reframe.
4. `set_reframe` with `contentId` (the Short), `beatIndex`, and `focusX` from 0 (the clip's left edge) to 1 (its right edge) moves the crop on a reframed beat. It is refused on a beat that does not play the Video's clip as it is.
5. The regenerate beat starts empty. `compose_still` with the Short's `contentId` and `beatIndex: 3` returns a proposal for a vertical recomposition of the Video's approved still (the Video's still is image 1). After your yes and `approve_and_generate`, `approve` the still, then `generate_clip` the same way.
6. `assemble_ad` with the Short's `contentId` exports it at 1080 x 1920, with each reframed beat cropped at its focus.

The offline test `tests/tools-shorts.test.ts` runs `derive_short` against the mock executor, and the acceptance smoke makes a Video and a Short end to end.

## Sample session: one voice for a recording

This is the order the studio's assistant follows. It needs a Library character linked to an Ad whose stills are approved, and a Comfy key. It was first run through the app on a real account on December 22, 2026 (docs/VERIFICATION.md), and the two recipes it uses, Fish Audio S3 Pro and LTX 2.5 audio to video, are verified since that run. Choosing the voice spends nothing; the read and the recording are proposals, and run only after your yes and `approve_and_generate` (so with `MCP_ALLOW_SPEND=1`; without it you run them in the app). The ids are shortened here.

1. `set_character_voice` with `characterId` and `voice: { "provider": "fishaudio", "id": "...", "label": "Sarah" }`. Use a voice id you were given (the app's character page offers Sarah and Adrian); `voice: null` clears it. It does not change the voice sample.
2. `generate_voice_over` with `projectId`, `contentId`, and `read: true` (no `beatIndex`). It returns a proposal for the read: every line of the Ad, in beat order, as one recording in that voice, each line its own paragraph, with no voice sample and no model style (the card says "Sent as written"). Read it to the person, then `approve_and_generate` after their yes.
3. `approve` with `kind: "read"`, `contentId`, and the read's `assetId`, after they have listened. A changed line withdraws the approval, and `generate_take` refuses a read whose lines no longer match the script, naming the beats.
4. `generate_take` with `contentId`. With a read approved it returns a proposal for a recording that follows it: LTX 2.5 audio to video, cut in the read's pauses into runs of at most 5.04 s, joined with hard cuts, priced as a whole. Naming an image to video model with `recipeId` makes it in that model's own voice instead, and the read stays approved. After `approve_and_generate`, `approve` with `kind: "take"`.
5. `transcribe_take`, `save_edl`, and `assemble_ad` with `strategy: "take_cutaways"` go on as for any recording with cutaways. The recording's sound is the read, encoded once to AAC.

The offline tests `tests/voice-read.test.ts` and `tests/read-recording.test.ts` cover the read and the recording against fixtures and the mock executor.

## Sample session: an episode of a series

This is the order the studio's drama director follows in a Microdrama project. Nothing in it has been made on a real account yet (docs/TASKS.md B42 waits for the maintainer's approval); it is checked offline by the tests listed below, on mock recipes. The reads and clips are proposals and run only after your yes and `approve_and_generate` (so with `MCP_ALLOW_SPEND=1`; without it you run them in the app). There is no project-creation tool over MCP, so create the series project in the app (Projects, New project, Microdrama) and give Claude its id. The ids are shortened here; the example is "The Spare Key" with Avery Lane (Sarah) and Jonah Pike (Adrian).

1. `get_project_state` with `projectId`. In a series it adds `cast` (each linked character with its sheet and voice), `beatCasts` (each script's beats with who is in frame and who speaks), `episodes` (in order, each with `plannedSeconds`, `madeSeconds`, `limitSeconds`, and `overLimit`), `outline` (the outlined episodes with their script links), `scriptEpisodes` (each script and the episode it is tied to), and, on each episode's entry in `summaries`, `beatVoices` and `voiceOvers` (below).
2. `link_library_item` for each character, then `set_character_voice` with `voice: { "provider": "fishaudio", "id": "...", "label": "Sarah" }` (nothing is spent). A character's face, body, and reference sheet are made as for an Ad (`generate_face_candidates`, `generate_body_reference`, `generate_reference_sheet` with `characterId`; a sheet can be made for any linked character).
3. `microdrama_save_series` with `projectId` and `series`: `logline`, `premise`, `cast` (each `characterId` with a `role`, at most 8, each linked and not archived), and `episodes` (each `number`, `title`, `hook`, `cliffhanger`, optional `synopsis`). The first save creates the document; each later save replaces all of it and is a new version (`list_document_versions` and `restore_document_version` with `kind: "piece"` and the series piece's id). Pass `revision` to refuse a save over a newer one.
4. `microdrama_add_episode` with `title`, `hook`, `cliffhanger` adds one episode to the outline at the next number (or `number`), another version of the document. A number already in the outline is refused, naming that episode.
5. `save_script` with the episode's beats, each with `inFrame` (one or two character ids, left to right) and `speakerId`. Then `microdrama_link_script` with `episodeNumber` and `scriptId` ties it to its outlined episode (`scriptId: null` unties it), and `plan_shots` with `projectId` and `scriptId` makes the episode (a 9:16 `episode` piece, numbered and titled from the outline; leave `episodeNumber` and `title` out).
6. `compose_still` per beat (a beat with two people in frame takes each character's reference sheet), `approve` kind `still`.
7. For each talking beat: `generate_voice_over` with `projectId`, the episode's `contentId` (always, in a series), and `beatIndex` proposes the line read once in its speaker's voice (the speaker's hosted voice on Fish Audio S3 Pro when it can run, else a clone of the voice sample). After the person has listened, `approve` with `kind: "voice"`, `contentId`, `beatIndex`, and the read's `assetId`. Then `generate_clip` with `contentId` and `beatIndex` (leave `mode` and `durationSeconds` out) proposes the clip from the approved read: speech to video, the read as its sound, as long as the read. `approve` with `kind: "clip"`.
8. For a b-roll or text-card beat with a line: `generate_clip`, and `generate_voice_over` with `beatIndex` for its off-screen voice-over (read in the beat's speaker, or the project's first character when it names none), then `approve` with `kind: "voice"`.
9. `assemble_ad` with the episode's `contentId` exports it at 1080 x 1920, one clip per beat. Then `microdrama_add_episode` or the next outlined episode's script.

What `get_project_state` says about voices, for an episode only:

- `summaries[].beatVoices`, one entry for each talking beat: the speaker, the voice a read would be made in now (`voice.source`: `hosted`, `sample`, `unavailable`, or `none`, with a `note`), the read (`state`: `none`, `candidates`, `approved`, or `stale`; `problem`; and each candidate's line, speaker, the voice it was made in, seconds, `matches`, and `problem`), and the clip (`state`, `fromRead`, `readAssetId`, `problem`, and each candidate's `readMatches`). `clip.problem` is set when the approved clip was not made from the beat's approved, matching read.
- `summaries[].voiceOvers`, one entry for each b-roll or text-card beat with a line (A55), beside `beatVoices` and not in it: the `reader`, `readerNamed`, `state`, `voiceLabel`, `problem`, and the candidates, judged the same way.
- `episodes[]`: `plannedSeconds`, `madeSeconds` (each beat's approved clip, else its approved matching read, else its planned seconds; a flagged clip still counts here, as in `madeFrom.clip` and `clipsApproved`), `madeFrom`, `limitSeconds` (180), `overLimit`, `stillsApproved`, `clipsApproved`, `clipsOutOfDate` and `voiceOversOutOfDate` (approved clips and off-screen voice-overs the server flags, including an approved clip the slot list refuses on an off-screen beat; the export is refused while either is above 0), and `exportAssetId`.
- `beatVoices[].read.deletedAssetId`: the approved read was deleted everywhere (`delete_asset_everywhere`), which leaves the voice slot empty. The clip made from it stands while the deleted read's job record still matches the beat, until another read is approved. In `voiceMadeIn`, a read cloned from the voice sample can carry `standsInFor` (the hosted voice it was made in place of, because the hosted voice could not run here or a cloning recipe was picked). `clip.fromRead` and `clip.readAssetId` mean "driven by audio" and "which audio": a clip driven by audio that is no read of the beat has them set, with a `problem`.

Behaviour for an episode that differs from an Ad's:

- `plan_shots` makes an `episode` (9:16, at most 32 beats and 180 s, at most 99 in a series) and takes `episodeNumber`; with a script tied in the outline the number and title come from it.
- In an episode `propose_candidates` is for stills, a b-roll or text-card clip made with no audio, and a talking clip in the video model's own voice with no audio. Its sound goes through `generate_voice_over` and `generate_clip`: a voice slot takes only a generated read of that beat's line in its reader's voice, a talking beat's clip driven by audio must be driven by the beat's approved, matching read, an off-screen beat's clip is never driven by audio, and a beat with no line takes no voice-over. These are refused when a card is proposed, again when it is submitted, and at approval; what is already there is flagged in the view and refused at export. The words of a read card cannot be edited.
- `generate_voice_over` takes `beatIndex`. `read: true` (the Ad's read of every line) is refused for an episode: "An episode is made one clip per beat, each in its speaker's voice; a recording with cutaways (and its read of every line) is one voice for the whole piece, so an episode does not take one. Export it with the component export (assemble_ad with strategy component)." In a series of several episodes `contentId` is required, or the call is refused naming the count.
- `generate_clip` on a talking beat: with an approved read the clip is made from it; naming an image to video model with `recipeId` makes it in that model's own voice on purpose (the card says so, and the read stays approved); a speaker with no voice at all gets the model's voice and the card says so. Without an approved read, for a speaker who has a voice, it is refused: "Beat 3 is spoken by Avery Lane, who has a voice (Sarah, Avery Lane's hosted voice), and beat 3 has no approved read, so this clip would carry the video model's own voice instead. Either make and approve beat 3's read in Avery Lane's voice (generate_voice_over with beatIndex 3, then approve kind voice), or name an image to video model for this run (recipeId) to use the model's own voice on purpose." With `mode: "first_last"` while a read is approved it is refused too, with the way out.
- `approve` kind `voice` or `clip` on a beat: a read, a voice-over, or a clip that is out of date is refused with the sentences below.
- `assemble_ad` takes the component strategy only. It refuses an episode with an approved clip or off-screen voice-over that is out of date: "The episode cannot be exported yet." followed by the beat's sentence.
- `generate_take`, `transcribe_take`, and `assemble_ad` with `strategy: "take_cutaways"` are for an Ad. `generate_take`, `generate_voice_over` with `read: true`, and the cutaways export are refused with the sentence above. `transcribe_take` is refused because an episode never has an approved recording to transcribe (its own sentence depends on whether transcription could run here).

Since the third review (A60) the door is a list of what each slot of an episode's shot takes, and everything else is refused when a card is proposed, when it is submitted, and at approval (judged from the candidate's job record; an asset with no record, such as an upload or a copy, is refused too). `EPISODE_SLOT_RULES` in `packages/core/src/domain/episode-slots.ts`:

| Slot | Capability | Inputs | Made by |
| --- | --- | --- | --- |
| still | `text_to_image` | 0 to 16 images, no audio | `compose_still` with no references, or a free still card |
| still | `image_edit` | 0 to 16 images, no audio | `compose_still` from references, `refine_still`, or a free still card |
| talking beat's clip | `image_to_video` | 0 to 16 images, no audio | `generate_clip` from the still (the video model's own voice), or a free clip card from images |
| talking beat's clip | `first_last_to_video` | 0 to 16 images, no audio | `generate_clip` with mode first_last, or a free clip card from images |
| talking beat's clip | `speech_to_video`, a clip spec | 0 to 16 images, exactly one audio | `generate_clip` from the beat's approved read (chained or not); the read is judged on its own |
| b-roll or text-card clip | `image_to_video` | 0 to 16 images, no audio | `generate_clip` from the still, or a free clip card from images |
| b-roll or text-card clip | `first_last_to_video` | 0 to 16 images, no audio | `generate_clip` with mode first_last, or a free clip card from images |
| voice (a read or a voice-over) | `text_to_speech`, a speech spec, a hosted voice named by id | no images, no audio | `generate_voice_over` in the speaker's hosted voice (its id, no audio) |
| voice (a read or a voice-over) | `text_to_speech`, a speech spec, no hosted voice | no images, exactly one audio | `generate_voice_over` cloned from the speaker's voice sample (that it is the speaker's current sample is the voice rule's check, at submit and at approval) |

The export applies the same list to what is already approved: `Beat 3's still was made with ..., and ..., so the episode cannot use it. ...` (`still`, `clip`, `read`, or `voice-over`), or, with no job record, `Beat 3's clip has no record of how it was made (an upload or a copy), so the episode cannot use it. ...`, each prefixed at export with `The episode cannot be exported yet. `. In the view the same problem shows in `beatVoices[].clip.problem`, `beatVoices[].read.problem`, and `voiceOvers[].problem`; a still is refused at the export only. This state cannot be reached through the tools, because approval refuses it first; it matters only for a store edited by hand.

A text to speech job with neither a hosted voice nor exactly one audio is refused.

`video_upscale`, `text_to_video`, `references_to_video`, and any card or job with a video input are refused in an episode. The sentences of A58 and A59 below are unchanged and come first for the cases they cover; the list's sentences come after, for everything else. They have three shapes (the beat's number and the way it was made vary):

- A card, when proposed or submitted: `This card cannot make beat 3's clip in an episode: it makes it with a video upscale from a video, and a talking clip is made from images (image to video, or first and last frames), or from the beat's approved read. Make the clip from the beat's still (generate_clip with beatIndex 3).` The middle names how the card makes it (for example `image to video from images and audio`), and the rule names what the slot takes (a still, a b-roll or text-card clip, or a voice).
- A candidate, at approval: `Beat 3's clip was made with a video upscale from a video, and a talking clip is made from images (image to video, or first and last frames), or from the beat's approved read, so it cannot be approved. Make the clip from the beat's still (generate_clip with beatIndex 3).`
- An asset with no job record, at approval: `Beat 3's clip has no record of how it was made (an upload or a copy), so it cannot be approved for an episode. Make the clip from the beat's still (generate_clip with beatIndex 3).`

Three more stale cards are refused at submit, with nothing spent:

- A read card for a beat that lost its line (for an off-screen beat it says `This voice-over card ...` and `propose the voice-over again`): `This read card for beat 3 was made for a line beat 3 no longer has. Add a line to beat 3 in the script, then propose the read again (generate_voice_over with beatIndex 3); nothing was spent on this card.`
- A clip card whose beat changed type: `This clip card for beat 3 was made for a talking beat, and beat 3 is now b-roll. Propose the clip again (generate_clip with beatIndex 3); nothing was spent on this card.` (`b-roll`, `a text card`, or `a talking beat` as the beat is and was.)
- A clip card whose starting still is no longer the beat's approved still: `This clip card for beat 3 was made from a still that is not beat 3's approved still now. Propose the clip again from the approved still (generate_clip with beatIndex 3); nothing was spent on this card.`

In a series, `extract_voice_sample` with `clipAssetId` takes only a clip of a beat that character speaks. Otherwise (each ends `Choose a clip of a beat <name> speaks (extract_voice_sample with that clip as clipAssetId).`):

- A clip of an off-screen beat: `This clip is beat 3's of episode 2, which is b-roll, so its sound is not anyone's voice. ...`
- (An archived or unlinked speaker is named by name in these sentences, not by id.)
- A clip of another character's beat: `This clip is beat 3's of episode 2, which Jonah Pike speaks, so its sound is Jonah Pike's voice, not Avery Lane's. ...`
- A clip that belongs to no beat: `This clip is not a clip of any episode's beat, so whose voice it carries cannot be told. ...`

The sentences a caller meets at the door for an episode's sound (the beat's number varies):

- A voice slot: `A voice for beat 3 of an episode is made only from its line in its speaker's voice. Use generate_voice_over with beatIndex 3 instead.`
- A talking clip driven by audio from another tool: `A talking clip for beat 3 of an episode is made only from the beat's approved read. Use generate_clip with beatIndex 3 instead.`
- A b-roll or text-card clip driven by audio: `Beat 3 of an episode is b-roll, so its clip is made from its still and never driven by audio: its sound is the clip's own, with a line read as a voice-over mixed in at export. Use generate_clip with beatIndex 3 instead.` (`a text card` for a text card.)
- An off-screen clip already made from audio, at approval: `Beat 3's clip was made from audio (<id>), and beat 3 is b-roll, so it cannot be approved: a b-roll or text-card beat's clip is made from its still, and its line is read as a voice-over mixed in at export. Make the clip again (generate_clip with beatIndex 3).`
- A beat with no line, at approval of a voice-over: `Beat 3 has no line, so it takes no voice-over. Add a line to the script first, then make the voice-over (generate_voice_over with beatIndex 3).`
- An edited read card, at submit: `A read of beat 3 says its line as the script has it, so its card's words cannot be edited. Change the line in the script (save_script), then propose the read again (generate_voice_over with beatIndex 3); nothing was spent on this card.`

The sentences a caller meets for something out of date (the beat's number and names vary):

- A changed line: `Beat 3's read says "...", and its line is now "...", so the read no longer matches the script. Make a new read of beat 3 (generate_voice_over with beatIndex 3) and approve it.`
- A changed speaker: `Beat 3's read is in Avery Lane's voice, and beat 3 is now spoken by Jonah Pike. Make a new read of beat 3 ...`
- A changed or cleared voice: `Beat 3's read is in Sarah, and Avery Lane's voice is now Adrian, so the read no longer matches Avery Lane's voice. ...` (or `... and Avery Lane no longer has a hosted voice`, or for a clone `was cloned from an earlier voice sample of Avery Lane's, and Avery Lane's voice sample has changed since`).
- A clip made from a read that no longer matches: `Beat 3's clip was made from a read that no longer matches the beat. <the read's sentence> Then make the clip again from the new read (generate_clip with beatIndex 3).`
- A clip driven by audio that is no read of the beat: `Beat 3's clip was made from audio (<id>) that is not a read of beat 3's line, so its sound is not beat 3's approved read. Make the clip again from the approved read (generate_clip with beatIndex 3).` A clip driven by another beat's read: `Beat 3's clip was made from beat 2's read (<id>), not from a read of beat 3's line, so its sound is not beat 3's approved read. Make the clip again ...`.
- Audio in a voice slot that is no read: `This audio is not a read of beat 3's line. Make one with generate_voice_over and beatIndex 3.` A voice-over that is another beat's: `This audio is beat 2's voice-over, not beat 3's. Make one with generate_voice_over and beatIndex 3.`
- A cloned read after the hosted voice changed: `Beat 3's read was cloned from Avery Lane's voice sample, and Avery Lane's voice is now Sarah, so the read no longer matches Avery Lane's voice. Make a new read of beat 3 ...` (with `in place of Adrian` after "voice sample" for a stand-in made in place of another hosted voice). A hosted read matches while that hosted voice is still the character's, whether or not it can run on this machine, so a missing Comfy key never makes earlier reads out of date.
- A clip made from another read than the approved one: `Beat 3's clip was made from another read (<id>), not from beat 3's approved read (<id>), so its sound is not the approved read. Make the clip again from the approved read (generate_clip with beatIndex 3), or approve that other read again (restore it first if it was archived).`
- An off-screen voice-over: the same sentences with "voice-over" for "read", ending `Make the voice-over again (generate_voice_over with beatIndex 3) and approve it.` A named speaker changed: `Beat 3's voice-over is in Avery Lane's voice, and beat 3 is now spoken by Jonah Pike. Make the voice-over again ...`. A beat that names no speaker is read by the project's first character, and when that character changes (the first one archived or unlinked) it says `Beat 3's voice-over is in Avery Lane's voice, and beat 3 names no speaker, so it is now read by Jonah Pike, the project's first character. Make the voice-over again ...`. A voice-over whose reader is gone says `no character of the project reads beat 3 now. Link a character (link_library_item), then make the voice-over again ...`.
- A card made before a change: `This read card for beat 3 was made for the line as it was before it changed, so it no longer matches the script. Propose the read again (generate_voice_over with beatIndex 3); nothing was spent on this card.` (also for a changed speaker or voice, for a clip card, and for a voice-over card). A clip card made from a read that is no longer the beat's approved read: `This clip card for beat 3 was made from a read (<id>) that is not beat 3's approved read now. Propose the clip again (generate_clip with beatIndex 3); nothing was spent on this card.`
- An archived voice-over: `This voice-over of beat 3 is archived. Restore it first (archive_asset with restore true, or on the Archive page), then approve it, or make a new one (generate_voice_over with beatIndex 3).` (and, when it no longer matches, `This voice-over is archived and no longer matches beat 3.` followed by why).
- An archived read: `This read of beat 3 is archived. Restore it first (archive_asset with restore true, or on the Archive page), then approve it, or make a new read (generate_voice_over with beatIndex 3).`

Other refusals specific to a series: a series cast naming a character that is not linked or is archived; an episode already linked to another script ("Episode 2 is already linked to ... Untie it first (microdrama_link_script with episodeNumber 2 and scriptId null), or link the other script to another episode."); an outline save that drops a planned episode; three people in frame; a talking beat with no speaker, or a speaker who is not in frame; an episode number past 99; a still that needs more reference images than any runnable recipe takes. Each answers in plain sentences that name the field or the beat.

One corner is warned about and not refused (the warning counts a hosted voice, the clones of one voice sample as one voice, and the model's own voice on purpose): a stand-in clone (made in place of the hosted voice the character has now) and a read in the hosted voice can both match, so a character can be heard in two voices in an episode. The app says so before the export button and the export still runs; the studio's assistant says it too, counting the video model's own voice on purpose, and offers to make the odd beats again in the voice the character would be read in now (for a beat whose approved read is already in that voice, only its clip from that read; otherwise the read and then the clip). Over MCP, compare each approved read's `voiceMadeIn` for a character.

The MCP server appends the plugin's guidance to `generate_voice_over` and `generate_clip` ("In a Microdrama series: ...") so a client reading the tool list sees the read-then-clip path without the assistant's prompt. The offline tests are `tests/microdrama-tools.test.ts`, `tests/microdrama-voice.test.ts`, `tests/microdrama-outline.test.ts`, `tests/microdrama-review-fixes.test.ts`, and `tests/episode-voice-over.test.ts`; the acceptance smoke makes "The Spare Key" through the HTTP routes.

## Rules the server keeps

- Every call goes through the same tool layer as the app (`callTool`): inputs are checked with Zod, and failures come back as `{ code, message }` with `isError`.
- The server log (stderr) has one line per call, the tool name and outcome, never inputs or keys.
- Raising the monthly budget or the operator ceiling is not a tool. A run that would cross the budget comes back blocked with the spent, remaining, and cost figures.
