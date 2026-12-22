# AI Creator Lab: product description

Working name. Rename freely; nothing in the code should depend on it.

## One paragraph

AI Creator Lab is an open-source studio for creators who make short vertical content around a single product. It runs on your own computer or server and generates on your own Comfy account (Comfy Cloud, Comfy API, or Comfy Router), so there is no middleman and no per-seat platform fee. A built-in assistant walks you from "here is what I'm selling" to a locked AI creator character, a script, the shots, and a finished 1080 x 1920 ad. Everything you approve is kept in a Library you can reuse in the next piece of content.

## Vocabulary

- Workspace: everything on this install. Single user for now.
- App: a guided way of working. The first App is UGC Creator; the second is Social Post; the third is Video Studio. A Microdrama App comes later.
- Project: one effort created from an App, for example "Bottle launch, October". A project holds its own assets, scripts, and content pieces, and links to Library items.
- Library: named, approved things you reuse across projects. Three types for now: Character (bible plus face and body references), Product (name, link, claims, images), Set (a location with reference images). Library replaces what other tools call elements or canon.
- Assets: every generated or uploaded file, with where it came from. Filter by type, project, recipe, or approval.
- Archive: assets you rejected or retired. Restorable. "Delete everywhere" is a separate, confirmed action that removes the file and breaks every reference to it.
- Quick Ad: a shorter way to make an Ad: two lines (what you sell, who it's for), one composed frame, one talking clip, and the export, with three approvals. Same Ad, shots, and export as the full flow. With a Comfy key it defaults to hosted models (GPT Image 2.6 Sunburst for the frame and Refine, Kling 3.0 Omni for the clip), so credits alone are enough. The budget has to cover what each step reserves, which can be more than it costs.
- Gallery: finished examples with their brief, recipes, Library items, cost from the credit balance, outputs, and flaws; any one can start a new project. Drafts are "not yet generated".
- Content piece: the thing you are making inside a project. Four types for now: Ad (made in UGC Creator), Video and Short (made in Video Studio), and Social post (made in Social Post: stills in 1:1, 4:5, 9:16, and 16:9 plus the caption, hashtags, and call to action, no video). Each content type is a plugin. A Video is horizontal (16:9, 1920 x 1080), up to 64 beats and 600 seconds; a Short is vertical (9:16, 1080 x 1920), up to 12 beats and 60 seconds, cut from a Video in the same project.
- Reference sheet: a single landscape image, made per project from a Library character's face and body references, showing a dominant portrait plus full-body front and back views in that project's wardrobe on a neutral grey background. Once approved it is the one character reference every still in the project uses, and the reference that video models with a reference mode will read later.
- Hosted voice: a voice a Library character is read in, chosen by its Fish Audio id and a name (two stock voices are offered, Sarah and Adrian, or another by id). It spends nothing to choose, is separate from the voice sample, and is not a clone.
- Read: every spoken line of an Ad, in beat order, as one recording in the character's voice, approved before any video is made from it. It is not a script or a recording of the creator; "recording" is the talking video.
- Script: the plan for a content piece, saved and versioned as an asset. Beats are talking, b-roll, or text card.
- Shot: one beat's production: candidate stills, an approved still, candidate clips, an approved clip.
- Recipe: a concrete way to fulfill a capability, either a hosted model or a workflow with a slot map.
- Capability: what a step needs: text to image, image edit with references, image to video, first and last frame to video, video upscale, and more later. A recipe also declares which aspect ratios it can make (16:9, 9:16, 1:1, and so on) and which of them a real run has verified.
- Chapter: a run of beats under one section title in a Video's script. The export lists chapters as YouTube chapter lines when there are at least three, each at least 10 seconds long.
- Short path: how a picked beat of a Video becomes part of a Short: reframe (crop the Video's clip to 9:16 at export), upscale (crop it, then enlarge it with a video upscaler), or regenerate (a new vertical still and clip).

## Navigation

Left rail: Projects, Gallery, Assets, Library, Archive, Settings. Inside a project: Chat (left), Workspace (right) with the content type's tabs: for an Ad, Documents, Script, Shots, Assets, Export, and Quick Ad; for a Video, Documents, Script, Shots, Assets, Export, and Shorts; for a Social post, Post, Stills, and Export. Projects offers New project per App and Quick Ad.

Settings: Comfy API key, Anthropic API key, monthly budget in USD with a reset day (add to this month when a step needs more; the operator ceiling `GENERATION_ALLOWANCE_USD` is shown read-only), default recipe per capability, data directory, theme.

## The UGC Creator flow as the user experiences it

1. Connect. Paste a Comfy API key and an Anthropic key. The app checks both and shows the Comfy plan and credit balance. Set a monthly budget.
2. New project from UGC Creator. Name it. The chat opens.
3. Brief. The assistant asks what you are selling, who buys it, where it will run, and the tone. It saves a brief card you can edit.
4. Character. The assistant builds a character bible with you: name, age range, look, wardrobe defaults, voice, backstory, boundaries. If you already have a Character in the Library, you pick it and skip ahead. A hosted voice can be chosen for the character here or later (see step 12).
5. Face lock. The assistant proposes four 3/4-view headshots. You pick one and name the character. The rest go to Archive. This image becomes the identity reference for everything after.
6. Body reference. From the locked face, the assistant proposes 3/4 full-body references in neutral athleticwear. You approve one. Wardrobe changes later start from this.
7. Reference sheet. For this project, the assistant picks a wardrobe from the bible (or you name one) and generates a character reference sheet from the approved face and body: a large portrait, full-body front, and full-body back, same identity in every panel, neutral grey background. You inspect it at full size against a short checklist and approve it. It becomes the single character reference for every still in this project.
8. Product. Upload product photos, paste the link, list the claims you are allowed to make. Saved as a Product in the Library.
9. Script. The assistant writes a 15 to 30 second script with a hook, problem, reveal, proof, and CTA. Beats alternate talking and b-roll. Each beat has a spoken line, on-screen text, a visual, and a length. You edit in place; the script is versioned.
10. Shots. For each beat the assistant composes a start frame from the reference sheet, the product, and the setting. You approve one per beat. Refine with a text instruction when a frame is close but not right.
11. Clips. Each approved frame becomes a five-second LTX clip with synchronized audio; talking beats carry the spoken line. You approve one clip per beat.
12. Assemble. The app joins approved clips in script order into a 1080 x 1920 MP4 with the on-screen text burned in. Download it. The ad is saved as an asset with its full source record.
    Another way to build the same ad is a recording with cutaways, on the Export tab's Build menu: one continuous talking recording of the whole script, transcribed, with the b-roll cut over it from an editable edit list. Once the stills are approved, the assistant offers both builds in plain words and says what each asks you to approve; if you pick the recording it walks the steps one at a time (the recording, its transcription, the edit list, a clip for each b-roll beat, the export). It is for an Ad of up to 8 beats and 60 seconds. Transcription is Fish Audio transcribe-2-pro on Comfy Cloud, so it needs a Comfy API key in Settings and a Comfy plan with API access; with no key the assistant offers only the clip-per-beat build. Verified December 20, 2026 on a 17 second recording, and as a whole Ad with a chained recording on December 21 and 22 (docs/VERIFICATION.md); a recording over a minute is not verified yet.
    One voice for the whole recording (a hosted voice on the character, and a Comfy key): on the Export tab's recording panel, "1. The read" makes every line as one recording in that voice, and you approve it before any video is paid for; "2. The recording" then makes the talking video follow it, in runs of at most 5.04 s cut in the read's pauses and joined with hard cuts, so the voice does not change from run to run. Changing a line withdraws the read's approval. A recording can still be made in the video model's own voice by choosing an image to video model for that run. Verified through the app on December 22, 2026 (docs/VERIFICATION.md), with Fish Audio S3 Pro for the read and LTX 2.5 audio to video for the recording; nobody has listened to the result yet. Fish Audio does not clone a voice here.
13. Next piece. Start another ad in the same project, or a new project with the same character and a fresh sheet if the wardrobe changes.

Any step can be done manually without the chat: pick a recipe, write a prompt, generate, approve.

## The Video Studio flow as the user experiences it

Steps 1 to 8 are the UGC Creator flow's, with a Video Studio project in place of a UGC Creator one; the product step is optional. The differences start at the script. Example: Avery Lane explains how to pack a carry-on for a week.

1. Script. The assistant drafts an outline first and waits for the person's OK, then writes the whole script and saves it at once. It goes chapter by chapter only when asked, or when the script runs past about 30 beats, saving each later chapter after the earlier ones without resending them. If a reply is cut off at the assistant's output limit, the chat says so instead of going quiet. A Video has a hook in the first 5 to 10 seconds, an intro, chapters, and an outro with a call to action. A beat that opens a chapter carries a section title ("Why one bag", "The fold", "Packing order"). Beat types stay talking, b-roll, or text card, with intro, point, and outro added to the purposes. Beats are about 5 to 15 seconds; the total is at most 64 beats and 600 seconds, and the Script tab shows it against the limits ("Video: 39 s of 600 s · 7 of 64 beats") and will not save past them.
2. Shots, stills, and clips. One beat's production is the same as an Ad's, at 16:9. With more than eight beats the Shots tab groups them by chapter, with the first group open and Expand all and Collapse all buttons. Voice-overs read b-roll lines in the creator's cloned voice, as in an Ad.
3. Assemble. The app joins the approved clips in cut order into a 1920 x 1080 MP4 with the captions burned in. Up to eight beats go through one ffmpeg run; a longer Video is rendered in groups of eight and the groups are joined without re-encoding. The export keeps its chapters as lines to paste into the video description (the Export tab shows the format, plays the Video in a 16:9 frame, and lists the chapters, such as `0:00 Intro`, with a Copy chapters button). A Video longer than 60 seconds or 8 beats is not exported as a recording with cutaways yet.
4. Shorts. On the Shorts tab, pick the Video and tick the beats to cut (each shows its approved still and its length; the running total stays at 60 seconds or less), put them in order, and choose a path for each. Creating the Short generates nothing.
   - Reframe: the Video's approved clip is cropped to 9:16 at export, centered on the subject found in the approved still, with a focus slider to move it. Free. Needs an approved clip. Softer than the original, because the crop is small; the Shorts tab shows the source clip's resolution and the stretch factor, and warns above 1.5 times. Before creation the crop box is previewed centered; Create Short finds the subject and places it, and the focus slider appears after creation. An upscale beat offers "Use the crop as is", a regenerate beat "Compose vertical still" and "Make clip".
   - Upscale: the clip is cropped to 9:16 locally, then enlarged to 1080 x 1920 by a video upscaler. Credits, through a proposal card like any generation. Keeps the performance. The one runnable upscaler (Pruna P-Video Upscale on Comfy Router, whenever a Comfy key is set) is proposed with "Upscale this crop"; otherwise, or whenever you prefer, the crop waits in the clip slot and can be approved as it is.
   - Regenerate: a new vertical still is composed from the Video's approved still (the same person, product, and place, recomposed for 9:16), then a new clip is made from it. Credits. The best framing, a new rendering of the moment.
5. Finish the Short. Beats on the reframe path are done as soon as they are created. Upscale and regenerate beats need their still or clip approved like any shot. Export 1080 x 1920 from the Export tab with the Short selected. The Short's beats are renumbered from 1 in the order you picked them, with its own script, and a voice-over approved on the Video's beat comes along.

A Short records the version of the Video's script it was cut from. A reframed beat holds the same assets as the Video's beat (nothing is copied), so an asset a Short plays cannot be archived while it is in use.

## Example persona and product for docs, tests, and the demo

Use these invented details everywhere an example is needed. Do not use any real or private creator.

- Character: Avery Lane, early 30s, warm and direct, light freckles, dark shoulder-length hair usually tied back, small silver hoop earrings, speaks like a friend recommending something, never hype. Boundaries: no claims about health outcomes, no competitor names.
- Product: the Ridgeline 32 oz insulated bottle (invented), affiliate link placeholder, claims allowed: keeps drinks cold 24 hours, fits a car cup holder, dishwasher safe.
- Set: a bright kitchen counter by a window; a car interior; a gym bench.
- Second character, for examples with two people (Microdrama): Jonah Pike (invented), late 30s, dry and unhurried, short brown hair, a trimmed beard, a faded green field jacket. In examples he is Avery's neighbor across the hall.
- Series, for Microdrama examples: "The Spare Key" (invented). Avery finds a key that is not hers in her mailbox, and Jonah says it is not his either.

## What the user pays

Comfy Cloud Standard plan for API access (about $20 a month, roughly 4,200 credits a month, one workflow at a time) plus optional credit top-ups. Router models use the same credits and need no plan. Anthropic usage for the assistant is small compared with generation. The README states these numbers as "at the time of writing" and links to Comfy's pricing page.

## Maintainer section (README, bottom)

Heading: "Need help running this?" Body: AI Creator Lab is maintained by Ted Darling at Digital Spirit Technology. If you would rather have it installed on your own server and connected to your Comfy account for you, you can hire Ted to do that. One link to the contact page `https://digitalspirittech.com/ai-creator-lab` (confirmed; the page is built separately). Three sentences, nothing more; the project speaks for itself and this section is the only place the maintainer is mentioned.

## Demo outline (two minutes)

0:00 the problem and the promise in one sentence; 0:10 settings with keys and monthly budget; 0:20 brief and bible in chat; 0:40 face lock with four candidates, pick and name; 0:50 the reference sheet; 0:58 product card; 1:05 script with beats; 1:20 approved frames; 1:35 LTX clips playing with audio; 1:50 assembled ad playing; 1:58 repo link.
