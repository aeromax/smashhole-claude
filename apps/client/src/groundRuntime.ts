import type * as THREE from 'three';
import { groundConfig, type ImpactEvent, type MapDef, type Surface } from '@smashhole/shared';
import { applyCrater, applyWheel, CraterGate, craterSize, createGrid, gripAt, heightAt, landingCrater, resetGrid, surfaceAt, type Grid } from './sim/ground.ts';
import { GroundPhysics } from './sim/groundPhysics.ts';
import { ownContacts, RemoteContacts, type CarContact } from './sim/groundContacts.ts';
import { GroundView } from './render/groundView.ts';
import type { Car } from './car.ts';
import type { Rapier, RAPIER } from './sim/world.ts';

/** What the ground feeds back to a car this page simulates. */
export interface GroundFeel { wheelGrip: number[]; sunkDepth: number; sunkSurface: Surface }

/**
 * Carve one car's contacts into the grid (if there is one) and write each wheel's slip into `slips` (0 = no contact).
 * With `feel` (cars this page simulates): grip per wheel, and the sink depth and surface that drive mud drag.
 */
export function carve(grid: Grid | null, contacts: readonly CarContact[], dirty: Set<number>, slips: number[], feel?: GroundFeel): void {
  slips.fill(0);
  if (feel) { feel.wheelGrip.fill(1); feel.sunkDepth = 0; }
  let sum = 0, deepest = -1;
  for (const c of contacts) {
    slips[c.wheel] = c.slipLong;
    if (!grid) continue;
    applyWheel(grid, c, dirty);
    if (!feel) continue;
    feel.wheelGrip[c.wheel] = gripAt(grid, c.x, c.z);
    const d = Math.max(0, -heightAt(grid, c.x, c.z));
    sum += d;
    if (d > deepest) { deepest = d; feel.sunkSurface = surfaceAt(grid, c.x, c.z); }
  }
  if (feel && grid && contacts.length) feel.sunkDepth = sum / contacts.length;
}

const NO_SLIP: readonly number[] = [];
/** Remote vertical speeds past this are bad data, not landings. */
const MAX_REMOTE_VY = 50;

/** The live deformable ground for the loaded map: grid, colliders, mesh, and the per-car bookkeeping that feeds them. */
export class GroundRuntime {
  grid: Grid | null = null;
  private physics?: GroundPhysics;
  private view?: GroundView;
  private readonly R: Rapier;
  private readonly world: RAPIER.World;
  private readonly scene: THREE.Scene;
  private readonly dirty = new Set<number>();
  private readonly built: number[] = [];
  private readonly gate = new CraterGate();
  private readonly contacts: CarContact[] = [];
  private readonly slips = new WeakMap<Car, number[]>();
  private readonly touching = new WeakMap<Car, number>();
  private readonly prevVy = new WeakMap<Car, number>();
  private readonly remoteContacts = new WeakMap<Car, RemoteContacts>();

  constructor(R: Rapier, world: RAPIER.World, scene: THREE.Scene) { this.R = R; this.world = world; this.scene = scene; }

  /** Settles once the loaded map's ground textures are in (at once on maps without terrain). */
  get ready() { return this.view?.ready ?? Promise.resolve(); }

  /** Fresh ground for `map`; nothing on maps without terrain. Call dispose() first when replacing a map. */
  load(map: MapDef, groundBody: RAPIER.RigidBody) {
    this.grid = createGrid(map);
    if (!this.grid) return;
    this.physics = new GroundPhysics(this.R, this.world, groundBody, this.grid);
    this.view = new GroundView(this.grid);
    this.scene.add(this.view.group);
  }

  /** Before the map's physics is disposed: removing its ground body takes the tile colliders with it. */
  dispose() {
    this.physics?.dispose();
    this.view?.group.removeFromParent();
    this.view?.dispose();
    this.physics = this.view = undefined;
    this.grid = null;
    this.dirty.clear();
  }

  /** New round: flat ground again. */
  reset() {
    if (!this.grid) return;
    resetGrid(this.grid);
    this.refresh();
  }

  /** After the whole grid changed (reset, or a late joiner's snapshot): rebuild every collider and redraw. */
  refresh() {
    if (!this.grid) return;
    this.dirty.clear();
    this.physics!.rebuildAll();
    this.view!.updateAll();
  }

  /** A car this page simulates. In the fixed step, after its vehicle.step and before world.step. */
  own(c: Car, dt: number) {
    ownContacts(c.vehicle, c.simDef, dt, this.contacts);
    this.apply(c, c.vehicle);
  }

  /** A remote car, from its interpolated pose, once per render frame. */
  remote(c: Car, dt: number) {
    if (!c.remotePose) return;
    let rc = this.remoteContacts.get(c);
    if (!rc || rc.def !== c.simDef) this.remoteContacts.set(c, (rc = new RemoteContacts(c.simDef)));
    rc.sample(c.remotePose, dt, this.contacts);
    this.apply(c);
  }

  /** Per render frame for every car: a hard landing stamps a crater under it. */
  landing(c: Car) {
    if (!this.grid) return;
    const raw = c.remote ? c.remotePose?.vel[1] : c.vehicle.body.linvel().y;
    if (raw === undefined || !Number.isFinite(raw)) return;
    const vy = c.remote ? Math.max(-MAX_REMOTE_VY, Math.min(MAX_REMOTE_VY, raw)) : raw;
    const prev = this.prevVy.get(c);
    this.prevVy.set(c, vy);
    if (prev === undefined) return;
    const drop = landingCrater(prev, vy, this.touching.get(c) ?? 0);
    // landingCrater gives m/s; craterSize is tuned in impulse units, so scale by the car's mass.
    if (drop !== null) this.crater(c.root.position.x, c.root.position.z, drop * c.simDef.mass);
  }

  /**
   * A live car-on-car impact (never the impactLog replay): crater at the victim's world-space hit point.
   * Events come from any client, so a hit point off the victim's body (or for another of its lives) is dropped.
   */
  impact(ev: ImpactEvent, victim: Car | undefined, nowSeconds: number) {
    if (!this.grid || !victim || victim.life !== ev.life) return;
    if (!(Math.hypot(...ev.localPoint) * victim.scale <= groundConfig.craterMaxReach)) return; // also rejects NaN
    if (!this.gate.allow(ev, nowSeconds)) return;
    const p = victim.localToWorld(ev.localPoint);
    this.crater(p.x, p.z, ev.impulse);
  }

  /** Once per render frame, between physics steps: rebuild due tiles and redraw exactly those. */
  flush(nowSeconds: number) {
    if (!this.physics) return;
    this.physics.markDirty(this.dirty);
    this.dirty.clear();
    this.built.length = 0;
    this.physics.flush(nowSeconds, this.built);
    this.view!.update(this.built);
  }

  /** Dirt spray and burnout smoke from the car's latest contacts. */
  fx(c: Car) { c.updateGroundFx(this.grid, this.slips.get(c) ?? NO_SLIP); }

  private apply(c: Car, feel?: GroundFeel) {
    let s = this.slips.get(c);
    if (!s) this.slips.set(c, (s = new Array<number>(c.simDef.wheels.length).fill(0)));
    carve(this.grid, this.contacts, this.dirty, s, feel);
    this.touching.set(c, this.contacts.length);
  }

  private crater(x: number, z: number, size: number) {
    if (!this.grid) return;
    const { radius, depth } = craterSize(size);
    applyCrater(this.grid, x, z, radius, depth, this.dirty);
  }
}
