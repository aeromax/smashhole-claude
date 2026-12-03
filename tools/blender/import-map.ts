// Turns a Blender export (content/maps/<id>/map.glb) into content/maps/<id>/map.json. Run: pnpm map:import <id>
// Node names decide what each object is (see docs/MAPS.md). The glb itself is also the map's visual model.
// Hand-written fields in an existing map.json (name, blurb, modes, killY, movers...) are kept; everything the glb owns is replaced.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { NodeIO, type Document, type Node } from '@gltf-transform/core';

type V3 = [number, number, number];
type M4 = ArrayLike<number>; // column-major, as glTF stores it
const r2 = (n: number) => Math.round(n * 100) / 100 || 0; // || 0 turns -0 into 0
const pt = (m: M4, x: number, y: number, z: number): V3 => [m[0]! * x + m[4]! * y + m[8]! * z + m[12]!, m[1]! * x + m[5]! * y + m[9]! * z + m[13]!, m[2]! * x + m[6]! * y + m[10]! * z + m[14]!];
const dir = (m: M4, x: number, y: number, z: number): V3 => [m[0]! * x + m[4]! * y + m[8]! * z, m[1]! * x + m[5]! * y + m[9]! * z, m[2]! * x + m[6]! * y + m[10]! * z];
const len = (v: V3) => Math.hypot(...v);
/** Heading of the node's +Z (Blender's -Y, the way a car faces) around world Y. */
const yawOf = (m: M4) => { const f = dir(m, 0, 0, 1); return r2(Math.atan2(f[0], f[2])); };

/** XYZ Euler (three.js order) of the matrix's rotation, scale removed. */
function eulerXYZ(m: M4): V3 {
  const sx = len(dir(m, 1, 0, 0)), sy = len(dir(m, 0, 1, 0)), sz = len(dir(m, 0, 0, 1));
  const m11 = m[0]! / sx, m12 = m[4]! / sy, m13 = m[8]! / sz, m22 = m[5]! / sy, m23 = m[9]! / sz, m32 = m[6]! / sy, m33 = m[10]! / sz;
  const y = Math.asin(Math.max(-1, Math.min(1, m13)));
  return Math.abs(m13) < 0.9999999 ? [r2(Math.atan2(-m23, m33)), r2(y), r2(Math.atan2(-m12, m11))] : [r2(Math.atan2(m32, m22)), r2(y), 0];
}

/** Every triangle of the node's mesh, in world space. */
function triangles(node: Node, m: M4, verts: number[], idx: number[]) {
  for (const prim of node.getMesh()?.listPrimitives() ?? []) {
    if (prim.getMode() !== 4) continue; // TRIANGLES only
    const pos = prim.getAttribute('POSITION')!, base = verts.length / 3, el: number[] = [];
    for (let i = 0; i < pos.getCount(); i++) verts.push(...pt(m, ...(pos.getElement(i, el) as V3)).map(r2));
    const ind = prim.getIndices();
    const n = ind ? ind.getCount() : pos.getCount();
    for (let i = 0; i < n; i++) idx.push(base + (ind ? ind.getScalar(i) : i));
  }
}

