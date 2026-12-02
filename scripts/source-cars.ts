// Generates the six starter cars' *source* models: single-mesh .glb files shaped like a typical download
// (one node, one mesh, a primitive per material, panels/wheels/glass as loose islands, centimetre units,
// facing +X). They are the input to the Car Prep tool, not game content. Run: node scripts/source-cars.ts
import { mkdirSync } from 'node:fs';
import { Document, NodeIO } from '@gltf-transform/core';

type V = [number, number, number];
type Mat = 'Body_Paint' | 'Glass' | 'Tire' | 'Rim' | 'Trim' | 'Headlight' | 'Taillight' | 'Carbon_Wing';
const COLORS: Record<Mat, [number, number, number, number, number, number]> = {
  // r g b, metallic, roughness, alpha
  Body_Paint: [0.6, 0.6, 0.6, 0.5, 0.35, 1], Glass: [0.08, 0.1, 0.12, 0.1, 0.05, 0.75], Tire: [0.03, 0.03, 0.03, 0, 0.9, 1],
  Rim: [0.7, 0.7, 0.72, 0.9, 0.3, 1], Trim: [0.05, 0.05, 0.05, 0.1, 0.6, 1], Headlight: [1, 0.97, 0.85, 0, 0.1, 1], Taillight: [0.6, 0.02, 0.02, 0, 0.2, 1],
  Carbon_Wing: [0.06, 0.06, 0.07, 0.4, 0.3, 1],
};

class Builder {
  readonly prims = new Map<Mat, { pos: number[]; idx: number[] }>();
  private get(m: Mat) { let p = this.prims.get(m); if (!p) this.prims.set(m, p = { pos: [], idx: [] }); return p; }
  /** A grid of quads from a parametric surface f(u,v), u in [0,nu], v in [0,nv]. */
  grid(m: Mat, nu: number, nv: number, f: (u: number, v: number) => V, closeU = false) {
    const p = this.get(m), base = p.pos.length / 3, cols = closeU ? nu : nu + 1;
    for (let v = 0; v <= nv; v++) for (let u = 0; u < cols; u++) p.pos.push(...f(u, v));
    for (let v = 0; v < nv; v++) for (let u = 0; u < nu; u++) {
      const a = base + v * cols + u, b = base + v * cols + ((u + 1) % cols), c = a + cols, d = b + cols;
      p.idx.push(a, c, b, b, c, d);
    }
  }
  /** Fan cap through a centre point. */
  fan(m: Mat, ring: V[], flip: boolean) {
    const p = this.get(m), base = p.pos.length / 3;
    const c = ring.reduce((a, r) => [a[0] + r[0] / ring.length, a[1] + r[1] / ring.length, a[2] + r[2] / ring.length] as V, [0, 0, 0] as V);
    p.pos.push(...c);
    ring.forEach((r) => p.pos.push(...r));
    for (let i = 0; i < ring.length; i++) { const a = base + 1 + i, b = base + 1 + ((i + 1) % ring.length); p.idx.push(...(flip ? [base, b, a] : [base, a, b])); }
  }
  /** Subdivided box, optionally tilted about X (windscreens) then Z (side glass). */
  box(m: Mat, c: V, s: V, opt: { rotX?: number; rotZ?: number; seg?: number } = {}) {
    const seg = opt.seg ?? 0.11;
    const n = s.map((d) => Math.max(1, Math.ceil(d / seg))) as V;
    const xf = (x: number, y: number, z: number): V => {
      const cx = Math.cos(opt.rotX ?? 0), sx = Math.sin(opt.rotX ?? 0), cz = Math.cos(opt.rotZ ?? 0), sz = Math.sin(opt.rotZ ?? 0);
      const y1 = y * cx - z * sx, z1 = y * sx + z * cx;
      return [c[0] + x * cz - y1 * sz, c[1] + x * sz + y1 * cz, c[2] + z1];
    };
    const h = s.map((d) => d / 2) as V;
    // Six faces: for axis a at side ±1, grid over the other two axes (wound outward).
    for (const a of [0, 1, 2] as const) for (const sd of [-1, 1]) {
      const [b, cc] = a === 0 ? [1, 2] : a === 1 ? [2, 0] : [0, 1];
      const nu = n[b]!, nv = n[cc]!;
      this.grid(m, nu, nv, (u, v) => {
        const q: V = [0, 0, 0];
        q[a] = sd * h[a]!;
        const uu = sd > 0 ? u / nu : 1 - u / nu;
        q[b] = -h[b]! + uu * s[b]!;
        q[cc] = -h[cc]! + (v / nv) * s[cc]!;
        return xf(q[0], q[1], q[2]);
      });
    }
  }
  /** Rounded-box loft along Z through stations (width, bottom, top, top width). */
  loft(m: Mat, st: { z: number; w: number; yb: number; yt: number; tw?: number }[], ring = 28) {
    const at = (s: (typeof st)[number], i: number): V => {
      const a = (i / ring) * Math.PI * 2, c = Math.cos(a), sn = Math.sin(a);
      const se = (t: number) => Math.sign(t) * Math.abs(t) ** 0.35; // superellipse: boxy with rounded corners
      const up = Math.max(0, sn), hw = (s.w / 2) * (1 - up * (1 - (s.tw ?? s.w) / s.w));
      return [hw * se(c), (s.yb + s.yt) / 2 + ((s.yt - s.yb) / 2) * se(sn), s.z];
    };
    // Subdivide between stations so dents have vertices to move.
    const rows: (typeof st)[number][] = [];
    for (let k = 0; k < st.length - 1; k++) {
      const A = st[k]!, B = st[k + 1]!, n = Math.max(1, Math.ceil((B.z - A.z) / 0.11));
      for (let j = 0; j < n; j++) {
        const t = j / n, l = (x: number, y: number) => x + (y - x) * t;
        rows.push({ z: l(A.z, B.z), w: l(A.w, B.w), yb: l(A.yb, B.yb), yt: l(A.yt, B.yt), tw: l(A.tw ?? A.w, B.tw ?? B.w) });
      }
    }
    rows.push(st[st.length - 1]!);
    this.grid(m, ring, rows.length - 1, (u, v) => at(rows[v]!, ring - u), true);
    this.fan(m, Array.from({ length: ring }, (_, i) => at(rows[0]!, i)), true);
    this.fan(m, Array.from({ length: ring }, (_, i) => at(rows[rows.length - 1]!, i)), false);
  }
  /** Tyre (open cylinder + side walls) and a rim disc, axis X. */
  wheel(c: V, r: number, w: number) {
    const ring = 24;
    const p = (rad: number, x: number) => (u: number): V => [c[0] + x, c[1] + rad * Math.cos((u / ring) * Math.PI * 2), c[2] + rad * Math.sin((u / ring) * Math.PI * 2)];
    const side = Math.sign(c[0]) || 1;
    this.grid('Tire', ring, 2, (u, v) => p(r, -w / 2 + (v / 2) * w)(u), true);
    for (const x of [-w / 2, w / 2]) this.grid('Tire', ring, 1, (u, v) => p(r - v * r * 0.35, x)(x < 0 ? ring - u : u), true);
    const rim = Array.from({ length: ring }, (_, i) => p(r * 0.62, side * (w / 2 + 0.005))(i));
    this.fan('Rim', rim, side < 0);
  }
}

