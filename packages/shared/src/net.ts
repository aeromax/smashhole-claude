import { z } from 'zod';
import { MUTATOR_IDS, RatingSchema, type Cue, type Vec3 } from './schemas.ts';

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
  props: 'props',     // server -> client: whole prop state (join, round start, map change)
  propOwn: 'po',      // client -> server: ownership requests; server -> all: { idx, owner, pose? }
  propState: 'ps',    // binary, prop owner -> server -> others, 15 Hz while awake
  propBreak: 'pb',    // client -> server: I broke/set off this prop; server -> all: it broke (first report wins)
  stat: 'stat',       // client -> server: stats only the driver can see (airtime, flips, parts lost, fire, horns, reverse)
  fx: 'fx',           // client -> server -> others: horn, rocket flame, oil puddle (cosmetic, relayed with the sender's id)
  ground: 'gr',       // ground snapshot (join) and crater/rut sync; rate-limited
  results: 'results', // server -> all: awards, Repair Bills and the best wreck, once when the match ends
  botToken: 'bt',     // host -> server (empty) -> host: a one-time token to join a bot with
} as const;

const vec3 = z.tuple([z.number(), z.number(), z.number()]).refine((v) => v.every(Number.isFinite));

export const ImpactEventSchema = z.object({
  carId: z.string().max(32),
  life: z.number().int().min(0),
  partId: z.string().max(32),
  // These drive every client's collision shapes: a huge value would overflow to NaN and crash their physics.
  localPoint: vec3.refine((v) => Math.hypot(...v) <= 20, 'further out than any car reaches'),
  localDir: vec3.refine((v) => Math.hypot(...v) <= 1.01, 'not a unit vector'),
  magnitude: z.number().min(0).max(100),
  impulse: z.number().min(0).max(1e7),
  seed: z.number().int(),
  attackerId: z.string().max(32).nullable(),
});

export const MODES = ['free-roam', 'derby', 'ctf', 'hot-potato', 'sumo', 'juggernaut', 'infection', 'wreck-the-world', 'insurance-fraud', 'taxi'] as const;
export type ModeId = (typeof MODES)[number];
/** Per-player role in the current mode. */
export type Role = '' | 'carrier' | 'bomb' | 'jugg' | 'infected';

