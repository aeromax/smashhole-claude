import * as THREE from 'three';
import { modesConfig, type Role } from '@smashhole/shared';
import type { GlowPool } from './glow.ts';
import type { Car } from '../car.ts';
import type { GameAudio } from '../audio.ts';
import type { MatchView } from '../ui.ts';

const ROLE_PAINT: Partial<Record<Role, { color: number; glow: number }>> = {
  infected: { color: 0x48e02a, glow: 0.55 },
  jugg: { color: 0xff8a00, glow: 0.15 },
};
const TRAIL = 90;
const ICON: Partial<Record<Role, string>> = { carrier: '🚩', bomb: '💣', jugg: '👑', infected: '☣️' };

function iconSprite(text: string) {
  const c = Object.assign(document.createElement('canvas'), { width: 128, height: 128 });
  const g = c.getContext('2d')!;
  g.font = '96px system-ui, "Apple Color Emoji", "Segoe UI Emoji", sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, 64, 70);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false, transparent: true }));
  s.scale.setScalar(1.6);
  s.renderOrder = 10;
  return s;
}

function flagMesh() {
  const g = new THREE.Group();
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 3.2, 8), new THREE.MeshStandardMaterial({ color: 0xdddddd, metalness: 0.8, roughness: 0.3 }));
  pole.position.y = 1.6;
  const cloth = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 0.9, 8, 4), new THREE.MeshStandardMaterial({ color: 0xff2a2a, emissive: 0xff2a2a, emissiveIntensity: 0.6, side: THREE.DoubleSide }));
  cloth.position.set(0.72, 2.7, 0);
  g.add(pole, cloth);
  g.traverse((o) => { o.castShadow = true; });
  return { group: g, cloth };
}

function bombMesh() {
  const g = new THREE.Group();
  const ball = new THREE.Mesh(new THREE.SphereGeometry(0.45, 20, 14), new THREE.MeshStandardMaterial({ color: 0x151515, roughness: 0.4, metalness: 0.3 }));
  const fuse = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.35, 6), new THREE.MeshStandardMaterial({ color: 0x8a6a3a }));
  fuse.position.y = 0.55;
  const spark = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffd040 }));
  spark.position.y = 0.75;
  g.add(ball, fuse, spark);
  ball.castShadow = true;
  return { group: g, spark };
}

function beam(color: number) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.7, 60, 12, 1, true), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.3, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
  m.visible = false;
  return m;
}

/** Flag, bomb, role markers and paint for the current mode, driven only by synced room state. */
export class ModeView {
  private readonly scene: THREE.Scene;
  private readonly audio: GameAudio;
  private readonly glows: GlowPool;
  private readonly flag = flagMesh();
  private readonly bomb = bombMesh();
  private readonly icons = new Map<string, { sprite: THREE.Sprite; role: Role }>();
  private readonly painted = new WeakMap<Car, Role>();
  private readonly trail: THREE.Line;
  private readonly trailPts: THREE.Vector3[] = [];
  private t = 0;
  private beepIn = 0;
  /** Taxi from Hell: a beam over the waiting passenger and a ring + beam at the drop-off. */
  private readonly pickupBeam = beam(0xffd23a);
  private readonly dropBeam = beam(0x32e66b);
  private readonly dropRing = new THREE.Mesh(new THREE.RingGeometry(modesConfig.taxi.dropRadius - 0.6, modesConfig.taxi.dropRadius, 48), new THREE.MeshBasicMaterial({ color: 0x32e66b, side: THREE.DoubleSide, transparent: true, opacity: 0.8 }));
  private waiting?: THREE.Sprite;

