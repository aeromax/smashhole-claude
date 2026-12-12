import * as THREE from 'three';
import { CarDefSchema, type CarDef } from '@smashhole/shared';

// Car Prep's model operations, free of any UI so they run headless in tests. A model is one indexed triangle soup in
// car space (x left, y up, z forward, metres); every triangle belongs to exactly one piece, and a piece's tag is the
// part it becomes. Splitting, painting and merging only ever reassign triangles to pieces.

/** `fixed`: the model named this part itself, so auto-tagging leaves it alone. */
export interface Piece { name: string; tag: string; fixed?: boolean }
export interface Model {
  pos: Float32Array; nrm: Float32Array; uv: Float32Array;
  index: Uint32Array;
  triMat: Uint16Array; triNode: Uint16Array;
  materials: THREE.Material[]; nodeNames: string[];
  piece: Int32Array;
  pieces: Piece[];
}
export const triCount = (m: Model) => m.index.length / 3;

/** Node names that already say which part they are (numbered duplicates included). */
const PART_NODE = /^(hood|trunk|spoiler|bumper_[FR]|(door|fender|light|wheel)_[FR][LR]|glass_(front|rear|left|right))\d*$/;
/** In a model that names its parts, these are bodywork, not something to guess at. */
const BODY_NODE = /^(body(_(front|rear|left|right))?|roof|interior)\d*$/;
/** The tag a node name spells out ('' = bodywork), or undefined to leave the node to auto-split and guessing. */
function givenTag(nodeNames: string[]) {
  const named = nodeNames.some((n) => PART_NODE.test(n)); // "body" alone, as many downloads have, means nothing
  return nodeNames.map((n) => (!named ? undefined : PART_NODE.test(n) ? n : BODY_NODE.test(n) ? '' : undefined));
}

/** Bake every mesh of a loaded scene into one model (one piece per mesh node to start). */
export function importScene(root: THREE.Object3D): Model {
  root.updateMatrixWorld(true);
  const pos: number[] = [], nrm: number[] = [], uv: number[] = [], index: number[] = [], triMat: number[] = [], triNode: number[] = [];
  const materials: THREE.Material[] = [], nodeNames: string[] = [];
  const v = new THREE.Vector3(), nm = new THREE.Matrix3();
  let named = false;
  root.traverse((o) => { named ||= PART_NODE.test(o.name); });
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh) || !o.geometry.getAttribute('position')) return;
    const g = o.geometry as THREE.BufferGeometry;
    const P = g.getAttribute('position'), N = g.getAttribute('normal'), U = g.getAttribute('uv');
    const base = pos.length / 3;
    nm.getNormalMatrix(o.matrixWorld);
    for (let i = 0; i < P.count; i++) {
      v.fromBufferAttribute(P, i).applyMatrix4(o.matrixWorld); pos.push(v.x, v.y, v.z);
      if (N) { v.fromBufferAttribute(N, i).applyMatrix3(nm).normalize(); nrm.push(v.x, v.y, v.z); } else nrm.push(0, 0, 0);
      uv.push(U ? U.getX(i) : 0, U ? U.getY(i) : 0);
    }
    // With named parts, a mesh takes its part node's name: a multi-material node's meshes are called something else.
    let part: THREE.Object3D | null = named ? o : null;
    while (part && !PART_NODE.test(part.name) && !BODY_NODE.test(part.name)) part = part.parent;
    const node = nodeNames.push(part?.name || o.name || o.parent?.name || `mesh${nodeNames.length}`) - 1;
    const mats = [o.material].flat() as THREE.Material[];
    const matIds = mats.map((m) => { const k = materials.indexOf(m); return k >= 0 ? k : materials.push(m) - 1; });
    const idx = g.index ? Array.from(g.index.array) : Array.from({ length: P.count }, (_, i) => i);
    const groups = g.groups.length ? g.groups : [{ start: 0, count: idx.length, materialIndex: 0 }];
    for (const gr of groups) {
      for (let i = gr.start; i + 2 < Math.min(idx.length, gr.start + gr.count); i += 3) {
        index.push(base + idx[i]!, base + idx[i + 1]!, base + idx[i + 2]!);
        triMat.push(matIds[gr.materialIndex ?? 0] ?? matIds[0]!);
        triNode.push(node);
      }
    }
  });
  if (!index.length) throw new Error('No meshes found in that file');
  const m: Model = {
    pos: new Float32Array(pos), nrm: new Float32Array(nrm), uv: new Float32Array(uv), index: new Uint32Array(index),
    triMat: new Uint16Array(triMat), triNode: new Uint16Array(triNode), materials, nodeNames,
    piece: new Int32Array(triNode), pieces: nodeNames.map((name) => ({ name, tag: '' })),
  };
  if (m.nrm.every((x) => x === 0)) recomputeNormals(m);
  return m;
}

function recomputeNormals(m: Model) {
  const g = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(m.pos, 3)).setIndex(new THREE.BufferAttribute(m.index, 1));
  g.computeVertexNormals();
  m.nrm = g.getAttribute('normal').array as Float32Array;
}

export function bounds(m: Model, tris?: Iterable<number>) {
  const b = new THREE.Box3(), v = new THREE.Vector3();
  if (!tris) { for (let i = 0; i < m.pos.length; i += 3) b.expandByPoint(v.fromArray(m.pos, i)); return b; }
  for (const t of tris) for (let k = 0; k < 3; k++) b.expandByPoint(v.fromArray(m.pos, m.index[t * 3 + k]! * 3));
  return b;
}

