import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { CarDefSchema, groundConfig, maps, MapDefSchema, physicsConfig } from '@smashhole/shared';
import { placeholderCar } from '../testCar';
import { buildMapPhysics, createWorld, initRapier, type Rapier } from './world.ts';
import type { CarContact } from './groundContacts.ts';
import { createGrid, gripAt } from './ground.ts';
import { GroundPhysics } from './groundPhysics.ts';
import { ownContacts, RemoteContacts, slipLong } from './groundContacts.ts';
import { NO_INPUT, rotate, Vehicle } from './vehicle.ts';
import { horsepower } from '../carStats.ts';
import type { Pose } from '../net/interp.ts';

let R: Rapier;
beforeAll(async () => { R = await initRapier(); });
const dt = 1 / physicsConfig.fixedHz;
const sedan = placeholderCar;

describe('slipLong', () => {
  it('is spin over ground speed', () => {
    expect(slipLong(20, 0.3, 0)).toBeCloseTo(6);
    expect(slipLong(10, 0.3, 3)).toBeCloseTo(0);
    expect(slipLong(0, 0.3, 10)).toBeCloseTo(-1);
  });
});

describe('RemoteContacts', () => {
  // Suspension slightly compressed: a fully extended wheel has no load and makes no contact.
  const pose = (o: Partial<Pose> = {}): Pose => ({
    pos: [0, 1, 0], rot: [0, 0, 0, 1], vel: [0, 0, 0], steer: 0, throttle: 0, brake: 0, rpm: 0,
    wheelSpin: sedan.wheels.map(() => 0), suspension: sedan.wheels.map((w) => ({ ...sedan.suspension, ...w.suspension }).restLength - 0.05), stale: false, ...o,
  });
  it('puts four contacts under the wheel mounts', () => {
    const out: never[] = [];
    new RemoteContacts(sedan).sample(pose(), dt, out);
    expect(out).toHaveLength(4);
    sedan.wheels.forEach((w, i) => { expect(out[i]).toMatchObject({ x: expect.closeTo(w.position[0], 5), z: expect.closeTo(w.position[2], 5) }); });
  });
  it('gives none for fully extended wheels, even f32-rounded ones', () => {
    const out: CarContact[] = [];
    const rest = sedan.wheels.map((w) => Math.fround({ ...sedan.suspension, ...w.suspension }.restLength));
    new RemoteContacts(sedan).sample(pose({ suspension: rest }), dt, out);
    expect(out).toHaveLength(0);
  });
  it('gives none while stale', () => {
    const out: never[] = [];
    new RemoteContacts(sedan).sample(pose({ stale: true }), dt, out);
    expect(out).toHaveLength(0);
  });
});

describe('wheelGrip', () => {
  it('slides further with less grip in the same handbrake turn', () => {
    const slide = (grip: number) => {
      const world = createWorld(R, physicsConfig);
      buildMapPhysics(R, world, { ...maps['the-pit']!, terrain: undefined });
      const v = new Vehicle(R, world, sedan, physicsConfig, { position: [-20, 1, -36], yaw: 0 });
      v.wheelGrip = [grip, grip, grip, grip];
      const run = (s: number, i = NO_INPUT) => { for (let k = 0; k < s / dt; k++) { v.step(i, dt); world.step(); } };
      run(1);
      run(3, { ...NO_INPUT, throttle: 1 });
      const p0 = v.position;
      run(1.5, { ...NO_INPUT, steer: 1, handbrake: true });
      return Math.hypot(v.position[0] - p0[0], v.position[2] - p0[2]);
    };
    expect(slide(0.5)).toBeGreaterThan(slide(1) * 1.05);
  });
});

