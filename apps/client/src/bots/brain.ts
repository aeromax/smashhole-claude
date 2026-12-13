import type { BotsConfig } from '@smashhole/shared';
import type { DriveInput } from '../sim/vehicle.ts';

// A computer driver's head: pure functions from what it can see to stick inputs. No physics, no three.js, so it's testable.
// Headings follow the vehicle: yaw = atan2(forward.x, forward.z), and input.steer > 0 turns right (yaw goes down).

export type XZ = [number, number];
export interface Self { pos: XZ; yaw: number; speed: number; upY: number }
export interface Rival { id: string; pos: XZ; vel: XZ; health: number }
/** The drivable area as an ellipse around the origin, half-widths in metres. */
export interface Bounds { rx: number; rz: number }
export interface Mind { target: string | null; aim: XZ; think: number; stuck: number; reverse: number; wobble: number; anchor: XZ; idle: number }
export interface Decision { input: DriveInput; reset: boolean }

export const newMind = (): Mind => ({ target: null, aim: [0, 0], think: 0, stuck: 0, reverse: 0, wobble: 0, anchor: [0, 0], idle: 0 });
export const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const dist = (a: XZ, b: XZ) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Nearest car, pulled toward the weakest by aggression. Sticks with the current one unless another is clearly better. */
export function pickTarget(from: XZ, rivals: Rival[], current: string | null, cfg: BotsConfig): string | null {
  const score = (r: Rival) => dist(from, r.pos) + r.health * cfg.weakWeight * cfg.aggression;
  let best: Rival | undefined;
  for (const r of rivals) if (!best || score(r) < score(best)) best = r;
  const cur = rivals.find((r) => r.id === current);
  return cur && best && score(cur) <= score(best) * cfg.targetStickiness ? cur.id : best?.id ?? null;
}

/** Signed angle from the car's heading to a point: > 0 means the point is to the left (yaw would have to go up). */
export function bearing(self: Self, aim: XZ) {
  return wrapAngle(Math.atan2(aim[0] - self.pos[0], aim[1] - self.pos[1]) - self.yaw);
}

/** Steering input that turns toward `aim`, -1..1. */
export const steerToward = (self: Self, aim: XZ, gain: number) => clamp(-bearing(self, aim) * gain, -1, 1);

/** Where the car will be in `lookaheadSeconds` is within `edgeMargin` of the edge (or past it). */
export function nearEdge(self: Self, b: Bounds, cfg: BotsConfig) {
  const ahead = Math.max(3, Math.abs(self.speed) * cfg.lookaheadSeconds) * Math.sign(self.speed || 1);
  const x = self.pos[0] + Math.sin(self.yaw) * ahead, z = self.pos[1] + Math.cos(self.yaw) * ahead;
  const rx = Math.max(1, b.rx - cfg.edgeMargin), rz = Math.max(1, b.rz - cfg.edgeMargin);
  return (x / rx) ** 2 + (z / rz) ** 2 > 1;
}

/** One frame of driving. Mutates `mind` (target, stuck timer, reverse manoeuvre). */
export function drive(mind: Mind, self: Self, rivals: Rival[], b: Bounds, dt: number, cfg: BotsConfig, random = Math.random): Decision {
  const input: DriveInput = { throttle: 0, brake: 0, steer: 0, handbrake: false };
  // On its roof or side: ask for the flip-back (the vehicle enforces the same wait and cooldown as the R key).
  if (self.upY < cfg.flippedUpY) { mind.stuck = 0; mind.reverse = 0; return { input, reset: true }; }

  // Wedged (beached, dug into a rut, tangled with another car): backing out has not got it anywhere, so press R like a player would.
  if (dist(self.pos, mind.anchor) > cfg.unstickRadius) { mind.anchor = self.pos; mind.idle = 0; } else mind.idle += dt;
  const wedged = mind.idle > cfg.unstickSeconds;

  // Re-think a few times a second: slow reactions are what make bots beatable.
  mind.think -= dt;
  if (mind.think <= 0) {
    mind.think = cfg.reactionSeconds;
    mind.wobble = (random() * 2 - 1) * cfg.wobble;
    mind.target = pickTarget(self.pos, rivals, mind.target, cfg);
    const t = rivals.find((r) => r.id === mind.target);
    if (t) {
      // Lead the target a little, by how long it takes to get there.
      const lead = Math.min(1, dist(self.pos, t.pos) / Math.max(8, Math.abs(self.speed)));
      mind.aim = [t.pos[0] + t.vel[0] * lead, t.pos[1] + t.vel[1] * lead];
    } else if (dist(self.pos, mind.aim) < 6 || (mind.aim[0] === 0 && mind.aim[1] === 0)) {
      // Nobody to ram: cruise to a random spot in the middle half of the arena.
      const a = random() * Math.PI * 2, r = Math.sqrt(random()) * 0.5;
      mind.aim = [Math.sin(a) * b.rx * r, Math.cos(a) * b.rz * r];
    }
  }

  // Backing out of a wall: reverse with the wheels turned the other way, so the nose swings toward the aim.
  if (mind.reverse > 0) {
    mind.reverse -= dt;
    return { input: { ...input, brake: 1, steer: -steerToward(self, mind.aim, cfg.steerGain) }, reset: wedged };
  }
  mind.stuck = Math.abs(self.speed) < cfg.stuckSpeed ? mind.stuck + dt : 0;
  if (mind.stuck > cfg.stuckSeconds) { mind.stuck = 0; mind.reverse = cfg.reverseSeconds; }

  const aim: XZ = nearEdge(self, b, cfg) ? [0, 0] : mind.aim;
  const off = Math.abs(bearing(self, aim));
  input.steer = clamp(steerToward(self, aim, cfg.steerGain) + mind.wobble, -1, 1);
  const ramming = mind.target !== null && aim === mind.aim && off < 0.4 && dist(self.pos, aim) < 25;
  input.throttle = off > 1.6 ? 0.5 : ramming ? Math.max(cfg.throttle, cfg.aggression) : cfg.throttle;
  // Pointing the wrong way at speed: yank the handbrake and swing round. Looks stupid, works.
  input.handbrake = off > 2 && Math.abs(self.speed) > 8;
  return { input, reset: wedged };
}

/** A map's drivable ellipse: The Pit's walls, The Plate's standing rings, or a flat map's ground square (its inner circle). */
export function boundsFor(map: { arena?: { radiusX: number; radiusZ: number }; plate?: { coreRadius: number; ringWidth: number }; ground?: { size: number } }, ringsStanding: number): Bounds {
  if (map.arena) return { rx: map.arena.radiusX, rz: map.arena.radiusZ };
  if (map.plate) { const r = map.plate.coreRadius + ringsStanding * map.plate.ringWidth; return { rx: r, rz: r }; }
  const half = (map.ground?.size ?? 100) / 2;
  return { rx: half, rz: half };
}
