import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { groundConfig, maps, MapDefSchema, physicsConfig } from '@smashhole/shared';
import { buildMapPhysics, createWorld, initRapier, type Rapier } from './sim/world.ts';
import { applyCrater, createGrid, heightAt } from './sim/ground.ts';
import type { CarContact } from './sim/groundContacts.ts';
import { carve, GroundRuntime, type GroundFeel } from './groundRuntime.ts';

let R: Rapier;
beforeAll(async () => { R = await initRapier(); });

// 32 x 32 m of dirt with a mud zone centred on (8, 8).
const map = MapDefSchema.parse({
  ...maps['the-pit']!, blocks: [], ramps: [], hayBales: [], trimeshes: [], hulls: [], mud: [],
  terrain: { center: [0, 0], size: [32, 32], surface: 'dirt', zones: [{ position: [8, 0, 8], radius: 3, surface: 'mud' }] },
});
const at = (wheel: number, x: number, z: number, slipLong = 0.5): CarContact => ({ wheel, x, z, heading: 0, width: 0.25, length: 0.35, load: 4000, slipLong, dt: 1 / 60 });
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
});
