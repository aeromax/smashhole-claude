import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import { damageConfig as D, groundConfig, physicsConfig, type CarDef, type ImpactEvent, type Surface, type Vec3 } from '@smashhole/shared';
import { bodyWrecked, damagePart, deform, enginePower, engineVisual, type DamageEvent, type PartState } from '@smashhole/damage';
import { Vehicle } from './sim/vehicle.ts';
import { scaleCarDef } from './sim/scale.ts';
import { surfaceAt, type Grid } from './sim/ground.ts';
import type { Rapier } from './sim/world.ts';
import { buildCarView, crackGlass, type CarView, type PartView } from './render/carView.ts';
import type { Effects, Emitter } from './vfx/effects.ts';
import type { GameAudio } from './audio.ts';
import type { Debris } from './debris.ts';
import { spawnRagdoll, type Ragdoll } from './ragdoll.ts';
import type { Pose } from './net/interp.ts';
import type { CarAsset } from './carAsset.ts';

export interface GameCtx { R: Rapier; world: RAPIER.World; scene: THREE.Scene; effects: Effects; audio: GameAudio; debris: Debris }

const v3 = (a: Vec3) => new THREE.Vector3(a[0], a[1], a[2]);
const tmp = new THREE.Vector3();
const wheelAt = new THREE.Vector3();

const SPRAY_SLIP = 0.3;
const BURNOUT_SMOKE = 12;
/** Dirt spray particles/sec: none on concrete or below the slip threshold, then rising with |slip|. */
export function sprayRate(slip: number, surface: Surface): number {
  const s = Math.abs(slip);
  return surface === 'concrete' || s < SPRAY_SLIP ? 0 : 20 * Math.min(s, 3);
}

/** A player car: Rapier vehicle + part-based view + damage state + its effects. */
export class Car {
  readonly vehicle: Vehicle;
  readonly view: CarView;
  readonly id: string;
  readonly states = new Map<string, PartState>();
  readonly def: CarDef;
  /** `def` at `scale`: what the physics car (and so the ground under it) actually runs on. */
  readonly simDef: CarDef;
  readonly life: number;
  readonly remote: boolean;
  /** Length relative to a 4.6 m car, for the camera. */
  readonly size: number;
  /** Tiny Cars: physics at this fraction of the model; the view is scaled to match, damage stays in model units. */
  readonly scale: number;
  /** Remote cars: latest interpolated pose, drives wheels and the kinematic body. */
  remotePose?: Pose;
  wreckCause: 'crash' | 'fire' | 'engine' | 'fall' | 'bomb' | null = null;
  /** Last remote player that hit this (local) car, for attackerId. */
  lastAttacker: string | null = null;
  fuse: number | null = null;
  wrecked = false;
  wreckAge = 0;
  driverIn = true;
  ragdoll?: Ragdoll;
  private ragdollAge = 0;
  private readonly ctx: GameCtx;
  private readonly bounds = new Map<string, THREE.Box3>();
  private readonly prev = { p: new THREE.Vector3(), q: new THREE.Quaternion() };
  private readonly curr = { p: new THREE.Vector3(), q: new THREE.Quaternion() };
  private beepIn = 0;
  private time = 0;
  private readonly drivenIdx: number[];
  private sideSmoke = 0;
  private readonly burnout: number[];
  private readonly fx: { smoke: Emitter; black: Emitter; fire: Emitter; tires: Emitter[]; dirt: Emitter[]; light: THREE.PointLight };

