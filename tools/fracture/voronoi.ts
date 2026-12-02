// Voronoi fracture of a convex polyhedron by half-space clipping. No dependencies; deterministic for a given seed.

export type V3 = [number, number, number];
/** A face polygon (convex, points in order). `inside` marks a cut face, which gets the interior material. */
export interface Face { pts: V3[]; inside: boolean }
export interface Cell { faces: Face[]; centroid: V3 }

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3) => scale(a, 1 / (Math.hypot(...a) || 1));
const mean = (pts: V3[]) => scale(pts.reduce(add, [0, 0, 0] as V3), 1 / pts.length);

/** mulberry32: small seeded PRNG so the same seed always gives the same pieces. */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The six faces of an axis-aligned box, through an optional point transform (node matrix). */
export function boxFaces(min: V3, max: V3, xf: (p: V3) => V3 = (p) => p): Face[] {
  const c = (i: number): V3 => xf([i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]]);
  return [[0, 2, 6, 4], [1, 5, 7, 3], [0, 4, 5, 1], [2, 3, 7, 6], [0, 1, 3, 2], [4, 6, 7, 5]].map((q) => ({ pts: q.map(c), inside: false }));
}

/** Keep the part of a convex polyhedron with n·x <= d, capping the cut with a new inside face. */
export function clip(faces: Face[], n: V3, d: number, eps = 1e-7): Face[] {
  const out: Face[] = [];
  const cut: V3[] = [];
  for (const f of faces) {
    const kept: V3[] = [];
    for (let i = 0; i < f.pts.length; i++) {
      const a = f.pts[i]!, b = f.pts[(i + 1) % f.pts.length]!;
      const da = dot(n, a) - d, db = dot(n, b) - d;
      if (da <= eps) kept.push(a);
      if (Math.abs(da) <= eps) cut.push(a);
      if ((da < -eps && db > eps) || (da > eps && db < -eps)) {
        const p = add(a, scale(sub(b, a), da / (da - db)));
        kept.push(p);
        cut.push(p);
      }
    }
    if (kept.length >= 3) out.push({ pts: kept, inside: f.inside });
  }
  // Cap: the cut points, deduplicated and ordered around their centre in the plane.
  const uniq: V3[] = [];
  for (const p of cut) if (!uniq.some((q) => Math.hypot(...sub(p, q)) < 1e-6)) uniq.push(p);
  if (uniq.length >= 3) {
    const c = mean(uniq);
    const u = norm(sub(uniq[0]!, c)), w = cross(n, u);
    uniq.sort((p, q) => Math.atan2(dot(sub(p, c), w), dot(sub(p, c), u)) - Math.atan2(dot(sub(q, c), w), dot(sub(q, c), u)));
    out.push({ pts: uniq, inside: true });
  }
  return out;
}

/** Split a convex polyhedron into one cell per seed (cells of seeds outside it may come back empty and are dropped). */
export function voronoiCells(faces: Face[], seeds: V3[]): Cell[] {
  const cells: Cell[] = [];
  for (const s of seeds) {
    let cell = faces;
    for (const t of seeds) {
      if (t === s) continue;
      const n = sub(t, s);
      cell = clip(cell, n, dot(n, scale(add(s, t), 0.5)));
      if (!cell.length) break;
    }
    if (cell.length >= 4) cells.push({ faces: cell, centroid: mean(cell.flatMap((f) => f.pts)) });
  }
  return cells;
}

/** Triangles of a cell, wound outward (a convex cell: away from its centroid). */
export function triangulate(cell: Cell): { tris: V3[]; inside: boolean }[] {
  return cell.faces.map((f) => {
    const tris: V3[] = [];
    for (let i = 1; i + 1 < f.pts.length; i++) {
      const a = f.pts[0]!;
      let b = f.pts[i]!, c = f.pts[i + 1]!;
      const nrm = cross(sub(b, a), sub(c, a));
      if (Math.hypot(...nrm) < 1e-10) continue;
      if (dot(nrm, sub(a, cell.centroid)) < 0) [b, c] = [c, b];
      tris.push(a, b, c);
    }
    return { tris, inside: f.inside };
  });
}

/** Volume of a closed, outward-wound triangle soup (divergence theorem). */
export function volume(tris: V3[]) {
  let v = 0;
  for (let i = 0; i < tris.length; i += 3) v += dot(tris[i]!, cross(tris[i + 1]!, tris[i + 2]!)) / 6;
  return v;
}
