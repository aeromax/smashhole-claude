import { describe, expect, it } from 'vitest';
import { NodeIO } from '@gltf-transform/core';
import { readFileSync } from 'node:fs';
import { boxFaces, rng, triangulate, voronoiCells, volume, type V3 } from './voronoi.ts';
import { fractureGlb } from './index.ts';

describe('voronoi fracture', () => {
  it('splits a wall into convex cells that exactly fill it', () => {
    const r = rng(3);
    const seeds = Array.from({ length: 24 }, () => [r() * 6 - 3, r() * 2.6, r() * 0.3 - 0.15] as V3);
    const cells = voronoiCells(boxFaces([-3, 0, -0.15], [3, 2.6, 0.15]), seeds);
    expect(cells.length).toBe(24);
    const total = cells.reduce((s, c) => s + volume(triangulate(c).flatMap((f) => f.tris)), 0);
    expect(total).toBeCloseTo(6 * 2.6 * 0.3, 6);
    for (const c of cells) expect(volume(triangulate(c).flatMap((f) => f.tris))).toBeGreaterThan(0); // wound outward
  });

  it('is deterministic and writes one node per piece', async () => {
    const intact = readFileSync('content/props/wall/intact.glb');
    const a = await fractureGlb(intact, { pieces: 12, seed: 5 });
    expect(Buffer.from(a).equals(Buffer.from(await fractureGlb(intact, { pieces: 12, seed: 5 })))).toBe(true);
    const doc = await new NodeIO().readBinary(a);
    expect(doc.getRoot().listNodes().length).toBe(12);
    expect(doc.getRoot().listMaterials().map((m) => m.getName()).sort()).toEqual(['inside', 'outside']);
  });
});