  constructor(ctx: GameCtx, def: CarDef, spawn: { position: Vec3; yaw: number }, opts: { id?: string; life?: number; remote?: boolean; color?: string; asset?: CarAsset; scale?: number; restitution?: number } = {}) {
    this.scale = opts.scale ?? 1;
    this.ctx = ctx;
    this.def = def;
    this.id = opts.id ?? 'local';
    this.life = opts.life ?? 0;
    this.remote = opts.remote ?? false;
    this.simDef = scaleCarDef(def, this.scale);
    this.vehicle = new Vehicle(ctx.R, ctx.world, this.simDef, physicsConfig, spawn);
    // Remote cars are kinematic here: they push us, we can't push them (their owner decides).
    if (this.remote) this.vehicle.body.setBodyType(ctx.R.RigidBodyType.KinematicPositionBased, true);
    const body = this.vehicle.body;
    for (let i = 0; i < body.numColliders(); i++) {
      body.collider(i).setActiveEvents(ctx.R.ActiveEvents.CONTACT_FORCE_EVENTS);
      body.collider(i).setContactForceEventThreshold(D.scrape.minImpulse * physicsConfig.fixedHz);
    }
    if (opts.restitution !== undefined) for (let i = 0; i < body.numColliders(); i++) body.collider(i).setRestitution(opts.restitution);
    this.view = buildCarView(def, opts.color, opts.asset);
    this.view.root.scale.setScalar(this.scale);
    ctx.scene.add(this.view.root);

    for (const p of def.parts) {
      const max = p.health ?? D.defaultHealth[p.type];
      this.states.set(p.id, { id: p.id, type: p.type, health: max, maxHealth: max, gone: false });
      const pv = this.view.parts.get(p.id);
      if (pv) this.bounds.set(p.id, new THREE.Box3().setFromArray(pv.rest));
    }
    const all = new THREE.Box3();
    for (const b of this.bounds.values()) all.union(b);
    this.size = Math.max(0.8, all.getSize(tmp).z / 4.6);
    def.wheels.forEach((w) => this.states.set(w.part, { id: w.part, type: 'wheel', health: D.defaultHealth.wheel, maxHealth: D.defaultHealth.wheel, gone: false }));

    const engine = def.parts.find((p) => p.type === 'engine');
    const at = engine?.zone ? v3(engine.zone.center).setY(0.45) : new THREE.Vector3(0, 0.45, 1.4);
    const fx = ctx.effects;
    const smoke = fx.emitter('smoke'), black = fx.emitter('blackSmoke'), fire = fx.emitter('fire');
    for (const e of [smoke, black, fire]) { e.emitter.position.copy(at); this.view.root.add(e.emitter); }
    const light = new THREE.PointLight(0xff7a20, 0, 12, 2);
    light.position.copy(at).setY(at.y + 0.6);
    this.view.root.add(light);
    const driven = def.wheels.map((w, i) => ({ w, i })).filter(({ w }) => !w.steer);
    const mount = (kind: 'tire' | 'dirt') => driven.map(({ w }) => {
      const e = fx.emitter(kind);
      e.emitter.position.set(w.position[0], w.position[1] - 0.3, w.position[2]);
      if (kind === 'dirt') e.emitter.rotation.x = -Math.PI * 0.75; // cone up and backwards (front is +z)
      this.view.root.add(e.emitter);
      return e;
    });
    const tires = mount('tire'), dirt = mount('dirt');
    this.drivenIdx = driven.map(({ i }) => i);
    this.burnout = tires.map(() => 0);
    this.fx = { smoke, black, fire, tires, dirt, light };
    this.snapshot();
    this.prev.p.copy(this.curr.p); this.prev.q.copy(this.curr.q);
  }

  /** Record the physics pose after a fixed step (for render interpolation). */
  snapshot() {
    this.prev.p.copy(this.curr.p); this.prev.q.copy(this.curr.q);
    this.curr.p.copy(this.vehicle.body.translation()); this.curr.q.copy(this.vehicle.body.rotation());
  }

  get root() { return this.view.root; }
  isChassis(collider: RAPIER.Collider) { return collider.parent()?.handle === this.vehicle.body.handle; }

