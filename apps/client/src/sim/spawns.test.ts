import { readdirSync, readFileSync, existsSync } from 'node:fs';
import * as THREE from 'three';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CarDefSchema, botsConfig, maps, physicsConfig } from '@smashhole/shared';
import { boundsFor, drive, newMind } from '../bots/brain.ts';
import { GroundRuntime } from '../groundRuntime.ts';
import { buildMapPhysics, createWorld, initRapier, type Rapier } from './world.ts';
import { Vehicle, rotate } from './vehicle.ts';

const map = maps['the-pit']!;
const carsDir = new URL('../../../../content/cars/', import.meta.url);
const defs = readdirSync(carsDir).filter((d) => existsSync(new URL(`${d}/car.json`, carsDir))).map((d) => CarDefSchema.parse(JSON.parse(readFileSync(new URL(`${d}/car.json`, carsDir), 'utf8'))));
const dt = 1 / physicsConfig.fixedHz;
let R: Rapier;
beforeAll(async () => { R = await initRapier(); });
// The ground mesh loads its dirt textures as images; node has no DOM.
beforeAll(() => {
  const el = () => ({ addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal('document', { createElement: el, createElementNS: el });
});
afterAll(() => { vi.unstubAllGlobals(); });

/** Metres a bot covers in its first 4 s, hunting a car parked on spawn 0 (spawn 4 for the one that starts there). */
function firstDrive(def: (typeof defs)[number], slot: number) {
  const spawn = map.spawns[slot]!, rival = map.spawns[slot === 0 ? 4 : 0]!.position;
  const world = createWorld(R, physicsConfig);
  const ground = new GroundRuntime(R, world, new THREE.Scene());
  ground.load(map, buildMapPhysics(R, world, map).groundBody);
  const v = new Vehicle(R, world, def, physicsConfig, spawn), mind = newMind();
  for (let i = 0; i < 4 / dt; i++) {
    const p = v.body.translation(), f = rotate(v.body.rotation(), [0, 0, 1]);
    const { input } = drive(mind, { pos: [p.x, p.z], yaw: Math.atan2(f[0], f[2]), speed: v.speed, upY: v.up[1] }, [{ id: 'x', pos: [rival[0], rival[2]], vel: [0, 0], health: 1 }], boundsFor(map, 0), dt, botsConfig, () => 0.5);
    v.step(input, dt);
    ground.own({ vehicle: v, simDef: def } as never, dt);
    world.step();
    ground.flush(i * dt);
  }
  return Math.hypot(v.position[0] - spawn.position[0], v.position[2] - spawn.position[2]);
}

describe('The Pit spawns', () => {
  // Garbage trucks spawned at (0, ±28) started with their nose over the ramp and stayed there.
  it('let every car drive away from every spawn', () => {
    const stuck = defs.flatMap((def) => map.spawns.flatMap((_, slot) => {
      const m = firstDrive(def, slot);
      return m > 3 ? [] : [`${def.id} from spawn ${slot}: ${m.toFixed(1)} m`];
    }));
    expect(stuck).toEqual([]);
  }, 60_000);
});
