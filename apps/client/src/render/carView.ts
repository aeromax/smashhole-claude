import { weatherPaint, plateDetail } from './finish.ts';
import * as THREE from 'three';
import type { CarDef } from '@smashhole/shared';
import { damageConfig } from '@smashhole/shared';
import type { CarAsset } from '../carAsset.ts';

type PartDef = CarDef['parts'][number];

export interface PartView {
  def: PartDef;
  pivot: THREE.Group;   // at the hinge line (or origin); wobble rotates this
  mesh: THREE.Mesh;     // geometry baked in car-local space so impact points need no transform
  rest: Float32Array;
  center: THREE.Vector3; // undamaged bounds
  size: THREE.Vector3;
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

/**
 * Builds a car from its Car Prep model (or, for the placeholder, car.json part boxes). Every visible part is its own
 * mesh so it can dent, wobble and fall off.
 */
export function buildCarView(def: CarDef, paintColor: THREE.ColorRepresentation = def.paintColor, asset?: CarAsset) {
  const root = new THREE.Group();
  const paint = new THREE.MeshPhysicalMaterial({ color: paintColor, metalness: 0.55, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.08 });
  const dust = weatherPaint(paint);
  const plastic = new THREE.MeshStandardMaterial({ color: 0x1d1d1f, roughness: 0.7 });
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x1c2833, metalness: 0.2, roughness: 0.04, transparent: true, opacity: 0.82, clearcoat: 1 });
  const seg = damageConfig.deform.segmentSize;

  if (def.interior) {
    const interior = new THREE.Mesh(new THREE.BoxGeometry(...def.interior.size), new THREE.MeshStandardMaterial({ color: 0x15120f, roughness: 1 }));
    interior.position.set(...def.interior.center);
    root.add(interior);
  }
  // Model materials are cloned per car and shared by its parts, so the car can be batched by material (carBatch.ts);
  // the paint slot becomes the player's paint. The number plate is per part: plateDetail() edits it to fit the mesh.
  const clones = new Map<THREE.Material | string, THREE.Material>();
  const shared = (key: THREE.Material | string, make: () => THREE.Material) => clones.get(key) ?? clones.set(key, make()).get(key)!;
  const own = (m: THREE.Material) => (m.name && m.name === def.paintMaterial ? paint : m.name === 'Plate' ? m.clone() : shared(m, () => m.clone()));

  const parts = new Map<string, PartView>();
  for (const p of def.parts) {
    const src = p.node ? asset?.nodes.get(p.node) : undefined;
    let geo: THREE.BufferGeometry, material: THREE.Material | THREE.Material[];
    if (src) {
      geo = src.geometry.clone();
      material = Array.isArray(src.material) ? src.material.map(own) : own(src.material);
    } else if (p.box) {
      const [sx, sy, sz] = p.box.size;
      geo = new THREE.BoxGeometry(sx, sy, sz, Math.max(1, Math.ceil(sx / seg)), Math.max(1, Math.ceil(sy / seg)), Math.max(1, Math.ceil(sz / seg)));
      if (p.box.rotX) geo.rotateX(p.box.rotX);
      geo.translate(...p.box.center);
      const front = p.id.endsWith('F') || p.id.endsWith('FL') || p.id.endsWith('FR');
      material = p.type === 'glass' ? glass
        : p.type === 'light' ? shared(front ? 'head' : 'tail', () => new THREE.MeshStandardMaterial(front
          ? { color: 0xffffff, emissive: 0xfff2c0, emissiveIntensity: 3 }
          : { color: 0x550000, emissive: 0xff1a00, emissiveIntensity: 1.6 }))
        : p.type === 'bumper' ? plastic : paint;
    } else continue;
    plateDetail(geo, material);
    geo.computeBoundingBox();
    const center = geo.boundingBox!.getCenter(new THREE.Vector3()), size = geo.boundingBox!.getSize(new THREE.Vector3());
    const mesh = new THREE.Mesh(geo, material);
    mesh.castShadow = p.type !== 'glass' && p.type !== 'light';
    mesh.receiveShadow = true;

    // Pivot at the hinge edge so damaged hoods, trunks and doors can flap.
    const pivot = new THREE.Group();
    if (p.hinge) {
      const { x: cx, y: cy, z: cz } = center;
      const edge = p.hinge === 'front' ? cz + size.z / 2 : cz - size.z / 2;
      pivot.position.set(p.type === 'door' ? cx : 0, p.type === 'door' ? 0 : cy, edge);
      mesh.position.copy(pivot.position).negate();
    }
    pivot.add(mesh);
    root.add(pivot);
    const rest = (geo.attributes.position!.array as Float32Array).slice();
    if ([material].flat().includes(paint)) geo.setAttribute('restPosition', new THREE.BufferAttribute(rest, 3));
    parts.set(p.id, { def: p, pivot, mesh, rest, center, size });
  }

  const tire = new THREE.MeshStandardMaterial({ color: 0x161616, roughness: 0.9 });
  const rim = new THREE.MeshStandardMaterial({ color: 0xb0b4b8, metalness: 0.9, roughness: 0.3 });
  const wheels = def.wheels.map((wd) => {
    const pivot = new THREE.Group(); // steering + suspension
    const camber = new THREE.Group(); // bent-wheel tilt
    const spin = new THREE.Group();
    const src = wd.node ? asset?.nodes.get(wd.node) : undefined;
    if (src) {
      const m = new THREE.Mesh(src.geometry, src.material); // centred on the wheel by Car Prep
      m.castShadow = true;
      spin.add(m);
    } else {
      const t = new THREE.Mesh(new THREE.CylinderGeometry(wd.radius, wd.radius, 0.26, 24).rotateZ(Math.PI / 2), tire);
      const r = new THREE.Mesh(new THREE.CylinderGeometry(wd.radius * 0.6, wd.radius * 0.6, 0.27, 6).rotateZ(Math.PI / 2), rim);
      t.castShadow = true;
      spin.add(t, r);
    }
    camber.add(spin);
    pivot.add(camber);
    root.add(pivot);
    return { pivot, camber, spin };
  });
  return { root, parts, wheels, paint, dust };
}

/** Parts share materials, so one that is about to change (breaks, cracks) takes its own copies first. */
export function ownMaterials(part: PartView, paint: THREE.Material) {
  const copy = (m: THREE.Material) => (m === paint ? m : m.clone());
  const m = part.mesh.material;
  part.mesh.material = Array.isArray(m) ? m.map(copy) : copy(m);
  return [part.mesh.material].flat() as THREE.MeshStandardMaterial[];
}

export type CarView = ReturnType<typeof buildCarView>;

export function crackGlass(part: PartView, paint: THREE.Material) {
  crackTex ??= crackTexture();
  for (const m of ownMaterials(part, paint)) {
    m.map = crackTex;
    m.color.set(0x8a99a6);
    m.opacity = 0.9;
    m.needsUpdate = true;
  }
}