  /** Build an impact event from a local physics contact. Only the victim does this for its own car. */
  impactFromContact(worldPoint: THREE.Vector3, worldForceDir: THREE.Vector3, impulse: number): ImpactEvent {
    const body = this.vehicle.body;
    const pos = v3([body.translation().x, body.translation().y, body.translation().z]);
    const inv = new THREE.Quaternion().copy(body.rotation()).invert();
    const local = worldPoint.clone().sub(pos).applyQuaternion(inv).divideScalar(this.scale);
    const inward = pos.clone().sub(worldPoint).normalize();
    const dir = worldForceDir.clone().normalize();
    if (dir.dot(inward) < 0) dir.negate();
    dir.add(inward.multiplyScalar(0.5)).normalize().applyQuaternion(inv);
    let best = '', bestD = Infinity;
    for (const [id, d] of this.partDistances(local.toArray() as Vec3)) if (d < bestD && !this.states.get(id)!.gone) { best = id; bestD = d; }
    return {
      carId: this.id, life: this.life, partId: best, attackerId: this.lastAttacker, localPoint: local.toArray() as Vec3, localDir: dir.toArray() as Vec3,
      magnitude: Math.min(D.deform.maxMagnitude, impulse / D.deform.impulsePerMagnitude),
      impulse, seed: (Math.random() * 0x7fffffff) | 0,
    };
  }

  /** Fire-wall and map-hazard damage as an impact event with no dent, so every client applies the same engine damage. */
  fireImpact(damage: number): ImpactEvent {
    const engine = this.def.parts.find((p) => p.type === 'engine')!;
    return {
      carId: this.id, life: this.life, partId: engine.id, attackerId: null, localPoint: engine.zone!.center, localDir: [0, -1, 0],
      magnitude: 0, impulse: D.minImpulse + (damage * this.def.toughness) / (D.damagePerImpulse * D.partMultiplier.engine), seed: 0,
    };
  }

  /** Remote car: steer the kinematic body toward the interpolated pose (call before world.step). */
  driveRemote(pose: Pose) {
    this.remotePose = pose;
    const [x, y, z] = pose.pos, [qx, qy, qz, qw] = pose.rot;
    this.vehicle.body.setNextKinematicTranslation({ x, y, z });
    this.vehicle.body.setNextKinematicRotation({ x: qx, y: qy, z: qz, w: qw });
  }

  private partDistances(p: Vec3): [string, number][] {
    const pt = v3(p);
    const out: [string, number][] = [];
    for (const part of this.def.parts) {
      const b = this.bounds.get(part.id);
      if (b) out.push([part.id, b.distanceToPoint(pt)]);
      else if (part.zone) out.push([part.id, Math.max(0, pt.distanceTo(v3(part.zone.center)) - part.zone.radius)]);
    }
    for (const w of this.def.wheels) out.push([w.part, Math.max(0, pt.distanceTo(v3(w.position)) - w.radius)]);
    return out;
  }

  /** Apply an impact event: identical inputs give identical dents and part damage on every client. */
  applyImpact(ev: ImpactEvent) {
    if (this.wrecked) return;
    const r = D.deform.baseRadius * Math.sqrt(ev.magnitude);
    for (const [id, pv] of this.view.parts) {
      if (this.states.get(id)!.gone || this.bounds.get(id)!.distanceToPoint(v3(ev.localPoint)) >= r) continue;
      const pos = pv.mesh.geometry.attributes.position!;
      if (deform({ positions: pos.array as Float32Array, rest: pv.rest, maxCrush: pv.def.maxCrush }, ev.localPoint, ev.localDir, ev.magnitude, ev.seed, D.deform)) {
        pos.needsUpdate = true;
        pv.mesh.geometry.computeVertexNormals(); // per part, so only the affected region
      }
    }

    const base = (Math.max(0, ev.impulse - D.minImpulse) * D.damagePerImpulse) / this.def.toughness; // higher toughness = less damage
    const spread = r * D.spreadRadiusFactor;
    const events: DamageEvent[] = [];
    for (const [id, d] of this.partDistances(ev.localPoint)) {
      const f = id === ev.partId ? 1 : Math.max(0, 1 - d / spread);
      const st = this.states.get(id)!;
      if (f > 0) events.push(...damagePart(st, base * D.partMultiplier[st.type] * f));
    }
    for (const e of events) this.onDamageEvent(e);

    const world = this.localToWorld(ev.localPoint);
    this.ctx.audio.impact(ev.impulse, world);
    if (ev.impulse > D.ejectImpulse) this.ejectDriver();
    // Remote cars wreck when their owner says so (gameEvent), never from our own bookkeeping.
    if (!this.remote && bodyWrecked([...this.states.values()], D.wreckBodyAverage)) this.wreck(ev.magnitude === 0 ? 'fire' : 'crash');
  }