export const WreckedSchema = z.object({ life: z.number().int().min(0), cause: z.enum(['crash', 'fire', 'engine', 'fall', 'bomb']) });
export const HitClaimSchema = z.object({ targetId: z.string().max(32), impulse: z.number().min(0).max(1e7), time: z.number() });
export const SetupSchema = z.object({ color: z.string().regex(/^#[0-9a-f]{6}$/i).optional(), car: z.string().regex(/^[a-z0-9-]{1,40}$/).optional(), ready: z.boolean().optional() });
export const HostSchema = z.object({
  action: z.enum(['start', 'stop', 'map', 'filth', 'mutators', 'again']),
  mode: z.enum(MODES).optional(), map: z.string().max(40).optional(),
  filth: RatingSchema.optional(),
  /** `mutators`: the full list to switch on, or `random` for the spec's "Random 2". */
  mutators: z.array(z.enum(MUTATOR_IDS)).max(MUTATOR_IDS.length).optional(), random: z.boolean().optional(),
});
/** Stats the server can't see from impacts. Every number is a delta since the last report, clamped by comedy.json. */
export const StatSchema = z.object({
  air: z.number().min(0).max(120).optional(), flips: z.number().int().min(0).max(20).optional(), parts: z.number().int().min(0).max(40).optional(),
  fire: z.number().min(0).max(60).optional(), reverse: z.number().min(0).max(2000).optional(),
});
export const FxSchema = z.discriminatedUnion('k', [
  z.object({ k: z.literal('horn'), v: z.number().int().min(0).max(4) }),
  z.object({ k: z.literal('boost'), on: z.boolean() }),
  z.object({ k: z.literal('oil'), x: z.number().finite(), z: z.number().finite() }),
]);
export type FxMsg = z.infer<typeof FxSchema> & { id: string };
export type StatMsg = z.infer<typeof StatSchema>;
export const PropOwnSchema = z.array(z.number().int().min(0).max(65535)).max(64);
export const PropBreakSchema = z.object({ idx: z.number().int().min(0).max(65535), dir: vec3 });

export type WreckedMsg = z.infer<typeof WreckedSchema>;
export type SetupMsg = z.infer<typeof SetupSchema>;
export type HostMsg = z.infer<typeof HostSchema>;
export type HitClaim = z.infer<typeof HitClaimSchema>;
export type Phase = 'lobby' | 'countdown' | 'playing' | 'roundEnd' | 'results';

export type GameEvent =
  /** `impulse` is the last hit's size, `seq` numbers the match's wrecks so clients can match the best-wreck clip. */
  | { type: 'wreck'; victim: string; attacker: string | null; cause: WreckedMsg['cause']; impulse?: number; seq?: number }
  | { type: 'roundStart'; round: number }
  | { type: 'roundEnd'; winner: string | null; round: number; text?: string }
  /** Flag, bomb, infection and Juggernaut hand-overs. `from` is the previous holder (or the victim), `to` the new one. */
  | { type: 'transfer'; what: 'flagGrab' | 'flagSteal' | 'flagDrop' | 'bombPass' | 'infect' | 'jugg' | 'pickup' | 'eject'; from: string | null; to: string | null }
  | { type: 'crumble'; ringsLeft: number }
  /** Wreck the World payout: `amount` dollars already multiplied by the combo `mult`. */
  | { type: 'bill'; by: string; amount: number; mult: number }
  /** Insurance Fraud: `victim` got paid `amount` for a hit from `attacker`. */
  | { type: 'claim'; victim: string; attacker: string; amount: number }
  | { type: 'strike'; by: string; amount: number }
  /** Taxi from Hell: `by` delivered the passenger for `amount` dollars (fare plus speed bonus). */
  | { type: 'fare'; by: string; amount: number }
  /** The kill feed line, written by the server so every screen reads the same joke at the player's filth level. */
  | { type: 'feed'; text: string }
  /** An announcer cue. `text` is the caption (and what speech synthesis says when no clip exists); `who` limits who hears it. */
  | { type: 'cue'; cue: Cue; text: string; who?: string[] }
  /** Car Roulette swapped everyone's car. */
  | { type: 'swap' };

export interface BillLine { text: string; amount: number }
export interface ResultsMsg {
  awards: { id: string; name: string; blurb: string; winner: string; nickname: string; color: string; value: number; unit: string }[];
  bills: { id: string; nickname: string; color: string; lines: BillLine[]; total: number }[];
  /** The match's biggest wreck: the client plays the clip it recorded for `seq`. */
  best: { seq: number; victim: string; attacker: string | null; victimName: string; attackerName: string; impulse: number; text: string } | null;
}


/** Prop state snapshot (full, to one client). Poses are [x,y,z, qx,qy,qz,qw]. */
export interface PropsSnapshot { mapId: string; broken: number[]; owners: Record<number, string>; poses: Record<number, number[]> }
/** Server -> all: who owns a prop now (''= nobody, frozen at `pose`). */
export interface PropOwnerMsg { idx: number; owner: string; pose?: number[] }
export interface PropBrokenMsg { idx: number; by: string | null; dir: Vec3 }

// ---- Binary prop state: per prop [idx, pos3, rot4, vel3, angVel3, asleep] as Float32 -----------
export interface PropPose { idx: number; pos: Vec3; rot: [number, number, number, number]; vel: Vec3; angVel: Vec3; asleep: boolean }
const PROP_FLOATS = 15;
export function encodePropStates(list: PropPose[]): Uint8Array {
  const f = new Float32Array(list.length * PROP_FLOATS);
  list.forEach((p, i) => f.set([p.idx, ...p.pos, ...p.rot, ...p.vel, ...p.angVel, p.asleep ? 1 : 0], i * PROP_FLOATS));
  return new Uint8Array(f.buffer);
}
export function decodePropStates(bytes: Uint8Array): PropPose[] | null {
  if (bytes.byteLength % (PROP_FLOATS * 4) || bytes.byteLength > 64 * PROP_FLOATS * 4) return null;
  const f = new Float32Array(new Uint8Array(bytes).buffer); // aligned copy
  if (!f.every(Number.isFinite)) return null;
  const out: PropPose[] = [];
  for (let o = 0; o < f.length; o += PROP_FLOATS) {
    const g = (i: number) => f[o + i]!;
    out.push({ idx: g(0), pos: [g(1), g(2), g(3)], rot: [g(4), g(5), g(6), g(7)], vel: [g(8), g(9), g(10)], angVel: [g(11), g(12), g(13)], asleep: g(14) > 0.5 });
  }
  return out;
}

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

/** A late joiner's ground goes in chunks under the transport's 4 KB message cap: u16 index, u16 count (LE), then payload. */
export const GROUND_CHUNK_BYTES = 3500;
export const GROUND_CHUNK_HEADER = 4;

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

/** The server-wide "who's online" room every multiplayer page joins, and its direct chat / call messages. */
export const ONLINE = {
  room: 'online',
  chat: 'chat',      // client -> server { to, text }; server -> `to` { from, text }
  call: 'call',      // client -> server { to }: server -> sender { token, url, with } (or { error }), -> `to` { from }
  hangup: 'hangup',  // client -> server { to }; server -> `to` { from }: declined or hung up
} as const;
export const ChatSchema = z.object({ to: z.string().max(32), text: z.string().trim().min(1).max(300) });
export const CallSchema = z.object({ to: z.string().max(32) });
