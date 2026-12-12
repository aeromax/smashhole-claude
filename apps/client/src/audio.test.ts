import { describe, expect, it } from 'vitest';
import { chargerWhine, layerWeights } from './audio.ts';

describe('chargerWhine', () => {
  const c = { level: 1, order: 10, whine: 0.8 };
  it('is silent off the throttle and at a standstill', () => {
    expect(chargerWhine(5000, 0, c).gain).toBe(0);
    expect(chargerWhine(5000, 0.1, c).gain).toBe(0);
    expect(chargerWhine(0, 1, c).gain).toBe(0);
  });
  it('pitch follows rpm times order; loudness grows with revs and level', () => {
    expect(chargerWhine(3000, 1, c).freq).toBe(500);
    expect(chargerWhine(6000, 1, c).gain).toBe(1);
    expect(chargerWhine(3000, 1, c).gain).toBeCloseTo(0.5);
    expect(chargerWhine(6000, 1, { ...c, level: 2 }).gain).toBe(2);
  });
});

describe('layerWeights', () => {
  const rpms = [1000, 2000, 4000];
  it('clamps to the end layers outside the recorded range', () => {
    expect(layerWeights(rpms, 500)).toEqual([1, 0, 0]);
    expect(layerWeights(rpms, 9000)).toEqual([0, 0, 1]);
  });
  it('crossfades at equal power between neighbours', () => {
    const [a, b, c] = layerWeights(rpms, 3000);
    expect(a).toBe(0);
    expect(b).toBeCloseTo(Math.SQRT1_2);
    expect(c).toBeCloseTo(Math.SQRT1_2);
    expect(layerWeights(rpms, 2000)).toEqual([0, 1, 0]);
  });
});
