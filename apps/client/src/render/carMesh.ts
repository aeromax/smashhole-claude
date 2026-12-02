import * as THREE from 'three';
import type { CarDef } from '@smashhole/shared';

/** Placeholder car body built from car.json dimensions until Car Prep produces car.glb (M7). */
export function buildCarMesh(def: CarDef) {
  const root = new THREE.Group();
  const [w, h, l] = def.body.size;
  const paint = new THREE.MeshPhysicalMaterial({ color: def.paintColor, metalness: 0.5, roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.08 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, l), paint);
  body.position.y = 0.15;
  const [cw, ch, cl] = def.body.cabin;
  const cabin = new THREE.Mesh(
    new THREE.BoxGeometry(cw, ch, cl),
    new THREE.MeshPhysicalMaterial({ color: 0x1a2430, metalness: 0.2, roughness: 0.05, transmission: 0, clearcoat: 1 }),
  );
  cabin.position.set(0, 0.15 + h / 2 + ch / 2, def.body.cabinOffset);
  const roof = new THREE.Mesh(new THREE.BoxGeometry(cw * 0.96, 0.06, cl * 0.8), paint);
  roof.position.set(0, cabin.position.y + ch / 2, def.body.cabinOffset);
  const lightGeo = new THREE.BoxGeometry(0.4, 0.14, 0.05);
  const head = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff2c0, emissiveIntensity: 1.5 });
  const tail = new THREE.MeshStandardMaterial({ color: 0x550000, emissive: 0xff1a00, emissiveIntensity: 0.6 });
  const lights: THREE.Mesh[] = [];
  for (const side of [-1, 1]) {
    const hl = new THREE.Mesh(lightGeo, head);
    hl.position.set(side * (w / 2 - 0.3), 0.25, l / 2 + 0.01);
    const tl = new THREE.Mesh(lightGeo, tail);
    tl.position.set(side * (w / 2 - 0.3), 0.25, -l / 2 - 0.01);
    lights.push(hl, tl);
  }
  root.add(body, cabin, roof, ...lights);
  for (const m of [body, cabin, roof]) m.castShadow = m.receiveShadow = true;

  const tire = new THREE.MeshStandardMaterial({ color: 0x161616, roughness: 0.9 });
  const rim = new THREE.MeshStandardMaterial({ color: 0xb0b4b8, metalness: 0.9, roughness: 0.3 });
  const wheels = def.wheels.map((wd) => {
    const pivot = new THREE.Group(); // steering + suspension
    const spin = new THREE.Group();
    const t = new THREE.Mesh(new THREE.CylinderGeometry(wd.radius, wd.radius, 0.26, 24).rotateZ(Math.PI / 2), tire);
    const r = new THREE.Mesh(new THREE.CylinderGeometry(wd.radius * 0.6, wd.radius * 0.6, 0.27, 6).rotateZ(Math.PI / 2), rim);
    t.castShadow = true;
    spin.add(t, r);
    pivot.add(spin);
    root.add(pivot);
    return { pivot, spin };
  });
  return { root, wheels, tail, paint };
}