describe('mud escape', () => {
  const carsDir = new URL('../../../../content/cars/', import.meta.url);
  const roster = readdirSync(carsDir).filter((d) => existsSync(new URL(`${d}/car.json`, carsDir))).map((d) => CarDefSchema.parse(JSON.parse(readFileSync(new URL(`${d}/car.json`, carsDir), 'utf8'))));
  const weakest = roster.reduce((a, b) => (horsepower(a) / a.mass <= horsepower(b) / b.mass ? a : b));
  it(`the weakest car (${weakest.id}) drives out of full-depth mud on throttle alone`, () => {
    const pit = maps['the-pit']!;
    const map = MapDefSchema.parse({
      ...pit, blocks: [], ramps: [], hayBales: [], trimeshes: [], hulls: [], mud: [],
      terrain: { center: [0, 0], size: [32, 32], surface: 'mud' },
    });
    const radius = 4, depth = groundConfig.surfaces.mud.maxDepth;
    const world = createWorld(R, physicsConfig);
    const phys = buildMapPhysics(R, world, map);
    const grid = createGrid(map)!;
    for (let iz = 0; iz <= grid.nz; iz++) for (let ix = 0; ix <= grid.nx; ix++) {
      const r = Math.hypot(grid.x0 + ix * grid.cell, grid.z0 + iz * grid.cell);
      grid.height[iz * (grid.nx + 1) + ix] = -depth * Math.min(1, Math.max(0, radius - r));
    }
    new GroundPhysics(R, world, phys.groundBody, grid);
    const v = new Vehicle(R, world, weakest, physicsConfig, { position: [0, 0.5, 0], yaw: 0 });
    const grip = gripAt(grid, 0, 0);
    v.wheelGrip.fill(grip);
    v.sunkDepth = depth;
    v.sunkSurface = 'mud';
    for (let k = 0; k < 6 / dt; k++) { v.step({ ...NO_INPUT, throttle: 1 }, dt); world.step(); }
    expect(Math.hypot(...v.position.filter((_, i) => i !== 1))).toBeGreaterThan(radius);
  });
});

describe('ownContacts slip sign', () => {
  const flat = () => {
    const world = createWorld(R, physicsConfig);
    buildMapPhysics(R, world, { ...maps['the-pit']!, terrain: undefined });
    const v = new Vehicle(R, world, sedan, physicsConfig, { position: [-20, 1, -36], yaw: 0 });
    const out: CarContact[] = [];
    const step = (i: Parameters<Vehicle['step']>[0]) => { v.step(i, dt); world.step(); ownContacts(v, sedan, dt, out); };
    for (let k = 0; k < 2 / dt; k++) step(NO_INPUT);
    return { v, out, step };
  };
  it('driven wheels spin up positive from standstill under full throttle', () => {
    const { out, step } = flat();
    let max = -Infinity;
    for (let k = 0; k < 10; k++) { step({ ...NO_INPUT, throttle: 1 }); max = Math.max(max, ...out.filter((_, i) => sedan.wheels[i]!.drive).map((c) => c.slipLong)); }
    expect(max).toBeGreaterThan(0);
  });
  it('braking at speed never reads as spin', () => {
    const { v, out, step } = flat();
    while (v.speed < 10) step({ ...NO_INPUT, throttle: 1 });
    for (let k = 0; k < 20; k++) { step({ ...NO_INPUT, brake: 1 }); for (const c of out) expect(c.slipLong).toBeLessThanOrEqual(0); }
  });
});

