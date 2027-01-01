import { z } from 'zod';
import { PropPlacementSchema } from './props.ts';

// Schemas for gameplay content: physics/camera/controls/audio config, car.json and map.json.

const vec3 = z.tuple([z.number(), z.number(), z.number()]);
const positive = z.number().positive();

export const PhysicsConfigSchema = z.object({
  fixedHz: positive,
  maxStepsPerFrame: z.number().int().positive(),
  gravity: z.number(),
  assists: z.object({
    steerSpeed: positive,
    highSpeedSteerFactor: z.number().min(0).max(1),
    antiRoll: z.number().min(0),
    airControl: z.number().min(0),
    downforce: z.number().min(0),
    handbrakeRearGrip: z.number().min(0).max(1),
    handbrakeForce: z.number().min(0),
    coastBrake: z.number().min(0),
    reverseEngageSpeed: positive,
  }),
  reset: z.object({
    stuckSeconds: positive,
    stuckSpeed: positive,
    upsideDownDot: z.number().min(-1).max(1),
    cooldownSeconds: z.number().min(0),
    liftHeight: positive,
  }),
});

const chaseCam = z.object({ distance: positive, height: z.number(), lookHeight: z.number(), lag: positive });
export const CameraConfigSchema = z.object({
  chase: chaseCam,
  far: chaseCam,
  hood: z.object({ offset: vec3 }),
  fov: z.object({ min: positive, max: positive, atKph: positive }),
  near: positive,
  far_plane: positive,
});

const keyList = z.array(z.string()).min(1);
export const ControlsConfigSchema = z.object({
  keys: z.object({
    throttle: keyList, brake: keyList, left: keyList, right: keyList, handbrake: keyList,
    reset: keyList, camera: keyList, lookBack: keyList, horn: keyList, debug: keyList,
    scoreboard: keyList, spectatePrev: keyList, spectateNext: keyList, pushToTalk: keyList, radio: keyList, use: keyList,
    boost: keyList, sound1: keyList, sound2: keyList, sound3: keyList, sound4: keyList,
  }),
  gamepad: z.object({
    deadzone: z.number().min(0).max(0.9),
    throttle: z.number().int(), brake: z.number().int(), handbrake: z.number().int(), reset: z.number().int(),
    camera: z.number().int(), lookBack: z.number().int(), horn: z.number().int(),
    pushToTalk: z.number().int(), radio: z.number().int(), scoreboard: z.number().int(), use: z.number().int(),
    boost: z.number().int(), sound1: z.number().int(), sound2: z.number().int(), sound3: z.number().int(), sound4: z.number().int(),
  }),
});

export const AudioConfigSchema = z.object({
  master: z.number().min(0).max(1),
  buses: z.object({ sfx: z.number().min(0), engine: z.number().min(0), announcer: z.number().min(0), voice: z.number().min(0) }),
  impact: z.object({ minImpulse: positive, fullImpulse: positive, refDistance: positive, maxDistance: positive }),
  engine: z.object({
    idleLoad: z.number().min(0).max(1),
    smoothing: positive,
  }),
});

export const PartTypeSchema = z.enum(['body', 'hood', 'trunk', 'door', 'bumper', 'fender', 'spoiler', 'glass', 'wheel', 'light', 'engine']);
const byPartType = <T extends z.ZodType>(v: T) => z.object(Object.fromEntries(PartTypeSchema.options.map((k) => [k, v])) as Record<z.infer<typeof PartTypeSchema>, T>);

export const SurfaceSchema = z.enum(['concrete', 'grass', 'dirt', 'mud']);
export type Surface = z.infer<typeof SurfaceSchema>;

