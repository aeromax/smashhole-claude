# Smashhole environment and effects pass

The browser client still uses Three.js and WebGL 2. Run `pnpm dev`, open the game with `?quality=high`, choose Free Drive and press F3 for frame statistics. The visual work leaves arena colliders, traction, damage rules and network messages unchanged.

## Where to make changes

- [Lighting](../apps/client/src/render/lighting.ts) selects a sky and sun per map. A filtered cubemap captures static scenery after it loads. Reflections are approximate throughout each map, particularly when moving indoors. [Sky provenance](../content/skies/README.md) includes the HDR encoding.
- [Surfaces](../apps/client/src/render/surfaces.ts) loads [six material sets](../content/surfaces/README.md) on demand. The dirt bowl uses the existing grip circles to place mud. The racing line is visual only. Actual tire strips use wheel contact points. Network opponents without simulated wheel contacts do not produce trails. The Plate disables trails so they cannot float after a ring falls.
- [Arena](../apps/client/src/render/arena.ts) owns map resources and routes the seven maps to their scenery builders. The Pit gets spectator stands, race control, fencing, flags and woodland. The two industrial grounds share [distant scenery](../apps/client/src/render/industrial.ts). The junkyard replaces 136 box visuals with six batches of wrecks. Suburbia attaches ground-floor facades to the breakable instances.
- [Vehicle finish](../apps/client/src/render/finish.ts) uses original vertex coordinates to attach dust and chipped paint to moving panels. [Particle rendering](../apps/client/src/vfx/particleBatch.ts) batches smoke, fire and sparks. Separate pools limit flying debris, flash lights, scorch marks and tire strips.

## Local verification

Short F3 samples in headless Chrome on an Apple M5 Pro, High at 1600 × 900, with the Giulia. These are individual observations during development. They do not establish a speedup over the previous build or sustained frame rates on other hardware.

| Warm sample in The Pit | Average FPS | 1% low FPS | Draw calls |
| --- | ---: | ---: | ---: |
| Single car | 60 | 60 | 288 |
| Driver and seven bots in free drive | 60 | 60 | 960 |
| Derby with seven bots | 60 | 60 | 516 |

The 400-call budget can be exceeded with multiple vehicles. Scene changes caused visible stalls during loading and probe capture. Priorities for the next pass are profiling map loads, reducing draws from distant vehicle parts, replacing blockout vehicle models and adding local lighting probes for interiors. Trees use intersecting textured planes and the track does not physically rut.

The two-player drive, dent and Derby browser test passed. The destruction test checked the gas station chain, late join and debris budget before timing out at Insurance Fraud scoring. The Car Prep test failed during box selection. Both failures reproduced at the same assertions against the original client at `a95aeb0`. The editor test helper enters meters into a field that now expects feet. A separate import and test drive with current units passed. The serial editor save test was skipped.
