import * as THREE from 'three';
import { particleAtlas } from './particleArt.ts';

export const MAX_PARTICLES = 3000;

export const ParticleStyle = { Smoke: 0, Flame: 1, Spark: 2 } as const;
export type ParticleStyle = typeof ParticleStyle[keyof typeof ParticleStyle];

export interface Particle {
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  tint: THREE.Color;
  style: ParticleStyle;
  life: number;
  age: number;
  size: number;
  growth: number;
  opacity: number;
  rise: number;
  drag: number;
  seed: number;
  rotation: number;
  spin: number;
  stretch: number;
  floor: number;
  depth: number;
}

const vertexShader = /* glsl */ `
  attribute vec3 center;
  attribute vec3 motion;
  attribute vec4 shade;
  attribute vec4 pattern;
  attribute vec4 shape;
  varying vec2 vUv;
  varying vec4 vShade;
  varying vec4 vPattern;
  varying float vGround;
  #include <common>
  #include <fog_pars_vertex>
  #include <logdepthbuf_pars_vertex>
  void main() {
    vUv = uv;
    vShade = shade;
    vPattern = pattern;
    vec4 mvPosition = modelViewMatrix * vec4(center, 1.0);
    vec2 along = vec2(-sin(shape.z), cos(shape.z));
    vec2 size = shape.xy;
    if (pattern.z > 0.5) {
      vec2 velocity = (modelViewMatrix * vec4(motion, 0.0)).xy;
      if (pattern.z > 1.5) {
        size.y += min(1.75, length(velocity) * shape.y * 0.85);
        along = normalize(velocity + vec2(0.001, 0.002));
      } else {
        along = normalize(along * 1.75 + velocity * 0.24 + vec2(0.001, 0.2));
      }
    }
    vec2 offset = vec2(along.y, -along.x) * position.x * size.x + along * position.y * size.y;
    mvPosition.xy += offset;
    vGround = center.y + dot(offset, vec2(viewMatrix[1].x, viewMatrix[1].y)) - shape.w;
    gl_Position = projectionMatrix * mvPosition;
    #include <logdepthbuf_vertex>
    #include <fog_vertex>
  }
`;

