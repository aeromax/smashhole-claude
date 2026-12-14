import * as THREE from 'three';
import type { PropType } from '@smashhole/shared';

/** Original, low-cost geometry and paint for the handful of repeated arena props. */
export function makePropArt(type: string, def: PropType): { geometry: THREE.BufferGeometry; material: THREE.MeshStandardMaterial } {
  const color = new THREE.Color(def.kind === 'pad' ? def.color : def.kind === 'breakable' ? '#888888' : def.color);
  const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.72, metalness: type === 'barrel' || type === 'explosiveBarrel' || type === 'propane' ? 0.48 : 0.08 });
  const parts: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, y = 0) => { g.translate(0, y, 0); parts.push(g); };
  const horizontalRing = (radius: number, tube: number, y: number, radialSegments = 32) => {
    const ring = new THREE.TorusGeometry(radius, tube, 6, radialSegments);
    ring.rotateX(Math.PI / 2); add(ring, y);
  };
  if (def.kind === 'loose' || def.kind === 'explosive') {
    const [w, h, depth] = def.size;
    if (type === 'barrel' || type === 'explosiveBarrel') {
      // Straight-sided steel drum, shallow stamped ribs, flat double-seamed ends.
      const profile: THREE.Vector2[] = [new THREE.Vector2(0, -h * .485), new THREE.Vector2(w * .466, -h * .485)];
      for (let i = 0; i <= 48; i++) {
        const y = -h * .465 + i * (h * .93 / 48);
        const rib = (i % 8 === 2 || i % 8 === 3) ? .008 : 0;
        profile.push(new THREE.Vector2(w * (.466 + rib), y));
      }
      profile.push(new THREE.Vector2(w * .466, h * .485), new THREE.Vector2(0, h * .485));
      add(new THREE.LatheGeometry(profile, 32));
      for (const y of [-h * .35, h * .35]) horizontalRing(w * .476, w * .018, y);
      for (const y of [-h * .481, h * .481]) add(new THREE.CylinderGeometry(w * .466, w * .466, h * .018, 32), y);
      mat.map = labelTexture(type === 'explosiveBarrel' ? 'EXPLOSIVE' : 'INDUSTRIAL', type === 'explosiveBarrel'); mat.color.set('#ffffff');
      mat.metalness = .56; mat.roughness = .58;
    } else if (type === 'propane') {
      const r = w * .31;
      add(new THREE.CylinderGeometry(r, r, h * .78, 24));
      const end = new THREE.SphereGeometry(r, 20, 10); end.scale(1, .48, 1);
      add(end, h * .385);
      const otherEnd = new THREE.SphereGeometry(r, 20, 10); otherEnd.scale(1, .48, 1);
      add(otherEnd, -h * .385);
      add(new THREE.CylinderGeometry(r * .18, r * .18, h * .05, 12), h * .47);
      for (const y of [-h * .31, h * .31]) horizontalRing(r * .96, r * .035, y, 24);
      mat.map = labelTexture('PROPANE', true); mat.color.set('#ffffff'); mat.metalness = .32;
    } else if (type === 'lightPole') {
      add(new THREE.CylinderGeometry(.068, .138, h-.45, 12), -.225);
      add(new THREE.CylinderGeometry(.16, .18, 1.35, 12), -h/2+.675);
      for (const side of [-1, 1]) {
        add(new THREE.BoxGeometry(1.38, .075, .1).rotateZ(side*.18).translate(.68*side,0,0), h/2-.31);
        add(new THREE.BoxGeometry(.79, .2, .38).translate(1.62*side,0,0), h/2-.17);
      }
      mat.metalness = .64; mat.roughness = .46;
    } else if (type === 'tires') {
      const tube = h * .37, outer = Math.min(w, depth) * .5, radius = outer - tube - outer * .08;
      const tire = new THREE.TorusGeometry(radius, tube, 14, 32); tire.rotateX(Math.PI / 2); add(tire);
      for (let i = 0; i < 28; i++) {
        const a = i * Math.PI * 2 / 28;
        const radialDepth = tube * .35;
        const block = new THREE.BoxGeometry(radialDepth, h * .16, tube * .38);
        block.rotateY(a - Math.PI / 2);
        const treadRadius = outer - radialDepth / 2;
        block.translate(Math.sin(a) * treadRadius, 0, Math.cos(a) * treadRadius); parts.push(block);
      }
      mat.color.set('#17191a'); mat.roughness = .93;
    } else if (type === 'cone') {
      // Traffic cone: tapered body on a square rubber foot. ponytail: one material, so no white reflective band; add vertex colours if it reads as plain.
      add(new THREE.ConeGeometry(w * .42, h * .9, 20), h * .05);
      add(new THREE.BoxGeometry(w * 1.1, h * .1, w * 1.1), -h * .45);
      mat.roughness = .6;
    } else if (def.shape === 'cylinder') {
      add(new THREE.CylinderGeometry(w / 2, w / 2, h, 20));
    } else {
      add(new THREE.BoxGeometry(w, h, depth));
      if (type === 'crate') {
        const beam = (x: number, y: number, z: number, sx: number, sy: number, sz: number) => { const g = new THREE.BoxGeometry(sx, sy, sz); g.translate(x, y, z); parts.push(g); };
        for (const x of [-w * .42, w * .42]) for (const z of [-depth * .42, depth * .42]) beam(x, 0, z, .1, h * 1.02, .1);
        for (const y of [-h * .32, h * .32]) beam(0, y, depth * .505, w * .95, .09, .05);
      }
      if (type === 'pallet') {
        parts.length = 0;
        for (let i = 0; i < 5; i++) { const g = new THREE.BoxGeometry(w * .96, h * .14, depth * .14); g.translate(0, h * .37, (i / 4 - .5) * depth * .82); parts.push(g); }
        for (const x of [-w * .38, 0, w * .38]) { const g = new THREE.BoxGeometry(w * .13, h * .23, depth * .86); g.translate(x, h * .18, 0); parts.push(g); }
        for (const z of [-depth * .4, depth * .4]) { const g = new THREE.BoxGeometry(w * .96, h * .13, depth * .13); g.translate(0, h * .05, z); parts.push(g); }
        mat.color.set('#a77c4d'); mat.roughness = .95;
      }
    }
  } else if (def.kind === 'pad') add(new THREE.BoxGeometry(...def.size));
  else add(new THREE.BoxGeometry(1, 1, 1));
  // BufferGeometryUtils is deliberately kept out of this module; merge with the small local helper below.
  return { geometry: merge(parts), material: mat };
}

