import * as THREE from 'three';
import type { MapDef } from '@smashhole/shared';

type Arena = NonNullable<MapDef['arena']>;
type Random = () => number;
type TerrainHeight = (x: number, z: number, offset: number, angle: number) => number;
const turn = Math.PI * 2;
const dirt = new THREE.Color(0x756852);
const pasture = new THREE.Color(0x6d7050);
const undergrowth = new THREE.Color(0x46513b);
const highGrass = new THREE.Color(0x666955);

function hash(x: number, z: number) {
  const h = Math.imul(x ^ 48271, 374761393) + Math.imul(z ^ 104729, 668265263);
  return (Math.imul(h ^ (h >>> 13), 1274126177) >>> 0) / 4294967296;
}

function noise(x: number, z: number) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const dx = x - ix, dz = z - iz;
  const u = dx * dx * (3 - 2 * dx), v = dz * dz * (3 - 2 * dz);
  return THREE.MathUtils.lerp(
    THREE.MathUtils.lerp(hash(ix, iz), hash(ix + 1, iz), u),
    THREE.MathUtils.lerp(hash(ix, iz + 1), hash(ix + 1, iz + 1), u),
    v,
  );
}

function grade(x: number, z: number, offset: number) {
  const foothills = THREE.MathUtils.smoothstep(offset, 21, 60);
  const mountains = THREE.MathUtils.smoothstep(offset, 55, 178);
  const ridges = 1 - Math.abs(noise(x * 0.021 + 7, z * 0.021 - 9) * 2 - 1);
  const folds = noise(x * 0.053, z * 0.053);
  const distantPeaks = noise(x * 0.008 - 18, z * 0.010 + 4) ** 1.65;
  const details = noise(x * 0.152, z * 0.152) - 0.5;
  return -0.046 + foothills * (0.7 + 6.8 * ridges ** 2.2 + 2.5 * folds + details * 1.01)
    + mountains * (3.4 + 35 * distantPeaks + 7.8 * folds);
}

function point(arena: Arena, offset: number, angle: number) {
  const x = Math.cos(angle) * (arena.radiusX + offset), z = Math.sin(angle) * (arena.radiusZ + offset);
  return new THREE.Vector3(x, grade(x, z, offset), z);
}

