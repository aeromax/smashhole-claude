import * as THREE from 'three';
import {
  ApplyForce, BatchedRenderer, ColorOverLife, ConeEmitter, ConstantColor, ConstantValue, Gradient, IntervalValue,
  ParticleSystem, PiecewiseBezier, Bezier, RenderMode, SizeOverLife, SphereEmitter, Vector3 as QV3, Vector4 as QV4,
  type Behavior,
} from 'three.quarks';
import { damageConfig } from '@smashhole/shared';
import { GlowPool } from './glow.ts';

// All particle effects run through one three.quarks BatchedRenderer; systems sharing a material batch together.

function radialTexture(stops: [number, string][]) {
  const s = 128;
  const c = Object.assign(document.createElement('canvas'), { width: s, height: s });
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  for (const [o, col] of stops) grad.addColorStop(o, col);
  g.fillStyle = grad;
  g.fillRect(0, 0, s, s);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const soft = radialTexture([[0, 'rgba(255,255,255,1)'], [0.4, 'rgba(255,255,255,0.55)'], [1, 'rgba(255,255,255,0)']]);
const hot = radialTexture([[0, 'rgba(255,255,255,1)'], [0.25, 'rgba(255,240,200,0.9)'], [1, 'rgba(255,200,120,0)']]);

const additive = (map: THREE.Texture) => new THREE.MeshBasicMaterial({ map, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false });
const alpha = (map: THREE.Texture) => new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false });
const MAT = { spark: additive(hot), fire: additive(hot), smoke: alpha(soft), glass: additive(hot) };

const c3 = (r: number, g: number, b: number) => new QV3(r, g, b);
const grow = (a: number, b: number) => new SizeOverLife(new PiecewiseBezier([[new Bezier(a, (a + b) / 2, b, b), 0]]));
const gravity = (g = 9.8) => new ApplyForce(new QV3(0, -1, 0), new ConstantValue(g));
const UP = new THREE.Vector3(0, 0, 1);

interface Flash { pos: THREE.Vector3; t: number; life: number; peak: number; range: number }
interface Ring { mesh: THREE.Mesh; t: number; life: number; size: number }

export interface Emitter { emitter: THREE.Object3D; rate: ConstantValue; system: ParticleSystem }

