import * as THREE from 'three';
import type { MapDef } from '@smashhole/shared';
import type { Effects, Emitter } from './effects.ts';

const POINTS = 72;

/** Classic Derby's shrinking fire line follows the same ellipse as the damage boundary. */
export class FireWall {
  private readonly flames: Emitter[] = [];
  private readonly smoke: Emitter[] = [];
  private readonly skirt: THREE.Mesh<THREE.CylinderGeometry, THREE.ShaderMaterial>;
  private readonly light = new THREE.HemisphereLight(0xff8a46, 0x322012, 0);
  private readonly rx: number;
  private readonly rz: number;
  private t = 0;

  constructor(scene: THREE.Scene, map: MapDef, effects: Effects) {
    this.rx = (map.arena?.radiusX ?? 40) - 2;
    this.rz = (map.arena?.radiusZ ?? 40) - 2;
    for (let i = 0; i < POINTS; i++) {
      const e = effects.emitter('hazardFire');
      scene.add(e.emitter);
      this.flames.push(e);
      if (i % 4 !== 0) continue;
      const plume = effects.emitter('blackSmoke');
      scene.add(plume.emitter);
      this.smoke.push(plume);
    }
    const geo = new THREE.CylinderGeometry(1, 1, 2.5, 128, 1, true);
    geo.translate(0, 1.28, 0);
    const material = new THREE.ShaderMaterial({
      transparent: true, side: THREE.DoubleSide, depthWrite: false, forceSinglePass: true,
      uniforms: { elapsed: { value: 0 } },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        #include <common>
        #include <logdepthbuf_pars_vertex>
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          #include <logdepthbuf_vertex>
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float elapsed;
        varying vec2 vUv;
        #include <common>
        #include <logdepthbuf_pars_fragment>
        void main() {
          #include <logdepthbuf_fragment>
          float u = vUv.x * 6.2831853;
          float y = vUv.y;
          float ridge = sin(u * 64.0 + elapsed * 4.0 + y * 5.0);
          float wave = sin(u * 37.0 - elapsed * 6.0 - y * 3.1) * 0.65;
          float eddies = sin(u * 123.0 + elapsed * 4.8 + y * 9.5) * 0.28;
          float height = 0.32 + 0.31 * clamp(ridge * 0.6 + wave + eddies + 0.15, 0.0, 1.0);
          float a = (1.0 - smoothstep(height * 0.22, height, y)) * (0.32 + max(0.0, ridge + wave) * 0.12);
          if (a < 0.01) discard;
          vec3 ember = vec3(1.6, 0.095, 0.003);
          vec3 yellow = vec3(2.8, 0.70, 0.07);
          gl_FragColor = vec4(mix(ember, yellow, (1.0 - y) * clamp(ridge + eddies, 0.0, 1.0)), a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    this.skirt = new THREE.Mesh(geo, material);
    this.skirt.name = 'Derby fire line';
    this.skirt.visible = false;
    this.skirt.renderOrder = 3;
    scene.add(this.skirt, this.light);
  }

  outside(p: THREE.Vector3, scale: number) {
    return (p.x / (this.rx * scale)) ** 2 + (p.z / (this.rz * scale)) ** 2 > 1;
  }

  update(dt: number, scale: number) {
    this.t += dt;
    const on = scale < 0.999;
    if (!on && !this.skirt.visible) return;
    this.skirt.visible = on;
    this.skirt.material.uniforms.elapsed!.value = this.t;
    this.light.intensity = on ? 0.22 + Math.sin(this.t * 13) * 0.045 : 0;
    this.skirt.scale.set(this.rx * scale, 1, this.rz * scale);
    this.flames.forEach((e, i) => {
      const a = (i / POINTS) * Math.PI * 2;
      e.emitter.position.set(Math.cos(a) * this.rx * scale, 0.21, Math.sin(a) * this.rz * scale);
      const flutter = Math.sin(i * 2.78 + this.t * 5.7) * 0.65 + Math.sin(i * 4.16 - this.t * 11.2) * 0.35;
      e.rate.value = on ? 13 + flutter * 6 : 0;
      const plume = this.smoke[i / 4];
      if (!plume) return;
      plume.emitter.position.copy(e.emitter.position).y = 1.08;
      plume.rate.value = on ? 3.8 + flutter * 1.25 : 0;
    });
  }
}