function uplandTexture() {
  const side = 128;
  const data = new Uint8Array(side * side * 4);
  for (let z = 0; z < side; z++) {
    for (let x = 0; x < side; x++) {
      // Wrapped grain keeps distant repetitions low contrast and retains detail on the nearer slopes.
      const waves = Math.sin(x / side * turn * 3 + Math.sin(z / side * turn * 4))
        + Math.sin(z / side * turn * 6 + Math.cos(x / side * turn * 8));
      const grain = hash(x, z);
      const shade = 214 + 13 * waves + 32 * (grain - 0.5);
      const i = (z * side + x) * 4;
      data[i] = Math.min(255, shade + (grain - 0.5) * 11);
      data[i + 1] = Math.min(255, shade);
      data[i + 2] = Math.min(255, shade - (1 - grain) * 14);
      data[i + 3] = 255;
    }
  }
  const texture = new THREE.DataTexture(data, side, side);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

function groundSurface(arena: Arena) {
  const positions: number[] = [], colors: number[] = [], indices: number[] = [], uv: number[] = [];
  const steps = 208;
  const rings: number[] = [];
  // From 24 m out: any closer and the ring covers the corners of The Pit's deformable ground, showing through ruts.
  for (let offset = 24; offset <= 338; offset += THREE.MathUtils.lerp(2.1, 13, THREE.MathUtils.smoothstep(offset, 64, 240))) rings.push(offset);
  const color = new THREE.Color();
  rings.forEach((offset, ring) => {
    for (let i = 0; i < steps; i++) {
      const a = i / steps * turn;
      const p = point(arena, offset, a);
      const patch = noise(p.x * 0.085, p.z * 0.085);
      const grain = noise(p.x * 0.21 + 4, p.z * 0.21 - 8);
      const forestShade = Math.max(0, noise(p.x * 0.024 - 8, p.z * 0.024 + 9) - 0.3);
      const edge = THREE.MathUtils.smoothstep(offset, 21, 42);
      const distant = THREE.MathUtils.smoothstep(offset, 55, 172);
      positions.push(p.x, p.y, p.z);
      uv.push(p.x / 16.4, p.z / 16.4);
      color.copy(pasture).lerp(dirt, patch ** 2 * 0.64).lerp(undergrowth, forestShade * edge * 0.73)
        .lerp(highGrass, distant * 0.46).multiplyScalar(0.83 + 0.30 * grain);
      colors.push(color.r, color.g, color.b);
      if (ring + 1 < rings.length) {
        const p0 = ring * steps + i;
        const p1 = ring * steps + (i + 1) % steps;
        indices.push(p0, p1, p0 + steps, p1, p1 + steps, p0 + steps);
      }
    }
  });
  const mesh = coloredGround(positions, colors, indices);
  mesh.geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  mesh.material.map = uplandTexture();
  const vertices = mesh.geometry.getAttribute('position').array;

  // Match the rendered triangles so trunks and service roads follow the same surface.
  const heightAt: TerrainHeight = (x, z, offset, angle) => {
    const ring = rings.findIndex((outer) => outer > offset) - 1;
    if (ring < 0) return -0.02;
    const step = Math.floor(angle / turn * steps);
    const p = ((step % steps) + steps) % steps;
    for (const row of [ring, ring + 1, ring - 1]) {
      if (row < 0 || row + 1 >= rings.length) continue;
      const a = row * steps + p;
      const b = row * steps + (p + 1) % steps;
      const y = triangleHeight(x, z, vertices, a, b, a + steps)
        ?? triangleHeight(x, z, vertices, b, b + steps, a + steps);
      if (y !== undefined) return Math.max(-0.02, y);
    }
    return Math.max(-0.02, grade(x, z, offset) - 0.8);
  };
  return { mesh, heightAt };
}

function triangleHeight(x: number, z: number, vertices: ArrayLike<number>, a: number, b: number, c: number) {
  const ax = vertices[a * 3]!, az = vertices[a * 3 + 2]!;
  const bx = vertices[b * 3]! - ax, bz = vertices[b * 3 + 2]! - az;
  const cx = vertices[c * 3]! - ax, cz = vertices[c * 3 + 2]! - az;
  const det = bx * cz - bz * cx;
  const u = ((x - ax) * cz - (z - az) * cx) / det;
  const v = (bx * (z - az) - bz * (x - ax)) / det;
  if (u < -0.0001 || v < -0.0001 || u + v > 1.0001) return undefined;
  const y = vertices[a * 3 + 1]!;
  return y + u * (vertices[b * 3 + 1]! - y) + v * (vertices[c * 3 + 1]! - y);
}

function coloredGround(positions: number[], colors: number[], indices: number[]) {
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    .setAttribute('color', new THREE.Float32BufferAttribute(colors, 3)).setIndex(indices);
  geometry.computeVertexNormals();
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 }));
  mesh.receiveShadow = true;
  return mesh;
}

function accessLanes(arena: Arena, heightAt: TerrainHeight) {
  const positions: number[] = [], colors: number[] = [], indices: number[] = [];
  const swatches = [0x626649, 0x75715b, 0x746a56, 0x777059, 0x726957, 0x77705b, 0x62664a].map((paint) => new THREE.Color(paint));
  for (let side = 0; side < 2; side++) {
    const length = 50;
    for (let i = 0; i <= length; i++) {
      const t = i / length;
      const offset = 7.5 + t * 59;
      const a = 0.70 + Math.sin(t * 2.8) * 0.15 + t * 0.12 + side * Math.PI;
      const spread = (0.068 - t * 0.027) / (1 + t * 0.26);
      for (let row = 0; row < swatches.length; row++) {
        const angle = a + ((row / (swatches.length - 1)) * 2 - 1) * spread;
        const p = point(arena, offset, angle);
        positions.push(p.x, heightAt(p.x, p.z, offset, angle) + 0.06, p.z);
        const shade = 1 + 0.08 * Math.sin(i * 1.12 + row * 3.1);
        const ink = swatches[row]!;
        colors.push(ink.r * shade, ink.g * shade, ink.b * shade);
        if (row > 0 && i > 0) {
          const b = positions.length / 3 - 1;
          const a = b - swatches.length;
          indices.push(a - 1, a, b - 1, a, b, b - 1);
        }
      }
    }
  }
  return coloredGround(positions, colors, indices);
}

