# AI Creator Lab 0.3.1 (draft release notes)

Not released yet. A patch release on top of `v0.3.0` ([RELEASE-0.3.md](RELEASE-0.3.md)): dependency upgrades, the Next.js security fix first (task A22), the Quick Ad fix (task A26), and new Router image models with a Seedance fix (task B31). No database migration.

## Release blockers

Do not tag 0.3.1 until these are fixed, or B34 is reverted. qa-reviewer failed B34 on both.

- **B36, spend gate:** with a budget reset day other than the 1st, Nano Banana runs can put up to twice the operator ceiling's worst case inside one budget period that spans two months.
- **B37, idempotency:** resubmitting a Nano Banana card admitted by a build from before B34 (or the reverse, on switching builds) says "already used for a different generation" instead of returning its job. Nothing is paid twice.

## Security

- Next.js 16.4.2 to 16.5.1 fixes seven advisories (moderate). It also ends the first-build stop listed under Known limits in 0.3.0: `npm run build` now passes on the first run.
- `cross-spawn` 7.0.6 to 7.1.2 (critical, Windows only), `hono` 4.13.14 to 4.13.26, and `@hono/node-server` 2.1.5 to 2.1.11. They come with the MCP SDK (`cross-spawn` also with shadcn and ESLint, which are development tools). The studio's MCP server runs over stdio and loads none of the three, so 0.3.0 was not exposed through them.
- `npm audit --omit=dev` reports no vulnerabilities. With development packages it reports one moderate advisory published after the upgrade (`semver`, [GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6)), not fixed here.

## Fixed

- A Quick Ad works on credits alone, as the quickstart says. With a Comfy key its frame and Refine default to GPT Image 2.6 Sunburst and its clip to Kling 3.0 Omni, on Comfy Router; before, they went to Comfy Cloud, which needs a plan.
- **This costs more if you have a Cloud plan or your own ComfyUI:** the four-second clip now reserves 0.56 USD where it reserved 0.06, a composed frame or a Refine 0.40 where it reserved 0.05, and runs that were free on your own ComfyUI use credits. Set a default in Settings or for the project to keep the old models.
- What a Quick Ad reserves at Router's prices of December 17, 2026: about 0.59 USD from text and 0.96 composed, for one frame and one clip. Each Refine reserves 0.40 more. It is not always under 1 USD: when Router cannot price the clip (0.64 reserved) the composed path is 1.04, and composed with a Refine it is 1.36, or 1.44 without a clip price.
- What it is likely to cost: about 0.59 USD from text, about 0.60 composed (well under the 0.96 reserved), and about 0.04 more for each Refine. These come from one measured image of each kind and Router's clip price, not from a whole run.
- When a Quick Ad's default model cannot run, the step is refused with the reason instead of switching to Comfy Cloud.
- A line or caption that is too long for a Quick Ad says so, with the limit, instead of "Something went wrong while saving your work."
- Voice-overs check the sample before spending (task A28). Chatterbox Turbo needs more than 5 seconds (no four-second clip gives that) and used to fail as "a black or empty output" and pay twice. Qwen3-TTS needs the sample's transcript and used to fail with "ref_text is required" after a switch from Chatterbox or on any uploaded recording; the transcript now comes from the sample itself on every path, cards saved before this fix included. Without a chosen model the one that can use the sample is picked and the card says why; otherwise the step is refused with the fix, and the recipe menu shows why a recipe does not fit. An upload of 5 seconds or less cannot be used by either. Audio too short to be speech fails as "returned no speech", with no automatic retry.
- The quickstart and README give the repository's clone address.

## Models

- New in the recipe picker: Nano Banana Pro 3 and GPT Image 2.6 Flare and Sunburst (from text and edit), and GPT Image 2 edit, each with one logged real run at 9:16. Sunburst is the Quick Ad's default for images; the others are never a default.
- Nano Banana models reserve a realistic amount (TASKS B34, unfinished: see Release blockers). Router's estimate for them is a range whose top, 1.23 to 3.63 USD an image, assumes the model's whole output allowance; measured images cost 8 to 36 credits. At 1K the card now reserves the recipe's expected maximum against your monthly budget (0.06 to 0.28 USD) and shows what it usually costs and Router's worst case. The operator ceiling, GENERATION_ALLOWANCE_USD, still holds the worst case for each calendar month until the run reports its cost; with a reset day other than the 1st it is looser than before (B36). If a run costs more than its expected reservation it settles at the real cost, so the monthly budget can be overshot by that run. The card no longer calls a range's top "About" (D16).
- GPT Image 2 and later offer 9:16, 16:9, and 4:5.
- Seedance 2.5 from a first frame sends an adaptive ratio, which is the only one Router accepts there. Before, every such request was one Router refuses.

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

The limits in the 0.3.0 notes still apply, except the first-build stop. On the new versions, one real assistant turn, the free backend checks, and one image on Comfy Cloud passed (docs/VERIFICATION.md, 2026-12-13). The Router image and voice calls of 2026-12-17 ran on the new Comfy SDK from the comparison script. No clip, no Router generation through the app, and no whole Quick Ad on its new defaults has been run yet; offline tests cover those.

## Upgrading from 0.3.0

Run `npm ci`, then `npm run build`. Node 22.13 or newer, as before.
