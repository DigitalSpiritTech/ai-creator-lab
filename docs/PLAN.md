# AI Creator Lab: build plan

Status: Phase 0 (planning). Written October 26, 2026. Read this before changing scope.

## Why this exists

Primary goal: an open-source studio that creators can run on their own Comfy account as an alternative to closed creator platforms, built and shared in public. Secondary goal: enter the Comfy "Open Source Higgsfield" competition (submissions close October 30, 2026, 9 a.m. Pacific; the maintainer's own submission target is October 29). The competition shapes the MVP cut, not the product.

Audience: non-technical creators, many of them building UGC-style content for a single affiliate or owned product. They will pay for a Comfy Cloud plan and credits. They will not install model files, write workflows, or read API docs.

Positioning in one line: an open-source UGC creator studio that runs on your own Comfy account.

## Product principles

1. The user brings their own Comfy account. The app never proxies or resells generation. Keys stay on the user's machine or server.
2. No "only" model. Every step declares a capability; any recipe that satisfies that capability can run it. Recipes are either hosted models (Comfy Router and partner models, with their published input schemas) or workflows (API-format JSON with a slot map) run through Comfy API v2 against Comfy Cloud, a Comfy API deployment, or a self-hosted ComfyUI proxy.
3. Chat-first. A built-in agent walks the user from "what are you selling" to a finished ad. The agent proposes, the user approves, the app submits. The same domain tools are exposed to the in-app agent and (later) to any MCP client such as Claude Code.
4. Everything approved is reusable. Characters, products, and sets live in the Library above projects. Projects scope the working context.
5. Honest provenance. Every asset keeps its recipe, inputs, prompt, and cost. Mock runs are labeled. Nothing claims a capability that has not been verified.
6. Durable and recoverable. Submit once, resume after restart, never double-spend credits.

## Scope: MVP for October 29

The MVP is one App, UGC Creator, with one content type, Ad.

Must have:

- Settings: Comfy API key, Anthropic API key, data directory, monthly budget (USD, a reset day, per-period extensions by click only, capped by the operator ceiling `GENERATION_ALLOWANCE_USD` per calendar month; zero disables paid runs). Keys never reach the browser.
- Workspace shell: Projects, Assets, Library, Archive. Light and dark theme.
- Project created from the UGC Creator app with a chat panel, tool-result cards, and the project's asset grid.
- Capability and recipe catalog with two executors (Router executor, Workflow executor) and a mock executor for credit-free trials.
- Starter recipes verified on real Comfy accounts: at least one text-to-image, one multi-reference image edit, and LTX 2.5 image-to-video on Comfy Cloud. Router image and video models listed from the live catalog, filtered by capability.
- Creative flow through the agent: brief, character bible, face lock (3/4 view), body reference (3/4 full body, athleticwear), per-project character reference sheet (portrait plus full-body front and back in the project's wardrobe, generated from the approved face and body), product card, script with talking and b-roll beats, one start frame per beat composed from the sheet, one LTX clip per beat, assembly to a 1080 x 1920 MP4 with captions from the script.
- Approvals per candidate; rejected candidates archived; archive and delete-everywhere with a clear warning.
- README for creators with setup, pricing expectations, and the maintainer section.
- Two-minute demo video and the social post draft.

Should have if green by the morning of October 29:

- MCP server exposing the domain tools (stdio), so Claude Code and Claude Desktop can drive the same flow.
- Optional Set (location) library item used as a reference in stills.
- First-and-last-frame LTX clips for beats that need an ending pose.

Later (do not build before the 29th):

- Post content type (organic persona content), Microdrama app, episodes. (Status, December 22: the Post type shipped as Social Post, and Microdrama is built on `feature/14-microdrama`, offline only; see the last decision below.)
- OpenAI and local Ollama agent backends (Ollama code exists in the previous project and can be ported).
- Reference video and reference audio inputs for models that accept them (Seedance and similar).
- Remotion-based assembly with motion text and transitions; Cloud-side video combine.
- Vision review gate on Comfy Cloud (does this frame match the bible, is the product legible). Verified available: Comfy Cloud runs Qwen3-VL (`Comfy-Org/Qwen3-VL`, `qwen3vl_4b_fp8_scaled`) through the core Load CLIP plus Generate Text nodes with image, video, and audio inputs, so a review recipe is an open-weights Cloud workflow with no extra key. Not needed for the MVP.
- Text-to-speech recipes and voice consistency.
- Router charge reconciliation UI, Cloud Nodes, local ComfyUI in the UI (local stays reachable through the v2 proxy as an advanced setting).
- Multi-user workspaces.

## Architecture

Next.js 16 App Router, React 19, TypeScript, Tailwind 4, shadcn/ui, Node 22+ with built-in SQLite, Zod 4 at every boundary, @comfyorg/sdk for Cloud, API deployments, and the local proxy, direct HTTP for Router, Anthropic SDK for the agent, ffmpeg on the host for assembly. Single-user, loopback by default, deployable to the user's own server.

Layers, bottom to top:

1. Storage: SQLite with versioned migrations; media on disk under the data directory with relative paths and SHA-256 hashes; atomic output commits; idempotent job requests. Ported from the previous project.
2. Execution: `RouterExecutor` (api.comfy.org `/v2/models/{provider}/{model}`), `WorkflowExecutor` (@comfyorg/sdk against `COMFY_BASE_URL`), `MockExecutor`. All three implement one interface: estimate, submit, poll, retrieve, with durable job records and uncertain-state recovery.
3. Catalog: capabilities, recipes, slot maps, live Router model list with schemas, starter workflow files under `workflows/`.
4. Domain: workspace settings, projects, Library items (character, product, set), assets with provenance, scripts, content pieces (ad), shots (beats with candidate stills and clips, approvals), cuts and exports.
5. Tools: one typed tool set over the domain (Zod in, Zod out). Used by the in-app agent via Anthropic tool use and, later, by the MCP server.
6. Agent: the UGC Creator "creative director" system prompt plus stage guidance; proposes actions; never spends without the UI gate or the user's auto-approve setting under the monthly budget.
7. UI: workspace shell, chat panel with tool cards (candidate grids with Select, Approve, Archive), asset grid, settings.

Partner-node workflows already in the maintainer's Cloud workspace (for example a Krea 3 image edit) are candidate `image_edit` recipes once a sidecar exists.

The live Router catalog (262 models on October 26) also carries `ltx/ltx-2-5-fast` and `ltx/ltx-2-5-pro`, `krea/krea-3`, `qwen/qwen-image-3.0`, and the Anthropic and OpenAI text models, including `anthropic/claude-opus-5-5`, which answers with the native Anthropic Messages shape. So a credits-only user can run the whole flow, assistant included, with one Comfy key and no plan; the Cloud plan is what adds open-weights workflows.

Comfy product map: Router for hosted partner models (credits only, no plan, 24-hour retention so bytes are copied locally immediately); Comfy Cloud for open-weights workflows (Standard plan or above for API access, one concurrent workflow on Standard); Comfy API deployments and the self-hosted proxy through the same v2 client; partner nodes inside Cloud workflows where a closed model is wanted in a graph (Krea 3, Lightricks LTX API as the fallback if open LTX does not run on Cloud).

## Carry-over from the previous project

Source path: `../open-higgs`, the previous project folder beside this one (read-only reference). Port code, not docs. Reformat ported code to this repo's conventions. Remove references to removed features. Never copy its documentation prose, screenshots, or private names.

Port and keep: `src/server/store.ts` (restructure tables for the new domain), `http.ts`, `runtime.ts`, `references.ts`, `reference-upload.ts`, `job-input.ts`, `asset-response.ts`, `video-media.ts`, `scene-export.ts` (becomes assembly), `router-provider.ts`, `router-service.ts`, `router-media.ts`, `router-download.ts`, `router-billing.ts`, `router-approval.ts`, `router-errors.ts`, `model-library.ts` (Router catalog fetch), `workflow-discovery.ts` (slot detection), `mock-provider.ts`, `src/lib/router-budget.ts`, `src/lib/contracts.ts` (split by domain), `src/components/ui/*`, `src/proxy.ts`, and the tests for those modules.

Port as reference only, then replace: `comfy-provider.ts` and `comfy-service.ts` (legacy local ComfyUI protocol; replaced by the SDK-based WorkflowExecutor), `ltx-workflow.ts`, `minimax-workflow.ts`, `image-edit-workflow.ts` (graph builders; replaced by workflow files plus slot maps), `scene-service.ts` and `scenes.ts` (approval and revision logic is reusable for shots).

Do not port: `scene-workflow.tsx`, `cinematic.ts`, `model-library.tsx`, the Router panel UI, every file under `docs/`.

## Day plan (America/Chicago)

October 26: Phase 0 (this plan, product doc, task board, agents, skills). The maintainer confirms a Comfy Cloud account with API access and a credit balance, and an Anthropic key.

October 26, evening (done): the spike ran ahead of schedule. Z-Image text-to-image, Qwen Image Edit 2511 two-reference composition, and LTX 2.5 image-to-video with dialogue all succeeded on Comfy Cloud with open weights; Nano Banana 2.1 composition and a Claude Opus 5.5 call succeeded on Router. Total 36 credits. Defaults are recorded in docs/VERIFICATION.md. Three starter workflows with sidecars are in `workflows/`.

October 27, rest of day: repo scaffold and ported storage layer; executors with offline tests; catalog with starter recipes; settings page; workspace shell; chat panel skeleton with the first tools (brief, bible).

October 28: face lock, body reference, product, script, shots, stills, clips, assembly, approvals, archive. End-to-end run on real credits by evening. Fresh-install check.

October 29: polish, README with the maintainer section, workflows folder docs, demo recording, social post draft, fresh-install verification, MCP server if everything else is green. Package and submit.

October 30, morning: buffer for submission form issues only.

## Risks and the answer to each

- Cloud workflows reference model files by name and the previous project's graphs were built for one specific local machine. Answer: starter workflows are checked against Cloud's model library (done October 26; the names matched).
- Standard plan allows one concurrent workflow. Answer: the job runner is serial per target; the UI shows queue position.
- Partner moderation can reject creator content. Answer: errors are surfaced per candidate with the provider's reason; the user can switch recipes.
- Credits spent by autonomous agents. Answer: the operator ceiling (`GENERATION_ALLOWANCE_USD`) defaults to zero; agents never change it and cannot extend the monthly budget; every real run is logged with the credit balance before and after; paid spend, spike included, is capped at the ceiling per calendar month (UTC), about 210 credits per dollar, with notices at 50 and 80 percent and a hard stop at 100 for the rest of the month. The operator sets it to zero when a build or judging window ends.
- Private material leaking into a public repo. Answer: privacy grep in verify-release; invented example persona only.
- Three build days. Answer: cut in this order if behind: MCP server, Set library item, first/last clips, captions, reference sheet (stills then use face and body directly), body reference. Never cut the end-to-end path.

## Decisions log

- 2026-10-26: Fresh repository in `ai-creator-lab`, no history from the previous project.
- 2026-10-26: Keep Next.js (the maintainer's choice for portfolio and work visibility).
- 2026-10-26: Relax TSDoc and formatting rules for contributors.
- 2026-10-26: First App is UGC Creator; first content type is Ad.
- 2026-10-26: "Library" replaces the Elements concept; "Archive" replaces Trash.
- 2026-10-26: Chat-first UI on Claude is primary; MCP front door is a stretch for the 29th.
- 2026-10-26: Not targeting the Open Weights Only category; LTX is the video default anyway. Body reference uses athleticwear so everything stays SFW.
- 2026-10-26: Local ffmpeg assembly for the MVP; Remotion later.
- 2026-11-10: Item 10 (F9 to F12). ffmpeg and ffprobe are bundled through `ffmpeg-static` and `@derhuerst/ffprobe-static` (one maintained pair, every desktop platform) and are the default; `ffmpeg-static` is pinned to 5.2.0 (binary release b6.0, FFmpeg 6.0) because the newer release's Linux build has no drawtext, and `tests/video-tools.test.ts` fails on any platform whose bundled ffmpeg cannot burn captions. The Docker image does not ship them: by the maintainer's licensing decision it uses Debian's apt ffmpeg, whose source Debian provides. `npx ai-creator-lab` builds on first run in a clone (it has the build tools from `npm ci` and its source may differ from any prebuilt), while a published package would ship a prebuilt `.next` (no build tools, no compile on the user's machine). The Quick Ad is a mode of the Ad, not its own content type: it is the same content piece, shots, cut, and assembly with fewer steps, so a mode keeps one export path and lets a quick Ad grow into a full one; the registry learned content type modes so the shell offers it without naming the plugin. The Quick Ad clip is four seconds so the whole ad stays under 1 USD on Router from the catalog's ceilings even when the frame comes from text. Gallery examples live in `examples/` with a core schema; `docs/examples` stays as the v0.1 record.
- 2026-11-10: Take-then-cutaways (F5) is a second assembly strategy, not a replacement: one continuous talking take whose sound is never re-encoded (AAC is stream copied), b-roll cut into windows of an edit decision list that is a versioned document, and captions timed from the take's word timestamps. Recipes whose request body or node is not verified are listed as planned (unverified, with a ceiling and what is pending) and are never proposed; both Whisper recipes start that way.
- 2026-11-10: Social Post (F13) ships as the second App and the first content type added purely as a plugin. Plugin content pieces keep core's envelope and slots with a plugin-owned body; plugin tools are prefixed with the plugin id so the 33 core names stay stable. Every record that matters carries an owner (one default owner for now).
- 2026-12-10: Horizontal Video and Shorts (F14, item 13). A Video runs up to 64 beats and 600 s, enough for a YouTube-length piece of about ten minutes, and the Ad stays at 8 beats; the limit is per content type (a Short has 12 beats and 60 s), checked when a script is saved. A Short is a second content piece in the same project as its source Video, marked with the Video, its script version, and the beats and paths it came from, not a child project: the Video's approved stills and clips are shared by asset id (nothing is copied), so the existing reference graph already keeps an asset in use while a Short plays it. A Short has three paths, and the third, upscale (crop the Video's clip to 9:16 locally, then enlarge it with a `video_upscale` recipe), was added by the maintainer beside reframe (a free crop at export) and regenerate (a new vertical still and clip from the Video's still). Seven upscalers were listed as planned recipes; after B30 the Router executor takes a video input and the queued route, so Pruna P-Video Upscale is runnable but unverified until its B29 run is logged, and the other six stay planned. An upscale pick always leaves its local crop in the clip slot, to be approved as it is or upscaled. Aspect ratio is declared per recipe (`limits.aspectRatios`, or the sidecar's sizes for a workflow), with `verifiedAspectRatios` taken only from docs/VERIFICATION.md: a ratio that is supported but not verified is offered and marked, never hidden, and a default skips a recipe that cannot make the ratio. Long exports render in groups of 8 sources with the existing filter graph (captions burned in, one set of encoder settings and the same audio leveling in every group) and the groups are joined with the concat demuxer and stream copy, so the 9:16 graph stays byte for byte as it was and a 64-beat export never needs one enormous command. A recording with cutaways stays at 60 s and 8 beats; lifting that is task A21.
- 2026-12-13: ESLint 10, TypeScript 7, Oxlint, and Oxfmt are not part of the 0.3.1 dependency update (A22), by the maintainer's decision. The block: `eslint-config-next` brings plugins that stop at ESLint 9, and `typescript-eslint` stops below TypeScript 6.1. A trial in a throwaway clone replaced ESLint with Oxlint 1.97.0 on TypeScript 7.0.2, and typecheck, lint, 690 tests, and the build passed, with three findings. (1) `@oxlint/migrate` weakens the package dependency rules without saying so: a trailing `/*` in a `no-restricted-imports` pattern does not match nested paths in Oxlint as it does in ESLint, so 4 of 8 forbidden imports (such as `@/server/http` from core) passed; `/**` catches all 8. (2) 7 of 87 rules do not carry over, mostly obsolete ones; `@next/next/no-location-assign-relative-destination` has no Oxlint version yet. (3) `tests/ui-wording.test.ts` needs another parser; a port to `oxc-parser` 0.162.0 passed. Left out because the update exists to ship security fixes that are easy to review, the current linter works, and swapping it needs its own review and a test for the dependency rules. Oxfmt is a separate matter: TypeScript 7 does not need it, the repository installs no formatter today, and the first run would change 373 files (about 58,000 lines added) at a width of 80, or 274 files (about 10,000) at 160. Look again when the plugins support the new versions, or when the maintainer chooses to switch (A24, A25).
- 2026-12-17: Items 05, 10, and 12 are closed out before item 14. A Quick Ad defaults to Comfy Router, so credits alone are enough; with a key it refuses when that default cannot run and never falls back to Comfy Cloud. This costs more for people with a Cloud plan or their own ComfyUI, who can set a project or Settings default. The Kling, Wan, and Seedance prompt styles move from item 05 to item 06. The gallery keeps six examples. The transcription provider is picked after a listening comparison of Fish Audio and ElevenLabs. Voice cloning is not tested or built for now.
- 2026-12-17, after the comparison (docs/VERIFICATION.md): Fish Audio is the choice for hosted voices and for transcription, which replaces the October 31 choice of Whisper (open-weights Whisper becomes its own task). A Quick Ad's frame and Refine default to GPT Image 2.6 Sunburst: Router's live estimates for Nano Banana reserve 1.23 to 3.63 USD an image, and an output-token limit does not reliably lower them. The spend gate is unchanged and keeps reserving the top of a live estimate.
- 2026-12-17, B34, merged unfinished at the maintainer's instruction when work stopped, with two qa-reviewer majors open (TASKS B36 and B37): a Router estimate that is a range is reserved as two numbers. The monthly budget counts an expected reservation, min(range top, a per-recipe expected maximum of at least 1.5 times the highest measured cost), and only for recipes that opt in with measured runs (the Nano Banana starters and adapter recipes of the same model ids, at 1K). The operator ceiling keeps counting the range top, for admission and for every job until its credits are reported, which was meant to admit nothing it refused before; with a reset day other than the 1st it does (B36). Why: Router's top for these models assumes the whole output allowance (1.23 to 3.63 USD for an image that costs 8 to 36 credits), so the old single number refused them on any small budget and told people a top was "About" the price. The cost: a run that costs more than its expected reservation settles at its real cost, so the monthly budget can be overshot by that run.
- 2026-12-18, B36 and B37 fixed: the ceiling's amount bounds each budget period at worst case as well as each calendar month, and the measured Nano Banana costs live in a server table, so recipe snapshots are what they were before B34. A budget override that lifts the limits is a future task (B39), not built.
- 2026-12-22, after the December 21 voice spike (docs/VERIFICATION.md, B40): one hosted voice per Library character, a stock Fish Audio voice chosen by its id and read through Comfy Router (Fish Audio S3 Pro), with no cloning (B33 is not scheduled). The lines of an Ad are read once, in beat order, and that read is approved before any video is paid for; the talking recording then follows the read on LTX 2.5 audio to video, cut in the read's pauses and joined with hard cuts, so its voice cannot change from segment to segment as the chained recording's did on December 21. The recording's sound is the read, encoded once to AAC. A recording in the video model's own voice stays available by choosing an image to video model for the run. Both new recipes are unverified until one logged run through the app (B35, B41).
- 2026-12-22, item 14 Microdrama, v1 scope (the maintainer's go-ahead, to follow items 10 and 12 and the one-voice path): a series is a project, and each episode is a 9:16 piece of up to 32 beats and 180 s. Each beat names who is in frame and one speaker, so dialogue is shot and reverse shot. Stills and clips are made per beat with the existing flow, and a talking beat is made from a read in its speaker's voice, so no voice drifts. Left out of v1: two speakers in one clip, native multi-shot scenes, and a music bed. Built on `feature/14-microdrama`, which starts from `feature/one-voice` (TASKS A47, A48, B42, C21, D25, E19). Status, December 22: built and checked offline only (unit tests, scripted assistant runs, pre-flight tests with fake transports, the acceptance smoke on mock recipes, keyboard walks); nothing of it has been made on a real account, and B42, the runs that would, waits for the maintainer's approval.
