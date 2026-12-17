import { describe, expect, it } from 'vitest';
import {  } from '@smashhole/shared';
import { placeholderCar } from './testCar';
import { carStats } from './carStats.ts';

describe('carStats', () => {
  it('gives peak horsepower, mass, and bars scaled to the best car', () => {
    const base = placeholderCar;
    const tank = { ...base, id: 'tank', mass: base.mass * 4, toughness: base.toughness * 3 };
    const s = carStats([base, tank]);
    expect(s.get(base.id)!.hp).toBeGreaterThan(50);
    expect(s.get('tank')!.kg).toBe(base.mass * 4);
    expect(s.get('tank')!.toughness).toBe(1);
    expect(s.get(base.id)!.toughness).toBeCloseTo(1 / 3);
    expect(s.get(base.id)!.acceleration).toBe(1);
    expect(s.get(base.id)!.handling).toBe(1);
    expect(s.get('tank')!.handling).toBeCloseTo(0.5);
  });
});
