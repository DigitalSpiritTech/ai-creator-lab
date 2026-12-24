# AI Creator Lab

AI Creator Lab is an open-source studio for creators who make short vertical content around a single product. It runs on your own computer or server and generates on your own Comfy account (Comfy Cloud, Comfy API, or Comfy Router), so there is no middleman and no per-seat platform fee. A built-in assistant walks you from "here is what I'm selling" to a locked AI creator character, a script, the shots, and a finished 1080 x 1920 ad. Everything you approve is kept in a Library you can reuse in the next piece of content.

**New here? [docs/QUICKSTART.md](docs/QUICKSTART.md) goes from a fresh computer to a finished Quick Ad in a few steps.** Demo: see [docs/DEMO.md](docs/DEMO.md) (the video link goes there once it is recorded). Gallery: the Gallery page in the app, from [`examples/`](examples/README.md).

It is early software. One user, one machine, four content types (Ad, Social post, Video with its Shorts, and Microdrama episodes). The first full ad was produced on real credits on October 26, 2026; see `docs/VERIFICATION.md` for exactly what has and has not been tested on a real account, and `docs/TESTING.md` for the start-to-finish manual test (open weights and premium models, from a brief and from your own photos).

## What you need

Two accounts and two pieces of software. Everything else, ffmpeg included, comes down with `npm ci`.

### Accounts

- A Comfy account and API key from https://platform.comfy.org. Two ways to use it:
  - A Comfy Cloud plan with API access (the free tier does not include it). This unlocks the open-weights workflows that ship with the app: Z-Image for text to image, Qwen Image Edit for compositions, LTX 2.5 for video, and Chatterbox and Qwen3-TTS for voice-overs.
  - Or credits only, no plan, using hosted models through Comfy Router. Router models draw from the same credit balance. The starter catalog includes Nano Banana 2.1 and Nano Banana Pro for stills and Kling 3.0 Omni for clips. GPT Image 2.6 Flare and Sunburst (from text and edit), GPT Image 2 edit, and Nano Banana Pro 3 are listed in the recipe picker too. Each has one logged real run at 9:16 (December 17, 2026). Sunburst is the Quick Ad's default for images; none of the others is picked by default. A measured Nano Banana pick at 1K reserves 0.06 to 0.28 USD an image against your monthly budget, while the operator ceiling holds the top of Router's estimate (1.23 to 3.63 USD when checked on December 17) until the real cost is reported. The 0.26 USD for Nano Banana Pro from text rests on one run made with an output limit the app does not send, so a run can cost more; it then settles at the real cost and can overshoot the monthly budget. Settings lists every other Router model: switch one on and it joins the recipe pickers (FLUX by BFL, Kling, Seedance, MiniMax, Wan, LTX, Gemini and OpenAI image families have adapters today). A Quick Ad uses hosted models by default. For the other flows, whose starter defaults need a plan, Settings picks the default per step, and you can ask the assistant for a specific model on any proposal.
- An Anthropic API key for the assistant, from https://console.anthropic.com. Usage is small compared with generation. (Settings can also run the assistant through Comfy Router on your Comfy credits, with no Anthropic key.)

### Software

| Dependency | Version | Why | Install |
| --- | --- | --- | --- |
| Node.js and npm | Node 22.13 or newer (24 is fine) | Runs the app; the database uses Node's built-in `node:sqlite` | https://nodejs.org, or `brew install node`, or `winget install OpenJS.NodeJS.LTS` |
| ffmpeg and ffprobe | bundled (6.0 or newer, with `drawtext`) | Checks every generated clip, lifts voice samples, levels and mixes audio, and assembles the export; `drawtext` burns in the captions | Nothing to install: `npm ci` downloads static builds for macOS (Apple silicon and Intel), Linux (x64 and ARM), and Windows x64 through `ffmpeg-static` and `@derhuerst/ffprobe-static`. To use your own, set `FFMPEG_PATH` and `FFPROBE_PATH` (below). |
| git | any | Cloning and updating | https://git-scm.com, or `brew install git` |

The image library (`sharp`), the ffmpeg and ffprobe binaries, and everything else in `package.json` install with `npm ci` as prebuilt packages on macOS, Linux and Windows, Intel and ARM; no compiler is needed. The caption font (DejaVu Sans Bold) is bundled in `assets/fonts/`.

To check before you start, `node --version` should print v22.13.0 or higher. After `npm ci`, `node_modules/ffmpeg-static/ffmpeg -hide_banner -filters | grep drawtext` prints one line naming `drawtext`, the filter that burns in captions.

Which ffmpeg runs, first match wins: `FFMPEG_PATH` and `FFPROBE_PATH` in `.env.local`, then the bundled pair (each checked against the SHA-256 recorded for its release before it first runs; see SECURITY.md), then Homebrew's `ffmpeg-full` (if the bundled download was skipped, for example with `npm ci --ignore-scripts`), then whatever is on PATH. Settings shows the ffmpeg and ffprobe the app is using and whether captions are available, so you can confirm from the browser.

## Install

```
git clone https://github.com/DigitalSpiritTech/ai-creator-lab.git
cd ai-creator-lab
npm ci
npx ai-creator-lab
```

Those are the clone, the move into the folder, the dependency install, and the start. `npx ai-creator-lab` checks your Node version, reads `.env.local` like `npm start` does, prepares the data folder (and says which one and why), builds the app the first time (and again after `git pull` brings new code), and serves it on http://127.0.0.1:3000 (the next free port if 3000 is taken). Open that address in your browser. Options: `--open`, `--port 4000`, `--data <folder>`, `--rebuild`, `--no-build`. `npm run build` then `npm start` does the same by hand, and is the way to use `HOST` (next section). By default the app only listens on your own machine (127.0.0.1), only answers requests addressed to localhost or 127.0.0.1, and asks for no password. To use it from another computer, see the next section.

### On a network, with a password

To reach the studio from a laptop, a tablet, or a server you rent, start it on every interface and name the address people will type:

```
HOST=0.0.0.0 STUDIO_ALLOWED_HOSTS=studio.lan,192.168.1.20 npm start
```

- `HOST` is the address the server listens on (`127.0.0.1` when unset). Anything other than a loopback address turns on the app password.
- `STUDIO_ALLOWED_HOSTS` is a comma-separated list of the host names or addresses in the browser's address bar, besides localhost. A request for any other name is refused, which stops DNS rebinding. Behind a reverse proxy that keeps the app on `127.0.0.1`, list the proxy's public name here; that also turns on the password.
- The first time it starts this way, the server log prints a one-time setup code. Open the app, enter the code and choose a password (12 characters or more). From then on every page and API call needs a signed-in browser; Sign out is at the bottom of the left rail. Sessions last 30 days.
- With `HOST=0.0.0.0` and no `STUDIO_ALLOWED_HOSTS`, only localhost is accepted, so other computers get a 403; the server log says so at start and lists this machine's addresses.
- Behind HTTPS (a TLS proxy that sets `X-Forwarded-Proto: https`, with its public name in `STUDIO_ALLOWED_HOSTS`), the session cookie is marked Secure. The header is ignored when no proxy name is set. Without HTTPS the password crosses the network in the clear, so use a network you trust, or a VPN such as Tailscale.
- Forgot the password? Stop the server, delete `auth.json` from the data folder, and start again: a new setup code is printed.

