# Deformable Ground Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Soft ground on The Pit that takes ruts, raised edges and craters from every car, with real collision, per-surface grip, dirt spray and tracks, kept in step for late joiners.

**Architecture:** A pure height/surface/disturbed grid (`sim/ground.ts`) is carved by wheel contacts and craters. Changed 16 m tiles are rebuilt as Rapier heightfield colliders (`sim/groundPhysics.ts`) and as three.js meshes (`render/groundView.ts`), with a capped rebuild rate. Each client carves every car locally (own car from Rapier wheel data, remote cars from interpolated poses). A late joiner gets a compressed copy relayed by the server from the host.

**Tech Stack:** TypeScript, Rapier 0.21 (`@dimforge/rapier3d-compat`), three.js 0.187, three.quarks, Colyseus server, zod, vitest (`pnpm test`), `pnpm lint` (eslint + typecheck).

**Spec:** `docs/superpowers/specs/2026-12-11-deformable-ground-design.md`

## Global Constraints

- Maps without `terrain` must build exactly the same physics and visuals as now. Existing `vehicle.test.ts` passes unchanged.
- Surfaces: `concrete`, `grass`, `dirt`, `mud`. Max depth: mud 0.35 m, dirt 0.15 m, grass 0.08 m, concrete 0.
- Grip multipliers: concrete 1.0, grass 0.85, dirt 0.85, churned dirt 0.75, mud 0.5.
- Default cell 0.25 m. Tiles are 64 × 64 cells (16 m) and share edge samples.
- Tile rebuild: at most 10 Hz per tile, at most 2 tiles per frame.
- Craters: only `ImpactEvent`s with `attackerId`, one per attacker/victim pair within 0.3 s, never from `impactLog` replay. Depth cap 0.25 m, clamped to the surface's max depth.
- Ground snapshot: Int8 heights at 5 mm steps (−0.64 to +0.635 m), then `disturbed` bytes, deflate via `CompressionStream`. Server rejects over 256 KB and never stores it. Joiner falls back to fresh ground after 3 s.
- Ground resets on `roundStart` and map change. Free-roam never resets.
- Escape rule: the lowest power-to-weight car must drive out of full-depth mud on throttle alone.
- Tuning numbers live in `content/config/ground.json`, not in code or map data.

## Review Focus

1. **Heightfield axis orientation:** a dent carved at world (x, z) must be where Rapier collides, not mirrored or transposed. Pinned in Task 3 (raycast test).
2. **Tile seams:** a dent on a tile edge must change both neighbouring tiles, or a wheel drops through a seam step. Pinned in Task 2 (edge-dirty test) and Task 3 (seam raycast test).
3. **A car resting on a tile while it rebuilds:** it must not fall through or get launched. Pinned in Task 3 (resting-body rebuild test).
4. **Malformed or hostile snapshot bytes:** wrong length or garbage must leave the grid untouched. Pinned in Task 2 (decode rejects bad length) and Task 9 (server drops oversize; client ignores failed decompression).
5. **Host leaves before replying:** the joiner must not wait forever. Pinned in Task 9 (3 s fallback test).

---

### Task 1: Schema, ground config, message id

**Files:**
- Modify: `packages/shared/src/schemas.ts` (add to `MapDefSchema`, near `mud`)
- Create: `content/config/ground.json`
- Modify: `packages/shared/src/index.ts` (load `groundConfig` like `damageConfig`)
- Modify: `packages/shared/src/net.ts` (`MSG.ground: 'gr'`)
- Modify: `apps/server/src/rooms/MatchRoom.ts:56` (`RATES[MSG.ground] = 2`)
- Test: `packages/shared/src/config.test.ts`

