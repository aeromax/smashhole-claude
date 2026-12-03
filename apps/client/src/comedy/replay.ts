export type V3 = [number, number, number];
export type Q4 = [number, number, number, number];
export interface Pose { p: V3; q: Q4 }
export interface Frame { t: number; cars: Map<string, Pose> }
export interface WreckInfo { seq: number; victim: string; attacker: string | null; impulse: number }
export interface Clip extends WreckInfo { impactAt: number; frames: Frame[] }

/** The last few seconds of every car's pose, at a low fixed rate. A wreck cuts a clip out of it. */
export class ReplayBuffer {
  private frames: Frame[] = [];
  private readonly seconds: number;
  private readonly hz: number;
  constructor(seconds: number, hz: number) { this.seconds = seconds; this.hz = hz; }

  push(t: number, cars: Map<string, Pose>) {
    const last = this.frames.at(-1);
    if (last && t - last.t < 0.9 / this.hz) return;
    this.frames.push({ t, cars });
    while (this.frames.length && this.frames[0]!.t < t - this.seconds) this.frames.shift();
  }
  window(from: number, to: number) { return this.frames.filter((f) => f.t >= from && f.t <= to); }
  clear() { this.frames = []; }
}

export function clipFrom(buf: ReplayBuffer, info: WreckInfo, impactAt: number, before: number, after: number): Clip {
  return { ...info, impactAt, frames: buf.window(impactAt - before, impactAt + after) };
}

/** Poses at time t, blended between the two nearest frames (clamped to the clip's ends). */
export function sampleClip(clip: Clip, t: number): Map<string, Pose> | null {
  const fs = clip.frames;
  if (!fs.length) return null;
  if (t <= fs[0]!.t) return fs[0]!.cars;
  if (t >= fs.at(-1)!.t) return fs.at(-1)!.cars;
  let i = 1;
  while (fs[i]!.t < t) i++;
  const a = fs[i - 1]!, b = fs[i]!, k = (t - a.t) / (b.t - a.t);
  const out = new Map<string, Pose>();
  for (const [id, pa] of a.cars) {
    const pb = b.cars.get(id);
    if (!pb) { out.set(id, pa); continue; }
    const dot = pa.q[0] * pb.q[0] + pa.q[1] * pb.q[1] + pa.q[2] * pb.q[2] + pa.q[3] * pb.q[3], s = dot < 0 ? -1 : 1;
    const q = pa.q.map((v, j) => v + (pb.q[j]! * s - v) * k) as Q4, n = Math.hypot(...q) || 1;
    out.set(id, { p: pa.p.map((v, j) => v + (pb.p[j]! - v) * k) as V3, q: q.map((v) => v / n) as Q4 });
  }
  return out;
}
