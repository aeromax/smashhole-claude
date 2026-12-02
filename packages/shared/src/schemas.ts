import { z } from 'zod';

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
  }),
  gamepad: z.object({
    deadzone: z.number().min(0).max(0.9),
    throttle: z.number().int(), brake: z.number().int(), handbrake: z.number().int(), reset: z.number().int(),
    camera: z.number().int(), lookBack: z.number().int(), horn: z.number().int(),
  }),
});

export const AudioConfigSchema = z.object({
  master: z.number().min(0).max(1),
  engine: z.object({
    volume: z.number().min(0).max(1),
    cylinders: z.number().int().positive(),
    idleLoad: z.number().min(0).max(1),
    cutoffBase: positive,
    cutoffLoad: z.number().min(0),
    smoothing: positive,
  }),
});

export const RatingSchema = z.enum(['mild', 'crude', 'filthy']);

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
  // Placeholder body until Car Prep (M7) produces real car.glb files.
  body: z.object({ size: vec3, cabin: vec3, cabinOffset: z.number() }),
  colliders: z.array(z.object({ type: z.literal('box'), halfExtents: vec3, offset: vec3 })).min(1),
  suspension,
  wheels: z.array(z.object({
    part: z.string(),
    position: vec3,
    radius: positive,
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
  arena: z.object({ radiusX: positive, radiusZ: positive, wallSegments: z.number().int().min(8), wallHeight: positive, wallThickness: positive }),
  spawns: z.array(placed).min(1),
  ramps: z.array(placed.extend({ width: positive, length: positive, height: positive })),
  hayBales: z.array(vec3),
  grandstands: z.array(placed.extend({ length: positive, rows: z.number().int().positive() })),
  mud: z.array(z.object({ position: vec3, radius: positive })),
  lightPoles: z.array(vec3),
});

export type PhysicsConfig = z.infer<typeof PhysicsConfigSchema>;
export type CameraConfig = z.infer<typeof CameraConfigSchema>;
export type ControlsConfig = z.infer<typeof ControlsConfigSchema>;
export type AudioConfig = z.infer<typeof AudioConfigSchema>;
export type CarDef = z.infer<typeof CarDefSchema>;
export type MapDef = z.infer<typeof MapDefSchema>;
export type Vec3 = z.infer<typeof vec3>;