describe('own and remote contacts agree', () => {
  const settle = (lose?: number) => {
    const world = createWorld(R, physicsConfig);
    buildMapPhysics(R, world, { ...maps['the-pit']!, terrain: undefined });
    const v = new Vehicle(R, world, sedan, physicsConfig, { position: [-20, 1, -36], yaw: 0.7 });
    for (let k = 0; k < 2 / dt; k++) { v.step(NO_INPUT, dt); world.step(); }
    if (lose !== undefined) { v.loseWheel(lose); for (let k = 0; k < 20; k++) { v.step(NO_INPUT, dt); world.step(); } }
    return { world, v };
  };
  const remoteOf = (v: Vehicle): CarContact[] => {
    const q = v.body.rotation(), t = v.body.translation(), vel = v.body.linvel(), out: CarContact[] = [];
    new RemoteContacts(sedan).sample({
      pos: [t.x, t.y, t.z], rot: [q.x, q.y, q.z, q.w], vel: [vel.x, vel.y, vel.z], steer: v.steer, throttle: v.throttleOut, brake: v.brakeOut, rpm: 0,
      wheelSpin: [0, 0, 0, 0], suspension: [0, 1, 2, 3].map((i) => v.controller.wheelSuspensionLength(i) ?? 0), stale: false,
    }, dt, out);
    return out;
  };

  // One-to-one match by position, each remote contact used once.
  const sameSet = (a: CarContact[], b: CarContact[]) => {
    const left = [...b];
    for (const c of a) {
      const j = left.findIndex((r) => Math.hypot(c.x - r.x, c.z - r.z) < 0.02);
      expect(j).toBeGreaterThanOrEqual(0);
      left.splice(j, 1);
    }
    expect(left).toHaveLength(0);
  };

  it('same throttle, brake and speed give the same slipLong, load and speed', () => {
    const { world, v } = settle();
    for (let k = 0; k < 4 / dt; k++) { v.step({ ...NO_INPUT, throttle: k < 3 / dt ? 1 : 0, brake: k < 3 / dt ? 0 : 1 }, dt); world.step(); }
    const own: CarContact[] = [];
    ownContacts(v, sedan, dt, own);
    const remote = remoteOf(v);
    expect(own).toHaveLength(4);
    own.forEach((c, i) => {
      expect(Math.abs(c.slipLong - remote[i]!.slipLong)).toBeLessThan(0.05);
      expect(Math.abs(c.load - remote[i]!.load)).toBeLessThanOrEqual(remote[i]!.load * 0.01);
      expect(c.wheel).toBe(remote[i]!.wheel);
      expect(Math.abs(c.speed - remote[i]!.speed)).toBeLessThan(0.01);
    });
    expect(own.some((c) => c.load > 0)).toBe(true);
    expect(own.every((c) => c.speed > 1)).toBe(true); // still rolling after the brake second
  });

  it('a settled car carries its weight', () => {
    const { v } = settle();
    const own: CarContact[] = [];
    ownContacts(v, sedan, dt, own);
    const total = own.reduce((a, c) => a + c.load, 0);
    expect(Math.abs(total / (sedan.mass * 9.81) - 1)).toBeLessThan(0.15);
  });

  it('puts remote contacts where the own ray hits, even tilted', () => {
    const { v } = settle();
    const q = v.body.rotation(), s = Math.sin(0.03), c0 = Math.cos(0.03); // 0.06 rad about the world Z axis, applied on the left
    v.body.setRotation({ x: c0 * q.x + s * q.y, y: c0 * q.y - s * q.x, z: c0 * q.z + s * q.w, w: c0 * q.w - s * q.z }, true);
    v.step(NO_INPUT, dt);
    const own: CarContact[] = [];
    ownContacts(v, sedan, dt, own);
    const remote = remoteOf(v);
    expect(own.length).toBeGreaterThanOrEqual(3);
    expect(remote).toHaveLength(own.length);
    sameSet(own, remote);
  });

  it('an airborne car makes no contacts until it lands', () => {
    const world = createWorld(R, physicsConfig);
    buildMapPhysics(R, world, { ...maps['the-pit']!, terrain: undefined });
    const v = new Vehicle(R, world, sedan, physicsConfig, { position: [-20, 3, -36], yaw: 0 });
    const own: CarContact[] = [];
    let landed = false;
    for (let k = 0; k < 2 / dt && !landed; k++) {
      v.step(NO_INPUT, dt); world.step();
      ownContacts(v, sedan, dt, own);
      landed = own.length > 0;
      if (!landed) expect(remoteOf(v)).toHaveLength(0);
    }
    expect(landed).toBe(true);
  });

  it('a lost wheel makes no contact on either side', () => {
    const { v } = settle(1);
    const own: CarContact[] = [];
    ownContacts(v, sedan, dt, own);
    const remote = remoteOf(v);
    expect(remote).toHaveLength(own.length);
    sameSet(own, remote);
    // The lost wheel's mount is the only place neither side may emit.
    const [mx, , mz] = sedan.wheels[1]!.position, q = v.body.rotation(), t = v.body.translation();
    const m = rotate(q, [mx, 0, mz]);
    const near = (c: CarContact) => Math.hypot(c.x - (t.x + m[0]), c.z - (t.z + m[2])) < 0.3;
    expect(own.length).toBeGreaterThan(0);
    expect(own.length).toBeLessThanOrEqual(3);
    expect(own.some(near)).toBe(false);
    expect(remote.some(near)).toBe(false);
  });
});