interface Spec {
  id: string; color: [number, number, number]; length: number;
  body: { z: number; w: number; yb: number; yt: number; tw?: number }[];
  cabin: { z0: number; z1: number; zr0: number; zr1: number; belt: number; roof: number; w: number; tw: number };
  wheels: { z: number; x: number; r: number }[];
  hood?: [number, number]; trunk?: [number, number]; doors: [number, number][]; spoiler?: boolean;
  extra?: (b: Builder) => void;
}

function build(s: Spec) {
  const b = new Builder();
  b.loft('Body_Paint', s.body);
  const C = s.cabin;
  // Cabin: A-pillar base z1, roof from zr1 back to zr0, rear base z0.
  b.loft('Body_Paint', [
    { z: C.z0, w: C.w, yb: C.belt - 0.05, yt: C.belt, tw: C.tw },
    { z: C.zr0, w: C.w, yb: C.belt - 0.05, yt: C.roof, tw: C.tw },
    { z: C.zr1, w: C.w, yb: C.belt - 0.05, yt: C.roof, tw: C.tw },
    { z: C.z1, w: C.w, yb: C.belt - 0.05, yt: C.belt, tw: C.tw },
  ]);
  // Glass sits just proud of the cabin: windscreen, rear screen, side windows.
  const h = C.roof - C.belt, wsLen = Math.hypot(C.z1 - C.zr1, h), rsLen = Math.hypot(C.zr0 - C.z0, h);
  b.box('Glass', [0, C.belt + h / 2 + 0.01, (C.z1 + C.zr1) / 2 + 0.01], [C.tw * 0.9, wsLen * 0.86, 0.02], { rotX: -Math.atan2(C.z1 - C.zr1, h) });
  b.box('Glass', [0, C.belt + h / 2 + 0.01, (C.z0 + C.zr0) / 2 - 0.01], [C.tw * 0.9, rsLen * 0.86, 0.02], { rotX: Math.atan2(C.zr0 - C.z0, h) });
  const lean = Math.atan2((C.w - C.tw) / 2, h);
  for (const sd of [-1, 1]) {
    b.box('Glass', [sd * ((C.w + C.tw) / 4 + 0.012), C.belt + h * 0.48, (C.zr0 + C.zr1) / 2], [0.02, h * 0.72, (C.zr1 - C.zr0) * 0.94], { rotZ: -sd * lean });
  }
  const top = (z: number) => {
    let best = s.body[0]!;
    for (const st of s.body) if (Math.abs(st.z - z) < Math.abs(best.z - z)) best = st;
    return best;
  };
  const front = s.body[s.body.length - 1]!.z, rear = s.body[0]!.z;
  if (s.hood) { const t = top((s.hood[0] + s.hood[1]) / 2); b.box('Body_Paint', [0, t.yt + 0.015, (s.hood[0] + s.hood[1]) / 2], [(t.tw ?? t.w) * 0.9, 0.03, s.hood[1] - s.hood[0]]); }
  if (s.trunk) { const t = top((s.trunk[0] + s.trunk[1]) / 2); b.box('Body_Paint', [0, t.yt + 0.015, (s.trunk[0] + s.trunk[1]) / 2], [(t.tw ?? t.w) * 0.9, 0.03, s.trunk[1] - s.trunk[0]]); }
  for (const [z0, z1] of s.doors) for (const sd of [-1, 1]) {
    const t = top((z0 + z1) / 2);
    b.box('Body_Paint', [sd * (t.w / 2 + 0.02), (t.yb + t.yt) / 2 + 0.05, (z0 + z1) / 2], [0.03, (t.yt - t.yb) * 0.7, z1 - z0 - 0.03]);
  }
  const fb = top(front), rb = top(rear);
  b.box('Trim', [0, fb.yb + 0.12, front + 0.06], [fb.w * 1.02, 0.22, 0.14]);
  b.box('Trim', [0, rb.yb + 0.12, rear - 0.06], [rb.w * 1.02, 0.22, 0.14]);
  for (const sd of [-1, 1]) {
    b.box('Headlight', [sd * fb.w * 0.34, fb.yt - 0.12, front + 0.005], [fb.w * 0.2, 0.12, 0.04], { seg: 0.2 });
    b.box('Taillight', [sd * rb.w * 0.36, rb.yt - 0.12, rear - 0.005], [rb.w * 0.18, 0.12, 0.04], { seg: 0.2 });
  }
  if (s.spoiler) b.box('Carbon_Wing', [0, rb.yt + 0.18, rear + 0.25], [rb.w * 0.9, 0.04, 0.3]);
  for (const w of s.wheels) for (const sd of [-1, 1]) b.wheel([sd * w.x, w.r, w.z], w.r, w.r * 0.65);
  s.extra?.(b);
  return b;
}