const surfaceDef = z.object({ softness: z.number().min(0), maxDepth: z.number().min(0), grip: positive, churnedGrip: positive, drag: z.number().min(0), color: z.string(), churned: z.string(), spray: z.string().nullable() });
export const GroundConfigSchema = z.object({
  surfaces: z.object({ concrete: surfaceDef, grass: surfaceDef, dirt: surfaceDef, mud: surfaceDef }),
  /** Rolling sink per metre travelled and wheelspin sink per second, both x softness x load/10 kN. */
  roll: positive, spin: positive, slipCap: positive, backShare: z.number().min(0).max(1), rimMaxFactor: z.number().min(0),
  /** A wheel presses into soft ground at settlePerSecond x softness, but settling alone never goes below settleDepth. */
  settleDepth: z.number().min(0), settlePerSecond: z.number().min(0),
  /** Track wear (0-255 bytes): per metre rolled, and per second of full wheelspin. */
  churnedAt: z.number().min(0).max(255), disturbPerMetre: positive, disturbPerSecond: positive,
  tileCells: z.number().int().positive(), rebuildHz: positive, maxTileRebuildsPerFrame: z.number().int().positive(),
  craterMaxDepth: positive, craterMaxRadius: positive, craterMaxReach: positive, craterDepthPerImpulse: positive, craterRadiusPerImpulse: positive, craterDedupeSeconds: positive, landingMinDrop: positive,
  snapshotMaxBytes: z.number().int().positive(), snapshotWaitSeconds: positive, quantStep: positive,
});
export type GroundConfig = z.infer<typeof GroundConfigSchema>;

export const DamageConfigSchema = z.object({
  minImpulse: positive,
  damagePerImpulse: positive,
  partMultiplier: byPartType(z.number().min(0)),
  defaultHealth: byPartType(positive),
  deform: z.object({ baseRadius: positive, depthPerMagnitude: positive, noise: z.number().min(0).max(1), impulsePerMagnitude: positive, maxMagnitude: positive, segmentSize: positive }),
  spreadRadiusFactor: positive,
  engine: z.object({ powerLossBelow: positive, smokeBelow: positive, blackSmokeBelow: positive, fireBelow: positive, fuseSeconds: positive }),
  wreckBodyAverage: z.number().min(0).max(1),
  /** The frame giving way under a dent: a wider, shallower push on the panels, collision shape and wheel hubs (deepest move, metres). */
  crush: z.object({ baseRadius: positive, depthPerMagnitude: z.number().min(0), maxCollider: z.number().min(0), maxHub: z.number().min(0) }),
  /** A wheel at no health (just before it falls off), scaled by its damage: toe angle, share of grip lost, constant braking, share of suspension length lost. */
  bentWheel: z.object({ toeRad: z.number().min(0), gripLoss: z.number().min(0).max(1), dragBrake: z.number().min(0), sag: z.number().min(0).max(0.9) }),
  slowmo: z.object({ impulse: positive, seconds: positive, timeScale: positive }),
  scrape: z.object({ minImpulse: positive, minSpeed: positive }),
  respawnSeconds: positive,
  huskSeconds: positive,
  debrisSeconds: positive,
  maxDynamicBodies: z.number().int().positive(),
  explosion: z.object({ radius: positive, impulse: positive, upwardBias: z.number(), shakeSeconds: positive, shakeAmount: positive }),
});
export type DamageConfig = z.infer<typeof DamageConfigSchema>;

const preset = z.object({ pixelRatio: positive, shadowMapSize: z.number().int().positive(), ao: z.enum(['off', 'Performance', 'Low', 'Medium', 'High', 'Ultra']), bloom: z.boolean() });
export const GraphicsConfigSchema = z.object({
  presets: z.object({ low: preset, medium: preset, high: preset, ultra: preset }),
  order: z.array(z.enum(['low', 'medium', 'high', 'ultra'])),
  default: z.enum(['low', 'medium', 'high', 'ultra']),
  benchmarkSeconds: positive,
  /** Frames in the first seconds of a benchmark step are shader compiles and uploads; they don't count. */
  warmupSeconds: z.number().min(0),
  targetFps: positive,
  cameraClearance: positive,
  /** The spec's performance budgets (reference PC, 8 players, High preset). The F3 overlay flags any that are broken. */
  budgets: z.object({
    minFps: positive, minLowFps: positive, maxPhysicsMs: positive, maxDrawCalls: positive, maxBodies: positive,
    maxParticles: positive, maxUpKBs: positive, maxDownKBs: positive,
  }),
});
export type GraphicsConfig = z.infer<typeof GraphicsConfigSchema>;
export type QualityName = GraphicsConfig['default'];

