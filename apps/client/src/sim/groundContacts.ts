import type { CarDef } from '@smashhole/shared';
import type { Pose } from '../net/interp.ts';
import { autoShift, rpmFromSpeed, torqueAt } from './drivetrain.ts';
import { rotate, type Vehicle } from './vehicle.ts';
import type { WheelContact } from './ground.ts';

// Wheel patches fed to the ground grid. CarDef wheels carry no width, so every tyre is 0.25 m wide and as long as its radius.
const WIDTH = 0.25;

/** A wheel contact that knows which wheel it came from. */
export type CarContact = WheelContact & { wheel: number };

/** (wheel surface speed - ground speed) / max(|ground speed|, 1): +1 spinning, -1 locked. */
export const slipLong = (wheelOmega: number, radius: number, forwardSpeed: number) =>
  (wheelOmega * radius - forwardSpeed) / Math.max(Math.abs(forwardSpeed), 1);

/**
 * Slip of a wheel as the share of its grip that drive (+) or brake (-, opposing travel) force is using.
 * Rapier's wheel rotation is kinematic and never shows a wheel digging in, so this is estimated from inputs only
 * (all in the snapshot), which keeps every client's copy of the ground the same. Per wheel; undriven wheels get no drive term.
 */
export function driveSlip(throttle: number, brake: number, forwardSpeed: number, def: CarDef, driven: boolean): number {
  const n = def.wheels.length, radius = def.wheels[0]!.radius;
  // Gear the box would pick: the lowest one that is not past the upshift rpm.
  let gear = 0;
  while (gear < def.gears.length - 1 && autoShift(def, gear, rpmFromSpeed(def, forwardSpeed, def.gears[gear]!, radius)) !== gear) gear++;
  const ratio = def.gears[gear]!;
  const drive = driven ? (torqueAt(def.torqueCurve, rpmFromSpeed(def, forwardSpeed, ratio, radius)) * ratio * def.finalDrive * def.efficiency) / radius / def.wheels.filter((w) => w.drive).length * throttle : 0;
  const grip = def.suspension.frictionSlip * (def.mass * 9.81) / n;
  return (drive - Math.sign(forwardSpeed) * brake * def.brakeForce) / grip;
}

/** loseWheel shrinks the rest length to 0.02 m, so a snapshot's suspension length below this means the wheel is gone. */
const LOST_BELOW = 0.04;

/**
 * A wheel must be compressed at least this much (m) to count as touching ground: Rapier is f32, so a hanging wheel
 * reports its rest length a hair short. Snapshots carry suspension as Float32 (about 3e-8 m steps), far below this.
 */
const MIN_COMPRESSION = 0.005;

/** Newtons on a wheel from its suspension length: compression x stiffness x the whole mass (Rapier scales spring force by chassis mass). Same for own and remote cars. */
export function wheelLoad(def: CarDef, i: number, suspensionLength: number): number {
  const s = { ...def.suspension, ...def.wheels[i]!.suspension };
  return Math.max(0, (s.restLength - suspensionLength) * s.stiffness * def.mass);
}

/** Whether a wheel with this suspension length is on the ground and still attached. One rule for own and remote cars. */
const touching = (def: CarDef, i: number, len: number) =>
  len >= LOST_BELOW && ({ ...def.suspension, ...def.wheels[i]!.suspension }).restLength - len >= MIN_COMPRESSION;

/** Contacts for the local car's grounded wheels. Needs the controller updated this step (call after v.step). */
export function ownContacts(v: Vehicle, def: CarDef, dt: number, out: CarContact[]): void {
  out.length = 0;
  const c = v.controller, q = v.body.rotation(), vel = v.body.linvel();
  const f = rotate(q, [0, 0, 1]);
  const yaw = Math.atan2(f[0], f[2]);
  def.wheels.forEach((w, i) => {
    const p = c.wheelContactPoint(i);
    const len = c.wheelSuspensionLength(i) ?? 0;
    if (!p || !touching(def, i, len)) return;
    const load = wheelLoad(def, i, len);
    const heading = yaw + (c.wheelSteering(i) ?? 0);
    const fwd = vel.x * Math.sin(heading) + vel.z * Math.cos(heading);
    out.push({ wheel: i, x: p.x, z: p.z, heading, width: WIDTH, length: w.radius, load, slipLong: driveSlip(v.throttleOut, v.brakeOut, fwd, def, w.drive), dt, speed: Math.abs(fwd) });
  });
}

/** Contacts for a remote car, rebuilt from its interpolated pose. */
export class RemoteContacts {
  private readonly def: CarDef;
  constructor(def: CarDef) { this.def = def; }

  sample(pose: Pose, dt: number, out: CarContact[]): void {
    out.length = 0;
    if (pose.stale) return;
    const { def } = this;
    const q = { x: pose.rot[0], y: pose.rot[1], z: pose.rot[2], w: pose.rot[3] };
    const f = rotate(q, [0, 0, 1]);
    const yaw = Math.atan2(f[0], f[2]);
    def.wheels.forEach((w, i) => {
      const susp = pose.suspension[i] ?? { ...def.suspension, ...w.suspension }.restLength;
      if (!touching(def, i, susp)) return;
      const load = wheelLoad(def, i, susp);
      // Contact point: the mount plus suspension length and tyre radius down the body's axis, as the ray-cast controller reports it.
      const m = rotate(q, [w.position[0], w.position[1] - susp - w.radius, w.position[2]]);
      const heading = yaw + (w.steer ? pose.steer : 0);
      const fwd = pose.vel[0] * Math.sin(heading) + pose.vel[2] * Math.cos(heading);
      out.push({ wheel: i, x: pose.pos[0] + m[0], z: pose.pos[2] + m[2], heading, width: WIDTH, length: w.radius, load, slipLong: driveSlip(pose.throttle, pose.brake, fwd, def, w.drive), dt, speed: Math.abs(fwd) });
    });
  }
}
