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
pnpm e2e        # Playwright: two browsers, 150 ms simulated latency, drive + dent + Derby, CTF steal + Sumo
pnpm e2e:voice  # Playwright: four browsers against a local LiveKit in Docker
```

Voice needs a LiveKit Cloud project: set `LIVEKIT_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` (see `.env.example`). For local voice testing you can run `docker run --rm -p 7880:7880 -p 7881:7881 -p 7882:7882/udp livekit/livekit-server:v1.13.11 --dev --bind 0.0.0.0 --node-ip 127.0.0.1` and use `ws://localhost:7880`, `devkey`, `secret`.

Deploy target: one Coolify app built from the root `Dockerfile` (see `docs/DECISIONS.md`).
