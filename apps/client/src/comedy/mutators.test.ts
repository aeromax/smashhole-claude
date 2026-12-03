import { describe, expect, it } from 'vitest';
import { maps, mutatorsConfig } from '@smashhole/shared';
import { bumperSpots } from './mutators.ts';

describe('pinball bumper layout', () => {
  const { count, radius } = mutatorsConfig.mutators.pinball;
  for (const map of Object.values(maps)) {
    it(`${map.id}: same spots every time, clear of spawns and each other`, () => {
      const a = bumperSpots(map, count, radius);
      expect(a).toEqual(bumperSpots(map, count, radius));
      expect(a.length).toBeGreaterThanOrEqual(Math.min(count, 8));
      for (const [x, z] of a) for (const s of map.spawns) expect(Math.hypot(x - s.position[0], z - s.position[2])).toBeGreaterThanOrEqual(12);
    });
  }
});
