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

The other tools are always offered: every roster tool (40 core tools, including `start_quick_ad`, the recording-with-cutaways tools `generate_take`, `transcribe_take`, and `save_edl`, the Shorts tools `derive_short` and `set_reframe`, and `set_character_voice`, which sets or clears a Library character's hosted voice and spends nothing; with a hosted voice, `generate_voice_over` with `read: true` and `approve` with `kind: "read"` make and approve the Ad's read, and `generate_take` then follows it) and the installed plugins' tools, under their own names. Two resources let the client look at the work: `project://{id}/state` (the whole project as JSON) and `asset://{id}` (a candidate's file).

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

This is the order the studio's assistant follows. It needs a Library character linked to an Ad whose stills are approved, and a Comfy key. Nothing here has been run through the app on a real account yet (docs/VERIFICATION.md has only the December 21, 2026 test outside it), and the two recipes it uses, Fish Audio S3 Pro and LTX 2.5 audio to video, are marked unverified. Choosing the voice spends nothing; the read and the recording are proposals, and run only after your yes and `approve_and_generate` (so with `MCP_ALLOW_SPEND=1`; without it you run them in the app). The ids are shortened here.

1. `set_character_voice` with `characterId` and `voice: { "provider": "fishaudio", "id": "...", "label": "Sarah" }`. Use a voice id you were given (the app's character page offers Sarah and Adrian); `voice: null` clears it. It does not change the voice sample.
2. `generate_voice_over` with `projectId`, `contentId`, and `read: true` (no `beatIndex`). It returns a proposal for the read: every line of the Ad, in beat order, as one recording in that voice, each line its own paragraph, with no voice sample and no model style (the card says "Sent as written"). Read it to the person, then `approve_and_generate` after their yes.
3. `approve` with `kind: "read"`, `contentId`, and the read's `assetId`, after they have listened. A changed line withdraws the approval, and `generate_take` refuses a read whose lines no longer match the script, naming the beats.
4. `generate_take` with `contentId`. With a read approved it returns a proposal for a recording that follows it: LTX 2.5 audio to video, cut in the read's pauses into runs of at most 5.04 s, joined with hard cuts, priced as a whole. Naming an image to video model with `recipeId` makes it in that model's own voice instead, and the read stays approved. After `approve_and_generate`, `approve` with `kind: "take"`.
5. `transcribe_take`, `save_edl`, and `assemble_ad` with `strategy: "take_cutaways"` go on as for any recording with cutaways. The recording's sound is the read, encoded once to AAC.

The offline tests `tests/voice-read.test.ts` and `tests/read-recording.test.ts` cover the read and the recording against fixtures and the mock executor.

## Rules the server keeps

- Every call goes through the same tool layer as the app (`callTool`): inputs are checked with Zod, and failures come back as `{ code, message }` with `isError`.
- The server log (stderr) has one line per call, the tool name and outcome, never inputs or keys.
- Raising the monthly budget or the operator ceiling is not a tool. A run that would cross the budget comes back blocked with the spent, remaining, and cost figures.
