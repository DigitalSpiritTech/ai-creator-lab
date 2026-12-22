# AI Creator Lab 0.3.1 (draft release notes)

Not released yet. A patch release on top of `v0.3.0` ([RELEASE-0.3.md](RELEASE-0.3.md)): dependency upgrades, the Next.js security fix first (task A22), the Quick Ad fix (task A26), new Router image models with a Seedance fix (task B31), a recording with cutaways that runs on a real account (transcription, the assistant's guidance, and the fixes its first whole run found), a gallery of six examples made on a real account, with the fixes those runs found, and one hosted voice per character, read once and followed by the recording (not yet run through the app). No database migration.

## Security

- Next.js 16.4.2 to 16.5.1 fixes seven advisories (moderate). It also ends the first-build stop listed under Known limits in 0.3.0: `npm run build` now passes on the first run.
- `cross-spawn` 7.0.6 to 7.1.2 (critical, Windows only), `hono` 4.13.14 to 4.13.26, and `@hono/node-server` 2.1.5 to 2.1.11. They come with the MCP SDK (`cross-spawn` also with shadcn and ESLint, which are development tools). The studio's MCP server runs over stdio and loads none of the three, so 0.3.0 was not exposed through them.
- `npm audit --omit=dev` reports no vulnerabilities. With development packages it reports one moderate advisory published after the upgrade (`semver`, [GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6)), not fixed here.

## Fixed

- A Quick Ad works on credits alone, as the quickstart says. With a Comfy key its frame and Refine default to GPT Image 2.6 Sunburst and its clip to Kling 3.0 Omni, on Comfy Router; before, they went to Comfy Cloud, which needs a plan.
- **This costs more if you have a Cloud plan or your own ComfyUI:** the four-second clip now reserves 0.56 USD where it reserved 0.06, a composed frame or a Refine 0.40 where it reserved 0.05, and runs that were free on your own ComfyUI use credits. Set a default in Settings or for the project to keep the old models.
- What a Quick Ad reserves at Router's prices of December 17, 2026: about 0.59 USD from text and 0.96 composed, for one frame and one clip. Each Refine reserves 0.40 more. It is not always under 1 USD: when Router cannot price the clip (0.64 reserved) the composed path is 1.04, and composed with a Refine it is 1.36, or 1.44 without a clip price.
- What it is likely to cost: about 0.59 USD from text, about 0.60 composed (well under the 0.96 reserved), and about 0.04 more for each Refine. Two whole runs from text on December 20, 2026 cost 124 and 125 credits (0.59 and 0.60 USD) by the balance; the composed figure still comes from one measured image and Router's clip price.
- When a Quick Ad's default model cannot run, the step is refused with the reason instead of switching to Comfy Cloud.
- A line or caption that is too long for a Quick Ad says so, with the limit, instead of "Something went wrong while saving your work."
- Voice-overs check the sample before spending (task A28). Chatterbox Turbo needs more than 5 seconds (no four-second clip gives that) and used to fail as "a black or empty output" and pay twice. Qwen3-TTS needs the sample's transcript and used to fail with "ref_text is required" after a switch from Chatterbox or on any uploaded recording; the transcript now comes from the sample itself on every path, cards saved before this fix included. Without a chosen model the one that can use the sample is picked and the card says why; otherwise the step is refused with the fix, and the recipe menu shows why a recipe does not fit. An upload of 5 seconds or less cannot be used by either. Audio too short to be speech fails as "returned no speech", with no automatic retry.
- The quickstart and README give the repository's clone address.
- A still made with no reference image of the character now describes them from the bible (task C14). Before, a Quick Ad whose character had no locked face drew a stranger: the frame's prompt never said who she was.
- "Start from this example" carries the example character's wardrobe into the new project (task A30).
- A Social Post can use a linked Library character's face and a product's photo that were made in another App's project (task A33). Before, its first still was refused.
- The build reads class names from the app and the workspace packages only (task A37). Before, it read the whole repository folder, and a symlink with an absolute target anywhere in it (in another checkout kept inside the folder, for example) stopped `next build` with a `WasmHash` error that came back after the build cache was cleared.

## Models

- New in the recipe picker: Nano Banana Pro 3 and GPT Image 2.6 Flare and Sunburst (from text and edit), and GPT Image 2 edit, each with one logged real run at 9:16. Sunburst is the Quick Ad's default for images; the others are never a default.
- Nano Banana models reserve a realistic amount (TASKS B34). Router's estimate for them is a range whose top, 1.23 to 3.63 USD an image, assumes the model's whole output allowance; measured images cost 8 to 36 credits. At 1K the card now reserves the recipe's expected maximum against your monthly budget (0.06 to 0.28 USD) and shows what it usually costs and Router's worst case. The operator ceiling, GENERATION_ALLOWANCE_USD, still holds the worst case for each calendar month until the run reports its cost; a budget period that spans two months is held to the ceiling amount too. If a run costs more than its expected reservation it settles at the real cost, so the monthly budget can be overshot by that run. That is likelier for Nano Banana Pro from text: its 0.26 USD rests on one run made with an output limit the app does not send. The card no longer calls a range's top "About" (D16).
- Switching builds: a Nano Banana card admitted on a `develop` build from between B34 and its fix does not resubmit on this one ("already used for a different generation"). No released version is affected.
- GPT Image 2 and later offer 9:16, 16:9, and 4:5.
- Seedance 2.5 from a first frame sends an adaptive ratio, which is the only one Router accepts there. Before, every such request was one Router refuses.

## One voice per character

On December 21, 2026 a chained recording changed voice from segment to segment, because each segment generated its own (docs/VERIFICATION.md, rows of December 21). A character can now have one hosted voice, the lines are read once in it, and the recording follows that read.

**Verification status.** Nothing in this section has had a live run through the app. Fish Audio S3 Pro (`router-fish-s3-pro`) and LTX 2.5 audio to video (`ltx-2.5-a2v`) are unverified recipes, and their cards say so. One logged run through the app, with the maintainer's approval, is still to come (tasks B35 and B41 stay open until then). A test outside the app on December 21 (docs/VERIFICATION.md, 12:41) showed the approach works: one Fish read drove four LTX segments, and the words transcribed correctly. Nobody had listened when that row was written, and lip sync was judged from still frames. Not tested live: whether Fish pauses at a paragraph break (the test joined lines with spaces); if it does not, cuts fall at the model's limit and the card says where. There is no voice cloning through Fish Audio (task B33 is not scheduled).

- A hosted voice on the character (A39, D21). A Library character holds a Fish Audio voice by its id and the name you know it by, beside its voice sample, which stays what cloned voice-overs are made from. Set it on the character's Library page or a project's Assets tab ("Hosted voice": Sarah, Adrian, or another Fish voice by id and name; Clear), or with `set_character_voice`, which spends nothing and works without `MCP_ALLOW_SPEND`. The assistant sets only a voice id you give it. Saving or restoring the bible, linking the character, starting a project from it, archiving and restoring it, and deleting its voice sample all keep it.
- Voice-overs in that voice (A40). With a hosted voice and a Comfy key, `generate_voice_over` proposes Fish Audio S3 Pro on Comfy Router, sends the voice id, and uses no voice sample; a model you choose for the run, then the project's choice, still come first. Without a hosted voice nothing changes. Choosing Fish for a character without one is refused with the fix. With a hosted voice, no Comfy key, and a voice sample, the card says the hosted voice cannot run and clones the sample instead. With a hosted voice, no Comfy key, and no voice sample, the step is refused, naming the voice, the missing key, and the two ways out: a Comfy API key in Settings, or a voice sample (A43).
- The read (A40, D22). `generate_voice_over` with `read` true reads every line of the Ad, in beat order, as one recording in one voice, each line its own paragraph so the voice can pause. It is proposed and approved on its own (`approve` kind `read`) before any video is paid for. When a line changes, the approval is withdrawn, and a read of the old lines is refused at approval and by `generate_take`, naming the beats that changed. The Export tab's recording-with-cutaways panel shows it as "1. The read".
- The recording made from the read (A41, D22). With a read approved, `generate_take` makes the talking recording follow it with LTX 2.5 audio to video by default (after a model you choose and the project's choice), shown as "2. The recording". A read longer than one run (5.04 s) is cut in its pauses into the fewest runs the model allows, none shorter than a second; where no pause falls within a run, the cut is made at the limit and the card says where. Each run starts from the last frame of the one before and keeps its slice of the read; they are joined with hard cuts. The recording's sound is the read itself, encoded once to AAC at the export's voice level (-20 LUFS, true peak at or under -1.5 dBTP) with one gain for the whole read. The whole recording is reserved before run 1, and a black run is retried once. Transcription, the edit list, and the cutaways export take it as they take any recording.
- The prompt (C18, C19). Each run of a recording made from a read gets the prompt the December 21 test verified, word for word: the start image, the person talking naturally with the mouth following the voice, the sentence that keeps the product's shape when the Ad has a product, and the framing. It names no words and adds no continuity sentences. Whether naming the heard words helps is untried (task C20, not scheduled).
- The recording in the video model's own voice (A42). While a read is approved, choosing an image to video model for the run makes the recording the way it was made before reads. The card says it does not use the read, and the read stays approved. The panel offers it as "Make it in the model's own voice instead" and offers "Make the recording from the read" again afterwards (D22, D23).
- Without an approved read, `generate_take` makes the recording as before. With a hosted voice set, its card says the recording will carry the video model's own voice and that a read can be made first. A read or recording card made before a line changed is refused at submit, before anything is reserved or sent, naming the beats that changed (A44).
- The assistant (C18). It proposes the read first, waits for your approval, then proposes the recording. It never invents a voice id and says plainly when a recording would be made without a voice. The project state it reads carries the read, whether it still matches the script, the voice, and whether the approved recording came from a read.
- The read's card says "Sent as written" (D23): the text goes to Fish as it is, in no model's style.
- Review fixes (A44). A long read with frequent pauses is no longer refused when it fits in 13 runs: some cuts are then made at the model's limit, and the card names each one and why. A read within one run of the model is one run: up to 121 frames (about 5.04 s) for LTX 2.5 audio to video. The read's card says that a recording made from a read is at most 60 s, with the script's planned length. The project state names the voice of the read an approved recording was made from, even after a later read in another voice is approved. A voice id is 1 to 64 letters, digits, underscores, or hyphens everywhere.
- Switching builds: a build from before this change (0.3.0, or an earlier 0.3.1 build) cannot read the records this section adds, and where it fails reaches past one project. A character with a hosted voice makes it fail to open the Library and every project the character is linked to, and an Ad with a read makes it fail to open that project. Either one also breaks archive, restore, delete everywhere, and the usage list for every asset in the studio, because those read every character and every Ad. A read, or any voice-over made with Fish Audio, breaks that project's jobs list. It also stops every generation in the studio and the Settings page, because the spending check reads every job. A recording made from a read breaks that project's jobs list. Clearing the voice does not undo this, because the jobs stay. To go back to an older build, use a copy of the data folder made before any of these were created. Data without a hosted voice, a read, or a Fish voice-over is saved as before and still opens there.

## Gallery

- Six examples made on a real account are in `examples/`, in the app's Gallery page, and on the static site: a Quick Ad (125 credits), an Ad from an empty Library (61), a 16:9 Video (50.52), a Short cut from it (63.69), a Social Post in four ratios (22), and an Ad built as a recording with cutaways (91). Each shows its outputs, the models used, what it cost by the credit balance before and after, and what is wrong with it. The creator and the products are invented.
- Nobody has listened to the examples yet. Every check of their sound was a transcription (the words, in order) or a measurement, so how the voices sound is not known.
- Outputs show in their own shape, in the app and on the static site: a 16:9 Video is no longer letterboxed into a 9:16 box, and the static page fits a phone (task D18).

## Recording with cutaways

0.3.0 shipped the second way to build an Ad (one continuous talking recording with b-roll cut in) with no transcription recipe that could run. Now it runs end to end.

- Transcription runs: `transcribe_take` uses Fish Audio transcribe-2-pro on Comfy Cloud. It needs a Comfy API key and a Comfy plan with API access; open-weights Whisper stays planned. A run reserves 0.006 USD for each started minute, and the four measured runs cost 0.02 to 0.11 credits for 4 to 21 seconds of sound (docs/VERIFICATION.md, December 20 and 21, 2026). The script's lines are not sent to Fish; they line the beats up with the heard words afterwards.
- The assistant offers both builds once every still of an Ad of up to 8 beats and 60 seconds is approved, and walks the recording path: the recording, its transcript, the edit list, the b-roll clips, the export. When transcription cannot run (no Comfy key, or a self-hosted setup only) it offers only one clip per beat and says what is missing, also before a recording is approved. A recording with no sound is no longer sent to a transcription that refuses it.
- One answer to "can this install transcribe?" for the assistant, the tool, and the recipe list (`transcriptionAvailability`).
- Fixed: the edit list could not be drafted for a real recording. A recording is a whole number of frames, so its length is rarely a whole number of milliseconds (370 frames at 24 fps is 15.416667 s), and the draft rounded its last caption past the end. Every time in a list is now kept to the millisecond and never past the recording (task A35).
- Fixed: the edit list editor in the Documents panel shows and saves times to the millisecond. Before, a list drafted from a real recording could not be saved from the panel, and saving an unchanged list moved its times (task D19).
- Fixed: the editor refuses a bad row itself, names the field, and marks it: a caption with no text, an end that is not after its start, a window under half a second, overlapping rows, or a beat in two windows. Before, these came back from the server as raw validation text with no field marked (task D20).
- The first whole run on a real account (December 21, 2026): a four-beat, 15-second Ad from a chained recording of four segments, 28 of 28 words transcribed, two b-roll windows, four captions, and an export whose sound is the recording's own. It cost 91 credits with two recordings made. It is in the gallery as `ridgeline-three-things`, with its flaws.

Known limits of a chained recording made without a read, from that run: each segment is its own model run with its own generated voice, so the voice can change at a join (measured: the last line 7 dB quieter than the first, the pitch moving from line to line; nobody has listened yet), the sound falls to digital silence between lines, and the stitcher reports a gap and a click at each join. The lines are shared out across the segments by word count, so a line can straddle a join (task C17, open for this path; a recording made from a read is cut in the read's pauses instead, see One voice per character). A recording over a minute, speech under music, and languages other than English have not been run.

## Upgraded

| Package | From | To |
| --- | --- | --- |
| next, eslint-config-next | 16.4.2 | 16.5.1 |
| @anthropic-ai/sdk | 0.99.0 | 1.20.0 |
| @comfyorg/sdk | 0.5.0 | 0.7.0 |
| lucide-react | 1.60.0 | 1.91.0 |
| tailwindcss, @tailwindcss/postcss | 4.3.3 | 4.3.5 |
| radix-ui | 1.8.1 | 1.8.4 |
| shadcn | 4.22.1 | 4.24.1 |
| cn | 0.5.0 | 0.5.2 |
| sharp | 0.35.5 | 0.35.6 |
| tsx | 4.23.15 | 4.23.16 |
| @types/node | 26.6.5 | 26.6.12 |
| @types/react | 19.3.0 | 19.3.3 |

- The assistant with an Anthropic key now calls API version 2026-10-21 and sends the key as `Authorization: Bearer` instead of `x-api-key`. A proxy set with `ANTHROPIC_BASE_URL` that reads `x-api-key` must read `Authorization` instead. A reply that sends nothing for five minutes now ends with an error. The SDK is licensed Apache-2.0 from 1.0 on. The assistant through Comfy Router is unchanged.
- Two icons were redrawn upstream: archive restore and send.
- Next.js upgrade reminders are off (`experimental.agentUpgrade: false`), so `npm run dev` does not write upgrade instructions into `AGENTS.md`. Run `npm audit` to see security advisories.
- Two new offline tests run the real Anthropic and Comfy SDK clients against a local server (`tests/agent-anthropic-client.test.ts`, `tests/executor-comfy-sdk.test.ts`).

## Not upgraded

- ESLint stays at 9.39.5 (npm marks it as no longer supported). Three plugins that come with `eslint-config-next`, `eslint-plugin-react`, `eslint-plugin-import`, and `eslint-plugin-jsx-a11y`, do not accept ESLint 10 at their latest releases, so installing it means overriding their peer ranges (task A24).
- TypeScript stays at 6.0.3. `typescript-eslint` accepts versions below 6.1 only and stops with an error on 7, so lint cannot run. One test also reads source through the compiler API, which 7.0 does not ship (task A25).
- Replacing ESLint with Oxlint would remove both blocks. It was tried and works, but it is not in this release: this is a security and dependency update, and a new linter changes which rules guard the code. Oxfmt, a formatter, was left out too: nothing here needs it, and its first run would rewrite most source files. The reasons and the trial are in [PLAN.md](PLAN.md), 2026-12-13.
- `ffmpeg-static` stays pinned at 5.2.0: the Linux build in 5.3.0 has no `drawtext`, which the captions need.

## Known limits

The limits in the 0.3.0 notes still apply, except the first-build stop. On the new versions, one real assistant turn, the free backend checks, and one image on Comfy Cloud passed (docs/VERIFICATION.md, 2026-12-13). The Router image and voice calls of 2026-12-17 ran on the new Comfy SDK from the comparison script. A whole Quick Ad on its new defaults ran from a fresh clone on December 20, 2026, and the six gallery examples ran through the app's tools on December 20 and 21 (docs/VERIFICATION.md). What those runs found and this release does not fix: a Short's automatic crop focus can miss the subject, so set the focus by hand and look at the crop before an upscale (task A34); and a talking beat's still can show a phone or a tripod, which a text-guided edit removes (task C16).

## Upgrading from 0.3.0

Run `npm ci`, then `npm run build`. Node 22.13 or newer, as before.
