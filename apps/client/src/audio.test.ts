import { describe, expect, it } from 'vitest';
import { layerWeights } from './audio.ts';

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