export function transform(m: Model, mat: THREE.Matrix4) {
  const v = new THREE.Vector3(), nm = new THREE.Matrix3().getNormalMatrix(mat);
  for (let i = 0; i < m.pos.length; i += 3) {
    v.fromArray(m.pos, i).applyMatrix4(mat).toArray(m.pos, i);
    v.fromArray(m.nrm, i).applyMatrix3(nm).normalize().toArray(m.nrm, i);
  }
  // A mirroring transform flips winding.
  if (mat.determinant() < 0) for (let t = 0; t < m.index.length; t += 3) { const a = m.index[t + 1]!; m.index[t + 1] = m.index[t + 2]!; m.index[t + 2] = a; }
}

/** Origin height above the ground: spawn points expect a car's origin about this high. */
export const RIDE_HEIGHT = 0.75;

/** Scale to `length` along Z, centre on X/Z, ground at -RIDE_HEIGHT. Returns the matrix applied. */
export function fit(m: Model, length: number) {
  const b = bounds(m), size = b.getSize(new THREE.Vector3()), c = b.getCenter(new THREE.Vector3());
  const s = length / size.z;
  const mat = new THREE.Matrix4().makeScale(s, s, s).multiply(new THREE.Matrix4().makeTranslation(-c.x, -b.min.y - RIDE_HEIGHT / s, -c.z));
  transform(m, mat);
  return mat;
}

const NAME = {
  front: /head ?(light|lamp)|front|bonnet|hood|grill/i,
  rear: /tail ?(light|lamp)|brake ?light|rear|trunk|boot|exhaust/i,
};

/**
 * Auto-orient: the longest axis becomes forward, a Y-longest (Z-up) export is stood up, and front/rear named
 * materials or nodes (headlights, taillights, hood, trunk...) decide which end is the front. Then fit().
 */
