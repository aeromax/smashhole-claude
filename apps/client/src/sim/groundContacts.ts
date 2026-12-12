import type { CarDef } from '@smashhole/shared';
import type { Pose } from '../net/interp.ts';
import { rotate, type Vehicle } from './vehicle.ts';
import type { WheelContact } from './ground.ts';

// Wheel patches fed to the ground grid. CarDef wheels carry no width, so every tyre is 0.25 m wide and as long as its radius.
const WIDTH = 0.25;

/** (wheel surface speed - ground speed) / max(|ground speed|, 1): +1 spinning, -1 locked. */
export const slipLong = (wheelOmega: number, radius: number, forwardSpeed: number) =>
  (wheelOmega * radius - forwardSpeed) / Math.max(Math.abs(forwardSpeed), 1);

const lastRotation = new WeakMap<Vehicle, number[]>();

/** Contacts for the local car's grounded wheels. Needs the controller updated this step (call after v.step). */
export function ownContacts(v: Vehicle, def: CarDef, dt: number, out: WheelContact[]): void {
  out.length = 0;
  const c = v.controller, q = v.body.rotation(), vel = v.body.linvel();
  const f = rotate(q, [0, 0, 1]);
  const yaw = Math.atan2(f[0], f[2]);
  const prev = lastRotation.get(v) ?? [];
  lastRotation.set(v, prev);
  def.wheels.forEach((w, i) => {
    const rot = c.wheelRotation(i) ?? 0;
    const omega = prev[i] === undefined ? 0 : (rot - prev[i]!) / dt;
    prev[i] = rot;
    const p = c.wheelContactPoint(i);
    if (!c.wheelIsInContact(i) || !p || v.lostWheels.has(i)) return;
    const load = Math.max(0, c.wheelSuspensionForce(i) ?? 0);
    const heading = yaw + (c.wheelSteering(i) ?? 0);
    const fwd = vel.x * Math.sin(heading) + vel.z * Math.cos(heading);
    // Rapier's wheelRotation is kinematic (it follows ground speed), so it never shows a wheel digging in.
    // Add the share of the tyre's grip that engine force (+) or brake force opposing travel (-) is using.
    const cap = Math.max(1, (c.wheelFrictionSlip(i) ?? 0) * load);
    const use = ((c.wheelEngineForce(i) ?? 0) - Math.sign(fwd) * (c.wheelBrake(i) ?? 0)) / cap;
    out.push({ x: p.x, z: p.z, heading, width: WIDTH, length: w.radius, load, slipLong: slipLong(omega, w.radius, fwd) + use, dt });
  });
}

/** Contacts for a remote car, rebuilt from its interpolated pose. */
export class RemoteContacts {
  private spin: number[] = [];
  private readonly def: CarDef;
  constructor(def: CarDef) { this.def = def; }

  sample(pose: Pose, dt: number, out: WheelContact[]): void {
    out.length = 0;
    const { def } = this;
    const q = { x: pose.rot[0], y: pose.rot[1], z: pose.rot[2], w: pose.rot[3] };
    const f = rotate(q, [0, 0, 1]);
    const yaw = Math.atan2(f[0], f[2]);
    const share = def.mass / def.wheels.length;
    def.wheels.forEach((w, i) => {
      const s = { ...def.suspension, ...w.suspension };
      const spin = pose.wheelSpin[i] ?? 0;
      const omega = this.spin[i] === undefined || dt <= 0 ? 0 : (spin - this.spin[i]!) / dt;
      this.spin[i] = spin;
      if (pose.stale) return;
      const susp = pose.suspension[i] ?? s.restLength;
      const load = Math.max(0, (s.restLength - susp) * s.stiffness * share);
      const m = rotate(q, [w.position[0], w.position[1] - susp, w.position[2]]);
      const heading = yaw + (w.steer ? pose.steer : 0);
      const fwd = pose.vel[0] * Math.sin(heading) + pose.vel[2] * Math.cos(heading);
      out.push({ x: pose.pos[0] + m[0], z: pose.pos[2] + m[2], heading, width: WIDTH, length: w.radius, load, slipLong: slipLong(omega, w.radius, fwd), dt });
    });
  }
}
