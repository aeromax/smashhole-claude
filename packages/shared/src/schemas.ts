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
  }),
  gamepad: z.object({
    deadzone: z.number().min(0).max(0.9),
    throttle: z.number().int(), brake: z.number().int(), handbrake: z.number().int(), reset: z.number().int(),
    camera: z.number().int(), lookBack: z.number().int(), horn: z.number().int(),
    pushToTalk: z.number().int(), radio: z.number().int(), scoreboard: z.number().int(), use: z.number().int(),
  }),
});

export const AudioConfigSchema = z.object({
  master: z.number().min(0).max(1),
  buses: z.object({ sfx: z.number().min(0), engine: z.number().min(0), announcer: z.number().min(0), voice: z.number().min(0) }),
  impact: z.object({ minImpulse: positive, fullImpulse: positive, refDistance: positive, maxDistance: positive }),
  engine: z.object({
    cylinders: z.number().int().positive(),
    idleLoad: z.number().min(0).max(1),
    cutoffBase: positive,
    cutoffLoad: z.number().min(0),
    smoothing: positive,
  }),
});

export const PartTypeSchema = z.enum(['body', 'hood', 'trunk', 'door', 'bumper', 'fender', 'spoiler', 'glass', 'wheel', 'light', 'engine']);
const byPartType = <T extends z.ZodType>(v: T) => z.object(Object.fromEntries(PartTypeSchema.options.map((k) => [k, v])) as Record<z.infer<typeof PartTypeSchema>, T>);

export const DamageConfigSchema = z.object({
  minImpulse: positive,
  damagePerImpulse: positive,
  partMultiplier: byPartType(z.number().min(0)),
  defaultHealth: byPartType(positive),
  deform: z.object({ baseRadius: positive, depthPerMagnitude: positive, noise: z.number().min(0).max(1), impulsePerMagnitude: positive, maxMagnitude: positive, segmentSize: positive }),
  spreadRadiusFactor: positive,
  engine: z.object({ powerLossBelow: positive, smokeBelow: positive, blackSmokeBelow: positive, fireBelow: positive, fuseSeconds: positive }),
  wreckBodyAverage: z.number().min(0).max(1),
  wheelPullRad: z.number().min(0),
  ejectImpulse: positive,
  slowmo: z.object({ impulse: positive, seconds: positive, timeScale: positive }),
  scrape: z.object({ minImpulse: positive, minSpeed: positive }),
  respawnSeconds: positive,
  huskSeconds: positive,
  debrisSeconds: positive,
  ragdollSeconds: positive,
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
  targetFps: positive,
  cameraClearance: positive,
});
export type GraphicsConfig = z.infer<typeof GraphicsConfigSchema>;
export type QualityName = GraphicsConfig['default'];

const int = z.number().int();
export const ModesConfigSchema = z.object({
  'free-roam': z.object({ name: z.string(), respawnSeconds: positive }),
  derby: z.object({
    name: z.string(), roundSeconds: positive, shrinkAfterSeconds: positive, shrinkToScale: z.number().min(0).max(1),
    creditWindowSeconds: positive, wreckPoints: int, winPoints: int, rounds: int.positive(),
  }),
  ctf: z.object({ name: z.string(), roundSeconds: positive, pickupRadius: positive, dropLockSeconds: positive, flagStealImpulse: positive, carrierSpeedScale: positive }),
  'hot-potato': z.object({
    name: z.string(), fuseMinSeconds: positive, fuseMaxSeconds: positive, fuseVisibleSeconds: positive, bombPassImpulse: positive,
    nextBombSeconds: positive, surviveBlastPoints: int, winPoints: int,
  }),
  sumo: z.object({ name: z.string(), crumbleSeconds: positive, roundSeconds: positive, massScale: positive, damageScale: positive, winPoints: int, rounds: int.positive() }),
  juggernaut: z.object({ name: z.string(), roundSeconds: positive, massScale: positive, torqueScale: positive, healthScale: positive, wreckPoints: int, killPoints: int }),
  infection: z.object({ name: z.string(), roundSeconds: positive, infectImpulse: positive, massScale: positive, infectPoints: int, survivePoints: int, lastSurvivorPoints: int }),
  'wreck-the-world': z.object({ name: z.string(), roundSeconds: positive, comboWindowSeconds: positive, comboStep: positive, comboMax: positive, carWreckValue: int }),
  'insurance-fraud': z.object({ name: z.string(), roundSeconds: positive, dollarsPerImpulse: positive, speedBonusPerMs: positive, ownFaultScale: z.number().min(0).max(1) }),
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
const lines = z.array(LineSchema).min(1);
export const KillfeedPackSchema = z.object({
  crash: lines, fire: lines, suicide: lines, engine: lines, fall: lines, bomb: lines,
  flagGrab: lines, flagSteal: lines, flagDrop: lines, bombPass: lines, infect: lines, jugg: lines,
});
export const TauntsPackSchema = z.object({ respawn: lines, spectate: lines });
/** Insurance Fraud claim forms: absurd itemized lines, and a stamp. */
export const ClaimsPackSchema = z.object({ items: lines, stamps: lines });
export type Line = z.infer<typeof LineSchema>;
export type Rating = z.infer<typeof RatingSchema>;
const RATING_ORDER: Rating[] = ['mild', 'crude', 'filthy'];
/** Pick a random line at or below the filth level; never the same text twice in a row per list. */
const lastPicked = new WeakMap<Line[], string>();
export function pickLine(list: Line[], maxRating: Rating = 'filthy', vars: Record<string, string> = {}): string {
  const allowed = list.filter((l) => RATING_ORDER.indexOf(l.rating) <= RATING_ORDER.indexOf(maxRating));
  const pool = allowed.length > 1 ? allowed.filter((l) => l.text !== lastPicked.get(list)) : allowed;
  const line = pool[Math.floor(Math.random() * pool.length)];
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
  efficiency: z.number().min(0).max(1),
  brakeForce: positive,
  maxSteerDeg: positive,
  topSpeedKph: positive,
  toughness: positive,
  horn: z.string(),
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
  /** Flat open maps (Suburbia, Stunt Quarry): a square ground plane this wide. */
  ground: z.object({ size: positive, color: z.string() }).optional(),
  /** Static blockout geometry: houses, roads, the loop, half-pipe, quarry walls. rot is XYZ Euler radians. */
  blocks: z.array(z.object({ center: vec3, half: vec3, rot: vec3.default([0, 0, 0]), color: z.string().default('#888888'), solid: z.boolean().default(true) })).default([]),
  props: z.array(PropPlacementSchema).default([]),
});

export type PhysicsConfig = z.infer<typeof PhysicsConfigSchema>;
export type CameraConfig = z.infer<typeof CameraConfigSchema>;
export type ControlsConfig = z.infer<typeof ControlsConfigSchema>;
export type AudioConfig = z.infer<typeof AudioConfigSchema>;
export type CarDef = z.infer<typeof CarDefSchema>;
export type MapDef = z.infer<typeof MapDefSchema>;
export type Vec3 = z.infer<typeof vec3>;
