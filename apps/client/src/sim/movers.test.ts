import { describe, expect, it } from 'vitest';
import { maps } from '@smashhole/shared';
import { moverPose } from './movers.ts';

describe('movers', () => {
  const [pendulum, press] = maps.junkyard!.movers;
  it('the pendulum swings about its pivot and keeps its chain length', () => {
    if (pendulum?.kind !== 'pendulum') throw new Error('expected a pendulum');
    for (let t = 0; t < 12; t += 0.37) {
      const p = moverPose(pendulum, t);
      expect(Math.hypot(p.x - pendulum.pivot[0], p.y - pendulum.pivot[1], p.z - pendulum.pivot[2])).toBeCloseTo(pendulum.length, 5);
      expect(p.y).toBeLessThan(pendulum.pivot[1]);
    }
    expect(moverPose(pendulum, 0).z).toBeCloseTo(pendulum.pivot[2], 5);
  });
  it('the press rises and slams back to its lowest point every period', () => {
    if (press?.kind !== 'press') throw new Error('expected a press');
    const ys = Array.from({ length: 100 }, (_, i) => moverPose(press, (i / 100) * press.periodSeconds).y);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(press.center[1] - 1e-9);
    expect(Math.max(...ys)).toBeCloseTo(press.center[1] + press.rise, 1);
    expect(moverPose(press, 0).y).toBeCloseTo(moverPose(press, press.periodSeconds).y, 6);
  });
});
