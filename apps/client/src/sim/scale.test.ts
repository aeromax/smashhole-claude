import { describe, expect, it } from 'vitest';
import {  } from '@smashhole/shared';
import { placeholderCar } from '../testCar';
import { scaleCarDef } from './scale.ts';

describe('scaleCarDef (Tiny Cars)', () => {
  const def = placeholderCar;
  it('scales lengths by s and mass by s^3, and leaves 1 alone', () => {
    expect(scaleCarDef(def, 1)).toBe(def);
    const t = scaleCarDef(def, 0.4);
    expect(t.mass).toBeCloseTo(def.mass * 0.064);
    expect(t.wheels[0]!.radius).toBeCloseTo(def.wheels[0]!.radius * 0.4);
    expect(t.wheels[0]!.position[2]).toBeCloseTo(def.wheels[0]!.position[2] * 0.4);
    expect(t.suspension.restLength).toBeCloseTo(def.suspension.restLength * 0.4);
    const c = def.colliders[0]!, tc = t.colliders[0]!;
    if (c.type === 'box' && tc.type === 'box') expect(tc.halfExtents[2]).toBeCloseTo(c.halfExtents[2] * 0.4);
    expect(def.mass).toBeGreaterThan(1000); // the original is untouched
  });
});
