import type { RAPIER } from '../sim/world.ts';

// Hits from remote cars. Their bodies here are kinematic proxies, so the contact solver can't tell a ram from a touch:
// these turn a contact (or a near one) with a proxy into how fast it was really coming at us.

export type V3 = { x: number; y: number; z: number };
const ZERO: V3 = { x: 0, y: 0, z: 0 };

/**
 * `n` as a unit vector pointing from the remote to us (`out`). Without a usable contact normal, the horizontal line
 * between the two centres (zero if they coincide).
 */
export function towardSelf(n: V3 | null, self: V3, remote: V3, out: V3): V3 {
  const dx = self.x - remote.x, dy = self.y - remote.y, dz = self.z - remote.z;
  const len = n ? Math.hypot(n.x, n.y, n.z) : 0;
  if (n && len > 1e-6) {
    const s = (n.x * dx + n.y * dy + n.z * dz < 0 ? -1 : 1) / len;
    out.x = n.x * s; out.y = n.y * s; out.z = n.z * s;
  } else {
    const h = Math.hypot(dx, dz);
    out.x = h > 1e-6 ? dx / h : 0; out.y = 0; out.z = h > 1e-6 ? dz / h : 0;
  }
  return out;
}

/**
 * How fast the remote is coming at us along `n` (unit, remote to us), m/s: (vRemote - vSelf) . n. A stale remote
 * (extrapolating, or frozen past that) keeps its last velocity forever, so it counts as standing still.
 */
export function closingSpeed(vRemote: readonly number[], stale: boolean, vSelf: V3, n: V3): number {
  const r = stale ? ZERO : { x: vRemote[0] ?? 0, y: vRemote[1] ?? 0, z: vRemote[2] ?? 0 };
  return (r.x - vSelf.x) * n.x + (r.y - vSelf.y) * n.y + (r.z - vSelf.z) * n.z;
}

/** A held approach sample: the remote's velocity (zero if stale), ours, the closing speed then, and when (ms). */
export type Approach = { vr: V3; vs: V3; speed: number; at: number };

const rel = (a: Approach, n: V3) => (a.vr.x - a.vs.x) * n.x + (a.vr.y - a.vs.y) * n.y + (a.vr.z - a.vs.z) * n.z;
/** Relative speed (gate) and the remote's own share, max(0, vr . n) capped at it (counted; 0 at 1 m/s or under). */
function speeds(a: Approach, n: V3) {
  const r = rel(a, n);
  return { rel: r, own: r > 1 ? Math.min(r, Math.max(0, a.vr.x * n.x + a.vr.y * n.y + a.vr.z * n.z)) : 0 };
}

/**
 * How fast a remote is coming at us along `n` (unit, remote to us), m/s: `rel`, the relative speed that gates a hit,
 * and `own`, the share the remote itself brought, which is what the hit counts with (driving into a parked remote: 0).
 *
 * The newest snapshot can already show the stop after the owner's side of a crash while the interpolated pose (up to a
 * snapshot interval behind it) is still arriving, so the velocities of the fastest-closing sample of the last
 * `windowMs` are held under `key` and projected on the current normal: a ram that already stopped still counts, while
 * an overtaking car whose normal at the touch is sideways does not. Feed it every step for the pair to keep it current.
 */
export function approachSpeeds(seen: Map<string, Approach>, key: string, vRemote: readonly number[], stale: boolean, vSelf: V3, n: V3, now: number, windowMs: number): { rel: number; own: number } {
  const vr = stale ? ZERO : { x: vRemote[0] ?? 0, y: vRemote[1] ?? 0, z: vRemote[2] ?? 0 };
  const cur: Approach = { vr, vs: { x: vSelf.x, y: vSelf.y, z: vSelf.z }, speed: 0, at: now };
  cur.speed = rel(cur, n);
  const held = seen.get(key);
  if (!held || cur.speed >= held.speed || now - held.at > windowMs) { seen.set(key, cur); return speeds(cur, n); }
  const h = speeds(held, n), c = speeds(cur, n);
  return h.rel >= c.rel ? h : c;
}

/** Who a contact with a remote is credited to: the remote only if its own share of the approach counts (over 1 m/s). */
export const remoteCredit = (own: number, id: string): string | null => (own > 1 ? id : null);

/** The impulse of a head-on bounce between masses `ma` and `mb` closing at `speed`. */
export const bounceImpulse = (speed: number, ma: number, mb: number) => (2 * speed * ma * mb) / (ma + mb);

/** World-space normal of the first manifold with contacts between two colliders (either sign), or null. */
export function pairNormal(world: RAPIER.World, c1: RAPIER.Collider, c2: RAPIER.Collider): V3 | null {
  let n: V3 | null = null;
  world.contactPair(c1, c2, (m) => { if (!n && m.numContacts() > 0) n = m.normal(); });
  return n;
}

/**
 * A collider of body `a` and one of body `b` with a contact between them: within Rapier's prediction distance, not
 * necessarily overlapping. A remote car that stopped against us in its own world comes to rest like that here, and
 * then no contact force (so no contact force event) ever fires.
 */
export function touchingPair(world: RAPIER.World, a: RAPIER.RigidBody, b: RAPIER.RigidBody): [RAPIER.Collider, RAPIER.Collider] | null {
  for (let i = 0; i < a.numColliders(); i++) {
    const mine = a.collider(i);
    let found: RAPIER.Collider | null = null;
    world.contactPairsWith(mine, (o) => { if (!found && o.parent()?.handle === b.handle && pairNormal(world, mine, o)) found = o; });
    if (found) return [mine, found];
  }
  return null;
}
