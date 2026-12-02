import { describe, expect, it } from 'vitest';
import { bodyWrecked, damagePart, deform, enginePower, engineVisual, type DeformableMesh, type PartState } from './index.ts';

function grid(n = 30): DeformableMesh {
  const pts: number[] = [];
  for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) pts.push(-1 + (2 * i) / n, 0.3 * Math.sin(i + j), -1 + (2 * j) / n);
  const positions = new Float32Array(pts);
  return { positions, rest: positions.slice(), maxCrush: 0.25 };
}
const opt = { baseRadius: 0.5, depthPerMagnitude: 0.12, noise: 0.35 };

describe('deform', () => {
  it('produces identical vertex output for identical inputs', () => {
    const a = grid(), b = grid();
    const hits = [[[0.2, 0, 0.9], [0, 0, -1], 2.5, 1234], [[-0.4, 0.1, 0.5], [0.6, 0, -0.8], 1.2, 99]] as const;
    for (const [p, d, m, s] of hits) { deform(a, p, d, m, s, opt); deform(b, p, d, m, s, opt); }
    expect(new Uint8Array(a.positions.buffer)).toEqual(new Uint8Array(b.positions.buffer));
    expect(a.positions).not.toEqual(a.rest);
  });

  it('changes with the seed, only moves vertices inside the radius, and respects maxCrush', () => {
    const a = grid(), b = grid();
    deform(a, [0, 0, 1], [0, 0, -1], 50, 1, opt);
    deform(b, [0, 0, 1], [0, 0, -1], 50, 2, opt);
    expect(a.positions).not.toEqual(b.positions);
    const r = opt.baseRadius * Math.sqrt(50);
    for (let i = 0; i < a.positions.length; i += 3) {
      const moved = Math.hypot(a.positions[i]! - a.rest[i]!, a.positions[i + 1]! - a.rest[i + 1]!, a.positions[i + 2]! - a.rest[i + 2]!);
      expect(moved).toBeLessThanOrEqual(0.25 + 1e-6);
      const dist = Math.hypot(a.rest[i]!, a.rest[i + 1]!, a.rest[i + 2]! - 1);
      if (dist >= r) expect(moved).toBe(0);
    }
  });

  it('runs well under 2 ms on a 30k-triangle mesh', () => {
    const m = grid(122); // ~15k verts ≈ 30k tris
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) deform(m, [0, 0, 1], [0, 0, -1], 3, i, opt);
    expect((performance.now() - t0) / 20).toBeLessThan(2);
  });
});

describe('parts', () => {
  const part = (type: PartState['type'], hp: number): PartState => ({ id: type, type, health: hp, maxHealth: hp, gone: false });

  it('detaches hood at 0 and stops taking damage', () => {
    const hood = part('hood', 60);
    expect(damagePart(hood, 30)).toEqual([]);
    expect(damagePart(hood, 40)).toEqual([{ kind: 'detach', part: 'hood' }]);
    expect(damagePart(hood, 10)).toEqual([]);
  });

  it('cracks glass at 50% then shatters', () => {
    const g = part('glass', 20);
    expect(damagePart(g, 11)).toEqual([{ kind: 'crack', part: 'glass' }]);
    expect(damagePart(g, 20)).toEqual([{ kind: 'shatter', part: 'glass' }]);
  });

  it('scales engine power and visuals by health', () => {
    const t = { powerLossBelow: 70, smokeBelow: 50, blackSmokeBelow: 25, fireBelow: 20 };
    expect(enginePower(80, 100, t)).toBe(1);
    expect(enginePower(35, 100, t)).toBeCloseTo(0.5);
    expect(engineVisual(45, 100, t)).toBe('smoke');
    expect(engineVisual(22, 100, t)).toBe('blackSmoke');
    expect(engineVisual(10, 100, t)).toBe('fire');
    const e = part('engine', 100);
    expect(damagePart(e, 150)).toEqual([{ kind: 'engineDead' }]);
  });

  it('wrecks when average body health drops below the threshold', () => {
    const body = ['a', 'b'].map((id) => ({ ...part('body', 100), id }));
    body[0]!.health = 10; body[1]!.health = 25;
    expect(bodyWrecked(body, 0.15)).toBe(false);
    body[1]!.health = 15;
    expect(bodyWrecked(body, 0.15)).toBe(true);
  });
});

describe('seams', () => {
  it('moves coincident vertices identically so box edges never tear', () => {
    const positions = new Float32Array([0.1, 0.2, 0.9, 0.1, 0.2, 0.9, 0.3, 0.1, 0.95, 0.3, 0.1, 0.95]);
    const m = { positions, rest: positions.slice(), maxCrush: 0.3 };
    deform(m, [0.2, 0.15, 1], [0, 0, -1], 3, 7, opt);
    expect(positions.slice(0, 3)).toEqual(positions.slice(3, 6));
    expect(positions.slice(6, 9)).toEqual(positions.slice(9, 12));
  });
});
