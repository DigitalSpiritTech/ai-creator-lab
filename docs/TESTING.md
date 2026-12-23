# Testing the app by hand, start to finish

This is the manual test script: four complete runs that together cover every path the app offers. Each run ends with a finished 1080 x 1920 ad. Budget about 90 minutes and roughly 1,100 Comfy credits (about 5 USD) for all four; the open-weights runs are cheap and the premium runs are where the credits go. Numbers below are what the real runs on October 26 and 27 cost, so expect them to drift.

The four runs:

1. Open weights, from nothing: Z-Image, Qwen Image Edit and LTX 2.5 on Comfy Cloud, everything generated from a brief.
2. Premium, from nothing: Nano Banana Pro for stills and Kling 3.0 Omni for clips on Comfy Router, everything generated from a brief.
3. Open weights, from your own photos: a real person, a real product and a real place as the starting points.
4. Premium, from your own photos.

Run them in that order. Runs 1 and 3 prove the pipeline; runs 2 and 4 only change which model each step uses.

## Before the first run

Run the app natively on the machine whose browser you will use. Node 22.13 or newer (ffmpeg and ffprobe come with `npm ci`; `FFMPEG_PATH` and `FFPROBE_PATH` override them), a Comfy API key with a Cloud plan for the open-weights workflows (Router models need only credits), and an Anthropic key for the assistant.

```
npm ci
npm run build
npm start
```

Open http://localhost:3000. `npm run dev` works too and reloads on edits, but the production build is what the demo and the fresh-install check use.

Then, in this order:

1. `.env.local`: set `GENERATION_ALLOWANCE_USD` to the most you are willing to spend in a calendar month (UTC) across every project; it is the operator ceiling, read-only in Settings (25 is enough for all four runs with room to redo steps). The app never raises this itself. Restart after changing it.
2. Settings, keys: the Comfy and Anthropic keys from `.env.local` show as set. If you keep keys only in Settings instead, paste them and click Save keys; they go to a 0600 file inside the data folder.
3. Settings, Comfy connection: run the check. It should name the account and show the credit balance. If it reports no API access, the Cloud plan is missing and only Router recipes will run.
4. Settings, Monthly budget: set your monthly budget and the day it resets (the ceiling above caps it, extensions included). Spent and Reserved should both read zero on a fresh data folder. If a proposal would go over what is left, a dialog shows spent, remaining and the cost, and "Add to this month" raises the current period only.
5. Settings, Default recipe per capability: leave every field on the starter default for run 1. The starter defaults are the open-weights set: Z-Image Turbo for text to image, Qwen Image Edit 2511 for compositions, LTX 2.5 for image to video and for first and last frame. (A Quick Ad is the exception: it defaults to GPT Image 2.6 Sunburst for the frame and Refine and Kling 3.0 Omni for the clip, on Comfy Router.)
6. Leave Auto-approve off. You want to see every proposal card and its estimate.

