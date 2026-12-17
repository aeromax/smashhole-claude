import { describe, expect, it } from 'vitest';
import type { ImpactEvent } from '@smashhole/shared';
import { groundConfig, maps, MapDefSchema } from '@smashhole/shared';
import { placeholderCar } from '../testCar';
import { driveSlip } from './groundContacts.ts';
import { CraterGate, craterSize, landingCrater, applyCrater, applyWheel, createGrid, decodeGround, encodeGround, gripAt, heightAt, surfaceAt, resetGrid, tileIndex, type Grid, type WheelContact } from './ground.ts';

const base = maps['the-plate']!;
const map = (over: object = {}) => MapDefSchema.parse({
  ...base, terrain: { center: [0, 0], size: [16, 16], cell: 0.25, surface: 'dirt', zones: [{ position: [-4, 0, -4], radius: 2, surface: 'mud' }] },
  blocks: [{ center: [4, 1, 4], half: [1, 1, 1], solid: true }], ramps: [], mud: [], ...over,
});
const fresh = (over?: object) => createGrid(map(over))!;
const wheel = (o: Partial<WheelContact> = {}): WheelContact => ({ x: 0, z: 0, heading: 0, width: 0.3, length: 0.6, load: 5000, slipLong: 0, dt: 1 / 60, speed: 5, ...o });
const sum = (g: Grid) => g.height.reduce((a, b) => a + b, 0);
const at = (g: Grid, x: number, z: number) => g.height[Math.round((z - g.z0) / g.cell) * (g.nx + 1) + Math.round((x - g.x0) / g.cell)]!;

