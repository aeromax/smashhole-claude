import * as THREE from 'three';
import type { MapDef } from '@smashhole/shared';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

function randomSource(seed: number) {
  return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
}

function paintedTexture(width: number, height: number, paint: (ctx: CanvasRenderingContext2D, rand: () => number) => void) {
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  paint(canvas.getContext('2d')!, randomSource(734));
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

function grain(ctx: CanvasRenderingContext2D, rand: () => number, count: number, width: number, height: number) {
  for (let i = 0; i < count; i++) {
    ctx.fillStyle = rand() > .5 ? 'rgba(249,244,223,.11)' : 'rgba(35,31,24,.12)';
    ctx.fillRect(rand() * width, rand() * height, 1 + rand() * 3, 1);
  }
}

type Instance = { position: THREE.Vector3; rotation: THREE.Quaternion; scale: THREE.Vector3; color: number };
class DetailBatch {
  private readonly instances: Instance[] = [];

  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.Material;

  constructor(geometry: THREE.BufferGeometry, material: THREE.Material) {
    this.geometry = geometry;
    this.material = material;
  }

  add(x: number, y: number, z: number, width: number, height: number, depth: number, color: number, yaw = 0, pitch = 0) {
    this.instances.push({
      position: new THREE.Vector3(x, y, z),
      rotation: new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ')),
      scale: new THREE.Vector3(width, height, depth),
      color,
    });
  }

  attach(group: THREE.Group, shadows = true) {
    const mesh = new THREE.InstancedMesh(this.geometry, this.material, this.instances.length);
    const matrix = new THREE.Matrix4(), tint = new THREE.Color();
    this.instances.forEach(({ position, rotation, scale, color }, i) => {
      mesh.setMatrixAt(i, matrix.compose(position, rotation, scale));
      mesh.setColorAt(i, tint.setHex(color));
    });
    mesh.castShadow = shadows;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
}

const roofSkin = () => paintedTexture(512, 512, (ctx, rand) => {
  ctx.fillStyle = '#b5b4ad';
  ctx.fillRect(0, 0, 512, 512);
  for (let row = 0; row < 24; row++) {
    const y = row * 512 / 24;
    for (let column = -1; column < 26; column++) {
      const x = column * 20.48 + row % 2 * 10.24;
      const shade = Math.round(148 + rand() * 58);
      ctx.fillStyle = `rgb(${shade},${shade},${shade - 4})`;
      ctx.fillRect(x + .8, y + 1.1, 20, 20.6);
      ctx.fillStyle = 'rgba(23,20,17,.34)';
      ctx.fillRect(x, y, 21, 1.5);
      ctx.fillRect(x, y + 1, .9, 19);
      ctx.fillStyle = 'rgba(239,234,218,.24)';
      ctx.fillRect(x + 1, y + 1.5, 19, 1.1);
    }
  }
  grain(ctx, rand, 19000, 512, 512);
});

const sidingSkin = () => paintedTexture(256, 256, (ctx, rand) => {
  ctx.fillStyle = '#edebe4';
  ctx.fillRect(0, 0, 256, 256);
  for (let y = 0; y < 256; y += 16) {
    ctx.fillStyle = 'rgba(50,42,29,.26)';
    ctx.fillRect(0, y, 256, 1.5);
    ctx.fillStyle = 'rgba(255,255,255,.45)';
    ctx.fillRect(0, y + 2, 256, 2);
  }
  grain(ctx, rand, 5500, 256, 256);
});

const concreteSkin = () => paintedTexture(128, 256, (ctx, rand) => {
  ctx.fillStyle = '#bbb6a9';
  ctx.fillRect(0, 0, 128, 256);
  for (const y of [0, 128]) {
    ctx.fillStyle = '#807f75';
    ctx.fillRect(0, y, 128, 2);
    ctx.fillStyle = '#cfccc0';
    ctx.fillRect(0, y + 2, 128, 2);
  }
  grain(ctx, rand, 2900, 128, 256);
});

const turfSkin = () => paintedTexture(256, 256, (ctx, rand) => {
  const green = ctx.createRadialGradient(128, 128, 54, 128, 128, 127);
  green.addColorStop(0, '#747745');
  green.addColorStop(.53, 'rgba(111,119,68,.84)');
  green.addColorStop(1, 'rgba(109,110,64,0)');
  ctx.fillStyle = green;
  ctx.fillRect(0, 0, 256, 256);
  grain(ctx, rand, 6100, 256, 256);
  ctx.globalCompositeOperation = 'destination-in';
  ctx.fillStyle = green;
  ctx.fillRect(0, 0, 256, 256);
});

function gableShape() {
  const shape = new THREE.Shape().moveTo(-.5, 0).lineTo(.5, 0).lineTo(0, 1).closePath();
  const geometry = new THREE.ShapeGeometry(shape);
  const uv = geometry.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) + .5);
  return geometry;
}