### Read-only mode

`STUDIO_READ_ONLY=1` turns the studio into a viewer of its data folder: every request that could change something is refused, the chat is off, and a banner says so. It is meant for showing finished work, so it never asks for a password, even on a network: only use it on a data folder you would show to anyone who can reach the port. [docs/DEMO-DEPLOY.md](docs/DEMO-DEPLOY.md) shows how to host one.

## Settings: keys, backends, and the monthly budget

Open Settings in the left rail.

- Paste your Comfy API key and your Anthropic API key and press Save keys. The app checks them and shows which are set. Keys are stored in a file called `secrets.json` inside the data folder, with permissions 0600 (readable only by your user). They are read on the server only and are never sent to the browser, shown again, or written to logs. If you set `COMFY_API_KEY` or `ANTHROPIC_API_KEY` as environment variables instead, those win over the saved ones.
- Paid generation is off until you turn it on. Two numbers have to be above zero:
  1. The operator ceiling, `GENERATION_ALLOWANCE_USD` in a file named `.env.local` in the project folder: the most any calendar month (UTC) can spend. Copy `.env.example` to `.env.local`, set the variable to the dollar amount you are willing to spend in a month, and restart the app. Settings shows it read-only; nothing in the app can raise it.
  2. Your monthly budget in Settings (USD), with the day of the month it resets (1 to 28, at midnight UTC). Settings shows this period's dates, the budget in force, what has been spent, what is reserved by jobs in flight, and what remains, in dollars with Comfy credits beside them (210 credits per dollar). A Nano Banana image at 1K reserves its measured expected cost against this budget (0.06 to 0.28 USD) while the operator ceiling above holds Router's worst case (up to 3.64 USD) until the real cost is reported; a run that costs more than expected settles at its real cost, which can take this budget past its limit by that one run. Known gap until TASKS B36 is fixed: keep the reset day on the 1st, because on any other day these models can put up to twice the ceiling's worst case inside one budget period that spans two months.
- Spend counts in the period its cost was recorded, so a new period starts at zero. Settings warns at 50 and 80 percent of the month's budget and says when it is used up.
- With either number at zero, nothing paid runs. Proposals still show you the quote, so you can walk the flow up to the gate before spending anything.

### Backends: where recipes run

Settings, Backends lists the servers recipes run on. Comfy Cloud and Comfy Router are always there. You can add a self-hosted ComfyUI (usually through the Comfy API proxy, for example `http://127.0.0.1:8189`, or a ComfyUI on your network) or a Comfy API deployment (`https://<name>.run.comfy.app`). If you set `COMFY_BASE_URL` in `.env.local`, that server is listed too and stays the default, so an existing setup keeps running where it did.

- Adding a backend checks it right away. The app reads the server's node list (`object_info`) and compares it with every workflow: which node classes each one uses and which model files its loaders name. Checking is free and never submits anything. Press Check to do it again after you install nodes or models.
- The table under the list shows each recipe on each backend: Verified (a real run finished there; for Comfy Cloud, also the date in the catalog), Compatible (the check found everything), Unavailable with the missing node and model names, or Not checked.
- Workflows run on the default backend. Make default picks it. When the default lacks what a recipe needs, the proposal says so ("Runs on Comfy Cloud because Studio PC cannot run it (missing nodes ...)") and runs it on Comfy Cloud. If Cloud cannot run it either (no key, or Cloud lacks it too), the proposal is refused with the reason. A proposal never moves to another backend without a new proposal saying so.
- Keys are not stored per backend. Comfy Cloud, Router and deployments on Comfy's own hosts use your Comfy API key. A self-hosted ComfyUI never receives it. Runs on your own ComfyUI cost no Comfy credits, so once a check has cleared a recipe there its proposals show as free (before the first check, the recipe's usual price is reserved). A workflow that uses a partner (API) node, such as a hosted model inside the graph, is unavailable on any backend but Comfy Cloud, because it would bill the Comfy account signed in to that server, outside your budget.
- A backend with generations still running cannot be removed until they finish. On a hosted copy (judging or read-only), only Comfy Cloud and Router are offered.

## Your first ad in ten minutes

The example below uses an invented creator, Avery Lane, and an invented product, the Ridgeline 32 oz insulated bottle. Replace them with your own. Most of the ten minutes is waiting on generation; the real clicking is short.

