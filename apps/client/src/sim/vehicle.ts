import type RAPIER from '@dimforge/rapier3d-compat';
import { groundConfig, type CarDef, type PhysicsConfig, type Surface, type Vec3 } from '@smashhole/shared';
import type { Rapier } from './world.ts';
import { autoShift, rpmFromSpeed, torqueAt } from './drivetrain.ts';
import { yawQuat } from './layout.ts';

export interface DriveInput { throttle: number; brake: number; steer: number; handbrake: boolean }
export const NO_INPUT: DriveInput = { throttle: 0, brake: 0, steer: 0, handbrake: false };

type Q = { x: number; y: number; z: number; w: number };
export function rotate(q: Q, v: Vec3): Vec3 {
  const [x, y, z] = v;
  const tx = 2 * (q.y * z - q.z * y), ty = 2 * (q.z * x - q.x * z), tz = 2 * (q.x * y - q.y * x);
  return [x + q.w * tx + (q.y * tz - q.z * ty), y + q.w * ty + (q.z * tx - q.x * tz), z + q.w * tz + (q.x * ty - q.y * tx)];
}
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const vec = (v: { x: number; y: number; z: number }): Vec3 => [v.x, v.y, v.z];
const xyz = (v: Vec3) => ({ x: v[0], y: v[1], z: v[2] });

/** One player car on Rapier's ray-cast vehicle controller. Local axes: +Z forward, +Y up, +X left. */
export class Vehicle {
  readonly body: RAPIER.RigidBody;
  readonly controller: RAPIER.DynamicRayCastVehicleController;
  gear = 0;
  reversing = false;
  rpm: number;
  /** Seconds left in the current gear change (no drive while shifting). */
  shifting = 0;
  steer = 0;
  throttleOut = 0;
  /** Driver's brake input as sent in snapshots (before reverse swaps it with throttle). */
  brakeOut = 0;
  /** Engine power multiplier from damage (1 = healthy). */
  power = 1;
  /** Constant steering offset from bent wheels, radians. */
  steerBias = 0;
  /** Wrecked cars ignore input. */
  disabled = false;
  /** Mode multipliers (Sumo, Juggernaut, Infection, flag carrier). Set with setScales(). */
  massScale = 1;
  torqueScale = 1;
  speedScale = 1;
  /** Moon Gravity doubles air control; oil takes grip away (0 = ice). */
  airScale = 1;
  gripScale = 1;
  /** Per-wheel grip multiplier from the surface under each wheel (1 = full). Set by the caller. */
  wheelGrip: number[] = [1, 1, 1, 1, 1, 1];
  /** Mean depth of the wheels below their original surface, m, and that surface. Set by the caller; drives sunk drag. */
  sunkDepth = 0;
  sunkSurface: Surface = 'concrete';
  readonly lostWheels = new Set<number>();
  private stuckTime = 0;
  private cooldown = 0;
  private readonly world: RAPIER.World;
  private readonly def: CarDef;
  private readonly cfg: PhysicsConfig;
  /** Half size of all colliders together, for the inertia of a solid box that size. */
  private readonly half: [number, number, number];

  constructor(R: Rapier, world: RAPIER.World, def: CarDef, cfg: PhysicsConfig, spawn: { position: Vec3; yaw: number }) {
    this.world = world;
    this.def = def;
    this.cfg = cfg;
    this.rpm = def.idleRpm;
    this.body = world.createRigidBody(
      R.RigidBodyDesc.dynamic()
        .setTranslation(...spawn.position)
        .setRotation(yawQuat(spawn.yaw))
        .setCcdEnabled(true)
        .setCanSleep(false),
    );
    for (const c of def.colliders) {
      const desc = c.type === 'box' ? R.ColliderDesc.cuboid(...c.halfExtents).setTranslation(...c.offset) : R.ColliderDesc.convexHull(new Float32Array(c.points));
      if (!desc) throw new Error(`${def.id}: collider hull is degenerate`);
      world.createCollider(desc.setDensity(0).setFriction(0.35).setRestitution(0.1), this.body);
    }
    this.half = colliderHalfExtents(def);
    this.applyMass();

    this.controller = world.createVehicleController(this.body);
    this.controller.indexUpAxis = 1;
    this.controller.setIndexForwardAxis = 2;
    def.wheels.forEach((w, i) => {
      const s = { ...def.suspension, ...w.suspension };
      this.controller.addWheel(xyz(w.position), { x: 0, y: -1, z: 0 }, { x: -1, y: 0, z: 0 }, s.restLength, w.radius);
      this.controller.setWheelMaxSuspensionTravel(i, s.maxTravel);
      this.controller.setWheelSuspensionStiffness(i, s.stiffness);
      this.controller.setWheelSuspensionCompression(i, s.compression);
      this.controller.setWheelSuspensionRelaxation(i, s.relaxation);
      this.controller.setWheelMaxSuspensionForce(i, s.maxForce);
      this.controller.setWheelFrictionSlip(i, s.frictionSlip);
      this.controller.setWheelSideFrictionStiffness(i, s.sideFrictionStiffness);
    });
  }

