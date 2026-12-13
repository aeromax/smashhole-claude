import * as THREE from 'three';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { cars, groundConfig, maps, MapDefSchema, physicsConfig, type ImpactEvent } from '@smashhole/shared';
import { buildMapPhysics, createWorld, initRapier, type Rapier } from './sim/world.ts';
import { applyCrater, createGrid, heightAt } from './sim/ground.ts';
import { RemoteContacts, type CarContact } from './sim/groundContacts.ts';
import { scaleCarDef } from './sim/scale.ts';
import type { Car } from './car.ts';
import { carve, GroundRuntime, type GroundFeel } from './groundRuntime.ts';

let R: Rapier;
beforeAll(async () => { R = await initRapier(); });
// The ground mesh loads its dirt textures as images; node has no DOM.
beforeAll(() => {
  const el = () => ({ addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal('document', { createElement: el, createElementNS: el });
});
afterAll(() => { vi.unstubAllGlobals(); });

// 32 x 32 m of dirt with a mud zone centred on (8, 8).
const map = MapDefSchema.parse({
  ...maps['the-pit']!, blocks: [], ramps: [], hayBales: [], trimeshes: [], hulls: [], mud: [],
  terrain: { center: [0, 0], size: [32, 32], surface: 'dirt', zones: [{ position: [8, 0, 8], radius: 3, surface: 'mud' }] },
});
const at = (wheel: number, x: number, z: number, slipLong = 0.5): CarContact => ({ wheel, x, z, heading: 0, width: 0.25, length: 0.35, load: 4000, slipLong, dt: 1 / 60, speed: 5 });
const feel = (): GroundFeel => ({ wheelGrip: [9, 9, 9, 9, 9, 9], sunkDepth: 9, sunkSurface: 'concrete' });

describe('carve', () => {
  it('sets per-wheel grip, slip, mean sink depth and the deepest wheel\'s surface', () => {
    const grid = createGrid(map)!;
    applyCrater(grid, 8, 8, 1, 0.3, new Set()); // a hole in the mud
    const f = feel(), slips = [7, 7, 7, 7];
    const contacts = [at(0, 8, 8, 1), at(2, -8, -8, -0.5)];
    carve(grid, contacts, new Set(), slips, f);
    expect(slips).toEqual([1, 0, -0.5, 0]);
    expect(f.wheelGrip.slice(0, 4)).toEqual([groundConfig.surfaces.mud.grip, 1, groundConfig.surfaces.dirt.grip, 1]);
    const want = contacts.reduce((a, c) => a + Math.max(0, -heightAt(grid, c.x, c.z)), 0) / 2;
    expect(want).toBeGreaterThan(0.05);
    expect(f.sunkDepth).toBeCloseTo(want, 6);
    expect(f.sunkSurface).toBe('mud');
  });

  it('without a grid keeps slips (burnout smoke) and leaves the car on neutral ground', () => {
    const f = feel(), slips = [0, 0, 0, 0];
    carve(null, [at(1, 0, 0, 2)], new Set(), slips, f);
    expect(slips).toEqual([0, 2, 0, 0]);
    expect(f.wheelGrip.every((g) => g === 1)).toBe(true);
    expect(f.sunkDepth).toBe(0);
  });
});

describe('GroundRuntime', () => {
  const setup = (m = map) => {
    const world = createWorld(R, physicsConfig), scene = new THREE.Scene();
    const ground = new GroundRuntime(R, world, scene);
    const phys = buildMapPhysics(R, world, m);
    ground.load(m, phys.groundBody);
    const hitY = (x: number, z: number) => { world.step(); return 5 - world.castRay(new R.Ray({ x, y: 5, z }, { x: 0, y: -1, z: 0 }), 20, true)!.timeOfImpact; };
    return { world, scene, ground, phys, hitY };
  };

  it('reset flattens the grid, the colliders and the mesh', () => {
    const { ground, hitY, scene } = setup();
    applyCrater(ground.grid!, -8, -8, 1, 0.15, new Set());
    ground.reset();
    expect(ground.grid!.height.every((h) => h === 0)).toBe(true);
    expect(Math.abs(hitY(-8, -8))).toBeLessThan(0.01);
    const ys: number[] = [];
    scene.traverse((o) => { if (o instanceof THREE.Mesh) ys.push(...(o.geometry.getAttribute('position').array as Float32Array).filter((_, i) => i % 3 === 1)); });
    expect(ys.length).toBeGreaterThan(0);
    expect(ys.every((y) => y === 0)).toBe(true);
  });

  it('adds nothing on a map without terrain, and dispose removes the mesh', () => {
    const plain = setup({ ...maps['the-pit']!, terrain: undefined });
    expect(plain.ground.grid).toBeNull();
    expect(plain.scene.children).toHaveLength(0);
    const { ground, scene } = setup();
    expect(scene.children).toHaveLength(1);
    ground.dispose();
    expect(scene.children).toHaveLength(0);
    expect(ground.grid).toBeNull();
  });

  // Just the parts of a Car that impact() and landing() read: a remote car parked at (-8, 0, -8).
  const fakeCar = (vy = 0) => ({
    life: 2, scale: 1, remote: true, def: cars['placeholder-sedan'], simDef: cars['placeholder-sedan'], root: { position: new THREE.Vector3(-8, 0, -8) },
    remotePose: {
      pos: [-8, 0.5, -8], rot: [0, 0, 0, 1], vel: [0, vy, 0], steer: 0, throttle: 0, brake: 0, rpm: 0, wheelSpin: [], stale: false,
      suspension: cars['placeholder-sedan'].wheels.map((w) => ({ ...cars['placeholder-sedan'].suspension, ...w.suspension }).restLength - 0.05),
    },
    localToWorld: (p: number[]) => new THREE.Vector3(-8 + p[0]!, p[1]!, -8 + p[2]!),
  }) as unknown as Car;
  const hit = (o: Partial<ImpactEvent> = {}): ImpactEvent => ({ carId: 'v', life: 2, partId: 'hood', localPoint: [0, 0, 2], localDir: [0, 0, -1], magnitude: 3, impulse: 1e7, seed: 1, attackerId: 'a', ...o });

  it('craters at the victim\'s hit point, bounded in size, and drops bogus impacts', () => {
    const { ground } = setup();
    const g = ground.grid!;
    ground.impact(hit({ life: 1 }), fakeCar(), 0); // another life
    ground.impact(hit({ localPoint: [0, 0, 100], attackerId: 'b' }), fakeCar(), 0); // nowhere near the car
    ground.impact(hit({ localPoint: [NaN, 0, 0], attackerId: 'c' }), fakeCar(), 0);
    expect(g.height.every((h) => h === 0)).toBe(true);
    ground.impact(hit(), fakeCar(), 0);
    expect(heightAt(g, -8, -6)).toBeLessThan(-0.1);
    const reach = groundConfig.craterMaxRadius * 1.4 + g.cell; // crater plus rim
    for (let iz = 0; iz <= g.nz; iz++) for (let ix = 0; ix <= g.nx; ix++) {
      if (Math.hypot(g.x0 + ix * g.cell + 8, g.z0 + iz * g.cell + 6) > reach) expect(g.height[iz * (g.nx + 1) + ix]).toBe(0);
    }
  });

  it('a Tiny Cars car touches, loads and tracks like its scaled physics car', () => {
    const { ground } = setup();
    const sedan = cars['placeholder-sedan'], tiny = scaleCarDef(sedan, 0.4);
    const rest = (i: number) => ({ ...tiny.suspension, ...tiny.wheels[i]!.suspension }).restLength;
    const car = (compression: number) => {
      const c = fakeCar();
      Object.assign(c, { scale: 0.4, simDef: tiny });
      Object.assign(c.remotePose!, { pos: [-8, 0.2, -8], suspension: tiny.wheels.map((_, i) => rest(i) - compression) });
      return c;
    };
    const grounded = car(0.02), want: CarContact[] = [];
    new RemoteContacts(tiny).sample(grounded.remotePose!, 1 / 60, want);
    ground.remote(grounded, 1 / 60);
    expect(want.length).toBe(tiny.wheels.length);
    expect(ground['contacts']).toEqual(want);
    ground.remote(car(0), 1 / 60); // hanging at its (scaled) rest length: airborne
    expect(ground['contacts']).toEqual([]);
  });

  it('puts a slab under the terrain, below the deepest hole, so loose bodies cannot fall through the tiles forever', () => {
    const { world } = setup();
    world.step();
    const hit = world.castRay(new R.Ray({ x: -8, y: -0.4, z: -8 }, { x: 0, y: -1, z: 0 }), 5, true);
    expect(hit).not.toBeNull();
    const top = -0.4 - hit!.timeOfImpact;
    expect(top).toBeLessThan(-0.35);
    expect(top).toBeGreaterThan(-1);
  });

  it('ignores landings without a grid and non-finite remote speeds', () => {
    const plain = setup({ ...maps['the-pit']!, terrain: undefined });
    expect(() => { plain.ground.landing(fakeCar(-20)); plain.ground.landing(fakeCar(0)); }).not.toThrow();
    const { ground } = setup();
    const n = fakeCar(NaN);
    ground.landing(n);
    (n.remotePose!.vel as number[])[1] = 0;
    ground.landing(n);
    expect(ground.grid!.height.every((h) => h === 0)).toBe(true);
    const c = fakeCar(-1e6); // clamped to -50 m/s, then lands with its wheels down
    ground.remote(c, 1 / 60);
    ground.landing(c);
    (c.remotePose!.vel as number[])[1] = 0;
    ground.landing(c);
    expect(heightAt(ground.grid!, -8, -8)).toBeLessThan(0);
  });
});
