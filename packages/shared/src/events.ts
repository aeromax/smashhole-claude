import type { Vec3 } from './schemas.ts';

/**
 * Sent by the victim for its own car; every client (victim included) applies it, so dents match everywhere.
 * Units: localPoint/localDir in car-local space; impulse in N·s.
 */
export interface ImpactEvent {
  carId: string;
  /** Which life of that car (increments on respawn), so stale hits never dent a fresh car. */
  life: number;
  partId: string;
  localPoint: Vec3;
  localDir: Vec3;
  magnitude: number;
  impulse: number;
  seed: number;
  attackerId: string | null;
}
