# SMASHHOLE — Game Spec & Architecture

Dec 1, 2026 · Max

## Instructions to the building agent

Build this game milestone by milestone (see Milestones). Do not attempt the whole spec in one pass. Each milestone must run, be playable in a browser, and meet its acceptance criteria before you start the next one.

- Treat every section as a requirement unless it is marked **\[builder's call\]**. Those are defaults you may change if you write down why in `docs/DECISIONS.md`.
- Numbers in this doc (damage thresholds, timers, scores) are starting values. Put every one of them in a config file, never hard-coded, so they can be tuned without code changes.
- All jokes, announcer lines, award names and kill-feed verbs live in editable JSON content packs (see Humor layer). Code never contains joke text.
- When something is unclear, pick the simplest option that keeps the game fun for 2–8 friends, log it in `docs/DECISIONS.md`, and keep going.
- Game name: **Smashhole**. The main event is called the **Idiot Rally**, and the driver ragdoll is the **Crash Test Dumbass**. Keep all names in one config file.

## Intent and audience

A browser-based multiplayer car-wrecking game for the owner (Max) and his friends, 2–8 players at once, played over voice chat on a weeknight. It is private and invite-only. Success means the group keeps asking to play it again.

**Goals**

- Hilarious, crude, tongue-in-cheek and offensive in tone. It roasts the players and the situations.
- Looks good: PBR materials, real lighting, heavy post-processing. Close to modern console racing games, within browser limits.
- Big effects: explosions, fire, smoke, sparks, debris, glass, slow-mo.
- Believable driving physics and visible, persistent damage: cars crumple, lose parts, and drive worse as they get wrecked.
- Multiplayer, 2–8 players, join by link plus room code.
- Built-in voice chat with proximity audio and a team-wide radio channel.
- Owner-only tool for adding new cars without needing Blender skills.
- Many game modes and mutators (see Game modes).

**Non-goals**

- Public matchmaking, user accounts, leaderboards, monetization.
- Players uploading their own cars or content.
- Moderation tools (report, ban). Muting a player is the only tool.
- Mobile and touch support. Desktop browsers only (Chrome, Edge, Firefox; Safari best-effort).
- Anti-cheat. Everyone is a friend; trust the clients.

**Anti-goals (failure even if it technically works)**

- Frame rate below 50 fps on a mid-range gaming PC with 8 players. Laggy chaos is not funny.
- Damage that looks different on each player's screen in a way anyone notices (one player sees a crushed hood, another sees a clean one).
- Collisions with other players that feel like hitting a ghost or a brick wall.
- Voice chat that needs a separate app (Discord) to be usable.
- Adding a car requires editing code.

## Approaches considered

The hard part is realistic damage plus multiplayer in a browser. The picks below trade simulation accuracy for responsiveness and consistency across screens.

| Decision | Options considered | Picked | Why |
| --- | --- | --- | --- |
| Damage model | (A) Full soft-body node/beam sim like BeamNG. (B) Hybrid: rigid-body vehicle + procedural mesh deformation + detachable parts + performance degradation. (C) Pre-authored damage states swapped on hit. | **B** | A is too heavy for the browser at 8 cars and impossible to sync. C looks repetitive and needs hand-made damage per car. B looks convincing, runs fast, and can be made identical on every screen. |
| Netcode | (A) Dedicated server simulates all physics. (B) Each client owns and simulates its own car; the server referees game rules. (C) One player's browser hosts everything over WebRTC. | **B** | A makes your own car feel laggy unless you build rollback physics, which is a huge job. C gives the host an advantage and breaks behind strict NATs. B feels instant for the driver, and cheating doesn't matter among friends. |
| Voice chat | (A) Peer-to-peer WebRTC mesh. (B) Self-hosted LiveKit server (open-source media server). (C) Discord. | **B** | A gets flaky past 4–5 people and has no built-in TURN relay. C fails the anti-goal. B handles 8 people, includes TURN, and gives per-player audio tracks that can be placed in 3D. |
| Adding cars | (A) Blender plus a naming convention. (B) Browser-based Car Prep tool inside the game, admin only. (C) Blender MCP driven by an AI. | **B**, with A as fallback | The owner is not a Blender expert. B keeps everything in the browser; A remains available for broken models. |

## Tech stack and repo layout

TypeScript end to end in a pnpm monorepo. Use the current stable version of every library.

| Layer | Choice | Notes |
| --- | --- | --- |
| Language / build | TypeScript (strict), Vite, pnpm workspaces | One `shared` package for types, constants, config schemas |
| Rendering | three.js (WebGL2 renderer) | WebGPU renderer optional later **\[builder's call\]** |
| Post-processing | `postprocessing` (pmndrs) + N8AO | SMAA, bloom, AO, tone mapping, LUT color grade, DOF in replays |
| Particles | Three.js instanced particle batch | Fire, smoke, sparks, explosions, tire smoke |
| Physics | Rapier (`@dimforge/rapier3d-compat`, WASM) | Ray-cast vehicle controller for cars; rigid bodies for parts, props, ragdolls |
| Rooms / game state | Colyseus (server + JS client) | Room lifecycle, schema state sync, messages |
| Voice | LiveKit server (self-hosted, Docker) + `livekit-client` + server SDK for tokens | Includes TURN; audio only |
| Audio | Web Audio API directly | Recorded engines, 3D panning, voice FX |
| UI | React for menus, lobby, HUD overlays **\[builder's call\]** | 3D canvas stays outside React's render loop |
| Asset pipeline | glTF-Transform + meshoptimizer, KTX2 textures | Used by the Car Prep tool and build scripts |
| Validation | zod | Every JSON config and content pack validated at load |
| Tests | Vitest (logic), Playwright (smoke test: 2 browsers join a room and drive) |  |
| Hosting | Docker Compose: Caddy (HTTPS + static files), game server, LiveKit | HTTPS is mandatory; browsers block microphone access without it |

```
smashhole/
  apps/
    client/          # Vite + three.js game, menus, HUD, Car Prep admin page (/admin)
    server/          # Colyseus rooms, mode rules, LiveKit token endpoint, admin API
  packages/
    shared/          # types, message schemas, zod config schemas, constants
    damage/          # deterministic deformation + part health (used by client and Car Prep)
  content/
    cars/<car-id>/   # car.glb + car.json (output of Car Prep)
    maps/<map-id>/   # map.glb + map.json (spawns, flags, props, kill zones)
    packs/           # jokes.json, announcer/, awards.json, killfeed.json
    config/          # physics.json, damage.json, modes.json, mutators.json
  infra/
    docker-compose.yml, Caddyfile, livekit.yaml, .env.example
  docs/
    DECISIONS.md
```

## System architecture

Three server processes behind one Caddy instance on one VPS. Clients simulate their own cars and talk to the game server over WebSocket and to LiveKit over WebRTC.

**Client (browser)**

- Render loop (requestAnimationFrame) and a fixed-step physics loop at 60 Hz, decoupled.
- Owns and simulates the local player's car. Remote cars are kinematic bodies driven by interpolated snapshots.
- Applies damage deterministically from impact events (see Damage model), so every client shows the same dents.
- Runs cosmetic-only simulations locally: debris, ragdoll drivers, particles, sounds.
- Keeps a 15-second ring buffer of all transforms and events for instant replays.
- Joins the LiveKit room for voice and positions each remote voice in 3D at that player's car.

**Game server (Node + Colyseus)**

- One Colyseus room per match. Holds authoritative game state: players, teams, scores, timers, flag holder, bomb holder, passenger holder, prop ownership, round phase.
- Relays car snapshots and impact events between clients (does not simulate car physics).
- Arbitrates contested events (who stole the flag, who hit the bomb carrier first) using arrival order inside a 150 ms window.
- Serves `POST /api/voice-token` (mints LiveKit tokens) and the admin API for Car Prep.
- Serves the content manifest: list of cars, maps, packs, with hashes for cache busting.

**LiveKit (Docker)**

- One LiveKit room per Colyseus room, same room code. Audio only. Built-in TURN on TCP/443 fallback.

**Caddy**

- Automatic HTTPS. Serves the built client and `/content`. Reverse-proxies `/api` and `/ws` to the game server and the LiveKit signaling path to LiveKit.

**Join flow**

1. Player opens `https://<domain>/r/<ROOMCODE>`.
2. Enters the shared server password (once; stored in localStorage) and a nickname.
3. Client connects to the Colyseus room, receives state and content manifest, lazy-loads cars and map.
4. Client requests a voice token and joins the LiveKit room; mic permission prompt appears here.
5. Lobby: pick a car and paint color, host picks mode and mutators, everyone readies up.

```
                         VPS (Docker Compose)
                        +--------------------------------------------------+
+--------------------+  |                      +---------------------------+ |
| Player browser x8  |  |                 +--->| Game server (Colyseus)    | |
| - sims own car     |  |  +-----------+  |    | rooms, scores, modes,     | |
| - three.js + VFX   |--+->| Caddy     |--+    | relays snapshots/impacts, | |
| - applies damage   |HTTPS| HTTPS,    |       | voice tokens, admin API   | |
|   from events      | WSS | static,   |--+    +---------------------------+ |
| - livekit-client   |  |  | proxy     |  |    +---------------------------+ |
+--------------------+  |  +-----------+  +--->| LiveKit (voice, TURN)     | |
          ^             |                      +---------------------------+ |
          |             +---------------------------------------^------------+
          +------------- WebRTC audio, straight to LiveKit -----+
```

Game traffic goes through Caddy to the game server; voice audio goes directly between browsers and LiveKit.

## Vehicle physics and damage model

Cars drive on a ray-cast vehicle controller and crumple through a deterministic deformation function that every client runs with the same inputs.

**Driving physics**

- Chassis: one Rapier dynamic rigid body with a compound collider (3–6 convex hulls generated by Car Prep). Mass, center of mass and inertia come from `car.json`.
- Wheels: Rapier `DynamicRayCastVehicleController`, 4 wheels (6 allowed for trucks). Per-wheel suspension stiffness, damping, rest length, friction slip.
- Drivetrain: torque curve (array of rpm/torque points), 5 auto gears, FWD/RWD/AWD flag, top speed cap.
- Arcade assists, all tunable: steering speed reduction at high speed, light anti-roll torque, air control while airborne (brake lifts the nose, steering yaws; throttle does nothing, so holding it through a jump does not dive the car; an angular acceleration, so short and long cars turn alike), handbrake that cuts rear grip.
- Flip/reset: press R when upside down or stuck for 2 s; car respawns upright at the same spot with damage kept. 5 s cooldown.

**Part system** — each car is a set of parts defined in `car.json`:

| Part type | Health | Effect when damaged | Effect at 0 health |
| --- | --- | --- | --- |
| `body_front`, `body_rear`, `body_left`, `body_right`, `roof` | 100 | Mesh deforms | Stays attached; contributes to total wreck |
| `hood`, `trunk`, `door_*`, `bumper_*`, `fender_*`, `spoiler` | 60 | Mesh deforms, hinge wobble on doors/hood | Detaches, becomes a debris rigid body |
| `glass_*` | 20 | Cracks texture at 50% | Shatters into particles, part hidden |
| `wheel_*` | 80 | Steering pull and camber visual | Wheel detaches and rolls away; car drags on that corner |
| `light_*` | 10 | — | Light breaks (emissive off, glass particles) |
| `engine` (hidden, no mesh) | 100 | Power loss linear below 70%; smoke at 50%; fire at 20% | 3-second fuse with beeping, then the car explodes |

**Deterministic deformation**

- Function signature in `packages/damage`: `deform(carMesh, part, localPoint, localDir, magnitude, seed)`.
- Moves vertices within radius `r = baseRadius * sqrt(magnitude)` along `localDir`, with smooth falloff and seeded noise for crumple texture. Each vertex has a max crush depth (from `car.json`) so cars don't turn inside out.
- Recomputes normals for the affected region only. Runs in under 2 ms per hit on a car with 30k triangles.
- Same inputs produce the same output on every client. All inputs are carried in the impact event (see Netcode), so all screens match.
- Collider stays unchanged (convex hulls). Only the visual mesh deforms. **\[builder's call\]** to shrink hulls slightly as body health drops.

**Impact detection**

- Use Rapier contact force events on the local car. Impulse below `minImpulse` (config) is ignored. Above it, damage = `(impulse - minImpulse) * partMultiplier / car.toughness` (higher toughness = tougher car).
- The part hit = the part whose mesh bounds contain the contact point (nearest part if none).
- Scraping (sustained contact with low impulse) spawns sparks and scrape audio, no damage.

**Total wreck**

A car is wrecked when the engine reaches 0, or the average body health drops below 15%. Wrecked cars explode (see VFX), the driver ragdoll is ejected, and the player respawns or spectates depending on mode.

## Netcode and sync rules

Rule one: **the victim decides its own damage, and the server decides the score.** Each client is the authority for its own car; the server is the authority for game rules.

**Messages** (binary-packed where noted; schemas in `packages/shared`):

| Message | Direction | Rate | Contents |
| --- | --- | --- | --- |
| `carSnapshot` (binary) | client → server → others | 30 Hz | seq, time, position, rotation quat, linear + angular velocity, steer, throttle, brake, wheel spin |
| `impact` | victim → server → all | on event | carId, partId, localPoint, localDir, magnitude, seed, attackerId (or null) |
| `partDetached` | owner → all | on event | carId, partId, initial velocity |
| `carWrecked` | owner → server | on event | carId, attackerId, cause |
| `hitClaim` | attacker → server | on event | targetId, impulse, time. Used for flag steals, bomb passes, passenger knock-outs |
| `propState` | prop owner → others | 15 Hz while awake | propId, transform, velocity |
| `propOwnershipRequest` | client → server | on event | propId |
| `gameEvent` | server → all | on event | score changes, flag/bomb transfers, round phase, announcer cue |

**Remote cars**

- Rendered 100 ms behind real time, interpolating between snapshots; extrapolate with velocity for up to 250 ms if snapshots are late, then freeze.
- In the local physics world they are kinematic bodies, so they push your car but you cannot push them on your screen. On their screen, your car is the kinematic one pushing them. Both drivers feel the hit.
- Collision boost: when the local car contacts a remote car, the local client applies an extra impulse scaled by the remote car's mass and closing speed (config `remoteHitBoost`), so hits feel weighty instead of like hitting a wall.

**Damage consistency**

- Only the victim's client sends `impact` for its own car. Every client, including the victim, applies the deformation from the event data, never from its own local contact. Result: identical dents everywhere.
- Detached parts are cosmetic debris after they leave the car: each client simulates them locally.

**Game-rule events**

- Flag steal, bomb pass, passenger knock-out: the attacker sends `hitClaim`, the victim sends its `impact` with attackerId. The server accepts the transfer when either arrives with impulse above the mode threshold. First valid claim in a 150 ms window wins; then a 1.5 s immunity on the new holder.
- Scores, timers and round phases exist only on the server. Clients display server state.

**Props and world objects**

- Each dynamic prop has one owner client at a time. The first client to touch a sleeping prop requests ownership; the server grants it if the prop is unowned or its owner hasn't sent `propState` for 500 ms.
- Ownership returns to the server (frozen) when the prop sleeps. Prefractured debris pieces are cosmetic and local.

**Reconnects**

A client that drops gets 30 s to rejoin the same room with the same session token and keeps its score. Its car is removed from the world while it's away.

## Game modes

Ten modes, each a server-side class implementing one `GameMode` interface: `onStart`, `onTick`, `onEvent`, `onPlayerJoin/Leave`, `isRoundOver`, `getResults`. All numbers live in `content/config/modes.json`. Every mode ends with the Results screen (see Humor layer).

**1. Free Roam Chaos**

- No objective, no timer. Infinite respawns 3 s after wreck. All props, ramps and catapults active.
- Host can change map, mutators or start any other mode from here. This is the default lobby state.

**2. Classic Derby**

- Last car running wins. One life each. Round time limit 5 min; if time runs out, the car with the highest remaining total health wins.
- Arena slowly shrinks after 3 min (walls of fire close in) to force contact.
- Points: +1 per wreck credited to you (last attacker within 5 s), +3 for winning. Best of 3 rounds by default.

**3. Capture the Flag (Keep-Away)**

- One flag spawns at the center after a 3 s countdown. Drive through it to grab it.
- Carrier earns 1 point per second held. Carrier gets a visible flag pole and a glowing trail, and drives at 90% top speed.
- Hitting the carrier with impulse above `flagStealImpulse` transfers the flag to the attacker. 1.5 s immunity after any transfer.
- If the carrier is wrecked with no attacker, the flag drops and can be picked up after 1 s. Round: 4 min. Most seconds held wins.

**4. Wreck the World**

- Free-for-all on a destruction map (see Destruction). Every destroyed prop has a dollar value; cause the most damage in 5 min.
- Combo multiplier: each destruction within 2 s of the previous one adds +0.5x, up to 5x. Chain reactions credit the player who started them.
- Cars count too: wrecking a player is worth $5,000. Score shown as a running "damage bill" in dollars.

**5. Hot Potato**

- One random car gets a bomb with a 20–40 s hidden-length fuse (the beep speeds up in the last 5 s).
- Ram anyone with impulse above `bombPassImpulse` to pass it. 1.5 s no-pass-back to the person who gave it to you.
- When it blows, the holder explodes and is out. New bomb on a random survivor. Last car alive wins.

**6. Sumo**

- Circular platform over a pit (or lava, or the ocean, map-dependent). Fall off = out. The platform's outer ring crumbles every 30 s.
- Cars get a 2x mass bonus and 50% damage reduction so it's about pushing. Last on the platform wins. Best of 5 rounds.

**7. Juggernaut**

- One player drives the Juggernaut (a garbage truck by default: 4x mass, 3x health, no flip reset). Everyone else drives a tiny shitbox.
- The Juggernaut scores 1 point per wreck. Whoever lands the killing blow on the Juggernaut becomes the next Juggernaut and scores 5.
- Round: 6 min. Most points wins.

**8. Insurance Fraud**

- The goal is to **get hit**, not to hit. Points = dollar value of damage you take from other players, multiplied by the attacker's speed bonus.
- Damage you cause yourself (walls, props) counts 0. Damage from a hit you were driving into (you were the faster car toward impact) counts 25%.
- Claims are shown as pop-up "claim forms" with absurd itemized lines. Round: 4 min. Biggest total claim wins.

**9. Taxi from Hell**

- A screaming passenger ragdoll stands at a random pickup spot. First car to reach them picks them up (they climb on the roof).
- Deliver to the highlighted drop-off for $1,000 plus a speed bonus. A hit above `passengerEjectImpulse` throws the passenger off; anyone can grab them where they land.
- Passenger physics is owned by the carrier's client while carried and by the server (frozen) when dropped. Round: 5 min. Most fares wins.

**10. Infection**

- One random player starts infected: green glowing car, 1.5x mass, unlimited respawns.
- Wrecking a survivor (or hitting them above `infectImpulse`) infects them. Survivors have one life.
- Survivors win if any survive 4 min. Infected win if everyone is infected. Last survivor gets a special award.

## Mutators

Mutators are server-chosen modifiers that stack on any mode. The host toggles them in the lobby, or picks "Random 2". Each one is a config override plus optional hooks, defined in `content/config/mutators.json`.

| Mutator | Effect |
| --- | --- |
| Moon Gravity | Gravity × 0.3, air control × 2 |
| Everything Explodes | Every hit above minImpulse spawns an explosion; props explode when touched |
| Rocket Boost | Shift = 3 s rocket boost with flame VFX, 6 s recharge |
| Oil Slicks | Cars leave an oil puddle every 8 s; oil = zero grip for 1 s |
| Car Roulette | Every 45 s everyone's car is swapped for a random one; damage kept as a percentage |
| Glass Cannons | Damage dealt × 3, damage taken × 3 |
| Bouncy Castle | Restitution × 4, no damage, maximum stupidity |
| Tiny Cars | All cars scaled to 40%, map unchanged |
| Pinball | Bumpers spawn around the map and fling cars |
| Fog of Shame | Dense fog; horns are the only way to find people |

## Destruction system

World destruction uses prefractured props: each breakable object ships as an intact mesh plus a set of pieces, swapped in when it breaks. No runtime fracturing.

**Prop types** (in `map.json`, each with a dollar value for Wreck the World):

| Prop | Behavior |
| --- | --- |
| Breakable wall / fence / billboard | Swaps to 8–40 prefractured pieces above `breakImpulse` |
| Stackables (crates, barrels, tire stacks, pallet towers) | Plain rigid bodies that topple and scatter |
| Explosive barrel / propane tank / gas pump | Explodes on impact or fire: radial impulse + damage to cars and props in radius, chains to nearby explosives |
| Gas station (set piece) | Multi-stage: pumps chain, canopy collapses, final fireball |
| Domino rows (shipping containers, porta-johns, light poles) | Topple in sequence |
| Car catapult / trebuchet | Drive onto the pad, press E, launched along a fixed arc |
| Launch ramps, half-pipe, loop | Static geometry |
| Wrecking-ball crane | Ball on a joint chain, swings continuously |
| Bowling pins (giant) | Rigid bodies with strike detection: knock all 10 for a bonus |
| NPC traffic (optional, later) | Dumb AI cars driving a loop, worth points |

**Prefracturing pipeline**

Props are fractured offline. Provide a Node script `tools/fracture` that takes a glb and outputs piece meshes using Voronoi fracture **\[builder's call on library\]**. Blender's Cell Fracture is the manual fallback.

**Budgets**

- Max 300 active dynamic bodies per client. Fragments fade out after 8 s or when over budget (oldest first).
- Props sleep when still; sleeping bodies cost almost nothing.
- Fragments under 0.3 m are particles, not rigid bodies.
- Destruction state of persistent objects (walls down, gas station blown) is server state so late joiners see it.

## Graphics and VFX

The look is grounded, realistic materials and lighting with absurdly oversized effects.

**Rendering**

- PBR materials (metal/rough), HDRI environment lighting from Poly Haven (CC0), one directional sun with cascaded shadow maps.
- Car paint: clearcoat + metalness, player-chosen color, decals for dirt and scorch marks that build up as damage grows.
- Post chain: N8AO → bloom → tone mapping (ACES or AgX) → LUT color grade → SMAA. Motion blur and DOF only in replays.
- Quality presets: Low / Medium / High / Ultra. Auto-pick on first launch from a 3 s benchmark.

**Effects** (pooled particles and batched geometry)

| Effect | Trigger | Details |
| --- | --- | --- |
| Sparks | Metal scrape, hard hit | Short bright streaks, cast no light |
| Tire smoke | Drift, burnout, handbrake | Lingers 3 s, soft particles |
| Engine smoke | Engine < 50% | Gray, turns black below 25% |
| Engine fire | Engine < 20% | Flames + flickering point light + heat-haze distortion |
| Car explosion | Wreck | Fireball, shockwave ring, debris, 0.4 s camera shake, bright point light flash, burning husk stays 20 s |
| Prop explosion | Explosive props | Same as car explosion, scaled by prop size |
| Glass shatter | Glass part at 0 | Glittering shards with physics-less arcs |
| Scorch decals | Explosions | Projected decals on ground and walls, max 40, oldest removed |
| Slow-mo flash | Big hit above `slowmoImpulse` | 0.5 s at 30% time scale for the hitter and victim only (local camera effect, physics not slowed for others) |

**Driver ragdoll**: a crash-test-dummy character (cartoonish, not a realistic human). Ejected through the windshield on hits above `ejectImpulse` or on wreck. Cosmetic and simulated locally, except in Taxi from Hell. Flails, bounces, and screams through the announcer audio bus.

## Audio and voice chat

All game audio and voice run through one Web Audio graph with four buses: SFX, Engine, Announcer, Voice. Each has a volume slider.

**Game audio**

- Engine: layered loops (idle, low, mid, high rpm) crossfaded and pitch-shifted by rpm and load. Damaged engines add knocking and backfire pops.
- Impacts: 3 layers (thud, crunch, glass/metal debris) picked and scaled by impulse. Never play the same sample twice in a row.
- Tire squeal by slip, scrape loop by contact, explosion with a low-frequency tail, horn per car (selected in `car.json`).
- All world sounds are 3D (PannerNode, HRTF) relative to the camera.

**Voice chat (LiveKit)**

- Proximity channel (default, open mic with voice activity detection, or push-to-talk on V): each remote voice is a PannerNode at their car. Full volume within 15 m, fades to silent at 120 m.
- Radio channel (hold T): everyone hears you at full volume with a walkie-talkie filter (bandpass + light distortion + click on press/release).
- Voice FX tied to game state: when your engine is on fire your voice gets a crackle; while your ragdoll is airborne your voice pans with it; while wrecked/spectating you talk in Radio only.
- Per-player mute and volume in the scoreboard. Echo cancellation and noise suppression on. Mic test in settings.

**Announcer**

- Plays clips from `content/packs/announcer/<cue>/*.ogg`, random pick, never the same clip twice in a row, max one clip per 4 s (priority cues interrupt).
- Cues: `round_start`, `first_blood`, `wreck`, `double_wreck`, `flag_taken`, `flag_stolen`, `bomb_passed`, `bomb_boom`, `big_air`, `rollover`, `suicide`, `taxi_eject`, `infected`, `last_survivor`, `round_end`, `winner`, `loser`.
- Friends can record their own clips. Drop audio files into the right folder; the manifest picks them up on server restart. No code change.

## Humor layer and content packs

The comedy comes from roasting the players and the absurd situations. All text is data, in JSON packs under `content/packs/`, validated by zod and hot-reloadable in dev.

**Filth Level**: every line carries a `rating` of `mild`, `crude` or `filthy`. The host picks the max level in the lobby (default: `filthy`; switch down for when someone's kids are in the room). Lines above the level are never shown.

**Where the humor shows up**

| Surface | Behavior | Example lines (placeholders; owner rewrites) |
| --- | --- | --- |
| Kill feed | `{attacker} {verb} {victim}`, verb picked by impulse tier and cause | "Dave turned Mike into a fucking pancake" / "Mike committed vehicular suicide. Again." |
| Repair Bill (results screen) | Itemized bill per player for damage taken, absurd line items, total in dollars | "Steering wheel removed from rectum: $1,200" / "Emotional damage to passenger: $40,000" |
| Insurance claim pop-ups | Insurance Fraud mode, per claim | "Claim #00069: client 'fell onto' a garbage truck at 80 mph" |
| Awards (results screen) | 3–5 awards per round from stat thresholds | "Most Likely To Be Sued", "Participation Trophy", "Professional Victim", "Couldn't Hit Water From A Boat", "Uninsurable" |
| Loading tips | Fake tips on loading screens | "Tip: Brakes are for people with something to live for." |
| Car names / blurbs | Garage descriptions | "1997 Shitbox Deluxe. Previous owner: unknown. Smell: also unknown." |
| Respawn taunts | Shown on wreck | "You died doing what you loved: sucking." |

**Stats tracked per round** (feed awards and the bill): wrecks, deaths, suicides, damage dealt/taken in dollars, biggest single hit, longest airtime, flips, parts lost, time on fire, horn presses, distance driven in reverse.

**Other comedy features**

- Horn soundboard: 1–4 keys play stupid horns (La Cucaracha, clown horn, sad trombone, fart).
- Instant replay of the round's biggest wreck plays on the results screen with slow-mo and the announcer.
- Photo mode: freeze the replay, free camera, screenshot to PNG with a caption.

## Car Prep tool (admin only)

A page at `/admin/cars`, protected by `ADMIN_PASSWORD`, that turns any downloaded car model into a playable, crumple-ready car without Blender. Players never see it.

**Workflow**

1. **Import**: drag in a `.glb`, `.gltf` or `.fbx` (FBX converted server-side). Tool auto-orients (longest axis = forward, wheels down) and scales to a target length the admin enters (default 4.5 m).
2. **Auto-split**: separate the mesh into candidate pieces using, in order: existing node hierarchy, material groups, disconnected mesh islands. Each piece shows as a colored overlay.
3. **Tag parts**: click a piece, pick a part type from the list (hood, door\_FL, wheel\_RR, glass\_front…). Auto-guess tags from node names when they match ("wheel", "door", "hood", "bonnet", "glass", "window").
4. **Paint-split**: for single-mesh models, a brush tool selects triangles and assigns them to a new part. Box select and grow/shrink selection included.
5. **Wheels**: confirm the 4 wheel positions (auto-detected from tagged wheels or clicked), wheel radius, and steering axle.
6. **Physics**: generate the compound collider (V-HACD or hull-per-region, 3–6 hulls), set mass, center of mass (draggable gizmo), drivetrain, torque curve preset (Shitbox / Sedan / Muscle / Truck / Supercar), toughness, horn.
7. **Paint slot**: pick which material is the recolorable body paint.
8. **Test**: a test bay with a ramp and a concrete wall. Drive the car, smash it, and watch the deformation and detachment. Sliders update live.
9. **Publish**: optimize (meshopt compression, KTX2 textures, max 2048 textures, target ≤ 60k triangles with LOD1 at 30%), write `content/cars/<id>/car.glb` + `car.json`, bump the manifest. Available in the garage immediately.

**Fallback**: if auto-split fails, export the parts list template, split in Blender (manually or via Blender MCP with an AI assistant), name nodes after part types, and re-import.

**car.json** (example, abridged):

```json
{
  "id": "shitbox-deluxe",
  "name": "1997 Shitbox Deluxe",
  "blurb": "Previous owner: unknown. Smell: also unknown.",
  "rating": "crude",
  "mass": 1250,
  "centerOfMass": [0, 0.35, 0.1],
  "drivetrain": "FWD",
  "torqueCurve": [[1000, 140], [3000, 190], [5500, 170], [6500, 120]],
  "topSpeedKph": 175,
  "toughness": 0.9,
  "horn": "clown",
  "paintMaterial": "Body_Paint",
  "wheels": [{ "part": "wheel_FL", "radius": 0.33, "steer": true, "drive": true }],
  "parts": [
    { "id": "hood", "type": "hood", "node": "hood", "health": 60, "maxCrush": 0.25, "hinge": "rear" },
    { "id": "glass_front", "type": "glass", "node": "windshield", "health": 20 }
  ],
  "colliders": [{ "type": "hull", "points": "colliders/0.bin" }]
}
```

## UI, controls, cameras, replay

**Screens**: Title → Join (password, nickname) → Lobby (room code + copy-link button, player list with mic indicators, garage with car + paint picker, host's mode/map/mutator/filth pickers, ready toggle) → In-game HUD → Results (standings, awards, Repair Bills, best-wreck replay, "Again" button) → back to Lobby.

**HUD**: speedometer, car damage silhouette (top-down outline, each part colored green→red, missing parts shown as gaps), mode panel (timer, score, flag/bomb/passenger indicator with arrow to target), kill feed top-right, voice indicators showing who's talking.

**Controls** (rebindable; gamepad via the standard Gamepad API mapping):

| Action | Keyboard | Gamepad |
| --- | --- | --- |
| Throttle / brake-reverse | W / S | RT / LT |
| Steer | A / D | Left stick |
| Handbrake | Space | A |
| Boost (mutator) | Shift | B |
| Horn / soundboard | H, 1–4 | Left stick click, D-pad |
| Use (catapult, etc.) | E | X |
| Reset / flip | R (hold) | Y (hold) |
| Camera cycle / look back | C / Q | Right stick click / RB |
| Push-to-talk proximity / radio | V / T | LB / View button |
| Scoreboard + mute menu | Tab | Menu |

**Cameras**: chase (default, speed-based FOV and lag), hood, far chase, free-look with mouse or right stick. Spectator: orbit any living player, cycle with left/right.

**Replay**: client ring buffer holds 15 s of every car snapshot, impact, detach and explosion event at 30 Hz. Replay re-renders from the buffer (no physics re-sim) with cinematic cameras (orbit, low tracking, impact close-up), slow-mo and DOF. Used for: best-wreck replay on Results, a key to save the last 15 s locally, and an optional kill-cam on wreck (2 s).

## Maps

Five maps cover all ten modes. Each map is a `map.glb` plus `map.json` listing spawn points, mode markers (flag spawn, bomb spawn, taxi pickups/drop-offs, catapult pads), props, kill zones and which modes it supports. Build with CC0 assets (Kenney, Poly Haven) plus blockout geometry **\[builder's call\]**.

| Map | Size | Modes | Features |
| --- | --- | --- | --- |
| The Pit (county-fair derby bowl) | 120 m oval | Derby, CTF, Hot Potato, Infection, Insurance Fraud | Mud, concrete barriers, grandstands, hay bales, shrinking fire wall |
| Junkyard | 300 × 300 m | Free Roam, CTF, Juggernaut, Infection, Taxi | Car stacks, crane with wrecking ball, crusher, ramps, scrap piles |
| Suburbia | 400 × 400 m | Wreck the World, Free Roam, Taxi | Breakable fences, mailboxes, houses with breakable walls, gas station set piece, porta-john dominoes, trebuchet |
| The Plate | 80 m disc over a canyon | Sumo | Crumbling outer rings, bumpers for Pinball mutator |
| Stunt Quarry | 500 × 500 m | Free Roam, Wreck the World | Loop, half-pipe, mega-ramp, car catapults, giant bowling pins, explosive barrel pyramids |

First milestone ships with The Pit only; the rest land as their modes come online.

## Performance, deployment, security

**Performance budgets** (target: mid-range gaming PC, e.g. RTX 3060-class GPU, 8 players, High preset)

| Budget | Target |
| --- | --- |
| Frame rate | ≥ 60 fps average, ≥ 50 fps 1% low |
| Physics step | ≤ 4 ms per 60 Hz step |
| Draw calls | ≤ 400 per frame |
| Active dynamic bodies | ≤ 300 |
| Active particles | ≤ 20,000 |
| First load (menu interactive) | ≤ 15 MB |
| Map + 8 cars loaded | ≤ 120 MB, cached after first visit |
| Network per client | ≤ 40 KB/s up, ≤ 250 KB/s down at 8 players (excluding voice) |

Ship a debug overlay (F3): fps, physics ms, body count, draw calls, ping, snapshot jitter.

**Deployment**

- One VPS (2 vCPU, 4 GB RAM is plenty for 8 players) running `docker compose up -d` from `infra/`. Containers: `caddy`, `game-server`, `livekit`.
- A subdomain on a domain the owner already has, pointed at the VPS. Caddy gets the HTTPS certificate automatically.
- Open ports: 80, 443 (TCP), LiveKit's TCP and UDP ports from `livekit.yaml`. Document them in `infra/README.md`.
- `infra/.env.example` lists every secret: `SERVER_PASSWORD`, `ADMIN_PASSWORD`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `PUBLIC_URL`.
- Local dev: `pnpm dev` runs client, server and a LiveKit dev container with one command. Two browser tabs on localhost can play each other.

**Security (minimal, because private)**

- One shared server password gates joining. Admin password gates `/admin`. Both compared server-side, sent over HTTPS only.
- LiveKit tokens are minted only for authenticated sessions and are scoped to one room, expiring in 6 hours.
- Server rate-limits messages per client (drop anything above 2× the expected rate) so a buggy client can't flood everyone.
- No personal data stored. Nicknames and settings live in each player's localStorage.

## Milestones

Ten milestones, built in order. Each one ends playable. Do not start the next until every acceptance check passes.

1. **Skeleton**: monorepo, Vite client, Colyseus server, zod configs, Docker Compose, `pnpm dev`.
   - Accept: `pnpm dev` opens a page showing a lit 3D scene; the server logs a connected client; CI runs lint + tests.
2. **Drive**: one placeholder car on The Pit (blockout), ray-cast vehicle, chase camera, keyboard + gamepad, reset/flip, engine audio.
   - Accept: driving feels controllable at 60 fps; jumps and landings don't explode the physics; the car can be flipped and reset.
3. **Damage + VFX**: part system, deterministic deformation, detachment, glass, engine smoke/fire/explosion, sparks, impact audio, ragdoll driver.
   - Accept: driving into a wall at 50 km/h visibly crumples the front; repeated hits detach the hood and a wheel; a destroyed engine explodes after the fuse; same impact inputs give identical vertex output (unit test).
4. **Multiplayer core**: rooms, join link, password, lobby, snapshot sync, interpolation, impact events, Free Roam and Classic Derby.
   - Accept: two browsers on different networks see each other drive smoothly at 150 ms simulated latency; a hit dents the same spot on both screens; Derby ends correctly with a winner.
5. **Voice**: LiveKit container, token endpoint, proximity panning, radio channel with filter, mute, mic test.
   - Accept: 4 players hear each other; a voice gets quieter as that car drives away; radio is heard by everyone; mute works.
6. **Core modes**: Capture the Flag, Hot Potato, Sumo (The Plate), Juggernaut, Infection, server arbitration with immunity windows.
   - Accept: each mode completes a full round with correct winner and scores in a 4-player test; a flag steal is never awarded to two players.
7. **Car Prep tool**: import, auto-split, tagging, paint-split, wheels, colliders, test bay, publish. Ship 6 cars made with it (shitbox, sedan, muscle car, pickup, garbage truck, hearse).
   - Accept: a single-mesh Sketchfab car becomes drivable and crumple-ready in under 15 minutes without code or Blender.
8. **Destruction**: prefracture script, prop types, ownership sync, budgets, Suburbia + Stunt Quarry, Wreck the World and Insurance Fraud.
   - Accept: blowing the gas station triggers the full chain on every client; 300-body cap holds 50+ fps; late joiner sees destroyed walls.
9. **Comedy layer**: content packs, filth level, kill feed, announcer cues, Repair Bill, awards, replay + best-wreck on Results, horn soundboard, Taxi from Hell, Junkyard, mutators.
   - Accept: every cue in the announcer list fires in its mode; results screen shows bill, 3+ awards and the replay; all 10 mutators toggle on and stack.
10. **Polish + deploy**: quality presets + auto-benchmark, debug overlay, loading screens, settings, reconnects, production compose on a VPS with HTTPS.
    - Accept: 8 friends play a 1-hour session on the live URL without a crash; all performance budgets met on the reference PC.

## Decisions and open questions

**Decided by the owner**: private game for friends; no player uploads; owner adds cars himself without needing Blender skills; all ten modes and the mutators are in scope; offensive, crude humor.

**Defaults chosen by Claude** (the owner can overrule any of these):

- Desktop browsers only, 2–8 players, keyboard + gamepad.
- Hybrid damage model, client-owns-its-car netcode, self-hosted LiveKit voice.
- Rented VPS rather than the owner's home server, to avoid opening home firewall ports.
- Filth Level setting with `filthy` as the default.
- Crash-test-dummy ragdoll instead of a realistic human driver.
- Game name chosen by the owner: **Smashhole**. Repo lives at `~/dev/smashhole`.
- Five maps and the milestone order above.

**Open questions**

- [ ] Which domain or subdomain will host it?
- [ ] Is the name already used by another game? (Not checked.)
- [ ] Which 6 starter cars should Milestone 7 ship with, if not the list given?