const int = z.number().int();
export const ModesConfigSchema = z.object({
  'free-roam': z.object({ name: z.string(), blurb: z.string().min(1), respawnSeconds: positive }),
  derby: z.object({
    name: z.string(), blurb: z.string().min(1), roundSeconds: positive, shrinkAfterSeconds: positive, shrinkToScale: z.number().min(0).max(1),
    creditWindowSeconds: positive, wreckPoints: int, winPoints: int, rounds: int.positive(),
  }),
  ctf: z.object({ name: z.string(), blurb: z.string().min(1), roundSeconds: positive, pickupRadius: positive, dropLockSeconds: positive, flagStealImpulse: positive, carrierSpeedScale: positive }),
  'hot-potato': z.object({
    name: z.string(), blurb: z.string().min(1), fuseMinSeconds: positive, fuseMaxSeconds: positive, fuseVisibleSeconds: positive, bombPassImpulse: positive,
    nextBombSeconds: positive, surviveBlastPoints: int, winPoints: int,
  }),
  sumo: z.object({ name: z.string(), blurb: z.string().min(1), crumbleSeconds: positive, roundSeconds: positive, massScale: positive, damageScale: positive, winPoints: int, rounds: int.positive() }),
  juggernaut: z.object({ name: z.string(), blurb: z.string().min(1), roundSeconds: positive, massScale: positive, torqueScale: positive, healthScale: positive, wreckPoints: int, killPoints: int }),
  infection: z.object({ name: z.string(), blurb: z.string().min(1), roundSeconds: positive, infectImpulse: positive, massScale: positive, infectPoints: int, survivePoints: int, lastSurvivorPoints: int }),
  'wreck-the-world': z.object({ name: z.string(), blurb: z.string().min(1), roundSeconds: positive, comboWindowSeconds: positive, comboStep: positive, comboMax: positive, carWreckValue: int }),
  'insurance-fraud': z.object({ name: z.string(), blurb: z.string().min(1), roundSeconds: positive, dollarsPerImpulse: positive, speedBonusPerMs: positive, ownFaultScale: z.number().min(0).max(1) }),
  taxi: z.object({
    name: z.string(), blurb: z.string().min(1), roundSeconds: positive, pickupRadius: positive, dropRadius: positive, fare: z.number().min(0), speedBonusMax: z.number().min(0), speedBonusSeconds: positive,
    passengerEjectImpulse: positive, dropLockSeconds: positive, fareScore: int, minDropDistance: z.number().min(0),
  }),
  /** After any flag/bomb/infection transfer, the new holder can't be claimed again for this long. */
  claimImmunitySeconds: positive,
  /** A hit claim between two cars further apart than this (server's latest snapshots) is rejected. */
  claimMaxDistance: positive,
  countdownSeconds: positive,
  roundEndSeconds: positive,
  resultsSeconds: positive,
  fireDamagePerSecond: positive,
});
export const NetConfigSchema = z.object({
  snapshotHz: positive, interpDelayMs: z.number().min(0), maxExtrapolateMs: z.number().min(0),
  rateLimitFactor: positive, remoteHitBoost: z.number().min(0), simulatedLatencyMs: z.number().min(0),
  /** Server drops a car snapshot that moved further than maxCarSpeed (m/s) × (time since its last one + jumpSlackSeconds). */
  maxCarSpeed: positive, jumpSlackSeconds: z.number().min(0),
});
export type ModesConfig = z.infer<typeof ModesConfigSchema>;
const nonNeg = z.number().min(0);
export const ComedyConfigSchema = z.object({
  defaultFilth: z.enum(['mild', 'crude', 'filthy']),
  doubleWreckSeconds: positive, bigAirSeconds: positive, rolloverCooldownSeconds: nonNeg,
  killfeed: z.object({ heavyImpulse: positive, hugeImpulse: positive }),
  announcer: z.object({ minGapSeconds: nonNeg, priority: z.array(z.string()) }),
  stats: z.object({ dollarsPerImpulse: positive, maxAirPerReport: positive, maxFlipsPerReport: positive, maxPartsPerReport: positive, maxFirePerReport: positive, maxHornsPerReport: positive, maxReversePerReport: positive }),
  bill: z.object({ minLines: z.number().int().positive(), maxLines: z.number().int().positive(), baseFee: nonNeg, roundTo: positive, dollarsPerPartLost: nonNeg }),
  awards: z.object({ min: z.number().int().positive(), max: z.number().int().positive(), perPlayer: z.number().int().positive() }),
  replay: z.object({ bufferSeconds: positive, hz: positive, clipBeforeSeconds: positive, clipAfterSeconds: positive, slowmoScale: positive, maxClips: z.number().int().positive() }),
  horns: z.object({ soundboard: z.array(z.string()).length(4), cooldownSeconds: nonNeg }),
});
export type ComedyConfig = z.infer<typeof ComedyConfigSchema>;

