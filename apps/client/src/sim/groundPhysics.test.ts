import { beforeAll, describe, expect, it } from 'vitest';
import { maps, MapDefSchema, physicsConfig } from '@smashhole/shared';
import { placeholderCar } from '../testCar';
import { buildMapPhysics, createWorld, initRapier, type Rapier, type RAPIER } from './world.ts';
import { applyCrater, createGrid, tileIndex } from './ground.ts';
import { GroundPhysics } from './groundPhysics.ts';
import { NO_INPUT, Vehicle } from './vehicle.ts';

let R: Rapier;
beforeAll(async () => { R = await initRapier(); });

// The Pit cleared of props, with a 32 x 32 m dirt patch: 2 x 2 tiles, seams on x = 0 and z = 0.
const pit = { ...maps['the-pit']!, terrain: undefined };
const map = MapDefSchema.parse({
  ...pit, blocks: [], ramps: [], hayBales: [], trimeshes: [], hulls: [], mud: [],
  terrain: { center: [0, 0], size: [32, 32], surface: 'dirt' },
});

function setup(carve?: (dirty: Set<number>, g: NonNullable<ReturnType<typeof createGrid>>) => void) {
  const world = createWorld(R, physicsConfig);
  const phys = buildMapPhysics(R, world, map);
  const grid = createGrid(map)!;
  carve?.(new Set(), grid);
  const ground = new GroundPhysics(R, world, phys.groundBody, grid);
  world.step();
  const hitY = (x: number, z: number) => {
    const hit = world.castRay(new R.Ray({ x, y: 5, z }, { x: 0, y: -1, z: 0 }), 20, true);
    return hit ? 5 - hit.timeOfImpact : NaN;
  };
  return { world, grid, ground, hitY };
}

const floorCuboids = (world: RAPIER.World, body: RAPIER.RigidBody) => {
  let n = 0;
  world.forEachCollider((c) => {
    if (c.parent()?.handle === body.handle && c.shape.type === R.ShapeType.Cuboid && Math.abs(c.translation().y + 0.5) < 1e-6) n++;
  });
  return n;
};

describe('ground physics', () => {
  it('heightfield matches the grid orientation', () => {
    const { hitY } = setup((d, g) => applyCrater(g, 3.1, -5.4, 1, 1, d));
    expect(Math.abs(hitY(3.1, -5.4) + 0.15)).toBeLessThan(0.02);
    expect(Math.abs(hitY(5.1, -5.4))).toBeLessThan(0.02);
    expect(Math.abs(hitY(3.1, -3.4))).toBeLessThan(0.02);
  });

  it('rebuilt tiles on both sides of a seam show the dent', () => {
    const { world, grid, ground, hitY } = setup();
    const dirty = new Set<number>();
    applyCrater(grid, 0, -5.4, 1, 1, dirty);
    expect(dirty).toEqual(new Set([tileIndex(grid, 0, 0), tileIndex(grid, 1, 0)]));
    ground.markDirty(dirty);
    expect(ground.flush(0)).toBe(2);
    world.step();
    expect(Math.abs(hitY(-0.1, -5.4) + 0.15)).toBeLessThan(0.02);
    expect(Math.abs(hitY(0.1, -5.4) + 0.15)).toBeLessThan(0.02);
  });

  it('handles a short last tile', () => {
    const world = createWorld(R, physicsConfig);
    const odd = MapDefSchema.parse({ ...map, terrain: { center: [0, 0], size: [20, 16] } }); // 80 cells: 64 + 16
    const grid = createGrid(odd)!;
    applyCrater(grid, 8, 2, 1, 1, new Set());
    new GroundPhysics(R, world, buildMapPhysics(R, world, odd).groundBody, grid);
    world.step();
    const hitY = (x: number, z: number) => 5 - world.castRay(new R.Ray({ x, y: 5, z }, { x: 0, y: -1, z: 0 }), 20, true)!.timeOfImpact;
    expect(Math.abs(hitY(8, 2) + 0.15)).toBeLessThan(0.02);
    expect(Math.abs(hitY(9.9, -2))).toBeLessThan(0.02);
  });

  it('caps rebuilds per frame and per tile', () => {
    const world = createWorld(R, physicsConfig);
    const big = MapDefSchema.parse({ ...map, terrain: { center: [0, 0], size: [48, 32] } }); // 3 x 2 tiles
    const ground = new GroundPhysics(R, world, buildMapPhysics(R, world, big).groundBody, createGrid(big)!);
    ground.markDirty([0, 1, 2, 3, 4]);
    expect([ground.flush(0), ground.flush(0.1), ground.flush(0.2)]).toEqual([2, 2, 1]);
    ground.markDirty([4]);
    expect(ground.flush(0.25)).toBe(0);
    expect(ground.flush(0.3)).toBe(1);
  });

  it('a resting car stays put while its tile rebuilds', () => {
    const { world, grid, ground } = setup();
    const v = new Vehicle(R, world, placeholderCar, physicsConfig, { position: [-8, 1, -8], yaw: 0 });
    const dt = 1 / physicsConfig.fixedHz;
    for (let i = 0; i < 120; i++) { v.step(NO_INPUT, dt); world.step(); }
    const y0 = v.position[1];
    const tile = tileIndex(grid, 0, 0);
    for (let i = 0; i < 60; i++) {
      if (i % 6 === 0) { ground.markDirty([tile]); expect(ground.flush(i * dt)).toBe(1); }
      v.step(NO_INPUT, dt); world.step();
      expect(Math.abs(v.position[1] - y0)).toBeLessThan(0.05);
    }
  });

  it('reports the tiles it rebuilt and wakes bodies resting on them', () => {
    const { world, grid, ground } = setup();
    const box = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(-8, 0.5, -8));
    world.createCollider(R.ColliderDesc.cuboid(0.5, 0.5, 0.5), box);
    for (let i = 0; i < 300 && !box.isSleeping(); i++) world.step();
    expect(box.isSleeping()).toBe(true);
    const built: number[] = [];
    ground.markDirty([tileIndex(grid, 0, 0)]);
    ground.flush(0, built);
    expect(built).toEqual([tileIndex(grid, 0, 0)]);
    world.step();
    expect(box.isSleeping()).toBe(false);
  });

  it('keeps a single floor without terrain and splits it around terrain', () => {
    const world = createWorld(R, physicsConfig);
    expect(floorCuboids(world, buildMapPhysics(R, world, pit).groundBody)).toBe(1);
    expect(floorCuboids(world, buildMapPhysics(R, world, map).groundBody)).toBe(4);
  });
});