const tileW = 256, tileH = 352, tileColumns = 4, tileRows = 2;
type Species = { kind: 'fir' | 'oak' | 'birch' | 'brush'; colors: readonly string[]; bark: string };

const species: readonly Species[] = [
  { kind: 'fir', colors: ['#262f24', '#3b4a35', '#4c6145', '#637457', '#758268'], bark: '#5c5040' },
  { kind: 'fir', colors: ['#29362e', '#3a4d40', '#566757', '#677e6c', '#8b9a80'], bark: '#60584b' },
  { kind: 'oak', colors: ['#303829', '#495038', '#63704a', '#82885a', '#9b9c6e'], bark: '#625647' },
  { kind: 'oak', colors: ['#343626', '#4b5337', '#69734b', '#8b9460', '#a2ab74'], bark: '#504834' },
  { kind: 'oak', colors: ['#393724', '#595132', '#746541', '#998050', '#b29359'], bark: '#5c4b36' },
  { kind: 'birch', colors: ['#384632', '#4d5f41', '#6c8052', '#8d9a64', '#b0b67f'], bark: '#8f8973' },
  { kind: 'brush', colors: ['#333a28', '#4c5134', '#586745', '#7a8455', '#89936a'], bark: '#6d5d41' },
  { kind: 'brush', colors: ['#393626', '#5d5531', '#806d43', '#978554', '#ae9e65'], bark: '#736047' },
];

type Spray = { x: number; y: number; w: number; h: number; light: number; slope: number };

function leaves(ctx: CanvasRenderingContext2D, spray: Spray, plant: Species, random: Random) {
  const { x, y, w, h, light, slope } = spray;
  const conifer = plant.kind === 'fir';
  const dots = Math.ceil(72 + (w * h) / (conifer ? 7.1 : 6.4));
  const turnOffset = random() * turn;
  for (let i = 0; i < dots; i++) {
    const angle = random() * turn;
    const edge = 0.74 + 0.17 * Math.sin(angle * 3 + turnOffset) + 0.10 * Math.cos(angle * 8 + y);
    const radius = Math.sqrt(random()) * edge;
    const dx = Math.cos(angle) * radius, dz = Math.sin(angle) * radius;
    const a = x + dx * w;
    const b = y + dz * h + dx * w * slope;
    const shade = THREE.MathUtils.clamp(Math.floor(light + (-dz - dx * 0.5) * 1.8 + random() * 2.6), 0, 4);
    const size = (0.7 + random() ** 1.4 * (conifer ? 2.8 : 4.0)) * (radius > 0.48 ? 0.75 : 1.18);
    ctx.fillStyle = plant.colors[shade]!;
    ctx.beginPath();
    ctx.ellipse(a, b, size * (conifer ? 1.63 : 1), size * (conifer ? 0.5 : 0.72),
      conifer ? slope + (random() - 0.5) * 0.48 : random() * Math.PI, 0, turn);
    ctx.fill();
  }
}