function crownGeometry() {
  const rand = randomSource(243);
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 21; i++) {
    const yaw = i * 2.39996;
    const y = (i + .5) / 21;
    const radius = Math.sin(y * Math.PI) * (.58 + rand() * .2);
    const part = new THREE.IcosahedronGeometry(1, 1);
    const position = part.getAttribute('position');
    const colors: number[] = [];
    const tint = .66 + rand() * .29;
    for (let j = 0; j < position.count; j++) {
      const x = position.getX(j), y = position.getY(j), z = position.getZ(j);
      const light = tint + .11 * y + .06 * Math.sin(x * 19 + z * 15);
      colors.push(light, light, light * .92);
    }
    part.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    part.scale(.22 + rand() * .2, .16 + rand() * .15, .21 + rand() * .21);
    part.translate(Math.cos(yaw) * radius, y - .5, Math.sin(yaw) * radius);
    parts.push(part);
  }
  const crown = mergeGeometries(parts);
  for (const part of parts) part.dispose();
  return crown;
}

/** Rendering-only layers over the existing house roof blocks, with landscaping clear of the impact props. */
export function dressSuburbia(group: THREE.Group, map: MapDef) {
  const rand = randomSource(137);
  const box = new THREE.BoxGeometry(), plane = new THREE.PlaneGeometry();
  const trim = new DetailBatch(box, new THREE.MeshStandardMaterial({ roughness: .78 }));
  const shingles = new DetailBatch(plane, new THREE.MeshStandardMaterial({ map: roofSkin(), roughness: .94 }));
  const vinyl = new THREE.MeshStandardMaterial({ map: sidingSkin(), roughness: .9 });
  const siding = new DetailBatch(box, vinyl);
  const gables = new DetailBatch(gableShape(), vinyl);
  const glass = new DetailBatch(box, new THREE.MeshStandardMaterial({ roughness: .26, metalness: .29 }));
  const roadPaint = new DetailBatch(plane, new THREE.MeshStandardMaterial({ roughness: .98 }));
  const concrete = new DetailBatch(plane, new THREE.MeshStandardMaterial({ map: concreteSkin(), roughness: .97 }));
  const turf = new DetailBatch(plane, new THREE.MeshStandardMaterial({ map: turfSkin(), transparent: true, depthWrite: false, roughness: 1 }));
  const foliage = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 });
  const trees = new DetailBatch(crownGeometry(), foliage);
  const bushes = new DetailBatch(shrubGeometry(), new THREE.MeshStandardMaterial({ roughness: 1 }));
  const trunks = new DetailBatch(new THREE.CylinderGeometry(.3, .5, 1, 6), new THREE.MeshStandardMaterial({ roughness: .97 }));
  const facadeColors = [0xb5b7a0, 0xbab19a, 0x8c9ea2, 0xa7a894, 0xaf9079, 0xbcb7aa];
  const roofColors = [0x595b59, 0x555256, 0x796257, 0x656859, 0x777270];
  const leaves = [0x67723d, 0x52633e, 0x738044, 0x596241, 0x8a784a, 0x798758];

  for (const block of map.blocks) {
    if (!block.visible || block.half[0] !== 6.4 || block.half[1] !== .5 || block.half[2] !== 4.4) continue;
    const [x, y, z] = block.center, yaw = block.rot[1];
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const at = (batch: DetailBatch, lx: number, ly: number, lz: number, w: number, h: number, d: number, color: number, localYaw = 0, pitch = 0) =>
      batch.add(x + lx * c + lz * s, ly, z + lz * c - lx * s, w, h, d, color, yaw + localYaw, pitch);
    const color = facadeColors[Math.floor(rand() * facadeColors.length)]!;
    const roof = roofColors[Math.floor(rand() * roofColors.length)]!;
    const eave = y + .51, pitchHeight = 1.75 + rand() * 1.4, run = 4.65;
    const slope = Math.atan2(pitchHeight, run), hypotenuse = Math.hypot(pitchHeight, run);
    const fascia = 0xc3baab;

    // The ground-storey cladding belongs to the breakable wall instances.
    // Place the fixed upper storey only above their 2.6 m breakup line.
    at(siding, 0, 3.70, 0, 11.95, 2.20, 7.74, color);
    at(siding, 0, y, 0, 12.84, 1.02, 8.84, color);
    for (const side of [-1, 1]) {
      for (const along of [-3.45, 0, 3.45]) {
        at(trim, along, 3.67, 3.89*side, 1.72, 1.45, .09, fascia);
        at(glass, along, 3.67, 3.95*side, 1.49, 1.20, .035, 0x2c3841);
        at(trim, along, 3.67, 3.98*side, .065, 1.25, .025, fascia);
        at(trim, along, 3.81, 3.98*side, 1.53, .064, .025, fascia);
        at(trim, along, 2.95, 3.99*side, 1.83, .11, .28, 0xa5a195);
      }
      for (const z0 of [-1.96, 1.96]) {
        at(trim, 5.99*side, 3.67, z0, .1, 1.4, 1.66, fascia);
        at(glass, 6.06*side, 3.67, z0, .04, 1.2, 1.46, 0x32414a);
        at(trim, 6.09*side, 3.76, z0, .04, .08, 1.49, fascia);
      }
    }
    for (const side of [-1, 1]) {
      at(shingles, 0, eave + pitchHeight / 2, side * run / 2, 13.34, hypotenuse + .025, 1, roof, 0, -Math.PI / 2 + side * slope);
      at(trim, 0, eave - .045, side * run, 13.34, .19, .12, fascia);
      at(trim, 0, y - .43, side * 4.44, 12.9, .125, .11, fascia);
      at(gables, side * 6.44, eave, 0, run * 2, pitchHeight, 1, color, side * Math.PI / 2);
      for (const edge of [-1, 1]) {
        at(trim, side * 6.61, eave + pitchHeight / 2 - .075, edge * run / 2, .14, .18, hypotenuse, fascia, 0, edge * slope);
      }
      const ventY = eave + pitchHeight * .49;
      at(trim, side * 6.46, ventY, 0, .12, .56, .9, fascia);
      at(glass, side * 6.53, ventY, 0, .05, .41, .75, 0x4c4640);
      for (const offset of [-.13, 0, .13]) at(trim, side * 6.57, ventY + offset, 0, .06, .039, .71, 0x8c8275);
    }
    at(trim, 0, eave + pitchHeight + .012, 0, 13.48, .12, .24, roof);
    const chimneyX = rand() > .5 ? 3.8 : -3.8;
    const chimneyHeight = eave + pitchHeight * .71;
    at(trim, chimneyX, chimneyHeight, -1.9, .86, 1.58, .63, 0x8e6958);
    for (let i = 0; i < 7; i++) at(trim, chimneyX, chimneyHeight - .72 + i * .22, -1.9, .875, .025, .648, 0xa99582);
    at(trim, chimneyX, chimneyHeight + .81, -1.9, 1.02, .15, .77, 0x8b8175);
    at(trim, chimneyX - .15, chimneyHeight + 1, -1.9, .25, .26, .25, 0x5e5148);

    at(turf, 0, .012, 0, 29, 32, 1, 0xe3e4c6, 0, -Math.PI / 2);
    for (const side of [-1, 1]) {
      for (let i = 0; i < 4; i++) {
        at(bushes, side * (6.2 + rand()), .24, -3.2 - rand() * 2.8,
          .38 + rand() * .5, .26 + rand() * .22, .36 + rand() * .42,
          leaves[Math.floor(rand() * leaves.length)]!);
      }
      at(concrete, side * 8.4, .019, 5.9, 1.6, 13.3, 1, 0xa7a397, 0, -Math.PI / 2);
    }
  }

  // The grid leaves open intersection corners and keeps the kerb outside the asphalt.
  const streetAxes = [-120, 0, 120], segmentEnds = [-200, -120, 0, 120, 200];
  for (const angle of [0, Math.PI / 2]) {
    const c = Math.cos(angle), s = Math.sin(angle);
    const place = (batch: DetailBatch, x: number, y: number, z: number, w: number, h: number, d: number, color: number, flat = true) =>
      batch.add(x * c + z * s, y, z * c - x * s, w, h, d, color, angle, flat ? -Math.PI / 2 : 0);
    for (const axis of streetAxes) {
      for (let j = 1; j < segmentEnds.length; j++) {
        const start = segmentEnds[j - 1]! + 8.95, end = segmentEnds[j]! - 8.95;
        const midpoint = (start + end) / 2;
        for (const side of [-1, 1]) {
          place(trim, axis + side * 7.13, .045, midpoint, .24, .11, end - start, 0xb1ad9f, false);
          for (let z = start; z < end; z += 4.2) {
            const length = Math.min(4.2, end - z);
            const shade = rand() > .35 ? 0xe4dfd5 : 0xd7d1c7;
            place(concrete, axis + side * 8.42, .026, z + length / 2, 2.33, length, 1, shade);
          }
        }
      }
      for (const junction of streetAxes) {
        for (const side of [-1, 1]) {
          for (let i = -5; i <= 5; i++) place(roadPaint, axis + i * 1.11, .028, junction + side * 8.19, .52, 1.78, 1, rand() > .27 ? 0xbfb8a3 : 0xa9a48e);
        }
      }
    }
  }

  const shop = map.blocks.find(block => block.half[0] === 9.6 && block.half[1] === .3 && block.half[2] === 4.6);
  if (shop) {
    const [x, y, z] = shop.center;
    trim.add(x, y + .31, z, 19.3, .16, 9.23, 0x776d60);
    trim.add(x, y + .83, z - 4.49, 11.6, 1.04, .34, 0x433c34);
    trim.add(x, y + .42, z - 4.68, 11.75, .12, .12, 0xad7648);
    for (const offset of [-5.4, 4.5]) {
      trim.add(x + offset, y + .64, z + 1.4, 2.5, .68, 1.4, 0x7a7971);
      for (let i = 0; i < 4; i++) trim.add(x + offset, y + .72 + i * .075, z + .693, 2.04, .025, .025, 0x464840);
    }
    for (const side of [-1, 1]) {
      for (const offset of [-2.1, .7, 2.15]) {
        trim.add(x + side * 9.009, 2.72, z + offset, .07, 1.55, 1.25, 0xa6957e);
        glass.add(x + side * 9.055, 2.72, z + offset, .035, 1.39, 1.09, 0x718486);
        trim.add(x + side * 9.08, 2.72, z + offset, .035, .05, 1.11, 0x9c9282);
      }
    }
    const signTexture = paintedTexture(512, 64, ctx => {
      ctx.fillStyle = '#303c3b';
      ctx.fillRect(0, 0, 512, 64);
      ctx.fillStyle = '#bd7949';
      ctx.fillRect(11, 12, 6, 40);
      ctx.fillRect(495, 12, 6, 40);
      ctx.fillStyle = '#ece3cc';
      ctx.font = 'bold 41px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('MILEPOST MARKET', 256, 33);
    });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11.38, .99), new THREE.MeshStandardMaterial({ map: signTexture, roughness: .74 }));
    sign.rotation.y = Math.PI;
    sign.position.set(x, y + .83, z - 4.668);
    group.add(sign);
  }

  const boundary = (map.ground?.size ?? 440) / 2;
  for (const yaw of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    for (let i = -boundary - 35; i < boundary + 35; i += 6.9 + rand() * 3.4) {
      const depth = boundary + 8 + rand() * 19;
      const x = c * i + s * depth, z = c * depth - s * i;
      const line = Math.min(...streetAxes.map(axis => Math.abs(i - axis)));
      if (line < 8.8 && rand() < .86) continue;
      const height = 7 + rand() * 11, width = height * (.31 + rand() * .19);
      trunks.add(x, height * .27, z, .21 + height * .032, height * .56, .21 + height * .032, 0x635d49, yaw);
      trees.add(x, height * .64, z, width, height * .63, width, leaves[Math.floor(rand() * leaves.length)]!, rand() * 6.28);
    }
  }

  trim.attach(group);
  shingles.attach(group);
  siding.attach(group);
  gables.attach(group);
  glass.attach(group, false);
  concrete.attach(group, false);
  roadPaint.attach(group, false);
  turf.attach(group, false);
  trunks.attach(group, false);
  trees.attach(group, false);
  bushes.attach(group, false);
}

