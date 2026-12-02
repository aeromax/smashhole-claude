import * as THREE from 'three';
import type { MapDef } from '@smashhole/shared';
import type { Effects, Emitter } from './effects.ts';

const POINTS = 28;

/** Classic Derby's closing ring of fire: an elliptical curtain of flames scaled by the server's arenaScale. */
export class FireWall {
  private readonly emitters: Emitter[] = [];
  private readonly curtain: THREE.Mesh;
  private readonly light = new THREE.HemisphereLight(0xff6a20, 0x000000, 0);
  private readonly rx: number;
  private readonly rz: number;
  private t = 0;

  constructor(scene: THREE.Scene, map: MapDef, effects: Effects) {
    this.rx = (map.arena?.radiusX ?? 40) - 2;
    this.rz = (map.arena?.radiusZ ?? 40) - 2;
    for (let i = 0; i < POINTS; i++) {
      const e = effects.emitter('fire');
      scene.add(e.emitter);
      this.emitters.push(e);
    }
    const geo = new THREE.CylinderGeometry(1, 1, 5, 96, 1, true);
    geo.translate(0, 2.5, 0);
    this.curtain = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0xff5a10, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, depthWrite: false }));
    this.curtain.visible = false;
    scene.add(this.curtain, this.light);
  }

  outside(p: THREE.Vector3, scale: number) {
    return (p.x / (this.rx * scale)) ** 2 + (p.z / (this.rz * scale)) ** 2 > 1;
  }

  update(dt: number, scale: number) {
    this.t += dt;
    const on = scale < 0.999;
    this.curtain.visible = on;
    this.light.intensity = on ? 0.35 + Math.sin(this.t * 13) * 0.05 : 0;
    this.curtain.scale.set(this.rx * scale, 1 + Math.sin(this.t * 7) * 0.08, this.rz * scale);
    this.emitters.forEach((e, i) => {
      const a = (i / POINTS) * Math.PI * 2;
      e.emitter.position.set(Math.cos(a) * this.rx * scale, 0.4, Math.sin(a) * this.rz * scale);
      e.rate.value = on ? 40 : 0;
    });
  }
}
