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
- 2026-12-01 — M2 placeholder car is built from boxes using `body` dimensions and box `colliders` in `car.json` (schema allows `type: "box"`); real `car.glb` + hull colliders arrive with Car Prep in M7.
- 2026-12-01 — [builder's call] The Pit blockout is generated in code from `map.json` primitives (ellipse walls, wedge ramps, grandstand tiers, mud, hay bales, light poles) instead of a `map.glb`; physics and renderer build from the same layout. Swap for a real glb later.
- 2026-12-01 — Car local axes: +Z forward, +Y up, +X left (Rapier vehicle forward axis = 2).
- 2026-12-01 — `brakeForce` (car.json), `handbrakeForce` and `coastBrake` (physics.json) are Rapier brake impulses per wheel per step, not newtons; Rapier clamps rolling friction to that impulse. ~50 gives ~0.9 g.
- 2026-12-01 — Holding brake at a standstill engages reverse; holding throttle switches back. Low-speed clutch slip lets the engine rev with the throttle in 1st gear.
- 2026-12-01 — Flip/reset: R works once the car has been upside down or below `stuckSpeed` for `stuckSeconds` (2 s), outside the 5 s cooldown; holding R fires as soon as it becomes eligible. A HUD hint appears when it's available. Falling below y = -20 respawns at the spawn point.
- 2026-12-01 — Extra assists beyond the spec's list, tunable in physics.json: speed-squared downforce while grounded, and a coast brake when no pedal is pressed.
- 2026-12-01 — Engine audio is synthesized (detuned sawtooths + sub square, load-driven low-pass, soft clip) because there are no engine samples yet; the spec's crossfaded rpm loops replace it when samples exist. Basic horn on H.
- 2026-12-01 — Lighting uses three's `Sky` rendered into a PMREM environment map instead of a Poly Haven HDRI, to avoid shipping a download in M2. Post-processing chain arrives with M3's VFX.
- 2026-12-01 — Pixel ratio capped at 1.5 and a 2048 shadow map that follows the player car; holds 60 fps even on an Intel UHD 630 at retina size. Quality presets come in M10.
- 2026-12-01 — Keyboard bindings and gamepad button indices live in `content/config/controls.json` (rebinding is a config edit until the settings screen exists). Camera numbers live in `camera.json`, audio in `audio.json`.
- 2026-12-01 — A small F3 debug overlay (fps, physics ms, bodies, draw calls) ships early in M2 to check the 60 fps criterion; the full overlay is M10. In dev builds, `window.__smashhole` exposes telemetry for automated browser checks.
