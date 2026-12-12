import { expect, it } from 'vitest';
import * as THREE from 'three';
import { GlowPool } from './glow.ts';

it('never changes the scene\'s light count (that recompiles every shader), and favours the biggest glows', () => {
  const scene = new THREE.Scene();
  const pool = new GlowPool(scene, 2);
  const lights = () => scene.children.filter((o): o is THREE.PointLight => o instanceof THREE.PointLight && o.visible);
  const lit = () => lights().filter((l) => l.intensity > 0).map((l) => l.distance);
  const at = new THREE.Vector3();
  expect(lights()).toHaveLength(2);

  for (const distance of [8, 40, 12]) pool.add(at, 0xffffff, 5, distance);
  pool.flush();
  expect(lights()).toHaveLength(2);
  expect(lit()).toEqual([40, 12]);

  pool.flush(); // nothing asked for this frame: dark, but still there
  expect(lights()).toHaveLength(2);
  expect(lit()).toEqual([]);
});
