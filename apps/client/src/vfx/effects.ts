import { TireTracks } from './tireTracks.ts';
import * as THREE from 'three';
import { damageConfig, type MapDef } from '@smashhole/shared';
import type { Rapier, RAPIER } from '../sim/world.ts';
import { GlowPool } from './glow.ts';
import { scorchTexture } from './particleArt.ts';
import { MAX_PARTICLES, ParticleBatch, ParticleStyle, type Particle } from './particleBatch.ts';

type Kind = 'smoke' | 'blackSmoke' | 'fire' | 'tire' | 'dirt' | 'hazardFire';
type Range = readonly [number, number];
const rand = (min: number, max: number) => min + (max - min) * Math.random();
const range = ([min, max]: Range) => rand(min, max);
const SOOT = new THREE.Color(0x53565a);
const WHITE_SMOKE = new THREE.Color(0x9facae);
const RUBBER_SMOKE = new THREE.Color(0xc4c1bb);
const SPARK = new THREE.Color(3.15, 1.35, 0.38);
const FLAME = new THREE.Color(1, 1, 1);
const BREAK_DUST = new THREE.Color(0xa09281);
const UP = new THREE.Vector3(0, 1, 0);
const DOWN = new THREE.Vector3(0, -1, 0);
const FACE = new THREE.Vector3(0, 0, 1);
const NO_FLOOR = -1e6;
const SHARD_LIMIT = 128;
const SCORCH_LIMIT = 32;

interface Preset {
  style: ParticleStyle;
  color: THREE.Color;
  life: Range;
  size: Range;
  growth: number;
  opacity: number;
  spread: number;
  speed: Range;
  rise: number;
  drag: number;
  stretch: number;
}

const smoke: Preset = {
  style: ParticleStyle.Smoke, color: WHITE_SMOKE, life: [1.45, 2.8], size: [0.76, 1.18], growth: 1.95,
  opacity: 0.37, spread: 0.24, speed: [0.3, 0.85], rise: 0.78, drag: 1.26, stretch: 1.07,
};
const blackSmoke: Preset = {
  ...smoke, color: SOOT, life: [2.5, 4.8], size: [1, 1.6], opacity: 0.58, rise: 1.6, spread: 0.34,
};
const fire: Preset = {
  style: ParticleStyle.Flame, color: FLAME, life: [0.26, 0.79], size: [0.62, 1.42], growth: 0.25,
  opacity: 0.92, spread: 0.26, speed: [0.32, 1.75], rise: 4.5, drag: 1.35, stretch: 1.65,
};
const tire: Preset = {
  ...smoke, color: RUBBER_SMOKE, life: [1.4, 2.75], size: [0.65, 1.1], opacity: 0.36,
  growth: 2.5, spread: 0.18, rise: 0.4, stretch: 0.76, drag: 2.35,
};
const trackDust: Preset = {
  ...tire, life: [1.32, 2.9], size: [0.72, 1.28], opacity: 0.4, growth: 3.2,
  spread: 0.25, speed: [0.25, 0.95], rise: 0.65, stretch: 0.81, drag: 1.75,
};
const hazardFire: Preset = {
  ...fire, life: [0.48, 1.07], size: [1.04, 1.9], growth: 0.35, spread: 0.49, stretch: 1.76, rise: 5,
};
const flashFire: Preset = {
  ...fire, life: [0.26, 0.9], size: [1.34, 2.9], spread: 0.68, speed: [3.8, 9.7], rise: 3.5, drag: 2.8,
  growth: 0.75, stretch: 1.14,
};
const blastSmoke: Preset = {
  ...blackSmoke, life: [3.1, 5.1], size: [1.3, 2.9], spread: 0.82, speed: [1.5, 5.5], rise: 1.55,
  growth: 1.75, drag: 1.45,
};
const blastDust: Preset = {
  ...trackDust, life: [0.9, 2.1], size: [0.7, 1.8], spread: 0.9, speed: [2.6, 8.9], opacity: 0.54, stretch: 0.64,
  rise: 0.27,
};
const sparks: Preset = {
  style: ParticleStyle.Spark, color: SPARK, life: [0.18, 0.57], size: [0.023, 0.069], growth: -0.58,
  opacity: 1, spread: 0.075, speed: [5, 16], rise: -12, drag: 0.7, stretch: 1.9,
};
const blastSparks: Preset = { ...sparks, life: [0.24, 1.08], speed: [8, 24], size: [0.029, 0.093], spread: 0.42 };