**Interfaces:**
- Produces:
  - `SurfaceSchema = z.enum(['concrete','grass','dirt','mud'])`, `type Surface`
  - `MapDef['terrain']`: `{ center: [x,z]; size: [sx,sz]; cell: number /*0.25*/; surface: Surface /*'dirt'*/; zones: { position: Vec3; radius: number; surface: Surface }[] } | undefined`
  - `groundConfig: GroundConfig` with:
    `surfaces: Record<Surface, { softness: number; maxDepth: number; grip: number; churnedGrip: number; drag: number; color: string; churned: string; spray: string | null }>`,
    `roll`, `spin`, `slipCap`, `backShare`, `rimMaxFactor`, `churnedAt` (0–255), `tileCells` (64), `rebuildHz` (10), `maxTileRebuildsPerFrame` (2), `craterMaxDepth` (0.25), `craterDepthPerImpulse`, `craterRadiusPerImpulse`, `craterDedupeSeconds` (0.3), `landingMinDrop`, `snapshotMaxBytes` (262144), `snapshotWaitSeconds` (3), `quantStep` (0.005)
  - `MSG.ground = 'gr'`

- [ ] **Step 1: Write failing tests:** `groundConfig` parses, with `surfaces.mud.maxDepth === 0.35`, `surfaces.dirt.maxDepth === 0.15`, `surfaces.grass.maxDepth === 0.08`, `surfaces.concrete.maxDepth === 0`, grips `1 / 0.85 / 0.85 / 0.5`, `surfaces.dirt.churnedGrip === 0.75`. `MapDefSchema.parse({...thePit, terrain: { center:[0,0], size:[120,84] }})` gives `cell === 0.25`, `surface === 'dirt'`, `zones` `[]`.
- [ ] **Step 2: Run** `pnpm test packages/shared`. Expected: FAIL (no `groundConfig`, no `terrain`).
- [ ] **Step 3: Implement** the schema, the JSON (concrete softness 0, `spray: null`; set `churnedGrip` equal to `grip` for every surface except dirt), the loader and `MSG.ground`. Add `[MSG.ground]: 2` to the server's `RATES`.
- [ ] **Step 4: Run** `pnpm test packages/shared && pnpm lint`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(ground): terrain schema, ground config, MSG.ground`.

### Task 2: Ground model (pure)

**Files:**
- Create: `apps/client/src/sim/ground.ts`
- Test: `apps/client/src/sim/ground.test.ts`

**Interfaces:**
- Consumes: `MapDef`, `groundConfig`, `Surface` (Task 1)
- Produces:
  ```ts
  export interface Grid { x0: number; z0: number; cell: number; nx: number; nz: number; // cells; samples are (nx+1)*(nz+1), index iz*(nx+1)+ix
    height: Float32Array; surface: Uint8Array; disturbed: Uint8Array; tilesX: number; tilesZ: number }
  export const SURFACES: readonly Surface[]; // index = surface byte
  export interface WheelContact { x: number; z: number; heading: number; width: number; length: number; load: number /*N*/; slipLong: number; dt: number }
  export function createGrid(map: MapDef): Grid | null            // null without map.terrain
  export function resetGrid(g: Grid): void                        // heights and disturbed to 0, surfaces kept
  export function applyWheel(g: Grid, c: WheelContact, dirty: Set<number>): void
  export function applyCrater(g: Grid, x: number, z: number, radius: number, depth: number, dirty: Set<number>): void
  export function surfaceAt(g: Grid, x: number, z: number): Surface   // 'concrete' outside the grid
  export function heightAt(g: Grid, x: number, z: number): number     // bilinear, 0 outside
  export function gripAt(g: Grid, x: number, z: number): number       // churnedGrip when disturbed >= churnedAt
  export function tileIndex(g: Grid, tx: number, tz: number): number  // tz*tilesX+tx
  export function encodeGround(g: Grid): Uint8Array                    // samples Int8 heights then samples disturbed bytes
  export function decodeGround(g: Grid, bytes: Uint8Array): boolean    // false and grid untouched on wrong length
  ```
- Surface setup in `createGrid`: base `terrain.surface`; then `terrain.zones` and every `map.mud` circle as `mud`; then any sample inside a solid `map.blocks` footprint (XZ, use `half` and `rot[1]`) or a `map.ramps` footprint becomes `concrete`.

- [ ] **Step 1: Write failing tests** (build a tiny test map: terrain 16 × 16 m at `cell` 0.25, one mud zone):
  - `createGrid` returns null for `maps['the-plate']`. For the test map it sizes `nx = nz = 64`, gives `surfaceAt` inside the mud zone `'mud'` and inside a solid block `'concrete'`.
  - `applyWheel` repeated 1000× at one spot never takes `height` below `-0.15` on dirt or `-0.35` on mud.
  - With equal `load` and `dt`, `slipLong = 2` sinks the centre more than `slipLong = 0`.
  - Volume is conserved: after 20 small `applyWheel` calls that never reach max depth, the sum of `height` is within 1e-4 of 0 and samples beside the footprint are > 0 (raised edges).
  - `applyWheel` on concrete changes nothing.
  - `applyCrater(…, radius 2, depth 1)` gives a centre of `-0.15` on dirt (clamped) and a ring at about 1.2 × radius that is > 0.
  - Rims never exceed `maxDepth * rimMaxFactor`.
  - A contact centred on a tile edge (x = 16 m in a 32 m grid) adds both tile indices to `dirty`.
  - `decodeGround(encodeGround(g))` round-trips heights to within 0.0025 and copies `disturbed` exactly. A 1-byte-short array returns false and leaves the grid unchanged.
  - `gripAt` on dirt is 0.85, and 0.75 once `disturbed >= churnedAt`.
- [ ] **Step 2: Run** `pnpm test apps/client/src/sim/ground.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement.** Sinkage per covered sample: `softness * (load / 1e4) * (roll + spin * min(|slipLong|, slipCap)) * dt`, limited so height stays ≥ −maxDepth. Volume actually removed goes to a one-cell band beside the footprint on both sides (perpendicular to `heading`). When |slipLong| > 0.5, the `backShare` fraction goes to the band behind instead. Cap each spill sample at `maxDepth * rimMaxFactor`, and if it's capped, drop the excess (that's the only place conservation may break). Raise `disturbed` under the footprint, saturating at 255. The crater is a cosine bowl plus a rim ring of equal volume, with depth `min(depth, craterMaxDepth)` and the same clamps. Mark dirty every tile whose sample range (including shared edges) a changed sample touches.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(ground): pure ground grid model`.

### Task 3: Physics tiles

**Files:**
- Create: `apps/client/src/sim/groundPhysics.ts`
- Modify: `apps/client/src/sim/world.ts:23-25` (floor cuboid split around the terrain rectangle)
- Test: `apps/client/src/sim/groundPhysics.test.ts`

**Interfaces:**
- Consumes: `Grid`, `tileIndex` (Task 2), `groundConfig.rebuildHz`, `maxTileRebuildsPerFrame`, `surfaces[*].grip` (only for collider friction, where the tile's dominant surface sets it)
- Produces:
  ```ts
  export class GroundPhysics {
    constructor(R: Rapier, world: RAPIER.World, body: RAPIER.RigidBody, grid: Grid)
    markDirty(tiles: Iterable<number>): void
    flush(now: number): number   // rebuilds up to the per-frame cap of dirty tiles whose last rebuild is >= 1/rebuildHz ago; returns count
    rebuildAll(): void           // ignores caps (load, reset, snapshot)
    dispose(): void
  }
  ```
  `buildMapPhysics` returns `{ ..., groundBody: RAPIER.RigidBody }`. When `map.terrain` is set, the floor is four cuboids around the terrain rectangle instead of one, so the heightfield is the only floor inside it.

- [ ] **Step 1: Write failing tests** (real Rapier, as in `vehicle.test.ts`):
  - A downward `world.castRay` from (x, 5, z) over a −0.15 dent carved at (x, z), away from the centre and off-axis (for example x = 3.1, z = −5.4), hits at y ≈ −0.15 ± 0.02, and a ray 2 m away hits y ≈ 0. This is the orientation check.
  - A dent on a tile seam hits ≈ −0.15 from both sides of the seam after `flush`.
  - Marking 5 tiles dirty, then `flush` returns 2, then 2, then 1 across three frames spaced ≥ 0.1 s apart. Calling `flush` again within 0.1 s for the same tile returns 0.
  - A `Vehicle` resting on a tile for 60 steps, with that tile rebuilt every 6th step, stays within 0.05 m of its starting height.
  - `buildMapPhysics(maps['the-pit'])` without terrain still makes a single floor collider (no change).
- [ ] **Step 2: Run** `pnpm test apps/client/src/sim/groundPhysics.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** One `ColliderDesc.heightfield(rows, cols, heights, scale)` per tile, translated to the tile centre. Fill the column-major heights matrix in whatever order makes the orientation test pass. Rebuild means remove the old collider and create the new one on the same fixed body, between physics steps.
- [ ] **Step 4: Run** the tests and `pnpm test apps/client/src/sim`. Expected: PASS, including the unchanged `vehicle.test.ts`.
- [ ] **Step 5: Commit** `feat(ground): heightfield tiles with capped rebuilds`.