/** Computer drivers. The host's page drives them; see apps/client/src/bots. */
export const BotsConfigSchema = z.object({
  names: z.array(z.string().min(1).max(20)).min(1),
  /** Throttle a bot holds on a straight (1 = floored). Its top-speed knob. */
  throttle: z.number().min(0).max(1),
  /** 0..1: how readily a bot goes for the weakest car over the nearest, and how hard it keeps the throttle into a ram. */
  aggression: z.number().min(0).max(1),
  /** How often a bot re-picks its target and re-reads where it is: slower = dumber. */
  reactionSeconds: positive,
  steerGain: positive,
  /** Random steering wobble, so bots drive like people who shouldn't. */
  wobble: nonNeg,
  /** Metres inside the arena edge where a bot turns back for the middle. */
  edgeMargin: nonNeg,
  lookaheadSeconds: nonNeg,
  stuckSpeed: positive, stuckSeconds: positive, reverseSeconds: positive,
  /** A bot still within `unstickRadius` metres of one spot after `unstickSeconds` asks for a reset. */
  unstickSeconds: positive, unstickRadius: positive,
  /** Below this "up" dot the bot asks for the flip-back. */
  flippedUpY: z.number().min(-1).max(1),
  /** A new target must score this much better than the current one to switch. */
  targetStickiness: z.number().min(1),
  /** Metres of distance one full health bar is worth when picking the weakest target. */
  weakWeight: nonNeg,
});
export type BotsConfig = z.infer<typeof BotsConfigSchema>;

const mutatorBase = { name: z.string(), blurb: z.string() };
export const MUTATOR_IDS = ['moon-gravity', 'everything-explodes', 'rocket-boost', 'oil-slicks', 'car-roulette', 'glass-cannons', 'bouncy-castle', 'tiny-cars', 'pinball', 'fog-of-shame'] as const;
export type MutatorId = (typeof MUTATOR_IDS)[number];
/** content/config/mutators.json: each mutator is a config override plus optional hooks (the hooks live in the client and the room). */
export const MutatorsConfigSchema = z.object({
  randomCount: z.number().int().min(1),
  mutators: z.object({
    'moon-gravity': z.object({ ...mutatorBase, gravityScale: positive, airControlScale: positive }),
    'everything-explodes': z.object({ ...mutatorBase, propImpulse: positive, radius: positive, impulse: positive, cooldownSeconds: nonNeg }),
    'rocket-boost': z.object({ ...mutatorBase, boostSeconds: positive, rechargeSeconds: positive, force: positive }),
    'oil-slicks': z.object({ ...mutatorBase, intervalSeconds: positive, radius: positive, noGripSeconds: positive, puddleSeconds: positive }),
    'car-roulette': z.object({ ...mutatorBase, intervalSeconds: positive, minHealth: z.number().min(0).max(1) }),
    'glass-cannons': z.object({ ...mutatorBase, damageScale: positive }),
    'bouncy-castle': z.object({ ...mutatorBase, restitution: positive, damageScale: nonNeg }),
    'tiny-cars': z.object({ ...mutatorBase, scale: positive }),
    pinball: z.object({ ...mutatorBase, count: z.number().int().positive(), radius: positive, flingSpeed: positive, cooldownSeconds: nonNeg }),
    'fog-of-shame': z.object({ ...mutatorBase, density: positive }),
  }),
});
export type MutatorsConfig = z.infer<typeof MutatorsConfigSchema>;
export type NetConfig = z.infer<typeof NetConfigSchema>;

