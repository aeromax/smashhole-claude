import { describe, expect, it } from 'vitest';
import { botsConfig as cfg } from '@smashhole/shared';
import { bearing, drive, nearEdge, newMind, pickTarget, steerToward, wrapAngle, type Rival, type Self } from './brain.ts';

const self = (o: Partial<Self> = {}): Self => ({ pos: [0, 0], yaw: 0, speed: 10, upY: 1, ...o });
const rival = (id: string, x: number, z: number, health = 1): Rival => ({ id, pos: [x, z], vel: [0, 0], health });
const pit = { rx: 60, rz: 45 };

describe('bot steering', () => {
  it('wraps angles into -π..π', () => {
    expect(wrapAngle(3 * Math.PI)).toBeCloseTo(Math.PI);
    expect(wrapAngle(-Math.PI / 2 - 2 * Math.PI)).toBeCloseTo(-Math.PI / 2);
  });
  it('steers left (negative input, yaw going up) toward a point on +x when facing +z', () => {
    expect(bearing(self(), [10, 10])).toBeCloseTo(Math.PI / 4);
    expect(steerToward(self(), [10, 10], cfg.steerGain)).toBeLessThan(0);
    expect(steerToward(self(), [-10, 10], cfg.steerGain)).toBeGreaterThan(0);
    expect(steerToward(self(), [0, 10], cfg.steerGain)).toBeCloseTo(0);
  });
  it('sees the edge coming only when heading for it', () => {
    expect(nearEdge(self({ pos: [0, 40], yaw: 0 }), pit, cfg)).toBe(true);
    expect(nearEdge(self({ pos: [0, 40], yaw: Math.PI }), pit, cfg)).toBe(false);
    expect(nearEdge(self(), pit, cfg)).toBe(false);
  });
});

describe('bot targeting', () => {
  it('goes for the nearest car', () => {
    expect(pickTarget([0, 0], [rival('far', 40, 0), rival('near', 10, 0)], null, cfg)).toBe('near');
  });
  it('prefers a wrecked-looking car a bit further away', () => {
    expect(pickTarget([0, 0], [rival('healthy', 10, 0, 1), rival('weak', 18, 0, 0.1)], null, cfg)).toBe('weak');
  });
  it('sticks with its target unless another is clearly better', () => {
    const rivals = [rival('a', 12, 0), rival('b', 10, 0)];
    expect(pickTarget([0, 0], rivals, 'a', cfg)).toBe('a');
    expect(pickTarget([0, 0], [rival('a', 60, 0), rival('b', 5, 0)], 'a', cfg)).toBe('b');
  });
  it('has no target when nobody is left', () => {
    expect(pickTarget([0, 0], [], 'gone', cfg)).toBeNull();
  });
});

describe('bot driving', () => {
  it('drives at its target', () => {
    const d = drive(newMind(), self(), [rival('x', 0, 20)], pit, 0.016, cfg);
    expect(d.input.throttle).toBeGreaterThan(0);
    expect(Math.abs(d.input.steer)).toBeLessThanOrEqual(cfg.wobble + 1e-9);
  });
  it('cruises when there is nobody to ram', () => {
    expect(drive(newMind(), self(), [], pit, 0.016, cfg).input.throttle).toBeGreaterThan(0);
  });
  it('asks for the flip-back when on its roof', () => {
    expect(drive(newMind(), self({ upY: -0.9 }), [rival('x', 0, 20)], pit, 0.016, cfg).reset).toBe(true);
  });
  it('backs out after being stuck', () => {
    const mind = newMind();
    let d = drive(mind, self({ speed: 0 }), [rival('x', 0, 20)], pit, 0.1, cfg);
    for (let t = 0; t < cfg.stuckSeconds + 0.2; t += 0.1) d = drive(mind, self({ speed: 0 }), [rival('x', 0, 20)], pit, 0.1, cfg);
    expect(d.input.brake).toBe(1);
    expect(d.input.throttle).toBe(0);
    // ...and drives forward again once the manoeuvre is over.
    for (let t = 0; t < cfg.reverseSeconds + 0.2; t += 0.1) d = drive(mind, self({ speed: -3 }), [rival('x', 0, 20)], pit, 0.1, cfg);
    expect(d.input.throttle).toBeGreaterThan(0);
  });
  it('asks for a reset when wedged, even while its reverse attempts wiggle it about', () => {
    const mind = newMind();
    const step = (pos: [number, number]) => drive(mind, self({ pos, speed: 0.5 }), [rival('x', 0, 20)], pit, 0.1, cfg);
    let d = step([30, 0]);
    for (let t = 0; t < cfg.unstickSeconds + 0.2; t += 0.1) d = step([30, t % 1]);
    expect(d.reset).toBe(true);
    // Once it gets going again, it drives.
    expect(step([30, cfg.unstickRadius + 1]).reset).toBe(false);
  });
  it('turns back for the middle at the edge, even with a target beyond it', () => {
    const d = drive(newMind(), self({ pos: [55, 0], yaw: Math.PI / 2, speed: 15 }), [rival('x', 70, 0)], pit, 0.016, cfg, () => 0.5);
    expect(Math.abs(d.input.steer)).toBeGreaterThan(0.5);
  });
});