const sedanBody = (L: number, w: number, nose: number) => [
  { z: -L / 2, w: w * 0.94, yb: 0.3, yt: 0.78 }, { z: -L / 2 + 0.25, w, yb: 0.24, yt: 0.86 },
  { z: L / 2 - 0.3, w, yb: 0.24, yt: 0.84 - nose * 0.5 }, { z: L / 2, w: w * 0.94, yb: 0.3, yt: 0.72 - nose },
];

const SPECS: Spec[] = [
  {
    id: 'shitbox', color: [0.55, 0.47, 0.25], length: 3.9, body: sedanBody(3.9, 1.64, 0.06),
    cabin: { z0: -1.85, zr0: -1.7, zr1: 0.15, z1: 0.75, belt: 0.86, roof: 1.48, w: 1.6, tw: 1.3 },
    wheels: [{ z: 1.25, x: 0.72, r: 0.3 }, { z: -1.25, x: 0.72, r: 0.3 }], hood: [0.8, 1.85], doors: [[-0.55, 0.65]],
  },
  {
    id: 'sedan', color: [0.18, 0.32, 0.6], length: 4.7, body: sedanBody(4.7, 1.8, 0.1),
    cabin: { z0: -1.35, zr0: -0.85, zr1: 0.55, z1: 1.15, belt: 0.88, roof: 1.45, w: 1.74, tw: 1.4 },
    wheels: [{ z: 1.45, x: 0.8, r: 0.33 }, { z: -1.45, x: 0.8, r: 0.33 }], hood: [1.2, 2.3], trunk: [-2.3, -1.4], doors: [[-0.6, 0.35], [0.4, 1.15]],
  },
  {
    id: 'muscle', color: [0.75, 0.08, 0.06], length: 4.9, body: sedanBody(4.9, 1.9, 0.12).map((s) => ({ ...s, yt: s.yt - 0.06 })),
    cabin: { z0: -1.3, zr0: -0.9, zr1: 0.2, z1: 0.75, belt: 0.8, roof: 1.3, w: 1.82, tw: 1.45 },
    wheels: [{ z: 1.5, x: 0.84, r: 0.36 }, { z: -1.45, x: 0.86, r: 0.38 }], hood: [0.8, 2.4], trunk: [-2.4, -1.35], doors: [[-0.6, 0.75]], spoiler: true,
  },
  {
    id: 'pickup', color: [0.22, 0.38, 0.22], length: 5.4,
    body: [{ z: -2.7, w: 1.9, yb: 0.45, yt: 1.05 }, { z: 2.4, w: 1.94, yb: 0.42, yt: 1.12 }, { z: 2.7, w: 1.86, yb: 0.48, yt: 1.0 }],
    cabin: { z0: -0.3, zr0: -0.25, zr1: 0.85, z1: 1.45, belt: 1.12, roof: 1.88, w: 1.86, tw: 1.6 },
    wheels: [{ z: 1.75, x: 0.84, r: 0.4 }, { z: -1.7, x: 0.84, r: 0.4 }], hood: [1.5, 2.65], doors: [[-0.25, 1.25]],
    extra: (b) => { for (const sd of [-1, 1]) b.box('Body_Paint', [sd * 0.92, 1.25, -1.5], [0.06, 0.32, 2.3]); b.box('Body_Paint', [0, 1.25, -2.66], [1.84, 0.32, 0.06]); },
  },
  {
    id: 'garbage-truck', color: [0.85, 0.7, 0.1], length: 8.4,
    body: [{ z: -4.2, w: 2.4, yb: 0.6, yt: 1.2 }, { z: 4.2, w: 2.4, yb: 0.6, yt: 1.25 }],
    cabin: { z0: 2.3, zr0: 2.35, zr1: 3.5, z1: 4.05, belt: 1.3, roof: 2.9, w: 2.36, tw: 2.2 },
    wheels: [{ z: 3.2, x: 1.0, r: 0.52 }, { z: -1.6, x: 1.0, r: 0.52 }, { z: -2.9, x: 1.0, r: 0.52 }], hood: [3.6, 4.15], doors: [[2.45, 3.4]],
    extra: (b) => b.loft('Body_Paint', [{ z: -4.15, w: 2.44, yb: 1.25, yt: 3.3 }, { z: 2.15, w: 2.44, yb: 1.25, yt: 3.2 }], 32),
  },
  {
    id: 'hearse', color: [0.04, 0.04, 0.05], length: 5.8, body: sedanBody(5.8, 1.86, 0.1),
    cabin: { z0: -2.75, zr0: -2.6, zr1: 0.75, z1: 1.35, belt: 0.9, roof: 1.55, w: 1.8, tw: 1.5 },
    wheels: [{ z: 1.85, x: 0.82, r: 0.35 }, { z: -1.95, x: 0.82, r: 0.35 }], hood: [1.4, 2.85], doors: [[-0.35, 0.65], [0.7, 1.35]],
  },
];

