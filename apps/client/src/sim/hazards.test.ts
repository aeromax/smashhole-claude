import { expect, test } from 'vitest';
import { MapDefSchema } from '@smashhole/shared';
import { hazardAt } from './layout.ts';

const { hazards } = MapDefSchema.parse({
  id: 't', name: 't', blurb: '', modes: [], spawns: [{ position: [0, 1, 0], yaw: 0 }],
  hazards: [
    // 10 x 2 x 2 box along X, turned 90 degrees: it now runs along Z.
    { center: [0, 0, 0], half: [5, 1, 1], rot: [0, Math.PI / 2, 0], damage: 10 },
    { center: [0, 0, 4], half: [1, 1, 1], damage: 50 },
    { center: [0, 0, -4], half: [1, 1, 1], kill: true, cause: 'fire' },
  ],
});

test('hazardAt respects rotation and picks the worst overlap', () => {
  expect(hazardAt(hazards, [3, 0, 0])).toBeUndefined(); // rotated: no longer reaches x = 3
  expect(hazardAt(hazards, [0, 0, 2])?.damage).toBe(10);
  expect(hazardAt(hazards, [0, 0, 4])?.damage).toBe(50); // both boxes: more damage wins
  expect(hazardAt(hazards, [0, 0, -4])).toMatchObject({ kill: true, cause: 'fire' }); // kill beats damage
  expect(hazardAt(hazards, [0, 3, 0])).toBeUndefined();
});