function paintPlant(ctx: CanvasRenderingContext2D, plant: Species, random: Random) {
  const sprays: Spray[] = [];
  const fir = plant.kind === 'fir', brush = plant.kind === 'brush', birch = plant.kind === 'birch';
  const stemX = (y: number) => tileW / 2 + Math.sin(y * 0.019 + 0.12) * (fir ? 4 : 10);
  const branch = (x: number, y: number, dx: number, dy: number, width: number) => {
    ctx.strokeStyle = plant.bark;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + dx * 0.45, y + dy * 0.20 - width * 1.66, x + dx, y + dy);
    ctx.stroke();
  };
  if (!brush) {
    for (let y = 342; y > 40; y -= 12) {
      branch(stemX(y), y, stemX(y - 12) - stemX(y), -12, 1.3 + y * (birch ? 0.017 : 0.023));
    }
  }
  const levels = fir ? 26 : brush ? 20 : 22;
  for (let tier = 0; tier < levels; tier++) {
    const side = tier % 2 ? -1 : 1;
    const t = (tier + random() * 0.45) / levels;
    const y = (fir ? 283 : brush ? 299 : birch ? 274 : 290) - t * (fir ? 258 : brush ? 221 : 234);
    const width = fir ? (87 - t * 81) * (0.77 + random() * 0.32)
      : (birch ? 68 : 87) * Math.sin((t * 0.86 + 0.12) * Math.PI) ** 0.66 * (0.66 + random() * 0.38);
    const lift = fir ? 1 + width * (0.10 + random() * 0.17) : -26 - width * (0.17 + random() * 0.44);
    const x = stemX(y);
    branch(x, brush ? Math.min(310, y + width * 0.36) : y, side * width, lift, 0.8 + width * (fir ? 0.022 : 0.052));
    const sprayCount = 3 + Math.floor(random() * 3);
    for (let j = 0; j < sprayCount; j++) {
      const fraction = (j + 1) / sprayCount * 0.9 + 0.04;
      const dx = side * width * fraction;
      const dy = lift * fraction - (fir ? 8 : 19) + (random() - 0.5) * (fir ? 11 : 24);
      const w = fir ? (12 + width * 0.16) * (0.47 + random() * 0.6) : (13 + width * 0.18) * (0.75 + random() * 0.5);
      const h = w * (fir ? 0.31 + random() * 0.42 : 0.73 + random() * 0.35);
      if (!fir && j > 0) branch(x + dx * 0.67, y + dy * 0.55, dx * 0.35, dy * 0.44, 0.8 + width * 0.013);
      sprays.push({ x: x + dx, y: y + dy, w, h, light: 0.3 + (1 - dx / 100) * 0.49 + t * 0.37 + random() * 0.46,
        slope: fir ? side * (0.18 + random() * 0.30) : (random() - 0.5) * 0.65 });
    }
  }
  sprays.sort((a, b) => b.y - a.y);
  sprays.forEach((spray) => leaves(ctx, spray, plant, random));
}

