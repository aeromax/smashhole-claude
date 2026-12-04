import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import { mutatorsConfig, type MapDef } from '@smashhole/shared';
import type { Rapier } from '../sim/world.ts';

const C = mutatorsConfig.mutators;

/** Same bumper spots on every client: a seeded scatter that keeps clear of spawns and solid blocks. */
export function bumperSpots(map: MapDef, count: number, radius: number): [number, number][] {
  let seed = [...map.id].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);
  const rnd = () => { seed = (seed + 0x6d2b79f5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const extent = map.ground ? map.ground.size * 0.4 : 45;
  const out: [number, number][] = [];
  for (let tries = 0; out.length < count && tries < count * 200; tries++) {
    const x = (rnd() * 2 - 1) * extent, z = (rnd() * 2 - 1) * extent, clear = radius + 3;
    // Only blocks that reach into the bumper's 0–2 m band: floor slabs and upper decks don't get in the way.
    const hitsBlock = map.blocks.some((b) => b.solid && b.center[1] + b.half[1] > 0.3 && b.center[1] - b.half[1] < 2 && Math.abs(x - b.center[0]) < b.half[0] + clear && Math.abs(z - b.center[2]) < b.half[2] + clear);
    const nearSpawn = map.spawns.some((s) => Math.hypot(x - s.position[0], z - s.position[2]) < 12);
    const nearOther = out.some(([ox, oz]) => Math.hypot(x - ox, z - oz) < radius * 3);
    if (!hitsBlock && !nearSpawn && !nearOther) out.push([x, z]);
  }
  return out;
}

/** Pinball bumpers, oil puddles and fog: the mutators that put things in the world. */
export class MutatorView {
  private readonly R: Rapier;
  private readonly world: RAPIER.World;
  private readonly scene: THREE.Scene;
  private readonly bumpers: { x: number; z: number; mesh: THREE.Mesh; body: RAPIER.RigidBody }[] = [];
  private bumperMap = '';
  private readonly puddles: { x: number; z: number; until: number; mesh: THREE.Mesh }[] = [];
  private readonly baseFog: THREE.Fog | THREE.FogExp2 | null;
  private readonly fog = new THREE.FogExp2(0xb9c8d6, C['fog-of-shame'].density);
  private readonly bumperMat = new THREE.MeshStandardMaterial({ color: 0xff2d95, emissive: 0xff2d95, emissiveIntensity: 0.6, roughness: 0.3 });
  private readonly puddleMat = new THREE.MeshStandardMaterial({ color: 0x050505, roughness: 0.05, metalness: 0.6, transparent: true, opacity: 0.88 });
  private readonly flung = new Map<number, number>();

  constructor(R: Rapier, world: RAPIER.World, scene: THREE.Scene) { this.R = R; this.world = world; this.scene = scene; this.baseFog = scene.fog; }

  setFog(on: boolean) { this.scene.fog = on ? this.fog : this.baseFog; }

  /** Bumpers for `map` when on; rebuilt if the map changed. */
  setPinball(on: boolean, map: MapDef) {
    const want = on ? map.id : '';
    if (want === this.bumperMap) return;
    this.clearBumpers();
    this.bumperMap = want;
    if (!on) return;
    const { count, radius } = C.pinball;
    for (const [x, z] of bumperSpots(map, count, radius)) {
      const body = this.world.createRigidBody(this.R.RigidBodyDesc.fixed().setTranslation(x, 0, z));
      this.world.createCollider(this.R.ColliderDesc.cylinder(1, radius).setTranslation(0, 1, 0).setRestitution(1).setFriction(0.1), body);
      const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, 2, 24), this.bumperMat);
      mesh.position.set(x, 1, z);
      mesh.castShadow = true;
      this.scene.add(mesh);
      this.bumpers.push({ x, z, mesh, body });
    }
  }
  get bumperCount() { return this.bumpers.length; }

  /** The direction to fling a car at (x, z) if it just hit a bumper (and its cooldown is up), else null. */
  bump(x: number, z: number, now: number, key = 0): [number, number] | null {
    for (const [i, b] of this.bumpers.entries()) {
      const d = Math.hypot(x - b.x, z - b.z);
      if (d > C.pinball.radius + 2.2 || now < (this.flung.get(key * 100 + i) ?? 0)) continue;
      this.flung.set(key * 100 + i, now + C.pinball.cooldownSeconds * 1000);
      b.mesh.scale.setScalar(1.25);
      return [(x - b.x) / (d || 1), (z - b.z) / (d || 1)];
    }
    return null;
  }

  addPuddle(x: number, z: number, now: number) {
    const mesh = new THREE.Mesh(new THREE.CircleGeometry(C['oil-slicks'].radius, 24), this.puddleMat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(x, 0.03, z);
    this.scene.add(mesh);
    this.puddles.push({ x, z, until: now + C['oil-slicks'].puddleSeconds * 1000, mesh });
  }
  inPuddle(x: number, z: number) { return this.puddles.some((p) => Math.hypot(x - p.x, z - p.z) < C['oil-slicks'].radius); }
  get puddleCount() { return this.puddles.length; }

  update(now: number) {
    for (const b of this.bumpers) b.mesh.scale.setScalar(Math.max(1, b.mesh.scale.x - 0.02));
    for (let i = this.puddles.length - 1; i >= 0; i--) {
      if (now > this.puddles[i]!.until) { this.puddles[i]!.mesh.removeFromParent(); this.puddles[i]!.mesh.geometry.dispose(); this.puddles.splice(i, 1); }
    }
  }

  clearPuddles() { for (const p of this.puddles) { p.mesh.removeFromParent(); p.mesh.geometry.dispose(); } this.puddles.length = 0; }
  private clearBumpers() {
    for (const b of this.bumpers) { b.mesh.removeFromParent(); b.mesh.geometry.dispose(); this.world.removeRigidBody(b.body); }
    this.bumpers.length = 0;
    this.flung.clear();
  }
  dispose() { this.clearBumpers(); this.clearPuddles(); this.setFog(false); }
}
