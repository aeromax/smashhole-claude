import * as THREE from 'three';
import { batchPieces } from './render/carBatch.ts';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type RAPIER from '@dimforge/rapier3d-compat';
import {
  MSG, encodePropStates, expandProps, propsConfig as C,
  type MapDef, type PropBrokenMsg, type PropInfo, type PropOwnerMsg, type PropPose, type PropsSnapshot, type PropType,
} from '@smashhole/shared';
import type { GameCtx } from './car.ts';
import { wallFacade } from './render/suburbia.ts';
import { makePropArt } from './render/propArt.ts';

// Client side of world destruction. Every client builds every prop; who simulates a moving prop is the server's call:
// its owner runs it as a dynamic body and streams its state, everyone else follows it kinematically. Unowned props are
// dynamic and asleep. Fractured pieces are cosmetic and local (SPEC "Props and world objects").

type Explosive = Extract<PropType, { kind: 'explosive' }>;
interface Piece { geometry: THREE.BufferGeometry; offset: THREE.Vector3; hull: Float32Array; size: number }
interface Model { geometry: THREE.BufferGeometry; materials: THREE.Material[]; half: THREE.Vector3; center: THREE.Vector3; pieces: Piece[] }
export type PropAssets = Map<string, Model>;

const glbs = import.meta.glob('../../../content/props/*/*.glb', { query: '?url', import: 'default', eager: true }) as Record<string, string>;

/** One merged geometry (with a group per material) from every mesh under `root`, in root space. */
function merged(root: THREE.Object3D) {
  const geos: THREE.BufferGeometry[] = [], materials: THREE.Material[] = [];
  root.updateMatrixWorld(true);
  const inv = root.matrixWorld.clone().invert();
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const g = (o.geometry as THREE.BufferGeometry).clone().applyMatrix4(inv.clone().multiply(o.matrixWorld));
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
    geos.push(g.index ? g.toNonIndexed() : g);
    materials.push(o.material as THREE.Material);
  });
  return { geometry: mergeGeometries(geos, true), materials };
}

export async function loadPropAssets(): Promise<PropAssets> {
  const loader = new GLTFLoader();
  const out: PropAssets = new Map();
  const byModel = new Map<string, Record<string, string>>();
  for (const [path, url] of Object.entries(glbs)) {
    const [, model, file] = /props\/([^/]+)\/(\w+)\.glb$/.exec(path) ?? [];
    if (model && file) byModel.set(model, { ...byModel.get(model), [file]: url });
  }
  await Promise.all([...byModel].map(async ([model, files]) => {
    if (!files.intact || !files.pieces) return;
    const [intact, pieces] = await Promise.all([loader.loadAsync(files.intact), loader.loadAsync(files.pieces)]);
    const { geometry, materials } = merged(intact.scene);
    geometry.computeBoundingBox();
    const box = geometry.boundingBox!;
    out.set(model, {
      geometry, materials,
      half: box.getSize(new THREE.Vector3()).multiplyScalar(0.5), center: box.getCenter(new THREE.Vector3()),
      pieces: pieces.scene.children.map((node) => {
        const g = merged(node).geometry;
        g.computeBoundingBox();
        const s = g.boundingBox!.getSize(new THREE.Vector3());
        return { geometry: g, offset: node.position.clone(), hull: g.getAttribute('position')!.array as Float32Array, size: Math.max(s.x, s.y, s.z) };
      }),
    });
  }));
  return out;
}

interface Rt {
  info: PropInfo;
  body?: RAPIER.RigidBody;
  inst?: { mesh: THREE.InstancedMesh; i: number };
  broken: boolean;
  owner: string;
  follow?: { pose: PropPose; at: number };
  askedAt: number;
  reported: boolean;
  sentAsleep: boolean;
}

export interface PropNet { me(): string; send(type: string, msg: unknown): void; sendBytes(type: string, bytes: Uint8Array): void }

const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1), zero = new THREE.Vector3();
const yawQ = (yaw: number) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
const isMovable = (d: PropType) => d.kind === 'loose' || (d.kind === 'explosive' && !d.fixed && !d.hidden);

