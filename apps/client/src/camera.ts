import * as THREE from 'three';
import { cameraConfig as cfg } from '@smashhole/shared';

export const CAMERA_MODES = ['chase', 'far', 'hood'] as const;
export type CameraMode = (typeof CAMERA_MODES)[number];

/** Chase / far chase / hood cameras with speed-based FOV, lag, and look-back. */
export class CarCamera {
  readonly camera = new THREE.PerspectiveCamera(cfg.fov.min, 1, cfg.near, cfg.far_plane);
  mode: CameraMode = 'chase';
  private heading = new THREE.Vector3(0, 0, 1);
  private target = new THREE.Vector3();
  private look = new THREE.Vector3();
  private snapped = false;
  private lastLookBack = false;

  cycle() {
    this.mode = CAMERA_MODES[(CAMERA_MODES.indexOf(this.mode) + 1) % CAMERA_MODES.length]!;
    this.snapped = false;
  }

  /** `size` scales distances for long vehicles (1 = a 4.6 m car). */
  update(dt: number, car: THREE.Object3D, speed: number, lookBack: boolean, shake = 0, size = 1) {
    const cam = this.camera;
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(car.quaternion);
    if (this.mode === 'hood') {
      cam.position.set(...cfg.hood.offset).multiplyScalar(size).applyMatrix4(car.matrixWorld);
      cam.up.set(0, 1, 0).applyQuaternion(car.quaternion);
      this.look.copy(cam.position).addScaledVector(fwd, lookBack ? -10 : 10);
      cam.lookAt(this.look);
    } else {
      const c = cfg[this.mode];
      // Follow the car's flat heading so flips and barrel rolls don't spin the camera.
      const flat = fwd.setY(0);
      if (flat.lengthSq() > 0.04) this.heading.lerp(flat.normalize(), 1 - Math.exp(-6 * dt)).normalize();
      const dir = lookBack ? -1 : 1;
      this.target.copy(car.position).addScaledVector(this.heading, -c.distance * size * dir).setY(car.position.y + c.height * size);
      if (!this.snapped || lookBack !== this.lastLookBack) cam.position.copy(this.target);
      else cam.position.lerp(this.target, 1 - Math.exp(-c.lag * dt));
      this.snapped = true;
      this.lastLookBack = lookBack;
      cam.position.y = Math.max(cam.position.y, car.position.y + 0.5);
      cam.up.set(0, 1, 0);
      this.look.copy(car.position).setY(car.position.y + c.lookHeight * size);
      cam.lookAt(this.look);
    }
    if (shake > 0) {
      cam.position.x += (Math.random() - 0.5) * shake;
      cam.position.y += (Math.random() - 0.5) * shake;
      cam.position.z += (Math.random() - 0.5) * shake;
    }
    const kph = Math.abs(speed) * 3.6;
    const fov = cfg.fov.min + (cfg.fov.max - cfg.fov.min) * Math.min(1, kph / cfg.fov.atKph);
    if (Math.abs(cam.fov - fov) > 0.01) { cam.fov += (fov - cam.fov) * Math.min(1, dt * 4); cam.updateProjectionMatrix(); }
  }

  resize(aspect: number) { this.camera.aspect = aspect; this.camera.updateProjectionMatrix(); }
}
