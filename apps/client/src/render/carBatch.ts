import * as THREE from 'three';
import type { CarView } from './carView.ts';

interface Piece {
  mesh: THREE.Mesh;
  /** The material(s) the mesh had when batched; a change (cracked glass, broken light) takes the mesh out of the batch. */
  original: THREE.Mesh['material'];
  batch: THREE.BatchedMesh;
  instance: number;
  geometryId: number;
  /** This material group's own copy of the mesh's vertices, `from` onwards. */
  geometry: THREE.BufferGeometry;
  from: number;
  version: number;
}

/**
 * Draws a car with one call per material instead of one per part. The part and wheel meshes stay the source of truth
 * (they are only hidden), so dents, hinge wobble and detaching work as before: call `sync` after changing them.
 */
export function batchCar(view: CarView) {
  const sources: THREE.Mesh[] = [];
  view.root.traverse((o) => { if (o instanceof THREE.Mesh && (o.parent !== view.root)) sources.push(o); }); // the interior box is a direct child

  // One batch per material and shadow setting.
  const groups = new Map<string, { material: THREE.Material; mesh: THREE.Mesh; list: { mesh: THREE.Mesh; geometry: THREE.BufferGeometry; from: number }[] }>();
  for (const mesh of sources) {
    const geo = mesh.geometry, mats = [mesh.material].flat(), multi = Array.isArray(mesh.material);
    const total = geo.index?.count ?? geo.attributes.position!.count;
    for (const g of multi ? geo.groups : [{ start: 0, count: total, materialIndex: 0 }]) {
      const material = mats[g.materialIndex ?? 0]!;
      const key = `${material.uuid} ${mesh.castShadow} ${mesh.receiveShadow}`;
      let group = groups.get(key);
      if (!group) groups.set(key, group = { material, mesh, list: [] });
      group.list.push({ mesh, ...slice(geo, g.start, g.count) });
    }
  }

  const pieces: Piece[] = [];
  const batches: THREE.BatchedMesh[] = [];
  for (const { material, mesh: like, list } of groups.values()) {
    // A batch needs one attribute layout: parts without UVs get zeros, which is what the shader would read anyway.
    const sizes = new Map<string, number>();
    for (const { geometry } of list) for (const [k, a] of Object.entries(geometry.attributes)) sizes.set(k, a.itemSize);
    for (const { geometry } of list) {
      for (const [k, size] of sizes) {
        if (!geometry.attributes[k]) geometry.setAttribute(k, new THREE.BufferAttribute(new Float32Array(geometry.attributes.position!.count * size), size));
      }
    }
    const batch = new THREE.BatchedMesh(
      list.length,
      list.reduce((n, p) => n + p.geometry.attributes.position!.count, 0),
      list.reduce((n, p) => n + p.geometry.index!.count, 0),
      material,
    );
    batch.castShadow = like.castShadow;
    batch.receiveShadow = like.receiveShadow;
    batch.frustumCulled = false; // each instance is culled on its own; the batch's cached bounds go stale as parts move
    for (const { mesh, geometry, from } of list) {
      const geometryId = batch.addGeometry(geometry);
      pieces.push({ mesh, original: mesh.material, batch, instance: batch.addInstance(geometryId), geometryId, geometry, from, version: version(mesh.geometry) });
    }
    batches.push(batch);
    view.root.add(batch);
  }
  for (const mesh of sources) mesh.visible = false;

  const matrix = new THREE.Matrix4();
  function sync() {
    for (const p of pieces) {
      const own = p.mesh.material !== p.original;
      let shown = !own;
      p.mesh.visible = own;
      p.mesh.updateMatrix();
      matrix.copy(p.mesh.matrix);
      for (let n = p.mesh.parent; n && n !== view.root; n = n.parent) {
        shown &&= n.visible;
        n.updateMatrix();
        matrix.premultiply(n.matrix);
      }
      p.batch.setVisibleAt(p.instance, shown);
      if (!shown) continue;
      p.batch.setMatrixAt(p.instance, matrix);
      const v = version(p.mesh.geometry);
      if (v !== p.version) {
        p.version = v;
        for (const k of ['position', 'normal'] as const) {
          const to = p.geometry.attributes[k]!.array as Float32Array;
          to.set((p.mesh.geometry.attributes[k]!.array as Float32Array).subarray(p.from * 3, p.from * 3 + to.length));
        }
        p.batch.setGeometryAt(p.geometryId, p.geometry);
      }
    }
  }
  sync();
  return { batches, sync, dispose() { for (const b of batches) b.dispose(); } };
}

/**
 * The pieces of one smashed prop, drawn with a call per material. Returns a stand-in object for each piece, to move as
 * debris (debris.ts); add `batches` to the scene. A batch frees itself when its last piece is cleared away.
 */
export function batchPieces(geometries: THREE.BufferGeometry[], materials: THREE.Material[]) {
  const pieces = geometries.map(() => new THREE.Object3D());
  const batches = materials.flatMap((material, m) => {
    const list = geometries.flatMap((geo, i) => {
      const total = geo.index?.count ?? geo.attributes.position!.count;
      const groups = materials.length > 1 ? geo.groups.filter((g) => g.materialIndex === m) : [{ start: 0, count: total }];
      return groups.map((g) => ({ piece: pieces[i]!, geometry: slice(geo, g.start, g.count).geometry }));
    });
    if (!list.length) return [];
    const batch = new THREE.BatchedMesh(list.length, list.reduce((n, p) => n + p.geometry.attributes.position!.count, 0), list.reduce((n, p) => n + p.geometry.index!.count, 0), material);
    batch.castShadow = true;
    batch.frustumCulled = false;
    let left = list.length;
    for (const { piece, geometry } of list) {
      const id = batch.addInstance(batch.addGeometry(geometry));
      const { moved, removed } = piece.userData;
      piece.userData.moved = () => { moved?.(); piece.updateMatrix(); batch.setMatrixAt(id, piece.matrix); };
      piece.userData.removed = () => {
        removed?.();
        batch.setVisibleAt(id, false);
        if (!--left) { batch.removeFromParent(); batch.dispose(); }
      };
    }
    return [batch];
  });
  return { pieces, batches };
}

const version = (g: THREE.BufferGeometry) => (g.attributes.position as THREE.BufferAttribute).version + (g.attributes.normal as THREE.BufferAttribute).version;

/** Indices `start..start+count` of a geometry as a geometry of their own, over just the vertices they use. */
function slice(geo: THREE.BufferGeometry, start: number, count: number) {
  const index = Array.from({ length: count }, (_, i) => geo.index?.getX(start + i) ?? start + i);
  let from = Infinity, to = 0;
  for (const i of index) { from = Math.min(from, i); to = Math.max(to, i + 1); }
  const geometry = new THREE.BufferGeometry();
  for (const [k, a] of Object.entries(geo.attributes) as [string, THREE.BufferAttribute][]) {
    geometry.setAttribute(k, new THREE.BufferAttribute(a.array.slice(from * a.itemSize, to * a.itemSize), a.itemSize, a.normalized));
  }
  geometry.setIndex(index.map((i) => i - from));
  return { geometry, from };
}