export class PropWorld {
  readonly rts: Rt[];
  readonly group = new THREE.Group();
  /** Called for each explosion so the game can push and damage the local car. */
  onExplode: (at: THREE.Vector3, ex: Explosive['explode'], by: string | null) => void = () => {};
  private readonly byBody = new Map<number, Rt>();
  private readonly ctx: GameCtx;
  private readonly net: PropNet;
  private readonly assets: PropAssets;
  private sendIn = 0;
  private dirty = new Set<THREE.InstancedMesh>();
  private readonly lastMatrix = new Map<Rt, THREE.Matrix4>();
  private readonly ownedArt: Array<{ geometry: THREE.BufferGeometry; material: THREE.Material }> = [];

  constructor(ctx: GameCtx, map: MapDef, assets: PropAssets, net: PropNet) {
    this.ctx = ctx; this.net = net; this.assets = assets;
    const { R, world } = ctx;
    this.rts = expandProps(map, C).map((info) => ({ info, broken: false, owner: '', askedAt: -1e9, reported: false, sentAsleep: false }));
    // One instanced mesh per prop type: a whole street of fences is one draw call.
    const byType = new Map<string, Rt[]>();
    for (const rt of this.rts) byType.set(rt.info.type, [...(byType.get(rt.info.type) ?? []), rt]);
    for (const [, list] of byType) {
      const d = list[0]!.info.def;
      if (d.kind === 'explosive' && d.hidden) continue;
      let geo: THREE.BufferGeometry, mat: THREE.Material | THREE.Material[];
      if (d.kind === 'breakable') {
        const m = assets.get(d.model);
        if (!m) { console.warn(`No model for prop ${d.model}`); continue; }
        if (map.id === 'suburbia' && d.model === 'wall') {
          const art = wallFacade(m.geometry);
          geo = art.geometry; mat = art.material;
          this.ownedArt.push(art);
        } else { geo = m.geometry; mat = m.materials; }
      } else {
        const art = makePropArt(list[0]!.info.type, d);
        geo = art.geometry; mat = art.material;
        this.ownedArt.push(art);
      }
      const mesh = new THREE.InstancedMesh(geo, mat, list.length);
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      this.group.add(mesh);
      list.forEach((rt, i) => { rt.inst = { mesh, i }; });
    }
    for (const rt of this.rts) {
      const { def: d, position: [x, y, z], yaw } = rt.info;
      let body: RAPIER.RigidBody | undefined;
      if (d.kind === 'breakable') {
        const m = assets.get(d.model);
        if (!m) continue;
        body = world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(x, y, z).setRotation(yawQ(yaw)));
        world.createCollider(R.ColliderDesc.cuboid(m.half.x, m.half.y, m.half.z).setTranslation(m.center.x, m.center.y, m.center.z).setFriction(0.6), body);
      } else if (d.kind === 'pad') {
        body = world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(x, y + d.size[1] / 2, z).setRotation(yawQ(yaw)));
        world.createCollider(R.ColliderDesc.cuboid(d.size[0] / 2, d.size[1] / 2, d.size[2] / 2).setFriction(1), body);
      } else if (!(d.kind === 'explosive' && d.hidden)) {
        const fixed = d.kind === 'explosive' && d.fixed;
        const desc = fixed ? R.RigidBodyDesc.fixed() : R.RigidBodyDesc.dynamic().setCanSleep(true);
        body = world.createRigidBody(desc.setTranslation(x, y + d.size[1] / 2, z).setRotation(yawQ(yaw)));
        const col = d.shape === 'box' ? R.ColliderDesc.cuboid(d.size[0] / 2, d.size[1] / 2, d.size[2] / 2) : R.ColliderDesc.cylinder(d.size[1] / 2, d.size[0] / 2);
        world.createCollider(col.setMass(d.mass).setFriction(0.7).setRestitution(0.1), body);
        if (!fixed) body.sleep();
      }
      if (body) { rt.body = body; this.byBody.set(body.handle, rt); }
      this.place(rt);
    }
    this.flush();
  }

  /** Which prop a collider belongs to, if any. */
  propOf(c: RAPIER.Collider | null) { const h = c?.parent()?.handle; return h === undefined ? undefined : this.byBody.get(h); }

  /** Dynamic props currently awake: they count against the body budget. */
  awakeCount() { let n = 0; for (const rt of this.rts) if (rt.body?.isDynamic() && !rt.body.isSleeping()) n++; return n; }

  private place(rt: Rt) {
    if (!rt.inst) return;
    if (rt.broken) m4.compose(zero, q.identity(), zero);
    else if (rt.body && !rt.body.isFixed()) m4.compose(v.copy(rt.body.translation()), q.copy(rt.body.rotation()), one);
    else {
      const d = rt.info.def;
      const lift = d.kind === 'breakable' ? 0 : d.size[1] / 2;
      m4.compose(v.set(rt.info.position[0], rt.info.position[1] + lift, rt.info.position[2]), yawQ(rt.info.yaw), one);
    }
    const last = this.lastMatrix.get(rt);
    if (last?.equals(m4)) return;
    this.lastMatrix.set(rt, m4.clone());
    rt.inst.mesh.setMatrixAt(rt.inst.i, m4);
    this.dirty.add(rt.inst.mesh);
  }

  private flush() { for (const m of this.dirty) m.instanceMatrix.needsUpdate = true; this.dirty.clear(); }

  /** Whole state from the server: join, round start, map change. */
  applySnapshot(s: PropsSnapshot) {
    for (const idx of s.broken) this.breakProp(idx, null, [0, 1, 0], false);
    for (const [idx, pose] of Object.entries(s.poses)) this.setPose(this.rts[Number(idx)], pose);
    for (const [idx, owner] of Object.entries(s.owners)) this.setOwner({ idx: Number(idx), owner });
  }

  private setPose(rt: Rt | undefined, pose: readonly number[] | undefined) {
    if (!rt?.body || !pose || rt.body.isFixed()) return;
    rt.body.setTranslation({ x: pose[0]!, y: pose[1]!, z: pose[2]! }, false);
    rt.body.setRotation({ x: pose[3]!, y: pose[4]!, z: pose[5]!, w: pose[6]! }, false);
    if (rt.body.isDynamic()) { rt.body.setLinvel({ x: 0, y: 0, z: 0 }, false); rt.body.setAngvel({ x: 0, y: 0, z: 0 }, false); rt.body.sleep(); }
    this.place(rt);
  }

  setOwner(m: PropOwnerMsg) {
    const rt = this.rts[m.idx];
    if (!rt?.body || rt.broken || !isMovable(rt.info.def)) return;
    const { R } = this.ctx;
    rt.owner = m.owner;
    rt.follow = undefined;
    rt.sentAsleep = false;
    if (m.owner && m.owner !== this.net.me()) { rt.body.setBodyType(R.RigidBodyType.KinematicPositionBased, true); return; }
    if (!rt.body.isDynamic()) rt.body.setBodyType(R.RigidBodyType.Dynamic, true);
    if (m.owner) rt.body.wakeUp();
    else this.setPose(rt, m.pose);
  }

  /** Other owners' states: followed kinematically. */
  onStates(list: PropPose[]) {
    const now = performance.now();
    for (const s of list) { const rt = this.rts[s.idx]; if (rt && rt.owner && rt.owner !== this.net.me()) rt.follow = { pose: s, at: now }; }
  }

  onBroken(m: PropBrokenMsg) { this.breakProp(m.idx, m.by, m.dir, true); }

  /** My car hit a prop: break it, set it off, or take it over so everyone sees it move. Returns true if it broke and the car should keep going. */
  touch(rt: Rt, impulse: number, dir: THREE.Vector3) {
    const d = rt.info.def;
    if (rt.broken) return false;
    if (d.kind === 'breakable' && impulse >= d.breakImpulse) {
      // Break now (feels instant); the server's echo is ignored because it's already broken here.
      this.breakProp(rt.info.idx, this.net.me(), dir.toArray(), true);
      this.net.send(MSG.propBreak, { idx: rt.info.idx, dir: dir.toArray() });
      return true;
    }
    if (d.kind === 'explosive' && impulse >= d.triggerImpulse && !rt.reported) {
      rt.reported = true; // it blows when the server says so, so the chain is the same everywhere
      this.net.send(MSG.propBreak, { idx: rt.info.idx, dir: dir.toArray() });
    }
    return false;
  }

  private breakProp(idx: number, by: string | null, dir: readonly number[], fx: boolean) {
    const rt = this.rts[idx];
    if (!rt || rt.broken) return;
    rt.broken = true;
    const { world, effects, audio } = this.ctx;
    const d = rt.info.def;
    const at = rt.body && !rt.body.isFixed() ? new THREE.Vector3().copy(rt.body.translation()) : new THREE.Vector3(...rt.info.position);
    if (rt.body) { world.removeRigidBody(rt.body); this.byBody.delete(rt.body.handle); rt.body = undefined; }
    this.place(rt);
    this.flush();
    if (!fx) return;
    if (d.kind === 'breakable') this.shatter(rt, new THREE.Vector3(...(dir as [number, number, number])));
    else if (d.kind === 'explosive') {
      const blast = at.clone().setY(Math.max(at.y, 0.5));
      effects.explosion(blast, d.explode.scale);
      audio.explosion(blast);
      this.onExplode(blast, d.explode, by);
    }
  }

  /** Swap a breakable for its prefractured pieces, flung along the hit. Tiny pieces are dust, not bodies. */
  private shatter(rt: Rt, dir: THREE.Vector3) {
    const d = rt.info.def;
    if (d.kind !== 'breakable') return;
    const model = this.assets.get(d.model);
    if (!model) return;
    const { R, world, effects, debris } = this.ctx;
    const rot = yawQ(rt.info.yaw), base = new THREE.Vector3(...rt.info.position);
    const push = dir.clone().setY(0).normalize();
    let dust = 0;
    const centre = model.center.clone().applyQuaternion(rot).add(base);
    const pieces = model.pieces.filter((p) => p.size >= C.pieceMinSize);
    const art = batchPieces(pieces.map((p) => p.geometry), model.materials);
    this.group.add(...art.batches);
    for (const p of model.pieces) {
      const at = p.offset.clone().applyQuaternion(rot).add(base);
      if (p.size < C.pieceMinSize) { dust++; continue; }
      const k = C.pieceSpeed * (0.5 + Math.random());
      const out = at.clone().sub(centre).normalize().multiplyScalar(1.5);
      const body = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(at.x, at.y, at.z).setRotation(rot)
        .setLinvel(push.x * k + out.x, 1 + Math.random() * 2 + out.y, push.z * k + out.z)
        .setAngvel({ x: (Math.random() - 0.5) * 6, y: (Math.random() - 0.5) * 6, z: (Math.random() - 0.5) * 6 }));
      const hull = R.ColliderDesc.convexHull(p.hull);
      const stand = art.pieces[pieces.indexOf(p)]!;
      if (!hull) { world.removeRigidBody(body); stand.userData.removed?.(); continue; }
      world.createCollider(hull.setDensity(500).setFriction(0.8), body);
      debris.add(body, stand);
    }
    effects.dust(centre, 20 + dust * 6);
    this.ctx.audio.impact(9000, centre);
  }

  /** Per frame, before physics: follow other owners' props; ask for props my car or my props are pushing. */
  beforeStep(chassis: RAPIER.Collider[]) {
    const now = performance.now();
    for (const rt of this.rts) {
      if (!rt.follow || !rt.body?.isKinematic()) continue;
      const { pose, at } = rt.follow;
      const t = Math.min((now - at) / 1000, C.followExtrapolateSeconds);
      rt.body.setNextKinematicTranslation({ x: pose.pos[0] + pose.vel[0] * t, y: pose.pos[1] + pose.vel[1] * t, z: pose.pos[2] + pose.vel[2] * t });
      rt.body.setNextKinematicRotation({ x: pose.rot[0], y: pose.rot[1], z: pose.rot[2], w: pose.rot[3] });
    }
    const me = this.net.me();
    const want: number[] = [];
    const ask = (c: RAPIER.Collider) => {
      const rt = this.propOf(c);
      if (!rt?.body || rt.broken || rt.owner === me || !rt.body.isDynamic() || rt.body.isSleeping() || now - rt.askedAt < 300) return;
      rt.askedAt = now;
      want.push(rt.info.idx);
    };
    const { world } = this.ctx;
    for (const c of chassis) world.contactPairsWith(c, ask);
    for (const rt of this.rts) {
      if (rt.owner !== me || !rt.body || rt.body.isSleeping()) continue;
      for (let i = 0; i < rt.body.numColliders(); i++) world.contactPairsWith(rt.body.collider(i), ask);
    }
    if (want.length) this.net.send(MSG.propOwn, want.slice(0, 64));
  }

  /** Per frame, after physics: move instances, stream my props' states at 15 Hz. */
  afterStep(dt: number) {
    for (const rt of this.rts) if (rt.body && !rt.body.isFixed()) this.place(rt);
    this.flush();
    this.sendIn -= dt;
    if (this.sendIn > 0) return;
    this.sendIn = 1 / C.stateHz;
    const me = this.net.me();
    const out: PropPose[] = [];
    for (const rt of this.rts) {
      if (rt.owner !== me || !rt.body || rt.sentAsleep) continue;
      const b = rt.body, p = b.translation(), r = b.rotation(), lv = b.linvel(), av = b.angvel();
      rt.sentAsleep = b.isSleeping();
      out.push({ idx: rt.info.idx, pos: [p.x, p.y, p.z], rot: [r.x, r.y, r.z, r.w], vel: [lv.x, lv.y, lv.z], angVel: [av.x, av.y, av.z], asleep: rt.sentAsleep });
    }
    for (let i = 0; i < out.length; i += 64) this.net.sendBytes(MSG.propState, encodePropStates(out.slice(i, i + 64)));
  }

  /** After my explosion: take over every movable prop it reached, so everyone sees where they land. */
  claimNear(at: THREE.Vector3, radius: number) {
    const want = this.rts.filter((rt) => rt.body?.isDynamic() && !rt.broken && v.copy(rt.body.translation()).distanceTo(at) <= radius).map((rt) => rt.info.idx);
    for (let i = 0; i < want.length; i += 64) this.net.send(MSG.propOwn, want.slice(i, i + 64));
  }

  /** The catapult/trebuchet pad my car is sitting on, if any. */
  padUnder(pos: THREE.Vector3) {
    for (const rt of this.rts) {
      const d = rt.info.def;
      if (d.kind !== 'pad') continue;
      const local = pos.clone().sub(new THREE.Vector3(...rt.info.position)).applyQuaternion(yawQ(-rt.info.yaw));
      if (Math.abs(local.x) <= d.size[0] / 2 && Math.abs(local.z) <= d.size[2] / 2 && local.y < 3) return { rt, launch: d.launch };
    }
    return undefined;
  }

  dispose() {
    const { world } = this.ctx;
    for (const rt of this.rts) if (rt.body && world.getRigidBody(rt.body.handle)) world.removeRigidBody(rt.body);
    this.group.removeFromParent();
    this.group.traverse(o => { if (o instanceof THREE.InstancedMesh) o.dispose(); });
    for (const art of this.ownedArt) {
      art.geometry.dispose();
      const mat = art.material as THREE.MeshStandardMaterial;
      mat.map?.dispose(); mat.dispose();
    }
    this.ownedArt.length = 0;
  }
}

/** Radial push on every dynamic body near an explosion (except kinematic followers), as cars' explosions do. */
export function blast(world: RAPIER.World, at: THREE.Vector3, radius: number, impulse: number, upwardBias: number) {
  world.forEachRigidBody((b) => {
    if (!b.isDynamic()) return;
    const p = b.translation();
    v.set(p.x - at.x, p.y - at.y, p.z - at.z);
    const d = v.length();
    if (d > radius) return;
    const k = (1 - d / radius) * impulse * Math.min(1, b.mass() / 400);
    v.normalize().setY(v.y + upwardBias).normalize().multiplyScalar(k);
    b.applyImpulse(v, true);
  });
}
