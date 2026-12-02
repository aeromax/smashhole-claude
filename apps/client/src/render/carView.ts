import * as THREE from 'three';
import type { CarDef } from '@smashhole/shared';
import { damageConfig } from '@smashhole/shared';

type PartDef = CarDef['parts'][number];

export interface PartView {
  def: PartDef;
  pivot: THREE.Group;   // at the hinge line (or origin); wobble rotates this
  mesh: THREE.Mesh;     // geometry baked in car-local space so impact points need no transform
  rest: Float32Array;
}

function crackTexture() {
  if (typeof document === 'undefined') return new THREE.Texture(); // headless tests
  const s = 256;
  const c = Object.assign(document.createElement('canvas'), { width: s, height: s });
  const g = c.getContext('2d')!;
  g.strokeStyle = 'rgba(255,255,255,0.85)';
  g.lineWidth = 1.2;
  for (let k = 0; k < 3; k++) {
    const cx = s * (0.3 + 0.4 * Math.random()), cy = s * (0.3 + 0.4 * Math.random());
    for (let i = 0; i < 14; i++) {
      let x = cx, y = cy;
      const a = Math.random() * Math.PI * 2;
      g.beginPath(); g.moveTo(x, y);
      for (let j = 0; j < 6; j++) { x += Math.cos(a + (Math.random() - 0.5)) * 18; y += Math.sin(a + (Math.random() - 0.5)) * 18; g.lineTo(x, y); }
      g.stroke();
    }
  }
  return new THREE.CanvasTexture(c);
}
let crackTex: THREE.Texture | undefined;

/** Builds a car from car.json part boxes. Every visible part is its own mesh so it can dent, wobble and fall off. */
export function buildCarView(def: CarDef, paintColor: THREE.ColorRepresentation = def.paintColor) {
  const root = new THREE.Group();
  const paint = new THREE.MeshPhysicalMaterial({ color: paintColor, metalness: 0.55, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.08 });
  const plastic = new THREE.MeshStandardMaterial({ color: 0x1d1d1f, roughness: 0.7 });
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x1c2833, metalness: 0.2, roughness: 0.04, transparent: true, opacity: 0.82, clearcoat: 1 });
  const seg = damageConfig.deform.segmentSize;

  const interior = new THREE.Mesh(new THREE.BoxGeometry(...def.interior.size), new THREE.MeshStandardMaterial({ color: 0x15120f, roughness: 1 }));
  interior.position.set(...def.interior.center);
  root.add(interior);

  const parts = new Map<string, PartView>();
  for (const p of def.parts) {
    if (!p.box) continue;
    const [sx, sy, sz] = p.box.size;
    const geo = new THREE.BoxGeometry(sx, sy, sz, Math.max(1, Math.ceil(sx / seg)), Math.max(1, Math.ceil(sy / seg)), Math.max(1, Math.ceil(sz / seg)));
    if (p.box.rotX) geo.rotateX(p.box.rotX);
    geo.translate(...p.box.center);
    const front = p.id.endsWith('F') || p.id.endsWith('FL') || p.id.endsWith('FR');
    const material = p.type === 'glass' ? glass.clone()
      : p.type === 'light' ? new THREE.MeshStandardMaterial(front
        ? { color: 0xffffff, emissive: 0xfff2c0, emissiveIntensity: 3 }
        : { color: 0x550000, emissive: 0xff1a00, emissiveIntensity: 1.6 })
      : p.type === 'bumper' ? plastic : paint;
    const mesh = new THREE.Mesh(geo, material);
    mesh.castShadow = p.type !== 'glass' && p.type !== 'light';
    mesh.receiveShadow = true;

    // Pivot at the hinge edge so damaged hoods, trunks and doors can flap.
    const pivot = new THREE.Group();
    if (p.hinge) {
      const [cx, cy, cz] = p.box.center;
      const edge = p.hinge === 'front' ? cz + sz / 2 : cz - sz / 2;
      pivot.position.set(p.type === 'door' ? cx : 0, p.type === 'door' ? 0 : cy, edge);
      mesh.position.copy(pivot.position).negate();
    }
    pivot.add(mesh);
    root.add(pivot);
    parts.set(p.id, { def: p, pivot, mesh, rest: (geo.attributes.position!.array as Float32Array).slice() });
  }

  const tire = new THREE.MeshStandardMaterial({ color: 0x161616, roughness: 0.9 });
  const rim = new THREE.MeshStandardMaterial({ color: 0xb0b4b8, metalness: 0.9, roughness: 0.3 });
  const wheels = def.wheels.map((wd) => {
    const pivot = new THREE.Group(); // steering + suspension
    const camber = new THREE.Group(); // bent-wheel tilt
    const spin = new THREE.Group();
    const t = new THREE.Mesh(new THREE.CylinderGeometry(wd.radius, wd.radius, 0.26, 24).rotateZ(Math.PI / 2), tire);
    const r = new THREE.Mesh(new THREE.CylinderGeometry(wd.radius * 0.6, wd.radius * 0.6, 0.27, 6).rotateZ(Math.PI / 2), rim);
    t.castShadow = true;
    spin.add(t, r);
    camber.add(spin);
    pivot.add(camber);
    root.add(pivot);
    return { pivot, camber, spin };
  });
  return { root, parts, wheels, paint };
}

export type CarView = ReturnType<typeof buildCarView>;

export function crackGlass(part: PartView) {
  crackTex ??= crackTexture();
  const m = part.mesh.material as THREE.MeshPhysicalMaterial;
  m.map = crackTex;
  m.color.set(0x8a99a6);
  m.opacity = 0.9;
  m.needsUpdate = true;
}