export function autoOrient(m: Model, length: number) {
  const mats: THREE.Matrix4[] = [];
  const rot = (axis: THREE.Vector3, a: number) => { const r = new THREE.Matrix4().makeRotationAxis(axis, a); transform(m, r); mats.push(r); };
  let size = bounds(m).getSize(new THREE.Vector3());
  if (size.y > size.x && size.y > size.z) rot(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
  size = bounds(m).getSize(new THREE.Vector3());
  if (size.x > size.z) rot(new THREE.Vector3(0, 1, 0), Math.PI / 2);
  // Which end is the front: mean z of front-named vs rear-named triangles.
  let f = 0, nf = 0, r = 0, nr = 0;
  for (let t = 0; t < triCount(m); t++) {
    const name = `${m.nodeNames[m.triNode[t]!]} ${m.materials[m.triMat[t]!]!.name}`;
    const z = m.pos[m.index[t * 3]! * 3 + 2]!;
    if (NAME.front.test(name)) { f += z; nf++; } else if (NAME.rear.test(name)) { r += z; nr++; }
  }
  const c = bounds(m).getCenter(new THREE.Vector3()).z;
  const frontZ = nf ? f / nf : nr ? 2 * c - r / nr : c;
  if (frontZ < c) rot(new THREE.Vector3(0, 1, 0), Math.PI);
  mats.push(fit(m, length));
  return mats.reduce((acc, x) => x.clone().multiply(acc), new THREE.Matrix4());
}

// ---- Splitting --------------------------------------------------------------------------------------------------

/** Welded vertex ids: vertices at the same position (and same `salt`) share an id. */
function weldIds(m: Model, salt?: (v: number) => number) {
  const ids = new Int32Array(m.pos.length / 3);
  const map = new Map<string, number>();
  for (let i = 0; i < ids.length; i++) {
    const k = `${salt ? salt(i) : 0}|${Math.round(m.pos[i * 3]! * 1e4)},${Math.round(m.pos[i * 3 + 1]! * 1e4)},${Math.round(m.pos[i * 3 + 2]! * 1e4)}`;
    let id = map.get(k);
    if (id === undefined) map.set(k, id = map.size);
    ids[i] = id;
  }
  return ids;
}

function find(p: Int32Array, a: number) { while (p[a] !== a) { p[a] = p[p[a]!]!; a = p[a]!; } return a; }

/**
 * Auto-split: node hierarchy, then material groups, then disconnected islands. Islands smaller than `minTris`
 * fold into the nearest bigger piece so a model with a thousand bolts doesn't give a thousand pieces.
 * A node the model already names as a part stays one piece, whatever it is made of.
 */
export function autoSplit(m: Model, maxPieces = 120) {
  const n = triCount(m);
  const group = (t: number) => m.triNode[t]! * 65536 + m.triMat[t]!;
  // A vertex can sit in several groups; salt the weld with the group of the first triangle using it.
  const vGroup = new Int32Array(m.pos.length / 3).fill(-1);
  for (let t = 0; t < n; t++) for (let k = 0; k < 3; k++) { const v = m.index[t * 3 + k]!; if (vGroup[v] === -1) vGroup[v] = group(t); }
  const weld = weldIds(m, (v) => vGroup[v]!);
  const parent = Int32Array.from({ length: weld.length }, (_, i) => i);
  for (let t = 0; t < n; t++) {
    const a = find(parent, weld[m.index[t * 3]!]!);
    for (let k = 1; k < 3; k++) { const b = find(parent, weld[m.index[t * 3 + k]!]!); if (a !== b) parent[b] = a; }
  }
  const key = new Map<string, number>();
  const given = givenTag(m.nodeNames);
  const pieceOf = new Int32Array(n), counts: number[] = [], names: string[] = [], tags: (string | undefined)[] = [];
  for (let t = 0; t < n; t++) {
    const node = m.nodeNames[m.triNode[t]!]!, tag = given[m.triNode[t]!];
    const k = tag === undefined ? `${group(t)}:${find(parent, weld[m.index[t * 3]!]!)}` : node;
    let p = key.get(k);
    if (p === undefined) {
      key.set(k, p = counts.length);
      counts.push(0);
      tags.push(tag);
      const mat = m.materials[m.triMat[t]!]!.name || `material${m.triMat[t]}`;
      names.push(tag === undefined ? `${node} · ${mat}` : node);
    }
    pieceOf[t] = p;
    counts[p]!++;
  }
  // Keep the big islands; fold the rest into the nearest kept piece.
  const minTris = Math.max(12, n * 0.001);
  const order = counts.map((c, i) => i).sort((a, b) => counts[b]! - counts[a]!);
  const kept = new Set(order.filter((i, rank) => tags[i] !== undefined || (counts[i]! >= minTris && rank < maxPieces)));
  if (!kept.size) kept.add(order[0]!);
  const tris: number[][] = counts.map(() => []);
  for (let t = 0; t < n; t++) tris[pieceOf[t]!]!.push(t);
  const boxes = tris.map((ts) => bounds(m, ts));
  const centers = boxes.map((b) => b.getCenter(new THREE.Vector3()));
  const remap = new Int32Array(counts.length);
  const keptList = [...kept];
  const loose = keptList.filter((i) => tags[i] === undefined);
  const into = loose.length ? loose : keptList; // stray bolts don't join a named door if there's anywhere else
  for (let i = 0; i < counts.length; i++) {
    if (kept.has(i)) { remap[i] = i; continue; }
    let best = into[0]!, bd = Infinity;
    for (const j of into) { const d = boxes[j]!.distanceToPoint(centers[i]!); if (d < bd) { bd = d; best = j; } }
    remap[i] = best;
  }
  const dense = new Map(keptList.map((p, i) => [p, i]));
  const seen = new Map<string, number>();
  m.pieces = keptList.map((p) => {
    if (tags[p] !== undefined) return { name: names[p]!, tag: tags[p]!, fixed: true };
    const c = (seen.get(names[p]!) ?? 0) + 1;
    seen.set(names[p]!, c);
    return { name: c > 1 ? `${names[p]} ${c}` : names[p]!, tag: '' };
  });
  for (let t = 0; t < n; t++) m.piece[t] = dense.get(remap[pieceOf[t]!]!)!;
  return m.pieces.length;
}

export function trisOf(m: Model, p: number) {
  const out: number[] = [];
  for (let t = 0; t < m.piece.length; t++) if (m.piece[t] === p) out.push(t);
  return out;
}

/** Move triangles into a new piece (paint-split). Returns its index. */
export function newPiece(m: Model, tris: Iterable<number>, tag: string, name = tag || 'painted') {
  const p = m.pieces.push({ name, tag }) - 1;
  for (const t of tris) m.piece[t] = p;
  return p;
}

/** Merge pieces into the first one. */
export function merge(m: Model, into: number, others: number[]) {
  const set = new Set(others.filter((o) => o !== into));
  for (let t = 0; t < m.piece.length; t++) if (set.has(m.piece[t]!)) m.piece[t] = into;
}

/** Pieces that still own triangles. */
export function livePieces(m: Model) {
  const has = new Uint8Array(m.pieces.length);
  for (const p of m.piece) has[p] = 1;
  return m.pieces.map((p, i) => i).filter((i) => has[i]);
}

/** Triangle neighbours through shared (welded) vertices, for grow/shrink selection. */
export function adjacency(m: Model) {
  const weld = weldIds(m);
  const byVert = new Map<number, number[]>();
  for (let t = 0; t < triCount(m); t++) for (let k = 0; k < 3; k++) {
    const w = weld[m.index[t * 3 + k]!]!;
    let l = byVert.get(w);
    if (!l) byVert.set(w, l = []);
    l.push(t);
  }
  return (t: number) => {
    const out = new Set<number>();
    for (let k = 0; k < 3; k++) for (const u of byVert.get(weld[m.index[t * 3 + k]!]!)!) if (u !== t) out.add(u);
    return out;
  };
}
export function grow(sel: Set<number>, nb: (t: number) => Set<number>) {
  const out = new Set(sel);
  for (const t of sel) for (const u of nb(t)) out.add(u);
  return out;
}
export function shrink(sel: Set<number>, nb: (t: number) => Set<number>) {
  return new Set([...sel].filter((t) => [...nb(t)].every((u) => sel.has(u))));
}

// ---- Tagging ----------------------------------------------------------------------------------------------------

export const TAG_TYPES = ['hood', 'trunk', 'door', 'bumper', 'fender', 'spoiler', 'glass', 'light', 'wheel'] as const;
type TagType = (typeof TAG_TYPES)[number];
export const typeOf = (tag: string) => tag.replace(/_.*$/, '').replace(/\d+$/, '') as TagType | '';

const NAME_RULES: [RegExp, TagType][] = [
  // "Wheel Arches", "wheel well", "wheelhouse" are bodywork, not wheels.
  [/(?<!steering[\s_]?)wheel(?![\s_]*(arch|well|house|bay))|tire|tyre|\brim\b|rims|hubcap/i, 'wheel'],
  [/glass|window|windshield|windscreen/i, 'glass'],
  [/light|lamp|indicator|blinker/i, 'light'],
  [/door/i, 'door'],
  [/hood|bonnet/i, 'hood'],
  [/trunk|boot|tailgate|hatch/i, 'trunk'],
  [/bumper/i, 'bumper'],
  [/spoiler|wing/i, 'spoiler'],
  [/fender|mudguard/i, 'fender'],
];

function guessType(m: Model, p: number, tris: number[], car: THREE.Box3): TagType | '' {
  const t0 = tris[0]!;
  const name = `${m.nodeNames[m.triNode[t0]!]} ${m.materials[m.triMat[t0]!]!.name} ${m.pieces[p]!.name}`;
  for (const [re, type] of NAME_RULES) if (re.test(name)) return type;
  if (tris.length > triCount(m) * 0.35) return ''; // the main shell is body
  const b = bounds(m, tris), s = b.getSize(new THREE.Vector3()), c = b.getCenter(new THREE.Vector3());
  const C = car.getSize(new THREE.Vector3()), lo = car.min;
  const h = (c.y - lo.y) / C.y, zf = c.z / C.z, xs = Math.abs(c.x) / C.x;
  const round = s.y > 0.12 * C.y && Math.abs(s.y - s.z) < 0.25 * Math.max(s.y, s.z) && s.x < 0.8 * s.y;
  if (round && h < 0.4 && xs > 0.25) return 'wheel';
  if (s.y < 0.15 * Math.min(s.x, s.z) && h > 0.45) {
    if (zf > 0.12) return 'hood';
    if (zf < -0.3 && h > 0.75) return 'spoiler';
    if (zf < -0.2) return 'trunk';
  }
  if (s.x < 0.15 * Math.min(s.y, s.z) && xs > 0.35 && h < 0.7) return 'door';
  if (Math.abs(zf) > 0.4 && h < 0.45 && s.x > 0.6 * C.x && s.y < 0.3 * C.y) return 'bumper';
  return '';
}

/** Tag ids from type + where the piece sits: door_FL, light_RR, glass_left2, bumper_F... (+x is the car's left). */
function nameTags(m: Model, typed: { p: number; type: TagType; c: THREE.Vector3; s: THREE.Vector3 }[]) {
  const used = new Set(livePieces(m).filter((p) => m.pieces[p]!.fixed).map((p) => m.pieces[p]!.tag));
  const uniq = (id: string) => { let k = 1, out = id; while (used.has(out)) out = `${id}${++k}`; used.add(out); return out; };
  const side = (x: number) => (x > 0 ? 'L' : 'R');
  const glass = typed.filter((t) => t.type === 'glass');
  const cabinZ = glass.reduce((a, t) => a + t.c.z, 0) / Math.max(1, glass.length);
  for (const type of ['door'] as const) {
    for (const sd of ['L', 'R']) {
      const doors = typed.filter((t) => t.type === type && side(t.c.x) === sd).sort((a, b) => b.c.z - a.c.z);
      doors.forEach((t, i) => { m.pieces[t.p]!.tag = uniq(`door_${i === 0 ? 'F' : 'R'}${sd}`); });
    }
  }
  for (const t of typed) {
    const fr = t.c.z > 0 ? 'F' : 'R';
    if (t.type === 'door' || t.type === 'wheel') continue;
    if (t.type === 'glass') m.pieces[t.p]!.tag = uniq(t.s.x < Math.min(t.s.y, t.s.z) ? `glass_${t.c.x > 0 ? 'left' : 'right'}` : `glass_${t.c.z > cabinZ ? 'front' : 'rear'}`);
    else if (t.type === 'light' || t.type === 'fender') m.pieces[t.p]!.tag = uniq(`${t.type}_${fr}${side(t.c.x)}`);
    else if (t.type === 'bumper') m.pieces[t.p]!.tag = uniq(`bumper_${fr}`);
    else m.pieces[t.p]!.tag = uniq(t.type);
  }
}

/** Guess every untagged piece's tag from its node/material name, else from its shape and where it sits. */
export function autoTag(m: Model) {
  const car = bounds(m);
  const typed: Parameters<typeof nameTags>[1] = [];
  for (const p of livePieces(m)) {
    if (m.pieces[p]!.fixed) continue;
    const tris = trisOf(m, p);
    const type = typeOf(m.pieces[p]!.tag) || guessType(m, p, tris, car);
    if (!type) continue;
    const b = bounds(m, tris);
    typed.push({ p, type, c: b.getCenter(new THREE.Vector3()), s: b.getSize(new THREE.Vector3()) });
    m.pieces[p]!.tag = type;
  }
  nameTags(m, typed);
  detectWheels(m);
}

// ---- Wheels -----------------------------------------------------------------------------------------------------

export interface WheelInfo { piece: number; id: string; center: THREE.Vector3; radius: number }

/**
 * Wheel pieces → wheels: overlapping wheel pieces (tyre + rim + hub) merge, then axles are found by z and named
 * wheel_FL/FR, wheel_RL/RR, wheel_RL2/RR2 (front first; +x is left).
 */
export function detectWheels(m: Model): WheelInfo[] {
  const car = bounds(m).getSize(new THREE.Vector3());
  let ws = livePieces(m).filter((p) => typeOf(m.pieces[p]!.tag) === 'wheel').map((p) => ({ p, b: bounds(m, trisOf(m, p)) }));
  // Something far bigger than a wheel (a whole underbody tagged by name) would swallow every wheel it touches: untag it.
  ws = ws.filter(({ p, b }) => {
    const s = b.getSize(new THREE.Vector3());
    if (s.z < 0.4 * car.z && s.y < 0.75 * car.y) return true; // not x: one piece may hold a whole axle
    m.pieces[p]!.tag = '';
    return false;
  });
  for (let i = 0; i < ws.length; i++) for (let j = i + 1; j < ws.length; j++) {
    if (!ws[i]!.b.clone().expandByScalar(0.04).intersectsBox(ws[j]!.b)) continue; // rims sit just outside the tyre
    merge(m, ws[i]!.p, [ws[j]!.p]);
    ws[i]!.b.union(ws[j]!.b);
    ws.splice(j--, 1);
  }
  ws = ws.sort((a, b) => b.b.max.z - a.b.max.z);
  const axles: (typeof ws)[] = [];
  for (const w of ws) {
    const z = w.b.getCenter(new THREE.Vector3()).z;
    const ax = axles.find((a) => Math.abs(a[0]!.b.getCenter(new THREE.Vector3()).z - z) < 0.5);
    if (ax) ax.push(w); else axles.push([w]);
  }
  const out: WheelInfo[] = [];
  axles.forEach((ax, i) => {
    const axle = i === 0 ? 'F' : i === 1 ? 'R' : `R${i}`;
    for (const w of ax) {
      const c = w.b.getCenter(new THREE.Vector3()), s = w.b.getSize(new THREE.Vector3());
      const side = c.x > 0 ? 'L' : 'R';
      const id = axle.length > 1 ? `wheel_R${side}${axle.slice(1)}` : `wheel_${axle}${side}`;
      m.pieces[w.p]!.tag = id;
      out.push({ piece: w.p, id, center: c, radius: Math.max(s.y, s.z) / 2 });
    }
  });
  return out;
}

/** A wheel's centre: the admin's clicked override if there is one, else the detected one. */
export const wheelCenter = (w: WheelInfo, s: Pick<Settings, 'wheelCenter'>) => {
  const o = s.wheelCenter[w.id];
  return o ? new THREE.Vector3(...o) : w.center;
};

/**
 * The centre for a click on a wheel's face: y and z from the click, x halfway across the tyre on the clicked side
 * (vertices of `piece` within `radius` of the click in the y-z plane), so a piece holding the whole axle still works.
 */
export function wheelCenterAt(m: Model, piece: number, hit: THREE.Vector3, radius: number) {
  let lo = Infinity, hi = -Infinity;
  for (const t of trisOf(m, piece)) for (let k = 0; k < 3; k++) {
    const i = m.index[t * 3 + k]! * 3, x = m.pos[i]!;
    if (Math.sign(x) !== Math.sign(hit.x) || Math.hypot(m.pos[i + 1]! - hit.y, m.pos[i + 2]! - hit.z) > radius) continue;
    lo = Math.min(lo, x); hi = Math.max(hi, x);
  }
  return new THREE.Vector3(lo <= hi ? (lo + hi) / 2 : hit.x, hit.y, hit.z);
}

// ---- Physics + build --------------------------------------------------------------------------------------------

/** Convex hulls along the car: z-slabs of the non-wheel geometry, each reduced to its 26-direction extreme points. */
export function hulls(m: Model, count: number, skip: (t: number) => boolean) {
  const b = new THREE.Box3(), v = new THREE.Vector3();
  const verts: number[] = [];
  const seen = new Uint8Array(m.pos.length / 3);
  for (let t = 0; t < triCount(m); t++) {
    if (skip(t)) continue;
    for (let k = 0; k < 3; k++) { const i = m.index[t * 3 + k]!; if (!seen[i]) { seen[i] = 1; verts.push(i); b.expandByPoint(v.fromArray(m.pos, i * 3)); } }
  }
  const dirs: THREE.Vector3[] = [];
  for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) for (const z of [-1, 0, 1]) if (x || y || z) dirs.push(new THREE.Vector3(x, y, z).normalize());
  const len = b.max.z - b.min.z, out: number[][] = [];
  for (let s = 0; s < count; s++) {
    const z0 = b.min.z + (len * s) / count - len * 0.02, z1 = b.min.z + (len * (s + 1)) / count + len * 0.02;
    const best = dirs.map(() => ({ d: -Infinity, i: -1 }));
    for (const i of verts) {
      v.fromArray(m.pos, i * 3);
      if (v.z < z0 || v.z > z1) continue;
      dirs.forEach((d, k) => { const x = d.dot(v); if (x > best[k]!.d) best[k] = { d: x, i }; });
    }
    const pts = [...new Set(best.map((x) => x.i).filter((i) => i >= 0))].flatMap((i) => Array.from(m.pos.subarray(i * 3, i * 3 + 3), (x) => Math.round(x * 1000) / 1000));
    if (pts.length >= 12) out.push(pts);
  }
  return out;
}

