import * as THREE from 'three';

const TILE = 64;
const TILES_PER_ROW = 4;

const clamp = (n: number) => Math.min(1, Math.max(0, n));
const smooth = (n: number) => n * n * (3 - 2 * n);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function hash(x: number, y: number, seed: number) {
  let h = Math.imul(x + seed, 0x45d9f3b) ^ Math.imul(y - seed, 0x27d4eb2d);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function noise(x: number, y: number, seed: number) {
  const i = Math.floor(x);
  const j = Math.floor(y);
  const u = smooth(x - i);
  const v = smooth(y - j);
  return mix(mix(hash(i, j, seed), hash(i + 1, j, seed), u), mix(hash(i, j + 1, seed), hash(i + 1, j + 1, seed), u), v);
}

function turbulence(x: number, y: number, s: number) {
  return 0.56 * noise(x * 3, y * 3, s) +
    0.25 * noise(x * 7, y * 7, s + 38) +
    0.12 * noise(x * 15, y * 15, s + 107) +
    0.07 * noise(x * 34, y * 34, s + 455);
}

function density(x: number, y: number, seed: number) {
  const curlX = x + 0.34 * (noise(x * 2.7, y * 2.7, seed + 28) - 0.5);
  const curlY = y + 0.34 * (noise(x * 2.7, y * 2.7, seed + 71) - 0.5);
  const lobes = turbulence(curlX, curlY, seed);
  const radius = Math.hypot(x, y);
  return smooth(clamp((1.02 + (lobes - 0.65) * 1.35 - radius) * 1.55)) * smooth(clamp((1 - radius) * 4.8));
}

function texture(data: Uint8Array, side: number, colorSpace: string = THREE.NoColorSpace) {
  const result = new THREE.DataTexture(data, side, side, THREE.RGBAFormat);
  result.colorSpace = colorSpace;
  result.magFilter = THREE.LinearFilter;
  result.minFilter = THREE.LinearMipmapLinearFilter;
  result.generateMipmaps = true;
  result.needsUpdate = true;
  return result;
}

/** Each cell contains a different cloud with a density mask and a baked light-facing edge. */
export function particleAtlas() {
  const side = TILE * TILES_PER_ROW;
  const data = new Uint8Array(side * side * 4);
  for (let tile = 0; tile < TILES_PER_ROW ** 2; tile++) {
    const seed = 399 + tile * 173;
    const ox = (tile % TILES_PER_ROW) * TILE;
    const oy = Math.floor(tile / TILES_PER_ROW) * TILE;
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
      const u = (x / (TILE - 1)) * 2 - 1;
      const v = (y / (TILE - 1)) * 2 - 1;
      const a = density(u, v, seed);
      const rim = (a - density(u - 0.045, v + 0.1, seed)) * 1.8;
      const shade = clamp(0.6 + rim + v * 0.16 + (turbulence(u, v, seed + 136) - 0.5) * 0.3);
      const index = ((oy + y) * side + ox + x) * 4;
      data[index] = Math.round(255 * shade);
      data[index + 1] = Math.round(255 * turbulence(u, v, seed + 372));
      data[index + 2] = 255;
      data[index + 3] = Math.round(255 * a);
    }
  }
  return texture(data, side);
}

/** Soot with directional splatter and breaks through to the underlying ground. */
export function scorchTexture() {
  const side = 128;
  const data = new Uint8Array(side * side * 4);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const u = x / (side - 1) * 2 - 1;
    const v = y / (side - 1) * 2 - 1;
    const r = Math.hypot(u + 0.16 * v, v * 1.09);
    const a = Math.atan2(v, u);
    const flecks = turbulence(u * 1.3, v * 1.3, 642);
    const striations = noise(Math.cos(a) * 17, Math.sin(a) * 17, 269);
    const core = smooth(clamp((0.78 - r + (flecks - 0.55) * 0.5) * 1.1));
    const streak = smooth(clamp((1.04 - r) * 1.4)) * Math.pow(striations, 3.1) * (0.4 + flecks);
    const index = (y * side + x) * 4;
    const ash = noise(u * 46, v * 46, 832);
    data[index] = 23 + 19 * ash;
    data[index + 1] = 19 + 15 * ash;
    data[index + 2] = 17 + 13 * ash;
    data[index + 3] = 255 * clamp((core * (0.63 + flecks * 0.55) + streak * 0.66) * smooth(clamp((1 - r) * 8)));
  }
  return texture(data, side, THREE.SRGBColorSpace);
}
