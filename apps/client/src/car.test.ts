import { beforeAll, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { maps, physicsConfig, type CarDef } from '@smashhole/shared';
import { placeholderCar } from './testCar';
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
    : new Car(ctx, placeholderCar, { position: [-20, 0.8, 15], yaw: 0 });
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

describe('sprayRate', () => {
  it('is zero on concrete and below the slip threshold, and rises with slip', () => {
    expect(sprayRate(2, 'concrete')).toBe(0);
    expect(sprayRate(0.1, 'dirt')).toBe(0);
    expect(sprayRate(2, 'mud')).toBeGreaterThan(sprayRate(1, 'mud'));
    expect(sprayRate(1, 'mud')).toBeGreaterThan(0);
  });
});
