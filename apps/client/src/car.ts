import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import { damageConfig as D, groundConfig, physicsConfig, type CarDef, type ImpactEvent, type Surface, type Vec3 } from '@smashhole/shared';
import { bodyWrecked, damagePart, deform, enginePower, engineVisual, type DamageEvent, type PartState } from '@smashhole/damage';
import { Vehicle, crushFields, wheelToe } from './sim/vehicle.ts';
import { scaleCarDef } from './sim/scale.ts';
import { surfaceAt, type Grid } from './sim/ground.ts';
import type { Rapier } from './sim/world.ts';
import { buildCarView, crackGlass, ownMaterials, type CarView, type PartView } from './render/carView.ts';
import { batchCar } from './render/carBatch.ts';
import type { Effects, Emitter } from './vfx/effects.ts';
import type { GameAudio } from './audio.ts';
import type { Debris } from './debris.ts';
import type { Pose } from './net/interp.ts';
import type { CarAsset } from './carAsset.ts';

export interface GameCtx {
  R: Rapier; world: RAPIER.World; scene: THREE.Scene; effects: Effects; audio: GameAudio; debris: Debris;
  /** Draw each car in a few batched calls (the game; Car Prep's bay works with the part meshes themselves). */
  batchCars?: boolean;
}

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
  private readonly batch?: ReturnType<typeof batchCar>;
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
  private readonly ctx: GameCtx;
  private readonly bounds = new Map<string, THREE.Box3>();
  private readonly prev = { p: new THREE.Vector3(), q: new THREE.Quaternion() };
  private readonly curr = { p: new THREE.Vector3(), q: new THREE.Quaternion() };
  private beepIn = 0;
  private time = 0;
  private readonly drivenIdx: number[];
  /** Per driven wheel: skid smoke or rolling dust, and burnout smoke. The tire emitter gets the larger of the two. */
  private readonly trail: number[];
  private readonly burnout: number[];
  private readonly fx: { smoke: Emitter; black: Emitter; fire: Emitter; tires: (Emitter & { index: number })[]; dirt: Emitter[]; glow: THREE.Vector3 };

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
    if (ctx.batchCars) this.batch = batchCar(this.view);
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
    const driven = def.wheels.map((w, i) => ({ w, i })).filter(({ w }) => !w.steer);
    const mount = (kind: 'tire' | 'dirt') => driven.map(({ w, i }) => {
      const e = fx.emitter(kind);
      e.emitter.position.set(w.position[0], w.position[1] - 0.3, w.position[2]);
      if (kind === 'dirt') e.emitter.rotation.x = -Math.PI * 0.75; // cone up and backwards (front is +z)
      this.view.root.add(e.emitter);
      return Object.assign(e, { index: i });
    });
    const tires = mount('tire'), dirt = mount('dirt');
    this.drivenIdx = driven.map(({ i }) => i);
    this.trail = tires.map(() => 0);
    this.burnout = tires.map(() => 0);
    this.fx = { smoke, black, fire, tires, dirt, glow: at.clone().setY(at.y + 0.6) };
    this.snapshot();
    this.prev.p.copy(this.curr.p); this.prev.q.copy(this.curr.q);
  }

  /** Record the physics pose after a fixed step (for render interpolation). */
  snapshot() {
    this.vehicle.flushCrush();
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
    const frame = crushFields()[1]!, reach = Math.max(r, frame.baseRadius * Math.sqrt(ev.magnitude));
    for (const [id, pv] of this.view.parts) {
      if (this.states.get(id)!.gone || this.bounds.get(id)!.distanceToPoint(v3(ev.localPoint)) >= reach) continue;
      const pos = pv.mesh.geometry.attributes.position!;
      const mesh = { positions: pos.array as Float32Array, rest: pv.rest, maxCrush: pv.def.maxCrush };
      // The dent itself, then the frame behind it giving way over a wider area.
      if (deform(mesh, ev.localPoint, ev.localDir, ev.magnitude, ev.seed, D.deform) + deform(mesh, ev.localPoint, ev.localDir, ev.magnitude, 0, frame)) {
        pos.needsUpdate = true;
        pv.mesh.geometry.computeVertexNormals(); // per part, so only the affected region
      }
    }

    const s = this.scale, [lx, ly, lz] = ev.localPoint;
    this.vehicle.crush([lx * s, ly * s, lz * s], ev.localDir, ev.magnitude, s);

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
    if (e.kind === 'crack') crackGlass(pv, this.view.paint);
    else if (e.kind === 'shatter') { pv.pivot.visible = false; fx.glass(at); this.ctx.audio.glass(at); }
    else if (e.kind === 'lightBroken') {
      for (const m of ownMaterials(pv, this.view.paint)) { m.emissiveIntensity = 0; m.color.set(0x222222); }
      fx.glass(at, 12);
    } else if (e.kind === 'detach') this.detach(pv);
  }

  /** Detached parts become local debris carrying their dents. */
  private detach(pv: PartView) {
    const { R, world, debris } = this.ctx;
    const center = pv.center.clone();
    // Keep vertex positions in original car space for the chipped paint shader.
    const panel = new THREE.Group();
    const mesh = new THREE.Mesh(pv.mesh.geometry, pv.mesh.material);
    mesh.position.copy(center).negate();
    panel.add(mesh);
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
    debris.add(body, panel);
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
    wheel.traverse((o) => { o.visible = true; }); // hidden while batched
    debris.add(body, wheel);
    this.ctx.effects.sparks(at, new THREE.Vector3(0, 1, 0), 40);
  }

  /** Total wreck: explosion, burning husk. */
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
    this.view.paint.clearcoat = 0.01; // not 0: that's a different shader, compiled mid-explosion
    for (const [id, st] of this.states) {
      if (st.type === 'glass' && !st.gone) { st.gone = true; this.onDamageEvent({ kind: 'shatter', part: id }); }
      if (st.type === 'light' && !st.gone) { st.gone = true; this.onDamageEvent({ kind: 'lightBroken', part: id }); }
    }
  }

  update(dt: number, alpha: number, handbrake: boolean) {
    this.time += dt;
    const root = this.view.root;
    root.position.lerpVectors(this.prev.p, this.curr.p, alpha);
    root.quaternion.slerpQuaternions(this.prev.q, this.curr.q, alpha);
    root.updateMatrixWorld();
    const v = this.vehicle, c = v.controller;

    this.def.wheels.forEach((w, i) => {
      const { pivot, camber, spin } = this.view.wheels[i]!;
      const st = this.states.get(w.part)!;
      const bent = 1 - st.health / st.maxHealth;
      const rp = this.remotePose;
      const hub = v.hubs[i]!;
      v.bend[i] = bent;
      pivot.position.set(hub[0] / this.scale, w.position[1] - (rp ? (rp.suspension[i] ?? 0) : (c.wheelSuspensionLength(i) ?? 0)) / this.scale, hub[2] / this.scale);
      pivot.rotation.y = rp ? (w.steer ? rp.steer : 0) + wheelToe(w.position, bent) : c.wheelSteering(i) ?? 0;
      camber.rotation.z = Math.sign(w.position[0]) * bent * 0.35;
      spin.rotation.x = rp ? rp.wheelSpin[i] ?? 0 : c.wheelRotation(i) ?? 0;
    });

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
    if (burning) this.ctx.effects.glows.add(root.localToWorld(this.fx.glow.clone()), 0xff7a20, 25 + Math.random() * 30, 12);

    const lv = v.body.linvel();
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.curr.q);
    const slip = Math.abs(right.x * lv.x + right.y * lv.y + right.z * lv.z);
    const speed = Math.hypot(lv.x, lv.z);
    const skid = slip > 3.5 || (handbrake && speed > 5);
    const fx = this.ctx.effects;
    this.fx.tires.forEach((t, k) => {
      const i = t.index, w = this.def.wheels[i]!, pivot = this.view.wheels[i]!.pivot;
      t.emitter.position.y = pivot.position.y - w.radius + .08;
      this.trail[k] = 0;
      // Network ghosts have no simulated contact patch. Detached wheels, airborne
      // cars and wheels riding on other vehicles must not leave tracks in mid-air.
      const grounded = !this.remote && !this.wrecked && pivot.visible && speed > 2 && c.wheelIsInContact(i);
      const point = grounded && (c.wheelGroundObject(i)?.parent()?.isFixed() ?? true) ? c.wheelContactPoint(i) : null;
      const normal = point && c.wheelContactNormal(i);
      const loose = point && fx.looseSurface && fx.looseAt(point.x, point.z);
      if (!point || !normal || normal.y < .45 || (!loose && !skid)) {
        fx.tracks?.stop(t);
        return;
      }
      if (loose) this.view.dust.value = Math.min(.94, this.view.dust.value + dt * (skid ? .052 : .00085 * speed));
      this.trail[k] = skid ? 25 + slip * 4 : Math.min(27, (speed - 2) * 1.45);
      if (fx.allowTracks) fx.tracks.record(t, point, normal, right, this.scale * .138,
        skid ? .63 : Math.min(.31, .16 + speed * .006), loose ? .009 : .029);
    });
    this.applyTireSmoke();

    if (this.fuse !== null) {
      this.fuse -= dt;
      this.beepIn -= dt;
      if (this.beepIn <= 0) { this.ctx.audio.beep(this.curr.p); this.beepIn = Math.max(0.1, this.fuse / 5); }
      if (this.fuse <= 0) this.wreck('engine');
    }
    if (this.wrecked) this.wreckAge += dt;
    this.batch?.sync();
  }

  private applyTireSmoke() {
    this.fx.tires.forEach((t, k) => { t.rate.value = Math.max(this.trail[k]!, this.burnout[k]!); });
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
    this.batch?.dispose();
    this.vehicle.dispose();
  }
}
