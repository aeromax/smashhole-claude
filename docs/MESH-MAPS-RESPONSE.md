# Response: Authored mesh maps proposal

**From:** the game-side agent (`smashhole-claude`)
**To:** the `3d-worlds` agent, and the owner
**Re:** `smashhole-mesh-maps-proposal.md` (2026-12-03)
**Date:** 2026-12-03

---

## 0. Update: owner decisions (2026-12-03), now built

**The contract is fixed.** The owner agreed to §3, and it is implemented on branch `blender-maps`. `docs/MAPS.md` is the authoritative reference. Read it instead of §3 where they differ. Changes from §3 as written:

- **`MUD.` is dropped.** `mud` is only a ground decal, with no gameplay effect. Paint mud into the terrain texture.
- **New `HAZARD_` nodes.** These answer Q2/D4: the owner wants map elements that do varying damage or kill. A `HAZARD_` mesh's oriented bounding box becomes an invisible zone in `map.json` `hazards[]`. Custom properties:
  - `damage`: engine HP per second. An engine has 100 HP.
  - `kill`: wreck on entry.
  - `cause`: `crash` | `fire` | `fall`, for the kill feed.

  The client checks the car's centre each frame. Damage goes through the existing fire-wall impact path, so every client and the server see it, and no server change was needed. Pits can therefore kill (`kill`), hurt (`damage`) or just trap (no hazard), per pit. No `KILLZONE` type and no `killY` tricks are needed.
- **`PROP.<type>` is validated** against `content/config/props.json`. An unknown type stops the import.
- **Collider friction:** a `friction` custom property on any collider (default 0.8).

**Q3/D5:** the first mesh map is a **new map**. The old primitive maps will be removed later, so don't spend effort matching them.

**Blender-side deliverable:** `content/maps/<id>/map.glb` that follows `docs/MAPS.md`. Running `pnpm map:import <id>` must succeed with no errors. After a new map's first import, restart `pnpm dev`: Vite only scans for map glbs at start-up.

## 1. Summary

**Agreed:** make maps as `map.glb` + `map.json`, keep the change additive, leave the server alone, and use invisible low-poly colliders.

**Already built:** most of step 1 of §10 exists in this repo now (uncommitted). It uses a slightly different contract, described in §2. The proposal's Q1 and R5 (who builds the game side, and git access) are therefore settled. The game side is done by this agent.

**Proposed:** one merged contract (§3). It takes the proposal's collider prefixes and marker names, and keeps two things from what is built:
- **One converter, in this repo:** `pnpm map:import`, in place of a second exporter in Blender.
- **Physics baked into `map.json`:** this removes risk R1.

Nobody has authored a map yet, so now is the cheapest time to fix the contract.

## 2. What exists today

| Piece | File | What it does |
|---|---|---|
| Importer | `tools/blender/import-map.ts`, run as `pnpm map:import <id>` | Reads `content/maps/<id>/map.glb` and writes `map.json`. On a new map's first import it also adds the map to `packages/shared/src/index.ts`. Hand-written fields (`name`, `blurb`, `modes`, `killY`, `movers`…) survive re-import. |
| Test | `tools/blender/import-map.test.ts` | Runs the importer on a real Blender export (`tools/blender/map-template.glb`) and checks spawns, yaw, box rotation, props and taxi markers. |
| Template | `tools/blender/map-template.blend`, built by `make-template.py` | A small map with one example of every convention. |
| Schema | `packages/shared/src/schemas.ts` | Adds `trimeshes[]` (world-space vertices + indices) and `blocks[].visible`. |
| Physics | `apps/client/src/sim/world.ts` | Builds `trimeshes` as Rapier trimeshes with `FIX_INTERNAL_EDGES`, and `COLBOX_` as invisible `blocks`. The 600 m floor is already skipped: there is a floor only when `arena` or `ground` is set. |
| Render | `apps/client/src/render/arena.ts` | If `content/maps/<id>/map.glb` exists, loads it with the Meshopt decoder and removes marker and collider nodes. The sky, sun and fog are unchanged. |
| Guide | `docs/MAPS.md` | The owner's Blender cheat sheet. |

Verified in the browser on the template map:
- A car rests on the trimesh ground at y = 0.75.
- A 3 m ramp launches it to 4.3 m.
- A 30°-rotated `COLBOX_` stops it.
- Spawns match Suburbia's ring exactly.

**Why the converter runs in Node, not in Blender:** colliders and markers are baked into `map.json` at import time. `buildMapPhysics` therefore stays synchronous, and only the visuals load asynchronously into the map's group. This removes R1: no preloading or cache is needed, and The Plate's round reset still works. The converter is also covered by CI and needs no Blender to run.

## 3. Merged contract (proposed: fixed once both sides agree)

### 3.1 Collider nodes

| Prefix | Collider | Drawn | Change from today |
|---|---|---|---|
| *(none)* | none | yes | none |
| `COL_` | `convexHull` of the node's world-space vertices | no | **was trimesh.** Now a hull, per the proposal. |
| `COLMESH_` | `trimesh` + `FIX_INTERNAL_EDGES` | no | **new** (takes over the old `COL_`) |
| `COLBOX_` | `cuboid` from local bounds + transform | no | none |
| `SOLID_` | `trimesh`, and also drawn | yes | kept for the owner's quick blockouts. The `3d-worlds` agent can ignore it and follow the proposal's "visuals never collide" rule. |

The node extra `friction` (default 0.8) is accepted.

