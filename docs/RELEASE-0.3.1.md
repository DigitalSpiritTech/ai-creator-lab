# AI Creator Lab 0.3.1 (draft release notes)

Not released yet. A patch release on top of `v0.3.0` ([RELEASE-0.3.md](RELEASE-0.3.md)): dependency upgrades, the Next.js security fix first (task A22). No new features and no database migration.

## Security

- Next.js 16.4.2 to 16.5.1 fixes seven advisories (moderate). It also ends the first-build stop listed under Known limits in 0.3.0: `npm run build` now passes on the first run.
- `cross-spawn` 7.0.6 to 7.1.2 (critical, Windows only), `hono` 4.13.14 to 4.13.26, and `@hono/node-server` 2.1.5 to 2.1.11. They come with the MCP SDK (`cross-spawn` also with shadcn and ESLint, which are development tools). The studio's MCP server runs over stdio and loads none of the three, so 0.3.0 was not exposed through them.
- `npm audit` reports no vulnerabilities, with and without development packages.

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

- ESLint stays at 9 and TypeScript at 6: packages they work with do not accept ESLint 10 or TypeScript 7 yet (tasks A24 and A25).
- `ffmpeg-static` stays pinned at 5.2.0: the Linux build in 5.3.0 has no `drawtext`, which the captions need.

## Known limits

The limits in the 0.3.0 notes still apply, except the first-build stop. No real provider run has been made on the new SDK versions yet.

## Upgrading from 0.3.0

Run `npm ci`, then `npm run build`. Node 22.13 or newer, as before.
