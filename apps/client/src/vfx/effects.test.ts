import { beforeAll, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { MapDefSchema, maps, physicsConfig } from '@smashhole/shared';
import { buildMapPhysics, createWorld, initRapier, type Rapier } from '../sim/world.ts';
import { Effects } from './effects.ts';
import { FireWall } from './fireWall.ts';
import { MAX_PARTICLES } from './particleBatch.ts';

let R: Rapier;
beforeAll(async () => { R = await initRapier(); });

describe('world effects', () => {
  it('aligns blast soot with elevated sloped terrain and clears it on map change', () => {
    const map = MapDefSchema.parse({
      id: 'slope', name: 'Slope', blurb: '', modes: [],
      spawns: [{ position: [0, 5, 0], yaw: 0 }],
      blocks: [{ center: [0, 3.5, 0], half: [10, 0.4, 10], rot: [0.35, 0, 0] }],
    });
    const world = createWorld(R, physicsConfig);
    const physics = buildMapPhysics(R, world, map);
    world.step();
    const scene = new THREE.Scene();
    const effects = new Effects(scene);
    effects.setMap(map, world, R);
    const at = new THREE.Vector3(0, 5, 0);
    effects.warmUp(at);
    for (let i = 0; i < 24; i++) effects.update(1 / 60);
    expect(effects.particleCount()).toBe(0);
    expect(scene.getObjectByName('Blast soot')).toBeUndefined();
    effects.explosion(at);
    const scorch = scene.getObjectByName('Blast soot')!;
    expect(scorch.position.y).toBeGreaterThan(3.7);
    expect(new THREE.Vector3(0, 0, 1).applyQuaternion(scorch.quaternion).z).toBeCloseTo(Math.sin(0.35));
    expect(effects.particleCount()).toBeGreaterThan(200);
    physics.dispose();
    effects.setMap(maps['the-pit']!, world, R);
    expect(effects.looseSurface).toBe(true);
    expect(scene.getObjectByName('Blast soot')).toBeUndefined();
    expect(effects.particleCount()).toBe(0);
    world.free();
  });

  it('keeps fire from active hazards bounded and removes it on a switch', () => {
    const map = maps['quarry-pit']!;
    const world = createWorld(R, physicsConfig);
    buildMapPhysics(R, world, map);
    world.step();
    const effects = new Effects(new THREE.Scene());
    effects.setMap(map, world, R);
    for (let i = 0; i < 120; i++) effects.update(1 / 60);
    expect(effects.particleCount()).toBeGreaterThan(100);

    const pos = new THREE.Vector3(2, 1, 2);
    for (let i = 0; i < 50; i++) effects.explosion(pos);
    expect(effects.particleCount()).toBeLessThanOrEqual(MAX_PARTICLES + 128);

    effects.setMap(maps['suburbia']!, world, R);
    expect(effects.looseAt(0,0)).toBe(false);
    expect(effects.looseAt(120,40)).toBe(false);
    expect(effects.looseAt(15,15)).toBe(true);
    effects.setMap(maps['the-plate']!, world, R);
    expect(effects.allowTracks).toBe(false);
    effects.setMap(maps['dead-mall']!, world, R);
    expect(effects.looseSurface).toBe(false);
    expect(effects.particleCount()).toBe(0);
    effects.setMap(maps['the-pit']!, world, R);
    for (let i = 0; i < 180; i++) effects.update(1 / 60);
    expect(effects.particleCount()).toBe(0);
    world.free();
  });

  it('sprays tinted dirt from a spinning wheel, and leaves tracks to the deformable ground', () => {
    const world = createWorld(R, physicsConfig);
    const effects = new Effects(new THREE.Scene());
    effects.setMap(maps['the-pit']!, world, R);
    expect(effects.allowTracks).toBe(false); // The Pit has terrain: its mesh paints the ruts
    const dirt = effects.emitter('dirt');
    dirt.tint('#4a3a28');
    dirt.rate.value = 60;
    for (let i = 0; i < 10; i++) effects.update(1 / 60);
    expect(effects.particleCount()).toBeGreaterThan(0);
    world.free();
  });

  it('keeps the shrinking boundary visible only while it can damage a car', () => {
    const scene = new THREE.Scene();
    const effects = new Effects(scene);
    const wall = new FireWall(scene, maps['the-pit']!, effects);
    const fireLine = scene.getObjectByName('Derby fire line')!;
    expect(fireLine.visible).toBe(false);
    for (let i = 0; i < 120; i++) {
      wall.update(1 / 60, 0.5);
      effects.update(1 / 60);
    }
    expect(fireLine.visible).toBe(true);
    expect(effects.particleCount()).toBeGreaterThan(400);
    expect(wall.outside(new THREE.Vector3(30, 0, 0), 0.5)).toBe(true);
    wall.update(1 / 60, 1);
    expect(fireLine.visible).toBe(false);
    for (let i = 0; i < 300; i++) effects.update(1 / 60);
    expect(effects.particleCount()).toBe(0);
  });
});