const HP = 745.7; // W
/**
 * Engine, gearbox and gearing from what you'd read on a spec sheet. Peak power sits at 85% of redline with a broad
 * torque plateau below it; top gear reaches the top speed just under redline, the lower gears spread geometrically.
 * Acceleration then falls out of the physics: wheel force = torque x ratio / radius, against the car's mass.
 */
export function powertrain(s: Pick<Settings, 'hp' | 'redlineRpm' | 'gearCount' | 'shiftTime' | 'topSpeedKph'>, wheelRadius: number) {
  const R = s.redlineRpm, w = (rpm: number) => (rpm * 2 * Math.PI) / 60;
  const Tp = (s.hp * HP) / w(0.85 * R); // torque at peak power
  const idleRpm = Math.round(Math.max(600, 0.13 * R));
  const torqueCurve = ([[idleRpm, 0.72], [0.4 * R, 1], [0.6 * R, 1.12], [0.85 * R, 1], [R, 0.8]] as const).map(([r, k]): [number, number] => [Math.round(r), Math.round(k * Tp)]);
  const finalDrive = 3.7, n = Math.max(1, Math.round(s.gearCount));
  const top = (w(0.95 * R) * wheelRadius) / (s.topSpeedKph / 3.6) / finalDrive;
  const spread = n > 1 ? Math.min(4.5, 1.6 + 0.35 * n) : 1;
  const gears = Array.from({ length: n }, (_, i) => Math.round(top * spread ** (n > 1 ? (n - 1 - i) / (n - 1) : 0) * 1000) / 1000);
  return {
    torqueCurve, idleRpm, redlineRpm: R, gears, reverseRatio: gears[0]!, finalDrive, efficiency: 0.85,
    shiftUpRpm: Math.round(0.93 * R), shiftDownRpm: Math.round(Math.max(idleRpm * 1.5, 0.45 * R)), shiftTime: s.shiftTime,
  };
}
/** Peak horsepower of a torque curve (for editing cars made before the spec-sheet inputs). */
export const peakHp = (curve: [number, number][]) => Math.round(Math.max(...curve.map(([r, t]) => (t * r * 2 * Math.PI) / 60)) / HP);