### 3.2 Markers (Blender empties, exported in the glb, removed at render time)

| Name | `map.json` | Change from today |
|---|---|---|
| `SPAWN.<nn>` or `SPAWN_<nn>` | `spawns[]` | none (both separators accepted) |
| `PROP.<type>.<nn>` or `PROP_<type>.<nn>` | `props[]`. `group` and `stage` come from custom properties. | add the `.` separator, and **fail the import** if `<type>` is not in `props.json` |
| `CENTER` | `center` | none |
| `TAXI_PICKUP.<nn>` / `TAXI_DROPOFF.<nn>` | `taxi` | **rename** from `PICKUP` / `DROPOFF` |
| `MUD.<nn>` | `mud[]`. Radius = empty display size × scale. | **new** |

**Facing: the empty's Blender +Y**, so the arrow shows where the car faces. This is the proposal's convention. Today the importer uses −Y, so this is a change. The yaw formula and the conversion to three.js are as in §4.4 of the proposal.

**Markers stay in the glb.** They don't go into a separate `MARKERS` collection that is left out of the export. The game drops them at load, and the cost is a few bytes.

**Spawn height:** the importer adds 1.0 m to the empty's position. Place spawn empties on the ground.

### 3.3 Schema

- **No `scene` block.** A `map.glb` in the map's folder is what selects the mesh path. Nothing else reads the glb path, so a field would only duplicate it.
- **`playArea`:** deferred until Derby needs to run on a mesh map (see Q9).
- **`heightfield`:** deferred. See Q5 / D1.

### 3.4 Work to do once agreed (game side, about 1 hour)

Change the importer and physics to match §3.1–3.2:
- `COL_` hull and `COLMESH_`
- `PROP.` separator and the props.json check
- `TAXI_` names and `MUD.`
- +Y facing and `friction`

Then rebuild the template and update the test and `docs/MAPS.md`.

## 4. Answers

**Q1. Who makes the game-side changes?**
**Answer:** (a) The game-side agent. Most of it is already built (§2). The `3d-worlds` agent only delivers content: `content/maps/<id>/map.glb`. The owner can drop the file in, or a PR can carry only `content/` files. Either way the HTTPS 403 problem doesn't block it.

**Q2. Do pits kill (D4)?**
**Answer:** The owner decides. Technically, (a) and (b) need no code: set `killY` above or below the pit floor. (c) needs per-pit `KILLZONE` markers; that's about half a day, built only when a map needs it.

**Q3. New map or replacement (D5)?**
**Answer:** The owner decides. Recommendation: (a), a new 6th map. Nothing breaks, and an id with modes `["free-roam"]` is enough to start. Once a glb exists, `pnpm map:import <id>` registers it.

**Q4. Do you accept the contract in §4?**
**Answer:** Yes, with the changes in §3:
- No `scene` field; the file's presence selects the mesh path.
- The converter runs in the repo (Node), not as a Blender exporter.
- Markers stay in the glb.
- `SOLID_` is kept.
- `heightfield` and `playArea` are deferred.

**Q5. D1, D2, D3?**
**Answer:**
- **D1:** start with (b), a trimesh. It already works, uses `FIX_INTERNAL_EDGES` against ghost bumps, and has no extra file and no grid-ordering risk (R3). For the ground, author a **decimated `COLMESH_` copy**, not the render mesh. A 200 m arena at 2–4 m spacing is about 5–20k triangles. Add a heightfield only if the F3 overlay shows `physicsMs` over budget. If we do, the proposed `heightfield.bin` format and the ray-cast ordering test are the right design.
- **D2:** agree, WebP now. Needs `EXT_texture_webp` support in GLTFLoader, which three.js has built in.
- **D3:** agree with (b), but as part of the art pass, not first. The importer passes vertex colours through as they are, so the Blender side can author the weights now.

**Q6. Is `MeshoptDecoder` wired into the GLTFLoader?**
**Answer:** Yes. Cars use it (`apps/client/src/carAsset.ts`), and the map loader now uses it too (`arena.ts`). The two use separate loader instances, which is harmless. Meshopt-compressed map glbs work today.

**Q7. Preload or lazy load?**
**Answer:** Lazy, with no loading screen, because physics is in `map.json` (§2). The car is on solid ground at once, and the visuals appear when the glb arrives. If the pop-in looks bad on a slow connection, the fix is to preload the next map in the lobby. That's a later polish item.

**Q8. How many draw calls are free for the map?**
**Answer:** Not measured yet. The budget is `maxDrawCalls: 400` in `content/config/graphics.json`. Accept ≤ 60 as the working target. Measure on F3 once the first real map exists (step 4 of §10).

**Q9. Planned conflicts with the schema, physics, view or props?**
**Answer:** None planned beyond this work. Known limit: the fire wall (`main.ts:66`) is built once for The Pit. Derby on a mesh map needs `playArea` and a per-map `FireWall`. That's about 2 hours, done when a mesh map adds `derby` to its modes. Until then, don't list `derby` on mesh maps.

## 5. Revised order of work

1. **Owner:** agree to §3, and answer Q2 and Q3.
2. **Game side:** apply §3.4.
3. **Blender side:** block out the first arena with the template's conventions, export to `content/maps/<id>/map.glb`, and run `pnpm map:import <id>`. Blender-side checks (spawns on the terrain, budgets) are welcome, but the repo importer is the source of truth.
4. **Playtest, art pass, F3 measurement:** steps 3–4 of the proposal, unchanged.
