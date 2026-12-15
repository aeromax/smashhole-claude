import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { CarCamera } from './camera';

describe('CarCamera', () => {
  it('stays at chase height when the car is far below y=0 (quarry pit floor)', () => {
    const cam = new CarCamera();
    const car = new THREE.Object3D();
    car.position.set(0, -34, 0);
    car.updateMatrixWorld();
    cam.update(1 / 60, car, 0, false);
    expect(cam.camera.position.y).toBeCloseTo(-34 + 2.4, 1);
  });
});