export const VoiceConfigSchema = z.object({
  fullVolumeMeters: positive,
  silentMeters: positive,
  tokenTtl: z.string(),
  radio: z.object({ lowHz: positive, highHz: positive, drive: positive, gain: positive, clickMs: positive }),
  crackle: z.object({ drive: positive, noise: z.number().min(0) }),
  defaultMode: z.enum(['open', 'ptt']),
});
export type VoiceConfig = z.infer<typeof VoiceConfigSchema>;

export const RatingSchema = z.enum(['mild', 'crude', 'filthy']);
export const LineSchema = z.object({ text: z.string().min(1), rating: RatingSchema });
/** Every list needs a mild line, or a host who turns the Filth Level down could be left with nothing to show. */
const lines = z.array(LineSchema).min(1).refine((l) => l.some((x) => x.rating === 'mild'), 'needs at least one mild line');
export const KillfeedPackSchema = z.object({
  crash: lines, crashHeavy: lines, crashHuge: lines, fire: lines, suicide: lines, engine: lines, fall: lines, bomb: lines,
  flagGrab: lines, flagSteal: lines, flagDrop: lines, bombPass: lines, infect: lines, jugg: lines,
  taxiPickup: lines, taxiEject: lines, taxiFare: lines,
});
/** Every announcer cue the spec lists. */
export const CUES = ['round_start', 'first_blood', 'wreck', 'double_wreck', 'flag_taken', 'flag_stolen', 'bomb_passed', 'bomb_boom', 'big_air', 'rollover', 'suicide', 'taxi_eject', 'infected', 'last_survivor', 'round_end', 'winner', 'loser'] as const;
export type Cue = (typeof CUES)[number];
export const AnnouncerPackSchema = z.object(Object.fromEntries(CUES.map((c) => [c, lines])) as Record<Cue, typeof lines>);
/** Per-round stats that feed the awards and the Repair Bill. */
export const STATS = ['wrecks', 'deaths', 'suicides', 'dmgDealt', 'dmgTaken', 'biggestHit', 'longestAir', 'flips', 'partsLost', 'fireSeconds', 'horns', 'reverseMeters'] as const;
export type StatName = (typeof STATS)[number];
export const AwardsPackSchema = z.object({
  awards: z.array(z.object({
    id: z.string(), name: z.string(), blurb: z.string(), rating: RatingSchema,
    stat: z.enum([...STATS, 'score']), pick: z.enum(['max', 'min']), min: z.number().min(0), unit: z.string().default(''),
  })).min(3),
});
export const JokesPackSchema = z.object({
  tips: lines,
  billItems: z.array(z.object({ text: z.string().min(1), rating: RatingSchema, weight: positive })).min(3),
});
export const TauntsPackSchema = z.object({ respawn: lines, spectate: lines });
/** Insurance Fraud claim forms: absurd itemized lines, and a stamp. */
export const ClaimsPackSchema = z.object({ items: lines, stamps: lines });
export type Line = z.infer<typeof LineSchema>;
export type Rating = z.infer<typeof RatingSchema>;
const RATING_ORDER: Rating[] = ['mild', 'crude', 'filthy'];
/** Pick a random line at or below the filth level; never the same text twice in a row per list. */
const lastPicked = new WeakMap<Line[], string>();
export const ratingAllowed = (r: Rating, max: Rating) => RATING_ORDER.indexOf(r) <= RATING_ORDER.indexOf(max);
export function pickLine(list: Line[], maxRating: Rating = 'filthy', vars: Record<string, string> = {}, random: () => number = Math.random, keep: (l: Line) => boolean = () => true): string {
  const allowed = list.filter((l) => ratingAllowed(l.rating, maxRating) && keep(l));
  const pool = allowed.length > 1 ? allowed.filter((l) => l.text !== lastPicked.get(list)) : allowed;
  const line = pool[Math.floor(random() * pool.length)];
  if (!line) return '';
  lastPicked.set(list, line.text);
  return line.text.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? k);
}