What a proposal card shows: the recipe, how many candidates, the estimated cost (this is what gets reserved, not the likely cost: an exact live quote reads "About"; a range reads "Up to ... reserved (Router's range top)"; a measured Nano Banana recipe reads "Up to $0.26 reserved · usually about $0.12 · Router's worst case $3.63", where the first figure counts against your monthly budget and the worst case against the operator ceiling until the run reports its cost; a plain "Up to ... reserved" is the recipe's ceiling, used when the provider cannot quote, which is every Cloud workflow and some Router steps, such as a GPT Image 2.6 Sunburst edit; the note under it says what runs usually cost), the references it will send and the exact prompt. Settings' Spent figure counts Cloud runs at their ceiling because Cloud reports no per-job cost, so it runs about 1.5 times the real spend; the Comfy balance is the truth. Approve and generate runs it (an unquoted run asks once more with Reserve and generate); Cancel discards it. Nothing is ever sent without that click unless Auto-approve is on. The assistant's message under a card only describes the card; nothing is running until you click.

Every step the chat proposes also has a button in the workspace that builds the same card: Generate face candidates, Make body reference, Make reference sheet, Generate photos on a product card, Compose stills and Make clip on a beat. The button for the next step is green; the rest are outlined. While a job runs, a placeholder tile with the recipe and status sits in the grid where its result will land.

## Run 1: open weights, from nothing

Expected cost about 65 to 80 credits (voice-overs are about 4 each). Expected wall time about 15 minutes, most of it waiting on Cloud.

1. Projects, New project. Name it. The project opens with the chat on the left and the workspace on the right (Script, Shots, Assets, Export tabs, and a Manual panel).
2. In chat, describe what you sell, who it is for and the tone, in two or three sentences. The assistant saves the brief and may ask one question; answer it or tell it to pick.
3. Character: the assistant drafts a character bible (age range, face, hair, build, voice, vibe, wardrobe) and proposes face candidates (or click Generate face candidates on the character in Assets). Check the card: recipe Z-Image Turbo, four candidates, a few credits. Approve and generate. A placeholder tile per candidate appears under Face candidates and fills in as each finishes. Select one, Lock face. The other three go to the Archive (check the Archive page once; restore one and archive it again to see both directions).
4. Body: click Make body reference (now green) or ask the assistant. The card should name Qwen Image Edit 2511, one reference: the one-reference graph keeps this step on open weights. Lock one. The bible's visual core stays the same person across both.
5. Reference sheet: in Assets, Characters, choose the wardrobe (from the bible, or type a custom one) and click Make reference sheet. One candidate arrives: portrait, front and back views, same person. Open it at full size, go through the Inspection checklist, Approve. Every still in this project will now carry this sheet as reference 1.
6. Product: the assistant asks for the product and creates its card with a name, an appearance line and up to three claims it is allowed to make. For run 1 click Generate photos on the product card (it needs the appearance line) and approve one with Use as product photo; the appearance line is what the prompts use, and it must describe color, material, shape and cap, never the brand name. An image made from the Manual panel can also become the product photo from its Use as control under Other assets.
7. Script: the assistant writes a three-beat script, talking, b-roll, talking, each beat with a line, a visual sentence, a setting and a length in seconds sized to the line (about 2.5 words per second; 1 to 15 s). The b-roll beat's line is a voice-over: the creator keeps talking over the footage, and the Script tab's line column says so. Open the Script tab, edit one line in place, set one beat to 3 s and another to 8 s, and save; the Versions list shows the new version. A line over three words per second is refused with the seconds it needs. Changing a talking beat's line or any length withdraws that beat's clip; changing a b-roll line withdraws only its voice-over.
8. Stills: the assistant proposes one still per beat (Qwen Image Edit with the sheet and the product as references; b-roll beats get no face). Approve one per beat on the Shots tab. To change one, use Refine with an instruction (it proposes a new still from the approved one) or Regenerate from here when an earlier choice should change everything after it.
9. Clips: the assistant proposes one LTX 2.5 clip per beat from its approved still at the beat's length, about 10 credits per 5 s (the reservation scales with length). Talking beats carry the spoken line and LTX generates the speech; b-roll beats get ambient sound. Approve one per beat. If a clip comes back solid black, the app rejects it and retries once with a new seed on its own; if the retry is black too, ask for another take a minute later.
10. Voice-over: once beat 1's talking clip is approved, the b-roll beat on the Shots tab shows "Needs a voice-over" and a highlighted Voice-over button (the assistant proposes the same step with generate_voice_over). The card names Chatterbox Turbo voice clone, the line, and about 4 credits; the first run also lifts the voice sample from the approved talking clip (Assets tab, the character's Voice sample slot shows it with its words). Approve and generate; the recording appears as an audio card under the beat with a player and its length. Play it against the talking clip, then Approve. Another recording is one click; "use Qwen3-TTS" in chat picks the other recipe (about 2 credits), and a recording of your own voice uploaded to the Voice sample slot replaces the lifted sample for every later recording. Optional, once a voice sample exists: a talking beat shows a Voice recording button too; approve its recording and Make clip becomes Lip-sync clip, which makes the clip from the still and the voice recording with Wan 2.2 S2V (about 12 credits, 4.8 s at most) so every beat shares one voice.
11. Export tab: the beats are in script order (move one and move it back), captions on, Export 1080 x 1920. Download the MP4 and check it: 1080 x 1920, 24 fps, about 15 s for three five-second beats, audible speech on the talking beats, the voice-over over the b-roll beat at about the same level as the talking clips with the clip's own sound ducked under it, captions burned in, the same person in every beat, no lettering on the product.

Also check after this run: Library lists the character, the product and the set, each marked as usable in other projects; Settings shows Spent moved by the sum of the cards' reserved amounts; the Comfy balance moved by less (Cloud runs settle at the ceiling in the ledger; the balance lags a run by up to a minute). The assistant's work between its messages folds into one line per turn ("3 steps · Read the project · Saved the brief · Proposed a still for beat 6"); while a step runs the line names it, a failed step turns the line red with the reason inside, and opening the line shows each step with its recipe and cost and, one level deeper, the raw input and output.

## Run 2: premium, from nothing

Expected cost about 500 to 700 credits with one candidate per step, more with several. Expected wall time about 20 minutes; a Kling clip takes about two minutes.