  localToWorld(p: Vec3 | number[]) { return v3(p as Vec3).multiplyScalar(this.scale).applyQuaternion(this.curr.q).add(this.curr.p); }

  private onDamageEvent(e: DamageEvent) {
    const fx = this.ctx.effects;
    if (e.kind === 'engineDead') { if (!this.remote) this.fuse ??= D.engine.fuseSeconds; return; }
    if (e.kind === 'wheelLost') { this.loseWheel(e.part); return; }
    const pv = this.view.parts.get(e.part);
    if (!pv) return;
    const at = this.localToWorld(pv.center.toArray());
    if (e.kind === 'crack') crackGlass(pv);
    else if (e.kind === 'shatter') { pv.pivot.visible = false; fx.glass(at); this.ctx.audio.glass(at); }
    else if (e.kind === 'lightBroken') {
      for (const m of [pv.mesh.material].flat() as THREE.MeshStandardMaterial[]) { m.emissiveIntensity = 0; m.color.set(0x222222); }
      fx.glass(at, 12);
    } else if (e.kind === 'detach') this.detach(pv);
  }

  /** Detached parts become local debris carrying their dents. */
  private detach(pv: PartView) {
    const { R, world, debris } = this.ctx;
    const center = pv.center.clone();
    const geo = pv.mesh.geometry.clone().translate(-center.x, -center.y, -center.z);
    const mesh = new THREE.Mesh(geo, pv.mesh.material);
    mesh.castShadow = true;
    pv.pivot.visible = false;
    const at = this.localToWorld(center.toArray());
    const lv = this.vehicle.body.linvel();
    const kick = center.clone().normalize().applyQuaternion(this.curr.q).multiplyScalar(3);
    const body = world.createRigidBody(
      R.RigidBodyDesc.dynamic().setTranslation(at.x, at.y, at.z).setRotation(this.curr.q)
        .setLinvel(lv.x + kick.x, lv.y + 2.5, lv.z + kick.z)
        .setAngvel({ x: (Math.random() - 0.5) * 8, y: (Math.random() - 0.5) * 8, z: (Math.random() - 0.5) * 8 }),
    );
    const { x: sx, y: sy, z: sz } = pv.size;
    world.createCollider(R.ColliderDesc.cuboid(sx / 2, Math.max(sy / 2, 0.03), sz / 2).setDensity(120).setFriction(0.6), body);
    debris.add(body, mesh);
    this.ctx.effects.sparks(at, new THREE.Vector3(0, 1, 0), 25);
  }

  private loseWheel(partId: string) {
    const i = this.def.wheels.findIndex((w) => w.part === partId);
    const w = this.def.wheels[i]!;
    const { R, world, debris } = this.ctx;
    this.view.wheels[i]!.pivot.visible = false;
    this.vehicle.loseWheel(i);
    const at = this.localToWorld(w.position);
    const lv = this.vehicle.body.linvel();
    const side = Math.sign(w.position[0]) || 1;
    const out = new THREE.Vector3(side, 0, 0).applyQuaternion(this.curr.q).multiplyScalar(4);
    const body = world.createRigidBody(
      R.RigidBodyDesc.dynamic().setTranslation(at.x, at.y, at.z).setRotation(this.curr.q)
        .setLinvel(lv.x + out.x, lv.y + 1.5, lv.z + out.z).setAngvel(new THREE.Vector3(side * 20, 0, 0).applyQuaternion(this.curr.q)),
    );
    world.createCollider(R.ColliderDesc.cylinder(0.13, w.radius).setRotation({ x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 }).setDensity(300).setFriction(1), body);
    const wheel = this.view.wheels[i]!.spin.clone();
    debris.add(body, wheel);
    this.ctx.effects.sparks(at, new THREE.Vector3(0, 1, 0), 40);
  }