  private get mass() { return this.def.mass * this.massScale; }

  private applyMass() {
    const [hx, hy, hz] = this.half;
    const m = this.mass;
    this.body.setAdditionalMassProperties(
      m, xyz(this.def.centerOfMass),
      { x: (m / 3) * (hy * hy + hz * hz), y: (m / 3) * (hx * hx + hz * hz), z: (m / 3) * (hx * hx + hy * hy) },
      { x: 0, y: 0, z: 0, w: 1 }, true,
    );
  }

  /** Heavier cars get stronger suspension and brakes so they still drive; torque decides how quick they feel. */
  setScales(mass: number, torque: number, speed: number) {
    this.torqueScale = torque;
    this.speedScale = speed;
    if (mass === this.massScale) return;
    this.massScale = mass;
    this.applyMass();
    this.def.wheels.forEach((w, i) => this.lostWheels.has(i) || this.controller.setWheelMaxSuspensionForce(i, ({ ...this.def.suspension, ...w.suspension }).maxForce * mass));
  }

  /** Signed speed along the car's forward axis, m/s. */
  get speed() { return this.controller.currentVehicleSpeed(); }
  get up(): Vec3 { return rotate(this.body.rotation(), [0, 1, 0]); }
  get wheelsOnGround() {
    let n = 0;
    for (let i = 0; i < this.def.wheels.length; i++) if (this.controller.wheelIsInContact(i)) n++;
    return n;
  }

  /** Apply driver input and assists for one fixed step. Call before world.step(). */
  step(rawInput: DriveInput, dt: number) {
    const input = this.disabled ? { ...NO_INPUT, brake: 0.3 } : rawInput;
    const { def, cfg, controller: c } = this;
    const a = cfg.assists;
    const speed = this.speed;
    const absSpeed = Math.abs(speed);
    const topSpeed = (def.topSpeedKph / 3.6) * this.speedScale;

    // Forward/reverse intent: brake at (near) standstill engages reverse; throttle switches back.
    if (!this.reversing && input.brake > 0.1 && input.throttle < 0.1 && speed < a.reverseEngageSpeed) this.reversing = true;
    else if (this.reversing && input.throttle > 0.1 && speed > -a.reverseEngageSpeed) this.reversing = false;
    const drive = this.reversing ? input.brake : input.throttle;
    const braking = this.reversing ? input.throttle : input.brake;

    // Engine and gearbox.
    const radius = def.wheels[0]!.radius;
    const ratio = this.reversing ? def.reverseRatio : def.gears[this.gear]!;
    const wheelRpm = rpmFromSpeed(def, speed, ratio, radius);
    const next = this.reversing ? this.gear : autoShift(def, this.gear, wheelRpm);
    if (next !== this.gear) { this.gear = next; this.shifting = def.shiftTime ?? 0; }
    this.shifting = Math.max(0, this.shifting - dt);
    // Clutch slip: at low speed the engine revs with the throttle instead of the wheels.
    const target = Math.max(wheelRpm, def.idleRpm + drive * (def.shiftDownRpm - def.idleRpm) * (this.gear === 0 ? 1 : 0));
    this.rpm += (target - this.rpm) * Math.min(1, dt * 12);
    this.throttleOut = drive;
    this.brakeOut = input.brake;

    const driven = def.wheels.filter((w) => w.drive).length;
    const limited = absSpeed > topSpeed * (this.reversing ? 0.25 : 1) || this.rpm >= def.redlineRpm - 1;
    const force = limited || this.shifting > 0 ? 0
      : (torqueAt(def.torqueCurve, this.rpm) * ratio * def.finalDrive * def.efficiency) / radius / driven * drive * this.power * this.torqueScale;

    // Steering eases toward the target and narrows at speed.
    const maxSteer = (def.maxSteerDeg * Math.PI) / 180 * (1 - (1 - a.highSpeedSteerFactor) * Math.min(1, absSpeed / topSpeed));
    const steerTarget = -input.steer * maxSteer + this.steerBias;
    const delta = steerTarget - this.steer;
    this.steer += Math.sign(delta) * Math.min(Math.abs(delta), a.steerSpeed * dt);

    const brakeN = (braking * def.brakeForce + (drive < 0.05 && braking < 0.05 ? a.coastBrake : 0)) * this.massScale;
    def.wheels.forEach((w, i) => {
      const s = { ...def.suspension, ...w.suspension };
      if (this.lostWheels.has(i)) return;
      c.setWheelEngineForce(i, w.drive ? (this.reversing ? -force : force) : 0);
      c.setWheelSteering(i, w.steer ? this.steer : 0);
      const rear = !w.steer;
      c.setWheelBrake(i, brakeN + (input.handbrake && rear ? a.handbrakeForce * this.massScale : 0));
      c.setWheelFrictionSlip(i, (input.handbrake && rear ? s.frictionSlip * a.handbrakeRearGrip : s.frictionSlip) * this.gripScale * (this.wheelGrip[i] ?? 1));
    });
    c.updateVehicle(dt);

    // Sunk drag: a force against travel, mass x drag x depth, fading out below 0.5 m/s so a stopped car does not jitter.
    if (this.sunkDepth > 0) {
      const vel = this.body.linvel(), sp = Math.hypot(vel.x, vel.z);
      if (sp > 1e-3) {
        const k = (this.mass * groundConfig.surfaces[this.sunkSurface].drag * this.sunkDepth * dt * Math.min(1, sp / 0.5)) / sp;
        this.body.applyImpulse({ x: -vel.x * k, y: 0, z: -vel.z * k }, true);
      }
    }

    this.applyAssists(input, dt, absSpeed);
    this.updateResetTimers(dt, absSpeed);
  }

