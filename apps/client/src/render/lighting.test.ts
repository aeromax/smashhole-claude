import { describe, expect, it } from 'vitest';
import { lightProfile } from './lighting.ts';

describe('lightProfile', () => {
  it('lets you see the far end of Quarry Pit\'s 250 m straight', () => {
    const q = lightProfile('quarry-pit');
    expect(q.far).toBeGreaterThanOrEqual(450);
    expect(q.far).toBeLessThanOrEqual(600); // the camera's far plane (content/config/camera.json)
    expect(q.near).toBeGreaterThanOrEqual(25);
  });
  it('leaves other maps alone', () => {
    expect(lightProfile('dead-mall').far).toBe(145);
  });
});