  constructor(scene: THREE.Scene, audio: GameAudio, glows: GlowPool) {
    this.scene = scene;
    this.audio = audio;
    this.glows = glows;
    const trailGeo = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(TRAIL * 3), 3));
    this.trail = new THREE.Line(trailGeo, new THREE.LineBasicMaterial({ color: 0xff3030, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending }));
    this.trail.frustumCulled = false;
    this.dropRing.rotation.x = -Math.PI / 2;
    scene.add(this.flag.group, this.bomb.group, this.trail, this.pickupBeam, this.dropBeam, this.dropRing);
  }

  update(dt: number, st: MatchView | undefined, carOf: (id: string) => Car | undefined) {
    this.t += dt;
    const playing = st?.phase === 'playing';
    const holder = playing && st.holderId ? carOf(st.holderId) : undefined;
    const blink = st && st.immune > 0 ? Math.sin(this.t * 30) > 0 : true;

    // CTF flag: on the carrier's roof, or planted where it lies.
    const ctf = playing && st.mode === 'ctf';
    this.flag.group.visible = ctf && (!!holder || st.objOnGround) && blink;
    if (ctf && holder) {
      this.flag.group.position.copy(holder.root.position).add(new THREE.Vector3(0, 1.2, 0));
      this.flag.group.quaternion.copy(holder.root.quaternion);
    } else if (ctf && st.objOnGround) {
      this.flag.group.position.set(st.objX, 0, st.objZ);
      this.flag.group.rotation.set(0, this.t * 0.8, 0);
    }
    this.flag.cloth.rotation.y = Math.sin(this.t * 6) * 0.25;
    // Glowing trail behind the carrier.
    if (ctf && holder) {
      this.trailPts.push(holder.root.position.clone().setY(holder.root.position.y + 0.6));
      if (this.trailPts.length > TRAIL) this.trailPts.shift();
    } else this.trailPts.length = 0;
    const pos = this.trail.geometry.attributes.position as THREE.BufferAttribute;
    this.trailPts.forEach((p, i) => pos.setXYZ(i, p.x, p.y, p.z));
    pos.needsUpdate = true;
    this.trail.geometry.setDrawRange(0, this.trailPts.length);

    // Hot Potato bomb on the holder's roof; beeps speed up once the fuse is shown.
    const potato = playing && st.mode === 'hot-potato' && !!holder;
    this.bomb.group.visible = potato && blink;
    if (potato) {
      this.bomb.group.position.copy(holder.root.position).add(new THREE.Vector3(0, 1.75, 0).applyQuaternion(holder.root.quaternion));
      const flick = 0.6 + Math.random() * 0.6;
      this.bomb.spark.scale.setScalar(flick);
      const late = st.fuse >= 0;
      const glow = late ? (Math.sin(this.t * (8 + (5 - st.fuse) * 6)) > 0 ? 30 : 0) : 6 * flick;
      if (blink && glow) this.glows.add(this.bomb.group.position.clone().add(new THREE.Vector3(0, 0.8, 0)), 0xff3010, glow, 8);
      if (late) {
        this.beepIn -= dt;
        if (this.beepIn <= 0) { this.audio.beep(holder.root.position); this.beepIn = Math.max(0.08, st.fuse / 6); }
      }
    }

    // Taxi from Hell: passenger on the corner, drop-off ring once somebody's aboard.
    const taxi = playing && st.mode === 'taxi';
    this.pickupBeam.visible = taxi && st.objOnGround;
    this.pickupBeam.position.set(st?.objX ?? 0, 30, st?.objZ ?? 0);
    this.dropBeam.visible = this.dropRing.visible = taxi && st.dropOn;
    this.dropBeam.position.set(st?.dropX ?? 0, 30, st?.dropZ ?? 0);
    this.dropRing.position.set(st?.dropX ?? 0, 0.2, st?.dropZ ?? 0);
    this.dropRing.scale.setScalar(1 + Math.sin(this.t * 4) * 0.05);
    if (taxi && st.objOnGround) {
      this.waiting ??= iconSprite('🧍');
      if (!this.waiting.parent) this.scene.add(this.waiting);
      this.waiting.position.set(st.objX, 2.2 + Math.sin(this.t * 3) * 0.2, st.objZ);
    } else this.waiting?.removeFromParent();

    // Per-player markers and role paint.
    const seen = new Set<string>();
    for (const [id, p] of st?.players ?? []) {
      const car = carOf(id);
      const role = (playing ? p.role : '') as Role;
      if (car && !car.wrecked && this.painted.get(car) !== role) {
        const look = ROLE_PAINT[role];
        car.view.paint.color.set(look?.color ?? p.color);
        car.view.paint.emissive.set(look?.color ?? 0x000000);
        car.view.paint.emissiveIntensity = look?.glow ?? 0;
        this.painted.set(car, role);
      }
      const icon = playing && st.mode === 'taxi' && role === 'carrier' ? '🧍' : ICON[role];
      if (!car || car.wrecked || !icon) continue;
      seen.add(id);
      let m = this.icons.get(id);
      if (!m || m.role !== role) {
        if (m) this.scene.remove(m.sprite);
        m = { sprite: iconSprite(icon), role };
        this.icons.set(id, m);
        this.scene.add(m.sprite);
      }
      m.sprite.position.copy(car.root.position).add(new THREE.Vector3(0, role === 'carrier' ? 4.6 : 3, 0));
      m.sprite.visible = role !== 'carrier' && role !== 'bomb' ? true : blink;
    }
    for (const [id, m] of this.icons) if (!seen.has(id)) { this.scene.remove(m.sprite); this.icons.delete(id); }
  }
}
