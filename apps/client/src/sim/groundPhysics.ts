import { groundConfig as cfg } from '@smashhole/shared';
import { SURFACES, type Grid } from './ground.ts';
import type { Rapier, RAPIER } from './world.ts';

/** One Rapier heightfield collider per ground tile; dirty tiles are rebuilt at a capped rate. */
export class GroundPhysics {
  private colliders: (RAPIER.Collider | null)[];
  private lastBuilt: number[];
  private dirty = new Set<number>();
  private R: Rapier;
  private world: RAPIER.World;
  private body: RAPIER.RigidBody;
  private grid: Grid;

  constructor(R: Rapier, world: RAPIER.World, body: RAPIER.RigidBody, grid: Grid) {
    this.R = R; this.world = world; this.body = body; this.grid = grid;
    const n = grid.tilesX * grid.tilesZ;
    this.colliders = new Array(n).fill(null);
    this.lastBuilt = new Array(n).fill(-Infinity);
    this.rebuildAll();
  }

  markDirty(tiles: Iterable<number>) { for (const t of tiles) this.dirty.add(t); }

  /** Call between physics steps. Rebuilt tile indices are pushed to `built`. */
  flush(now: number, built?: number[]): number {
    let n = 0;
    for (const t of this.dirty) {
      if (n >= cfg.maxTileRebuildsPerFrame) break;
      if (now - this.lastBuilt[t]! < 1 / cfg.rebuildHz - 1e-9) continue;
      this.build(t);
      this.lastBuilt[t] = now;
      this.dirty.delete(t);
      built?.push(t);
      n++;
    }
    return n;
  }

  rebuildAll() {
    for (let t = 0; t < this.colliders.length; t++) this.build(t);
    this.dirty.clear();
  }

  dispose() {
    for (const c of this.colliders) if (c) this.world.removeCollider(c, false);
    this.colliders.fill(null);
  }

  private build(t: number) {
    const g = this.grid, tc = cfg.tileCells, w = g.nx + 1;
    const tx = t % g.tilesX, tz = Math.floor(t / g.tilesX);
    const ix0 = tx * tc, iz0 = tz * tc;
    const cols = Math.min(tc, g.nx - ix0), rows = Math.min(tc, g.nz - iz0);
    // Column-major (rows + 1) x (cols + 1): rows run along Z, columns along X.
    const heights = new Float32Array((rows + 1) * (cols + 1));
    const counts = new Array(SURFACES.length).fill(0);
    for (let c = 0; c <= cols; c++) for (let r = 0; r <= rows; r++) {
      const i = (iz0 + r) * w + ix0 + c;
      heights[c * (rows + 1) + r] = g.height[i]!;
      counts[g.surface[i]!]++;
    }
    const dominant = SURFACES[counts.indexOf(Math.max(...counts))]!;
    const desc = this.R.ColliderDesc.heightfield(rows, cols, heights, { x: cols * g.cell, y: 1, z: rows * g.cell }, this.R.HeightFieldFlags.FIX_INTERNAL_EDGES)
      .setTranslation(g.x0 + (ix0 + cols / 2) * g.cell, 0, g.z0 + (iz0 + rows / 2) * g.cell)
      .setFriction(cfg.surfaces[dominant].grip);
    const old = this.colliders[t];
    if (old) this.world.removeCollider(old, true); // wake bales and debris resting on the old surface
    this.colliders[t] = this.world.createCollider(desc, this.body);
  }
}
