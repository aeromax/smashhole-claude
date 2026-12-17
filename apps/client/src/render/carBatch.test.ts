import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {  } from '@smashhole/shared';
import { placeholderCar } from '../testCar';
import { buildCarView, ownMaterials } from './carView.ts';
import { batchCar } from './carBatch.ts';

describe('batchCar', () => {
  it('draws the car in a few batches that follow dents, falling parts and broken materials', () => {
    const view = buildCarView(placeholderCar);
    const { batches, sync } = batchCar(view);
    expect(batches.length).toBeLessThanOrEqual(8);
    const drawn = () => {
      const box = new THREE.Box3(), all = new THREE.Box3(), m = new THREE.Matrix4();
      let count = 0;
      for (const b of batches) for (let i = 0; i < b.instanceCount; i++) {
        if (!b.getVisibleAt(i)) continue;
        count++;
        b.getMatrixAt(i, m);
        all.union(b.getBoundingBoxAt(b.getGeometryIdAt(i), box)!.applyMatrix4(m));
      }
      return { count, all };
    };
    const before = drawn();
    const size = new THREE.Box3().setFromObject(view.root).getSize(new THREE.Vector3());
    expect(before.all.getSize(new THREE.Vector3()).z).toBeCloseTo(size.z, 3);

    const front = view.parts.get('body_front')!;
    const pos = front.mesh.geometry.attributes.position!;
    for (let i = 0; i < pos.count; i++) pos.setZ(i, pos.getZ(i) + 1);
    pos.needsUpdate = true;
    sync();
    expect(drawn().all.max.z).toBeGreaterThan(before.all.max.z + 0.5);

    front.pivot.visible = false;
    sync();
    expect(drawn().count).toBe(before.count - 1);

    const light = [...view.parts.values()].find((p) => p.def.type === 'light')!;
    const shared = light.mesh.material;
    ownMaterials(light, view.paint);
    sync();
    expect(light.mesh.material).not.toBe(shared);
    expect(light.mesh.visible).toBe(true);
    expect(drawn().count).toBe(before.count - 2);
  });
});
