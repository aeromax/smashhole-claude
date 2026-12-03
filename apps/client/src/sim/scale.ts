import type { CarDef } from '@smashhole/shared';

/**
 * Tiny Cars: the physics car at `s` of its size. Lengths scale by s, mass by s³. Spring stiffness and damping by s² and
 * everything that makes a force (suspension, brakes, torque) by s³ (torque by s⁴: it is divided by the wheel radius),
 * so the little car sits on its springs and accelerates like the big one. The visuals are scaled separately (root scale).
 */
export function scaleCarDef(def: CarDef, s: number): CarDef {
  if (s === 1) return def;
  const s2 = s * s, s3 = s2 * s;
  const sus = (x: CarDef['suspension']): CarDef['suspension'] => ({ ...x, restLength: x.restLength * s, maxTravel: x.maxTravel * s, stiffness: x.stiffness * s2, compression: x.compression * s2, relaxation: x.relaxation * s2, maxForce: x.maxForce * s3 });
  const v = (a: readonly [number, number, number]): [number, number, number] => [a[0] * s, a[1] * s, a[2] * s];
  return {
    ...def,
    mass: def.mass * s3,
    centerOfMass: v(def.centerOfMass),
    torqueCurve: def.torqueCurve.map(([rpm, t]) => [rpm, t * s3 * s] as [number, number]),
    brakeForce: def.brakeForce * s3,
    suspension: sus(def.suspension),
    colliders: def.colliders.map((c) => (c.type === 'box' ? { ...c, halfExtents: v(c.halfExtents), offset: v(c.offset) } : { ...c, points: c.points.map((p) => p * s) })),
    wheels: def.wheels.map((w) => ({ ...w, position: v(w.position), radius: w.radius * s, suspension: w.suspension && Object.fromEntries(Object.entries(w.suspension).map(([k, x]) => [k, k === 'restLength' || k === 'maxTravel' ? x * s : k === 'stiffness' || k === 'compression' || k === 'relaxation' ? x * s2 : k === 'maxForce' ? x * s3 : x])) }) as CarDef['wheels'][number]),
  };
}
