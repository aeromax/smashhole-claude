import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import type { Rapier } from './sim/world.ts';

// The Crash Test Dumbass: a floppy six-piece ragdoll on spherical joints. Cosmetic and local.

function markerTexture() {
  if (typeof document === 'undefined') return new THREE.Texture(); // headless tests
  const s = 128;
  const c = Object.assign(document.createElement('canvas'), { width: s * 2, height: s });
  const g = c.getContext('2d')!;
  g.fillStyle = '#f2c230';
  g.fillRect(0, 0, s * 2, s);
  // Crash-test quadrant targets on front and back.
  for (const cx of [s / 2, s * 1.5]) {
    for (let q = 0; q < 4; q++) {
      g.fillStyle = q % 2 ? '#111' : '#f2c230';
      g.beginPath(); g.moveTo(cx, s / 2); g.arc(cx, s / 2, s * 0.32, (q * Math.PI) / 2, ((q + 1) * Math.PI) / 2); g.fill();
    }
    g.strokeStyle = '#111'; g.lineWidth = 4; g.beginPath(); g.arc(cx, s / 2, s * 0.32, 0, Math.PI * 2); g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
let skin: THREE.MeshStandardMaterial | undefined;

type Piece = { shape: 'box' | 'ball' | 'capsule'; dims: number[]; offset: [number, number, number] };
const PIECES: Record<string, Piece> = {
  torso: { shape: 'box', dims: [0.2, 0.28, 0.12], offset: [0, 0, 0] },
  head: { shape: 'ball', dims: [0.14], offset: [0, 0.46, 0] },
  armL: { shape: 'capsule', dims: [0.18, 0.055], offset: [0.3, 0.04, 0] },
  armR: { shape: 'capsule', dims: [0.18, 0.055], offset: [-0.3, 0.04, 0] },
  legL: { shape: 'capsule', dims: [0.24, 0.075], offset: [0.1, -0.6, 0] },
  legR: { shape: 'capsule', dims: [0.24, 0.075], offset: [-0.1, -0.6, 0] },
};
const JOINTS: [string, [number, number, number]][] = [
  ['head', [0, 0.3, 0]], ['armL', [0.25, 0.25, 0]], ['armR', [-0.25, 0.25, 0]], ['legL', [0.1, -0.3, 0]], ['legR', [-0.1, -0.3, 0]],
];

export function spawnRagdoll(R: Rapier, world: RAPIER.World, at: THREE.Vector3, rot: THREE.Quaternion, vel: THREE.Vector3) {
  skin ??= new THREE.MeshStandardMaterial({ map: markerTexture(), roughness: 0.6 });
  const group = new THREE.Group();
  const bodies = new Map<string, RAPIER.RigidBody>();
  const meshes: { body: RAPIER.RigidBody; mesh: THREE.Mesh }[] = [];
  for (const [name, p] of Object.entries(PIECES)) {
    const pos = new THREE.Vector3(...p.offset).applyQuaternion(rot).add(at);
    const body = world.createRigidBody(
      R.RigidBodyDesc.dynamic().setTranslation(pos.x, pos.y, pos.z).setRotation(rot).setLinvel(vel.x, vel.y, vel.z)
        .setAngvel({ x: (Math.random() - 0.5) * 12, y: (Math.random() - 0.5) * 12, z: (Math.random() - 0.5) * 12 })
        .setCcdEnabled(true).setLinearDamping(0.05),
    );
    const d = p.dims;
    const desc = p.shape === 'box' ? R.ColliderDesc.cuboid(d[0]!, d[1]!, d[2]!) : p.shape === 'ball' ? R.ColliderDesc.ball(d[0]!) : R.ColliderDesc.capsule(d[0]!, d[1]!);
    world.createCollider(desc.setDensity(450).setRestitution(0.45).setFriction(0.6), body);
    const geo = p.shape === 'box' ? new THREE.BoxGeometry(d[0]! * 2, d[1]! * 2, d[2]! * 2)
      : p.shape === 'ball' ? new THREE.SphereGeometry(d[0]!, 16, 12) : new THREE.CapsuleGeometry(d[1]!, d[0]! * 2, 4, 10);
    const mesh = new THREE.Mesh(geo, skin);
    mesh.castShadow = true;
    group.add(mesh);
    bodies.set(name, body);
    meshes.push({ body, mesh });
  }
  const torso = bodies.get('torso')!;
  for (const [name, anchor] of JOINTS) {
    const limb = bodies.get(name)!;
    const off = PIECES[name]!.offset;
    const local2 = { x: anchor[0] - off[0], y: anchor[1] - off[1], z: anchor[2] - off[2] };
    world.createImpulseJoint(R.JointData.spherical({ x: anchor[0], y: anchor[1], z: anchor[2] }, local2), torso, limb, true);
  }
  return {
    group,
    torso,
    sync() { for (const { body, mesh } of meshes) { mesh.position.copy(body.translation()); mesh.quaternion.copy(body.rotation()); } },
    airborne() { return torso.translation().y > 1.2; },
    dispose() { for (const b of bodies.values()) if (world.getRigidBody(b.handle)) world.removeRigidBody(b); group.removeFromParent(); },
  };
}
export type Ragdoll = ReturnType<typeof spawnRagdoll>;