/** Clods thrown off a spinning wheel; tinted per surface through Emitter.tint. */
const dirt: Preset = {
  ...tire, life: [0.4, 0.9], size: [0.15, 0.3], growth: -0.4, opacity: 1, spread: 0.1, speed: [2, 5], rise: -9.8, drag: 0.4, stretch: 1,
};
const presets: Record<Kind, Preset> = { smoke, blackSmoke, fire, tire, dirt, hazardFire };
const groundPalette: Record<string, number> = {
  'the-pit': 0xab8b6c,
  'stunt-quarry': 0xb6a087,
  'quarry-pit': 0xab896a,
  junkyard: 0x8f7d65,
  suburbia: 0x9a8969,
};

interface Surface { point: THREE.Vector3; normal: THREE.Vector3 }
interface Flash { pos: THREE.Vector3; age: number; intensity: number; range: number }
interface FireSource { position: THREE.Vector3; fire: Emitter; smoke?: Emitter; phase: number; reach: number }
interface Shard {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  angles: THREE.Euler;
  spin: THREE.Vector3;
  dimensions: THREE.Vector3;
  color: THREE.Color;
  floor: number;
  life: number;
  demo: boolean;
}
export interface Emitter { emitter: THREE.Object3D; rate: { value: number }; /** Set the particle tint (hex string). */ tint: (hex: string) => void }
interface Source {
  emitter: Emitter;
  kind: Kind;
  position: THREE.Vector3;
  fraction: number;
  ready: boolean;
  color?: THREE.Color;
}