export interface Settings {
  id: string; name: string; blurb: string; rating: 'mild' | 'crude' | 'filthy';
  mass: number; drivetrain: 'FWD' | 'RWD' | 'AWD'; toughness: number; topSpeedKph: number;
  /** Spec sheet: peak horsepower, redline, forward gears, seconds the power is cut for each shift. */
  hp: number; redlineRpm: number; gearCount: number; shiftTime: number;
  /** Suspension: spring stiffness and rest length (ride height), metres. */
  stiffness: number; restLength: number;
  centerOfMass: [number, number, number]; hullCount: number; steerRear: boolean;
  engine: 'front' | 'mid' | 'rear'; horn: string; paintMaterial: string; paintColor: string;
  /** Recorded engine id (a car with no recording uses the sedan's) and its pitch multiplier. */
  engineSound: string; enginePitch: number;
  /** Supercharger whine (level 0 = none), its pitch order and whistle-to-whine blend; see CarDef.supercharger. */
  chargerLevel: number; chargerOrder: number; chargerWhine: number;
  /** Per wheel id: radius override. */
  wheelRadius: Record<string, number>;
  /** Per wheel id: centre override in car space, clicked on the model in step 4. */
  wheelCenter: Record<string, [number, number, number]>;
}

const MAX_CRUSH: Record<string, number> = { body: 0.4, hood: 0.3, trunk: 0.3, door: 0.25, bumper: 0.3, fender: 0.3, spoiler: 0.3, glass: 0.15, light: 0.1 };
const HINGE: Record<string, 'front' | 'rear'> = { hood: 'rear', trunk: 'front', door: 'front' };
/** Resting suspension length as a fraction of rest length (measured: suspension force scales with mass). */
export const SAG = 0.75;

