import type { CarDef } from '@smashhole/shared';

export interface CarStats { hp: number; kg: number; toughness: number; handling: number; acceleration: number }

/** Peak horsepower from the torque curve (Nm × rpm / 7121). */
export const horsepower = (d: CarDef) => Math.max(...d.torqueCurve.map(([rpm, nm]) => (rpm * nm) / 7121));

/** Headline numbers plus 0..1 bars, each relative to the best car in this garage. */
export function carStats(defs: CarDef[]): Map<string, CarStats> {
  // Handling: more steering lock, less mass to throw around. Acceleration: power to weight.
  const raw = defs.map((d) => ({ d, hp: horsepower(d), tough: d.toughness, handle: d.maxSteerDeg / Math.sqrt(d.mass / 1000), accel: horsepower(d) / d.mass }));
  const max = (k: 'tough' | 'handle' | 'accel') => Math.max(...raw.map((r) => r[k]));
  return new Map(raw.map((r) => [r.d.id, { hp: Math.round(r.hp), kg: r.d.mass, toughness: r.tough / max('tough'), handling: r.handle / max('handle'), acceleration: r.accel / max('accel') }]));
}