1. Settings, Default recipe per capability: text to image, Nano Banana Pro from text; image edit, Nano Banana Pro; image to video, Kling 3.0 Omni image to video; first and last frame, Kling 3.0 Omni first and last frame. Save. (The open-weights pickers now also offer Qwen-Image 2512, FLUX.2 dev, Krea 2 Turbo and MiniMax H3 for stills, FLUX.2 dev edits, and Wan 2.2 and MiniMax H3 for video; run 1 can be repeated with any of them.)
2. New project, then the same flow as run 1. Every proposal card should now name a Router recipe and show what it reserves. On December 17 Router's estimates for a Nano Banana image ranged up to 1.23 to 3.63 USD, far above what it costs. Since B34 the card reserves the recipe's expected maximum at 1K (0.26 for Pro from text, 0.28 for a Pro edit) against the monthly budget and shows Router's worst case beside it; the operator ceiling still holds that worst case, so a ceiling below 3.64 USD refuses a Nano Banana Pro card and says why. At 2K and 4K the card reserves Router's top as before. A 4 s Kling clip was an exact 0.56 USD; when Router cannot price a clip it reserves the ceiling, 0.80 USD per 5 s (1.60 for 10 s). Measured so far: 36 credits per Nano Banana Pro still at 1K, 148 credits per 5 s Kling clip in pro mode with sound. Kling takes whole seconds from 3 to 15; set a beat to 3 s and one to 8 s in the Script tab to see the reservation change.
3. Keep candidate counts low on this run (tell the assistant "one candidate" or set Count on the Manual panel), because every candidate is a paid call. Router runs only a few hosted requests per account at once; the app sends two at a time and holds the rest ("Waiting for a Router slot" on the tile), and when Router still says it is busy the job waits and resends the same key for up to 15 minutes. `ROUTER_CONCURRENCY` in `.env.local` changes the two.
4. Two things to look at: Nano Banana Pro takes up to 14 references, so a still that needs the sheet, the product and a set all fit; and Kling's 9:16 output is 1088 x 1904 with its own sound; the export fills the 1080 x 1920 canvas and crops the sliver at the edges (a source that is a different shape altogether is letterboxed instead). Kling clips can be 10 s; ask for one on a b-roll beat.
5. More hosted models: Settings, Comfy Router models, lists everything Router offers. Switch on, say, `bfl/flux-2-pro` or `byteplus/seedance-1-5-pro-251215` and it appears in the pickers and as a Settings default for the capabilities its adapter covers; models marked without an adapter cannot be switched on yet.
6. Instead of changing the Settings defaults, you can name the model in chat on any step ("use Kling for this clip", "do this still with Nano Banana Pro") and the assistant picks that recipe for that proposal only. The Manual panel also has a Recipe field per capability.

Not yet verified live: Nano Banana Pro from text (the edit path is verified, the from-text path uses the same request minus references) and Kling first and last frame. Their first real runs settle them; if either fails, the message on the card says why.

## Run 3: open weights, from your own photos

Expected cost about 50 to 65 credits. You need three photos: a headshot or three-quarter portrait of the person, a product photo on a plain background, and a photo of the place.

1. Settings, Default recipe per capability: back to the starter defaults (clear each field). Save.
2. New project. In chat say that you have photos of the person, the product and the place and want the ad to use them. The assistant steers to uploads rather than generating.
3. Person: the assistant still writes a character bible (it needs the name, wardrobe and voice). Then Assets, Characters, Face slot, Use a photo: upload the portrait and tick the likeness permission line. Body slot: upload a full-body photo if you have one, or let the assistant propose a body from the face. Make reference sheet as in run 1 (its prompt now says to match the photographed person), or Use my own sheet if you already have a three-view sheet. Approve it.
4. Product: Assets, Products, Add product (or Library, New product): name, appearance line, link, and the product photo under Photos. The photo becomes the product reference in every still; the appearance line still matters for the clip prompts.
5. Place: Assets, Sets, New set from photos: a name ("the boardroom"), notes, and the photo. Tell the assistant which beats happen there; its prompts then say the place in the reference photo, matching its layout, furniture and lighting.
6. Script, stills, clips, export as in run 1. A still that needs three references (sheet, product, set) uses the three-reference Qwen graph; the card names it. Only a step with more references than any Qwen graph takes (four or more) goes to a hosted model.
7. Check the export for the things only this run can prove: the person is recognizably the one in the photo, the product is the one in the photo (shape, color, cap), the place is the one in the photo, and the wardrobe is what the bible says rather than what the portrait shows.

## Run 4: premium, from your own photos

Set the premium defaults from run 2 and repeat run 3. Expected cost about 450 to 650 credits with one candidate per step. Every still goes to Nano Banana Pro with all three references, and every clip to Kling, so this is the run to compare side by side with run 3: same photos, same script if you paste it, different models.

## While you test, note anything like this

- A proposal card with no estimate and no ceiling: that recipe cannot be reserved and the card says so. Report the recipe.
- Reserved in Settings staying above zero after everything finished: a job is still in flight or stuck. The Assets tab and the project state show it; restarting the server runs recovery on startup.
- Settings Spent above the Comfy balance change: Router runs that report no cost settle at what was reserved (the top of the estimate, or the ceiling), so the ledger can run high on them; the Comfy balance is the truth.
- A still showing camera app chrome, a second bottle, lettering on the product, or a different person: these are prompt-rule failures. Archive it, Refine with a one-line instruction, and note what the prompt said (it is on the card).
- Anything in the UI that needs a page reload to update: the workspace polls every two seconds while jobs run and should never need one.

## Network access (app password, no credits)

`npm run test:acceptance` already starts `HOST=0.0.0.0 npm start` on a fresh data folder and checks the API and the setup code over HTTP. This is the part only a browser shows.

