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
pnpm e2e        # Playwright: two browsers, 150 ms simulated latency, drive + dent + Derby, CTF steal + Sumo, Car Prep, gas station chain
pnpm e2e:voice  # Playwright: four browsers against a local LiveKit in Docker
pnpm soak [minutes] [players]  # 8 simulated clients, every mode, cut sockets and a server redeploy (default 60 min); exits 1 on failure
```

Voice needs a LiveKit Cloud project: set `LIVEKIT_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` (see `.env.example`). For local voice testing you can run `docker run --rm -p 7880:7880 -p 7881:7881 -p 7882:7882/udp livekit/livekit-server:v1.13.11 --dev --bind 0.0.0.0 --node-ip 127.0.0.1` and use `ws://localhost:7880`, `devkey`, `secret`.

## Maps and destructible props

New maps are built in Blender: see [docs/MAPS.md](docs/MAPS.md) (`pnpm map:import <id>`). Suburbia and Stunt Quarry are generated: edit `scripts/build-maps.ts` and run `pnpm maps:build` (or hand-edit `content/maps/*/map.json`). Prop types, dollar values, break thresholds and blast radii live in `content/config/props.json`.

Breakables ship prefractured: `content/props/<model>/intact.glb` plus `pieces.glb`. `pnpm props:build` rebuilds the blockout ones; for your own model run `pnpm fracture <intact.glb> <pieces.glb> --pieces 24`. The tool cuts each mesh's bounding box into Voronoi cells, so it suits box-like props; for organic shapes use Blender's Cell Fracture and export one node per piece. `pnpm perf:destruction` (with `pnpm dev` running) measures fps with the 300-body budget full.

## Adding cars (Car Prep)

Set `ADMIN_PASSWORD` on the server and open `/admin/cars/` (in dev: `ADMIN_PASSWORD=… pnpm dev`, then http://localhost:5173/admin/cars/). Drop in a `.glb`, embedded `.gltf` or `.fbx`, check the auto-tags, paint-split anything the auto-split missed, confirm the wheels, set physics, drive it in the test bay, and publish. It lands in the lobby's garage straight away.

Published cars go to `content/cars/<id>/` (`car.glb` + `car.json`), or to `CARS_DIR` if set. In production, point `CARS_DIR` at a persistent volume; otherwise a redeploy wipes cars published on the live site (the ones in the repo stay).

The six shipped cars are made the same way, by Playwright driving the real tool: `pnpm cars:sources` regenerates the source models in `content/sources/`, and `pnpm cars:build` runs them through Car Prep into `content/cars/`.

Deploy target: one Coolify app built from the root `Dockerfile` (see `docs/DECISIONS.md`).

Production settings (environment variables in Coolify): `SERVER_PASSWORD`, `ADMIN_PASSWORD` (12+ characters), `CARS_DIR=/data/cars` on a persistent volume, and `LIVEKIT_URL` / `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET` for voice. `PORT` is set by the image. The server prints a warning at startup for any of these that is missing or looks wrong, and refuses to start only on an invalid `PORT`. `GET /healthz` returns `{ ok, uptime, rooms, players }`.

A redeploy sends SIGTERM: the server closes its rooms and exits within seconds. Rooms live in memory, so a redeploy ends the match, but every open page notices, waits for the new server, reloads, and rejoins the same room code (the lobby comes back empty of state). A brief network drop is gentler: the server keeps a player's seat for 30 s and the page reconnects in place.

In game: **Esc** opens Settings (graphics preset, volume per audio bus, key rebinding, mic test). **F3** is the performance overlay: fps and 1% low, physics ms, dynamic bodies, draw calls, particles, ping, snapshot jitter and network KB/s, with any line over the spec's budget marked red (budgets are in `content/config/graphics.json`).
