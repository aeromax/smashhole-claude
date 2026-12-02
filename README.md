# Smashhole

A private, browser-based multiplayer car-wrecking game for idiots. Main event: the Idiot Rally.

The full spec and architecture live in [docs/SPEC.md](docs/SPEC.md). Build it milestone by milestone, exactly as the spec says. Log any deviation in `docs/DECISIONS.md`.

## Run it

Needs Node 24+ and pnpm (`corepack enable`).

```bash
pnpm install
pnpm dev        # client on http://localhost:5173, game server on :2567
pnpm lint       # eslint + typecheck
pnpm test       # vitest
pnpm build      # builds the client into apps/client/dist
pnpm start      # production server: serves the built client and the game on $PORT
```

Deploy target: one Coolify app built from the root `Dockerfile` (see `docs/DECISIONS.md`).