const suspension = z.object({
  restLength: positive,
  maxTravel: positive,
  stiffness: positive,
  compression: positive,
  relaxation: positive,
  maxForce: positive,
  frictionSlip: positive,
  sideFrictionStiffness: positive,
});

export const CarDefSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string(),
  blurb: z.string(),
  rating: RatingSchema,
  mass: positive,
  centerOfMass: vec3,
  drivetrain: z.enum(['FWD', 'RWD', 'AWD']),
  torqueCurve: z.array(z.tuple([positive, z.number().min(0)])).min(2),
  idleRpm: positive,
  redlineRpm: positive,
  gears: z.array(positive).min(1),
  reverseRatio: positive,
  finalDrive: positive,
  shiftUpRpm: positive,
  shiftDownRpm: positive,
  /** Seconds of no drive while the gearbox shifts. */
  shiftTime: z.number().min(0).max(2).optional(),
  efficiency: z.number().min(0).max(1),
  brakeForce: positive,
  maxSteerDeg: positive,
  topSpeedKph: positive,
  toughness: positive,
  horn: z.string(),
  /** Recorded engine to use: a built-in car id with content/cars/<id>/engine/. Defaults to this car's own id; synth if neither has one. */
  engineSound: z.string().optional(),
  /** Playback-rate multiplier on the engine sound: below 1 is deeper and slower. */
  enginePitch: z.number().min(0.5).max(2).optional(),
  /** Supercharger whine on top of the engine sound, heard only under throttle. `order` = whine cycles per crank revolution (its pitch); `whine` 0 = pure whistle, 1 = buzzy whine. */
  supercharger: z.object({ level: z.number().min(0).max(3), order: z.number().min(2).max(30), whine: z.number().min(0).max(1) }).optional(),
  paintColor: z.string(),
  /** Car Prep output: car.glb next to car.json, one node per part/wheel named in `node`. Without it, parts are boxes. */
  model: z.string().optional(),
  /** Material in car.glb that takes the player's paint colour. */
  paintMaterial: z.string().optional(),
  interior: z.object({ center: vec3, size: vec3 }).optional(),
  parts: z.array(z.object({
    id: z.string(),
    type: PartTypeSchema,
    health: positive.optional(),
    maxCrush: z.number().min(0),
    hinge: z.enum(['front', 'rear']).optional(),
    node: z.string().optional(),
    box: z.object({ center: vec3, size: vec3, rotX: z.number().optional() }).optional(),
    zone: z.object({ center: vec3, radius: positive }).optional(),
  })).min(1),
  colliders: z.array(z.discriminatedUnion('type', [
    z.object({ type: z.literal('box'), halfExtents: vec3, offset: vec3 }),
    /** Convex hull of these points (flat x,y,z list); Rapier builds the hull at load. */
    z.object({ type: z.literal('hull'), points: z.array(z.number()).min(12) }),
  ])).min(1).max(6),
  suspension,
  wheels: z.array(z.object({
    part: z.string(),
    position: vec3,
    radius: positive,
    node: z.string().optional(),
    steer: z.boolean(),
    drive: z.boolean(),
    suspension: suspension.partial().optional(),
  })).min(4).max(6),
});

const placed = z.object({ position: vec3, yaw: z.number() });

