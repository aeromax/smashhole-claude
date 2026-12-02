// tools/fracture: prefracture a prop offline (SPEC "Prefracturing pipeline").
//   node tools/fracture/index.ts <intact.glb> <pieces.glb> [--pieces 24] [--seed 1]
// Writes one node per piece (named piece_<n>, origin at the piece's centre) with two primitives: the source material
// outside and a darker "inside" material on the cut faces.
// Each mesh is fractured as its bounding box (in node space), which suits blockout props built from boxes: walls,
// fences, billboards, canopies. For organic shapes, use Blender's Cell Fracture and export pieces the same way.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Document, NodeIO, type Material } from '@gltf-transform/core';
import { boxFaces, rng, triangulate, voronoiCells, type V3 } from './voronoi.ts';

type Mat4 = readonly number[];
const apply = (m: Mat4, p: V3): V3 => [
  m[0]! * p[0] + m[4]! * p[1] + m[8]! * p[2] + m[12]!,
  m[1]! * p[0] + m[5]! * p[1] + m[9]! * p[2] + m[13]!,
  m[2]! * p[0] + m[6]! * p[1] + m[10]! * p[2] + m[14]!,
];

export async function fractureGlb(input: Uint8Array, opts: { pieces: number; seed: number }): Promise<Uint8Array> {
  const io = new NodeIO();
  const src = await io.readBinary(input);
  if (src.getRoot().listExtensionsRequired().length) throw new Error('Compressed glb: export it uncompressed for fracturing');

  // Every mesh as a box in its node's space, with its material's look.
  const boxes = src.getRoot().listNodes().filter((n) => n.getMesh()).map((node) => {
    const min: V3 = [Infinity, Infinity, Infinity], max: V3 = [-Infinity, -Infinity, -Infinity];
    let material: Material | null = null;
    for (const prim of node.getMesh()!.listPrimitives()) {
      material ??= prim.getMaterial();
      const pos = prim.getAttribute('POSITION')!;
      for (let i = 0; i < pos.getCount(); i++) {
        const p = pos.getElement(i, []) as V3;
        for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k]!, p[k]!); max[k] = Math.max(max[k]!, p[k]!); }
      }
    }
    const m = node.getWorldMatrix();
    const vol = (max[0] - min[0]) * (max[1] - min[1]) * (max[2] - min[2]);
    return { min, max, m, vol, color: material?.getBaseColorFactor() ?? [0.7, 0.7, 0.7, 1], rough: material?.getRoughnessFactor() ?? 0.8, metal: material?.getMetallicFactor() ?? 0 };
  });
  if (!boxes.length) throw new Error('No meshes in the glb');
  const total = boxes.reduce((s, b) => s + b.vol, 0);
  const random = rng(opts.seed);

  const doc = new Document();
  const buffer = doc.createBuffer();
  const scene = doc.createScene('pieces');
  const mats = new Map<string, Material>();
  const material = (color: number[], rough: number, metal: number, inside: boolean) => {
    const c = inside ? [color[0]! * 0.55, color[1]! * 0.5, color[2]! * 0.45, 1] : color;
    const key = `${c.join()}|${rough}|${metal}`;
    let mat = mats.get(key);
    if (!mat) mats.set(key, mat = doc.createMaterial(inside ? 'inside' : 'outside').setBaseColorFactor(c as [number, number, number, number]).setRoughnessFactor(inside ? 1 : rough).setMetallicFactor(metal));
    return mat;
  };
  let n = 0;
  for (const b of boxes) {
    const count = Math.max(1, Math.round((opts.pieces * b.vol) / total));
    const size = [0, 1, 2].map((k) => b.max[k]! - b.min[k]!);
    const seeds = Array.from({ length: count }, () => apply(b.m, [0, 1, 2].map((k) => b.min[k]! + random() * size[k]!) as V3));
    for (const cell of voronoiCells(boxFaces(b.min, b.max, (p) => apply(b.m, p)), seeds)) {
      const mesh = doc.createMesh(`piece_${n}`);
      for (const part of [false, true]) {
        const tris = triangulate(cell).filter((f) => f.inside === part).flatMap((f) => f.tris);
        if (!tris.length) continue;
        const pos: number[] = [], nrm: number[] = [];
        for (let i = 0; i < tris.length; i += 3) {
          const [a, bb, c] = [tris[i]!, tris[i + 1]!, tris[i + 2]!];
          const u = [bb[0] - a[0], bb[1] - a[1], bb[2] - a[2]], w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
          const nn = [u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!];
          const l = Math.hypot(...nn) || 1;
          for (const p of [a, bb, c]) { pos.push(p[0] - cell.centroid[0], p[1] - cell.centroid[1], p[2] - cell.centroid[2]); nrm.push(nn[0]! / l, nn[1]! / l, nn[2]! / l); }
        }
        mesh.addPrimitive(doc.createPrimitive()
          .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(pos)).setBuffer(buffer))
          .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(new Float32Array(nrm)).setBuffer(buffer))
          .setMaterial(material(b.color, b.rough, b.metal, part)));
      }
      scene.addChild(doc.createNode(`piece_${n++}`).setMesh(mesh).setTranslation(cell.centroid));
    }
  }
  return io.writeBinary(doc);
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [inFile, outFile] = process.argv.slice(2).filter((a, i, all) => !a.startsWith('--') && !all[i - 1]?.startsWith('--'));
  const flag = (name: string, dflt: number) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? Number(process.argv[i + 1]) : dflt; };
  if (!inFile || !outFile) { console.error('usage: node tools/fracture/index.ts <intact.glb> <pieces.glb> [--pieces 24] [--seed 1]'); process.exit(1); }
  const out = await fractureGlb(readFileSync(inFile), { pieces: flag('pieces', 24), seed: flag('seed', 1) });
  writeFileSync(outFile, out);
  console.log(`${outFile}: ${out.byteLength} bytes`);
}
