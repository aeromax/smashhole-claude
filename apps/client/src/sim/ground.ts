import { groundConfig, type ImpactEvent, type MapDef, type Surface } from '@smashhole/shared';

// Deformable ground as a height grid. Pure data + maths: wheels push samples down and spill the volume to raised edges.

export interface Grid {
  x0: number; z0: number; cell: number;
  /** Cells per axis; samples are (nx+1)*(nz+1), index iz*(nx+1)+ix. */
  nx: number; nz: number;
  height: Float32Array; surface: Uint8Array; disturbed: Uint8Array;
  tilesX: number; tilesZ: number;
}

export const SURFACES: readonly Surface[] = ['concrete', 'grass', 'dirt', 'mud'];
const cfg = groundConfig;
const def = (g: Grid, i: number) => cfg.surfaces[SURFACES[g.surface[i]!]!];

export interface WheelContact {
  x: number; z: number; heading: number; width: number; length: number;
  /** Newtons on this wheel. */
  load: number; slipLong: number; dt: number;
  /** |forward speed| of the wheel over the ground, m/s. */
  speed: number;
}

const inCircle = (x: number, z: number, p: readonly number[], r: number) => (x - p[0]!) ** 2 + (z - p[2]!) ** 2 <= r * r;
const inBox = (x: number, z: number, cx: number, cz: number, hx: number, hz: number, yaw: number) => {
  const dx = x - cx, dz = z - cz, c = Math.cos(yaw), s = Math.sin(yaw);
  return Math.abs(c * dx - s * dz) <= hx && Math.abs(s * dx + c * dz) <= hz;
};

export function createGrid(map: MapDef): Grid | null {
  const t = map.terrain;
  if (!t) return null;
  const tc = cfg.tileCells;
  const nx = Math.round(t.size[0] / t.cell), nz = Math.round(t.size[1] / t.cell);
  const g: Grid = {
    x0: t.center[0] - t.size[0] / 2, z0: t.center[1] - t.size[1] / 2, cell: t.cell, nx, nz,
    height: new Float32Array((nx + 1) * (nz + 1)), surface: new Uint8Array((nx + 1) * (nz + 1)), disturbed: new Uint8Array((nx + 1) * (nz + 1)),
    tilesX: Math.ceil(nx / tc), tilesZ: Math.ceil(nz / tc),
  };
  const solid = map.blocks.filter((b) => b.solid);
  const base = SURFACES.indexOf(t.surface);
  for (let iz = 0; iz <= nz; iz++) for (let ix = 0; ix <= nx; ix++) {
    const x = g.x0 + ix * t.cell, z = g.z0 + iz * t.cell;
    let s = base;
    if (t.zones.some((q) => inCircle(x, z, q.position, q.radius)) || map.mud.some((m) => inCircle(x, z, m.position, m.radius))) s = SURFACES.indexOf('mud');
    if (solid.some((b) => inBox(x, z, b.center[0], b.center[2], b.half[0], b.half[2], b.rot[1]))
      || map.ramps.some((r) => inBox(x, z, r.position[0], r.position[2], r.width / 2, r.length / 2, r.yaw))) s = 0;
    g.surface[iz * (nx + 1) + ix] = s;
  }
  return g;
}

export function resetGrid(g: Grid) { g.height.fill(0); g.disturbed.fill(0); }

export const tileIndex = (g: Grid, tx: number, tz: number) => tz * g.tilesX + tx;

/** Tiles own samples [t*tileCells, (t+1)*tileCells] inclusive, so a sample on a seam belongs to both neighbours. */
function touch(g: Grid, ix: number, iz: number, dirty: Set<number>) {
  const tc = cfg.tileCells;
  const xs = [Math.floor(ix / tc)], zs = [Math.floor(iz / tc)];
  if (ix % tc === 0 && ix > 0) xs.push(ix / tc - 1);
  if (iz % tc === 0 && iz > 0) zs.push(iz / tc - 1);
  for (const tz of zs) for (const tx of xs) if (tx < g.tilesX && tz < g.tilesZ) dirty.add(tileIndex(g, tx, tz));
}

/** Raise sample i by up to `amount`, never above the rim cap; the excess is dropped. */
function spill(g: Grid, ix: number, iz: number, amount: number, dirty: Set<number>) {
  const i = iz * (g.nx + 1) + ix;
  const s = def(g, i);
  const add = Math.min(amount, s.maxDepth * cfg.rimMaxFactor - g.height[i]!);
  if (add <= 0) return;
  g.height[i]! += add;
  touch(g, ix, iz, dirty);
}

