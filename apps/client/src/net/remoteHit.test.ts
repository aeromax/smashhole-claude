import { beforeAll, describe, expect, it } from 'vitest';
import { damageConfig, netConfig, physicsConfig } from '@smashhole/shared';
import { createWorld, initRapier, type Rapier } from '../sim/world.ts';
import { approachSpeeds, bounceImpulse, closingSpeed, remoteCredit, touchingPair, towardSelf, type Approach, type V3 } from './remoteHit.ts';

let R: Rapier;
beforeAll(async () => { R = await initRapier(); });

describe('remote hit speed', () => {
  // As main.ts does it: normal toward us, approach held for a snapshot interval and three steps; relative speed gates,
  // the remote's own share counts.
  const windowMs = 1000 / netConfig.snapshotHz + 3 * 1000 / physicsConfig.fixedHz;
  const ram = { x: 0, y: 0.8, z: 4 }, me = { x: 0, y: 0.8, z: 8.7 }; // remote behind us, nose to tail
  const v = (x: number, y: number, z: number): V3 => ({ x, y, z });
  type Seen = Map<string, Approach>;
  const speed = (seen: Seen, vRemote: number[], stale: boolean, vSelf: V3, normal: V3 | null, now: number, self = me, remote = ram) =>
    approachSpeeds(seen, 'k', vRemote, stale, vSelf, towardSelf(normal, self, remote, v(0, 0, 0)), now, windowMs).own;
  const counts = (s: number) => s > 1; // shove's threshold
  const hit = (s: number) => bounceImpulse(s, 1350, 1350);

  it('a real ram, 20 m/s into a parked car, gives the full bounce, credited to the rammer', () => {
    const s = speed(new Map(), [0, 0, 20], false, v(0, 0, 0), v(0, 0, -1), 0); // normal from Rapier, either sign
    expect(s).toBeCloseTo(20);
    expect(hit(s)).toBeCloseTo(27000);
    expect(hit(s)).toBeGreaterThan(damageConfig.minImpulse);
    expect(remoteCredit(s, 'bob')).toBe('bob');
  });

  it('driving 20 m/s into a parked remote is no hit from it, and no credit to it', () => {
    const n = towardSelf(v(0, 0, 1), me, ram, v(0, 0, 0));
    expect(closingSpeed([0, 0, 0], false, v(0, 0, -20), n)).toBeCloseTo(20); // passes the gate
    const s = speed(new Map(), [0, 0, 0], false, v(0, 0, -20), v(0, 0, 1), 0);
    expect(s).toBe(0);
    expect(counts(s)).toBe(false);
    expect(remoteCredit(s, 'parked')).toBeNull();
  });

  it('a convoy at the same speed is no hit', () => {
    expect(counts(speed(new Map(), [0, 0, 20], false, v(0, 0, 20), v(0, 0, 1), 0))).toBe(false);
  });

  it('an offset car alongside at the same speed is no hit, even on the centre line', () => {
    const beside = { x: 1.9, y: 0.8, z: 7.2 };
    expect(counts(speed(new Map(), [0, 0, 20], false, v(0, 0, 20), v(-1, 0, 0), 0, me, beside))).toBe(false);
    expect(counts(speed(new Map(), [0, 0, 20], false, v(0, 0, 20), null, 0, me, beside))).toBe(false);
  });

  it('an overtaking car that grazes our side is no hit, though it was closing on the centre line', () => {
    const seen: Seen = new Map();
    const behind = { x: 2, y: 0.8, z: 6.7 }; // 2 m to the side, 2 m back, 5 m/s faster
    expect(speed(seen, [0, 0, 25], false, v(0, 0, 20), null, 0, me, behind)).toBeGreaterThan(1); // closing, centre line
    const s = speed(seen, [0, 0, 25], false, v(0, 0, 20), v(-1, 0, 0), 17, me, { x: 1.9, y: 0.8, z: 8.5 }); // touch: side normal
    expect(counts(s)).toBe(false);
  });

  it('a stale remote frozen against us is no hit, whatever velocity it last sent', () => {
    expect(counts(speed(new Map(), [0, 0, 20], true, v(0, 0, 0), v(0, 0, 1), 0))).toBe(false);
  });

  it('a hit still counts when the touch shows just after the snapshot already says stopped', () => {
    const seen: Seen = new Map();
    speed(seen, [0, 0, 20], false, v(0, 0, 0), null, 0); // charging in, not touching yet
    expect(counts(speed(seen, [0, 0, -1.5], false, v(0, 0, 0), v(0, 0, 1), 68))).toBe(true); // measured in the e2e
  });

  it('a graze after the window is no hit, though the charge before it was', () => {
    const seen: Seen = new Map();
    expect(counts(speed(seen, [0, 0, 20], false, v(0, 0, 0), null, 0))).toBe(true);
    expect(counts(speed(seen, [0.3, 0, 0], false, v(0, 0, 0), v(0, 0, 1), windowMs + 1))).toBe(false); // the graze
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