function foliageTexture(random: Random) {
  const canvas = Object.assign(document.createElement('canvas'), { width: tileW * tileColumns, height: tileH * tileRows });
  const ctx = canvas.getContext('2d')!;
  species.forEach((plant, tile) => {
    ctx.save();
    ctx.translate(tile % tileColumns * tileW, Math.floor(tile / tileColumns) * tileH);
    ctx.beginPath();
    ctx.rect(2, 2, tileW - 4, tileH - 4);
    ctx.clip();
    paintPlant(ctx, plant, random);
    ctx.restore();
  });
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

type Tree = { at: THREE.Vector3; height: number; width: number; yaw: number; tile: number; tone: number };

function forestLayout(arena: Arena, heightAt: TerrainHeight, random: Random) {
  const trees: Tree[] = [];
  const bands = [
    { offset: 30, spread: 14, count: 123 }, { offset: 51, spread: 24, count: 154 },
    { offset: 78, spread: 31, count: 174 }, { offset: 112, spread: 43, count: 156 },
    { offset: 161, spread: 49, count: 146 },
  ];
  bands.forEach(({ offset: band, spread, count }, level) => {
    for (let i = 0; i < count; i++) {
      const a = (i + (random() - 0.5) * 2.3) / count * turn;
      const offset = band + (random() - 0.5) * spread;
      if (offset < 66 && Math.abs(Math.sin(a - 0.88)) < 0.112) continue;
      const at = point(arena, offset, a);
      const soil = noise(at.x * 0.041 + 3, at.z * 0.043 + 7);
      const heat = noise(at.x * 0.012 - 4, at.z * 0.014 + 5);
      if (soil < (level === 0 ? 0.39 : 0.31) && random() < 0.68) continue;
      const pine = random() < (level === 0 ? 0.18 + heat * 0.19 : 0.26 + heat * 0.28);
      const tile = pine ? Math.floor(random() * 2) : 2 + Math.floor(random() * 4);
      const height = (5.3 + random() ** 0.64 * 10.2) * (level === 0 ? 0.75 + soil * 0.26 : 0.94 + soil * 0.26);
      const width = height * (pine ? 0.50 + random() * 0.24 : 0.78 + random() * 0.36) * (tile === 5 ? 0.80 : 1);
      at.y = heightAt(at.x, at.z, offset, a) - 0.18;
      trees.push({ at, height, width, yaw: random() * turn, tile, tone: 0.74 + random() * 0.30 });
    }
  });
  for (let index = 0; index < 510; index++) {
    const a = random() * turn;
    if (Math.abs(Math.sin(a - 0.88)) < 0.119) continue;
    const offset = 18.75 + random() * 89;
    const at = point(arena, offset, a);
    const density = noise(at.x * 0.074 + 2, at.z * 0.074);
    if (density < 0.31 || (offset < 25 && density < 0.53)) continue;
    at.y = heightAt(at.x, at.z, offset, a) - 0.12;
    const height = 0.68 + random() ** 1.7 * 2.55;
    trees.push({ at, height, width: height * (0.9 + random() * 0.85), yaw: random() * turn,
      tile: density > 0.67 ? 7 : 6, tone: 0.77 + random() * 0.26 });
  }
  return trees;
}

function foliage(trees: Tree[], random: Random) {
  const positions: number[] = [], normals: number[] = [], colors: number[] = [], uv: number[] = [], indices: number[] = [];
  const faceNormal = new THREE.Vector3();
  for (const { at, height, width, yaw, tile, tone } of trees) {
    const u = tile % tileColumns / tileColumns, v = 1 - Math.floor(tile / tileColumns) / tileRows;
    const margin = 1 / 1024;
    const count = tile >= 6 ? 2 : 3;
    for (let card = 0; card < count; card++) {
      const a = yaw + card * Math.PI / count;
      const dx = Math.cos(a) * width * 0.5, dz = Math.sin(a) * width * 0.5;
      const lean = Math.cos(yaw) * height * 0.035, leaning = Math.sin(yaw) * height * 0.035;
      const x = at.x + lean, z = at.z + leaning;
      const base = positions.length / 3;
      positions.push(at.x - dx, at.y, at.z - dz, at.x + dx, at.y, at.z + dz,
        x + dx, at.y + height, z + dz, x - dx, at.y + height, z - dz);
      uv.push(u + margin, v - 1 / tileRows + margin, u + 1 / tileColumns - margin, v - 1 / tileRows + margin,
        u + 1 / tileColumns - margin, v - margin, u + margin, v - margin);
      for (let vtx = 0; vtx < 4; vtx++) {
        // Upward normals share the canopy's light across the intersecting faces.
        faceNormal.set(Math.sin(a) * 0.36, 1.0, -Math.cos(a) * 0.36).normalize();
        normals.push(faceNormal.x, faceNormal.y, faceNormal.z);
        const color = tone * (vtx < 2 ? 0.80 : 1.06);
        colors.push(color, color, color);
      }
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    .setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3)).setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
    .setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)).setIndex(indices);
  const material = new THREE.MeshStandardMaterial({
    map: foliageTexture(random), vertexColors: true, side: THREE.DoubleSide, roughness: 1,
    alphaTest: 0.33, alphaToCoverage: true,
  });
  // Back faces of thin leaves are lit by the same canopy light as the front faces.
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>',
      '#include <normal_fragment_begin>\n#ifdef DOUBLE_SIDED\n  normal *= faceDirection;\n#endif');
  };
  return new THREE.Mesh(geometry, material);
}

function trunks(trees: Tree[]) {
  const tall = trees.filter(({ tile }) => tile < 6);
  const mesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.36, 0.65, 1, 5),
    new THREE.MeshStandardMaterial({ roughness: 1 }), tall.length);
  const color = new THREE.Color();
  const matrix = new THREE.Matrix4(), q = new THREE.Quaternion();
  const axis = new THREE.Vector3(0, 1, 0), position = new THREE.Vector3(), scale = new THREE.Vector3();
  tall.forEach(({ at, height, yaw, tile }, i) => {
    const length = height * (tile < 2 ? 0.32 : 0.48);
    // The root stays below both the mesh and the brown lower stem on the cards.
    position.copy(at).addScaledVector(axis, length / 2);
    scale.set(height * 0.028, length, height * 0.028);
    matrix.compose(position, q.setFromAxisAngle(axis, yaw), scale);
    mesh.setMatrixAt(i, matrix);
    mesh.setColorAt(i, color.set(tile === 5 ? 0x77715e : 0x51493b));
  });
  return mesh;
}

export function dressLandscape(venue: THREE.Group, arena: Arena, random: Random) {
  const { mesh, heightAt } = groundSurface(arena);
  const trees = forestLayout(arena, heightAt, random);
  venue.add(mesh, accessLanes(arena, heightAt), trunks(trees), foliage(trees, random));
}
