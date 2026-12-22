# AI Creator Lab: product description

Working name. Rename freely; nothing in the code should depend on it.

## One paragraph

AI Creator Lab is an open-source studio for creators who make short vertical content around a single product. It runs on your own computer or server and generates on your own Comfy account (Comfy Cloud, Comfy API, or Comfy Router), so there is no middleman and no per-seat platform fee. A built-in assistant walks you from "here is what I'm selling" to a locked AI creator character, a script, the shots, and a finished 1080 x 1920 ad. Everything you approve is kept in a Library you can reuse in the next piece of content.

## Vocabulary

- Workspace: everything on this install. Single user for now.
- App: a guided way of working. The first App is UGC Creator; the second is Social Post; the third is Video Studio; the fourth is Microdrama.
- Project: one effort created from an App, for example "Bottle launch, October". A project holds its own assets, scripts, and content pieces, and links to Library items.
- Library: named, approved things you reuse across projects. Three types for now: Character (bible plus face and body references), Product (name, link, claims, images), Set (a location with reference images). Library replaces what other tools call elements or canon.
- Assets: every generated or uploaded file, with where it came from. Filter by type, project, recipe, or approval.
- Archive: assets you rejected or retired. Restorable. "Delete everywhere" is a separate, confirmed action that removes the file and breaks every reference to it.
- Quick Ad: a shorter way to make an Ad: two lines (what you sell, who it's for), one composed frame, one talking clip, and the export, with three approvals. Same Ad, shots, and export as the full flow. With a Comfy key it defaults to hosted models (GPT Image 2.6 Sunburst for the frame and Refine, Kling 3.0 Omni for the clip), so credits alone are enough. The budget has to cover what each step reserves, which can be more than it costs.
- Gallery: finished examples with their brief, recipes, Library items, cost from the credit balance, outputs, and flaws; any one can start a new project. Drafts are "not yet generated".
- Content piece: the thing you are making inside a project. Five types for now: Ad (made in UGC Creator), Video and Short (made in Video Studio), Social post (made in Social Post: stills in 1:1, 4:5, 9:16, and 16:9 plus the caption, hashtags, and call to action, no video), and Episode (made in Microdrama). Each content type is a plugin. A Video is horizontal (16:9, 1920 x 1080), up to 64 beats and 600 seconds; a Short is vertical (9:16, 1080 x 1920), up to 12 beats and 60 seconds, cut from a Video in the same project; an Episode is vertical (9:16, 1080 x 1920), up to 32 beats and 180 seconds, one of at most 99 in a series.
- Reference sheet: a single landscape image, made per project from a Library character's face and body references, showing a dominant portrait plus full-body front and back views in that project's wardrobe on a neutral grey background. Once approved it is the one character reference every still in the project uses, and the reference that video models with a reference mode will read later.
- Hosted voice: a voice a Library character is read in, chosen by its Fish Audio id and a name (two stock voices are offered, Sarah and Adrian, or another by id). It spends nothing to choose, is separate from the voice sample, and is not a clone.
- Read: every spoken line of an Ad, in beat order, as one recording in the character's voice, approved before any video is made from it. It is not a script or a recording of the creator; "recording" is the talking video.
- Series: a Microdrama project. It holds a series document (a logline, a premise, the cast's roles, and the outline) and its episodes, and no brief or product.
- Episode: one piece of a series, 9:16, up to 32 beats and 180 seconds, numbered in the series. Its title is the outline's.
- Outline: the series document's list of episodes in order, each with its number, title, hook (the first three seconds), cliffhanger (how it ends), an optional synopsis, and the script tied to it once there is one. Tying a script to its outlined episode comes before planning its shots; untying keeps the script.
- Cast: the characters linked to a series, each with a role in the series document, a face, a body, a wardrobe, a reference sheet for this project, and a voice.
- In frame: the one or two linked characters a beat shows, left to right. Speaker: the one linked character who says the beat's line. A talking beat of an episode names its speaker, and the speaker is in frame. A b-roll or text-card beat's line is read off screen.
- Read (in an episode): one talking beat's line, said once in its speaker's voice and approved on its own before the beat's clip is made from it. Not the same as an Ad's read, which is every line of the Ad as one recording.
- Off-screen voice-over: the line of a b-roll or text-card beat in an episode, read in a character's voice (the beat's speaker, or the project's first character when it names none) and mixed over the clip at export.
- Out of date: a read, a clip made from it, or an off-screen voice-over that no longer matches its beat: the line, the speaker, or the speaker's voice changed since it was made, or the clip was not made from the beat's approved read. The server says which and what to do; an out-of-date item cannot be approved, and the export refuses the episode while an approved one is out of date.
- Script: the plan for a content piece, saved and versioned as an asset. Beats are talking, b-roll, or text card.
- Shot: one beat's production: candidate stills, an approved still, candidate clips, an approved clip.
- Recipe: a concrete way to fulfill a capability, either a hosted model or a workflow with a slot map.
- Capability: what a step needs: text to image, image edit with references, image to video, first and last frame to video, video upscale, and more later. A recipe also declares which aspect ratios it can make (16:9, 9:16, 1:1, and so on) and which of them a real run has verified.
- Chapter: a run of beats under one section title in a Video's script. The export lists chapters as YouTube chapter lines when there are at least three, each at least 10 seconds long.
- Short path: how a picked beat of a Video becomes part of a Short: reframe (crop the Video's clip to 9:16 at export), upscale (crop it, then enlarge it with a video upscaler), or regenerate (a new vertical still and clip).

## Navigation

Left rail: Projects, Gallery, Assets, Library, Archive, Settings. Inside a project: Chat (left), Workspace (right) with the content type's tabs: for an Ad, Documents, Script, Shots, Assets, Export, and Quick Ad; for a Video, Documents, Script, Shots, Assets, Export, and Shorts; for a Social post, Post, Stills, and Export; for a Microdrama episode, Series, Script, Shots, Assets, and Export. Projects offers New project per App and Quick Ad.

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

## The Microdrama flow as the user experiences it

Example: the series "The Spare Key". Avery Lane (stock voice Sarah) finds a key that is not hers in her mailbox, and her neighbor Jonah Pike (stock voice Adrian) says it is not his either. Status: built and checked offline only. Nothing here has been made on a real account yet (docs/TASKS.md B42, which needs the maintainer's approval), so no sentence below says an episode has been generated for real.

1. Create a project from Microdrama. The workspace opens on the Series tab. A series needs no brief and has no product step.
2. Series tab. Write the logline and the premise, give each character a role, and outline the episodes (title, hook, cliffhanger). Each save is a version in the document's history. "Add an episode" adds one to the outline and takes the next number. The tab lists the outlined episodes in order with where each stands (outlined with no script, script written and shots not planned, planned, exported) and any script tied to no episode, with a way to tie it. The tab shows an episode's length as planned and as made.
3. Assets tab. The cast overview lists each linked character with their role, face, body, wardrobe, reference sheet, and voice, and an Unlink button (refused while an approved still or clip was made from the character's images). Each character gets a locked face, a body reference, and a reference sheet in this project's wardrobe, as in the Ad flow, and a voice: a hosted voice (Sarah, Adrian, or another Fish voice by id) or a voice sample to clone. A character can be made here or linked from the Library; the assistant never invents one.
4. Script tab. An episode's script, titled from the outline. Each beat has "In frame" (tick one or two characters, left to right) and "Speaks" (who says the line). Purposes are hook, setup, conflict, reveal, twist, and cliffhanger. The rules are said before the save: a talking beat needs a speaker, the speaker must be in frame, at most two in frame, at most 32 beats and 180 seconds. A script is tied to its outlined episode before its shots are planned; planning then numbers and titles the episode from the outline.
5. Shots tab. A still for each beat, composed in a drama framing (people talk to each other, off camera, not into the lens) from each character's own reference sheet and wardrobe; a beat with two people is marked and placed from both sheets. For each talking beat: "Make the read", listen, "Approve this read", then "Make the clip from the read" and approve the clip. "Make another read" and "Another clip from the read" make more candidates. "Make it in the model's own voice instead" makes the clip without the read, on purpose. A beat whose speaker has no voice at all makes its clip in the video model's own voice, and the card says so. B-roll and text-card beats get a clip as in an Ad; a line on one is made as an off-screen voice-over in a character's voice.
6. Export tab. The component export: one approved clip per beat in cut order, 1080 x 1920, captions burned in. The tab names the beats that block the export before the click. After the export, "Next episode" offers the next outlined episode: open it, open its script, write its script, or add it on the Series tab.

One voice per character. A character speaks in one voice in every beat of every episode. A read records the voice it was made in. Changing a beat's line, its speaker, or the character's voice makes the read out of date, and with it the clip made from it. An approved clip that was not made from the beat's approved read shows as out of date with the server's sentence, is not counted done, cannot be approved again, and the export refuses the episode in a sentence naming the beat and the way out: make the clip again from the approved read. An out-of-date off-screen voice-over is flagged, refused at approval, and blocks the export the same way; make it again. A clip made in the video model's own voice on purpose is not flagged. The assistant says before a voice change which approved reads and clips it would make out of date, and asks once.

Length. Each read sets its beat's length, so an episode can run longer than its script planned. Within 15 seconds of 180 seconds as made, or past it, the tabs and the assistant say so and what would bring it back (shorter lines, fewer beats, then new reads). The export is not refused for length; it runs as long as its clips.

Not in this version: two speakers in one clip, native multi-shot scenes, a music bed, and a recording with cutaways for an episode (an episode is one clip per beat, each in its speaker's voice).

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