### Task 4: Wheel contacts, per-wheel grip and sunk drag

**Files:**
- Create: `apps/client/src/sim/groundContacts.ts`
- Modify: `apps/client/src/sim/vehicle.ts` (per-wheel grip multiplier at `:167`, sunk drag)
- Test: `apps/client/src/sim/groundContacts.test.ts`, `apps/client/src/sim/vehicle.test.ts` (add cases)

**Interfaces:**
- Consumes: `WheelContact`, `Grid`, `gripAt`, `heightAt` (Task 2), `Pose` (`net/interp.ts`)
- Produces:
  ```ts
  export function slipLong(wheelOmega: number, radius: number, forwardSpeed: number): number  // (omega*r - v) / max(|v|, 1)
  export function ownContacts(v: Vehicle, def: CarDef, dt: number, out: WheelContact[]): void
  // uses wheelIsInContact, wheelContactPoint, wheelSuspensionForce, wheelRotation delta; heading from body yaw plus wheelSteering
  export class RemoteContacts { constructor(def: CarDef); sample(pose: Pose, dt: number, out: WheelContact[]): void }
  // wheel pos = pose transform of wheel mount minus suspension[i]; load from (restLength - suspension[i]) * stiffness * mass share; skips when pose.stale
  ```
  `Vehicle` gets `wheelGrip: number[]` (default all 1, multiplied into `setWheelFrictionSlip`) and `sunkDepth: number` (set by the caller, mean depth of wheels below their original surface). Drag force against linear velocity: `def.mass * groundConfig.surfaces[s].drag * sunkDepth`, applied in `step`.

