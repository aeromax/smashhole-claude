# Quarry Pit rebuild: a big, realistic working quarry for chase modes

## Intent

Quarry Pit becomes a large, realistic working quarry that suits several game modes. It should have room to build real speed, and enough hazards, machinery, rough ground and drop-offs that driving flat out while being chased is a skill. It should look like a real quarry: terraced rock benches, haul roads, dirt and gravel, and believable heavy machinery. Nothing moves or changes during play. "Dynamic" here means rich and varied to drive through, not animated.

## Goals

- **Room to build speed.** At least one long run (about 250 m) where a car reaches top speed, with uneven ground so full speed is never free.
- **Three ways to escape a chaser, mixed through the map** (Max wants all three):
  1. **Outrun them.** Long haul roads and the pit-floor straight. You can open a gap, but you're out in the open.
  2. **Lose them.** A tight plant yard with machinery, conveyors and stockpiles. Short sight lines and several ways through, where a heavier chaser struggles.
  3. **Risk it.** Jumps and drop-offs (bench edges, a spoil-heap ramp, a gap over the flooded sump) that save time but punish a miss.
- **A loop network, not a bowl.** Every area connects to at least two others, so there is always more than one way from A to B. No dead ends a fleeing car can be trapped in, except deliberately short ones with an obvious way out.
- **Realistic quarry terrain.** Benches (terraces) cut into the pit walls, haul roads with safety berms (the waist-high dirt ridges real quarries keep along drop edges), loose rock, ruts, dips, washouts and rubble. The ground is uneven everywhere except the road surfaces, which are just rough.
- **Realistic machinery** that reads as a working site (list below). Big machines are solid obstacles. Small loose items get knocked flying.
- **Modes:** Free Roam, Capture the Flag, Hot Potato, Infection, Taxi from Hell.

## Non-goals

- Damage-focused modes: Derby, Wreck the World, Insurance Fraud and Juggernaut. Max: "probably not a good map for the game modes where we have to cause damage." Sumo is out too, since it needs a shrinking platform.
- Moving or animated machinery, and things that change during a round (collapsing ledges, rock falls).
- Deformable ground (ruts that cars dig). The deformable-ground design (`2026-12-11-deformable-ground-design.md`) leaves Blender-baked maps out of v1. This map doesn't change that.
- Computer drivers on this map. Max: "No, for now." They steer straight at targets with no route-finding, so on benches and around the sump they'd drive off edges. Route markers and bot navigation are a later project.
- Retiring Stunt Quarry. That's a separate decision for later.

## Anti-goals

- **A pretty map that plays like an open bowl,** where the fastest escape is always "drive in a straight line."
- **Cars escaping the map.** The current Quarry Pit lets a car at full speed heading north climb the wall and leave the map, ending about 207 m from the centre. The new map must have a hard perimeter that no car can climb or jump over, from any heading at any speed.
- **Ground so rough that driving is a fight everywhere.** Roads must be fast. Rough ground is the price of leaving the road or taking a shortcut.
- **Spots where cars get stuck for good:** wedged under machinery, in a pocket, or on a ledge with no way down. A car must always be able to drive out or reset.
- **A slow map.** Frame rate must hold on the same machines that run today's maps (see Constraints).
- **Real brands.** No manufacturer names, logos or recognisable trade dress on machinery. Generic yellow iron with made-up decals is fine.

## Constraints

- **Built in Blender and imported with `pnpm map:import quarry-pit`,** following the naming contract in `docs/MAPS.md`:
  - `SOLID_` (drawn and collides exactly), `COL_` (convex hull), `COLMESH_` (exact triangles, invisible) and `COLBOX_` (box).
  - `HAZARD_` boxes with `damage`, `kill` and `cause` properties.
  - Markers: `SPAWN.<nn>` (8), `PROP.<type>.<nn>`, `CENTER`, and at least 2 each of `TAXI_PICKUP.<nn>` / `TAXI_DROPOFF.<nn>`.
  - Prop types must exist in `content/config/props.json`. Today's types include crate, barrel, tires, pallet, portaJohn, containerUp, lightPole, explosiveBarrel, propane and fuelTank.