  private applyAssists(input: DriveInput, dt: number, absSpeed: number) {
    const a = this.cfg.assists;
    const m = this.mass;
    const q = this.body.rotation();
    const grounded = this.wheelsOnGround;
    const up = this.up;
    if (grounded >= 2) {
      // Light anti-roll: torque about the forward axis that pulls the roof back toward the sky.
      const fwd = rotate(q, [0, 0, 1]);
      const fix = cross(up, [0, 1, 0]);
      const roll = dot(fix, fwd);
      this.body.applyTorqueImpulse(xyz(fwd.map((v) => v * roll * a.antiRoll * m * dt) as Vec3), true);
      // Speed-squared downforce keeps the car planted.
      this.body.applyImpulse(xyz(up.map((v) => -v * a.downforce * absSpeed * absSpeed * dt) as Vec3), true);
    } else if (grounded === 0) {
      // Air control: brake lifts the nose, steering yaws. Throttle does nothing here, so holding it
      // through a jump doesn't dive the car. airControl is an angular acceleration (rad/s²), so
      // short and long cars turn at the same rate; torque = inertia × that.
      const [hx, hy, hz] = this.half;
      const k = a.airControl * this.airScale * (m / 3);
      const t = rotate(q, [-input.brake * k * (hy * hy + hz * hz), -input.steer * k * 0.8 * (hx * hx + hz * hz), 0]);
      this.body.applyTorqueImpulse(xyz(t.map((v) => v * dt) as Vec3), true);
    }
  }

  private updateResetTimers(dt: number, absSpeed: number) {
    const r = this.cfg.reset;
    this.cooldown = Math.max(0, this.cooldown - dt);
    const stuck = absSpeed < r.stuckSpeed || this.up[1] < r.upsideDownDot;
    this.stuckTime = stuck ? this.stuckTime + dt : 0;
  }

  /** Reset is allowed once the car has been stuck or upside down for `stuckSeconds`, outside the cooldown. */
  get canReset() { return this.cooldown === 0 && this.stuckTime >= this.cfg.reset.stuckSeconds; }
  get resetCooldown() { return this.cooldown; }

  /** Respawn upright at the same spot, facing the same way. Damage (later) is kept. */
  reset(force = false): boolean {
    if (!force && !this.canReset) return false;
    const p = this.body.translation();
    const fwd = rotate(this.body.rotation(), [0, 0, 1]);
    const yaw = Math.atan2(fwd[0], fwd[2]);
    this.place([p.x, Math.max(p.y, 0) + this.cfg.reset.liftHeight, p.z], yaw);
    this.cooldown = this.cfg.reset.cooldownSeconds;
    return true;
  }

  place(position: Vec3, yaw: number) {
    this.body.setTranslation(xyz(position), true);
    this.body.setRotation(yawQuat(yaw), true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.steer = 0;
    this.stuckTime = 0;
    this.reversing = false;
    this.gear = 0;
  }

  /** A detached wheel: the ray no longer reaches the ground, so that corner drags on the chassis. */
  loseWheel(i: number) {
    this.lostWheels.add(i);
    const c = this.controller;
    c.setWheelRadius(i, 0.02);
    c.setWheelSuspensionRestLength(i, 0.02);
    c.setWheelMaxSuspensionTravel(i, 0.01);
    c.setWheelEngineForce(i, 0);
    c.setWheelBrake(i, 0);
    c.setWheelFrictionSlip(i, 0);
  }

  get position(): Vec3 { return vec(this.body.translation()); }

  dispose() { this.world.removeVehicleController(this.controller); this.world.removeRigidBody(this.body); }
}

function colliderHalfExtents(def: CarDef): [number, number, number] {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const c of def.colliders) {
    const pts = c.type === 'hull' ? c.points : [-1, 1].flatMap((s) => c.halfExtents.map((h, k) => c.offset[k]! + s * h));
    for (let i = 0; i < pts.length; i++) { const k = i % 3; lo[k] = Math.min(lo[k]!, pts[i]!); hi[k] = Math.max(hi[k]!, pts[i]!); }
  }
  return [0, 1, 2].map((k) => (hi[k]! - lo[k]!) / 2) as [number, number, number];
}
