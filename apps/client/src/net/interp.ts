import { netConfig, type CarSnapshot } from '@smashhole/shared';

export interface Pose {
  pos: [number, number, number];
  rot: [number, number, number, number];
  vel: [number, number, number];
  steer: number; throttle: number; brake: number; rpm: number;
  wheelSpin: number[]; suspension: number[];
  /** true while extrapolating past the newest snapshot */
  stale: boolean;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function slerp(a: Pose['rot'], b: Pose['rot'], t: number): Pose['rot'] {
  let [bx, by, bz, bw] = b;
  let cos = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (cos < 0) { cos = -cos; bx = -bx; by = -by; bz = -bz; bw = -bw; }
  if (cos > 0.9995) {
    const r: Pose['rot'] = [lerp(a[0], bx, t), lerp(a[1], by, t), lerp(a[2], bz, t), lerp(a[3], bw, t)];
    const n = Math.hypot(...r);
    return r.map((v) => v / n) as Pose['rot'];
  }
  const th = Math.acos(cos), s = Math.sin(th);
  const wa = Math.sin((1 - t) * th) / s, wb = Math.sin(t * th) / s;
  return [a[0] * wa + bx * wb, a[1] * wa + by * wb, a[2] * wa + bz * wb, a[3] * wa + bw * wb];
}

/**
 * Remote car playback: render `interpDelayMs` behind the sender's clock, interpolating between snapshots;
 * extrapolate with velocity for up to `maxExtrapolateMs` when snapshots are late, then freeze.
 * Clock offset = the smallest (receive time - send time) seen, creeping up slowly so drift can't stall it.
 */
export class SnapshotBuffer {
  private buf: CarSnapshot[] = [];
  private offset: number | undefined;
  private readonly delay: number;
  private readonly maxExtrap: number;
  constructor(delay = netConfig.interpDelayMs, maxExtrap = netConfig.maxExtrapolateMs) { this.delay = delay; this.maxExtrap = maxExtrap; }

  get latest() { return this.buf[this.buf.length - 1]; }

  push(s: CarSnapshot, receivedAt: number) {
    const last = this.latest;
    if (last && s.seq <= last.seq) return; // out of order / duplicate
    const sample = receivedAt - s.time;
    this.offset = this.offset === undefined ? sample : Math.min(this.offset + 0.5, sample);
    this.buf.push(s);
    if (this.buf.length > 60) this.buf.shift();
  }

  sample(now: number): Pose | null {
    const b = this.buf;
    if (!b.length || this.offset === undefined) return null;
    const t = now - this.offset - this.delay;
    let i = b.length - 1;
    while (i > 0 && b[i - 1]!.time > t) i--;
    const next = b[i]!, prev = b[i - 1];
    if (prev && t >= prev.time && t <= next.time) {
      const k = (t - prev.time) / Math.max(1e-3, next.time - prev.time);
      return {
        pos: [lerp(prev.pos[0], next.pos[0], k), lerp(prev.pos[1], next.pos[1], k), lerp(prev.pos[2], next.pos[2], k)],
        rot: slerp(prev.rot, next.rot, k),
        vel: next.vel, steer: lerp(prev.steer, next.steer, k), throttle: next.throttle, brake: lerp(prev.brake, next.brake, k), rpm: lerp(prev.rpm, next.rpm, k),
        wheelSpin: next.wheelSpin.map((w, j) => lerp(prev.wheelSpin[j]!, w, k)), suspension: next.suspension.map((w, j) => lerp(prev.suspension[j]!, w, k)),
        stale: false,
      };
    }
    if (t < next.time) return { ...next, stale: false }; // before the first snapshot
    // Late: extrapolate along velocity, then freeze.
    const ahead = Math.min(t - next.time, this.maxExtrap) / 1000;
    return {
      ...next,
      pos: [next.pos[0] + next.vel[0] * ahead, next.pos[1] + next.vel[1] * ahead, next.pos[2] + next.vel[2] * ahead],
      stale: true,
    };
  }
}
