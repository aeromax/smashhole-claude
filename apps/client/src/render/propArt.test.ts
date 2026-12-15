import { expect, test } from 'vitest';
import { propsConfig } from '@smashhole/shared';
import { makePropArt } from './propArt.ts';

test('a cone is narrower at the top than at the base', () => {
  const { geometry } = makePropArt('cone', propsConfig.types.cone!);
  geometry.computeBoundingBox();
  const { min, max } = geometry.boundingBox!, h = max.y - min.y, p = geometry.attributes.position!;
  let top = 0, base = 0;
  for (let i = 0; i < p.count; i++) {
    const x = Math.abs(p.getX(i)), y = p.getY(i);
    if (y > max.y - h * 0.1) top = Math.max(top, x);
    if (y < min.y + h * 0.1) base = Math.max(base, x);
  }
  expect(top).toBeLessThan(base * 0.5);
});
