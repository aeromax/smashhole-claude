import { beforeAll, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { cars, maps, physicsConfig } from '@smashhole/shared';
import { buildMapPhysics, createWorld, initRapier, type Rapier } from './sim/world.ts';
import { NO_INPUT } from './sim/vehicle.ts';
import { Car, type GameCtx } from './car.ts';
import { Debris } from './debris.ts';
import type { Effects } from './vfx/effects.ts';
import type { GameAudio } from './audio.ts';

// Headless acceptance checks for M3: real Rapier + real Car, with effects and audio stubbed out.
const noop = () => undefined;
const stubEffects = { emitter: () => ({ emitter: new THREE.Object3D(), rate: { value: 0 }, system: {} }), removeEmitter: noop, sparks: noop, glass: noop, explosion: noop } as unknown as Effects;
const stubAudio = new Proxy({}, { get: () => noop }) as unknown as GameAudio;

let R: Rapier;
beforeAll(async () => { R = await initRapier(); });
const dt = 1 / physicsConfig.fixedHz;

function setup() {
  const world = createWorld(R, physicsConfig);
  buildMapPhysics(R, world, maps['the-pit']!);
  const scene = new THREE.Scene();
  const ctx: GameCtx = { R, world, scene, effects: stubEffects, audio: stubAudio, debris: new Debris(world, scene) };
  const car = new Car(ctx, cars['placeholder-sedan'], { position: [-20, 0.8, 15], yaw: 0 });
  const queue = new R.EventQueue(true);
  /** Launch into the north wall at `kph` and feed the biggest contact through the real impact path. */
  const ram = (kph: number) => {
    car.vehicle.place([-20, 0.8, 15], 0);
    for (let i = 0; i < 20; i++) { car.vehicle.step(NO_INPUT, dt); world.step(queue); queue.drainContactForceEvents(noop); car.snapshot(); }
    car.vehicle.body.setLinvel({ x: 0, y: 0, z: kph / 3.6 }, true);
    for (let i = 0; i < 150; i++) {
      car.vehicle.step(NO_INPUT, dt);
      world.step(queue);
      let best: { impulse: number; point: THREE.Vector3; dir: THREE.Vector3 } | null = null;
      queue.drainContactForceEvents((e) => {
        const c1 = world.getCollider(e.collider1()), c2 = world.getCollider(e.collider2());
        if (!(car.isChassis(c1) || car.isChassis(c2))) return;
        const impulse = e.totalForceMagnitude() * dt;
        const point = new THREE.Vector3();
        world.contactPair(c1, c2, (m) => { const p = m.numSolverContacts() ? m.solverContactPoint(0) : null; if (p) point.copy(p); });
        if (!best || impulse > best.impulse) best = { impulse, point, dir: new THREE.Vector3().copy(e.maxForceDirection()) };
      });
      car.snapshot();
      const b = best as { impulse: number; point: THREE.Vector3; dir: THREE.Vector3 } | null;
      if (b && b.impulse > 2500) car.applyImpact(car.impactFromContact(b.point, b.dir, b.impulse));
      car.update(dt, 1, false);
    }
  };
  return { car, ram };
}

describe('car damage (M3 acceptance)', () => {
  it('a 50 km/h wall hit visibly crumples the front', () => {
    const { car, ram } = setup();
    ram(50);
    const front = car.view.parts.get('body_front')!;
    const pos = front.mesh.geometry.attributes.position!.array as Float32Array;
    let maxMove = 0;
    for (let i = 0; i < pos.length; i += 3) maxMove = Math.max(maxMove, Math.hypot(pos[i]! - front.rest[i]!, pos[i + 1]! - front.rest[i + 1]!, pos[i + 2]! - front.rest[i + 2]!));
    expect(maxMove).toBeGreaterThan(0.12); // >12 cm dent
    const rear = car.view.parts.get('body_rear')!;
    expect(rear.mesh.geometry.attributes.position!.array).toEqual(rear.rest); // rear untouched
  });

  it('repeated hits detach the hood and a wheel, then the dead engine explodes after its fuse', () => {
    const { car, ram } = setup();
    let hits = 0;
    while (!(car.states.get('hood')!.gone && [...car.states.values()].some((s) => s.type === 'wheel' && s.gone)) && hits < 8) { ram(60); hits++; }
    expect(car.states.get('hood')!.gone).toBe(true);
    expect([...car.states.values()].some((s) => s.type === 'wheel' && s.gone)).toBe(true);
    while (car.fuse === null && !car.wrecked && hits < 12) { ram(60); hits++; }
    expect(car.fuse !== null || car.wrecked).toBe(true);
    for (let t = 0; t < 3.2 && !car.wrecked; t += dt) car.update(dt, 1, false);
    expect(car.wrecked).toBe(true);
  });
});
