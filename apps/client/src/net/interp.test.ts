import { describe, expect, it } from 'vitest';
import type { CarSnapshot } from '@smashhole/shared';
import { SnapshotBuffer } from './interp.ts';

const snap = (seq: number, time: number, x: number, vx = 10): CarSnapshot => ({
  seq, time, life: 0, pos: [x, 0, 0], rot: [0, 0, 0, 1], vel: [vx, 0, 0], angVel: [0, 0, 0],
  steer: 0, throttle: 1, brake: 0, rpm: 3000, wheelSpin: [0, 0, 0, 0], suspension: [0, 0, 0, 0],
});

describe('SnapshotBuffer', () => {
  it('plays back 100 ms behind with smooth interpolation despite 150 ms latency and jitter', () => {
    const b = new SnapshotBuffer(100, 250);
    const latency = 150;
    // Sender at 30 Hz moving 10 m/s; arrivals jitter by up to 20 ms.
    for (let i = 0; i < 30; i++) b.push(snap(i, i * 33.3, i * 0.333), i * 33.3 + latency + (i % 3) * 10);
    // At local time 1000 + latency, we should show the sender's state at ~900 ms (x ≈ 9.0).
    const p = b.sample(900 + latency + 100 + 0)!;
    expect(p.stale).toBe(false);
    expect(p.pos[0]).toBeCloseTo(9.0, 1);
    // Monotonic, evenly spaced output frame to frame.
    let prev = -Infinity;
    for (let t = 600; t < 1000; t += 16.7) {
      const x = b.sample(t + latency + 100)!.pos[0];
      expect(x).toBeGreaterThan(prev);
      if (prev > -Infinity) expect(x - prev).toBeCloseTo(0.167, 1);
      prev = x;
    }
  });

  it('extrapolates up to 250 ms when snapshots stop, then freezes', () => {
    const b = new SnapshotBuffer(100, 250);
    for (let i = 0; i < 10; i++) b.push(snap(i, i * 33.3, i * 0.333), i * 33.3 + 50);
    const lastT = 9 * 33.3;
    const p1 = b.sample(lastT + 50 + 100 + 100)!; // 100 ms past newest
    expect(p1.stale).toBe(true);
    expect(p1.pos[0]).toBeCloseTo(9 * 0.333 + 1, 1);
    const p2 = b.sample(lastT + 50 + 100 + 2000)!;
    expect(p2.pos[0]).toBeCloseTo(9 * 0.333 + 2.5, 1); // capped at 250 ms
  });

  it('drops duplicates and out-of-order snapshots', () => {
    const b = new SnapshotBuffer();
    b.push(snap(5, 100, 1), 200);
    b.push(snap(4, 80, 0), 210);
    b.push(snap(5, 100, 1), 220);
    expect(b.latest!.seq).toBe(5);
  });
});
