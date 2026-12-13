import * as THREE from 'three';
import { groundConfig as cfg } from '@smashhole/shared';
import { SURFACES, type Grid } from '../sim/ground.ts';
import { Surfaces } from './surfaces.ts';

/** Metres per repeat of the dirt texture, matching the bowl's. */
const TEXTURE_METRES = 3.2;

/** One mesh per ground tile with a vertex per height sample. The dirt texture set covers every tile; vertex colour tints it
 * by surface and track wear, relative to plain dirt so untouched dirt shows the texture as is. */
export class GroundView {
  readonly group = new THREE.Group();
  private tiles: THREE.Mesh[] = [];
  private textures = new Surfaces();
  private material = this.textures.material('dirt', 1, 1, 0xfff2df, .8);
  private base = SURFACES.map((s) => relative(cfg.surfaces[s].color));
  private churned = SURFACES.map((s) => relative(cfg.surfaces[s].churned));
  private grid: Grid;
  /** Settles once the dirt textures have loaded. */
  readonly ready = this.textures.ready();

  constructor(grid: Grid) {
    this.grid = grid;
    this.material.vertexColors = true;
    const tc = cfg.tileCells;
    for (let tz = 0; tz < grid.tilesZ; tz++) for (let tx = 0; tx < grid.tilesX; tx++) {
      const cols = Math.min(tc, grid.nx - tx * tc), rows = Math.min(tc, grid.nz - tz * tc), w = cols + 1;
      const n = w * (rows + 1);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
      geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
      const uv = new Float32Array(n * 2); // world metres, fixed: heights don't move vertices sideways
      for (let r = 0, v = 0; r <= rows; r++) for (let c = 0; c <= cols; c++, v++) {
        uv[v * 2] = (grid.x0 + (tx * tc + c) * grid.cell) / TEXTURE_METRES;
        uv[v * 2 + 1] = -(grid.z0 + (tz * tc + r) * grid.cell) / TEXTURE_METRES;
      }
      geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      const index: number[] = [];
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        const a = r * w + c, b = a + 1, d = a + w, e = d + 1;
        index.push(a, d, b, b, d, e); // counter-clockwise seen from above (+Z grows with row)
      }
      geo.setIndex(index);
      // Fixed bounds, set once: heights stay within a metre of 0, so the flat tile's half-diagonal plus 1 m covers every rut and rim.
      const hx = (cols * grid.cell) / 2, hz = (rows * grid.cell) / 2;
      geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(grid.x0 + tx * tc * grid.cell + hx, 0, grid.z0 + tz * tc * grid.cell + hz), Math.hypot(hx, hz) + 1);
      const mesh = new THREE.Mesh(geo, this.material);
      mesh.receiveShadow = true;
      this.tiles.push(mesh);
      this.group.add(mesh);
    }
    this.updateAll();
  }

  update(tiles: Iterable<number>) { for (const t of tiles) this.build(t); }

  updateAll() { for (let t = 0; t < this.tiles.length; t++) this.build(t); }

  dispose() {
    for (const m of this.tiles) m.geometry.dispose();
    this.material.dispose();
    this.textures.dispose();
    this.group.clear();
    this.tiles = [];
  }

  private build(t: number) {
    const g = this.grid, tc = cfg.tileCells, w = g.nx + 1;
    const tx = t % g.tilesX, tz = Math.floor(t / g.tilesX);
    const ix0 = tx * tc, iz0 = tz * tc;
    const cols = Math.min(tc, g.nx - ix0), rows = Math.min(tc, g.nz - iz0);
    const geo = this.tiles[t]!.geometry;
    const pos = geo.getAttribute('position') as THREE.BufferAttribute, col = geo.getAttribute('color') as THREE.BufferAttribute;
    const tmp = new THREE.Color();
    let v = 0;
    for (let r = 0; r <= rows; r++) for (let c = 0; c <= cols; c++, v++) {
      const i = (iz0 + r) * w + ix0 + c;
      pos.setXYZ(v, g.x0 + (ix0 + c) * g.cell, g.height[i]!, g.z0 + (iz0 + r) * g.cell);
      const s = g.surface[i]!;
      tmp.copy(this.base[s]!).lerp(this.churned[s]!, g.disturbed[i]! / 255);
      col.setXYZ(v, tmp.r, tmp.g, tmp.b);
    }
    pos.needsUpdate = col.needsUpdate = true;
    geo.computeVertexNormals();
  }
}

/** A surface colour as a tint of the dirt texture: plain dirt is white, so the texture shows unchanged. */
function relative(hex: string) {
  const dirt = new THREE.Color(cfg.surfaces.dirt.color);
  const c = new THREE.Color(hex);
  return c.setRGB(c.r / dirt.r, c.g / dirt.g, c.b / dirt.b);
}
