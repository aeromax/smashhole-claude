import { beforeAll, describe, expect, it } from 'vitest';
import { physicsConfig } from '@smashhole/shared';
import { createWorld, initRapier, type Rapier } from '../sim/world.ts';
import { recentMax, touchingPair } from './remoteHit.ts';

let R: Rapier;
beforeAll(async () => { R = await initRapier(); });

describe('recentMax', () => {
  it('keeps the fastest speed for the window, then follows the current one', () => {
    const seen = new Map<string, { speed: number; at: number }>();
    expect(recentMax(seen, 'a', 22, 0, 100)).toBe(22);
    expect(recentMax(seen, 'a', 0, 50, 100)).toBe(22); // the snapshot already shows the stop; the pose is still arriving
    expect(recentMax(seen, 'b', 3, 50, 100)).toBe(3);
    expect(recentMax(seen, 'a', 0, 150, 100)).toBe(0);
  });
});

describe('touchingPair', () => {
  // A remote car that stopped against us in its own world: its kinematic proxy here drives in fast and comes to rest
  // a few mm short of our dynamic car, as the ram on The Pit did (Insurance Fraud e2e).
  it('finds a kinematic body resting just short of a dynamic one, where no contact force event fires', () => {
    const world = createWorld(R, physicsConfig);
    const queue = new R.EventQueue(true);
    const me = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(0, 1, 10).setGravityScale(0));
    world.createCollider(R.ColliderDesc.cuboid(0.9, 0.5, 2.3).setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS).setContactForceEventThreshold(60 * 60), me);
    const proxy = world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(0, 1, 4));
    world.createCollider(R.ColliderDesc.cuboid(0.9, 0.5, 2.3), proxy);
    let events = 0;
    for (const z of [5, 5.3, 5.393, 5.393, 5.393]) { // ends 7 mm short of touching (front at 7.693, our rear at 7.7)
      proxy.setNextKinematicTranslation({ x: 0, y: 1, z });
      world.step(queue);
      queue.drainContactForceEvents(() => events++);
    }
    expect(events).toBe(0);
    expect(touchingPair(world, me, proxy)).not.toBeNull();
    proxy.setNextKinematicTranslation({ x: 0, y: 1, z: 0 });
    world.step(queue);
    world.step(queue);
    expect(touchingPair(world, me, proxy)).toBeNull();
  });
});