1. Connect. Save your two keys in Settings and set a monthly budget (above).
2. New project. On Projects, create one from UGC Creator and name it, for example "Ridgeline launch". The chat opens on the left.
3. Brief. The assistant asks what you are selling, who buys it, where it will run, and the tone. It saves the brief to the Documents tab beside the chat, where you can edit it.
4. Character. Build the bible together: name, age range, look, wardrobe, voice, boundaries. Avery Lane is early 30s, warm and direct, light freckles, dark shoulder-length hair tied back, small silver hoop earrings, never hype, no health claims, no competitor names. If you already have a Character in the Library, pick it and skip ahead. A character can also be given a hosted voice for the whole ad (see One voice for the whole ad, below).
5. Face lock. The assistant proposes four 3/4-view headshots. Pick one and name the character. The rest go to the Archive.
6. Body reference. From the locked face, the assistant proposes 3/4 full-body references in neutral athleticwear. Approve one.
7. Reference sheet. For this project the assistant generates one landscape sheet from the approved face and body: a large portrait plus full-body front and back in the project's wardrobe, on a neutral grey background. Check it at full size against the checklist, then approve. Every still in the project uses it.
8. Product. Upload product photos, paste your link, and list the claims you may make. For the Ridgeline bottle: keeps drinks cold 24 hours, fits a car cup holder, dishwasher safe. It is saved to the Library as a Product.
9. Script. The assistant writes a 15 to 30 second script with a hook, problem, reveal, proof, and call to action. Beats alternate talking and b-roll; each has a line, on-screen text, a visual, and a length sized to the line (about 2.5 words per second). Talking beats say their line on camera; b-roll beats carry theirs as a voice-over, so the creator keeps talking over the footage. Edit in place; the script is versioned.
10. Shots. For each beat the assistant composes a start frame from the sheet, the product, and the setting (a bright kitchen counter by a window, a car interior, a gym bench). Approve one per beat, or give a text instruction to refine one that is close.
11. Clips. Each approved frame becomes an LTX clip at the beat's length with synchronized audio; talking beats carry the spoken line, b-roll has ambient sound only. Approve one per beat. A clip longer than the model makes in one run is a chained recording (see Long recordings, below).
12. Voice-overs. Each b-roll line is read in the creator's own voice: the app lifts a voice sample from the first approved talking clip (or you upload a recording on the character's Voice sample slot) and clones it with Chatterbox Turbo or Qwen3-TTS on Comfy Cloud, a few credits a line (Chatterbox needs a sample longer than 5 seconds; Qwen3-TTS needs the words spoken in it, which a talking clip's sample has and an uploaded recording does not, so upload more than 5 seconds). Approve one recording per beat. For one voice across the whole ad, a talking beat can take the same path: a voice recording of its line, then a clip lip-synced to it with Wan 2.2 S2V (4.8 s per run; longer lines are chained). With a hosted voice on the character, b-roll lines are read in that voice instead, with no voice sample.
13. Assemble. On the Export tab, put the clips in order and press Export 1080 x 1920. You get an MP4 with the on-screen text burned in as captions and the voice-overs mixed over their beats. Download it. It is also saved as an asset with its full source record.
14. Next piece. Start another ad in the same project, or a new project with the same character and a fresh sheet if the wardrobe changes.

Any step can also be done by hand without the chat: pick a recipe, write a prompt, generate, approve.

The brief, the character bible, the product card, and the script are documents: edit them in the Documents and Script tabs, and the assistant works from what you saved. Every save keeps the previous version. Open a document's Versions list to see who changed it and when, and press Restore to bring an earlier version back as the newest one. A restored bible keeps the locked face and body, and the next stills use it.

Every generation step shows a proposal first: the recipe, the prompt, the references, how many candidates, and the estimated cost. Nothing is submitted until you press Approve and generate (or turn on auto-approve, below). When a generation finishes, a toast just below the workspace tabs says what was made and where, for example "4 stills ready for beat 2"; its View in Shots button (or Assets, Export, Stills) opens that tab at the beat, and a failure shows the reason with the same link. The assistant's work gets the same kind of toast ("Script saved: 12 beats, 82 s" with View in Script), and a proposal waiting in the chat gets one with Review, which scrolls to its card. After eight seconds a toast shrinks to a one-line pill ("3 finished · Show") that stays until you open or dismiss it.

### Long recordings

Length is a capability of the model. LTX 2.5, MiniMax H3, and Wan 2.2 make about five seconds in one run, Kling 3.0 Omni up to 15, Wan 2.2 S2V up to 4.8. Ask for a longer talking clip (a beat's length, a voice recording longer than the beat, or "make this clip 20 seconds" in the chat) and the proposal card says how it will be made:

- In one run when the model reaches that length (Kling, the H3 multi-frame graph, a first-and-last-frame clip within its limit). LTX's own extend mode is not wired in yet, so a long LTX clip is always chained.
- As a chained recording otherwise: segments of about five seconds (on Router models, lengths the model accepts, such as two 10 s Kling runs for 20 s), each started from the last moment of the one before, the line shared out across them, stitched with a short crossfade at every seam. When the beat has an approved voice recording, that one recording is the whole clip's sound, so the voice never cuts; if it is shorter than the clip, the card says how many seconds at the end have no voice. A lip-synced clip (Wan 2.2 S2V) follows its own slice of that recording in every segment. Each seam is checked for black frames, a frozen or jumping picture, and a gap or click in the audio.

The card prices the whole recording, and the whole recording must fit your remaining budget before segment 1 starts; the rest stays reserved while it runs, so nothing else can leave it half paid. If a segment still cannot start (for example the operator ceiling was lowered), the chained recording pauses with a note and keeps what it made; submitting the same card again finishes it. A chained recording never keeps money it cannot use: a file it needs that is deleted, or five local failures in a row, end it and release what it held, and deleting a file a running one needs is refused until it finishes or is canceled. Each segment is its own durable job, so a restart picks the recording up where it stopped. The finished clip lands on the beat as one candidate; the segments go to the Archive. The project state the assistant reads lists each chained recording (segment X of N, why it paused, what the seam check found), and the seam check's finding leads the clip's prompt record on the Assets page. The proposal card does not have a Cancel button or a segment counter yet (the server side, `submit_proposal` with `cancel`, is in place). Chained recordings on H3, LTX, and Kling are tested offline; their first real runs are still to be logged in docs/VERIFICATION.md.

### Choosing the model for a step

Each step decides what the shot should show once (the beat, your character, the product, the place), and each model gets that written in its own prompt style: Nano Banana reads a descriptive paragraph, GPT Image reads labeled sections, MiniMax H3 reads its structured video format, and the open-weights models read the prompts the starter workflows were verified with. So switching models never means re-briefing.

- On a proposal card, the Recipe menu lists every model that can do this step with what you have connected (Router models you switched on in Settings included). Pick another one and the prompt is rewritten for it and the cost estimated again. The prompt is editable too, up to 8,000 characters; your edit is what runs.
- "Just this run" is the default. "Use for the rest of this project" makes that model the project's choice for this kind of step from then on. You can also say it in the chat: "use Nano Banana for product shots from now on".
- On a candidate you do not like, "Regenerate with…" proposes the same shot with another model, with the same references and the same place in the ad.

Which model a step uses, first match wins: the one you pick for this run, this project's choice, the default in Settings, the Quick Ad's hosted default (in a Quick Ad only), then the app's starter default. A project's choice never changes other projects.

### One continuous recording with b-roll cut in

The export above joins one clip per beat. The other way to build the same ad, on the Export tab's Build menu, is "Recording with cutaways": the creator says the whole script in one continuous talking recording, and the b-roll is cut over the lines it belongs to, the way an editor would cut a real UGC video. The delivery never restarts between beats.

1. Make the talking recording. One clip from the first talking beat's approved still in which the creator says every line in order, as long as the beats added up (60 s at most). Approve one. Longer than the model makes in one run, it is a chained recording like any long clip (see Long recordings above), priced as a whole on the card.
2. Transcribe the recording. A speech to text run (Fish Audio on Comfy Cloud) finds each word and when it is said, then each beat's line is placed on the recording. A transcription that heard no words is refused instead of guessed.
3. Draft the edit decision list. Each b-roll beat gets a window from its first word to the next line, and each beat's on-screen text becomes a caption over the same stretch. A beat none of whose words was heard is placed by estimate, and the list says so. The list is a document in the Documents tab ("Edit list"), with times in seconds on the recording: move a window, change where a caption starts, add or remove one, and save. Every save keeps the previous version.
4. Export. The recording's sound is kept exactly as it is, the picture in each window is that beat's approved clip, and the captions are burned in at their times. Edit the list and export again as often as you like: nothing is regenerated and nothing is spent.

If you change a beat's on-screen text in the script later, its caption follows (unless you rewrote that caption yourself). If you change a spoken line, or add or remove a beat, the recording no longer says the script: make or approve a recording again and draft the list again before exporting.

Transcription runs through the same proposal card and monthly budget as every generation. The recipe that runs is Fish Audio transcribe-2-pro on Comfy Cloud. It is a partner node, so it needs a Comfy API key in Settings and a Comfy plan with API access. It does not run on a self-hosted ComfyUI or a deployment, even when that is your default backend; the proposal says so and uses Comfy Cloud. The price is a ceiling of 0.006 USD (1.26 credits) for every started minute of the recording. On December 20, 2026 it transcribed a 17 second ad in English: 35 of 35 words with times, all four lines placed, for 0.08 credits (docs/VERIFICATION.md). Not yet verified: a recording longer than one minute, a chained recording, speech under music, any language but English, and a whole recording-with-cutaways Ad made from start to finish on a real account. Open-weights Whisper on Comfy Cloud is planned and not runnable; `list_recipes` shows it with what it is waiting for. Transcription also runs on the mock recipe (`MOCK_RECIPES=1`), which the tests and the acceptance smoke use.

In the chat, once an Ad's stills are approved and its script has a talking beat and a beat to cut to (8 beats and 60 seconds at most), the assistant offers both builds in plain words: a clip per beat, or one recording with cutaways, with what each asks you to approve. If you pick the recording, it goes one step at a time: the recording, its transcription, the edit list, a clip for each b-roll beat, then the export. With no Comfy key set it offers only the clip-per-beat build, because the recording cannot be transcribed. The app does not yet save which build you chose on the Ad (docs/TASKS.md A32); the assistant reads it from what already exists.
### One voice for the whole ad

A recording made in pieces can change voice from one piece to the next, because each piece generates its own. On December 21, 2026 a recording of four pieces did exactly that. A hosted voice fixes it: the voice is chosen once, the lines are read once, and the video follows the read.

1. Choose the voice. On the character's Library page, or on a project's Assets tab, under "Hosted voice", pick Sarah or Adrian (two stock Fish Audio voices), enter another Fish voice by its id and a name, or press Clear. Choosing spends nothing. It is separate from the voice sample, which is a recording that cloned voice-overs are made from. The assistant can set it too, but only to a voice id you give it. The app does not clone a voice through Fish Audio.
2. Make the read. With a voice chosen and a Comfy key, the lines are read by Fish Audio S3 Pro on Comfy Router, with no voice sample. On the Export tab, in the recording-with-cutaways panel, "1. The read" says every line of the Ad, in beat order, as one recording in that voice. Listen, and approve one before any video is paid for. Change a line afterwards and the approval is withdrawn: make the read again.
3. Make the recording. "2. The recording" makes the talking recording follow the approved read (LTX 2.5 audio to video by default). A read longer than one run of the model (5.04 s) is cut in its pauses into runs, and the runs are joined with hard cuts. The recording's sound is the read itself, encoded once and set to the export's voice level. If the read has no pause within a run, the cut falls at the model's limit and the card says where. You can make the recording in the video model's own voice instead by choosing an image to video model for that run; the card says it does not use the read.
4. Transcribe, edit, and export as for any recording with cutaways (above).

With a hosted voice but no Comfy key and no voice sample, the app says so and names the two ways out: a Comfy key in Settings, or a voice sample.

Verified December 22, 2026 through the app (docs/VERIFICATION.md): two reads in Sarah on Fish Audio S3 Pro, 11.00 and 11.55 s, with a pause at every line break, then a recording from the first on LTX 2.5 audio to video at 9:16, cut in the read's pauses into three runs, its sound the read. A test outside the app on December 21, 2026 drove four video runs from one read, and the words transcribed correctly. Nobody has listened to either yet, and lip sync was judged from still frames.

## A Quick Ad

For an ad in a few minutes, press Quick Ad on Projects (or ask the assistant for one). Write two lines: what you're selling, and who it's for. The studio saves the brief and a one-beat talking script, then asks for three approvals: one frame, one four-second talking clip, and the export, each on the Quick Ad tab. Every generation still shows its card in the chat and waits for Approve and generate. With a Library character (locked face) and a product with a photo linked to the project, the frame is composed from them; otherwise it is made from your two lines. Whenever a Comfy key is set, the frame and a Refine of it default to GPT Image 2.6 Sunburst and the clip to Kling 3.0 Omni, both on Comfy Router, even if you have a Cloud plan or your own ComfyUI; a model you pick for the run, for the project, or in Settings wins. If a default cannot be used (Settings' Router check no longer lists it, say), the step is refused with the reason instead of moving to Comfy Cloud. Without a key, the usual starter chain applies.

At Router's prices of December 17, 2026, one frame and one clip:

| Quick Ad | Reserved | Reserved if Router cannot price the clip | Likely cost |
| --- | --- | --- | --- |
| Frame from your two lines | about 0.59 USD | about 0.67 USD | about 0.59 USD |
| Frame composed from references | 0.96 USD | **1.04 USD** | about 0.60 USD |
| Each Refine adds | 0.40 USD | 0.40 USD | about 0.04 USD |

Reserved is what the budget must have room for when each step starts: the top of Router's estimate, or the model's ceiling when Router gives none (it gives none for a Sunburst edit). If Router prices nothing at all, a frame from text and the clip reserve 0.75 USD. A finished image settles at the credits Router reports, or at the whole reservation if it reports none. The likely cost is worked out from one measured image of each kind (the Refine from a two-reference edit) and Router's price for the clip; a whole Quick Ad on these models has not been run. [docs/QUICKSTART.md](docs/QUICKSTART.md) walks through it from a fresh install.

## A social post

Not every piece needs video. On Projects, create a project from Social Post instead of UGC Creator. A social post is a set of stills plus its copy, in up to four aspect ratios: 1:1 (square), 4:5 (feed portrait), 9:16 (story or reel cover), and 16:9 (wide).

1. Brief. Same four questions as an ad: what you promote, who it is for, where it runs, the tone.
2. Library. Reuse your Library: link Avery Lane and the Ridgeline bottle (ask the assistant, or link them from the Library). Linked characters and products are the stills' references, so the bottle and the face stay the same as in your ads.
3. Copy. On the Post tab (or in the chat) write the caption with the hook first, three to eight hashtags, a call to action, and a visual line that describes the picture, for example "The bottle in a car cup holder, morning light through the windshield." Every save is a version; the Copy history lists them and Restore brings one back.
4. Stills. On the Stills tab, press Propose stills on a ratio (start with 4:5). The proposal card appears in the chat with the recipe, the prompt, and the estimated cost, and nothing runs until you approve it there, under the same monthly budget as everything else. Approve one candidate per ratio; the others go to the Archive.
5. Export. The Export tab lists the approved still for each ratio with a Download button, and the copy as one block of text to paste (Copy text, or Download as text). Ratios without an approved still are named so you can go back for them.

Social Post is the first content type added as a plugin (`packages/content-social-post`): the app shell did not change to make room for it. See CONTRIBUTING.md, Adding a content type.

## Video Studio and Shorts

The Ad is vertical and short. For a longer piece, create a project from Video Studio instead of UGC Creator. A Video is horizontal (16:9, exported at 1920 x 1080), built around the same kind of AI creator character, and can run up to about ten minutes: at most 64 beats and 600 seconds in total. The Ad keeps its limit of 8 beats.

The flow is the Ad's, with a few additions for length. The product is optional.

1. Brief, character, face lock, body reference, reference sheet, and an optional product: the same steps and tools as an Ad, and a character in your Library carries over.
2. Script. Beats can now be an intro, a point, or an outro, and a beat can start a chapter by carrying a section title. The assistant shows an outline first and, once you agree, writes and saves the whole script in one go (chapter by chapter only when you ask, or past about 30 beats): a hook in the first 5 to 10 seconds, an intro, the chapters, and an outro with a call to action. Beats stay about 5 to 15 seconds each. The Script tab shows the total against the 600 second limit.
3. Shots, stills, clips, and voice-overs: one approved still and clip per beat, as in an Ad, but at 16:9. With more than eight beats the Shots tab groups them by chapter, with the first group open and Expand all and Collapse all buttons. The Script tab shows the total against the limits, for example "Video: 39 s of 600 s · 7 of 64 beats", and will not save past them.
4. Export. Press Export 1920 x 1080. Up to eight beats render in one ffmpeg run; a longer Video renders in groups of eight and the groups are joined without re-encoding. When the Video has at least three chapters, each at least 10 seconds long, the export record keeps YouTube chapter lines (`0:00 Why one bag`, `0:15 The fold`, and so on) that you can copy into the description. Fewer or shorter chapters give none, because YouTube would ignore them. The Export tab shows the format, plays a Video in a 16:9 frame, and has a Copy chapters button.

### Shorts

A Short is a vertical 9:16 piece cut from a Video. It lives in the same project as its Video and records which Video, which version of its script, and which beats it came from; it is not a separate project. A Short has at most 12 beats and 60 seconds. You pick the Video's beats and the order, and each beat takes one of three paths. In the app this is the Shorts tab; in the chat it is `derive_short`. Nothing is generated when you create a Short.

| Path | What it does | Cost | Trade-off |
| --- | --- | --- | --- |
| Reframe | The Video's approved clip for that beat is cropped to 9:16 at export, centered on the subject. | Free. | Keeps the performance exactly, but the crop is small: a 9:16 crop of a 16:9 clip keeps only its height (324 x 576 from an LTX clip), so it is enlarged about 3.3 times to 1080 x 1920 and looks soft. It also assumes the subject is near one spot and the shot is not wide. |
| Upscale | The clip is cropped to 9:16 locally, then sent through a video upscaler to 1080 x 1920. | Credits. | Keeps the performance and looks sharper than a plain reframe, but costs credits (about 25 for a 5 second clip). |
| Regenerate | A new vertical still is composed from the Video's approved still (same person, product, and place, recomposed for 9:16), then a new clip is made from it. | Credits. | The best framing, but it is a new rendering of the moment, so the performance and the voice are not the same as in the Video. |

For a reframe or an upscale, the app finds the subject's position in the approved still and centers the crop there. If it cannot find it, it centers on the middle of the frame and says so. Before you create the Short, the Shorts tab previews the crop box centered; Create Short then places it on the subject, and you can move it afterward (`set_reframe`, or the focus slider on the Shorts tab, which saves when you let go). The tab shows each reframed beat's source clip resolution and the stretch, and warns above 1.5 times. For an upscale beat it offers "Use the crop as is"; for a regenerate beat, "Compose vertical still" and "Make clip". Approving a different still or clip on a reframed beat ends the reframe, because the slot no longer holds the Video's clip. An asset a Short plays is in use: archiving it is blocked until the Short lets go of it.

The assistant suggests three to six strong, self-contained beats for a Short (the hook, a punchy point, the reveal), reframe where the subject is centered and the shot is not wide, and regenerate otherwise.

### Where this stands

Honest status: each kind of generation below has passed one real run (December 10, 2026, docs/VERIFICATION.md). A whole Video or Short has been made only offline with the mock executor.

- 16:9 is verified for a still on Qwen Image Edit 2511 with two references (1344 x 768) and for a clip on LTX 2.5 (1024 x 576, 5 seconds, with sound). A 9:16 recompose of that still is verified on Qwen Image Edit 2511 with three references. A 16:9 still with three references (the creator, the product, and a set photo) and 16:9 on the other video recipes have not been run; the proposal card marks such a ratio "not verified yet" and still offers it.
- Upscaling is verified on one clip: Pruna P-Video Upscale on Comfy Router took the 324 x 576 crop of an LTX clip to 1080 x 1920 with its length and sound kept, for 25 credits. It is offered whenever a Comfy key is set. Router reports no cost for it, so the app's budget counts each upscale at its ceiling (0.54 USD per 15 s of clip). The other six upscalers (three more on Router, three on Comfy Cloud, two of those open weights) stay planned, with a ceiling and what is pending. An Upscale pick always makes its local 9:16 crop and leaves it in the clip slot: approve it as it is (which equals a reframe), or press "Upscale this crop" to propose the upscale. The mock executor has an upscaler, so the tests and the acceptance smoke run the whole path without credits.
- A recording with cutaways is not available for a Video or Short longer than 60 seconds or 8 beats; the export refuses with a message pointing to the normal per-beat export (docs/TASKS.md A21).
- Aspect ratio is a property of each recipe. A recipe that cannot make 16:9 is never chosen by default for a Video, and choosing it by hand is refused by name.

More: [docs/PRODUCT.md](docs/PRODUCT.md) for the flow, [docs/MCP.md](docs/MCP.md) for deriving a Short from Claude Code, and [docs/TESTING.md](docs/TESTING.md) for the checks.

## Microdrama

A Microdrama is a vertical series: short episodes with a small cast, the dialogue cut as shot and reverse shot. Create a project from Microdrama instead of UGC Creator. The project is the series, and each episode is its own piece in it: 9:16, exported at 1080 x 1920, at most 32 beats and 180 seconds, and at most 99 episodes in a series. The example here is "The Spare Key" (invented): Avery Lane finds a key that is not hers in her mailbox, and her neighbor Jonah Pike says it is not his either.

**Made once on a real account, not yet listened to.** On December 23, 2026 a two-episode series ("The Spare Key") was made through the app on a real Comfy account for 83 credits (docs/VERIFICATION.md, task B42): a still with two people in frame from two reference sheets; reads in two stock Fish voices (Sarah and Adrian); each talking clip made from its read, one of them in two runs cut in a pause; an off-screen voice-over; and two episodes exported at 1080 x 1920 with one sound stream. Every word of both exports was heard by transcription (24 of 24 and 28 of 28), each clip's sound matched its read by waveform, and after a line change the app refused the stale clip and the export with nothing spent. What the run measured is sound against the reads by waveform and words by transcription. Nobody has listened to the voices or judged how well the mouths follow the reads, so whether a character really sounds the same from beat to beat is not yet checked by ear.

Not run on a real account: a stand-in clone and the two-voices warning, the drama director (the in-app assistant) with the real model, two speakers in one clip, and an episode near 180 seconds. Flaws to expect from that run: both people in the two-person still were in full profile; a single's eyes drifted to the lens at times; a b-roll still is still prompted in the Ad's phone-photo look; and one of Avery's reads was lower in pitch than her others in the same voice. The rest are in docs/VERIFICATION.md.

The flow, tab by tab:

1. Series. The series document: a logline, a premise, each character's role, and an outline of episodes (number, title, hook, cliffhanger). Add an episode to the outline, tie a script to its episode, or untie it. Each save is a version you can restore. A series needs no brief.
2. Assets. Link the characters (Avery Lane and Jonah Pike are Library characters like any other). The cast overview shows each one's face, body, wardrobe, reference sheet, and voice. Each character needs a locked face and body and a reference sheet in this project's wardrobe before their stills, and a voice before their lines are read.
3. Script. An episode's script, titled from the outline. Each beat says who is in frame (one or two linked characters, left to right) and who speaks. A talking beat names its speaker, and the speaker is in frame. Two people in one frame are placed from their own reference sheets. Stills and clips use a drama framing: people talk to each other, not to the camera.
4. Shots. A still for each beat. For each talking beat, "Make the read", approve it, then "Make the clip from the read" and approve that. B-roll and text-card beats get a clip, and a line on one is read off screen as a voice-over in a character's voice.
5. Export. The component export, 1080 x 1920, one clip per beat in cut order. Then "Next episode" offers the next one in the outline. An episode does not take a recording with cutaways.

### One voice per character, across the series

Each talking beat's line is read once, in its speaker's voice, and approved on its own before the beat's clip is paid for. The voice is a hosted Fish Audio voice set on the character (Sarah and Adrian are the two stock voices offered) or, without one, a clone of the character's voice sample. The clip is then made from the approved read: speech to video (LTX 2.5 audio to video by default), the read is its sound, and the clip is as long as the read. That is the design: Avery is meant to sound the same in every beat of every episode, with the same voice id behind each read. The December 23 run used one voice id per character, but nobody has listened to the reads, so the sameness is not yet checked by ear (one of Avery's reads measured lower in pitch than her others). In "The Spare Key" Avery reads in Sarah and Jonah in Adrian.

A character's approved sound is in one voice: their hosted voice when one is set, otherwise their voice sample. A read records the voice it was made in. A read in a hosted voice stays valid while that voice is the character's, even on a machine that cannot run it today; a clone of the voice sample stays valid while the sample is the same and the character has no hosted voice, or the clone was made in place of the hosted voice they have now (a stand-in). Change a beat's line, its speaker, or the character's voice, and the read is out of date, and so is the clip made from it. An approved clip that was not made from the beat's approved read is flagged as out of date, cannot be approved again, and the export refuses the episode in a sentence that names the beat and the way out (make the clip again from the approved read). A line read off screen on a b-roll or text-card beat follows the same rule: the server flags it, refuses it at approval, and refuses the export; make it again. A clip made in the video model's own voice on purpose (you name an image to video model for that run) is not flagged. An episode's still, clip, and voice each take only the kinds of card the app's own steps make; anything else is refused before it runs, and nothing else can put audio into a talking clip or a voice slot. One case is warned about and not refused: a stand-in clone and a read in the hosted voice can both match, so a character can be heard in two voices; the Export tab says so before the button and the export still runs. An episode's read card shows the script's line without an editor, and a read deleted everywhere leaves its slot empty (the clip made from it stands until you approve another). Restoring the series document to a version from before an unplanned episode's script was tied unties that script; a restore that would drop a planned episode is refused. A character with no voice at all gets its clips in the video model's own voice, which can differ from beat to beat, and the card says so.

An episode can run longer than planned, because each read sets its beat's length. Within 15 seconds of the 180-second limit as made, or past it, the app and the assistant say so. The export is not refused for length.

### What it needs

- A Comfy API key for the hosted voice (Fish Audio S3 Pro runs on Comfy Router) and, by default, for LTX 2.5 audio to video (on Comfy Cloud, so a plan with API access). The assistant needs an Anthropic key, or Settings can run it through Comfy Router.
- With no Comfy key you can still write the series, the outline, and the scripts, link characters, choose voices, and plan shots; none of that spends anything. Making stills, reads, and clips needs a backend that can run the recipes. With `MOCK_RECIPES=1` the mock recipes stand in with placeholder pictures and sound, which is how the tests and the acceptance smoke run it. A hosted voice with no Comfy key and no voice sample is refused, and the message names the two ways out. Whether a self-hosted ComfyUI can run an episode's clips has not been tried.
- It spends credits like any generation: every read, still, and clip is a proposal card you approve. The December 23, 2026 run (two episodes of three and two beats; 17 of it went on Jonah's face, body, and the two reference sheets) cost 83 credits by the balance; episode 1 cost 48 and episode 2 cost 18. The five reads cost under 1 credit together, a single still 4 to 5, and a clip made from a read about 8 for 71 frames. Exports spend nothing. The figures are in `docs/VERIFICATION.md`.

### With the assistant, and from Claude Code

In the series project's chat, the assistant works as a drama director: the series first, then one episode at a time. It never approves for you and never invents a character or a voice. Three tools are the plugin's: `microdrama_save_series`, `microdrama_add_episode`, and `microdrama_link_script`; the rest is the Ad's roster, following each beat's cast (docs/MCP.md has the details and what is refused).

More: [docs/PRODUCT.md](docs/PRODUCT.md) for the flow, [docs/TESTING.md](docs/TESTING.md) for how to check it offline and what a further real run should look at.

## Example outputs and the Gallery

`docs/examples/` holds one complete run with the open-weights starter recipes: the face and body references, the reference sheet, the product photo, two start frames, and the finished 18 second ad with voice-overs and captions. The creator and the product are invented.

The Gallery page in the app lists the examples in [`examples/`](examples/README.md), each with its brief, the recipe for every step, the Library items it uses, what it cost (settled from the credit balance before and after, never an estimate), its outputs, and its flaws. "Start from this example" creates a project with the example's brief and Library items. Examples marked "Not yet generated" are drafts waiting for a real run. `npm run gallery:build` renders the same examples as a static site in `site/`.

## What it costs

Numbers as of October 2026, observed on a real Comfy Cloud account on October 26, 2026. Check https://comfy.org/pricing/ for current plans and prices; they change.

| Step | Observed cost |
| --- | --- |
| Text-to-image still (Z-Image) | about 2 to 3 credits each |
| Composition from references (Qwen Image Edit on Cloud, or a hosted model on Router) | about 7 to 14 credits each |
| LTX 2.5 image-to-video clip, five seconds with audio | about 10 credits each |
| A complete three-beat ad, character through finished MP4 | around 60 credits |

The app converts at 210 credits per US dollar, which is the rate observed on Router and matches the entry plan's monthly rate, so a full three-beat ad is a few tenths of a dollar of generation. Expect more once you generate several candidates per step and redo a few. The entry Comfy Cloud plan with API access was about $20 a month with roughly 4,200 credits and one workflow at a time when this was written. Router models need no plan, only credits. The assistant's Anthropic usage is billed separately by Anthropic.

## The monthly budget and auto-approve

The budget is a hard stop. Before a paid job runs, the app reserves its quoted cost (the top, when Router quotes a range, or the recipe's ceiling when the model gives no quote) against what is left of this month's budget. The reservation can be far more than the run costs. A recipe without a quote asks for your explicit confirmation. Free and mock runs always pass.

When approving a proposal would go over what is left, nothing runs and a dialog shows what you have spent this month, what remains, and what this action costs. You can type an amount under "Add to this month" and generate: the extra raises the current period only, and next period starts from your monthly budget again. You can also add to this month in Settings. Neither can go past the operator ceiling; when the ceiling is what stands in the way, the dialog says so. Only a click in the app extends a month: the assistant and the MCP server cannot.

Auto-approve is a checkbox in Settings. When it is on, proposals under the budget are submitted without the Approve and generate click, and the card says so. The server still enforces the budget either way, and a proposal that would go over it still waits for you. Leave it off until you trust the prompts for your product. Submitting the same proposal twice never runs it twice.

## Your data folder

Everything lives in one folder: `.data` inside the project folder by default, or wherever `STUDIO_DATA_DIR` points. It holds the database (`studio.sqlite`), your media, your exports, `secrets.json` with your saved keys, and, once you have set an app password, `auth.json` with its hash and the signed-in sessions. To back up, stop the app and copy the whole folder. To move to another machine, copy the folder and set `STUDIO_DATA_DIR` there. Treat the copy like a password file, because it contains your keys unless you used environment variables. The folder is ignored by git.

## Starter workflows and adding your own

Twenty-three open-weights workflows ship in `packages/recipes/workflows/` (Z-Image, Qwen-Image 2512, FLUX.2 dev, Krea 2 Turbo and MiniMax H3 for stills; Qwen Image Edit 2511 and FLUX.2 dev with one to three references and the Krea 2 style reference for edits; LTX 2.5, Wan 2.2 and MiniMax H3 for text, image and first-and-last-frame video; Chatterbox Turbo and Qwen3-TTS for voice-overs cloned from a voice sample; Wan 2.2 S2V for clips lip-synced to a voice recording), each with a small sidecar file that tells the app which node inputs to fill (prompt, images, a voice sample, size, length, seed). To see what they need on Comfy Cloud, how to open one in ComfyUI, and how to add your own, read [workflows/README.md](workflows/README.md).

## Troubleshooting

- `npm start` binds to 127.0.0.1 on purpose. To open it to a network, use `HOST` and the app password (see "On a network, with a password"); do not forward the port some other way. [SECURITY.md](SECURITY.md) says what is and is not protected.
- "This host name is not one this studio answers to." Add the name or address in your browser's address bar to `STUDIO_ALLOWED_HOSTS` and restart.
- "Too many failed attempts." Attempts are checked one at a time, and ten wrong passwords or setup codes in ten minutes pause sign-in for everyone until the oldest is ten minutes old. Restarting does not clear it (the times are kept in `auth.json`); browsers already signed in keep working.

- "Paid generation is off." `GENERATION_ALLOWANCE_USD` in `.env.local` must be above zero. Restart after editing `.env.local`.
- "More than the ... left in this month's budget." Add to this month in the dialog or in Settings, raise the monthly budget, or wait for the reset day.
- Cloud workflows fail with an authorization or plan error. API access to Comfy Cloud is not part of the free tier. Use a paid plan, or use Router models, which need only credits.
- Jobs wait in a queue. On the entry plan Comfy Cloud runs one workflow at a time. The app also submits one job at a time per target and shows queue position, so a batch of candidates arrives one after another.
- The export says the FFmpeg build has no `drawtext` filter. The bundled ffmpeg has it, so this means another one is in use: Settings, Video tools names it. Remove `FFMPEG_PATH` and `FFPROBE_PATH` from `.env.local` to go back to the bundled pair, or point them at a build with libfreetype (on macOS, Homebrew's `ffmpeg-full`; the plain `ffmpeg` formula lacks it). Or export with captions switched off.
- ffmpeg or ffprobe not found. Run `npm ci` again: it downloads the bundled binaries (an install with `--ignore-scripts` skips them). Or set `FFMPEG_PATH` and `FFPROBE_PATH` in `.env.local` to the full paths of your own.
- Captions use the wrong font or the font is missing. The app bundles DejaVu Sans Bold (`assets/fonts/DejaVuSans-Bold.ttf`). To use another TTF or OTF file, set `CAPTION_FONT_PATH` in `.env.local`.
- The face does not look like a three-quarter view. The open Z-Image model ignores loose wording; the face-lock prompt states the head turn explicitly. Reject and regenerate, or edit the prompt on the proposal card.
- The product name is printed on the bottle or a second bottle appears. Add "no text or logo on the product" and "one bottle only" to the prompt and regenerate. These came up in the first full run.
- A Router result vanished. Router keeps outputs for 24 hours; the app copies them to your data folder as soon as they finish, so check the Assets page first.
- A voice-over says the sample is too short or has no transcript, fails with "ref_text is required", or "returned no speech". Chatterbox Turbo needs a sample longer than 5.0 seconds (a four-second talking clip gives about 4). Qwen3-TTS needs the words spoken in the sample: one taken from a talking clip has them, an uploaded recording has none. The app picks the one that can use your sample, greys out the other in the recipe menu with the reason, and refuses before spending when neither can. Then upload a recording longer than 5 seconds on the Assets tab, or take the sample from an approved talking clip. For a longer clip than the first approved one, ask the assistant and name the clip; a sample already set is not replaced when you approve a longer clip later.
- A provider rejected a prompt (moderation). The reason is shown on that candidate. Edit the prompt on the card, or use "Regenerate with…" to try another model.

## For developers

Stack: Next.js 16 App Router, React 19, TypeScript, Tailwind 4 with shadcn/ui, Zod 4 at every boundary, SQLite through Node's built-in `node:sqlite`, `@comfyorg/sdk` for Cloud and API deployments, direct HTTP for Router, the Anthropic SDK for the assistant, ffmpeg for assembly.

Scripts (all in `package.json`):

- `npx ai-creator-lab` (the `bin` in the root `package.json`, `apps/creator/scripts/launch.mjs`) builds when needed and serves the production build on 127.0.0.1; see Install.
- `npm run dev` starts the dev server on 127.0.0.1 (or on `HOST`, with the app password; `npm start` the same). Both go through `apps/creator/scripts/serve.mjs`, which runs Next.js on the app folder from the repository root and passes `HOST` to it as `--hostname`.
- `npm run build`, `npm start` build and serve.
- `npm run lint`, `npm run typecheck`, `npm test` are the checks. `npm run test:acceptance` runs the whole flow against the mock executor with no credits, a 10 s chained recording included. `MOCK_VIDEO=mp4` (with `MOCK_RECIPES=1`) makes the mock's clips real MP4s made with ffmpeg instead of storyboards, which chained recordings need.
- `npm run --silent mcp` starts the MCP server on stdio (see below).
- `npm run gallery:build` renders `examples/` into a static site in `site/` (GitHub Pages, through the manual `Gallery (GitHub Pages)` workflow).
- `npm run spike`, `npm run live-check`, `npm run e2e-real`, `npm run e2e-photos`, `npm run live-premium` call real providers and spend credits. They need the key, a nonzero `GENERATION_ALLOWANCE_USD`, and room in the monthly budget.
- `npm run spike:v02` runs the v0.2 spike (Krea 2 character start and the MiniMax H3 checks) under a 420-credit cap; `DRY_RUN=1 npm run spike:v02` prints the plan and its ceilings without a key or any network call. See `docs/TASKS.md` B24 and B25 for its inputs.

Where things live:

The repository is an npm workspace. Run every script from the repository root (it stays the working directory, so `.env.local`, the `.data` folder, and the workflows resolve there).

- `apps/creator/` the Next.js app: pages (Projects, Gallery, Assets, Library, Archive, Settings) in `src/app/`, the HTTP routes under `src/app/api/`, the UI in `src/components/`, and in `src/server/` storage (`store`), the typed tool set (`tools`), the assistant (`agent`), ffmpeg assembly (`assembly`: the component join in `graph.ts` and `render.ts`, take then cutaways in `cutaway.ts`, `cutaway-render.ts`, and `edl.ts`, the Shorts crop in `reframe.ts`), media, auth, and the MCP server. `src/plugins/` lists the installed plugins. `scripts/` holds the acceptance smoke, the MCP entry, and the real-provider checks.
- `packages/core/` domain contracts and Zod schemas, the pure catalog types, the spend policy, and the plugin registry.
- `packages/recipes/` the starter recipe catalog, `workflows/` (starter workflows and sidecars), Router adapters, and the per-model prompt renderers.
- `packages/executors/` the Router, workflow, and mock executors, the allowance and spend settlement, the Router and Comfy clients, the backend probe, and the chained-recording stitch and seam check (`stitch.ts`).
- `packages/ui/` the shared shadcn/ui primitives.
- `packages/content-ugc-ad/` the UGC Ad content type (its steps and workspace panels) as a plugin.
- `packages/content-video/` the Video content type (the Video Studio App) as a plugin: its steps, including Shorts, and its workspace panels. A Video and its Shorts are core content pieces of type `video` and `short`.
- `packages/content-microdrama/` the Microdrama content type as a plugin: its steps, its three tools (`microdrama_save_series`, `microdrama_add_episode`, `microdrama_link_script`), its assistant (the drama director), and the ids of its five workspace panels (Series, Script, Shots, Assets, Export). The app supplies them: the Series tab, the cast overview, and the episode export are in `apps/creator/src/components/microdrama/`, and the Script and Shots tabs are the Ad's with cast controls. An episode is a core content piece of type `episode`.
- `packages/content-social-post/` the Social Post content type as a plugin: its steps, its tools (`social_post_save_copy`, `social_post_propose_still`, `social_post_export`), its assistant, and its three workspace panels.
- `assets/fonts/` the caption font.
- `examples/` the gallery examples, each an `example.json` checked by the schema in `packages/core/src/domain/gallery.ts`.
- `tests/` offline tests with fixtures for every package.
- `docs/` the product description (`PRODUCT.md`), the plan (`PLAN.md`), the task board (`TASKS.md`), the log of every real run (`VERIFICATION.md`), the demo script (`DEMO.md`), and post drafts (`POSTS.md`).

### MCP server (Claude Code, Claude Desktop, other MCP clients)

`npm run --silent mcp` (or `node --import tsx apps/creator/scripts/mcp.ts`) starts an MCP server on stdio over the same tools the in-app assistant uses. It opens the data folder in `STUDIO_DATA_DIR` (default `.data` in the repo). Keys come from `.env.local`, which the server loads when present, or from the secrets file that Settings writes in the data folder. Run it from the repo folder. Use `--silent` with `npm run`, because npm's own banner on stdout would break the protocol.

Every tool is offered under its own name. Generating is split the same way as in the app: tools such as `propose_candidates` and `compose_still` return a proposal, and only `approve_and_generate` spends credits. That tool, and `delete_asset_everywhere`, are offered only when you start the server with `MCP_ALLOW_SPEND=1` or `MCP_ALLOW_DELETE=1`, because an MCP client has no proposal card to click; with spending allowed it is still held to the same monthly budget, capped by `GENERATION_ALLOWANCE_USD` (zero blocks every paid run), and it cannot add to a month; only a click in the app does that. Two resources let a client look at the work: `project://{id}/state` (the whole project as JSON) and `asset://{id}` (a candidate's file).

Claude Code, from the repo folder:

```sh
claude mcp add ai-creator-lab -- node --import tsx apps/creator/scripts/mcp.ts
```

Claude Desktop, in `claude_desktop_config.json`. Desktop does not start in the repo folder, so `npm --prefix` runs the script from there:

```json
{
  "mcpServers": {
    "ai-creator-lab": {
      "command": "npm",
      "args": ["--prefix", "/path/to/ai-creator-lab", "run", "--silent", "mcp"],
      "env": { "STUDIO_DATA_DIR": "/path/to/ai-creator-lab/.data" }
    }
  }
}
```

[docs/MCP.md](docs/MCP.md) has a project `.mcp.json`, the two flags in detail, and a sample Quick Ad session from Claude Code.

Read `AGENTS.md` for the working agreements before changing scope.

Branches, pull requests, and releases are described in [CONTRIBUTING.md](CONTRIBUTING.md): work happens on `feature/*` branches from `develop`, and releases are tagged on `main`.

## Credits

- ComfyUI and Comfy Cloud, Comfy Router, and the Comfy API and SDK, from Comfy Org.
- LTX 2.5 from Lightricks, for image-to-video with audio.
- Qwen Image Edit from the Qwen team at Alibaba, and Z-Image from Tongyi-MAI (Alibaba).
- DejaVu Sans Bold, the bundled caption font. Its license is in `assets/fonts/DejaVu-LICENSE.txt`.
- shadcn/ui components. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Model weights are not included in this repository. You use them through Comfy under their own licenses.

## License

MIT. See [LICENSE](LICENSE).

## Need help running this?

AI Creator Lab is maintained by Ted Darling at Digital Spirit Technology. If you would rather have it installed on your own server and connected to your Comfy account for you, you can hire Ted to do that. Get in touch at https://digitalspirittech.com/ai-creator-lab.
