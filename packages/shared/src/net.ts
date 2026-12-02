import { z } from 'zod';
import type { Vec3 } from './schemas.ts';

// Wire protocol shared by client and server. See SPEC "Netcode and sync rules".

export const MSG = {
  snapshot: 's',      // binary, client -> server -> others, 30 Hz
  impact: 'impact',   // victim -> server -> all
  wrecked: 'wrecked', // owner -> server
  gameEvent: 'ev',    // server -> all
  impactLog: 'log',   // server -> late joiner: impacts since each car's last respawn
  setup: 'setup',     // client -> server: paint, car, ready
  host: 'host',       // host -> server: mode/map/start/stop
  voiceToken: 'vt',   // client -> server (empty) -> same client: LiveKit token for itself
  hitClaim: 'hit',    // attacker -> server: I rammed targetId (flag steals, bomb passes, infections)
} as const;

const vec3 = z.tuple([z.number(), z.number(), z.number()]).refine((v) => v.every(Number.isFinite));

export const ImpactEventSchema = z.object({
  carId: z.string().max(32),
  life: z.number().int().min(0),
  partId: z.string().max(32),
  localPoint: vec3,
  localDir: vec3,
  magnitude: z.number().min(0).max(100),
  impulse: z.number().min(0).max(1e7),
  seed: z.number().int(),
  attackerId: z.string().max(32).nullable(),
});

export const MODES = ['free-roam', 'derby', 'ctf', 'hot-potato', 'sumo', 'juggernaut', 'infection'] as const;
export type ModeId = (typeof MODES)[number];
/** Per-player role in the current mode. */
export type Role = '' | 'carrier' | 'bomb' | 'jugg' | 'infected';

export const WreckedSchema = z.object({ life: z.number().int().min(0), cause: z.enum(['crash', 'fire', 'engine', 'fall', 'bomb']) });
export const HitClaimSchema = z.object({ targetId: z.string().max(32), impulse: z.number().min(0).max(1e7), time: z.number() });
export const SetupSchema = z.object({ color: z.string().regex(/^#[0-9a-f]{6}$/i).optional(), car: z.string().regex(/^[a-z0-9-]{1,40}$/).optional(), ready: z.boolean().optional() });
export const HostSchema = z.object({ action: z.enum(['start', 'stop']), mode: z.enum(MODES).optional() });

export type WreckedMsg = z.infer<typeof WreckedSchema>;
export type SetupMsg = z.infer<typeof SetupSchema>;
export type HostMsg = z.infer<typeof HostSchema>;
export type HitClaim = z.infer<typeof HitClaimSchema>;
export type Phase = 'lobby' | 'countdown' | 'playing' | 'roundEnd' | 'results';

export type GameEvent =
  | { type: 'wreck'; victim: string; attacker: string | null; cause: WreckedMsg['cause'] }
  | { type: 'roundStart'; round: number }
  | { type: 'roundEnd'; winner: string | null; round: number; text?: string }
  /** Flag, bomb, infection and Juggernaut hand-overs. `from` is the previous holder (or the victim), `to` the new one. */
  | { type: 'transfer'; what: 'flagGrab' | 'flagSteal' | 'flagDrop' | 'bombPass' | 'infect' | 'jugg'; from: string | null; to: string | null }
  | { type: 'crumble'; ringsLeft: number };

// ---- Binary car snapshot -----------------------------------------------------------------
// Float32 layout; the server prefixes one byte with the sender's slot when relaying.

export interface CarSnapshot {
  seq: number;
  time: number;      // sender's performance.now(), ms
  life: number;      // increments on every respawn
  pos: Vec3;
  rot: [number, number, number, number];
  vel: Vec3;
  angVel: Vec3;
  steer: number;
  throttle: number;
  brake: number;
  rpm: number;
  wheelSpin: [number, number, number, number];
  suspension: [number, number, number, number];
}

const FLOATS = 2 + 1 + 3 + 4 + 3 + 3 + 4 + 8;
export const SNAPSHOT_BYTES = 4 + FLOATS * 4;

export function encodeSnapshot(s: CarSnapshot): Uint8Array {
  const buf = new ArrayBuffer(SNAPSHOT_BYTES);
  const dv = new DataView(buf);
  dv.setUint32(0, s.seq, true);
  const f = new Float32Array(buf, 4);
  let i = 0;
  const put = (...v: number[]) => { for (const x of v) f[i++] = x; };
  put(s.time % 1e7, s.time >= 1e7 ? Math.floor(s.time / 1e7) : 0, s.life, ...s.pos, ...s.rot, ...s.vel, ...s.angVel, s.steer, s.throttle, s.brake, s.rpm, ...s.wheelSpin, ...s.suspension);
  return new Uint8Array(buf);
}

export function decodeSnapshot(bytes: Uint8Array, offset = 0): CarSnapshot | null {
  if (bytes.byteLength - offset !== SNAPSHOT_BYTES) return null;
  const copy = new Uint8Array(bytes.subarray(offset)); // a real copy (Node Buffer.slice is a view), aligned for Float32Array
  const dv = new DataView(copy.buffer);
  const f = new Float32Array(copy.buffer, 4, FLOATS);
  if (!f.every(Number.isFinite)) return null;
  const g = (i: number) => f[i]!;
  return {
    seq: dv.getUint32(0, true),
    time: g(0) + g(1) * 1e7,
    life: g(2),
    pos: [g(3), g(4), g(5)],
    rot: [g(6), g(7), g(8), g(9)],
    vel: [g(10), g(11), g(12)],
    angVel: [g(13), g(14), g(15)],
    steer: g(16), throttle: g(17), brake: g(18), rpm: g(19),
    wheelSpin: [g(20), g(21), g(22), g(23)],
    suspension: [g(24), g(25), g(26), g(27)],
  };
}
