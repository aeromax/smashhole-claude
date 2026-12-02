// Builds the breakable props' intact models (blockout boxes) and runs tools/fracture on each:
// content/props/<model>/intact.glb + pieces.glb. Origin = centre of the prop's base. Run: node scripts/build-props.ts
import { mkdirSync, writeFileSync } from 'node:fs';
import { Document, NodeIO } from '@gltf-transform/core';
import { fractureGlb } from '../tools/fracture/index.ts';

type V3 = [number, number, number];
interface Box { size: V3; center: V3; color: [number, number, number]; rough?: number; metal?: number }

function boxGlb(boxes: Box[]) {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const scene = doc.createScene();
  boxes.forEach((b, i) => {
    const [hx, hy, hz] = b.size.map((s) => s / 2) as V3;
    const pos: number[] = [], nrm: number[] = [], idx: number[] = [];
    // 6 faces, 4 verts each, wound outward.
    const faces: [V3, V3, V3][] = [[[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[-1, 0, 0], [0, 0, 1], [0, 1, 0]], [[0, 1, 0], [0, 0, 1], [1, 0, 0]],
      [[0, -1, 0], [1, 0, 0], [0, 0, 1]], [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [0, 1, 0], [1, 0, 0]]];
    for (const [n, u, v] of faces) {
      const base = pos.length / 3;
      for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const p = [0, 1, 2].map((k) => (n[k]! + u[k]! * su! + v[k]! * sv!) * [hx, hy, hz][k]!);
        pos.push(...p);
        nrm.push(...n);
      }
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    const mat = doc.createMaterial(`m${i}`).setBaseColorFactor([...b.color, 1]).setRoughnessFactor(b.rough ?? 0.85).setMetallicFactor(b.metal ?? 0);
    const prim = doc.createPrimitive()
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(pos)).setBuffer(buffer))
      .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(new Float32Array(nrm)).setBuffer(buffer))
      .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint16Array(idx)).setBuffer(buffer))
      .setMaterial(mat);
    scene.addChild(doc.createNode(`box${i}`).setMesh(doc.createMesh(`box${i}`).addPrimitive(prim)).setTranslation(b.center));
  });
  return new NodeIO().writeBinary(doc);
}

const PROPS: Record<string, { pieces: number; boxes: Box[] }> = {
  wall: { pieces: 24, boxes: [{ size: [6, 2.6, 0.3], center: [0, 1.3, 0], color: [0.78, 0.72, 0.62] }] },
  fence: { pieces: 8, boxes: [{ size: [4, 1.1, 0.1], center: [0, 0.55, 0], color: [0.92, 0.91, 0.86] }] },
  billboard: {
    pieces: 20,
    boxes: [
      { size: [8, 3.6, 0.25], center: [0, 5, 0], color: [0.95, 0.72, 0.05] },
      { size: [0.3, 3.2, 0.3], center: [-3, 1.6, 0], color: [0.35, 0.35, 0.37], metal: 0.6, rough: 0.5 },
      { size: [0.3, 3.2, 0.3], center: [3, 1.6, 0], color: [0.35, 0.35, 0.37], metal: 0.6, rough: 0.5 },
    ],
  },
  canopy: {
    pieces: 30,
    boxes: [
      { size: [16, 0.5, 10], center: [0, 0.25, 0], color: [0.9, 0.9, 0.9], rough: 0.5 },
      { size: [16.2, 0.6, 0.2], center: [0, 0.3, 5.1], color: [0.76, 0.23, 0.13] },
      { size: [16.2, 0.6, 0.2], center: [0, 0.3, -5.1], color: [0.76, 0.23, 0.13] },
    ],
  },
};

for (const [name, { pieces, boxes }] of Object.entries(PROPS)) {
  const dir = `content/props/${name}`;
  mkdirSync(dir, { recursive: true });
  const intact = await boxGlb(boxes);
  writeFileSync(`${dir}/intact.glb`, intact);
  writeFileSync(`${dir}/pieces.glb`, await fractureGlb(intact, { pieces, seed: 7 }));
  console.log(`${dir}: ${pieces} pieces`);
}