- **Collision budget.** The importer warns above 30,000 collision triangles. Detailed visual meshes need separate low-poly colliders (`COL_` hulls and `COLBOX_`), and terrain collision uses a decimated `COLMESH_`.
- **Draw calls:** the map should stay at or under 60 draw calls (the target agreed in `docs/MESH-MAPS-RESPONSE.md`). Share materials, use texture atlases, and join static meshes per material.
- **File size:** Quarry Pit's `map.glb` is 3.4 MB today and Dead Mall's is 4.4 MB. The new map can be larger, but aim for under 15 MB (my call).
- **Hazard boxes must be tall enough.** In today's drum yard, exploding drums throw cars to about 12 m, above the 10 m box, so the fire damage stops. Cover the height a car can actually reach inside a hazard area.
- **One map id:** this replaces `quarry-pit` in place (same id, same folder), so links and settings keep working (my call).
- **Map agent's pipeline:** built by the map agent, with its existing Blender scripts in its own `3d-worlds` repo (`scripts/mapkit/`, the same pipeline as Quarry Pit and Dead Mall). That repo isn't on this machine. The map agent has it.
- **Frame rate (my call):** 60 fps on Max's Mac at default quality, and no more than 15% slower than today's Quarry Pit from the same viewpoint. Measure with F3.
- **Material names:** keep the `QP_dirt`, `QP_gravel`, `QP_rock` and `QP_water` material names. The game's soil shader is keyed to them (`finishModel` in `apps/client/src/render/environment.ts`).

## Approaches

1. **Everything modelled in Blender.** Proven pipeline and fastest, but procedural machinery can look chunky.
2. **Terrain in Blender, machinery from free online models.** The most realistic machines for the least modelling, but it means hunting down licences and cutting detail.
3. **Terrain in Blender, machinery supplied by Max.** Full control of the look, but it costs Max's time and the map waits on Max.

**Chosen: a mix of 1 and 2.** Max: "do as much in Blender as we can, but where we feel certain models won't be good enough we can find some online." Every machine is built in Blender first. A machine moves to an online model only when Max rejects its Blender version.

### How a machine gets accepted

1. The map agent builds the machine in Blender and renders a preview: three-quarter view plus side view, with a car next to it for scale.
2. Max accepts or rejects it.
3. For a rejected machine, the map agent finds candidate models:
   - **Licence:** CC0 or CC-BY only. No "non-commercial" or "no derivatives" licences, because we cut models down.
   - **Detail:** cut down to the per-machine budget below.
   - **Credits:** CC-BY credits go in `content/maps/quarry-pit/CREDITS.md`.
   - **Max's OK:** each download needs his OK on the name, source, licence and size before it's fetched.

## The design

### Size and shape

About 400 × 400 m overall, roughly 2.5 times today's Quarry Pit. The main pit is an irregular oval cut 30–40 m deep in three or four benches. Around and partly into the rim are the plant yard and the spoil heaps. A tall, unclimbable outer wall closes the whole thing: a cliff, rock face or high spoil bank, with an invisible `COLBOX_`/`COL_` backstop behind it.

### Areas

```
                 N
     ┌──────────────────────────────┐
     │  spoil heaps / jump field    │
     │   ╱╲   ╱╲    (ramps, gaps)   │
     │ ┌──────────────────┐  plant  │
     │ │ bench 1 ─ haul road ─ yard │
     │ │  bench 2 ↘        │ crusher│
     │ │   bench 3 ↘       │conveyor│
     │ │    PIT FLOOR ═════╪═ main │
     │ │    straight  ~250m│  straight
     │ │      [sump]       │stockpile
     │ └──────────────────┘         │
     │  site office · fuel · parking │
     └──────────────────────────────┘
```

The sketch shows how the areas relate. The builder sets the exact layout.

- **Pit floor.** The main straight, about 250 m, on rough-graded dirt with gentle undulations and a few rock piles to steer around. The flooded sump sits at its low end.
- **Benches and the haul road.** The haul road spirals down the pit walls from the rim to the floor, two lanes wide (about 12–15 m), with berms on the drop side. Bench edges have gaps in the berm. Through a gap, a car drops to the bench below: a shortcut with a hard landing. Some gaps are clean jumps and some end in rubble.
- **Plant yard (the "lose them" zone).** Primary crusher with a feed hopper, a screening plant, conveyors on legs that cars can drive under, cone-shaped stockpiles of gravel and sand, parked haul trucks and a loader. It's tight, with several ways through and short sight lines.
- **Spoil heaps and jump field (the "risk it" zone).** Rolling dumped-earth mounds and ramps built into them, including a ramp that launches over a gap. Ramps are part of the terrain (`SOLID_`), not floating wedges.
- **Site edge.** Site office (portable buildings), fuel tanks, a parking area with light towers, and the weighbridge. Taxi pickups and drop-offs can sit here and in the yard.