1. `npm run build`, then `HOST=0.0.0.0 STUDIO_DATA_DIR=/tmp/studio-net STUDIO_ALLOWED_HOSTS=<this machine's LAN address> npm start`. The log prints `[auth] ... setup code ...`.
2. On another device on the same network, open `http://<LAN address>:3000`. You land on "Choose a password for this studio". A wrong code is refused; the logged code with a 12-character password signs you in and opens Projects.
3. The rail shows Sign out. Open `http://<LAN address>:3000/api/projects` in a private window: `{"error":"Sign in to use this studio.","signIn":"/login"}` with status 401.
4. Sign out, then sign in with the password. Restart the server: you stay signed in, and no new setup code is printed.
5. `http://localhost:3000` on the server itself asks for the password too. With `HOST` unset (plain `npm start`), no password is asked and `/login` goes straight to Projects.

## Resetting

Everything lives in the data folder (`STUDIO_DATA_DIR`, default `.data`): the database, media, exports and the keys file. To start over, stop the server and move that folder aside; the next start creates a fresh one. To keep the projects and get room to spend, add to this month or raise the monthly budget in Settings; spend resets on the budget reset day, and the operator ceiling counts per calendar month.

## Backends (a self-hosted ComfyUI, no credits)

The automated tests cover the probe and placement with a recorded object_info and fake clients. This check needs a real ComfyUI, ideally one without the LTX nodes.

1. Start your ComfyUI and the Comfy API proxy (`http://127.0.0.1:8189` by default).
2. Settings, Backends: choose Self-hosted ComfyUI, give it a name, enter the address, and click Add and check. The line under it should give the node class count and how many recipes can run there.
3. In the table, the LTX rows should read Unavailable on that backend with the missing LTX node names. Comfy Cloud should read Verified.
4. Click Make default on it, then propose a clip. The card should say "Runs on Comfy Cloud because <name> cannot run it (missing nodes ...)". Propose a Z-Image face. The card should name your backend and show the run as free.
5. Approve the Z-Image proposal (it costs no credits on your own ComfyUI). When it finishes, the Z-Image row should read Verified with today's date on that backend. Record the run in docs/VERIFICATION.md.
6. Make Comfy Cloud the default again, or remove the backend.

## A social post (a few credits, or none with the mock recipes)

The acceptance smoke makes a social post with the mock executor; this check is the part only a browser shows. Start the app with `MOCK_RECIPES=1` to try it without credits.

1. Projects: create a project from Social Post. The workspace shows Post, Stills, and Export, and nothing from the Ad.
2. Post tab: save the brief, then the copy with a caption, two hashtags, a call to action, and a visual line. Save it again with a change; Copy history lists two versions, and Restore on the first brings it back as a third.
3. Stills tab: press Propose stills on 4:5. A proposal card appears in the chat with the recipe, prompt, references (the linked product photo or character, if any), and the cost. Nothing runs until you approve it there.
4. When the candidates arrive, approve one. The others go to the Archive, and archiving the approved one is refused.
5. Export tab: the 4:5 still downloads, Copy text copies the caption, call to action, and hashtags, and the other three ratios are named as missing.
6. In the chat, ask the assistant for a square version. It should propose 1:1 with `social_post_propose_still`, never offer a script or a clip. Record any real run in docs/VERIFICATION.md.

## A long recording (no credits with the mock recipes, a few dollars on real models)

The acceptance smoke makes a 10 s chained recording on the mock; this check is what only a browser and your ears show. Start the app with `MOCK_RECIPES=1 MOCK_VIDEO=mp4` to try it without credits (the mock then makes real short clips).

