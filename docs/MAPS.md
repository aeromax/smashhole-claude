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
4. Edit `name`, `blurb` and `modes` in `map.json`. Re-importing keeps them.
5. Run `pnpm dev`, then pick the map under **Host** in the lobby.

## Object names

Only the start of the name matters. Blender's `.001` suffixes are fine.

| Name starts with | What it becomes | Drawn? |
|---|---|---|
| *(anything else)* | Scenery | yes |
| `SOLID_` | Scenery cars collide with exactly (ground, ramps, roads) | yes |
| `COL_` | Invisible mesh collider (cheap stand-in for detailed scenery) | no |
| `COLBOX_` | Invisible box collider: the mesh's bounding box, rotation kept | no |
| `SPAWN` | Empty where a car starts. Add 8. The car faces the empty's **−Y** (Blender's "front") | no |
| `PROP_<type>` | Empty where a breakable prop goes, e.g. `PROP_gasPump`. Faces −Y | no |
| `CENTER` | Empty for the CTF flag / Hot Potato bombs | no |
| `PICKUP` / `DROPOFF` | Empties for Taxi from Hell (at least 2 of each) | no |

**Prop types:** wall, fence, billboard, canopy, crate, barrel, tires, pallet, mailbox, portaJohn, containerUp, lightPole, bowlingPin, explosiveBarrel, propane, gasPump, fuelTank, catapult, trebuchet.

**Chained set pieces:** on a `PROP_` empty, add Custom Properties `group` (text) and `stage` (number). Example: the gas station's pumps are stage 0 and its canopy is stage 1.

**Modes** for `map.json`: free-roam, derby, ctf, hot-potato, sumo, juggernaut, infection, wreck-the-world, insurance-fraud, taxi.

## Keep it fast

- Cars only collide with `SOLID_`, `COL_` and `COLBOX_` objects. Anything else is drive-through.
- Use `SOLID_` on simple shapes only. On detailed models, hide a `COL_` or `COLBOX_` stand-in inside them. The importer warns above 30,000 collision triangles.
- A car that falls below `killY` (default −20 in `map.json`) is reset to its spawn.
