import type { RAPIER } from '../sim/world.ts';

/**
 * The fastest of the speeds tracked under `key` over the last `windowMs` (now included). Remote cars' closing speeds go
 * through this: the newest snapshot can already show the stop after the owner's side of a crash while the interpolated
 * pose is still arriving. Feed it every step for the pair to keep the window current.
 */
export function recentMax(seen: Map<string, { speed: number; at: number }>, key: string, speed: number, now: number, windowMs: number): number {
  const a = seen.get(key);
  if (!a || speed >= a.speed || now - a.at > windowMs) seen.set(key, { speed, at: now });
  return seen.get(key)!.speed;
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
    world.contactPairsWith(mine, (o) => {
      if (!found && o.parent()?.handle === b.handle) world.contactPair(mine, o, (m) => { if (m.numContacts() > 0) found = o; });
    });
    if (found) return [mine, found];
  }
  return null;
}