function shrubGeometry() {
  const geometry = new THREE.IcosahedronGeometry(1, 1);
  const positions = geometry.getAttribute('position');
  for (let i = 0; i < positions.count; i++) {
    const x = positions.getX(i), y = positions.getY(i), z = positions.getZ(i);
    const ripple = .9 + .15 * Math.sin(26 * x + 34 * y + 24 * z);
    positions.setXYZ(i, x * ripple, y * ripple, z * ripple);
  }
  geometry.computeVertexNormals();
  return geometry;
}

/** UVs for the intact wall only. Each facade disappears with its breakable
 * instance, leaving the original fracture chunks and interaction mesh intact. */
export function wallFacade(src: THREE.BufferGeometry) {
  const map = paintedTexture(768, 336, (ctx, rand) => {
    ctx.fillStyle = '#c2baac'; ctx.fillRect(0,0,768,336);
    for (let y=0; y<336; y+=18) {
      ctx.fillStyle = '#978e80'; ctx.fillRect(0,y,768,2);
      ctx.fillStyle = '#e6ded0'; ctx.fillRect(0,y+2,768,2);
    }
    for (const x of [74, 495]) {
      ctx.fillStyle = '#544d43'; ctx.fillRect(x-10,51,218,194);
      ctx.fillStyle = '#ede7d4'; ctx.fillRect(x-10,46,214,186);
      const glass = ctx.createLinearGradient(0,54,0,228);
      glass.addColorStop(0,'#19242d'); glass.addColorStop(.6,'#4b6271'); glass.addColorStop(.67,'#303938'); glass.addColorStop(1,'#3a3835');
      ctx.fillStyle = glass; ctx.fillRect(x,55,195,166);
      ctx.fillStyle = '#b2b4ac'; ctx.fillRect(x,126,195,7); ctx.fillRect(x+94,55,7,165);
      ctx.fillStyle = '#e1dbc6'; ctx.fillRect(x-17,224,228,12);
    }
    ctx.fillStyle = '#574c43'; ctx.fillRect(0,313,768,23);
    ctx.fillStyle = '#fff1df'; ctx.fillRect(302,41,164,295);
    ctx.fillStyle = '#464a47'; ctx.fillRect(313,52,142,284);
    ctx.fillStyle = '#253b44'; ctx.fillRect(332,72,103,107);
    ctx.fillStyle = '#8e8676'; ctx.fillRect(434,188,9,21);
    grain(ctx,rand,23000,768,336);
  });
  const geometry = src.clone(), pos = geometry.getAttribute('position');
  const uv = new THREE.BufferAttribute(new Float32Array(pos.count*2), 2);
  for (let i=0; i<pos.count; i++) uv.setXY(i, pos.getX(i)/6+.5, pos.getY(i)/2.6);
  geometry.setAttribute('uv',uv);
  return { geometry, material: new THREE.MeshStandardMaterial({ map, roughness: .79 }) };
}
