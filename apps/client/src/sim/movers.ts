import type { MapDef } from '@smashhole/shared';

export type Mover = MapDef['movers'][number];
const TAU = Math.PI * 2;
const frac = (x: number) => x - Math.floor(x);

/** Where a mover is at wall-clock `t` seconds: a pure function of the clock, so every client sees the same swing. */
export function moverPose(m: Mover, t: number): { x: number; y: number; z: number } {
  if (m.kind === 'pendulum') {
    const a = (m.amplitudeDeg * Math.PI / 180) * Math.sin(TAU * (t / m.periodSeconds + m.phase));
    const along = Math.sin(a) * m.length, down = Math.cos(a) * m.length;
    return m.axis === 'x' ? { x: m.pivot[0] + along, y: m.pivot[1] - down, z: m.pivot[2] } : { x: m.pivot[0], y: m.pivot[1] - down, z: m.pivot[2] + along };
  }
  // Press: eases up for 70% of the cycle, then drops (accelerating) and sits on the ground for a beat.
  const u = frac(t / m.periodSeconds + m.phase);
  const h = u < 0.7 ? 0.5 - 0.5 * Math.cos(Math.PI * (u / 0.7)) : (1 - (u - 0.7) / 0.3) ** 2;
  return { x: m.center[0], y: m.center[1] + m.rise * h, z: m.center[2] };
}
