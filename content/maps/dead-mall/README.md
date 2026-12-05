# Dead Mall ("Galleria Del Regret"): delivery

## Storefront artwork and material pass

The shipped model includes forty individual mid-1980s storefront designs. The replacement signs preserve the mall's named tenants and use faded former-tenant branding with leasing notices across vacant bays. Each source texture in [textures/storefronts](textures/storefronts) is a 1024 × 320 JPEG. The artwork uses dusty rose, jade, ochre and warm cream, with brush scripts, fashion serifs, and wide arcade lettering tailored to the individual tenants. The sign faces and wayfinding sample a single embedded atlas. For edits in Blender, import the shipped `map.glb`, then update the corresponding sign region or replace the material on an individual face before exporting.

The visual mesh also includes bronze window mullions, ceramic kickplates, closed-store shutters and terrazzo inlays. The floor, plaster and ceiling use roughness and normal maps. The exterior and interior remain part of the same map.

Built by `scripts/mall/` on `scripts/mapkit/`. Spec: `docs/superpowers/specs/2026-12-03-dead-mall-design.md`.

| File | What it is |
|---|---|
| `map.glb` | The current visual asset with embedded JPEG textures and the original collision markers. |
| `map.json` | For reference only: what the game's importer produced here. `pnpm map:import` writes the real one. |

## Install on `blender-maps`

1. Copy `map.glb` to `content/maps/dead-mall/map.glb`.
2. Run `pnpm map:import dead-mall`. It should report 8 spawns, 73 props, 3 hazards, 279 boxes, 22 hulls and 1 mesh, with no warnings. Marker names carry a `dm` tag (`SPAWN.dm00`, `PROP.tires.dm03`, `CENTER.dm`) so they cannot clash with other maps in the same Blender file; the importer reads only the prefix.
3. In `content/maps/dead-mall/map.json`, set:
   - `"name": "Galleria Del Regret"`
   - `"blurb": "Closed since 1991. The pretzel grease never left."`
   - `"modes": ["free-roam"]`
4. Restart `pnpm dev` and pick the map under Host.

## Playtest checklist

- [ ] All 8 spawns land on their wheels (ring concourse ×4, wing ×2, garage ×2).
- [ ] Atrium escalator: straight run-up from the south concourse; you roll onto the north deck with no bump.
- [ ] Deck jumps: north rail gap (x 0–8) and east rail gap (y −6…2) drop 6 m into the atrium. The collapsed east deck end drops onto rubble.
- [ ] Garage: ramp A (ground → L2), ramp B (L2 → roof). The roof's south parapet gap launches you onto the apron.
- [ ] Skybridge: garage L2 → glass bridge → upper corridor → north deck, with no ceiling scrape.
- [ ] Collapsed floor (south concourse) and elevator shaft (north deck): both wreck you ("fall").
- [ ] Pizza Butt kitchen grease fire: kills the engine in ~4 s ("fire").
- [ ] Fountain basin: hard to climb out of.
- [ ] Anchor: the fallen truss reaches the mezzanine. Tires, crates and the hidden fuel tank chain.
- [ ] Camera sweeps: the far camera (F-key) in the wing stores, under the decks and in the garage. Never void, never inside a ceiling.
- [ ] F3: map draw calls ≤ 60, fps holds. Check far parts of the mall for shadows (G5).

## Rebuild

`python3 scripts/mall/bridge.py build`, then `python3 scripts/mall/bridge.py export path=<abs>/exports/dead-mall/map.glb`, then `node tools/importcheck/check.mjs exports/dead-mall/map.glb exports/dead-mall tools/importcheck/expect/dead-mall.json`. Every build saves `blend/dead-mall.blend`, and the export runs headless.

## Known limits

- No food court tables or chairs until G1. Static storefront glass until G2.
- The sunbeams cast shadows until G3.
- Embedded JPEG material maps with uncompressed geometry.
- Roof shadows may only show near the origin (G5).