/** Untagged triangles become body panels by where they sit. */
function bodyRegion(m: Model, t: number, car: THREE.Box3) {
  let x = 0, y = 0, z = 0;
  for (let k = 0; k < 3; k++) { const i = m.index[t * 3 + k]! * 3; x += m.pos[i]!; y += m.pos[i + 1]!; z += m.pos[i + 2]!; }
  x /= 3; y /= 3; z /= 3;
  const s = car.getSize(new THREE.Vector3());
  if ((y - car.min.y) / s.y > 0.72) return 'roof';
  if (z > s.z * 0.22) return 'body_front';
  if (z < -s.z * 0.22) return 'body_rear';
  return x > 0 ? 'body_left' : 'body_right';
}

export function defaultSettings(m: Model): Settings {
  // A material named like paint wins. Otherwise the most-used material, unless it carries a texture: then it's
  // probably the whole car's texture atlas, and painting it would turn the car one solid colour.
  const used = m.materials[[...m.triMat].reduce((acc, k) => { acc[k] = (acc[k] ?? 0) + 1; return acc; }, [] as number[]).reduce((best, c, i, a) => (c > (a[best] ?? 0) ? i : best), 0)];
  const paint = m.materials.find((x) => /paint|body|carpaint|exterior/i.test(x.name)) ?? ((used as THREE.MeshStandardMaterial | undefined)?.map ? undefined : used);
  return {
    id: 'new-car', name: 'New Car', blurb: 'Previous owner: unknown.', rating: 'crude',
    mass: 1350, drivetrain: 'RWD', toughness: 1, topSpeedKph: 185, hp: 180, redlineRpm: 6800, gearCount: 5, shiftTime: 0.3, stiffness: 26, restLength: 0.35,
    centerOfMass: [0, 0.45 - RIDE_HEIGHT, 0], hullCount: 4, steerRear: false, engine: 'front', horn: 'default', engineSound: 'sedan', enginePitch: 1, chargerLevel: 0, chargerOrder: 10, chargerWhine: 0.8,
    paintMaterial: paint?.name ?? '', paintColor: '#c8321e', wheelRadius: {}, wheelCenter: {},
  };
}