export function applyWheel(g: Grid, c: WheelContact, dirty: Set<number>): void {
  if (c.load < 1) return; // an unloaded wheel leaves no mark, whoever's copy of the ground this is
  const hw = Math.max(c.width / 2, g.cell / 2), hl = Math.max(c.length / 2, g.cell / 2);
  const fx = Math.sin(c.heading), fz = Math.cos(c.heading);
  const slip = Math.abs(c.slipLong);
  const spun = Math.min(slip, cfg.slipCap) * c.dt, rolled = c.speed * c.dt;
  // Rolling packs by distance (each pass sinks about the same at any speed); wheelspin digs by time.
  const rate = (c.load / 1e4) * (cfg.roll * rolled + cfg.spin * spun);
  const ext = Math.max(hw, hl) + g.cell;
  const lo = (v: number, v0: number) => Math.max(0, Math.floor((v - ext - v0) / g.cell));
  const hi = (v: number, v0: number, n: number) => Math.min(n, Math.ceil((v + ext - v0) / g.cell));
  // Rounded to a whole byte step: crawling under ~0.15 m/s at 60 Hz leaves no wear.
  const disturb = Math.round(cfg.disturbPerMetre * rolled + cfg.disturbPerSecond * spun);
  const sides: number[] = [], back: number[] = [];
  let removed = 0;
  for (let iz = lo(c.z, g.z0); iz <= hi(c.z, g.z0, g.nz); iz++) for (let ix = lo(c.x, g.x0); ix <= hi(c.x, g.x0, g.nx); ix++) {
    const dx = g.x0 + ix * g.cell - c.x, dz = g.z0 + iz * g.cell - c.z;
    const u = dx * fx + dz * fz, v = dx * fz - dz * fx;
    const au = Math.abs(u), av = Math.abs(v), i = iz * (g.nx + 1) + ix;
    if (au <= hl && av <= hw) {
      const s = def(g, i);
      if (s.maxDepth <= 0) continue;
      const h = g.height[i]!, wear = g.disturbed[i]!;
      // Settling alone stops at settleDepth; rolling and spin go on down to maxDepth.
      const settle = Math.max(0, Math.min(s.softness * cfg.settlePerSecond * c.dt, h + cfg.settleDepth));
      g.height[i] = h - Math.max(0, Math.min(s.softness * rate + settle, h + s.maxDepth));
      removed += h - g.height[i]!; // what Float32 kept: at max depth a rounding-sized cut can vanish
      g.disturbed[i] = Math.min(255, wear + disturb);
      // Only real changes rebuild the tile: a parked wheel, or one in a hole that is already full depth and fully churned, doesn't.
      if (g.height[i] !== h || g.disturbed[i] !== wear) touch(g, ix, iz, dirty);
    } else if (au <= hl && av <= hw + g.cell) sides.push(ix, iz);
    else if (av <= hw && au <= hl + g.cell && (c.slipLong > 0 ? u < 0 : u > 0)) back.push(ix, iz);
  }
  if (removed <= 0) return;
  // Spinning wheels throw a share behind them (no back cells, e.g. at the grid edge: everything goes to the sides).
  const toBack = slip > 0.5 && back.length ? removed * cfg.backShare : 0;
  const put = (cells: number[], total: number) => { for (let k = 0; k < cells.length; k += 2) spill(g, cells[k]!, cells[k + 1]!, total / (cells.length / 2), dirty); };
  put(back, toBack);
  put(sides, removed - toBack);
}

