import * as THREE from 'three';

type Vec = { x: number; y: number; z: number };
type Contact = { center: THREE.Vector3; edge: THREE.Vector3; length: number; opacity: number };

/** One ring buffer shared by all wheel trails. Only the latest strips are uploaded. */
export class TireTracks {
  private last = new WeakMap<object, Contact>();
  private readonly geometry = new THREE.BufferGeometry();
  private readonly positions: THREE.BufferAttribute;
  private readonly colors: THREE.BufferAttribute;
  private readonly uv: THREE.BufferAttribute;
  private next = 0;
  private readonly center = new THREE.Vector3();
  private readonly edge = new THREE.Vector3();

  private readonly capacity: number;

  constructor(scene: THREE.Scene, capacity = 4096) {
    this.capacity = capacity;
    const attr = (size: number) => new THREE.BufferAttribute(new Float32Array(capacity * 4 * size), size).setUsage(THREE.DynamicDrawUsage);
    this.positions = attr(3);
    this.colors = attr(4);
    this.uv = attr(2);
    const indices = [];
    for (let i = 0; i < capacity * 4; i += 4) indices.push(i, i+1, i+2, i+2, i+1, i+3);
    this.geometry.setIndex(indices);
    this.geometry.setAttribute('position', this.positions);
    this.geometry.setAttribute('color', this.colors);
    this.geometry.setAttribute('uv', this.uv);
    this.geometry.setDrawRange(0, 0);
    const mat = new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2,
    });
    mat.forceSinglePass = true;
    mat.defines = { USE_UV: '' };
    mat.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', `
        #include <color_fragment>
        float edge = abs(vUv.x * 2. - 1.);
        float chevron = smoothstep(.2,.37,fract(vUv.y*8. + .57*edge));
        float ribs = smoothstep(.15,.23,fract(vUv.x*5.));
        float detail = 1. - smoothstep(.15,.55,fwidth(vUv.y)*8.);
        diffuseColor.a *= (1.-smoothstep(.75,1.,edge))*mix(.75,.43+.32*chevron+.25*ribs,detail);
      `);
    };
    const mesh = new THREE.Mesh(this.geometry, mat);
    mesh.name = 'Wheel contact strips';
    mesh.frustumCulled = false;
    mesh.renderOrder = -1;
    scene.add(mesh);
  }

  clear() {
    this.last = new WeakMap();
    this.next = 0;
    this.geometry.setDrawRange(0, 0);
  }

  stop(wheel: object) { this.last.delete(wheel); }

  record(wheel: object, point: Vec, normal: Vec, right: THREE.Vector3, halfWidth: number, opacity: number, lift = .009) {
    const center = this.center.copy(point).addScaledVector(normal, lift);
    const edge = this.edge.copy(right).addScaledVector(normal, -right.dot(normal)).setLength(halfWidth);
    const prev = this.last.get(wheel);
    if (!prev) {
      this.last.set(wheel, { center: center.clone(), edge: edge.clone(), length: 0, opacity: 0 });
      return;
    }
    const distance = center.distanceTo(prev.center);
    if (distance < .18) return;
    // Do not draw a strip between spawn points or over a gap in the driving surface.
    if (distance > 2.5 || Math.abs(center.y - prev.center.y) > .85 || edge.dot(prev.edge) < 0) {
      this.stop(wheel);
      return;
    }
    const start = this.next * 4;
    for (let k = 0; k < 4; k++) {
      const p = k < 2 ? prev.center : center, e = k < 2 ? prev.edge : edge, s = k % 2 ? 1 : -1;
      this.positions.setXYZ(start+k, p.x + e.x*s, p.y + e.y*s, p.z + e.z*s);
      this.colors.setXYZW(start+k, .009, .006, .004, k < 2 ? prev.opacity : opacity);
      this.uv.setXY(start+k, k % 2, prev.length + (k < 2 ? 0 : distance));
    }
    for (const a of [this.positions, this.colors, this.uv]) {
      a.addUpdateRange(start * a.itemSize, 4 * a.itemSize);
      a.needsUpdate = true;
    }
    prev.center.copy(center);
    prev.edge.copy(edge);
    prev.length += distance;
    prev.opacity = opacity;
    this.next = (this.next + 1) % this.capacity;
    this.geometry.drawRange.count = Math.min(this.capacity * 6, this.geometry.drawRange.count + 6);
  }
}
