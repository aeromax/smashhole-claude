import { describe, expect, it } from 'vitest';
import { ImpactEventSchema, decodeSnapshot, encodeSnapshot, SNAPSHOT_BYTES, type CarSnapshot } from './net.ts';

describe('snapshot codec', () => {
  it('round-trips through bytes, including a relay prefix byte', () => {
    const s: CarSnapshot = {
      seq: 123456, time: 98765432.5, life: 3, pos: [1.5, 2, -3], rot: [0, 0.7071, 0, 0.7071], vel: [10, 0, -2], angVel: [0, 1, 0],
      steer: -0.3, throttle: 1, brake: 0, rpm: 5400, wheelSpin: [1, 2, 3, 4], suspension: [0.2, 0.21, 0.22, 0.23],
    };
    const bytes = encodeSnapshot(s);
    expect(bytes.byteLength).toBe(SNAPSHOT_BYTES);
    const relayed = new Uint8Array(bytes.byteLength + 1);
    relayed[0] = 5;
    relayed.set(bytes, 1);
    const d = decodeSnapshot(relayed, 1)!;
    expect(d.seq).toBe(123456);
    expect(Math.abs(d.time - 98765432.5)).toBeLessThanOrEqual(1); // ms precision
    expect(d.pos).toEqual([1.5, 2, -3]);
    expect(d.rot[1]).toBeCloseTo(0.7071, 4);
    expect(d.rpm).toBe(5400);
    expect(d.life).toBe(3);
  });

  it('rejects wrong sizes and non-finite values', () => {
    expect(decodeSnapshot(new Uint8Array(10))).toBeNull();
    const bad = encodeSnapshot({ seq: 1, time: 0, life: 0, pos: [NaN, 0, 0], rot: [0, 0, 0, 1], vel: [0, 0, 0], angVel: [0, 0, 0], steer: 0, throttle: 0, brake: 0, rpm: 0, wheelSpin: [0, 0, 0, 0], suspension: [0, 0, 0, 0] });
    expect(decodeSnapshot(bad)).toBeNull();
  });
});

describe('impact events', () => {
  const ev = { carId: 'a', life: 0, partId: 'hood', localPoint: [0, 0.2, 4.2], localDir: [0, 0, -1], magnitude: 5, impulse: 20000, seed: 1, attackerId: null };
  it('accepts a real hit and rejects vectors that would overflow the crumple maths', () => {
    expect(ImpactEventSchema.safeParse(ev).success).toBe(true);
    expect(ImpactEventSchema.safeParse({ ...ev, localDir: [1e300, 0, 0] }).success).toBe(false);
    expect(ImpactEventSchema.safeParse({ ...ev, localDir: [0, 2, 0] }).success).toBe(false);
    expect(ImpactEventSchema.safeParse({ ...ev, localPoint: [0, 0, 1e300] }).success).toBe(false);
  });
});