const io = new NodeIO();
const out = new URL('../content/sources/', import.meta.url);
mkdirSync(out, { recursive: true });
for (const s of SPECS) {
  const b = build(s);
  const doc = new Document();
  const buf = doc.createBuffer();
  const mesh = doc.createMesh('Object_0');
  for (const [m, p] of b.prims) {
    const [r, g, bl, metal, rough, alpha] = COLORS[m];
    const mat = doc.createMaterial(m).setBaseColorFactor(m === 'Body_Paint' ? [...s.color, 1] : [r, g, bl, alpha]).setMetallicFactor(metal).setRoughnessFactor(rough);
    if (alpha < 1) mat.setAlphaMode('BLEND');
    if (m === 'Headlight') mat.setEmissiveFactor([1, 0.95, 0.8]);
    if (m === 'Taillight') mat.setEmissiveFactor([0.8, 0, 0]);
    // Downloaded-model frame: forward +X, centimetres.
    const pos = new Float32Array(p.pos.length);
    for (let i = 0; i < p.pos.length; i += 3) { pos[i] = p.pos[i + 2]! * 100; pos[i + 1] = p.pos[i + 1]! * 100; pos[i + 2] = -p.pos[i]! * 100; }
    const prim = doc.createPrimitive().setMaterial(mat)
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(pos).setBuffer(buf))
      .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(p.idx)).setBuffer(buf));
    mesh.addPrimitive(prim);
  }
  const node = doc.createNode('Object_0').setMesh(mesh);
  const root = doc.createNode('Sketchfab_model').setScale([0.01, 0.01, 0.01]).addChild(node);
  doc.createScene().addChild(root);
  await io.write(new URL(`${s.id}.glb`, out).pathname, doc);
  console.log(s.id, [...b.prims.values()].reduce((a, p) => a + p.idx.length / 3, 0), 'tris');
}