export function applyCrater(g: Grid, x: number, z: number, radius: number, depth: number, dirty: Set<number>): void {
  const D = Math.min(depth, cfg.craterMaxDepth), rimOuter = radius * 1.4;
  const lo = (v: number, v0: number) => Math.max(0, Math.floor((v - rimOuter - v0) / g.cell));
  const hi = (v: number, v0: number, n: number) => Math.min(n, Math.ceil((v + rimOuter - v0) / g.cell));
  const ring: number[] = [];
  let removed = 0;
  for (let iz = lo(z, g.z0); iz <= hi(z, g.z0, g.nz); iz++) for (let ix = lo(x, g.x0); ix <= hi(x, g.x0, g.nx); ix++) {
    const r = Math.hypot(g.x0 + ix * g.cell - x, g.z0 + iz * g.cell - z), i = iz * (g.nx + 1) + ix;
    if (r < radius) {
      const s = def(g, i);
      const d = Math.max(0, Math.min(D * 0.5 * (1 + Math.cos(Math.PI * r / radius)), g.height[i]! + s.maxDepth));
      if (d <= 0) continue;
      g.height[i]! -= d;
      removed += d;
      touch(g, ix, iz, dirty);
    } else if (r <= rimOuter) ring.push(ix, iz);
  }
  for (let k = 0; k < ring.length && removed > 0; k += 2) spill(g, ring[k]!, ring[k + 1]!, removed / (ring.length / 2), dirty);
}

const nearest = (g: Grid, x: number, z: number) => {
  const ix = Math.round((x - g.x0) / g.cell), iz = Math.round((z - g.z0) / g.cell);
  return ix < 0 || iz < 0 || ix > g.nx || iz > g.nz ? -1 : iz * (g.nx + 1) + ix;
};

export function surfaceAt(g: Grid, x: number, z: number): Surface {
  const i = nearest(g, x, z);
  return i < 0 ? 'concrete' : SURFACES[g.surface[i]!]!;
}

export function heightAt(g: Grid, x: number, z: number): number {
  const fx = (x - g.x0) / g.cell, fz = (z - g.z0) / g.cell;
  if (fx < 0 || fz < 0 || fx > g.nx || fz > g.nz) return 0;
  const ix = Math.min(Math.floor(fx), g.nx - 1), iz = Math.min(Math.floor(fz), g.nz - 1), tx = fx - ix, tz = fz - iz, w = g.nx + 1;
  const h = g.height, i = iz * w + ix;
  return (h[i]! * (1 - tx) + h[i + 1]! * tx) * (1 - tz) + (h[i + w]! * (1 - tx) + h[i + w + 1]! * tx) * tz;
}

export function gripAt(g: Grid, x: number, z: number): number {
  const i = nearest(g, x, z);
  if (i < 0) return cfg.surfaces.concrete.grip;
  const s = def(g, i);
  return g.disturbed[i]! >= cfg.churnedAt ? s.churnedGrip : s.grip;
}

/** Int8 heights in quantStep units, then the disturbed bytes. */
export function encodeGround(g: Grid): Uint8Array {
  const n = g.height.length, out = new Uint8Array(n * 2), q = new Int8Array(out.buffer, 0, n);
  for (let i = 0; i < n; i++) q[i] = Math.max(-128, Math.min(127, Math.round(g.height[i]! / cfg.quantStep)));
  out.set(g.disturbed, n);
  return out;
}

export function decodeGround(g: Grid, bytes: Uint8Array): boolean {
  const n = g.height.length;
  if (bytes.length !== n * 2) return false;
  const q = new Int8Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + n));
  for (let i = 0; i < n; i++) g.height[i] = q[i]! * cfg.quantStep;
  g.disturbed.set(bytes.subarray(n));
  return true;
}

/** Allows one crater per attacker/victim pair (either order) per dedupe window; ignores attacker-less impacts. */
export class CraterGate {
  private seen = new Map<string, number>();
  allow(ev: ImpactEvent, now: number): boolean {
    if (ev.attackerId === null) return false;
    for (const [k, t] of this.seen) if (now - t >= cfg.craterDedupeSeconds) this.seen.delete(k);
    const key = ev.attackerId < ev.carId ? `${ev.attackerId}|${ev.carId}` : `${ev.carId}|${ev.attackerId}`;
    if (this.seen.has(key)) return false;
    this.seen.set(key, now);
    return true;
  }
}

/** Vertical speed gained in one step (m/s); non-null only for a hard landing with a wheel down. */
export function landingCrater(prevVy: number, vy: number, wheelsOnGround: number): number | null {
  const d = vy - prevVy;
  return wheelsOnGround > 0 && d >= cfg.landingMinDrop ? d : null;
}

export function craterSize(size: number): { radius: number; depth: number } {
  return { radius: Math.min(size * cfg.craterRadiusPerImpulse, cfg.craterMaxRadius), depth: Math.min(size * cfg.craterDepthPerImpulse, cfg.craterMaxDepth) };
}
