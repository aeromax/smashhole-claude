# Deformable ground: wheel spin, dirt spray, tracks, ruts and craters

## Intent

Soft ground should react to the cars. A spinning wheel throws dirt and digs in. Cars leave tracks, and over a round those tracks deepen into ruts with raised edges. Hard landings and crashes leave craters. The ruts and craters are real geometry: cars bump through them, a stuck car digs itself deeper, and debris, bales and ragdolls settle into them. The aim is realism: the arena gets visibly and physically torn up as a round goes on.

## Goals

- Dirt spray from wheels that spin faster than the car is moving (longitudinal slip), coloured by the ground type under the wheel.
- Tracks: ground under wheels darkens where it has been driven over (grass tears to dirt colour).
- Deformation on soft ground:
  - Wheels push soil down by an amount that depends on the weight on the wheel and the ground type. Spinning wheels dig much more than rolling ones.
  - Displaced soil is pushed into raised edges either side of a rut, and behind the wheel when it spins.
  - Repeat passes deepen ruts up to a maximum depth for each ground type.
  - Hard landings and car-on-car crashes stamp a crater with a rim.
- Physics follows the deformed ground: the wheel raycasts, the car body, debris, hay bales and ragdolls all collide with it.
- Ground types: `concrete` (doesn't deform), `grass`, `dirt` and `mud`. Each type sets how soft it is, its maximum depth, its grip, its drag when sunk and its spray/track colour.
- Every player's game carves ruts for every car (see Networking), so all cars feel all ruts.
- Ground resets at the start of each round in round-based modes, and on map change. Free-roam never resets: the ground keeps building for the whole session.
- Players who join mid-session are sent the current ground, so their copy matches everyone else's.

## Non-goals (v1)

- Deforming Blender-baked meshes (`trimeshes` and `hulls`: Quarry Pit, Dead Mall). Soft ground is a separate map field instead.
- Soil that flows or slumps back over time.
- Rain or water.

## Anti-goals

- Hitches or stutters when ground rebuilds. A stutter is worse than shallower ruts.
- Driving that changes noticeably on maps without soft ground. Maps that don't opt in must play exactly as now.
- Ruts so deep that cars get permanently stuck. Maximum depths are tuned so a car can always rock or power out. *(My call)* The reference is the lowest power-to-weight car in the roster: sitting at full mud depth with full sunk drag, it must still drive out on throttle alone.

## Constraints and how things work today

- Physics: Rapier 0.21. Cars use `DynamicRayCastVehicleController` (`sim/vehicle.ts`). Static map geometry lives on one fixed body built in `sim/world.ts`, and today's floor is a cuboid with its top at y=0.
- Each player simulates only their own car. Other cars are played back from snapshots (`net/interp.ts`), which already include `wheelSpin` and `suspension` per wheel (`shared/net.ts:148`).
- Car-on-car impacts are already broadcast as `ImpactEvent` (`MSG.impact`). Landings are not broadcast.
- Particles run through one three.quarks `BatchedRenderer` (`vfx/effects.ts`). Tire smoke on the rear wheels is driven by sideways slip only (`car.ts:336-340`).
- `map.mud` circles on The Pit are drawn as dark decals and have no gameplay effect today.
- Rapier height maps can't be edited in place. A changed tile has to be removed and recreated.

## Approaches considered

1. **Height-map tiles that deform (chosen).** Soft ground is a grid of Rapier heightfield tiles (about 16 m each). Only changed tiles are rebuilt, at a capped rate. Real geometry for everything that collides; rebuilds stay small.
2. **One big height map, rebuilt whole.** Simpler, but every rebuild redoes the whole floor and briefly breaks every resting contact. That causes stutters and goes against the anti-goals.
3. **Fake bumps on the wheels only.** The floor stays flat and each wheel's suspension is offset by a sampled depth. The cheapest option, but the car body, debris and ragdolls ignore ruts, so it isn't realistic enough.

Chosen: 1, for realism. Max asked for ruts that physically affect cars and picked the most realistic option.

## Design

### Map data

Add an optional `terrain` field to `MapDefSchema`:

```ts
terrain: z.object({
  center: z.tuple([z.number(), z.number()]),   // x, z
  size: z.tuple([positive, positive]),         // metres along x and z
  cell: positive.default(0.25),                // metres per height sample
  surface: z.enum(['concrete', 'grass', 'dirt', 'mud']).default('dirt'),
  zones: z.array(z.object({ position: vec3, radius: positive, surface: z.enum([...]) })).default([]),
}).optional()
```

- With `terrain` present, the deformable area replaces the floor cuboid under it. Outside the area the floor stays as it is now.
- Existing `map.mud` circles are treated as `mud` zones automatically.
- Cells under solid `blocks` (roads, houses) count as concrete.
- v1 ships on **The Pit**: the bowl (120 × 84 m) is dirt, the mud patches are mud. At 0.25 m cells that's about 160k cells, around 1.3 MB with all channels. Other maps can opt in later with a soft rectangle; full 300–500 m maps are too large at this resolution.

Ground-type numbers (softness, max depth, grip multiplier, sunk drag, colours) go in shared config next to the other tuning (`shared/config.ts`), not in map data. Starting values: mud max depth 0.35 m, dirt 0.15 m, grass 0.08 m, concrete 0.

### Ground model (pure, unit-tested)

One grid holds three channels per cell: `height` (Float32), `surface` (Uint8) and `disturbed` (Uint8, for track colour). One function applies a wheel contact:

```
applyWheel(grid, { x, z, heading, width, load, slipLong, dt }) -> dirty tile set
```

- Footprint: a rectangle about the tyre's width and contact length.
- Sinkage this step = softness × load × (rolling factor + spin factor × |slipLong|) × dt. Height is clamped so it never goes below −maxDepth for that ground type.
- Displaced volume goes to cells just outside the footprint on both sides (the raised edges). While spinning, part of it goes behind the wheel instead.
- `disturbed` rises under the footprint.

`applyCrater(grid, { x, z, radius, depth })` stamps a bowl with a rim of equal volume. Its size scales with impulse.

Both functions are plain TypeScript with no Rapier or three.js, so they can be tested directly.

### Where contacts come from

- **Own car:** each physics step, for every wheel in contact (`wheelIsInContact`), read the contact point (`wheelContactPoint`) and estimate load from the suspension force (or from compression × stiffness if the force isn't exposed). Longitudinal slip = (wheel angular speed × radius − forward speed) / max(|forward speed|, 1).
- **Other cars:** each render frame, from the interpolated pose: wheel position from the car pose and the wheel's mount point minus `suspension[i]`. Load is estimated from suspension compression. Slip comes from the change in `wheelSpin` against pose velocity. Contacts are skipped while the pose is stale.
- **Craters:** car-on-car hits use the broadcast `ImpactEvent` (same spot on every screen). *(My call)* Only events with an `attackerId` make craters, because wall, prop and explosion hits also send `MSG.impact` with `attackerId: null`. Only one crater per attacker/victim pair within 0.3 s, so a two-car crash doesn't stamp twice. Events replayed from `impactLog` are ignored. Hard landings are detected locally for every car: a sudden drop in downward speed above a threshold while wheels touch soft ground.
- *(My call)* Crater depth has a fixed cap of 0.25 m, and the resulting height is clamped to the ground type's max depth, so stacked craters and craters on ruts can't dig deeper than ruts can.

### Physics tiles

- The grid is cut into tiles of 64 × 64 cells (16 m), sharing edge samples so there are no seams.
- Each tile is one `ColliderDesc.heightfield` on the map's fixed body, with the friction of its main ground type.
- Changed tiles are rebuilt after the physics step, at most 10 times a second per tile and at most N tiles per frame (start with 2). The rest wait for the next frame. This is the stutter guard.
- *(Max's choice)* Plain dirt is looser than today across the whole bowl, not only where churned or muddy: The Pit drives differently in every mode. Starting grip multipliers: concrete 1.0, grass 0.85, dirt 0.85, churned dirt 0.75, mud 0.5. They get tuned in playtest.
- Grip for each wheel: the vehicle's existing per-wheel `setWheelFrictionSlip` call (`vehicle.ts:167`) is multiplied by the grip of the ground type under that wheel.
- Drag when sunk: a force against the car's motion that grows with how deep its wheels sit below the original surface. This is what makes mud bog a car down.

### Visuals

- **Ground mesh:** one mesh per tile, with a vertex at every cell. Changed tiles update positions and normals on the same schedule as the physics tiles. Vertex colour blends from the base ground colour towards a churned colour by `disturbed`, so the same grid provides tracks with no extra texture. The Pit's flat dirt disc and mud decals are replaced inside the soft area.
- **Dirt spray:** a new `dirt` emitter type in `vfx/effects.ts` (gravity, short life, brown or green tint), attached to each driven wheel. Its rate scales with |slipLong| and it fires backwards from the contact. On concrete, the existing tire smoke handles spin instead.
- **Tire smoke** (`car.ts:336-340`) also reacts to longitudinal slip on concrete, so burnouts smoke.

### Networking

- Carving needs no new messages. Each player carves every car's contacts into their own grid, as described under "Where contacts come from".
- Copies differ by a few centimetres between players. That's acceptable, because nobody's physics depends on another player's grid.
- **Ground for late joiners** (Max's choice, over slow healing or reset-on-join). New message `MSG.ground`:
  1. When a player joins a room whose map has `terrain`, the server sends `{ for: joinerId }` to the host, or to the longest-connected player if the host is gone.
  2. That client replies with a binary snapshot: heights quantised to Int8 at 5 mm steps relative to the original surface (−0.64 to +0.635 m, which covers max depth plus raised edges), followed by the `disturbed` bytes, then compressed with the browser's built-in `CompressionStream('deflate')`. Untouched ground is all zeros, so a fresh or lightly churned Pit compresses to a few KB. Heavily churned ground is well under 100 KB.
  3. The server checks the size (reject over 256 KB) and forwards it to the joiner only. The server never reads or keeps the ground.
  4. The joiner replaces its grid, rebuilds all tiles once while the loading screen is still up, then starts carving normally. If nothing arrives within 3 s, it starts with fresh ground.
  - Contacts carved between join and snapshot arrival are lost (under a second of driving, a few cm). That's acceptable.
  - Server test: the request goes to the right peer, the reply is forwarded only to the joiner, and oversized replies are dropped.

### Performance

- Contacts: at most 4 wheels × 8 cars per step. Each touches a few dozen cells, which is trivial.
- Tile rebuilds are capped as described. The Pit has about 8 × 6 tiles.
- On low quality, the visual mesh can use every second vertex while physics keeps full resolution. That's the builder's call, based on profiling.

## Testing

- Unit tests for the ground model: sinkage stops at max depth; rolling digs less than spinning; total volume is conserved (with no clamping); concrete never changes; a crater has a rim; changed-tile tracking is correct on tile edges.
- Existing `vehicle.test.ts` must still pass on maps without terrain.
- In-game check on The Pit: spin in place to dig a hole, drive repeated laps to build ruts, check that a hay bale settles into a rut, and use a second client to confirm the other car's ruts appear and bump.

## Left to the builder

- File layout (suggested: `sim/terrain.ts` for the grid and model, `render/terrainView.ts` for the mesh, the tile rebuild inside `sim/world.ts`).
- Exact footprint shape, edge-spill pattern and tuning values.
- Whether load uses Rapier's suspension force or a compression estimate, depending on what 0.21 exposes.
- Landing-crater threshold.