export class Effects {
  shake = 0;
  readonly glows: GlowPool;
  private shakeTime = 0;
  private readonly scene: THREE.Scene;
  private readonly batch: ParticleBatch;
  private readonly particles: Particle[] = [];
  private readonly pool: Particle[] = [];
  private readonly shards: Shard[] = [];
  private readonly shardBatch: THREE.InstancedMesh;
  private readonly dummy = new THREE.Object3D();
  private readonly sources = new Map<Emitter, Source>();
  private readonly flashes: Flash[] = [];
  private readonly scorches: THREE.Mesh[] = [];
  private readonly scorchGeometry = new THREE.PlaneGeometry(1, 1);
  private readonly scorchMat = new THREE.MeshStandardMaterial({
    map: scorchTexture(), transparent: true, depthWrite: false, polygonOffset: true,
    polygonOffsetFactor: -3, polygonOffsetUnits: -3, roughness: 1,
  });
  private readonly trackColor = new THREE.Color();
  private readonly at = new THREE.Vector3();
  private readonly direction = new THREE.Vector3();
  private readonly carry = new THREE.Vector3();
  private readonly thrown = new THREE.Vector3();
  private readonly sparkAxis = new THREE.Vector3();
  private readonly sparkAcross = new THREE.Vector3();
  private readonly sparkUp = new THREE.Vector3();
  private fireSources: FireSource[] = [];
  private fireRayAt = 0;
  private mapPhysics?: { world: RAPIER.World; R: Rapier };
  private _looseSurface = false;
  private roads: MapDef['blocks'] = [];
  readonly tracks: TireTracks;
  allowTracks = false;
  private time = 0;
  private demoFrames = 0;
  private demoScorch?: THREE.Mesh;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.tracks = new TireTracks(scene);
    this.batch = new ParticleBatch(scene);
    this.glows = new GlowPool(scene);
    const geometry = new THREE.TetrahedronGeometry(0.78);
    const material = new THREE.MeshStandardMaterial({ roughness: 0.69, metalness: 0.42, flatShading: true });
    this.shardBatch = new THREE.InstancedMesh(geometry, material, SHARD_LIMIT);
    this.shardBatch.name = 'Flying glass, metal and grit';
    this.shardBatch.count = 0;
    this.shardBatch.frustumCulled = false;
    this.shardBatch.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.shardBatch.setColorAt(0, FLAME);
    this.shardBatch.instanceColor!.setUsage(THREE.DynamicDrawUsage);
    scene.add(this.shardBatch);
  }

  get looseSurface() { return this._looseSurface; }

  looseAt(x: number, z: number) {
    return this._looseSurface && !this.roads.some(({ center, half }) =>
      Math.abs(x - center[0]) <= half[0] && Math.abs(z - center[2]) <= half[2]);
  }

  setMap(map: MapDef, world: RAPIER.World, R: Rapier) {
    for (const source of this.fireSources) {
      this.removeEmitter(source.fire);
      if (source.smoke) this.removeEmitter(source.smoke);
    }
    for (const p of this.particles) this.pool.push(p);
    this.particles.length = 0;
    this.shards.length = 0;
    this.flashes.length = 0;
    this.shardBatch.count = 0;
    this.batch.update(this.particles);
    for (const scorch of this.scorches) scorch.removeFromParent();
    this.scorches.length = 0;
    this.demoScorch = undefined;
    for (const s of this.sources.values()) {
      s.fraction = 0;
      s.ready = false;
    }
    this.shake = this.shakeTime = 0;
    this.tracks.clear();
    this.allowTracks = !map.plate && !map.terrain; // deformable terrain paints its own tracks
    this.roads = map.id === 'suburbia' ? map.blocks.filter(b => b.half[1] < .03 && Math.max(b.half[0], b.half[2]) > 130) : [];
    this._looseSurface = map.id in groundPalette;
    this.trackColor.setHex(groundPalette[map.id] ?? 0x9e8e7d);
    this.mapPhysics = { world, R };
    this.fireRayAt = this.time + 0.15;
    this.fireSources = [];
    for (const hazard of map.hazards) {
      if (hazard.cause !== 'fire') continue;
      const [, halfY, halfZ] = hazard.half;
      const rotation = new THREE.Euler(...hazard.rot);
      const xCount = Math.min(5, Math.max(2, Math.ceil(hazard.half[0] / 2)));
      const zCount = Math.min(3, Math.max(2, Math.ceil(halfZ / 2.5)));
      for (let x = 0; x < xCount; x++) for (let z = 0; z < zCount; z++) {
        const spreadX = (x + 0.5 + 0.2 * Math.sin(x * 8 + z * 4)) / xCount;
        const spreadZ = (z + 0.5 + 0.22 * Math.cos(x * 7 + z * 2)) / zCount;
        const position = new THREE.Vector3((spreadX * 2 - 1) * hazard.half[0], -halfY, (spreadZ * 2 - 1) * halfZ)
          .applyEuler(rotation).add(new THREE.Vector3(...hazard.center));
        const flame = this.emitter('hazardFire');
        const plume = (x + z) % 3 === 0 ? this.emitter('blackSmoke') : undefined;
        this.scene.add(flame.emitter);
        if (plume) this.scene.add(plume.emitter);
        this.fireSources.push({ position, fire: flame, smoke: plume, phase: x * 4.27 + z * 2.06, reach: halfY * 2 + 1.6 });
      }
    }
  }

  particleCount() { return this.particles.length + this.shards.length; }

  private ground(pos: THREE.Vector3, lift: number, depth: number): Surface | undefined {
    if (!this.mapPhysics) return undefined;
    const { world, R } = this.mapPhysics;
    const ray = new R.Ray({ x: pos.x, y: pos.y + lift, z: pos.z }, DOWN);
    const hit = world.castRayAndGetNormal(ray, depth, false, R.QueryFilterFlags.ONLY_FIXED);
    if (!hit || hit.normal.y < 0.35) return undefined;
    return { point: new THREE.Vector3().copy(ray.pointAt(hit.timeOfImpact)), normal: new THREE.Vector3().copy(hit.normal) };
  }

  private spawn(preset: Preset, pos: THREE.Vector3, scale: number, heading = UP, floor = NO_FLOOR, carry?: THREE.Vector3, color = preset.color) {
    if (this.particles.length >= MAX_PARTICLES) return;
    const p = this.pool.pop() ?? {
      position: new THREE.Vector3(), velocity: new THREE.Vector3(), tint: new THREE.Color(), depth: 0,
    } as Particle;
    p.position.copy(pos);
    p.position.x += rand(-1, 1) * preset.spread * scale;
    p.position.y += rand(-0.5, 0.65) * preset.spread * scale;
    p.position.z += rand(-1, 1) * preset.spread * scale;
    p.velocity.copy(heading).multiplyScalar(range(preset.speed) * scale);
    if (carry) p.velocity.add(carry);
    p.tint.copy(color).multiplyScalar(rand(0.78, 1.13));
    p.style = preset.style;
    p.life = range(preset.life);
    p.age = 0;
    p.size = range(preset.size) * scale;
    p.growth = preset.growth;
    p.opacity = preset.opacity;
    p.rise = preset.rise;
    p.drag = preset.drag;
    p.seed = Math.random();
    p.rotation = preset.style === ParticleStyle.Smoke ? rand(0, Math.PI * 2) : rand(-0.19, 0.19);
    p.spin = preset.style === ParticleStyle.Smoke ? rand(-0.78, 0.78) : rand(-0.29, 0.29);
    p.stretch = preset.stretch * rand(0.83, 1.17);
    p.floor = floor;
    this.particles.push(p);
  }

  sparks(pos: THREE.Vector3, dir: THREE.Vector3, count = 20) {
    const n = Math.min(80, Math.round(count));
    const axis = this.sparkAxis.copy(dir.lengthSq() > 0 ? dir : UP).normalize();
    const across = this.sparkAcross.crossVectors(axis, Math.abs(axis.y) > 0.85 ? FACE : UP).normalize();
    const upwards = this.sparkUp.crossVectors(axis, across);
    for (let i = 0; i < n; i++) {
      const angle = rand(0, Math.PI * 2);
      const spread = Math.sqrt(Math.random()) * 0.98;
      this.direction.copy(axis).addScaledVector(across, Math.cos(angle) * spread)
        .addScaledVector(upwards, Math.sin(angle) * spread).addScaledVector(UP, 0.2).normalize();
      this.spawn(sparks, pos, 1, this.direction);
    }
  }

  private fragments(pos: THREE.Vector3, count: number, scale: number, glass: boolean, floor: number) {
    for (let i = 0; i < count && this.shards.length < SHARD_LIMIT; i++) {
      const edge = rand(0.031, glass ? 0.115 : 0.23) * scale;
      const v = glass ? 5.8 : 10;
      const color = new THREE.Color(glass ? 0xa8c7c7 : i % 3 === 0 ? 0x82776a : 0x4a4641).multiplyScalar(rand(0.75, 1.3));
      this.shards.push({
        pos: pos.clone().add(new THREE.Vector3(rand(-0.45, 0.45), rand(0, 0.45), rand(-0.45, 0.45))),
        vel: new THREE.Vector3(rand(-v, v), rand(1.8, v * 0.75), rand(-v, v)).multiplyScalar(scale),
        dimensions: new THREE.Vector3(edge, edge * rand(0.14, 0.59), edge * rand(0.63, 1.6)),
        angles: new THREE.Euler(rand(-3, 3), rand(-3, 3), rand(-3, 3)), spin: new THREE.Vector3(rand(-18, 18), rand(-13, 13), rand(-16, 16)),
        floor, color, life: rand(0.85, 2.55), demo: false,
      });
    }
  }

  glass(pos: THREE.Vector3, count = 40) {
    const floor = this.ground(pos, 0.25, 3.5)?.point.y ?? NO_FLOOR;
    this.fragments(pos, Math.min(SHARD_LIMIT, Math.round(count)), 1, true, floor);
  }

  dust(pos: THREE.Vector3, count = 40) {
    const floor = this.ground(pos, 0.65, 4)?.point.y ?? NO_FLOOR;
    for (let i = 0; i < Math.min(75, Math.round(count)); i++) {
      this.direction.set(rand(-1, 1), rand(0.12, 0.45), rand(-1, 1)).normalize();
      this.spawn(blastDust, pos, 0.76, this.direction, floor, undefined, BREAK_DUST);
    }
  }

  private addScorch(surface: Surface, size: number) {
    const scorch = new THREE.Mesh(this.scorchGeometry, this.scorchMat);
    scorch.name = 'Blast soot';
    scorch.position.copy(surface.point).addScaledVector(surface.normal, 0.018);
    scorch.quaternion.setFromUnitVectors(FACE, surface.normal);
    scorch.rotateZ(rand(0, Math.PI * 2));
    scorch.scale.set(size, size * rand(0.78, 0.97), 1);
    scorch.receiveShadow = true;
    this.scene.add(scorch);
    this.scorches.push(scorch);
    if (this.scorches.length > SCORCH_LIMIT) this.scorches.shift()!.removeFromParent();
    return scorch;
  }

  explosion(pos: THREE.Vector3, scale = 1) {
    scale = THREE.MathUtils.clamp(scale, 0.3, 2.7);
    const ground = this.ground(pos, 0.3, 4.3);
    const floor = ground?.point.y ?? NO_FLOOR;
    for (let i = 0; i < Math.round(58 * scale); i++) {
      this.direction.set(rand(-1, 1), rand(-0.24, 1.05), rand(-1, 1)).normalize();
      this.spawn(flashFire, pos, scale, this.direction, floor);
    }
    this.at.copy(pos).y += 0.45 * scale;
    for (let i = 0; i < Math.round(46 * scale); i++) {
      this.direction.set(rand(-0.85, 0.85), rand(0.32, 1), rand(-0.85, 0.85)).normalize();
      this.spawn(blastSmoke, this.at, scale, this.direction, floor);
    }
    for (let i = 0; i < Math.round(59 * scale); i++) {
      this.direction.set(rand(-1, 1), rand(0.08, 1.1), rand(-1, 1)).normalize();
      this.spawn(blastSparks, pos, Math.sqrt(scale), this.direction, floor);
    }
    if (ground && pos.y - floor < 2.6) {
      this.at.copy(ground.point).y += 0.22;
      for (let i = 0; i < Math.round(34 * scale); i++) {
        this.direction.set(rand(-1, 1), rand(-0.015, 0.19), rand(-1, 1)).normalize();
        this.spawn(blastDust, this.at, scale, this.direction, floor, undefined, this._looseSurface ? this.trackColor : BREAK_DUST);
      }
      this.addScorch(ground, 5.4 * scale);
    }
    this.fragments(pos, Math.round(17 * scale), scale, false, floor);
    this.flashes.push({ pos: pos.clone().addScaledVector(UP, 0.75 * scale), age: 0, intensity: 690 * scale, range: 34 * scale });
    if (this.flashes.length > 14) this.flashes.shift();
    this.shakeTime = damageConfig.explosion.shakeSeconds;
  }

  emitter(kind: Kind): Emitter {
    const emitter: Emitter = { emitter: new THREE.Object3D(), rate: { value: 0 }, tint: (hex) => { (source.color ??= new THREE.Color()).set(hex); } };
    const source: Source = { emitter, kind, position: new THREE.Vector3(), fraction: 0, ready: false };
    this.sources.set(emitter, source);
    return emitter;
  }

  removeEmitter(e: Emitter) {
    e.emitter.removeFromParent();
    this.sources.delete(e);
  }

  private emit(dt: number) {
    for (const s of this.sources.values()) {
      const rate = s.emitter.rate.value;
      if (rate <= 0) {
        s.ready = false;
        continue;
      }
      s.emitter.emitter.getWorldPosition(this.at);
      if (!s.ready || s.position.distanceToSquared(this.at) > (3 + 80 * dt) ** 2) s.position.copy(this.at);
      s.ready = true;
      const isTire = s.kind === 'tire';
      this.carry.subVectors(this.at, s.position).multiplyScalar((isTire ? 0.34 : 0.21) / Math.max(dt, 0.004));
      const loose = isTire && this.looseAt(this.at.x, this.at.z);
      const preset = loose ? trackDust : presets[s.kind];
      const color = loose ? this.trackColor : s.color ?? preset.color;
      const isDirt = s.kind === 'dirt';
      if (isDirt) s.emitter.emitter.getWorldDirection(this.thrown);
      s.fraction += Math.min(110, rate) * dt;
      const count = Math.floor(s.fraction);
      s.fraction -= count;
      const floor = isTire || isDirt ? this.at.y - 0.06 : s.kind === 'hazardFire' ? this.at.y - 0.14 : NO_FLOOR;
      if (this.particles.length < MAX_PARTICLES - 420) {
        for (let i = 0; i < count; i++) {
          if (isDirt) this.direction.set(rand(-0.5, 0.5), rand(-0.3, 0.5), rand(-0.5, 0.5)).add(this.thrown).normalize();
          else this.direction.set(rand(-0.8, 0.8), isTire ? rand(0.08, 0.62) : rand(0.54, 1), rand(-0.8, 0.8)).normalize();
          this.dummy.position.lerpVectors(s.position, this.at, (i + 1) / count);
          this.spawn(preset, this.dummy.position, 1, this.direction, floor, this.carry, color);
        }
      }
      s.position.copy(this.at);
    }
  }

  private updateHazards() {
    if (this.time >= this.fireRayAt) {
      for (const source of this.fireSources) {
        const ground = this.ground(source.position, source.reach, source.reach + 2.4);
        if (ground) source.position.copy(ground.point);
      }
      this.fireRayAt = Infinity;
    }
    for (const source of this.fireSources) {
      const t = this.time;
      const brightness = 0.63 + 0.3 * Math.sin(t * 5.7 + source.phase) + 0.14 * Math.sin(t * 12.8 + source.phase);
      source.fire.emitter.position.copy(source.position).y += 0.24;
      source.fire.rate.value = 11 + brightness * 19;
      if (source.smoke) {
        source.smoke.emitter.position.copy(source.position).y += 0.89;
        source.smoke.rate.value = 5 + brightness * 9;
      }
    }
    const middle = this.fireSources[Math.floor(this.fireSources.length / 2)];
    if (middle) this.glows.add(middle.fire.emitter.position, 0xff791e, 58 + 24 * Math.sin(this.time * 11), 10);
  }

  private moveParticles(dt: number) {
    let kept = 0;
    for (const p of this.particles) {
      p.age += dt;
      if (p.age >= p.life) { this.pool.push(p); continue; }
      p.velocity.multiplyScalar(Math.exp(-p.drag * dt));
      p.velocity.y += p.rise * dt;
      if (p.style === ParticleStyle.Smoke) {
        const t = this.time * 3.3 + p.seed * 19;
        p.velocity.x += (0.66 + 0.88 * Math.sin(t + p.position.z * 0.46)) * dt;
        p.velocity.z += (0.25 + 0.8 * Math.cos(t + p.position.x * 0.28)) * dt;
      }
      p.position.addScaledVector(p.velocity, dt);
      if (p.position.y < p.floor) {
        p.position.y = p.floor + 0.035;
        p.velocity.y = Math.abs(p.velocity.y) * (p.style === ParticleStyle.Spark ? 0.43 : 0.19);
      }
      this.particles[kept++] = p;
    }
    this.particles.length = kept;
    this.batch.update(this.particles);
  }

  private moveShards(dt: number) {
    let kept = 0;
    for (const s of this.shards) {
      s.life -= dt;
      if (s.life <= 0) continue;
      s.vel.y -= 10.8 * dt;
      s.vel.multiplyScalar(Math.exp(-dt * 0.49));
      s.pos.addScaledVector(s.vel, dt);
      if (s.pos.y < s.floor + s.dimensions.y) {
        s.pos.y = s.floor + s.dimensions.y;
        s.vel.y = Math.abs(s.vel.y) * 0.32;
        s.vel.x *= 0.64;
        s.vel.z *= 0.64;
        s.spin.multiplyScalar(0.68);
      }
      s.angles.set(s.angles.x + s.spin.x * dt, s.angles.y + s.spin.y * dt, s.angles.z + s.spin.z * dt);
      this.dummy.position.copy(s.pos);
      this.dummy.rotation.copy(s.angles);
      this.dummy.scale.copy(s.dimensions).multiplyScalar(Math.min(1, s.life * 5));
      this.dummy.updateMatrix();
      this.shardBatch.setMatrixAt(kept, this.dummy.matrix);
      this.shardBatch.setColorAt(kept, s.color);
      this.shards[kept++] = s;
    }
    this.shards.length = kept;
    this.shardBatch.count = kept;
    if (kept) {
      this.shardBatch.instanceMatrix.needsUpdate = true;
      this.shardBatch.instanceColor!.needsUpdate = true;
    }
  }

  /** Draw each material while the existing loading screen hides the frame. */
  warmUp(at: THREE.Vector3) {
    const first = this.particles.length;
    const firstShard = this.shards.length;
    const firstFlash = this.flashes.length;
    const lastScorch = this.scorches.at(-1);
    this.explosion(at);
    this.dust(at);
    this.glass(at);
    for (let i = first; i < this.particles.length; i++) this.particles[i]!.life = Math.min(this.particles[i]!.life, 0.28);
    for (let i = firstShard; i < this.shards.length; i++) this.shards[i]!.demo = true;
    this.flashes.length = firstFlash;
    this.shakeTime = 0;
    const scorch = this.scorches.at(-1);
    this.demoScorch = scorch !== lastScorch ? scorch : this.addScorch({ point: at, normal: UP }, 2.5);
    this.demoFrames = 20;
  }

  update(dt: number) {
    dt = THREE.MathUtils.clamp(dt, 0, 0.05);
    this.time += dt;
    if (this.demoFrames > 0 && --this.demoFrames === 0) {
      for (const s of this.shards) if (s.demo) s.life = 0;
      if (this.demoScorch) {
        this.demoScorch.removeFromParent();
        const index = this.scorches.indexOf(this.demoScorch);
        if (index >= 0) this.scorches.splice(index, 1);
        this.demoScorch = undefined;
      }
    }
    this.updateHazards();
    this.emit(dt);
    this.moveParticles(dt);
    this.moveShards(dt);
    let kept = 0;
    for (const f of this.flashes) {
      f.age += dt;
      if (f.age >= 0.42) continue;
      this.glows.add(f.pos, 0xffac58, f.intensity * Math.exp(-f.age * 15.5), f.range, 1.8);
      this.flashes[kept++] = f;
    }
    this.flashes.length = kept;
    this.glows.flush();
    this.shakeTime = Math.max(0, this.shakeTime - dt);
    this.shake = this.shakeTime > 0 ? damageConfig.explosion.shakeAmount * (this.shakeTime / damageConfig.explosion.shakeSeconds) : 0;
  }
}