export class Effects {
  readonly batch = new BatchedRenderer();
  shake = 0;
  private shakeTime = 0;
  private flashes: Flash[] = [];
  private rings: Ring[] = [];
  private scorches: THREE.Mesh[] = [];
  private readonly scene: THREE.Scene;
  /** Where every moving light comes from; see GlowPool. */
  readonly glows: GlowPool;
  private capture?: ParticleSystem[];
  private warming?: { frames: number; done: () => void };
  private readonly scorchMat = new THREE.MeshStandardMaterial({ map: radialTexture([[0, 'rgba(10,8,6,0.95)'], [0.6, 'rgba(15,12,10,0.6)'], [1, 'rgba(0,0,0,0)']]), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, roughness: 1 });
  private readonly ringMat = new THREE.MeshBasicMaterial({ color: 0xffd9a0, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    scene.add(this.batch);
    this.glows = new GlowPool(scene);
  }

  /** Live particles across every system, for the F3 overlay's budget line. */
  particleCount() {
    let n = 0;
    for (const sys of this.batch.systemToBatchIndex.keys()) n += (sys as ParticleSystem).particleNum ?? 0;
    return n;
  }

  private burst(o: {
    pos: THREE.Vector3; dir?: THREE.Vector3; count: number; life: [number, number]; speed: [number, number]; size: [number, number];
    color: [number, number, number, number]; material: THREE.Material; shape: ConeEmitter | SphereEmitter; behaviors: Behavior[];
    stretched?: boolean;
  }) {
    const ps = new ParticleSystem({
      duration: 0.1, looping: false, worldSpace: true, autoDestroy: true,
      startLife: new IntervalValue(...o.life), startSpeed: new IntervalValue(...o.speed), startSize: new IntervalValue(...o.size),
      startColor: new ConstantColor(new QV4(...o.color)),
      emissionOverTime: new ConstantValue(0),
      emissionBursts: [{ time: 0, count: new ConstantValue(o.count), cycle: 1, interval: 0.01, probability: 1 }],
      shape: o.shape, material: o.material,
      renderMode: o.stretched ? RenderMode.StretchedBillBoard : RenderMode.BillBoard,
      rendererEmitterSettings: o.stretched ? { speedFactor: 0.03, lengthFactor: 0 } : undefined,
    });
    for (const b of o.behaviors) ps.addBehavior(b);
    ps.emitter.position.copy(o.pos);
    if (o.dir) ps.emitter.quaternion.setFromUnitVectors(UP, o.dir.clone().normalize());
    this.scene.add(ps.emitter);
    ps.emitter.updateMatrixWorld();
    this.batch.addSystem(ps);
    this.capture?.push(ps);
  }

  sparks(pos: THREE.Vector3, dir: THREE.Vector3, count = 20) {
    this.burst({
      pos, dir, count, life: [0.15, 0.45], speed: [4, 14], size: [0.04, 0.08], color: [1, 0.85, 0.5, 1],
      material: MAT.spark, shape: new ConeEmitter({ radius: 0.05, angle: 0.9 }), stretched: true,
      behaviors: [gravity(), new ColorOverLife(new Gradient([[c3(1, 0.9, 0.6), 0], [c3(1, 0.35, 0.05), 1]], [[1, 0], [0, 1]]))],
    });
  }

  glass(pos: THREE.Vector3, count = 40) {
    this.burst({
      pos, count, life: [0.5, 1.1], speed: [1.5, 5], size: [0.03, 0.07], color: [0.75, 0.9, 1, 1],
      material: MAT.glass, shape: new SphereEmitter({ radius: 0.3 }),
      behaviors: [gravity(), new ColorOverLife(new Gradient([[c3(0.8, 0.95, 1), 0], [c3(0.5, 0.7, 0.9), 1]], [[1, 0], [0, 1]]))],
    });
  }

  /** Plaster and splinters: a breakable's pieces too small to be rigid bodies. */
  dust(pos: THREE.Vector3, count = 40) {
    this.burst({
      pos, count, life: [0.8, 2], speed: [1, 5], size: [0.4, 1.2], color: [0.62, 0.58, 0.52, 0.6],
      material: MAT.smoke, shape: new SphereEmitter({ radius: 1.5 }),
      behaviors: [grow(0.6, 1.8), gravity(1.5), new ColorOverLife(new Gradient([[c3(0.65, 0.6, 0.55), 0], [c3(0.55, 0.52, 0.48), 1]], [[0.6, 0], [0, 1]]))],
    });
  }

  /** Fireball, black smoke, sparks, flash, shockwave ring, scorch mark and camera shake. Scale ~1 for a car. */
  explosion(pos: THREE.Vector3, scale = 1) {
    this.burst({
      pos, count: Math.round(60 * scale), life: [0.5, 1.1], speed: [3 * scale, 9 * scale], size: [1.2 * scale, 2.6 * scale], color: [1, 0.7, 0.3, 1],
      material: MAT.fire, shape: new SphereEmitter({ radius: 0.8 * scale }),
      behaviors: [grow(0.5, 1.6), new ApplyForce(new QV3(0, 1, 0), new ConstantValue(4)),
        new ColorOverLife(new Gradient([[c3(1, 0.95, 0.7), 0], [c3(1, 0.45, 0.1), 0.35], [c3(0.3, 0.08, 0.02), 1]], [[1, 0], [0, 1]]))],
    });
    this.burst({
      pos: pos.clone().setY(pos.y + 0.8), count: Math.round(40 * scale), life: [2.5, 4.5], speed: [1, 4 * scale], size: [2 * scale, 3.5 * scale], color: [0.12, 0.11, 0.1, 0.85],
      material: MAT.smoke, shape: new SphereEmitter({ radius: 1.2 * scale }),
      behaviors: [grow(0.6, 2.2), new ApplyForce(new QV3(0, 1, 0), new ConstantValue(2.2)),
        new ColorOverLife(new Gradient([[c3(0.15, 0.13, 0.12), 0], [c3(0.25, 0.24, 0.23), 1]], [[0.85, 0], [0, 1]]))],
    });
    this.burst({
      pos, count: Math.round(70 * scale), life: [0.4, 1.2], speed: [8, 24], size: [0.05, 0.12], color: [1, 0.8, 0.4, 1],
      material: MAT.spark, shape: new SphereEmitter({ radius: 0.4 }), stretched: true,
      behaviors: [gravity(), new ColorOverLife(new Gradient([[c3(1, 0.85, 0.5), 0], [c3(1, 0.3, 0), 1]], [[1, 0], [0, 1]]))],
    });

    this.flashes.push({ pos: pos.clone().setY(pos.y + 1.5), t: 0, life: 0.7, peak: 900 * scale, range: 40 * scale });

    const ring = new THREE.Mesh(new THREE.RingGeometry(0.85, 1, 48).rotateX(-Math.PI / 2), this.ringMat.clone());
    ring.position.copy(pos).setY(0.15);
    this.scene.add(ring);
    this.rings.push({ mesh: ring, t: 0, life: 0.6, size: 14 * scale });

    const scorch = new THREE.Mesh(new THREE.CircleGeometry(3.2 * scale, 24).rotateX(-Math.PI / 2), this.scorchMat);
    scorch.position.set(pos.x, 0.02, pos.z);
    scorch.rotation.y = Math.random() * Math.PI;
    scorch.receiveShadow = true;
    this.scene.add(scorch);
    this.scorches.push(scorch);
    if (this.scorches.length > 40) this.scene.remove(this.scorches.shift()!);

    this.shakeTime = damageConfig.explosion.shakeSeconds;
  }

  /** Continuous emitter (engine smoke, fire, tire smoke). Attach `.emitter` to a car; drive `.rate.value`. */
  emitter(kind: 'smoke' | 'blackSmoke' | 'fire' | 'tire'): Emitter {
    const rate = new ConstantValue(0);
    const presets = {
      smoke: { life: [1.5, 2.6], speed: [0.5, 1.5], size: [0.5, 0.9], color: [0.55, 0.55, 0.55, 0.55], mat: MAT.smoke, rise: 1.6, from: c3(0.6, 0.6, 0.6), to: c3(0.75, 0.75, 0.75), g: [0.6, 2.4] },
      blackSmoke: { life: [1.8, 3], speed: [0.6, 1.8], size: [0.6, 1.1], color: [0.08, 0.08, 0.08, 0.75], mat: MAT.smoke, rise: 2, from: c3(0.08, 0.08, 0.08), to: c3(0.18, 0.18, 0.18), g: [0.6, 2.8] },
      fire: { life: [0.3, 0.7], speed: [1, 2.5], size: [0.5, 0.9], color: [1, 0.6, 0.2, 1], mat: MAT.fire, rise: 4, from: c3(1, 0.85, 0.4), to: c3(0.8, 0.15, 0.02), g: [1, 0.3] },
      tire: { life: [2, 3], speed: [0.3, 1.2], size: [0.6, 1], color: [0.85, 0.85, 0.85, 0.35], mat: MAT.smoke, rise: 0.4, from: c3(0.9, 0.9, 0.9), to: c3(0.95, 0.95, 0.95), g: [0.5, 3] },
    } as const;
    const p = presets[kind];
    const system = new ParticleSystem({
      duration: 1, looping: true, worldSpace: true,
      startLife: new IntervalValue(p.life[0], p.life[1]), startSpeed: new IntervalValue(p.speed[0], p.speed[1]), startSize: new IntervalValue(p.size[0], p.size[1]),
      startColor: new ConstantColor(new QV4(p.color[0], p.color[1], p.color[2], p.color[3])), emissionOverTime: rate,
      shape: new SphereEmitter({ radius: kind === 'tire' ? 0.2 : 0.35 }), material: p.mat, renderMode: RenderMode.BillBoard,
    });
    system.addBehavior(new ApplyForce(new QV3(0, 1, 0), new ConstantValue(p.rise)));
    system.addBehavior(grow(p.g[0], p.g[1]));
    system.addBehavior(new ColorOverLife(new Gradient([[p.from, 0], [p.to, 1]], [[p.color[3], 0], [0, 1]])));
    this.batch.addSystem(system);
    return { emitter: system.emitter, rate, system };
  }

  removeEmitter(e: Emitter) {
    e.system.endEmit();
    setTimeout(() => { e.emitter.removeFromParent(); this.batch.deleteSystem(e.system); }, 4000);
  }

  /**
   * While loading: set off a real explosion, glass, sparks, dust and every car emitter at `at`, where the loading
   * screen hides them, then clear them away after a few frames. Compiling shaders isn't enough: the GPU driver only
   * finishes the job the first time something is drawn, and doing that mid-game freezes the frame.
   */
  warmUp(at: THREE.Vector3) {
    const systems: ParticleSystem[] = [];
    this.capture = systems;
    this.explosion(at);
    this.glass(at);
    this.sparks(at, UP);
    this.dust(at);
    this.capture = undefined;
    const emitters = (['smoke', 'blackSmoke', 'fire', 'tire'] as const).map((k) => {
      const e = this.emitter(k);
      e.rate.value = 200;
      e.emitter.position.copy(at);
      this.scene.add(e.emitter);
      return e;
    });
    this.warming = { frames: 20, done: () => {
      for (const ps of [...systems, ...emitters.map((e) => e.system)]) { ps.emitter.removeFromParent(); this.batch.deleteSystem(ps); }
      for (const r of this.rings) this.scene.remove(r.mesh);
      this.rings = [];
      this.flashes = [];
      this.scene.remove(this.scorches.pop()!);
      this.shakeTime = 0;
    } };
  }

  update(dt: number) {
    if (this.warming && --this.warming.frames <= 0) { this.warming.done(); this.warming = undefined; }
    this.batch.update(dt);
    for (const f of this.flashes) {
      f.t += dt;
      const k = Math.max(0, 1 - f.t / f.life);
      if (k > 0) this.glows.add(f.pos, 0xffa040, f.peak * k * k * (0.8 + Math.random() * 0.4), f.range, 1.6);
    }
    this.flashes = this.flashes.filter((f) => f.t < f.life);
    this.glows.flush();
    for (const r of this.rings) {
      r.t += dt;
      const k = r.t / r.life;
      r.mesh.scale.setScalar(1 + k * r.size);
      (r.mesh.material as THREE.MeshBasicMaterial).opacity = (1 - k) * 0.8;
    }
    this.rings = this.rings.filter((r) => (r.t < r.life ? true : (this.scene.remove(r.mesh), false)));
    this.shakeTime = Math.max(0, this.shakeTime - dt);
    this.shake = this.shakeTime > 0 ? damageConfig.explosion.shakeAmount * (this.shakeTime / damageConfig.explosion.shakeSeconds) : 0;
  }
}
