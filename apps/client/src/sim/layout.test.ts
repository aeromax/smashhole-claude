import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { eulerQuat } from './layout.ts';

describe('eulerQuat', () => {
  it('matches three.js XYZ Euler, so map blocks line up between physics and render', () => {
    for (const e of [[0.3, -1.2, 2], [-2.5, 0.4, 0.1], [0, 0, 1.57]] as const) {
      const want = new THREE.Quaternion().setFromEuler(new THREE.Euler(...e));
      const got = eulerQuat(e);
      expect([got.x, got.y, got.z, got.w].map((n) => +n.toFixed(6))).toEqual([want.x, want.y, want.z, want.w].map((n) => +n.toFixed(6)));
    }
  });
});