1. In a project with an approved still on a talking beat, ask the assistant for a 20 second clip of that beat (or press Make clip after setting the beat's length and approving a voice recording longer than it).
2. The proposal card says "Chained recording: 4 segments of ...", lists each segment's prompt under its own heading, and prices the whole recording; a voice recording shorter than the clip is mentioned with the seconds left without a voice. Approve it.
3. While a segment runs, its job shows on the beat as a running tile; for a moment between segments (the handover frame) and while the segments are stitched, no tile shows (the card has no segment counter yet). Ask the assistant where it stands: the project state lists the chained recording as segment X of N. When it finishes, one clip lands on the beat and the segments are in the Archive.
4. Play the clip: the picture should not jump, freeze, or go black at the seams (about every five seconds), and the voice should run straight through. If the seam check found something, it leads the clip's prompt on the Assets page and the assistant sees it in the project state.
5. Stop the server while a segment runs, start it again: the recording carries on from that segment and nothing is generated twice.
6. Try to delete the approved still everywhere while it runs: it is refused, and the asset's usage names the chained recording.
7. On real models (H3, LTX, Kling), record each run in docs/VERIFICATION.md with the credits before and after, the segment count, and what the seams looked and sounded like.

## Recording with cutaways (no credits with the mock recipes)

The acceptance smoke and `tests/assembly-cutaways.test.ts` cover the render; this check is the part only a browser shows. Start the app with `MOCK_RECIPES=1` to go through without credits. The real transcription recipe, Fish Audio transcribe-2-pro, runs on Comfy Cloud only (a partner node, so it needs a plan with API access); it was verified on December 20, 2026 on a 17-second recording in English (docs/VERIFICATION.md), not yet on one longer than a minute, a chained recording, or speech under music. Open-weights Whisper on Comfy Cloud is planned.

First, ask the assistant in chat to build the ad once the stills are approved. It should offer both builds (a clip per beat, or one recording with cutaways) and, if you pick the recording, go one step at a time. With no Comfy key set (and the mock off) it should offer only the clip-per-beat build and say why.

1. In an Ad with approved stills (and approved clips on the b-roll beats), open the Export tab and pick Build: Recording with cutaways.
2. Make the talking recording, approve the proposal in the chat, then approve the recording. Transcribe the recording the same way, then press Draft the edit decision list.
3. Documents tab: open "Edit list". Move one b-roll window two seconds later and save; Versions shows version 2.
4. Export tab: Export 1080 x 1920. The b-roll appears at the new time, the creator's sound plays through unchanged, and the captions appear as each line starts. No job tile appears: nothing is generated.
5. Script tab: change one beat's on-screen text and save. The edit list's caption for it follows; export again and the new text is burned in. Change a spoken line instead: the edit list says the script changed, and Export asks for a new draft.
6. With a script longer than the model makes in one run (more than about five seconds on LTX), the talking recording is proposed as a chained recording, like any long clip; its seams are hidden under the b-roll windows when they fall there.
7. With a Comfy key set and the mock off, Transcribe proposes Fish Audio on Comfy Cloud, even when a self-hosted ComfyUI is the default backend (the proposal says why), with a ceiling for every started minute of the recording. Without a key it says the recipe needs one.
8. A real transcription run gets a row in docs/VERIFICATION.md. The free offline check is `npm run spike:transcribe`: in a throwaway studio it imports `docs/examples/07-ridgeline-ad.mp4` as an Ad's approved recording, builds the sound file the run would upload, plans the workflow, and makes the proposal with a placeholder key, with the network blocked and no real key read. The one paid check is `PAID=1 npm run spike:transcribe`: one transcription through `transcribe_take` and the spend gate, then the edit list drafted from it, with the row printed and saved under `.data/spike/transcribe/`. It needs `COMFY_API_KEY` and `GENERATION_ALLOWANCE_USD` above zero in `.env.local` (set by the maintainer; the script never writes either), and `TRANSCRIBE_CAP_USD` (default 0.10) caps the run below the allowance. `SCRIPT_LINES` names a text file with the ad's lines, one per beat, to check the alignment too; `TAKE` uses another MP4 with sound. Each run is a new studio, so check the balance before running it again.

## One voice for the recording (no credits with the mock recipes)

`tests/voice-read.test.ts`, `tests/read-recording.test.ts`, `tests/ui-recording-panel.test.ts`, `tests/ui-provider-voice.test.ts`, and the acceptance smoke's one-voice path cover this offline. What only a browser and your ears show follows. Start the app with `MOCK_RECIPES=1` to go through without credits; the mock stands in for both the Fish voice and the video model, so it checks the flow, not the sound. The real recipes, Fish Audio S3 Pro and LTX 2.5 audio to video, were verified through the app on December 22, 2026 (docs/VERIFICATION.md).

1. Library, open a character, and under "Hosted voice" choose Sarah. Reload: it is still set. Press Clear, then choose "Another Fish voice" with an id and a name. No proposal card appears and nothing is spent. On a project's Assets tab the same control sits beside "Voice sample".
2. In an Ad with that character and approved stills, open the Export tab, pick Build: Recording with cutaways. "1. The read" names the voice ("Sarah · Fish Audio"). Press Make the read: a proposal for two reads arrives in the chat, and the card says "Sent as written". Approve it in the chat, listen, then approve one read.
3. Change one spoken line in the Script tab. The read's approval is withdrawn, the panel names the beat, and making the recording is refused until a new read is approved.
4. With a read approved, "2. The recording" offers Make the recording from the read. The card says it follows the read, how the read is cut, and the whole price. With a real read longer than 5.04 s, the card names where it is cut; check that each cut falls in a pause, and look for a note that a cut was made at the model's limit. (On December 22, 2026 Fish paused 0.53 to 0.71 s at every line break.)
5. Make it in the model's own voice instead: the card names an image to video model and says it does not use the read. The read stays approved.
6. Remove the Comfy key (or use a studio without one) with a hosted voice and no voice sample: a voice-over or a read is refused, naming the voice, the missing key, and both ways out.
7. A real run (maintainer-approved, with the cap in docs/VERIFICATION.md): listen to the read for the voice, then to the recording from first line to last for a voice that stays the same and a mouth that follows it, and check that it plays in QuickTime (the sound is AAC). The first such run is logged (December 22, 2026); log any later one the same way.

## A Video and a Short (no credits with the mock recipes)

The acceptance smoke (`npm run test:acceptance`, no credits) now has a Video Studio step. On the mock executor it saves a 10-beat script in three chapters in a Video Studio project, plans a 16:9 Video, approves a still and clip for every beat, and exports it. It checks with ffprobe that the file is 1920 x 1080 at 24 fps and about 50 s, that the ten beats rendered in two groups, and that the export holds three YouTube chapters (0:00, 0:15, 0:30). It then derives a Short with a reframe pick, an upscale pick (through the mock upscaler), and a regenerate pick, finishes them through the mock, and checks the Short exports at 1080 x 1920 with its reframed beat cropped. Both exports are read again after a restart and after relocating the data directory, and come back unchanged.

The offline tests behind it, all on the mock with no credits:

- `tests/domain-video.test.ts`: content pieces by type (an Ad keeps 8 beats, a Video holds 64 and 600 s, a Short 12 and 60 s), sections and YouTube chapters, `deriveShort` for each path, the reframe focus, and the archive and delete rules for an asset a Short plays.
- `tests/tools-shorts.test.ts`: `plan_shots` and `save_script` by content type, 16:9 proposals, `derive_short` (reframe, upscale, regenerate, the case with no upscaler, and an upscale proposed again from the crop), `set_reframe`, and recipe choice by aspect ratio.
- `tests/tools-script-modes.test.ts`: `save_script`'s partial saves (`append` and `replace_from`): the Ad's 8 beats and the Video's 64 beats and 600 s on the merged result, a dropped tail, the stale version conflict, refused combinations, a Short refusing both modes, and approvals withdrawn only where `diffScripts` says.
- `tests/assembly-format.test.ts`: every 9:16 plan is byte for byte the one recorded before formats, 16:9 plans and captions, the reframe crop and its clamp, grouped renders and the render timeout, and real renders of a nine-beat Video and a Short.
- `tests/catalog-aspect.test.ts` and `tests/catalog-upscale.test.ts`: each starter recipe's declared and verified ratios, the runnable Pruna upscaler, and the planned ones.
- `tests/executor-router-queued.test.ts`: the Router executor's video input and queued route, on recorded schemas and fake clients: the Pruna request body, the Comfy storage upload, queue once under the job id's key, polling and collection, restart mid-poll with nothing queued twice, an uncertain submission resent under the same key, busy and rate-limited waits, expired, refused, and canceled requests, the retrieval check (length, sound, 9:16), and an unquoted upscale reserving and settling at its ceiling.
- `tests/prompts-format.test.ts`: still and clip prompts for 16:9 and the 16:9 to 9:16 recompose, with the 9:16 snapshots unchanged.
- `tests/agent-video.test.ts` and `tests/agent-evals-video.test.ts`: the Video assistant's guidance and tool descriptions, and a scripted run from a brief to a three-chapter script, planned shots, and a Short with reframe, upscale, and regenerate picks.

What only a browser and your eyes show, with `MOCK_RECIPES=1 MOCK_VIDEO=mp4` (the mock then makes real short clips). The Shorts tab and the chapters list were built in parallel with this page, and the steps below follow what they show.

1. Projects: create a project from Video Studio. The workspace shows Documents, Script, Shots, Assets, Export, and Shorts. Save a brief and ask the assistant for a script in three chapters.
2. Script tab: each beat has a section field, and the footer shows "Video: 39 s of 600 s · 7 of 64 beats" style totals; Save is disabled past a limit. With more than eight beats, the Shots tab groups the beats by chapter (only the first group open, with Expand all and Collapse all) and 16:9 tiles do not break the layout.
3. Make and approve a still and a clip for every beat, then Export 1920 x 1080 on the Export tab, which shows a format badge. It plays in a 16:9 frame and lists the chapters (lines like `0:00 Intro`) with a Copy chapters button (three or more chapters of at least 10 s each; fewer gives none).
4. Shorts tab: pick the Video, tick a few beats (the total stays at or under 60 s), choose reframe for one, upscale for another, and regenerate for a third, and press Create Short. Before creating, the crop box is centered on the still and a stretch warning shows above 1.5x. After Create Short, the focus slider appears on each reframed beat (the box is at the subject found by `derive_short`); move it and confirm the crop follows. Nothing is generated yet.
5. The upscale beat has a crop waiting; press Use the crop as is (or, with a Comfy key set, press Upscale this crop and read the proposal card; it settles at its ceiling). The regenerate beat starts empty: press Compose vertical still, then approve it, then Make clip and approve it. Compose its still (a vertical recomposition of the Video's still), approve it, then make and approve its clip.
6. Export the Short from the Export tab: 1080 x 1920, with the reframed beat cropped where you set the focus. Try to archive the Video's clip for the reframed beat: it is refused while the Short plays it.
7. Upscale verification (paid; B29 passed on December 10, 2026): `SOURCE=clip-16x9.mp4 npm run spike:upscale` crops, probes, prices, and checks the request body offline with no key and nothing sent; `PAID=1` adds exactly one paid run (needs `COMFY_API_KEY` and a nonzero `GENERATION_ALLOWANCE_USD`, capped by `UPSCALE_CAP_USD`, default 1). Log the printed row in docs/VERIFICATION.md.
8. The chat's empty state: its example line follows the project's content type (the Ad's, Video's, or Social Post's).
9. On real models, record each run in docs/VERIFICATION.md with the credits before and after. `npm run spike:f14` makes the three B29 runs one step at a time (a 16:9 still, a 16:9 LTX clip from it, and a 9:16 recompose of that still; `DRY_RUN=1` checks them offline). All three passed on December 10, 2026. A 16:9 still with three references is the next one that matters.

## A Microdrama series (no credits with the mock recipes)

Nothing of Microdrama has been made on a real account. Every check below is offline: it shows that the flow, the refusals, and the files are right, not what the pictures and voices look and sound like. The first real run is task B42 (below), and it needs the maintainer's approval first.

The acceptance smoke (`npm run test:acceptance`, no credits) has a Microdrama step. On the mock executor it makes "The Spare Key": Avery Lane (the stock voice Sarah) is linked from the Library, Jonah Pike (Adrian) is made in the series project, each with a reference sheet; the series document is saved and an episode added to the outline (two versions of the document); a four-beat script with alternating speakers and one two-shot is tied to episode 1 and planned as it (9:16, four shots); every still is approved; each talking beat's read is approved and its clip made from the read; and the episode is exported. It checks that the export is 1080 x 1920 and about 7.2 s with one AAC sound stream, that it downloads intact, that the state lists episode 1 with its export, and that the made length follows the clips. Its log line starts `microdrama: "The Spare Key" with Avery Lane (Sarah) and Jonah Pike (Adrian)`.

The tests behind it, all on mock recipes or with fake transports, with no credits and no network:

- `tests/microdrama-domain.test.ts`: the `episode` piece type and its limits (32 beats, 180 s, 99 episodes), the drama purposes, a beat's cast and its rules, the series document, and that an Ad, a Video, and a Short are unchanged. An episode takes no recording with cutaways.
- `tests/microdrama-tools.test.ts`: the series document and its versions, an episode's script rules and numbering, stills and clips that follow each beat's cast, `get_project_state` for a series, and the tool lists.
- `tests/microdrama-voice.test.ts`: a talking beat's read in its speaker's voice, approved on its own, and the clip made from it (cut in its pauses, the read as its sound, as long as the read); the refusal that keeps a voiced speaker from drifting into the video model's voice; the model's own voice on purpose; out-of-date reads and cards; the export.
- `tests/microdrama-outline.test.ts`, `tests/microdrama-followups.test.ts`, and `tests/microdrama-review-fixes.test.ts`: the script link, plain refusals with each field's path, the view the assistant reads, a read recording the voice it was made in, a clip made from a read that is not the beat's approved read (flagged, refused at approval, refused at export), the links and the Library kept to their owner.
- `tests/episode-voice-over.test.ts`: an off-screen voice-over follows its reader's voice (the view's `voiceOvers`, refused at approval and at submit, and at export).
- `tests/episode-read-preflight.test.ts`: a beat's read through the real Router executor (Fish Audio S3 Pro, in a hosted voice) and its clip through the real workflow executor (LTX 2.5 audio to video), each up to the network, with fake transports and a placeholder key. It cannot check what Comfy or Router accept or what the models make.
- `tests/microdrama-second-review.test.ts`: the second review's fixes through the real tools: the door for an episode's voice slot and clips (at propose, at submit, at approval), a clip driven by audio that is no read, a read in a hosted voice that stays valid, a clone and its stand-in, a read deleted everywhere, `clipsOutOfDate` and `voiceOversOutOfDate`, and two owners for `select_reference`, `create_set`, and `save_product`.
- `tests/microdrama-third-review.test.ts` and `tests/microdrama-offscreen-clip.test.ts`: the third review's list of what each slot takes, at propose, at submit, and at approval from the job record (an upscale or a video input refused, an asset with no record refused), the three stale-card refusals, `extract_voice_sample` in a series, and an off-screen beat's clip.
- `tests/microdrama-fourth-review.test.ts`: the export applying the slot list to what is already approved, a hosted read taking no recording, the voice-over wording of a lost-line card, and an archived speaker named in the voice sample refusal.
- `tests/agent-microdrama-heard.test.ts`: the assistant's two-voices note counting the video model's own voice and naming a stand-in, and what it offers to make again.
- `tests/ui-microdrama-d31.test.ts`: the two-voices warning counting clones of one sample as one voice, and the door refusals as the screen words them (for example "Make beat 3's clip on the Shots tab instead.").
- `tests/ui-microdrama-a58.test.ts` and `tests/ui-focus-d29.test.ts`: the read card's script words, the deleted read, the out-of-date states for audio that is no read, the two-voices warning before the Export button, and where focus lands after a refusal, a restore, or an approval.
- `tests/prompts-cast.test.ts`: the prompts for two people in one still, a reaction, a single who looks just off camera, and the clips, in every prompt style.
- `tests/agent-microdrama-stage.test.ts` and `tests/agent-evals-microdrama.test.ts`: the drama director's stage and tool texts, and scripted runs through the real loop and tools (the series from two lines, an episode, a changed voice, an episode past 180 s). A scripted model stands in for the assistant, so they check the loop and the tools, not how the real model behaves.
- `tests/ui-microdrama.test.ts`, `tests/ui-microdrama-outline.test.ts`, `tests/ui-microdrama-voice.test.ts`, and `tests/ui-microdrama-length.test.ts`: the panels from the real tools and store.

What only a browser and your eyes show: start the app with `MOCK_RECIPES=1 MOCK_VIDEO=mp4` (the mock then makes real short clips; its voice reads about 2.5 words a second). The mock stands in for both Fish Audio and the video model, so this checks the flow, not the sound.

1. Projects: New project from Microdrama. The workspace has Series, Script, Shots, Assets, and Export. On the Assets tab link Avery Lane and Jonah Pike (Library characters, made in another project or here), give each a hosted voice (Sarah and Adrian; nothing is spent), and make a reference sheet for each.
2. Series tab: write the logline and premise, give each character a role, save, then "Add an episode". The history shows two versions.
3. Script tab: write episode 1 with a talking beat for each character, one beat with both in frame ("In frame" ticks, at most two; "Speaks" chooses the speaker), and a b-roll beat. A talking beat with no speaker, or a speaker not in frame, is explained before the save. Save, tie it to episode 1 on the Series tab if it is not tied already, and plan its shots.
4. Shots tab: approve a still for each beat. The two-person beat is marked. For a talking beat, "Make the read" proposes the line in the speaker's voice; approve the card in the chat, listen, then "Approve this read". "Make the clip from the read" is disabled with its reason until a read is approved. Approve the clip. "Make it in the model's own voice instead" is the secondary action and the card says it does not use the read.
5. Out of date: change that beat's line on the Script tab (or the speaker's voice on the Assets tab). The read and the approved clip show as out of date with the server's sentence; the clip is not counted done and cannot be approved again; the Export tab names the beat before the click and the export refuses the episode. Make the read and the clip again and the export runs. Do the same with the line of a b-roll beat that has an off-screen voice-over. Under the beat's cast line the Shots tab says who reads it and in which voice ("Read off screen by Avery Lane (the beat's speaker). The approved voice-over is in Sarah."; with no speaker named, "... by Jonah Pike, the project's first character (the beat names no speaker)."). Once out of date it shows an "Out of date" badge, the server's sentence, the button "Make the voice-over again", no Approve on a candidate that does not match, and the row status "Voice-over out of date". The Shots header and the Series row add "1 approved voice-over is out of date", and the Export tab says "The episode cannot be exported yet: beat 2's voice-over is out of date. Make it again on the Shots tab." before the button and marks it in the order list. Make it again and the export runs. Also archive or unlink the first character while an off-screen line names no speaker: the next character reads it and its approved voice-over goes out of date; with no character left the beat says so and offers "Link a character on the Assets tab".
6. Read card and deleted read: when "Make the read" proposes a card in the chat, its words are shown as the script's, without an editor ("These are beat 3's words in the script. To change them, change the line on the Script tab, then make the read again."). After approving a read, delete it everywhere (if the Archive page reaches it; the tests cover it otherwise): the read step says "Beat 3's approved read was deleted.", offers the read again, and the approved clip made from it stands until you approve a new read. The two-voices warning ("Avery Lane is heard in two voices in this episode ... and the export will still run.") needs a stand-in clone and a hosted read for the same character; it is covered by `tests/ui-microdrama-a58.test.ts`, and I did not find a way to reach it by hand on mock recipes. After a refusal, a restore, or an approval, focus should stay on a sensible control and not drop to the page.
7. Length: with the mock, lengthen one beat's line so the reads run past their planned seconds. The Series row and the Shots header show planned and made seconds, and near or past 180 s the tabs say so and what would bring it back; Export says it will run as long as its clips and still runs.
8. Export tab: Export 1080 x 1920. Then "Next episode" offers episode 2 (open it, open its script, write its script, or add it on the Series tab). There is no Build menu: an episode takes no recording with cutaways.
9. Keyboard: every control above is reachable by keyboard (the ui-builder walked it in a headless browser on a production build, light and dark; that walk is not part of the test suite).

The first real run (B42, only with the maintainer's approval, a cap set beforehand, and the balance read before and after; log it in docs/VERIFICATION.md). Three runs, in this order, and stop at the first failure:

1. One still with two people in frame from two reference sheets. Look for both faces matching their own sheets, each person on the side the beat names, one picture and not two side by side, the speaker mid-line and the listener's mouth closed, each in their own outfit. Two people in one still has never been made on a real account.
2. One talking beat for each speaker, each read in its stock voice and its clip made from the read. Listen to each read first for the voice, every word, and a pace that fits the beat; then watch the clip for the mouth following the read, only the speaker's mouth moving, the listener staying quiet in frame, and faces holding steady. Make a second beat for the same speaker and listen for the voice staying the same from beat to beat (the thing this design is for), and a beat in the next episode for the voice staying the same across episodes. A single who looks just off camera, not into the lens, has not been made on a real account either.
3. One short episode assembled and exported. Check the length against the planned and the made seconds, that the export is 1080 x 1920, that there is one sound stream, that the sound is the reads (levelled to one loudness, no jump at a cut), and that it plays in QuickTime. Then change one line and confirm the clip and the export refuse as above.

Nobody has listened to the Ad recordings made from a read on December 22 either (docs/VERIFICATION.md), so the first listening of any of this is also the first check of the voices themselves.
