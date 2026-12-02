import { z } from 'zod';
import type { MapDef, Vec3 } from './schemas.ts';

// Destructible world props (SPEC "Destruction system"): the catalog in content/config/props.json, placed by map.json.

const vec3 = z.tuple([z.number(), z.number(), z.number()]);
const positive = z.number().positive();
const solid = { shape: z.enum(['box', 'cylinder']), size: vec3, mass: positive, value: z.number().min(0), color: z.string() };
const explode = z.object({ radius: positive, impulse: positive, scale: positive });

export const PropTypeSchema = z.discriminatedUnion('kind', [
  /** Fixed until hit above breakImpulse, then swapped for the prefractured pieces in content/props/<model>/pieces.glb. */
  z.object({ kind: z.literal('breakable'), model: z.string().regex(/^[a-z0-9-]+$/), value: z.number().min(0), breakImpulse: positive }),
  /** Plain rigid body: topples and scatters. Pays out once, the first time it's knocked over or shoved. */
  z.object({ kind: z.literal('loose'), ...solid }),
  /** Blows up on impact or when a nearby explosion reaches it; chains to explosives in its radius. */
  z.object({ kind: z.literal('explosive'), ...solid, fixed: z.boolean().default(false), hidden: z.boolean().default(false), triggerImpulse: positive, explode }),
  /** Car catapult / trebuchet: stop on the pad, press E, get launched along the pad's facing. */
  z.object({ kind: z.literal('pad'), size: vec3, color: z.string(), launch: z.object({ speed: positive, pitchDeg: z.number() }) }),
]);

export const PropsConfigSchema = z.object({
  types: z.record(z.string(), PropTypeSchema),
  chainDelaySeconds: z.number().min(0),
  stageDelaySeconds: z.number().min(0),
  /** Breakables inside explosion radius × this break too. */
  breakRadiusFactor: z.number().min(0),
  /** A loose prop counts as knocked once it moves this far or tilts past knockUpDot. */
  knockDistance: positive,
  knockUpDot: z.number().min(-1).max(1),
  ownerStaleSeconds: positive,
  stateHz: positive,
  followExtrapolateSeconds: z.number().min(0),
  /** Share of the car's speed kept when it smashes through a breakable. */
  breakSpeedKeep: z.number().min(0).max(1),
  /** Fragments smaller than this become dust particles, not rigid bodies. */
  pieceMinSize: positive,
  pieceSpeed: z.number().min(0),
  padCooldownSeconds: positive,
  strikeBonus: z.number().min(0),
  /** The server ignores a break report from a car further than this from the prop. */
  maxBreakDistance: positive,
  /** Ownership goes only to a player whose car is this close to the prop (covers props thrown by their explosions). */
  maxOwnDistance: positive,
  /** A reported prop pose that moved faster than this (m/s) since the last accepted one is dropped. */
  maxPropSpeed: positive,
});
export type PropsConfig = z.infer<typeof PropsConfigSchema>;
export type PropType = z.infer<typeof PropTypeSchema>;

export const PropPlacementSchema = z.object({
  type: z.string(),
  position: vec3,
  yaw: z.number().default(0),
  /** Set pieces: when a prop at `stage` breaks, every prop of the same group at stage + 1 goes next (gas station). Bowling pins share a group for strikes. */
  group: z.string().optional(),
  stage: z.number().int().min(0).optional(),
});

export interface PropInfo { idx: number; type: string; def: PropType; position: Vec3; yaw: number; group?: string; stage?: number }

/** The map's props with stable indexes (their order in map.json): what the server and every client agree a prop id means. */
export function expandProps(map: MapDef, cfg: PropsConfig): PropInfo[] {
  return map.props.map((p, idx) => {
    const def = cfg.types[p.type];
    if (!def) throw new Error(`${map.id}: unknown prop type "${p.type}"`);
    return { idx, type: p.type, def, position: p.position, yaw: p.yaw, group: p.group, stage: p.stage };
  });
}

/** Quaternion [x,y,z,w] for a yaw about +Y. */
export const yawQuat4 = (yaw: number): [number, number, number, number] => [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];

/** Y of a quaternion's local up axis: 1 upright, 0 on its side. */
export const upDot = (q: readonly number[]) => 1 - 2 * (q[0]! * q[0]! + q[2]! * q[2]!);