/** map.json fields from a Blender glb, merged over `old` (an existing map.json's hand-written fields). */
export function convert(doc: Document, id: string, old: Record<string, unknown> = {}) {
  const spawns: { position: V3; yaw: number }[] = [], props: Record<string, unknown>[] = [], blocks: Record<string, unknown>[] = [];
  const trimeshes: { vertices: number[]; indices: number[] }[] = [];
  const pickups: V3[] = [], dropoffs: V3[] = [];
  let center: V3 | undefined;
  const counts: Record<string, number> = {};

  for (const scene of doc.getRoot().listScenes()) scene.traverse((node) => {
    const name = node.getName(), m = node.getWorldMatrix(), at = pt(m, 0, 0, 0).map(r2) as V3;
    const kind = /^(SPAWN|PROP|COLBOX|COL|SOLID|CENTER|PICKUP|DROPOFF)(?:_|\.|$)/.exec(name)?.[1];
    if (kind) counts[kind] = (counts[kind] ?? 0) + 1;
    if (kind === 'SPAWN') spawns.push({ position: [at[0], at[1] + 1, at[2]], yaw: yawOf(m) });
    else if (kind === 'CENTER') center = at;
    else if (kind === 'PICKUP') pickups.push(at);
    else if (kind === 'DROPOFF') dropoffs.push(at);
    else if (kind === 'PROP') {
      // PROP_gasPump.003 -> gasPump. Blender custom properties "group" and "stage" come through as extras.
      const { group, stage } = node.getExtras() as { group?: string; stage?: number };
      props.push({ type: name.slice(5).split('.')[0], position: at, yaw: yawOf(m), ...(group ? { group } : {}), ...(stage !== undefined ? { stage: Number(stage) } : {}) });
    } else if (kind === 'COLBOX') {
      // The mesh's bounding box, in the node's own space, becomes an invisible box collider.
      const lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity], el: number[] = [];
      for (const prim of node.getMesh()?.listPrimitives() ?? []) {
        const pos = prim.getAttribute('POSITION')!;
        for (let i = 0; i < pos.getCount(); i++) pos.getElement(i, el).forEach((c, k) => { lo[k] = Math.min(lo[k]!, c); hi[k] = Math.max(hi[k]!, c); });
      }
      if (lo[0] === Infinity) throw new Error(`${name}: COLBOX needs a mesh`);
      const scale = [len(dir(m, 1, 0, 0)), len(dir(m, 0, 1, 0)), len(dir(m, 0, 0, 1))];
      blocks.push({ center: pt(m, (lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2).map(r2), half: lo.map((l, k) => r2(((hi[k]! - l) / 2) * scale[k]!)), rot: eulerXYZ(m), visible: false });
    } else if (kind === 'COL' || kind === 'SOLID') {
      const t = { vertices: [] as number[], indices: [] as number[] };
      triangles(node, m, t.vertices, t.indices);
      if (t.indices.length) trimeshes.push(t);
    }
  });

  if (!spawns.length) throw new Error('no SPAWN empties: add at least one (8 for a full lobby)');
  const tris = trimeshes.reduce((n, t) => n + t.indices.length / 3, 0);
  if (tris > 30000) console.warn(`warning: ${tris} collision triangles. Use simpler COL_ meshes instead of SOLID_ on detailed models.`);

  // The glb owns these fields; drop the old procedural layout so a ported map doesn't keep its boxes.
  const kept = Object.fromEntries(Object.entries(old).filter(([k]) => !['ground', 'blocks', 'props', 'spawns', 'trimeshes', 'ramps'].includes(k)));
  const map: Record<string, unknown> = {
    id, name: id, blurb: '', modes: ['free-roam'], ...kept,
    ...(center ? { center } : {}),
    ...(pickups.length || dropoffs.length ? { taxi: { pickups, dropoffs } } : {}),
    spawns, props, blocks, trimeshes,
  };
  return { map, tris, counts };
}

if (import.meta.main) {
  const id = process.argv[2];
  if (!id) throw new Error('usage: pnpm map:import <map-id>   (reads content/maps/<id>/map.glb)');
  const dirPath = new URL(`../../content/maps/${id}/`, import.meta.url);
  const doc = await new NodeIO().read(new URL('map.glb', dirPath).pathname);
  const old = existsSync(new URL('map.json', dirPath)) ? JSON.parse(readFileSync(new URL('map.json', dirPath), 'utf8')) : {};
  const { map, tris, counts } = convert(doc, id, old);
  // One entry per line inside arrays, so diffs stay readable (same layout as build-maps.ts).
  writeFileSync(new URL('map.json', dirPath), `{\n${Object.entries(map).map(([k, val]) =>
    Array.isArray(val) && val.length && typeof val[0] === 'object' ? `  "${k}": [\n${val.map((x) => `    ${JSON.stringify(x)}`).join(',\n')}\n  ]` : `  "${k}": ${JSON.stringify(val)}`).join(',\n')}\n}\n`);

  // First import of a new map: register it with the game.
  const indexUrl = new URL('../../packages/shared/src/index.ts', import.meta.url);
  let index = readFileSync(indexUrl, 'utf8');
  if (!index.includes(`maps/${id}/map.json`)) {
    const v = id.replace(/-(\w)/g, (_, c: string) => c.toUpperCase()) + 'Json';
    index = index.replace(/(import \w+ from '[^']+\/maps\/[^']+' with \{ type: 'json' \};\n)(?![\s\S]*\/maps\/)/, `$1import ${v} from '../../../content/maps/${id}/map.json' with { type: 'json' };\n`)
      .replace(/(export const maps: Record<string, MapDef> = \{\n[\s\S]*?)(\n\};)/, `$1\n  '${id}': parseConfig('maps/${id}/map.json', MapDefSchema, ${v}),$2`);
    writeFileSync(indexUrl, index);
    console.log(`registered ${id} in packages/shared/src/index.ts`);
  }
  const n = (k: string) => (map[k] as unknown[]).length;
  console.log(`${id}: ${n('spawns')} spawns, ${n('props')} props, ${n('blocks')} box colliders, ${n('trimeshes')} mesh colliders (${tris} tris)`, counts);
}
