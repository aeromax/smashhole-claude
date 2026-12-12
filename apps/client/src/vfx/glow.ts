import * as THREE from 'three';

interface Glow { pos: THREE.Vector3; color: number; intensity: number; distance: number; decay: number }

/**
 * Every moving point light in the game (explosions, burning cars, the bomb) borrows one of these. three.js bakes the
 * number of lights into each lit shader, so adding or removing one mid-game recompiles them all and freezes the frame.
 * The pool's lights never leave the scene; unused ones sit at intensity 0.
 */
export class GlowPool {
  private readonly lights: THREE.PointLight[];
  private wanted: Glow[] = [];

  // ponytail: 4 lights, each costs every lit pixel; past that the shortest-range glows go dark. Raise it if pile-ups look dim.
  constructor(scene: THREE.Scene, size = 4) {
    this.lights = Array.from({ length: size }, () => new THREE.PointLight(0xffffff, 0));
    scene.add(...this.lights);
  }

  /** Ask for a light this frame only. */
  add(pos: THREE.Vector3, color: number, intensity: number, distance: number, decay = 2) {
    this.wanted.push({ pos: pos.clone(), color, intensity, distance, decay });
  }

  /** Once a frame: hand the lights to the longest-range requests. */
  flush() {
    this.wanted.sort((a, b) => b.distance - a.distance);
    this.lights.forEach((light, i) => {
      const g = this.wanted[i];
      light.intensity = g?.intensity ?? 0;
      if (!g) return;
      light.position.copy(g.pos);
      light.color.set(g.color);
      light.distance = g.distance;
      light.decay = g.decay;
    });
    this.wanted = [];
  }
}