export const MapDefSchema = z.object({
  id: z.string(),
  name: z.string(),
  blurb: z.string(),
  modes: z.array(z.string()),
  /** Oval walled bowl (The Pit). */
  arena: z.object({ radiusX: positive, radiusZ: positive, wallSegments: z.number().int().min(8), wallHeight: positive, wallThickness: positive }).optional(),
  /** Disc over a drop (The Plate): a solid core plus outer rings that crumble one by one. */
  plate: z.object({ coreRadius: positive, rings: z.number().int().min(0), ringWidth: positive, segments: z.number().int().min(8), thickness: positive }).optional(),
  /** Below this height a car is out (Sumo) or put back on its spawn. */
  killY: z.number().default(-20),
  /** Where the CTF flag and Hot Potato bombs appear. */
  center: vec3.default([0, 0, 0]),
  spawns: z.array(placed).min(1),
  ramps: z.array(placed.extend({ width: positive, length: positive, height: positive })).default([]),
  hayBales: z.array(vec3).default([]),
  grandstands: z.array(placed.extend({ length: positive, rows: z.number().int().positive() })).default([]),
  mud: z.array(z.object({ position: vec3, radius: positive })).default([]),
  lightPoles: z.array(vec3).default([]),
  /** Deformable ground (ruts, craters, per-surface grip) over this rectangle. Absent = flat static ground as before. */
  terrain: z.object({
    center: z.tuple([z.number(), z.number()]), size: z.tuple([positive, positive]), cell: positive.default(0.25), surface: SurfaceSchema.default('dirt'),
    zones: z.array(z.object({ position: vec3, radius: positive, surface: SurfaceSchema })).default([]),
  }).optional(),
  /** Flat open maps (Suburbia, Stunt Quarry): a square ground plane this wide. */
  ground: z.object({ size: positive, color: z.string() }).optional(),
  /** Static blockout geometry: houses, roads, the loop, half-pipe, quarry walls. rot is XYZ Euler radians. */
  blocks: z.array(z.object({ center: vec3, half: vec3, rot: vec3.default([0, 0, 0]), color: z.string().default('#888888'), solid: z.boolean().default(true), visible: z.boolean().default(true), friction: z.number().default(0.8) })).default([]),
  // Baked from a Blender map by tools/blender/import-map.ts (docs/MAPS.md). World space, flat x,y,z lists.
  /** Static convex-hull colliders (COL_ nodes). */
  hulls: z.array(z.object({ points: z.array(z.number()).min(12), friction: z.number().default(0.8) })).default([]),
  /** Static triangle-mesh colliders (COLMESH_ and SOLID_ nodes). */
  trimeshes: z.array(z.object({ vertices: z.array(z.number()), indices: z.array(z.number().int().min(0)), friction: z.number().default(0.8) })).default([]),
  /** Boxes that hurt a car whose centre is inside: `damage` per second to the engine, or `kill` wrecks it outright. */
  hazards: z.array(z.object({ center: vec3, half: vec3, rot: vec3.default([0, 0, 0]), damage: z.number().min(0).default(0), kill: z.boolean().default(false), cause: z.enum(['crash', 'fire', 'fall']).default('crash') })).default([]),
  props: z.array(PropPlacementSchema).default([]),
  /** Computer drivers allowed here. They have no route-finding, so maps full of drops and kill zones turn them off. */
  bots: z.boolean().default(true),
  /** Taxi from Hell: where passengers wait and where they want to go. */
  taxi: z.object({ pickups: z.array(vec3).min(2), dropoffs: z.array(vec3).min(2) }).optional(),
  /** Kinematic set pieces driven by the shared wall clock, so every client sees the same swing: the Junkyard's wrecking ball and crusher. */
  movers: z.array(z.discriminatedUnion('kind', [
    /** A ball on a chain swinging about `pivot` along `axis`. */
    z.object({ kind: z.literal('pendulum'), pivot: vec3, length: positive, radius: positive, amplitudeDeg: positive, periodSeconds: positive, phase: z.number().default(0), axis: z.enum(['x', 'z']).default('x') }),
    /** A slab that rises and slams down: `center` is its lowest point, `rise` how far it lifts. */
    z.object({ kind: z.literal('press'), center: vec3, half: vec3, rise: positive, periodSeconds: positive, phase: z.number().default(0) }),
  ])).default([]),
});

export type PhysicsConfig = z.infer<typeof PhysicsConfigSchema>;
export type CameraConfig = z.infer<typeof CameraConfigSchema>;
export type ControlsConfig = z.infer<typeof ControlsConfigSchema>;
export type AudioConfig = z.infer<typeof AudioConfigSchema>;
export type CarDef = z.infer<typeof CarDefSchema>;
export type MapDef = z.infer<typeof MapDefSchema>;
export type Vec3 = z.infer<typeof vec3>;
