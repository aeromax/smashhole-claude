import { beforeAll, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { cars, maps, physicsConfig, type CarDef } from '@smashhole/shared';
import { assetFromScene, type CarAsset } from './carAsset.ts';
import { SAG, autoOrient, autoSplit, autoTag, buildCar, defaultSettings, importScene } from './admin/prep.ts';
import { buildMapPhysics, createWorld, initRapier, type Rapier } from './sim/world.ts';
import { NO_INPUT } from './sim/vehicle.ts';
import { Car, sprayRate, type GameCtx } from './car.ts';
import { Debris } from './debris.ts';
import type { Effects } from './vfx/effects.ts';
import type { GameAudio } from './audio.ts';

// Headless acceptance checks for M3: real Rapier + real Car, with effects and audio stubbed out.
const noop = () => undefined;
const stubEffects = { emitter: () => ({ emitter: new THREE.Object3D(), rate: { value: 0 }, system: {} }), removeEmitter: noop, sparks: noop, glass: noop, explosion: noop, glows: { add: noop } } as unknown as Effects;
const stubAudio = new Proxy({}, { get: () => noop }) as unknown as GameAudio;

let R: Rapier;
let prepped: { def: CarDef; asset: CarAsset };
beforeAll(async () => {
  R = await initRapier();
  // A car straight out of the Car Prep pipeline, from a single-mesh source model.
  const buf = readFileSync(new URL('../../../content/sources/sedan.glb', import.meta.url));
  const m = importScene((await new GLTFLoader().parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '')).scene);
  autoOrient(m, 4.7); autoSplit(m); autoTag(m);
  const { def, scene } = buildCar(m, { ...defaultSettings(m), id: 'sedan' });
  prepped = { def, asset: assetFromScene(scene, def) };
});
const dt = 1 / physicsConfig.fixedHz;

function setup(which: 'placeholder' | 'prepped' = 'placeholder') {
  const world = createWorld(R, physicsConfig);
  buildMapPhysics(R, world, { ...maps['the-pit']!, terrain: undefined });
  const scene = new THREE.Scene();
  const ctx: GameCtx = { R, world, scene, effects: stubEffects, audio: stubAudio, debris: new Debris(world, scene) };
  const car = which === 'prepped'
    ? new Car(ctx, prepped.def, { position: [-20, 0.8, 15], yaw: 0 }, { asset: prepped.asset })
    : new Car(ctx, cars['placeholder-sedan'], { position: [-20, 0.8, 15], yaw: 0 });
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
  return { car, ram, world, queue };
}

describe.each(['placeholder', 'prepped'] as const)('car damage (M3 acceptance), %s car', (which) => {
  it('a 50 km/h wall hit visibly crumples the front', () => {
    const { car, ram } = setup(which);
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
    const { car, ram } = setup(which);
    let hits = 0;
    while (!(car.states.get('hood')!.gone && [...car.states.values()].some((s) => s.type === 'wheel' && s.gone)) && hits < 8) { ram(60); hits++; }
    expect(car.states.get('hood')!.gone).toBe(true);
    expect([...car.states.values()].some((s) => s.type === 'wheel' && s.gone)).toBe(true);
    while (car.fuse === null && !car.wrecked && hits < 12) { ram(60); hits++; }
    expect(car.fuse !== null || car.wrecked).toBe(true);
    for (let t = 0; t < 3.2 && !car.wrecked; t += dt) car.update(dt, 1, false);
    expect(car.wrecked).toBe(true);
  }, 30_000); // up to a dozen full-physics rams
});

describe('Car Prep car on its wheels', () => {
  it('settles with the model wheels where the physics wheels are, and drives forward', () => {
    const { car, world, queue } = setup('prepped');
    for (let i = 0; i < 120; i++) { car.vehicle.step(NO_INPUT, dt); world.step(queue); car.snapshot(); }
    car.update(dt, 1, false);
    expect(car.vehicle.wheelsOnGround).toBe(4);
    prepped.def.wheels.forEach((w, i) => {
      const visual = w.position[1] - car.vehicle.controller.wheelSuspensionLength(i)!;
      expect(Math.abs(visual - (w.position[1] - prepped.def.suspension.restLength * SAG))).toBeLessThan(0.04);
    });
    const z0 = car.vehicle.body.translation().z;
    for (let i = 0; i < 120; i++) { car.vehicle.step({ ...NO_INPUT, throttle: 1 }, dt); world.step(queue); }
    expect(car.vehicle.body.translation().z - z0).toBeGreaterThan(3);
  });
});