describe('ground grid', () => {
  it('is null without terrain, sized and surfaced with it', () => {
    expect(createGrid(base)).toBeNull();
    const g = fresh();
    expect([g.nx, g.nz, g.tilesX, g.tilesZ]).toEqual([64, 64, 1, 1]);
    expect(surfaceAt(g, -4, -4)).toBe('mud');
    expect(surfaceAt(g, 4, 4)).toBe('concrete');
    expect(surfaceAt(g, 0, 0)).toBe('dirt');
    expect(surfaceAt(g, 100, 0)).toBe('concrete');
  });

  it('wheels never dig past max depth', () => {
    const g = fresh();
    for (let i = 0; i < 1000; i++) { applyWheel(g, wheel({ slipLong: 1 }), new Set()); applyWheel(g, wheel({ x: -4, z: -4, slipLong: 1 }), new Set()); }
    expect(Math.min(...g.height)).toBeGreaterThanOrEqual(-0.35 - 1e-6);
    expect(heightAt(g, 0, 0)).toBeGreaterThanOrEqual(-0.15 - 1e-6);
    expect(heightAt(g, 0, 0)).toBeLessThan(-0.1);
    expect(heightAt(g, -4, -4)).toBeLessThan(-0.3);
  });

  it('wheelspin sinks deeper than rolling', () => {
    const [a, b] = [fresh(), fresh()];
    applyWheel(a, wheel(), new Set()); applyWheel(b, wheel({ slipLong: 2 }), new Set());
    expect(heightAt(b, 0, 0)).toBeLessThan(heightAt(a, 0, 0));
  });

  it('conserves volume and raises edges', () => {
    const g = fresh();
    for (let i = 0; i < 20; i++) applyWheel(g, wheel({ load: 1000 }), new Set());
    expect(Math.abs(sum(g))).toBeLessThan(1e-4);
    expect(heightAt(g, 0, 0)).toBeLessThan(0);
    expect(at(g, 0.25, 0) + at(g, -0.25, 0)).toBeGreaterThan(0);
    expect(at(g, 0.25, 0)).toBeGreaterThan(0);
  });

  it('spin throws material behind', () => {
    const g = fresh();
    applyWheel(g, wheel({ load: 1000, slipLong: 2 }), new Set());
    expect(at(g, 0, -0.5)).toBeGreaterThan(0);
  });

  it('an unloaded wheel changes nothing', () => {
    const g = fresh(), dirty = new Set<number>();
    applyWheel(g, wheel({ load: 0.5, slipLong: 2 }), dirty);
    expect(sum(g)).toBe(0);
    expect(g.disturbed.every((d) => d === 0)).toBe(true);
    expect(dirty.size).toBe(0);
  });

  it('leaves concrete alone', () => {
    const g = fresh();
    applyWheel(g, wheel({ x: 4, z: 4, slipLong: 2 }), new Set());
    expect(g.height.every((h) => h === 0)).toBe(true);
    expect(g.disturbed.every((d) => d === 0)).toBe(true);
  });

  it('craters clamp to the surface and leave a rim', () => {
    const g = fresh();
    applyCrater(g, 0, 0, 2, 1, new Set());
    expect(heightAt(g, 0, 0)).toBeCloseTo(-0.15, 5);
    expect(heightAt(g, 2.4, 0)).toBeGreaterThan(0);
    expect(Math.max(...g.height)).toBeLessThanOrEqual(0.15 * groundConfig.rimMaxFactor + 1e-6);
  });

  it('caps rims', () => {
    const g = fresh();
    for (let i = 0; i < 300; i++) applyWheel(g, wheel({ slipLong: 2 }), new Set());
    expect(Math.max(...g.height)).toBeLessThanOrEqual(0.15 * groundConfig.rimMaxFactor + 1e-6);
  });

  it('a wheel on fully dug, fully churned ground marks no tile dirty', () => {
    const g = fresh();
    for (let i = 0; i < 1000; i++) applyWheel(g, wheel({ slipLong: 1 }), new Set());
    g.disturbed.fill(255);
    const dirty = new Set<number>();
    applyWheel(g, wheel({ slipLong: 1 }), dirty);
    expect(dirty.size).toBe(0);
  });

  it('marks both tiles when a contact straddles a tile edge', () => {
    const g = createGrid(map({ terrain: { center: [0, 0], size: [32, 16] } }))!;
    expect(g.tilesX).toBe(2);
    const dirty = new Set<number>();
    applyWheel(g, wheel({ x: 0, z: 0 }), dirty);
    expect([...dirty].sort()).toEqual([tileIndex(g, 0, 0), tileIndex(g, 1, 0)]);
  });

  it('round-trips through encode/decode', () => {
    const g = fresh();
    for (let i = 0; i < 40; i++) applyWheel(g, wheel({ slipLong: 1 }), new Set());
    const bytes = encodeGround(g);
    const h = fresh();
    expect(decodeGround(h, bytes)).toBe(true);
    for (let i = 0; i < g.height.length; i++) expect(Math.abs(h.height[i]! - g.height[i]!)).toBeLessThanOrEqual(0.0025 + 1e-6);
    expect(h.disturbed).toEqual(g.disturbed);
    const before = h.height.slice();
    expect(decodeGround(h, bytes.slice(0, bytes.length - 1))).toBe(false);
    expect(h.height).toEqual(before);
  });

  it('churns at a rate independent of call frequency', () => {
    const [a, b] = [fresh(), fresh()];
    applyWheel(a, wheel({ dt: 4 / 60 }), new Set());
    for (let i = 0; i < 4; i++) applyWheel(b, wheel({ dt: 1 / 60 }), new Set());
    const i = Math.round((0 - a.z0) / a.cell) * (a.nx + 1) + Math.round((0 - a.x0) / a.cell);
    expect(Math.abs(a.disturbed[i]! - b.disturbed[i]!)).toBeLessThanOrEqual(4);
    expect(a.disturbed[i]).toBeGreaterThan(0);
  });

  it('grip drops once churned', () => {
    const g = fresh();
    expect(gripAt(g, 0, 0)).toBe(0.85);
    g.disturbed.fill(groundConfig.churnedAt);
    expect(gripAt(g, 0, 0)).toBe(0.75);
    expect(gripAt(g, -4, -4)).toBe(0.5);
  });

  it('resets heights but keeps surfaces', () => {
    const g = fresh();
    applyCrater(g, 0, 0, 2, 1, new Set());
    resetGrid(g);
    expect(g.height.every((h) => h === 0)).toBe(true);
    expect(surfaceAt(g, -4, -4)).toBe('mud');
  });
});

