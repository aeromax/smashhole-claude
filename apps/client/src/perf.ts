import { graphicsConfig } from '@smashhole/shared';

export interface Metrics { fps: number; lowFps: number; physicsMs: number; drawCalls: number; bodies: number; particles: number; upKBs: number; downKBs: number }

/** Which of the spec's performance budgets are broken right now. Keys match Metrics. */
export function overBudget(m: Metrics, b = graphicsConfig.budgets): Set<keyof Metrics> {
  const bad = new Set<keyof Metrics>();
  if (m.fps < b.minFps) bad.add('fps');
  if (m.lowFps < b.minLowFps) bad.add('lowFps');
  if (m.physicsMs > b.maxPhysicsMs) bad.add('physicsMs');
  if (m.drawCalls > b.maxDrawCalls) bad.add('drawCalls');
  if (m.bodies > b.maxBodies) bad.add('bodies');
  if (m.particles > b.maxParticles) bad.add('particles');
  if (m.upKBs > b.maxUpKBs) bad.add('upKBs');
  if (m.downKBs > b.maxDownKBs) bad.add('downKBs');
  return bad;
}

/** Frame times -> average fps and the 1% low (the spec's "≥ 60 average, ≥ 50 1% low"), over a sliding window. */
export class FrameStats {
  private readonly times: number[] = [];
  private readonly windowSeconds: number;
  constructor(windowSeconds = 5) { this.windowSeconds = windowSeconds; }
  add(dt: number) {
    this.times.push(dt);
    let sum = 0;
    for (const t of this.times) sum += t;
    while (sum > this.windowSeconds && this.times.length > 1) sum -= this.times.shift()!;
  }
  get fps() { return this.times.length ? this.times.length / this.times.reduce((a, b) => a + b, 0) : 0; }
  get lowFps() {
    if (!this.times.length) return 0;
    const worst = [...this.times].sort((a, b) => b - a).slice(0, Math.max(1, Math.floor(this.times.length / 100)));
    return worst.length / worst.reduce((a, b) => a + b, 0);
  }
}

/** Network meter: bytes in and out per second over a 2 s window, plus snapshot arrival jitter. */
export class NetStats {
  private up = 0; private down = 0; private since = performance.now();
  upKBs = 0; downKBs = 0;
  /** Standard deviation of the gap between a remote car's snapshots, ms (30 Hz = 33 ms apart when the network is clean). */
  jitterMs = 0;
  private readonly last = new Map<string, number>();
  private readonly dev = new Map<string, number>();
  addUp(n: number) { this.up += n; }
  addDown(n: number) { this.down += n; }
  snapshot(id: string, now = performance.now()) {
    const prev = this.last.get(id);
    this.last.set(id, now);
    if (prev === undefined) return;
    // Mean absolute deviation from the nominal gap, smoothed (RFC 3550 style).
    const d = Math.abs(now - prev - 1000 / 30);
    this.dev.set(id, (this.dev.get(id) ?? d) * 0.9 + d * 0.1);
    this.jitterMs = Math.max(...this.dev.values());
  }
  forget(id: string) { this.last.delete(id); this.dev.delete(id); }
  tick(now = performance.now()) {
    const s = (now - this.since) / 1000;
    if (s < 2) return;
    this.upKBs = this.up / 1024 / s; this.downKBs = this.down / 1024 / s;
    this.up = this.down = 0; this.since = now;
  }
}
