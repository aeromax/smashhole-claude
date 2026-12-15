# Quarry Pit Rebuild Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace Quarry Pit with a 400 m realistic working quarry for chase modes. Prepare the game for it, hand the Blender build to the map agent, then import the delivery and prove it with automated checks.

**Architecture:** The work has three parts:
- **Part A:** small game-side changes in this repo, done now and testable now:
  - a per-map `bots` flag, enforced on the server and in the lobby;
  - longer fog for this map;
  - a `cone` prop.
- **Part B:** the map agent builds the map in Blender, with Max approving each machine from preview renders.
- **Part C:** import the delivered `map.glb`, set the map's metadata, and turn the spec's acceptance list into an e2e test that runs against it. That test is written in Part A against today's Quarry Pit and fails until the new map lands, because of today's north-wall escape.

**Tech Stack:** TypeScript, Vite, three.js, Rapier 0.21, Colyseus, zod, vitest, Playwright, Blender (map agent).

**Spec:** `docs/superpowers/specs/2026-12-14-quarry-redesign-design.md`

## Global Constraints

- Map id stays `quarry-pit`, same folder `content/maps/quarry-pit/`.
- Material names `QP_dirt`, `QP_gravel`, `QP_rock`, `QP_water` are kept.
- Modes in `map.json`: `["free-roam", "ctf", "hot-potato", "infection", "taxi"]`.
- No computer drivers on this map: `"bots": false`.
- Under 30,000 collision triangles (importer warning). Map draw calls ≤ 60.
- 60 fps on Max's Mac at default quality, and no more than 15% slower than today's Quarry Pit from the same viewpoint (F3).
- `map.glb` under 15 MB.
- No real brands on machinery.
- Outside models: CC0 or CC-BY only. Credits in `content/maps/quarry-pit/CREDITS.md`. Each download needs Max's OK on name, source, licence and size before it's fetched.
- Work on branch `quarry-rebuild` off `main`, and never merge PRs. The spec commit `1e833b8` is on local `main` and not pushed. Move it onto the branch (Task 0).

## Review Focus

1. **A host opens `/?bots=2` with Quarry Pit picked.** Expected: no bots and no hang. The page loads normally and the lobby's Add bot is disabled. Pinned in Task 1, Step 1 (client) and the server test.
2. **Bots already in the room when the host switches the map to Quarry Pit.** Expected: the bots leave the room at once, rather than driving into the sump. Pinned in Task 1's server test.
3. **A match whose mode moves the room onto a no-bots map** (`startMatch` falls back to `mapForMode`). Expected: the bots leave the same way. Pinned in Task 1's server test (start Infection from a bots map that doesn't list it).
4. **A car arriving airborne into the sump or the crusher hopper.** Expected: the kill zone still fires. Remember the drum yard, whose box was too short. Pinned in Task 4's e2e (drop from 10 m above each kill hazard).
5. **Full speed into the perimeter from any heading.** Expected: the car stays inside the map. Pinned in Task 4's e2e (12 headings).

---

### Task 0: Branch

- [ ] **Step 1:** `git switch -c quarry-rebuild` (from `main`, which carries `1e833b8`). Then run `git branch -f main origin/main` so local `main` matches the remote again.
- [ ] **Step 2:** `git log --oneline -1` shows `Quarry Pit rebuild design…` on `quarry-rebuild`.

### Task 1: Per-map `bots` flag

**Files:**
- Modify: `packages/shared/src/schemas.ts` (MapDefSchema)
- Modify: `apps/server/src/rooms/MatchRoom.ts`
- Modify: `apps/client/src/ui.ts`, `apps/client/src/main.ts`
- Modify: `content/maps/quarry-pit/map.json`
- Test: `apps/server/src/app.test.ts`

**Interfaces:**
- Produces: `MapDef.bots: boolean` (default `true`). Read as `maps[id]?.bots !== false`.

- [ ] **Step 1: Write the failing server test** in `app.test.ts`: `it('keeps bots off maps that turn them off')`. Reuse the existing `tokenFor` and `joinAs` pattern from the "lets only the host add bots" test, hoisted to describe scope if needed.
  - Host creates a room, gets a token, and adds a bot (lobby map is `the-pit`). Expect the bot in `players`.
  - Host sends `MSG.host {action:'map', map:'quarry-pit'}`. Within 2 s: `[...players.values()].some(p => p.bot)` is `false`.
  - `await tokenFor(host)` resolves `undefined` (no token on a no-bots map).
  - Host switches back to `the-pit`, adds a bot, then sends `{action:'start', mode:'infection'}`. If `mapForMode('infection')` resolves to a map with `bots: false`, expect the bot gone. Otherwise skip the assertion with a comment saying which map was picked, so the test stays honest as maps change.
