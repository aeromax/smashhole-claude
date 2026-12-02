# Decisions

Log every choice that deviates from docs/SPEC.md or settles a [builder's call]: date, decision, why.

- 2026-12-01 — Hosting is one Coolify app built from the root `Dockerfile` (listens on `$PORT`, `GET /healthz`); Coolify/Cloudflare terminate HTTPS. Replaces the spec's Docker Compose + Caddy stack, so there is no `infra/docker-compose.yml` or `Caddyfile`. Owner's decision.
- 2026-12-01 — Voice will use LiveKit Cloud, not a self-hosted LiveKit container; `pnpm dev` therefore starts no LiveKit container. Owner's decision.
- 2026-12-01 — The server calls `listen(port)` with no host so Node listens dual-stack; Coolify's `wget localhost` health check resolves to `::1`. A test hits `/healthz` on `[::1]`.
- 2026-12-01 — The game server serves the built client and `/r/:code` itself in production (same origin), since there is no Caddy. In dev, Vite serves the client on :5173 and the client talks to the server on :2567.
- 2026-12-01 — The server runs TypeScript directly with Node 24's built-in type stripping (`node src/index.ts`, `node --watch` in dev): no server build step and no tsx. Code sticks to erasable syntax (`erasableSyntaxOnly`).
- 2026-12-01 — TypeScript pinned to 6.0.x, not 7.x: typescript-eslint does not support TS 7 yet.
- 2026-12-01 — Colyseus via `@colyseus/core` + `@colyseus/ws-transport`, not the `colyseus` meta-package, which pulls `uWebSockets.js` from git (blocked by pnpm) plus Redis drivers we don't need.
- 2026-12-01 — Game names live in `content/config/game.json`; server tunables in `content/config/server.json`. Every config file is validated with zod in `packages/shared` at load.
