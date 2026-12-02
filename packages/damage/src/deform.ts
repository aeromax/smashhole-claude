// Deterministic mesh deformation. Uses only + - * / and sqrt, which IEEE-754 makes bit-identical on
// every browser, so the same impact event dents every client's copy of a car the same way.

export type V3 = readonly [number, number, number];

/** A part's visual mesh in car-local space. `rest` is the undamaged copy of `positions`. */
export interface DeformableMesh {
  positions: Float32Array;
  rest: Float32Array;
  /** Furthest any vertex may move from rest, metres, so cars don't turn inside out. */
  maxCrush: number;
}

export interface DeformOptions {
  /** Dent radius at magnitude 1, metres. r = baseRadius * sqrt(magnitude). */
  baseRadius: number;
  /** Peak push at the impact centre per unit magnitude, metres. */
  depthPerMagnitude: number;
  /** 0..1 amount of seeded per-vertex noise for crumple texture. */
  noise: number;
}

/** Integer hash -> [0, 1). Pure integer math, identical everywhere. */
export function hash01(a: number, b: number): number {
  let h = (Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0;
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

/**
 * Push vertices within r of `localPoint` along `localDir` (unit vector, into the car) with smooth
 * falloff and seeded noise, clamped to `maxCrush` from rest. Returns how many vertices moved.
 */
export function deform(mesh: DeformableMesh, localPoint: V3, localDir: V3, magnitude: number, seed: number, opt: DeformOptions): number {
  if (magnitude <= 0) return 0;
  const r = opt.baseRadius * Math.sqrt(magnitude);
  const r2 = r * r;
  const depth = opt.depthPerMagnitude * magnitude;
  const { positions: p, rest, maxCrush } = mesh;
  const max2 = maxCrush * maxCrush;
  const [px, py, pz] = localPoint;
  const [dx, dy, dz] = localDir;
  let moved = 0;
  for (let i = 0; i < p.length; i += 3) {
    const ox = p[i]! - px, oy = p[i + 1]! - py, oz = p[i + 2]! - pz;
    const d2 = ox * ox + oy * oy + oz * oz;
    if (d2 >= r2) continue;
    const t = 1 - d2 / r2;
    // Noise keyed on the quantised rest position, so coincident vertices (box edges, part seams) move together.
    const key = Math.imul(Math.round(rest[i]! * 1000), 73856093) ^ Math.imul(Math.round(rest[i + 1]! * 1000), 19349663) ^ Math.imul(Math.round(rest[i + 2]! * 1000), 83492791);
    const n = 1 - opt.noise + 2 * opt.noise * hash01(key, seed);
    const push = depth * t * t * n;
    let x = p[i]! + dx * push, y = p[i + 1]! + dy * push, z = p[i + 2]! + dz * push;
    // Clamp total displacement from rest.
    const ex = x - rest[i]!, ey = y - rest[i + 1]!, ez = z - rest[i + 2]!;
    const e2 = ex * ex + ey * ey + ez * ez;
    if (e2 > max2) {
      const s = maxCrush / Math.sqrt(e2);
      x = rest[i]! + ex * s; y = rest[i + 1]! + ey * s; z = rest[i + 2]! + ez * s;
    }
    p[i] = x; p[i + 1] = y; p[i + 2] = z;
    moved++;
  }
  return moved;
}
