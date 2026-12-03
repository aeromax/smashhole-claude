import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CarDefSchema, cars, type CarDef } from '@smashhole/shared';

/** A Car Prep model: per part/wheel node, one geometry in car space (Float32, so it can be dented) and its material(s). */
export interface CarAsset { nodes: Map<string, { geometry: THREE.BufferGeometry; material: THREE.Material | THREE.Material[] }> }
export interface GarageCar { def: CarDef; asset?: CarAsset }

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);

/** Float32 copy of an attribute: undoes meshopt quantisation and interleaving. */
function toFloat(a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) {
  const out = new Float32Array(a.count * a.itemSize);
  for (let i = 0; i < a.count; i++) for (let k = 0; k < a.itemSize; k++) out[i * a.itemSize + k] = a.getComponent(i, k);
  return new THREE.BufferAttribute(out, a.itemSize);
}

export function assetFromScene(scene: THREE.Object3D, def: CarDef): CarAsset {
  const wanted = new Set([...def.parts.map((p) => p.node), ...def.wheels.map((w) => w.node)].filter(Boolean));
  const found = new Map<string, { geos: THREE.BufferGeometry[]; mats: THREE.Material[] }>();
  scene.updateMatrixWorld(true);
  scene.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    let n: THREE.Object3D | null = o;
    while (n && !wanted.has(n.name)) n = n.parent;
    if (!n) return;
    const g = new THREE.BufferGeometry();
    for (const k of ['position', 'normal', 'uv'] as const) { const a = o.geometry.getAttribute(k); if (a) g.setAttribute(k, toFloat(a)); }
    if (o.geometry.index) g.setIndex([...o.geometry.index.array]);
    g.applyMatrix4(o.matrixWorld);
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    let f = found.get(n.name);
    if (!f) found.set(n.name, f = { geos: [], mats: [] });
    f.geos.push(g);
    f.mats.push(o.material as THREE.Material);
  });
  const nodes: CarAsset['nodes'] = new Map();
  for (const [name, { geos, mats }] of found) {
    // Same attribute set everywhere so parts with several materials merge into one mesh with groups.
    const keys = ['position', 'normal', 'uv'].filter((k) => geos.every((g) => g.getAttribute(k)));
    for (const g of geos) for (const k of Object.keys(g.attributes)) if (!keys.includes(k)) g.deleteAttribute(k);
    const all = geos.every((g) => g.index) ? geos : geos.map((g) => (g.index ? g.toNonIndexed() : g));
    nodes.set(name, all.length === 1 ? { geometry: all[0]!, material: mats[0]! } : { geometry: mergeGeometries(all, true), material: mats });
  }
  return { nodes };
}

export async function loadCarAsset(url: string, def: CarDef) {
  return assetFromScene((await loader.loadAsync(url)).scene, def);
}
export async function parseCarAsset(glb: ArrayBuffer, def: CarDef) {
  return assetFromScene((await loader.parseAsync(glb, '')).scene, def);
}

/** Every car the server offers, models loaded. The bundled box car is always there as a fallback. */
export async function loadGarage(endpoint: string, onProgress?: (done: number, total: number) => void): Promise<Map<string, GarageCar>> {
  const garage = new Map<string, GarageCar>(Object.values(cars).map((def) => [def.id, { def }]));
  try {
    const list = await (await fetch(`${endpoint}/api/cars`)).json() as { def: unknown; v: number }[];
    let done = 0;
    onProgress?.(0, list.length);
    await Promise.all(list.map(async ({ def: raw, v }) => {
      try {
        const def = CarDefSchema.parse(raw);
        garage.set(def.id, { def, asset: def.model ? await loadCarAsset(`${endpoint}/content/cars/${def.id}/${def.model}?v=${v}`, def) : undefined });
      } catch (e) { console.warn('Skipping a car that failed to load', e); }
      onProgress?.(++done, list.length);
    }));
  } catch (e) { console.warn('Car manifest unavailable; only the placeholder car', e); }
  return garage;
}
