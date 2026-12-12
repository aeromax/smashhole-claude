import * as THREE from 'three';
import { MapDefSchema, damageConfig as D, physicsConfig, type CarDef } from '@smashhole/shared';
import { buildMapView, createScene } from '../render/arena.ts';
import { buildMapPhysics, createWorld, type Rapier } from '../sim/world.ts';
import { CarCamera } from '../camera.ts';
import { pollInput } from '../input.ts';
import { GameAudio } from '../audio.ts';
import { endpoint } from '../net/session.ts';
import { Effects } from '../vfx/effects.ts';
import { Debris } from '../debris.ts';
import { Car, type GameCtx } from '../car.ts';
import type { CarAsset } from '../carAsset.ts';

/** A big walled yard, long enough for top-speed runs, with ramps: drive at the wall, jump a ramp, watch it crumple. */
const BAY = MapDefSchema.parse({
  id: 'test-bay', name: 'Test Bay', blurb: '', modes: [],
  arena: { radiusX: 120, radiusZ: 400, wallSegments: 160, wallHeight: 2.4, wallThickness: 1.2 },
  spawns: [{ position: [0, 0.9, -380], yaw: 0 }],
  ramps: [{ position: [40, 0, -250], yaw: 0, width: 7, length: 9, height: 1.6 }, { position: [-40, 0, 250], yaw: Math.PI, width: 7, length: 9, height: 1.6 }],
});

/** The game's own car, physics, damage and effects, on the test bay. */
export class TestBay {
  readonly scene: THREE.Scene;
  readonly cam = new CarCamera();
  car?: Car;
  readonly ctx: GameCtx;
  private readonly queue: InstanceType<Rapier['EventQueue']>;
  private readonly effects: Effects;
  private readonly follow: (position: THREE.Vector3) => void;
  private acc = 0;
  private def?: CarDef;
  private asset?: CarAsset;

  constructor(renderer: THREE.WebGLRenderer, R: Rapier) {
    const lights = createScene(renderer);
    const { scene } = lights;
    this.scene = scene;
    const world = createWorld(R, physicsConfig);
    buildMapPhysics(R, world, BAY);
    const view = buildMapView(BAY);
    scene.add(view.group);
    void lights.lightMap(BAY.id, view.group, view.ready);
    this.effects = new Effects(scene);
    this.effects.setMap(BAY, world, R);
    this.follow = lights.follow;
    const audio = new GameAudio(endpoint);
    addEventListener('pointerdown', () => audio.start(), { once: true });
    this.ctx = { R, world, scene, effects: this.effects, audio, debris: new Debris(world, scene) };
    this.queue = new R.EventQueue(true);
  }

  /** (Re)spawn the car, e.g. after a slider changed. Keeps its place when it was already driving. */
  spawn(def: CarDef, asset: CarAsset, color: string) {
    const at = this.car && !this.car.wrecked ? this.car.vehicle.body.translation() : null;
    this.car?.dispose();
    this.def = def; this.asset = asset;
    this.car = new Car(this.ctx, def, at ? { position: [at.x, at.y + 0.3, at.z], yaw: 0 } : BAY.spawns[0]!, { asset, color });
  }
  /** Back to the editor: remove the car and silence its engine. */
  leave() { this.car?.dispose(); this.car = undefined; this.ctx.audio.update(0, 0, 0); }
  reset(color: string) { this.car?.dispose(); this.car = undefined; if (this.def && this.asset) this.spawn(this.def, this.asset, color); }

  frame(dt: number) {
    const car = this.car;
    if (!car) return;
    const input = pollInput();
    const step = 1 / physicsConfig.fixedHz;
    const { world } = this.ctx;
    for (this.acc += dt; this.acc >= step; this.acc -= step) {
      car.vehicle.step(input, step);
      world.step(this.queue);
      let best: { impulse: number; point: THREE.Vector3; dir: THREE.Vector3 } | null = null;
      this.queue.drainContactForceEvents((e) => {
        const c1 = world.getCollider(e.collider1()), c2 = world.getCollider(e.collider2());
        if (!c1 || !c2 || !(car.isChassis(c1) || car.isChassis(c2))) return;
        const impulse = e.totalForceMagnitude() * step;
        if (impulse < D.minImpulse || (best && impulse < best.impulse)) return;
        const point = new THREE.Vector3().copy(car.vehicle.body.translation());
        world.contactPair(c1, c2, (m) => { const p = m.numSolverContacts() > 0 ? m.solverContactPoint(0) : null; if (p) point.copy(p); });
        best = { impulse, point, dir: new THREE.Vector3().copy(e.maxForceDirection()) };
      });
      const b = best as { impulse: number; point: THREE.Vector3; dir: THREE.Vector3 } | null;
      if (b && !car.wrecked) {
        car.applyImpact(car.impactFromContact(b.point, b.dir, b.impulse));
        this.effects.sparks(b.point, b.dir.clone().negate(), Math.min(60, 10 + b.impulse / 600));
      }
      car.snapshot();
    }
    car.update(dt, this.acc / step, input.handbrake);
    this.ctx.debris.update(dt);
    this.effects.update(dt);
    this.follow(car.root.position);
    this.cam.update(dt, car.root, car.wrecked ? 0 : car.vehicle.speed, input.lookBack, this.effects.shake, car.size);
    this.ctx.audio.listen(this.cam.camera);
    this.ctx.audio.update(car.wrecked ? 0 : car.vehicle.rpm, car.vehicle.throttleOut, 0, car.def);
  }
}
