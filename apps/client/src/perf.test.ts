import { describe, expect, it } from 'vitest';
import { FrameStats, NetStats, overBudget, type Metrics } from './perf.ts';

const ok: Metrics = { fps: 144, lowFps: 100, physicsMs: 1.5, drawCalls: 250, bodies: 120, particles: 4000, upKBs: 12, downKBs: 80 };

describe('perf budgets', () => {
  it('passes a healthy frame and names every broken budget', () => {
    expect([...overBudget(ok)]).toEqual([]);
    expect([...overBudget({ ...ok, fps: 45, drawCalls: 500, downKBs: 300, physicsMs: 5 })].sort()).toEqual(['downKBs', 'drawCalls', 'fps', 'physicsMs']);
  });
});

describe('FrameStats', () => {
  it('reports the average and the 1% low over the window', () => {
    const f = new FrameStats(10);
    for (let i = 0; i < 99; i++) f.add(1 / 100);
    f.add(1 / 20); // one 50 ms hitch in a hundred frames
    expect(f.fps).toBeCloseTo(100 / (0.99 + 0.05), 1);
    expect(f.lowFps).toBeCloseTo(20, 5);
  });
  it('forgets frames older than the window', () => {
    const f = new FrameStats(1);
    for (let i = 0; i < 100; i++) f.add(1 / 10); // 10 s of 10 fps
    for (let i = 0; i < 100; i++) f.add(1 / 100);
    expect(f.fps).toBeGreaterThan(90);
  });
});

describe('NetStats', () => {
  it('measures KB/s over its window', () => {
    const n = new NetStats();
    n.addDown(100 * 1024); n.addUp(20 * 1024);
    n.tick(performance.now() + 2000);
    expect(n.downKBs).toBeCloseTo(50, 0); expect(n.upKBs).toBeCloseTo(10, 0);
  });
  it('reads a steady 30 Hz stream as ~0 jitter and an uneven one as more', () => {
    const steady = new NetStats(), bumpy = new NetStats();
    for (let i = 0; i < 100; i++) { steady.snapshot('a', i * (1000 / 30)); bumpy.snapshot('a', i * (1000 / 30) + (i % 2 ? 25 : 0)); }
    expect(steady.jitterMs).toBeLessThan(0.5);
    expect(bumpy.jitterMs).toBeGreaterThan(10);
  });
});