describe('rolling, settling and spinning (sedan wheel, 60 Hz)', () => {
  const sedan = placeholderCar, dt = 1 / 60;
  const real = (o: Partial<WheelContact>) => wheel({ load: (sedan.mass * 9.81) / sedan.wheels.length, length: sedan.wheels[0]!.radius, width: 0.25, ...o });
  /** One pass along +Z through (x, z0 + 2) at a steady speed. */
  const pass = (g: Grid, speed: number, x = 0, z0 = -2) => { for (let z = z0; z <= z0 + 4; z += speed * dt) applyWheel(g, real({ x, z, speed }), new Set()); };
  const depthAfter = (passes: number, speed = 10) => { const g = fresh(); for (let k = 0; k < passes; k++) pass(g, speed); return -heightAt(g, 0, 0); };

  it('one pass on dirt packs about a centimetre, whatever the speed', () => {
    for (const speed of [3, 10, 20]) {
      expect(depthAfter(1, speed)).toBeGreaterThan(0.005);
      expect(depthAfter(1, speed)).toBeLessThan(0.02);
    }
  });

  it('repeat passes deepen a dirt rut to max depth in about 15', () => {
    expect(depthAfter(8)).toBeLessThan(0.13);
    expect(depthAfter(15)).toBeGreaterThan(0.13);
    expect(depthAfter(40)).toBeLessThanOrEqual(0.15 + 1e-6);
  });

  it('one pass in mud sinks about 3 cm', () => {
    const g = fresh();
    pass(g, 10, -4, -6);
    expect(-heightAt(g, -4, -4)).toBeGreaterThan(0.02);
    expect(-heightAt(g, -4, -4)).toBeLessThan(0.04);
  });

  it('a parked wheel on dirt settles under 2 cm in 10 s', () => {
    const g = fresh();
    for (let t = 0; t < 10; t += dt) applyWheel(g, real({ speed: 0 }), new Set());
    expect(-heightAt(g, 0, 0)).toBeGreaterThan(0);
    expect(-heightAt(g, 0, 0)).toBeLessThan(0.02);
    expect(g.disturbed.every((d) => d === 0)).toBe(true);
  });

  it('full throttle from standstill digs dirt to max depth in 2-6 s', () => {
    const slipLong = driveSlip(1, 0, 0, sedan, true);
    expect(slipLong).toBeGreaterThan(0);
    const g = fresh();
    let t = 0;
    while (-heightAt(g, 0, 0) < 0.15 - 1e-3 && t < 10) { applyWheel(g, real({ speed: 0, slipLong }), new Set()); t += dt; }
    expect(t).toBeGreaterThan(2);
    expect(t).toBeLessThan(6);
  });

  it('one pass at 10 m/s visibly wears the track', () => {
    const g = fresh();
    pass(g, 10);
    expect(g.disturbed[Math.round(-g.z0 / g.cell) * (g.nx + 1) + Math.round(-g.x0 / g.cell)]).toBeGreaterThanOrEqual(60);
  });
});

describe('crater gating', () => {
  const ev = (attackerId: string | null, carId: string) => ({ attackerId, carId, impulse: 1e5 }) as ImpactEvent;
  it('gates by attacker and unordered pair within the dedupe window', () => {
    const gate = new CraterGate();
    expect(gate.allow(ev(null, 'B'), 0)).toBe(false);
    expect(gate.allow(ev('A', 'B'), 0)).toBe(true);
    expect(gate.allow(ev('B', 'A'), 0.1)).toBe(false);
    expect(gate.allow(ev('A', 'B'), 0.4)).toBe(true);
  });
  it('detects landings and sizes craters', () => {
    expect(landingCrater(-12, 0, 4)).not.toBeNull();
    expect(landingCrater(-3, 0, 4)).toBeNull();
    expect(landingCrater(-12, 0, 0)).toBeNull();
    expect(craterSize(1e7).depth).toBe(0.25);
    expect(craterSize(1e7).radius).toBe(groundConfig.craterMaxRadius);
  });
});