  ejectDriver() {
    if (!this.driverIn) return;
    this.driverIn = false;
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.curr.q);
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(this.curr.q);
    const at = this.curr.p.clone().addScaledVector(up, 1.7).addScaledVector(fwd, 0.6);
    const lv = this.vehicle.body.linvel();
    const vel = new THREE.Vector3(lv.x, lv.y, lv.z).addScaledVector(up, 6).addScaledVector(fwd, 4);
    this.ragdoll = spawnRagdoll(this.ctx.R, this.ctx.world, at, this.curr.q, vel);
    this.ctx.scene.add(this.ragdoll.group);
    this.ctx.audio.scream(at);
    const glass = this.view.parts.get('glass_front');
    if (glass && !this.states.get('glass_front')!.gone) { this.states.get('glass_front')!.gone = true; this.onDamageEvent({ kind: 'shatter', part: 'glass_front' }); }
  }

  /** Total wreck: explosion, burning husk, driver ejected. */
  wreck(cause: Car['wreckCause'] = 'engine') {
    if (this.wrecked) return;
    this.wrecked = true;
    this.wreckCause ??= cause;
    this.fuse = null;
    this.vehicle.disabled = true;
    const { effects, audio, world } = this.ctx;
    const at = this.curr.p.clone();
    effects.explosion(at);
    audio.explosion(at);
    const ex = D.explosion;
    world.forEachRigidBody((b) => {
      if (!b.isDynamic()) return;
      const p = b.translation();
      tmp.set(p.x - at.x, p.y - at.y, p.z - at.z);
      const d = tmp.length();
      if (d > ex.radius) return;
      const k = (1 - d / ex.radius) * ex.impulse * (b.handle === this.vehicle.body.handle ? 0.6 : Math.min(1, b.mass() / 400));
      tmp.normalize().setY(tmp.y + ex.upwardBias).normalize().multiplyScalar(k);
      b.applyImpulse(tmp, true);
    });
    this.view.paint.color.set(0x1c1712);
    this.view.paint.metalness = 0.2;
    this.view.paint.roughness = 0.95;
    this.view.paint.clearcoat = 0;
    for (const [id, st] of this.states) {
      if (st.type === 'glass' && !st.gone) { st.gone = true; this.onDamageEvent({ kind: 'shatter', part: id }); }
      if (st.type === 'light' && !st.gone) { st.gone = true; this.onDamageEvent({ kind: 'lightBroken', part: id }); }
    }
    this.ejectDriver();
  }

  update(dt: number, alpha: number, handbrake: boolean) {
    this.time += dt;
    const root = this.view.root;
    root.position.lerpVectors(this.prev.p, this.curr.p, alpha);
    root.quaternion.slerpQuaternions(this.prev.q, this.curr.q, alpha);
    root.updateMatrixWorld();
    const v = this.vehicle, c = v.controller;

    let bias = 0;
    this.def.wheels.forEach((w, i) => {
      const { pivot, camber, spin } = this.view.wheels[i]!;
      const st = this.states.get(w.part)!;
      const bent = 1 - st.health / st.maxHealth;
      const rp = this.remotePose;
      pivot.position.set(w.position[0], w.position[1] - (rp ? (rp.suspension[i] ?? 0) : (c.wheelSuspensionLength(i) ?? 0)) / this.scale, w.position[2]);
      pivot.rotation.y = rp ? (w.steer ? rp.steer : 0) : c.wheelSteering(i) ?? 0;
      camber.rotation.z = Math.sign(w.position[0]) * bent * 0.35;
      spin.rotation.x = rp ? rp.wheelSpin[i] ?? 0 : c.wheelRotation(i) ?? 0;
      if (w.steer && !st.gone) bias += Math.sign(w.position[0]) * bent * D.wheelPullRad;
    });
    v.steerBias = bias;

    // Hinged parts flap more the more damaged they are.
    for (const pv of this.view.parts.values()) {
      if (!pv.def.hinge) continue;
      const st = this.states.get(pv.def.id)!;
      const hurt = 1 - st.health / st.maxHealth;
      if (hurt < 0.3) continue;
      const wob = (0.25 + Math.sin(this.time * 9 + pv.def.id.length) * 0.25 + Math.abs(v.speed) * 0.01) * hurt;
      if (pv.def.type === 'door') pv.pivot.rotation.y = (pv.center.x > 0 ? -1 : 1) * wob * 0.9;
      else pv.pivot.rotation.x = (pv.def.hinge === 'rear' ? -1 : 1) * wob * 0.6;
    }

    const engine = this.engine;
    v.power = this.wrecked ? 0 : enginePower(engine.health, engine.maxHealth, D.engine);
    const look = this.wrecked ? 'fire' : engineVisual(engine.health, engine.maxHealth, D.engine);
    const burning = look === 'fire' && (!this.wrecked || this.wreckAge < D.huskSeconds - 2);
    this.fx.smoke.rate.value = look === 'smoke' ? 14 : 0;
    this.fx.black.rate.value = look === 'blackSmoke' || burning ? 18 : 0;
    this.fx.fire.rate.value = burning ? (this.wrecked ? 60 : 28) : 0;
    this.fx.light.intensity = burning ? 25 + Math.random() * 30 : 0;

    const lv = v.body.linvel();
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.curr.q);
    const slip = Math.abs(right.x * lv.x + right.y * lv.y + right.z * lv.z);
    const smoking = !this.remote && v.wheelsOnGround >= 3 && !this.wrecked && (slip > 3.5 || (handbrake && Math.abs(v.speed) > 5));
    this.sideSmoke = smoking ? 25 + slip * 4 : 0;
    this.applyTireSmoke();

    if (this.fuse !== null) {
      this.fuse -= dt;
      this.beepIn -= dt;
      if (this.beepIn <= 0) { this.ctx.audio.beep(this.curr.p); this.beepIn = Math.max(0.1, this.fuse / 5); }
      if (this.fuse <= 0) this.wreck('engine');
    }
    if (this.wrecked) this.wreckAge += dt;
    if (this.ragdoll) {
      this.ragdoll.sync();
      this.ragdollAge += dt;
      if (this.ragdollAge > D.ragdollSeconds) { this.ragdoll.dispose(); this.ragdoll = undefined; }
    }
  }

  private applyTireSmoke() {
    this.fx.tires.forEach((t, k) => { t.rate.value = Math.max(this.sideSmoke, this.burnout[k]!); });
  }

  /** Dirt spray and burnout smoke per driven wheel. `slips` is indexed by wheel index (0 where no contact); null grid = all concrete. */
  updateGroundFx(grid: Grid | null, slips: readonly number[]) {
    const p = wheelAt;
    this.drivenIdx.forEach((wi, k) => {
      const slip = slips[wi] ?? 0;
      const w = this.simDef.wheels[wi]!;
      p.set(w.position[0], w.position[1], w.position[2]).applyQuaternion(this.curr.q).add(this.curr.p);
      const surface: Surface = grid ? surfaceAt(grid, p.x, p.z) : 'concrete';
      const dirt = this.fx.dirt[k]!;
      dirt.rate.value = this.wrecked ? 0 : sprayRate(slip, surface);
      const colour = groundConfig.surfaces[surface].spray;
      if (colour && dirt.rate.value > 0) dirt.tint(colour);
      this.burnout[k] = !this.wrecked && surface === 'concrete' && Math.abs(slip) >= SPRAY_SLIP ? BURNOUT_SMOKE * Math.min(Math.abs(slip), 3) : 0;
    });
    this.applyTireSmoke();
  }

  get engine() { return [...this.states.values()].find((s) => s.type === 'engine')!; }

  /** 0..1 summary for the server's Derby timeout tiebreak. */
  get healthFraction() {
    const parts = [...this.states.values()].filter((s) => s.type === 'body' || s.type === 'engine');
    return this.wrecked ? 0 : parts.reduce((a, s) => a + s.health / s.maxHealth, 0) / parts.length;
  }

  dispose() {
    for (const e of [this.fx.smoke, this.fx.black, this.fx.fire, ...this.fx.tires, ...this.fx.dirt]) this.ctx.effects.removeEmitter(e);
    this.view.root.removeFromParent();
    this.vehicle.dispose();
    this.ragdoll?.dispose();
  }
}
