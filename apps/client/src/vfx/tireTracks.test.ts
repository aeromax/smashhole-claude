import * as THREE from 'three';
import { expect, it } from 'vitest';
import { TireTracks } from './tireTracks.ts';

it('keeps wheel strips separate, bounded, and aligned to an inclined contact plane', () => {
  const scene = new THREE.Scene(), tracks = new TireTracks(scene, 3);
  const geo = (scene.getObjectByName('Wheel contact strips') as THREE.Mesh).geometry;
  const left = {}, right = {};
  const n = new THREE.Vector3(0, .8, -.6);
  const run = (wheel: object, d: number) => tracks.record(wheel,
    new THREE.Vector3(wheel === left ? -1 : 1, .6*d, .8*d), n, new THREE.Vector3(1,0,0), .14, .5);
  run(left, 0); run(right, 0); run(left, .04);
  expect(geo.drawRange.count).toBe(0);
  run(left, 1); run(right, 1);
  expect(geo.drawRange.count).toBe(12);
  const positions = geo.getAttribute('position');
  for (let i = 0; i < 8; i++) {
    const p = new THREE.Vector3().fromBufferAttribute(positions,i);
    expect(p.dot(n)).toBeCloseTo(.009);
    expect(Math.sign(p.x)).toBe(i < 4 ? -1 : 1);
  }
  tracks.stop(left);
  run(left, 2); run(right, 20);
  expect(geo.drawRange.count).toBe(12);
  for (let i=3; i<12; i++) run(left,i);
  expect(geo.drawRange.count).toBe(18);
  tracks.clear(); run(left,12);
  expect(geo.drawRange.count).toBe(0);
});
