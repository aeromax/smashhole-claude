import type { CarDef } from '@smashhole/shared';

/** Engine torque (Nm) at rpm, linearly interpolated over the car's torque curve, clamped at both ends. */
export function torqueAt(curve: CarDef['torqueCurve'], rpm: number): number {
  const first = curve[0]!;
  if (rpm <= first[0]) return first[1];
  for (let i = 1; i < curve.length; i++) {
    const [r1, t1] = curve[i]!;
    const [r0, t0] = curve[i - 1]!;
    if (rpm <= r1) return t0 + ((t1 - t0) * (rpm - r0)) / (r1 - r0);
  }
  return curve[curve.length - 1]![1];
}

/** Engine rpm implied by road speed (m/s) through a gear, clamped to idle..redline. */
export function rpmFromSpeed(car: CarDef, speed: number, ratio: number, radius: number): number {
  const rpm = (Math.abs(speed) / radius) * ratio * car.finalDrive * (60 / (2 * Math.PI));
  return Math.min(car.redlineRpm, Math.max(car.idleRpm, rpm));
}

/** Automatic gearbox: returns the gear index to use next. */
export function autoShift(car: CarDef, gear: number, rpm: number): number {
  if (rpm > car.shiftUpRpm && gear < car.gears.length - 1) return gear + 1;
  if (rpm < car.shiftDownRpm && gear > 0) return gear - 1;
  return gear;
}