/**
 * The finished car: car.json plus a three.js scene with one mesh per part (named by part id, car space) and one per
 * wheel (centred on the wheel), ready for GLTFExporter.
 */
/** The car.json `supercharger` block for these settings; undefined when the level is 0. */
export const chargerOf = (s: Settings): CarDef['supercharger'] => (s.chargerLevel > 0 ? { level: s.chargerLevel, order: s.chargerOrder, whine: s.chargerWhine } : undefined);

export function buildCar(m: Model, s: Settings): { def: CarDef; scene: THREE.Scene } {
  const wheels = detectWheels(m);
  for (const w of wheels) w.center = wheelCenter(w, s);
  if (wheels.length < 4 || wheels.length > 6) throw new Error(`Need 4–6 wheels, found ${wheels.length}. Tag the wheel pieces.`);
  const wheelOf = new Map(wheels.map((w) => [w.piece, w]));
  const car = bounds(m);
  const byPart = new Map<string, number[]>();
  for (let t = 0; t < triCount(m); t++) {
    const p = m.piece[t]!;
    if (wheelOf.has(p)) continue;
    const id = m.pieces[p]!.tag || bodyRegion(m, t, car);
    let l = byPart.get(id);
    if (!l) byPart.set(id, l = []);
    l.push(t);
  }
  const scene = new THREE.Scene();
  const mesh = (name: string, tris: number[], offset = new THREE.Vector3()) => {
    // Compact vertices; triangles sorted by material so each material is one group.
    tris = [...tris].sort((a, b) => m.triMat[a]! - m.triMat[b]!);
    const remap = new Map<number, number>(), P: number[] = [], N: number[] = [], U: number[] = [], I: number[] = [];
    const g = new THREE.BufferGeometry(), mats: THREE.Material[] = [];
    for (const t of tris) {
      if (!mats.includes(m.materials[m.triMat[t]!]!)) { mats.push(m.materials[m.triMat[t]!]!); g.addGroup(I.length, 0, mats.length - 1); }
      for (let k = 0; k < 3; k++) {
        const v = m.index[t * 3 + k]!;
        let r = remap.get(v);
        if (r === undefined) {
          remap.set(v, r = P.length / 3);
          P.push(m.pos[v * 3]! - offset.x, m.pos[v * 3 + 1]! - offset.y, m.pos[v * 3 + 2]! - offset.z);
          N.push(m.nrm[v * 3]!, m.nrm[v * 3 + 1]!, m.nrm[v * 3 + 2]!);
          U.push(m.uv[v * 2]!, m.uv[v * 2 + 1]!);
        }
        I.push(r);
      }
      g.groups[g.groups.length - 1]!.count += 3;
    }
    g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)).setAttribute('normal', new THREE.Float32BufferAttribute(N, 3))
      .setAttribute('uv', new THREE.Float32BufferAttribute(U, 2)).setIndex(I);
    if (mats.length === 1) g.clearGroups();
    const o = new THREE.Mesh(g, mats.length === 1 ? mats[0] : mats);
    o.name = name;
    scene.add(o);
  };
  for (const [id, tris] of byPart) mesh(id, tris);

  const frontAxle = Math.max(...wheels.map((w) => w.center.z));
  const isFront = (w: WheelInfo) => w.center.z > frontAxle - 0.5;
  const defWheels = wheels.map((w) => {
    const radius = s.wheelRadius[w.id] ?? Math.round(w.radius * 1000) / 1000;
    mesh(w.id, trisOf(m, w.piece), w.center);
    return {
      part: w.id, node: w.id, radius,
      position: [w.center.x, w.center.y + s.restLength * SAG, w.center.z].map((x) => Math.round(x * 1000) / 1000) as [number, number, number],
      steer: s.steerRear ? !isFront(w) : isFront(w),
      drive: s.drivetrain === 'AWD' || (s.drivetrain === 'FWD') === isFront(w),
    };
  });
  const size = car.getSize(new THREE.Vector3());
  const ez = s.engine === 'front' ? size.z * 0.32 : s.engine === 'rear' ? -size.z * 0.32 : 0;
  const parts: CarDef['parts'] = [...byPart.keys()].sort().map((id) => {
    const type = id.startsWith('body_') || id === 'roof' ? 'body' : typeOf(id) || 'body';
    return { id, type, node: id, maxCrush: MAX_CRUSH[type] ?? 0.3, ...(HINGE[type] ? { hinge: HINGE[type] } : {}) };
  });
  parts.push({ id: 'engine', type: 'engine', maxCrush: 0, zone: { center: [0, 0, Math.round(ez * 100) / 100], radius: 0.6 } });
  const skip = (t: number) => wheelOf.has(m.piece[t]!);
  const def = CarDefSchema.parse({
    id: s.id, name: s.name, blurb: s.blurb, rating: s.rating, mass: s.mass, centerOfMass: s.centerOfMass, drivetrain: s.drivetrain,
    ...powertrain(s, defWheels[0]!.radius), brakeForce: 0.04 * s.mass, maxSteerDeg: 34, topSpeedKph: s.topSpeedKph, toughness: s.toughness, horn: s.horn, paintColor: s.paintColor,
    ...(s.engineSound ? { engineSound: s.engineSound } : {}), ...(s.enginePitch !== 1 ? { enginePitch: s.enginePitch } : {}),
    ...(chargerOf(s) ? { supercharger: chargerOf(s) } : {}),
    paintMaterial: s.paintMaterial, model: 'car.glb',
    parts,
    colliders: hulls(m, s.hullCount, skip).map((points) => ({ type: 'hull', points })),
    suspension: { restLength: s.restLength, maxTravel: 0.3, stiffness: s.stiffness, compression: 2.6, relaxation: 3.4, maxForce: 40000 * (s.mass / 1300), frictionSlip: 2.2, sideFrictionStiffness: 1 },
    wheels: defWheels,
  });
  return { def, scene };
}