/** How far the car's collision shape reaches forward from its origin, car space. */
function noseZ(car: Car) {
  let z = -Infinity;
  for (let i = 0; i < car.vehicle.body.numColliders(); i++) {
    const c = car.vehicle.body.collider(i), t = c.translationWrtParent()!;
    const v = c.vertices?.() ?? new Float32Array();
    if (v.length) for (let k = 2; k < v.length; k += 3) z = Math.max(z, v[k]! + t.z);
    else z = Math.max(z, c.halfExtents()!.z + t.z);
  }
  return z;
}
const headOn = (car: Car, x: number, magnitude = 8) => ({ carId: car.id, life: 0, partId: 'body_front', attackerId: null, localPoint: [x, 0.1, noseZ(car)] as [number, number, number], localDir: [0, 0, -1] as [number, number, number], magnitude, impulse: 12000, seed: 7 });

describe.each(['placeholder', 'prepped'] as const)('crumpling, %s car', (which) => {
  it('hits shorten the collision shape without changing its mass or leaving holes in it', () => {
    const { car, world, queue } = setup(which);
    const before = noseZ(car);
    for (const x of [-0.6, 0.6]) car.applyImpact(headOn(car, x));
    expect(noseZ(car)).toBe(before); // rebuilt once, after the step
    car.snapshot();
    expect(before - noseZ(car)).toBeGreaterThan(0.1);
    expect(before - noseZ(car)).toBeLessThan(0.41);
    world.step(queue);
    expect(car.vehicle.body.mass()).toBeCloseTo(car.def.mass);
    // Still a solid car: it rests on its wheels, and on its roof without sinking.
    for (let i = 0; i < 60; i++) { car.vehicle.step(NO_INPUT, dt); world.step(queue); car.snapshot(); }
    expect(car.vehicle.position[1]).toBeGreaterThan(0.2);
    car.vehicle.body.setRotation({ x: 0, y: 0, z: 1, w: 0 }, true);
    car.vehicle.body.setTranslation({ x: -20, y: 1.5, z: 15 }, true);
    for (let i = 0; i < 90; i++) { car.vehicle.step(NO_INPUT, dt); world.step(queue); }
    expect(car.vehicle.position[1]).toBeGreaterThan(0.2);
  });

  it('the same hits crush every copy of the car the same way', () => {
    const a = setup(which).car, b = setup(which).car;
    for (const x of [-0.6, 0.2, 0.6]) { const ev = headOn(a, x); a.applyImpact(ev); b.applyImpact(ev); }
    b.snapshot(); a.snapshot();
    expect(noseZ(a)).toBe(noseZ(b));
    expect(a.vehicle.hubs).toEqual(b.vehicle.hubs);
    expect(a.vehicle.hubs).not.toEqual(a.def.wheels.map((w) => w.position));
  });

  it('stays buildable however often it is hit', () => {
    const { car } = setup(which);
    for (let i = 0; i < 60; i++) {
      const a = i * 2.4, n: [number, number, number] = [Math.sin(a), 0, Math.cos(a)];
      car.wrecked = false;
      car.applyImpact({ ...headOn(car, 0, 12), localPoint: [n[0] * 0.9, 0.2, n[2] * 2], localDir: [-n[0], 0, -n[2]], impulse: 0 });
      car.snapshot();
    }
    expect(noseZ(car)).toBeGreaterThan(1);
  });
});

describe('bent wheels', () => {
  it('pull the car to their side and slow it down', () => {
    const run = (bend: number) => {
      const { car, world, queue } = setup();
      for (let i = 0; i < 60; i++) { car.vehicle.step(NO_INPUT, dt); world.step(queue); }
      car.vehicle.bend[1] = bend; // front, +x
      for (let i = 0; i < 150; i++) { car.vehicle.step({ ...NO_INPUT, throttle: 1 }, dt); world.step(queue); }
      const p = car.vehicle.position;
      return { x: p[0] + 20, z: p[2] - 15 };
    };
    const ok = run(0), bent = run(0.9);
    expect(Math.abs(ok.x)).toBeLessThan(0.3);
    expect(bent.x).toBeGreaterThan(0.5);
    expect(bent.z).toBeLessThan(ok.z);
    expect(bent.z).toBeGreaterThan(3); // hurt, not immobile
  });
});

describe('sprayRate', () => {
  it('is zero on concrete and below the slip threshold, and rises with slip', () => {
    expect(sprayRate(2, 'concrete')).toBe(0);
    expect(sprayRate(0.1, 'dirt')).toBe(0);
    expect(sprayRate(2, 'mud')).toBeGreaterThan(sprayRate(1, 'mud'));
    expect(sprayRate(1, 'mud')).toBeGreaterThan(0);
  });
});
