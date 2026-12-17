import { beforeAll, describe, expect, it } from 'vitest';
import { maps, physicsConfig } from '@smashhole/shared';
import { placeholderCar } from '../testCar';
import { buildMapPhysics, createWorld, initRapier, type Rapier } from './world.ts';
import { NO_INPUT, Vehicle, rotate, type DriveInput } from './vehicle.ts';
import { autoShift, torqueAt } from './drivetrain.ts';

const car = placeholderCar;
const map = { ...maps['the-pit']!, terrain: undefined }; // flat static floor: the vehicle without deformable ground
const dt = 1 / physicsConfig.fixedHz;
let R: Rapier;
beforeAll(async () => { R = await initRapier(); });

function setup(position: [number, number, number], yaw: number, def = car) {
  const world = createWorld(R, physicsConfig);
  buildMapPhysics(R, world, map);
  const v = new Vehicle(R, world, def, physicsConfig, { position, yaw });
  const run = (seconds: number, input: DriveInput = NO_INPUT, each?: () => void) => {
    for (let i = 0; i < seconds / dt; i++) { v.step(input, dt); world.step(); each?.(); }
  };
  return { world, v, run };
}
const full = (o: Partial<DriveInput> = {}): DriveInput => ({ ...NO_INPUT, throttle: 1, ...o });

describe('drivetrain', () => {
  it('interpolates and clamps the torque curve', () => {
    expect(torqueAt(car.torqueCurve, 0)).toBe(150);
    expect(torqueAt(car.torqueCurve, 1700)).toBeCloseTo(180);
    expect(torqueAt(car.torqueCurve, 99999)).toBe(170);
  });
  it('shifts up near redline and down at low rpm', () => {
    expect(autoShift(car, 0, 6500)).toBe(1);
    expect(autoShift(car, 2, 2000)).toBe(1);
    expect(autoShift(car, 4, 6900)).toBe(4);
  });
});

describe('vehicle', () => {
  it('accelerates harder with more power and loses time to slow shifts', () => {
    const speedAfter = (def: typeof car) => { const { v, run } = setup([-20, 1, -36], 0, def); run(1); run(6, full()); return v.speed; };
    const base = speedAfter(car);
    expect(speedAfter({ ...car, torqueCurve: car.torqueCurve.map(([r, t]) => [r, t * 2]) })).toBeGreaterThan(base * 1.15);
    expect(speedAfter({ ...car, shiftTime: 0.6 })).toBeLessThan(base * 0.95);
  });

  it('settles on its suspension and stays put', () => {
    const { v, run } = setup([0, 1, -30], 0);
    run(2);
    const before = v.position;
    run(1);
    expect(v.wheelsOnGround).toBe(4);
    expect(Math.hypot(...v.position.map((p, i) => p - before[i]!))).toBeLessThan(0.02);
    expect(v.up[1]).toBeGreaterThan(0.99);
  });

  it('accelerates forward along +Z, shifts gears and brakes to a stop', () => {
    const { v, run } = setup([-20, 1, -36], 0); // a lane clear of ramps and bales
    run(4, full());
    expect(v.speed).toBeGreaterThan(15); // > 54 km/h in 4 s
    expect(v.position[2]).toBeGreaterThan(-36 + 20);
    expect(v.gear).toBeGreaterThan(0);
    let minSpeed = Infinity;
    run(3, { ...NO_INPUT, brake: 1 }, () => { minSpeed = Math.min(minSpeed, Math.abs(v.speed)); });
    expect(minSpeed).toBeLessThan(0.5); // stops, then (still holding brake) starts reversing
    expect(v.reversing).toBe(true);
  });

  it('steers right when steer is positive', () => {
    const { v, run } = setup([-20, 1, -36], 0);
    run(1.5, full());
    run(1, full({ steer: 1 }));
    expect(v.position[0]).toBeLessThan(-20.5); // +X is the car's left, so right turns go to -X
  });

  it('reverses when braking from a standstill', () => {
    const { v, run } = setup([0, 1, -30], 0);
    run(2, { ...NO_INPUT, brake: 1 });
    expect(v.speed).toBeLessThan(-2);
    expect(v.reversing).toBe(true);
  });

  it('survives a ramp jump and lands on its wheels', () => {
    // Line up with the west ramp, which launches toward +X.
    const { v, run } = setup([-42, 1, 0], Math.PI / 2);
    let maxY = 0, maxSpin = 0, airborne = 0;
    run(6, full(), () => {
      const p = v.position, w = v.body.angvel();
      expect(p.every(Number.isFinite)).toBe(true);
      maxY = Math.max(maxY, p[1]);
      maxSpin = Math.max(maxSpin, Math.hypot(w.x, w.y, w.z));
      if (v.wheelsOnGround === 0) airborne += dt;
    });
    run(2, { ...NO_INPUT, brake: 1 });
    expect(maxY).toBeGreaterThan(2.5);
    expect(airborne).toBeGreaterThan(0.3);
    expect(maxSpin).toBeLessThan(8);
    expect(v.up[1]).toBeGreaterThan(0.9);
    expect(v.wheelsOnGround).toBe(4);
  });

  it('a short car held at full throttle off a ramp does not nose-dive', () => {
    const k = 0.72; // Mini-length wheelbase and body
    const mini = { ...car, mass: 1200,
      wheels: car.wheels.map((w) => ({ ...w, position: [w.position[0], w.position[1], w.position[2] * k] as [number, number, number] })),
      colliders: car.colliders.map((c) => c.type === 'box'
        ? { ...c, halfExtents: [c.halfExtents[0], c.halfExtents[1], c.halfExtents[2] * k] as [number, number, number], offset: [c.offset[0], c.offset[1], c.offset[2] * k] as [number, number, number] }
        : { ...c, points: c.points.map((p, i) => (i % 3 === 2 ? p * k : p)) }) };
    const { v, run } = setup([-42, 1, 0], Math.PI / 2, mini);
    let minPitch = 0;
    run(6, full(), () => { if (v.wheelsOnGround === 0) minPitch = Math.min(minPitch, rotate(v.body.rotation(), [0, 0, 1])[1]); });
    expect(minPitch).toBeGreaterThan(-0.5); // nose never more than 30° down
    expect(v.up[1]).toBeGreaterThan(0.9);
  });

  it('flips back upright with R after being stuck upside down, then enforces the cooldown', () => {
    const { v, run } = setup([0, 1, -30], 0);
    const flipped = rotate({ x: 0, y: 0, z: 1, w: 0 }, [0, 1, 0]);
    expect(flipped[1]).toBeCloseTo(-1);
    v.body.setRotation({ x: 0, y: 0, z: 1, w: 0 }, true);
    run(1);
    expect(v.up[1]).toBeLessThan(0);
    expect(v.reset()).toBe(false); // not stuck long enough yet
    run(1.2);
    expect(v.canReset).toBe(true);
    expect(v.reset()).toBe(true);
    run(1.5);
    expect(v.up[1]).toBeGreaterThan(0.95);
    expect(v.wheelsOnGround).toBe(4);
    run(2.5);
    expect(v.reset()).toBe(false); // 5 s cooldown
  });

  it('sunk drag slows a car in mud', () => {
    const speedAfter = (sunk: number) => { const { v, run } = setup([-20, 1, -36], 0); v.sunkDepth = sunk; v.sunkSurface = 'mud'; run(1); run(3, full()); return v.speed; };
    expect(speedAfter(0.35)).toBeLessThan(speedAfter(0) * 0.9);
  });
});