const fragmentShader = /* glsl */ `
  uniform sampler2D atlas;
  varying vec2 vUv;
  varying vec4 vShade;
  varying vec4 vPattern;
  varying float vGround;
  #include <common>
  #include <fog_pars_fragment>
  #include <logdepthbuf_pars_fragment>
  vec4 puff(vec2 uv) {
    vec2 tile = vec2(mod(vPattern.x, 4.0), floor(vPattern.x * 0.25));
    return texture2D(atlas, (tile + clamp(uv, 0.0, 1.0) * 0.969 + 0.0155) * 0.25);
  }
  void main() {
    #include <logdepthbuf_fragment>
    vec3 rgb = vShade.rgb;
    float alpha = vShade.a;
    if (vPattern.z < 0.5) {
      vec4 cloud = puff(vUv);
      rgb *= mix(0.49, 1.35, cloud.r);
      alpha *= cloud.a;
    } else if (vPattern.z < 1.5) {
      float y = vUv.y;
      float age = vPattern.y;
      float warp = sin(14.0 * y + vPattern.w * 7.0 - age * 7.0) * (0.015 + 0.08 * y);
      vec2 flameUv = vec2(0.5 + (vUv.x - 0.5 + warp) / (1.06 - 0.49 * y), y);
      vec4 fire = puff(flameUv);
      float body = fire.a * (0.68 + 0.51 * fire.g);
      float temperature = body * (1.65 - 0.48 * y - 0.92 * age);
      vec3 red = vec3(1.24, 0.041, 0.004);
      vec3 gold = vec3(3.2, 0.61, 0.044);
      vec3 core = vec3(4.8, 2.75, 0.74);
      rgb *= mix(red, gold, smoothstep(0.16, 0.69, temperature));
      rgb = mix(rgb, core, smoothstep(0.52, 1.22, temperature));
      alpha *= smoothstep(0.025, 0.53, body) * (1.0 - smoothstep(0.84, 1.0, y));
    } else {
      float width = 1.0 - abs(vUv.x * 2.0 - 1.0);
      float trail = smoothstep(0.04, 0.84, vUv.y) * (1.0 - smoothstep(0.9, 1.0, vUv.y));
      alpha *= width * width * trail;
      rgb *= mix(0.58, 1.25, vUv.y);
    }
    alpha *= smoothstep(-0.03, vPattern.z > 0.5 && vPattern.z < 1.5 ? 0.33 : 0.42, vGround);
    if (alpha < 0.006) discard;
    gl_FragColor = vec4(rgb, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

type Buffer = THREE.InstancedBufferAttribute;

export class ParticleBatch {
  private readonly geometry = new THREE.InstancedBufferGeometry();
  private readonly center: Buffer;
  private readonly motion: Buffer;
  private readonly shade: Buffer;
  private readonly pattern: Buffer;
  private readonly shape: Buffer;
  private camera?: THREE.Camera;

  constructor(scene: THREE.Scene) {
    const quad = new THREE.PlaneGeometry();
    this.geometry.setIndex(quad.index);
    this.geometry.setAttribute('position', quad.attributes.position!);
    this.geometry.setAttribute('uv', quad.attributes.uv!);
    this.geometry.instanceCount = 0;
    this.center = this.attribute('center', 3);
    this.motion = this.attribute('motion', 3);
    this.shade = this.attribute('shade', 4);
    this.pattern = this.attribute('pattern', 4);
    this.shape = this.attribute('shape', 4);
    const uniforms = { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), atlas: { value: particleAtlas() } };
    const material = new THREE.ShaderMaterial({
      vertexShader, fragmentShader, uniforms, transparent: true, depthWrite: false, fog: true,
    });
    const mesh = new THREE.Mesh(this.geometry, material);
    mesh.name = 'World particles';
    mesh.frustumCulled = false;
    mesh.renderOrder = 4;
    mesh.onBeforeRender = (_renderer, _scene, camera) => { this.camera = camera; };
    scene.add(mesh);
  }

  private attribute(name: string, size: number) {
    const buffer = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PARTICLES * size), size).setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute(name, buffer);
    return buffer;
  }

  update(particles: Particle[]) {
    // Projected depth gives back-to-front alpha compositing for smoke and luminous particles.
    const view = this.camera?.matrixWorldInverse.elements;
    if (view) {
      for (const p of particles) p.depth = view[2]! * p.position.x + view[6]! * p.position.y + view[10]! * p.position.z;
      particles.sort((a, b) => a.depth - b.depth);
    }
    this.geometry.instanceCount = particles.length;
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i]!;
      const t = p.age / p.life;
      const isSmoke = p.style === ParticleStyle.Smoke;
      const size = p.size * (1 + p.growth * Math.sqrt(t));
      const w = isSmoke ? Math.min(1, 0.18 + t * 12) : 1;
      const fade = w * (1 - t) * (1 - t * 0.48);
      const warmth = p.style === ParticleStyle.Spark ? Math.max(0.07, (1 - t) ** 2) : 1;
      this.center.setXYZ(i, p.position.x, p.position.y, p.position.z);
      this.motion.setXYZ(i, p.velocity.x, p.velocity.y, p.velocity.z);
      this.shade.setXYZW(i, p.tint.r, p.tint.g * warmth, p.tint.b * warmth * warmth, p.opacity * fade);
      this.pattern.setXYZW(i, Math.floor(p.seed * 16), t, p.style, p.seed);
      this.shape.setXYZW(i, size, size * p.stretch, p.rotation + p.age * p.spin, p.floor);
    }
    if (!particles.length) return;
    for (const buffer of [this.center, this.motion, this.shade, this.pattern, this.shape]) {
      buffer.clearUpdateRanges();
      buffer.addUpdateRange(0, particles.length * buffer.itemSize);
      buffer.needsUpdate = true;
    }
  }
}