// ---- Editing a published car ------------------------------------------------------------------------------------

/**
 * A published car back into the editor: its glb scene (one node per part, wheels centred on their own origin) and
 * its car.json. Returns the model in car space, tagged by node, and the settings that rebuild the same car.
 */
export function importCar(root: THREE.Object3D, def: CarDef): { model: Model; settings: Settings } {
  // Name every mesh after the part/wheel node above it, so a multi-material part stays one tag.
  const wanted = new Set([...def.parts.map((p) => p.node), ...def.wheels.map((w) => w.node)].filter(Boolean));
  root.traverse((o) => {
    let n: THREE.Object3D | null = o;
    while (n && !wanted.has(n.name)) n = n.parent;
    if (n) o.name = n.name;
  });
  const m = importScene(root);
  const rest = def.suspension.restLength * SAG;
  const centre = new Map(def.wheels.filter((w) => w.node).map((w) => [w.node!, new THREE.Vector3(w.position[0], w.position[1] - rest, w.position[2])]));
  // Wheel meshes were built around the wheel centre: move them back onto the car.
  const moved = new Uint8Array(m.pos.length / 3);
  for (let t = 0; t < triCount(m); t++) {
    const c = centre.get(m.nodeNames[m.triNode[t]!]!);
    if (c) for (let k = 0; k < 3; k++) { const v = m.index[t * 3 + k]!; if (!moved[v]) { moved[v] = 1; m.pos[v * 3]! += c.x; m.pos[v * 3 + 1]! += c.y; m.pos[v * 3 + 2]! += c.z; } }
  }
  // Body panels (body_front, roof...) are re-derived on build; every other node name is its tag.
  m.pieces.forEach((p) => { p.tag = /^(body_|roof$)/.test(p.name) ? '' : p.name; });

  const s = defaultSettings(m);
  const ez = def.parts.find((p) => p.type === 'engine')?.zone?.center[2] ?? 0, len = bounds(m).getSize(new THREE.Vector3()).z;
  Object.assign(s, {
    id: def.id, name: def.name, blurb: def.blurb, rating: def.rating, mass: def.mass, drivetrain: def.drivetrain, toughness: def.toughness,
    topSpeedKph: def.topSpeedKph, hp: peakHp(def.torqueCurve), redlineRpm: def.redlineRpm, gearCount: def.gears.length, shiftTime: def.shiftTime ?? 0,
    stiffness: def.suspension.stiffness, restLength: def.suspension.restLength, centerOfMass: [...def.centerOfMass], hullCount: def.colliders.length, horn: def.horn,
    paintMaterial: def.paintMaterial ?? s.paintMaterial, paintColor: def.paintColor, engineSound: def.engineSound ?? def.id, enginePitch: def.enginePitch ?? 1,
    chargerLevel: def.supercharger?.level ?? 0, chargerOrder: def.supercharger?.order ?? 10, chargerWhine: def.supercharger?.whine ?? 0.8,
    engine: ez > len * 0.1 ? 'front' : ez < -len * 0.1 ? 'rear' : 'mid',
  });
  const front = Math.max(...def.wheels.map((w) => w.position[2]));
  s.steerRear = def.wheels.some((w) => w.steer && w.position[2] < front - 0.5);
  // Wheel radius and hand-placed centres: keep whatever differs from what detection finds.
  for (const w of detectWheels(m)) {
    const d = def.wheels.find((x) => x.node === w.id);
    if (!d) continue;
    s.wheelRadius[w.id] = d.radius;
    const c = centre.get(w.id)!;
    if (c.distanceTo(w.center) > 0.005) s.wheelCenter[w.id] = c.toArray() as [number, number, number];
  }
  return { model: m, settings: s };
}