- [ ] **Step 2:** Run `pnpm vitest run apps/server/src/app.test.ts -t "keeps bots off"`. Expected: FAIL (bot still present).
- [ ] **Step 3: Implement.**
  - Schema: add `bots: z.boolean().default(true)` to `MapDefSchema`, with doc comment "Computer drivers allowed here (they have no route-finding)."
  - `map.json`: set `"bots": false` in `content/maps/quarry-pit/map.json` (the importer keeps hand-written fields).
  - Server: add `private dropBotsIfBanned()` to `MatchRoom`. When `maps[this.state.mapId]?.bots === false`, it calls `leave()` on every client whose player has a non-empty `bot`. Call it at the end of `backToLobby()` and `startMatch()`.
  - Server: in the `MSG.botToken` handler, return without replying when the current map has `bots === false`.
- [ ] **Step 4: Client.**
  - `ui.ts`: the Add bot button also gets `disabled` when `maps[st.mapId]?.bots === false`.
  - `main.ts` `addBot()`: return early under the same condition, before `joinBot`, so `?bots=N` doesn't wait 5 s on a token that never comes.
- [ ] **Step 5:** Run `pnpm vitest run apps/server/src/app.test.ts` and `pnpm lint`. Expected: all pass.
- [ ] **Step 6:** Commit: `git commit -m "Maps can turn computer drivers off; Quarry Pit does"`.

### Task 2: Fog for the big quarry

**Files:**
- Modify: `apps/client/src/render/lighting.ts` (`lightProfile`)
- Test: `apps/client/src/render/lighting.test.ts` (create)

- [ ] **Step 1: Write the failing test** `lightProfile('quarry-pit')`:
  - `far >= 450`, so the far end of the 250 m straight is clear from anywhere on it;
  - `far <= 600`, the camera's `far_plane` in `content/config/camera.json`;
  - `near >= 25`.
  - Add `lightProfile('dead-mall').far === 145` to pin that other maps didn't move.
- [ ] **Step 2:** Run `pnpm vitest run apps/client/src/render/lighting.test.ts`. Expected: FAIL (far is 246).
- [ ] **Step 3:** In `lightProfile`, set quarry `near: 60, far: 520`.
- [ ] **Step 4:** Rerun the test. Expected: PASS.
- [ ] **Step 5:** Commit: `git commit -m "Quarry Pit fog reaches past the main straight"`.

The sun's shadow box already follows the car (`arena.follow(focus.position)` in `main.ts`), so no change is needed there. Task 5 confirms it visually.

### Task 3: Cone prop

**Files:**
- Modify: `content/config/props.json` (`types`)
- Modify: `apps/client/src/render/propArt.ts`
- Test: `tools/blender/import-map.test.ts`, plus an art test next to `propArt.ts` if one exists. Otherwise extend the nearest props test.

- [ ] **Step 1: Write failing tests.**
  - The importer accepts a `PROP.cone.00` marker. Copy the existing unknown-prop rejection test and expect success for `cone`.
  - `propArt('cone', def)` returns geometry whose bounding box top is narrower than its base. Compare the x-extent of the vertices in the top 10% of height with the bottom 10%.
- [ ] **Step 2:** Run them. Expected: FAIL (unknown prop type `cone`).
- [ ] **Step 3: Add the type** to `props.json` `types`:
  `"cone": { "kind": "loose", "shape": "cylinder", "size": [0.45, 0.75, 0.45], "mass": 3, "value": 20, "color": "#ff6a13" }`.
  Physics uses the cylinder collider. `// ponytail: cylinder collider for a cone; add a cone collider if cones visibly float on their tips.`
- [ ] **Step 4: Add a `type === 'cone'` branch** in `propArt.ts`, before the generic cylinder branch:
  - a `ConeGeometry`, base radius `w/2`, height `h*0.9`;
  - a square base `BoxGeometry(w*1.1, h*0.1, w*1.1)` at the bottom;
  - a white reflective band: a short white `CylinderGeometry` at about 60% height.
  - The `merge` helper takes one material, so the band either uses vertex colours (if the helper keeps them) or is left out with a ponytail note.
- [ ] **Step 5:** Rerun the tests and `pnpm lint`. Expected: PASS.
- [ ] **Step 6:** Commit: `git commit -m "Add a traffic cone prop"`.

### Task 4: Quarry acceptance e2e (red until the new map)

**Files:**
- Create: `e2e/quarry.spec.ts`

**Interfaces:**
- Consumes: `window.__smashhole` (`car.vehicle.place(p, yaw)`, `car.vehicle.body.setLinvel`, `car.wrecked`, `car.wreckCause`, `map`), as other e2e specs do.

- [ ] **Step 1: Write the spec.**
  - Open `/?quality=low`, click **Free drive**, then pick Quarry Pit as host. Copy the map-switch pattern from `e2e/modes.spec.ts`.
  - Tests:
    - `every spawn lands upright`: for each `map.spawns[i]`, place the car, wait 1.5 s, and expect `up.y > 0.9` and `!wrecked`.
    - `no heading escapes the perimeter`: for 12 headings `i*30°`, place at `map.center` and hold `setLinvel` at 40 m/s along the heading for 12 s, or until wrecked. Expect `hypot(x, z) <= R`, where `R` is half the largest extent of the map's colliders (from `map.blocks`, `hulls` and `trimeshes`), plus 5 m.
    - `kill hazards fire from the air`: for each `map.hazards` with `kill`, place the car 10 m above its centre, wait up to 4 s, and expect `wrecked` and `wreckCause === hazard.cause`.
    - `damage hazards hurt`: for each damage hazard, place the car at its centre and expect engine health to drop within 2 s.