### Routes

- At least three distinct loops through the map, each mixing at least two of the three escape styles.
- From the pit floor to the plant yard there are at least two ways: the haul road and a steep shortcut ramp or drop chain.
- Every jump or drop has a non-jump route around it.

### Machinery

Big machines are solid and fixed, with `COL_` or `COLBOX_` colliders roughly matching their outline:
- Haul dump trucks (about 3 times car height): 3–4 parked.
- Excavator.
- Wheel loader.
- Bulldozer.
- Drill rig.
- Water truck.
- Primary crusher with hopper.
- Screening plant.
- Conveyors on legs.
- Light towers.
- Fuel tanks.
- Portable site buildings.

**Drivable gaps:** some machines can be driven under or between, as escape routes. Conveyors are the main ones, and there's room under a raised truck bed. These gaps need clearance a car can't get wedged in.

**Loose items** use existing prop types plus the new `cone`: cones and barrels along roads, tires, pallets and crates in the yard, port-a-johns by the office, containers in the yard, and explosive barrels sparingly near the fuel area.

**Per-machine budget (my call):**
- About 5–15k render triangles for the large machines.
- Shared atlas materials.
- No more than 8 collider pieces each.

### Hazards

- **Sump water:** a `kill` box with cause `fall` (the game has no "drown" cause today). The box is deep enough that a car landing in it always triggers it.
- **Crusher hopper mouth:** a `kill` box with cause `crash`.
- **Drops (my call).** The game has no fall damage, but any hard hit against the world above the damage threshold dents the car and damages it (`onContact` in `apps/client/src/main.ts`), and that includes a chassis bottoming out on a big landing. So:
  - Planned drops (berm gaps, jump landings) are 5–10 m: survivable, with a jolt that costs time, and some landings end in rubble.
  - Every other edge of a bench or the rim is lined with a continuous berm or wall that a car can't clear at road speed. A 30–40 m drop straight into the pit must never be a route.
  - Set `killY` below the pit floor so the floor itself is never "out".
- **Optional:** a fuel-spill fire (`damage` about 25, cause `fire`) near the fuel tanks. My call: include one.

### Mode markers

- **`CENTER`:** used by the CTF flag and Hot Potato bombs. Put it where all three escape styles are reachable within a few seconds, at the edge of the plant yard where it meets the pit floor, not dead centre of an open floor.
- **Spawns:** 8, spread over at least three areas, each on flat ground with clear space ahead.
- **Taxi:** 6–8 pickups and drop-offs spread so most fares cross at least one escape-style area.

## Game-side changes (small, in this repo)

These are needed because the map is far bigger than today's maps:
- **No bots here (my call on how).** Hide the lobby's Add bot button while this map is picked, and don't let a host add bots to a room on it, so nobody gets bots that drive into the sump.
- **Fog and shadows.** Fog for this map ends at 246 m (`apps/client/src/render/lighting.ts`), about the length of the main straight. Push it out for this map so the far end of the straight is visible. Check that the sun's ±45 m shadow box follows the car.
- **Cone prop.** Add a traffic `cone` prop type (model and physics config in `content/config/props.json`) for road edges.
- **`map.json` modes:** `["free-roam", "ctf", "hot-potato", "infection", "taxi"]`.
- **Camera check:** the far camera must not clip inside conveyors or under trucks. Covered in playtesting. Fix in code only if needed.

## Delivery and acceptance

The map agent delivers `map.glb`, a README with import counts and a playtest checklist, preview renders of each area and machine, and `CREDITS.md` if any outside model is used.

Acceptance (playtested in this repo after import):
- Import runs with no warnings, and collision triangles stay under 30,000.
- Draw calls are at or under 60, and the frame rate holds.
- The perimeter can't be escaped: test drives at full speed on at least 12 evenly spread headings from the centre, plus along every road toward the outer wall.
- All 8 spawns land upright.
- Every hazard fires, including when a car arrives airborne.
- Every jump is makeable at road speed, and every drop has a way around it.
- No stuck spots: drive into every gap under and between machines, and every pocket.
- The CTF flag, Hot Potato bombs and taxi fares all work work.

## Left to the builder

- The exact layout, bench count and heights, and road widths within the ranges above.
- Which machines to place where, and how many.
- The texture set and materials.
- How to split the terrain collider.
- Exact jump geometry, tuned in playtesting.
