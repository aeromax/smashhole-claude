import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { groundConfig, maps, MapDefSchema } from '@smashhole/shared';
import { createGrid } from '../sim/ground.ts';
import { GroundView } from './groundView.ts';
import { buildMapView } from './arena.ts';

const terrain = { center: [0, 0], size: [124, 88], cell: 0.25, surface: 'dirt', zones: [] };
const pit = (t?: object) => MapDefSchema.parse({ ...maps['the-pit']!, terrain: t });
const grid = () => createGrid(pit(terrain))!;

// Map textures draw on 2D canvases and load images; node has neither.
beforeAll(() => {
  const ctx: object = new Proxy({}, { get: () => () => ctx, set: () => true });
  const el = () => ({ getContext: () => ctx, addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal('document', { createElement: el, createElementNS: el });
});
afterAll(() => { vi.unstubAllGlobals(); });

describe('GroundView', () => {
  it('has one mesh per tile; a dent lowers the vertex and tracks recolour it', () => {
    const g = grid();
    const view = new GroundView(g);
    expect(view.group.children.length).toBe(g.tilesX * g.tilesZ);
    expect(g.tilesX * g.tilesZ).toBeGreaterThan(1);
    const i = 10 * (g.nx + 1) + 10; // tile 0, vertex (10, 10)
    g.height[i] = -0.1; g.disturbed[i] = 255;
    view.update([0]);
    const geo = (view.group.children[0] as THREE.Mesh).geometry;
    const pos = geo.getAttribute('position'), col = geo.getAttribute('color');
    const v = 10 * (groundConfig.tileCells + 1) + 10, other = v + 1;
    expect(pos.getY(v)).toBeCloseTo(-0.1);
    expect(pos.getX(v)).toBeCloseTo(g.x0 + 10 * g.cell);
    expect(pos.getZ(v)).toBeCloseTo(g.z0 + 10 * g.cell);
    expect([col.getX(v), col.getY(v), col.getZ(v)]).not.toEqual([col.getX(other), col.getY(other), col.getZ(other)]);
    // Untouched dirt leaves the texture untinted; UVs are world metres.
    for (const k of [col.getX(other), col.getY(other), col.getZ(other)]) expect(k).toBeCloseTo(1);
    expect(geo.getAttribute('uv').getX(1) - geo.getAttribute('uv').getX(0)).toBeCloseTo(g.cell / 3.2);
    view.dispose();
  });
});

describe('The Pit with terrain', () => {
  const down = (group: THREE.Object3D, x: number, z: number) => {
    group.updateMatrixWorld(true);
    return new THREE.Raycaster(new THREE.Vector3(x, 5, z), new THREE.Vector3(0, -1, 0)).intersectObject(group, true).filter((h) => h.point.y < 0.1); // ground level only: ramps are meant to be there
  };

  it('has no flat plane or mud decal over the terrain rectangle', () => {
    const map = pit(terrain);
    const hit = (x: number, z: number) => down(buildMapView(map).group, x, z).length;
    for (const [x, z] of [[0, 0], [60, 42], [-60, -42], [60, -42], [-60, 42]] as const) expect(hit(x, z)).toBe(0);
    // Just outside the rectangle there is still grass.
    for (const [x, z] of [[64, 0], [-64, 0], [0, 46], [0, -46]] as const) expect(hit(x, z)).toBeGreaterThan(0);
    let checked = 0;
    for (const m of map.mud) if (Math.abs(m.position[0]) < 62 && Math.abs(m.position[2]) < 44) { checked++; expect(hit(m.position[0], m.position[2])).toBe(0); }
    expect(checked).toBeGreaterThan(0);
  });

  it('is unchanged without terrain', () => {
    expect(down(buildMapView(pit()).group, 0, 0).length).toBeGreaterThan(0);
  });
});