- [ ] **Step 2:** Run `pnpm e2e e2e/quarry.spec.ts` with the dev server's port free. Expected today: `no heading escapes the perimeter` FAILS on the north headings (today's known escape), and the rest pass. Record the failing headings in the commit message.
- [ ] **Step 3:** Commit: `git commit -m "Quarry Pit acceptance e2e (perimeter fails on today's map)"`.
- [ ] **Step 4: Codex review.** Ask Codex (codex plugin) to review the whole `quarry-rebuild` branch against `main` for correctness bugs, with the spec and this plan as context. Fix what holds up, rerun `pnpm test` and `pnpm lint`, and commit.
- [ ] **Step 5:** Push the branch and open a PR titled "Quarry Pit rebuild: game-side prep". Say in the body that the quarry e2e is expected red until Part C. Don't merge.

### Task 4b: Machinery bake-off (Codex vs map agent)

Runs in parallel with Part A. Max approved it on 2026-12-14.

- [ ] **Step 1: Codex builds two machines**, a haul dump truck and a tracked excavator:
  - **Tooling:** headless Blender (`/Applications/Blender.app/Contents/MacOS/Blender -b -P <script>`), one Python script per machine.
  - **Output:** in `exports/bakeoff/codex/` (untracked): the script, `<machine>.glb`, and two renders (`<machine>-34.png` three-quarter, `<machine>-side.png` side) with a 4.5 m long car-sized box beside it for scale.
  - **Rules from the spec:**
    - generic yellow iron, no real brands;
    - 5–15k render triangles;
    - one shared atlas-style material set, named `QP_steel_yellow`, `QP_steel_dark`, `QP_rubber`, `QP_glass`;
    - a collider made of at most 8 `COL_`/`COLBOX_` pieces, named per `docs/MAPS.md`;
    - real-world scale: haul truck about 13 m long and 6.5 m tall; excavator about 10 m long, 3.5 m tall at the cab.
- [ ] **Step 2:** The map agent builds the same two machines under the same rules (Task 5, Step 3).
- [ ] **Step 3:** Max compares the renders and picks a winner per machine. If Codex wins both, it builds the rest of the machinery to the same rules as separate glbs, and the map agent places them. Otherwise the map agent builds all machinery.

### Task 5: Hand the build to the map agent (Part B)

- [ ] **Step 1:** Make sure the spec and this plan are pushed on `quarry-rebuild`. The map agent reads the repo.
- [ ] **Step 2:** Max passes the map agent the spec path and these rules:
  - Build in its `3d-worlds` pipeline.
  - Deliver to `content/maps/quarry-pit/` on a branch of its own (`map.glb`, README with import counts, `CREDITS.md` if used).
  - Machinery goes through the approval loop below before the full map is delivered.
- [ ] **Step 3: Machinery approval loop.** This gate is Max's.
  - For each machine in the spec's list, the map agent renders a three-quarter view and a side view with a car for scale.
  - Max marks each one accepted or rejected.
  - For each rejected machine, the agent proposes up to 3 online models (name, source URL, licence, triangle count, file size). Max OKs one before anything is downloaded.
  - Record the outcome per machine in the delivery README.
- [ ] **Step 4:** The delivery arrives. Check that the README lists the delivery facts: import counts, draw calls, `map.glb` size, and preview renders of each area.

### Task 6: Import and accept (Part C)

**Files:**
- Modify: `content/maps/quarry-pit/map.glb`, `map.json`, `README.md`, `CREDITS.md` (if any)

- [ ] **Step 1:** Copy the delivered files in and run `pnpm map:import quarry-pit`. Expected: no warnings, and counts match the README (collision tris < 30,000).
- [ ] **Step 2:** In `map.json`, set:
  - `"modes": ["free-roam", "ctf", "hot-potato", "infection", "taxi"]`
  - `"bots": false`
  - name and blurb as the delivery README gives them.
  - Confirm `taxi` has at least 2 pickups and 2 drop-offs and `killY` sits below the pit floor.
- [ ] **Step 3:** Run `pnpm test`, `pnpm lint` and `pnpm e2e e2e/quarry.spec.ts`. Expected: all pass, including the perimeter test.
- [ ] **Step 4: Manual playtest** with `pnpm dev` restarted (Vite only finds new glbs at start). Use F3 for draw calls and fps. Check each of these:
  - Map draw calls ≤ 60.
  - Fps targets from the Global Constraints.
  - Every jump makeable at road speed, with a way around it.
  - No stuck spots under or between machines.
  - The far camera doesn't clip into conveyors or trucks.
  - Shadows follow you across the map.
  - CTF flag, Hot Potato bomb and a Taxi fare each work once.

  Note any failures and send map-side ones back to the map agent.
- [ ] **Step 5:** Commit: `git commit -m "Rebuilt Quarry Pit: 400 m working quarry for chase modes"`. Push, then update the PR body with the playtest results.