- [ ] **Step 1: Write failing tests:**
  - `slipLong(20, 0.3, 0)` is 6. `slipLong(10, 0.3, 3)` is 0. `slipLong(0, 0.3, 10)` is −1 (locked wheel).
  - `RemoteContacts.sample` with a level pose at origin and `suspension` equal to rest gives 4 contacts at the wheel XZ positions. A `stale` pose gives none.
  - A vehicle with `wheelGrip = [0.5, 0.5, 0.5, 0.5]` slides further than one at 1 in the same handbrake turn.
  - **Escape rule:** take the car in `cars` with the lowest peak horsepower ÷ mass (the `accel` figure in `carStats.ts:11`; export that `horsepower` helper). Sit it in a −0.35 mud pit made with `createGrid`, `GroundPhysics` and `sunkDepth = 0.35`, then full throttle for 6 s. It leaves the pit (horizontal distance > pit radius).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Tune `mud.drag` and `mud.softness` in `ground.json` until the escape test passes.
- [ ] **Step 4: Run** `pnpm test apps/client/src/sim`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(ground): wheel contacts, surface grip, sunk drag`.

### Task 5: Craters from impacts and landings

**Files:**
- Modify: `apps/client/src/sim/ground.ts` (add gate and landing check)
- Test: `apps/client/src/sim/ground.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export class CraterGate { allow(ev: ImpactEvent, now: number): boolean } // false if attackerId null or same {attacker,victim} pair within craterDedupeSeconds (either order)
  export function landingCrater(prevVy: number, vy: number, wheelsOnGround: number): number | null // returns (vy - prevVy) when it is >= landingMinDrop and wheelsOnGround > 0, else null; feed to craterSize
  export function craterSize(size: number): { radius: number; depth: number } // radius = size*craterRadiusPerImpulse, depth = min(size*craterDepthPerImpulse, craterMaxDepth); impacts pass ev.impulse
  ```

- [ ] **Step 1: Write failing tests:** `CraterGate` rejects `attackerId: null`. It accepts A→B, then rejects B→A 0.1 s later, then accepts A→B at 0.4 s. `landingCrater(-12, 0, 4)` is non-null, `landingCrater(-3, 0, 4)` is null, `landingCrater(-12, 0, 0)` is null. `craterSize(1e7).depth === 0.25`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(ground): crater gating and landing detection`.

