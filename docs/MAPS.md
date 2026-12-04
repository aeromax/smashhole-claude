# Building a map in Blender

Start from `tools/blender/map-template.blend`. It has one example of every rule below.

## The loop

1. Build in Blender. 1 unit = 1 metre. A car is about 4.5 m long.
2. **File → Export → glTF 2.0**:
   - Format: **glTF Binary (.glb)**
   - Include: tick **Custom Properties**
   - Transform: leave **+Y Up** on
   - Save as `content/maps/<map-id>/map.glb`, e.g. `content/maps/downtown/map.glb`
3. Run `pnpm map:import <map-id>`. This writes `map.json` and, the first time, adds the map to the game.
   **After the first import of a new map, restart `pnpm dev`.**
4. Edit `name`, `blurb` and `modes` in `map.json`. Re-importing keeps them.
5. Pick the map under **Host** in the lobby.

## Object names

Only the start of the name matters. Blender's `.001` suffixes are fine.

### Scenery and collision

| Name starts with | Cars collide with | Drawn? |
|---|---|---|
| *(anything else)* | nothing: drive-through | yes |
| `SOLID_` | its exact shape (ground, ramps, roads) | yes |
| `COL_` | its convex hull (the cheapest collider). A concave shape is built from several `COL_` pieces. | no |
| `COLMESH_` | its exact triangles (pit walls, half-pipes) | no |
| `COLBOX_` | its bounding box, rotation kept | no |

On any collider, the Custom Property `friction` (a number, default 0.8) changes the grip. Ice ≈ 0.1, tarmac ≈ 1.

### Hazards

Name a mesh `HAZARD_<anything>`. Its bounding box is an invisible zone. A car whose **centre** is inside gets hurt. Make the box about 2 m bigger than the thing it represents.

Add Custom Properties to set what it does:

| Property | Effect |
|---|---|
| `damage` (number) | Engine damage per second. An engine has 100 HP: `10` = dead in 10 s, `50` = 2 s, `200` = half a second. When the engine dies, the car burns and explodes. |
| `kill` (tick box) | Wrecks the car on entry. |
| `cause` (text) | What the kill feed says: `crash` (default), `fire` or `fall`. |

Examples: lava (`damage` 40, `cause` fire), a saw blade (`damage` 150), a crusher pit (`kill`).

Hazards are invisible. Model the lava or spikes as normal scenery, and put the `HAZARD_` box over them. If a hazard should also be solid (a spiked wall), add a `COL_` or `COLBOX_` too.

### Markers (empties)

| Name | What it is |
|---|---|
| `SPAWN.<nn>` | Where a car starts. Add 8. The car faces the empty's **+Y** (use an *Arrows* empty: the green arrow is the way it faces). Place it on the ground. |
| `PROP.<type>.<nn>` | A breakable prop, e.g. `PROP.gasPump.00`. Faces +Y. |
| `CENTER` | The CTF flag and Hot Potato bombs |
| `TAXI_PICKUP.<nn>` / `TAXI_DROPOFF.<nn>` | Taxi from Hell. At least 2 of each. |

**Prop types:** wall, fence, billboard, canopy, crate, barrel, tires, pallet, mailbox, portaJohn, containerUp, lightPole, bowlingPin, explosiveBarrel, propane, gasPump, fuelTank, catapult, trebuchet. A misspelled type stops the import with an error.

**Chained set pieces:** on a `PROP.` empty, add Custom Properties `group` (text) and `stage` (number). Example: the gas station's pumps are stage 0 and its canopy is stage 1.

**Modes** for `map.json`: free-roam, derby, ctf, hot-potato, sumo, juggernaut, infection, wreck-the-world, insurance-fraud, taxi. Don't list `derby` yet: the Derby fire wall only knows The Pit.

## Keep it fast

- Prefer `COL_` and `COLBOX_`. Use `SOLID_` and `COLMESH_` on simple shapes, or on a low-poly copy hidden inside detailed scenery. The importer warns above 30,000 collision triangles.
- A car that falls below `killY` (default −20 in `map.json`) is wrecked, or put back on its spawn in modes with respawns.