function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  // A compact non-indexed concatenation keeps all generated detail in one draw call.
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [];
  const temp = new THREE.Vector3();
  for (const src of parts) {
    const g = src.index ? src.toNonIndexed() : src;
    const p = g.getAttribute('position'), n = g.getAttribute('normal'), uv = g.getAttribute('uv');
    for (let i = 0; i < p.count; i++) {
      positions.push(p.getX(i), p.getY(i), p.getZ(i));
      temp.set(0, 0, 0); if (n) temp.set(n.getX(i), n.getY(i), n.getZ(i)); normals.push(temp.x, temp.y, temp.z);
      uvs.push(uv?.getX(i) ?? 0, uv?.getY(i) ?? 0);
    }
    if (g !== src) g.dispose();
    src.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3)); out.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3)); out.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  out.computeBoundingSphere(); return out;
}

function labelTexture(title: string, hazard: boolean): THREE.CanvasTexture {
  const c = document.createElement('canvas'); c.width = 1024; c.height = 512;
  const x = c.getContext('2d')!;
  x.fillStyle = hazard ? '#a5261e' : '#28628c'; x.fillRect(0, 0, c.width, c.height);
  // Scuffs and rubbed-through paint catch light as fine exposed steel scratches.
  x.strokeStyle = 'rgba(205,190,160,.42)'; x.lineWidth = 2;
  for (let i = 0; i < 85; i++) { const xx = (i * 137 + 51) % c.width, yy = (i * 79 + 17) % c.height; x.beginPath(); x.moveTo(xx, yy); x.lineTo(xx + 8 + (i % 19), yy + (i % 5) - 2); x.stroke(); }
  // Both sides of the wrapped drum carry their own bold, legible stencil panel.
  for (const ox of [95, 595]) {
    x.fillStyle = '#b9b5a6'; x.fillRect(ox, 112, 330, 290);
    x.strokeStyle = '#5c5548'; x.lineWidth = 10; x.strokeRect(ox + 5, 117, 320, 280);
    if (hazard) { x.fillStyle = '#d53920'; x.beginPath(); x.moveTo(ox + 165, 140); x.lineTo(ox + 230, 260); x.lineTo(ox + 100, 260); x.closePath(); x.fill(); x.fillStyle = '#f2cf35'; x.font = 'bold 80px sans-serif'; x.fillText('!', ox + 150, 244); }
    x.fillStyle = '#20252a'; x.textAlign = 'center'; x.font = 'bold 34px sans-serif'; x.fillText(title, ox + 165, 305);
    x.font = 'bold 19px monospace'; x.fillText(hazard ? 'FLAMMABLE • KEEP CLEAR' : 'STEEL • 200 L', ox + 165, 348);
  }
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4; return tex;
}