### Task 6: Ground mesh and tracks

**Files:**
- Create: `apps/client/src/render/groundView.ts`
- Modify: `apps/client/src/render/arena.ts:107-122` (skip the dirt disc and mud decals inside the terrain rectangle when `map.terrain` is set)
- Test: `apps/client/src/render/groundView.test.ts`

**Interfaces:**
- Consumes: `Grid`, `SURFACES` (Task 2), `groundConfig.surfaces[*].color/churned`
- Produces:
  ```ts
  export class GroundView { readonly group: THREE.Group; constructor(grid: Grid); update(tiles: Iterable<number>): void; updateAll(): void; dispose(): void }
  ```
  One `BufferGeometry` per tile with a vertex per sample, `MeshStandardMaterial({ vertexColors: true, roughness: 0.95 })`, `receiveShadow`. Vertex colour = lerp(surface color, churned color, disturbed/255).

- [ ] **Step 1: Write failing tests** (three.js runs in node): after carving a −0.1 dent and `update(dirty)`, the matching vertex's y is −0.1 and its colour differs from an untouched vertex. `group.children.length === tilesX * tilesZ`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** (`computeVertexNormals` on update).
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(ground): deformable ground mesh with track colouring`.

### Task 7: Dirt spray and burnout smoke

**Files:**
- Modify: `apps/client/src/vfx/effects.ts:155` (add `'dirt'` preset: gravity instead of rise, life 0.4–0.9, cone backwards, tint set per frame from `surfaces[s].spray`)
- Modify: `apps/client/src/car.ts:89-95, 336-340` (dirt emitter on driven wheels; tire smoke also on longitudinal slip when on concrete)
- Test: `apps/client/src/car.test.ts`

**Interfaces:**
- Consumes: `slipLong` (Task 4), `surfaceAt` (Task 2)
- Produces: `export function sprayRate(slip: number, surface: Surface): number` in `car.ts`: 0 on concrete or |slip| < 0.3, otherwise rising with |slip|. `Car.updateGroundFx(grid: Grid | null, slips: number[])` drives dirt and smoke rates per wheel.

- [ ] **Step 1: Write failing tests:** `sprayRate(2, 'concrete') === 0`, `sprayRate(0.1, 'dirt') === 0`, `sprayRate(2, 'mud') > sprayRate(1, 'mud') > 0`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Driven wheels are the same set as today's tire emitters (`!w.steer`). Remote cars get spray too, from `RemoteContacts` slips.
- [ ] **Step 4: Run** `pnpm test apps/client/src/car.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(ground): dirt spray and burnout smoke`.

### Task 8: Wire into the game loop, enable on The Pit

**Files:**
- Modify: `apps/client/src/main.ts` (`loadMap` ~`:105`, `step` ~`:541-560`, render loop ~`:875`, `MSG.impact` handler `:394`, `roundStart` `:287`)
- Modify: `content/maps/the-pit/map.json` (add `"terrain": { "center": [0, 0], "size": [124, 88] }`)

**Interfaces:**
- Consumes: everything above.
- Behaviour:
  - `loadMap`: `grid = createGrid(map)`. If a grid exists, create `GroundPhysics(…, mapPhys.groundBody, grid)` and `GroundView`, add the view to the scene and `rebuildAll()`. Dispose both on map change.
  - `step`, before `world.step`: `ownContacts` for my car and for local bots, then `applyWheel` each, set `wheelGrip[i] = gripAt(contact)` and `sunkDepth`.
  - Render frame: `RemoteContacts.sample` for each remote car, then `applyWheel`. `landingCrater` for every car (own from `linvel`, remote from `pose.vel`). Then `physics.flush(now)` and `view.update(` the same flushed tiles `)`. Keep the view in step with physics, not ahead of it.
  - `MSG.impact` (live only, not `impactLog`): `gate.allow(ev, now)`, then `applyCrater` at the victim car's world point.
  - `roundStart` and map change: `resetGrid`, `rebuildAll`, `updateAll`.

- [ ] **Step 1: Run** `pnpm test && pnpm lint`. Expected: PASS before changes (baseline).
- [ ] **Step 2: Implement** the wiring and the map data.
- [ ] **Step 3: Run** `pnpm test && pnpm lint`. Expected: PASS.
- [ ] **Step 4: In-game check** (dev server via the preview tool, The Pit, solo): spin in place for 5 s and a hole forms with dirt spray. 10 laps of the same line give visible ruts with raised edges, and the car bumps crossing them. A hay bale pushed into a rut settles in it. The mud patches bog the car, but it drives out. Frame time shows no spikes above the baseline while driving (`perf.ts` overlay). Screenshot each.
- [ ] **Step 5: Commit** `feat(ground): deformable ground live on The Pit`.

### Task 9: Late-join ground sync

**Files:**
- Modify: `apps/server/src/rooms/MatchRoom.ts` (`onJoin` `:246`, `onReconnect` `:280`, new `onMessageBytes(MSG.ground)`)
- Modify: `apps/client/src/main.ts` (handlers)
- Create: `apps/client/src/net/groundSync.ts`
- Test: `apps/server/src/app.test.ts`, `apps/client/src/net/groundSync.test.ts`

**Interfaces:**
- Server: on join or reconnect of a non-bot client, when `maps[this.state.mapId].terrain` is set, choose the source: the host if connected and not the joiner, else the earliest-joined connected non-bot. Send it `MSG.ground` JSON `{ for: joinerId }` and push the joiner onto `groundWaiting.get(sourceId)`. On `onMessageBytes(MSG.ground)` from a source, if `byteLength <= snapshotMaxBytes` and a waiter exists, shift it and `send` the bytes to that client only. Clear waiters on leave and map change. Never store the bytes.
- Client:
  ```ts
  export async function packGround(g: Grid): Promise<Uint8Array>             // encodeGround then CompressionStream('deflate')
  export async function unpackGround(g: Grid, bytes: Uint8Array): Promise<boolean> // DecompressionStream; false on any error or decode failure
  ```
  On `{ for }`, `packGround` and `room.sendBytes(MSG.ground, …)`. On bytes, if `unpackGround` succeeds, then `rebuildAll` and `updateAll`. Ignore any bytes arriving more than `snapshotWaitSeconds` after join (fresh ground stays).

- [ ] **Step 1: Write failing tests:**
  - Client: `unpackGround(g, await packGround(g))` round-trips a carved grid. Garbage bytes return false with the grid unchanged. A fresh Pit grid packs to < 10 KB.
  - Server (pattern of existing `app.test.ts` two-client tests, with the room on a terrain map): when B joins, A (host) receives `MSG.ground` `{ for: B }`. A's bytes reply reaches B and not A. A reply over 262144 bytes reaches nobody. Bytes from a client with no waiter are dropped.
  - Client fallback: bytes delivered 3.1 s after join are ignored (use fake timers).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm test && pnpm lint`. Expected: PASS.
- [ ] **Step 5: Two-client check:** client A carves ruts, client B joins, and B's ruts match A's (screenshot both at the same spot). B's car bumps on them.
- [ ] **Step 6: Commit** `feat(ground): send ground to late joiners`.
