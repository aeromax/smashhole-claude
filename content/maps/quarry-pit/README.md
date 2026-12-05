# Quarry Pit: delivery

## Quarry surface and mesh pass

The shipped model uses new rock, compacted-dirt, gravel and weathered-steel textures with normal and roughness maps. The high cliff faces have additional ledges and fracture detail, and the upper benches have angular talus. The crusher has a recessed opening, cast teeth, reinforcement ribs, bolt heads and weathered safety paint.

The crusher casing, terrain detail and talus are visual meshes. The existing collision, race lines, spawns and hazards come from the original named marker and collider nodes. Import the shipped `map.glb` into Blender to edit this revision.

Built by `scripts/quarry/` in `3d-worlds`. Spec: `docs/superpowers/specs/2026-12-03-quarry-pit-design.md`.

## Files

| File | What it is |
|---|---|
| `map.glb` | The current visual asset with embedded JPEG textures and the original collision markers. |
| `map.json` | For reference only: what the game's importer produced from this glb in `3d-worlds`. Your `pnpm map:import` writes the real one. |

## Install on `blender-maps`

1. Copy `map.glb` to `content/maps/quarry-pit/map.glb`.
2. Run `pnpm map:import quarry-pit`. It should report 8 spawns, 17 props, 3 hazards, 6 boxes, 37 hulls and 3 meshes, with no warnings.
3. In the new `content/maps/quarry-pit/map.json`, set:
   - `"name": "Quarry Pit"`
   - `"blurb": "A hole in the ground with ideas above its station."`
   - `"modes": ["free-roam"]`
4. Restart `pnpm dev` (Vite only finds new map glbs at start-up), then pick **Quarry Pit** under Host.

## Playtest checklist (spec §1)

- [ ] All 8 spawns: the car lands on its wheels, facing the middle.
- [ ] North and east ramps: drive up at speed, with no bump at the top.
- [ ] Both kickers launch into the bowl. The north one lands near the gravel trap.
- [ ] The tabletop gets clean air at speed.
- [ ] Sump: driving in wrecks you ("fall" in the kill feed).
- [ ] Drum yard: sitting in it kills the engine in ~4 s ("fire").
- [ ] Crusher mouth: driving in wrecks you ("crash").
- [ ] Gravel trap: low grip. Note whether it feels like a trap (spec risk R-1).
- [ ] Drive the whole outer loop flat out: you can't get past the rock wall anywhere, and you don't snag on it.
- [ ] Explosive clusters chain. The south one can blow a car toward the sump.
- [ ] F3 overlay: map draw calls ≤ 60 (Blender counts 15), fps holds.

## Rebuild

`python3 scripts/quarry/bridge.py build`, then `python3 scripts/quarry/bridge.py export path=<abs>/exports/quarry-pit/map.glb`, then `node tools/importcheck/check.mjs exports/quarry-pit/map.glb exports/quarry-pit`. The export runs in a headless Blender, so it can't crash the open session. Every build saves `blend/quarry-pit.blend`.
- [ ] Jump from both kickers and look around: no void, seams or map edge visible.

## Known limits

- Derby isn't listed in `modes` until the game side builds Q-F1 (per-map fire wall).
- The file is uncompressed until the optimize step (Q-F2) exists. Textures are JPEG, not WebP: today's `import-map.ts` reads with a bare `NodeIO()`, which rejects any required glTF extension (`EXT_texture_webp`, and meshopt later). See Q-F5.
- The drum-top glow is capped at emission strength 1, to avoid `KHR_materials_emissive_strength` (the importer warns on it).
- The fire is shown only by glowing drum tops. Real flames need game-side VFX (risk R-3).
