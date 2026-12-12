import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { MapDef } from '@smashhole/shared';
import { boxUVs, type Surfaces } from './surfaces.ts';

type Point = readonly [number, number, number];
type Batch = THREE.BufferGeometry[];
const UP = new THREE.Vector3(0, 1, 0);
const iron = 0x4b5151;
const dark = 0x272d2c;
const zinc = 0x8e9691;
const fadedRed = 0x84513b;
const ochre = 0x997345;
const concrete = 0x9a9284;
const sides = [[0, 1], [1, 0], [0, -1], [-1, 0]] as const;

const quarryBenches = [
  [1, -0.11], [9, 0], [25, 1.5], [34, 4.3], [43, 19], [51, 33], [60, 38], [70, 38],
  [81, 54], [92, 63], [107, 64], [121, 76], [137, 81], [163, 72], [191, 53], [238, 35],
] as const;
const yardBerms = [
  [1, -0.11], [15, 0], [28, 1], [40, 2], [50, 6], [59, 12], [68, 15], [84, 17],
  [103, 24], [123, 33], [147, 38], [179, 29], [215, 20],
] as const;

function noise(x: number, z: number) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const hash = (a: number, b: number) => {
    const seed = Math.imul(a, 0x45d9f3b) ^ Math.imul(b, 0x27d4eb2d);
    return ((Math.imul(seed ^ (seed >>> 16), 0x45d9f3b) >>> 0) / 4294967295);
  };
  const u = THREE.MathUtils.smoothstep(x - ix, 0, 1);
  const v = THREE.MathUtils.smoothstep(z - iz, 0, 1);
  return THREE.MathUtils.lerp(THREE.MathUtils.lerp(hash(ix, iz), hash(ix + 1, iz), u),
    THREE.MathUtils.lerp(hash(ix, iz + 1), hash(ix + 1, iz + 1), u), v);
}

function ridge(group: THREE.Group, boundary: number, quarry: boolean, surfaces: Surfaces) {
  const shelves = quarry ? quarryBenches : yardBerms;
  const span = 76;
  const perimeter = span * 4;
  const positions: number[] = [];
  const colors: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  const shade = new THREE.Color();
  const lighter = new THREE.Color(quarry ? 0xd4c0a8 : 0xb7aa8c);
  const darkSeam = new THREE.Color(quarry ? 0x8c817b : 0x776d59);
  // Four joined strips carry the same benches around the corners, with their edges weathered in world space.
  shelves.forEach(([offset, height], row) => {
    for (let i = 0; i <= perimeter; i++) {
      const side = Math.floor((i % perimeter) / span);
      const t = (i % span) / span;
      const width = boundary + offset;
      const lateral = (t * 2 - 1) * width;
      const [sideX, sideZ] = sides[side]!;
      const baseX = sideX * width + sideZ * lateral;
      const baseZ = sideZ * width - sideX * lateral;
      const main = noise(baseX * 0.0079 + 17, baseZ * 0.0087 - 6);
      const erosion = noise(baseX * 0.04 - 3, baseZ * 0.037 + 13);
      const weathering = noise(baseX * 0.121, baseZ * 0.137);
      const rise = THREE.MathUtils.smoothstep(offset, 26, 132);
      const margin = erosion * 8 * rise;
      const x = baseX + Math.sign(baseX) * margin;
      const z = baseZ + Math.sign(baseZ) * margin;
      const fold = 1 - Math.abs(noise(baseX * 0.024 + 8, baseZ * 0.021 + 15) * 2 - 1);
      const fault = quarry ? THREE.MathUtils.smoothstep(offset, 36, 110) * fold ** 4 * 16 : 0;
      const y = height * (0.73 + main * 0.65) + rise * (14 * (erosion - 0.38) + 7 * (weathering - 0.5)) + fault;
      positions.push(x, y, z);
      uv.push(i / perimeter * (boundary * 8 / 13), (y + offset * 0.52) / 11.5);
      const seam = quarry ? (row % 4 === 1 ? 0.18 : 0) : 0.09;
      shade.copy(lighter).lerp(darkSeam, Math.min(0.83, erosion * 0.6 + seam)).multiplyScalar(0.82 + 0.25 * weathering);
      colors.push(shade.r, shade.g, shade.b);
      if (row === 0 || i === 0) continue;
      const a = row * (perimeter + 1) + i - 1;
      const b = a - perimeter - 1;
      if ((i + row) % 2 === 0) index.push(a, a + 1, b, b, a + 1, b + 1);
      else index.push(a, b + 1, b, a, a + 1, b + 1);
    }
  });
  const geometry = new THREE.BufferGeometry().setIndex(index);
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geometry.computeVertexNormals();
  const material = surfaces.material('rock_wall_15', 1, 1, 0xffffff, 0.83);
  material.vertexColors = true;
  material.flatShading = true;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = quarry ? 'Weathered quarry benches' : 'Junkyard spoil ridges';
  group.add(mesh);
}

function batchMesh(group: THREE.Group, batch: Batch, mat: THREE.MeshStandardMaterial, name: string) {
  const merged = mergeGeometries(batch);
  if (merged) {
    const mesh = new THREE.Mesh(merged, mat);
    mesh.name = name;
    group.add(mesh);
  }
  for (const geo of batch) geo.dispose();
}

/** Build the parts of one facility in local metres and transfer them straight into the world batches. */
function fabrication(steel: Batch, stone: Batch, at: Point, yaw: number) {
  const frame = new THREE.Matrix4().makeRotationY(yaw).setPosition(...at);
  function add(geo: THREE.BufferGeometry, finish: number, pieces: Batch = steel) {
    const color = new THREE.Color(finish);
    const count = geo.getAttribute('position').count;
    const paint = new THREE.Float32BufferAttribute(count * 3, 3);
    for (let i = 0; i < count; i++) paint.setXYZ(i, color.r, color.g, color.b);
    geo.setAttribute('color', paint);
    pieces.push(geo.applyMatrix4(frame));
  }
  return {
    box(at: Point, size: Point, finish: number, roofSlope = 0) {
      add(new THREE.BoxGeometry(...size).rotateZ(roofSlope).translate(...at), finish);
    },
    footing(at: Point, size: Point, finish = concrete) {
      add(boxUVs(new THREE.BoxGeometry(...size), 4).translate(...at), finish, stone);
    },
    barrel(at: Point, height: number, top: number, bottom: number, finish: number, sections = 12) {
      add(new THREE.CylinderGeometry(top, bottom, height, sections).translate(...at), finish);
    },
    beam(from: Point, to: Point, width: number, finish: number, depth = width) {
      const a = new THREE.Vector3(...from), b = new THREE.Vector3(...to);
      const direction = b.clone().sub(a);
      const geo = new THREE.BoxGeometry(width, direction.length(), depth);
      geo.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(UP, direction.normalize()));
      add(geo.translate(...a.lerp(b, 0.5).toArray()), finish);
    },
    cable(points: Point[], radius: number) {
      const path = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p)));
      add(new THREE.TubeGeometry(path, 8, radius, 4, false), dark);
    },
  };
}

type Fabrication = ReturnType<typeof fabrication>;

function silo(f: Fabrication, x: number, z: number, height: number, radius: number, finish: number) {
  f.footing([x, 1.3, z], [radius * 2.55, 2.6, radius * 2.55]);
  for (const ux of [-1, 1]) for (const uz of [-1, 1]) {
    f.beam([x + ux * radius * 0.66, 2.1, z + uz * radius * 0.66],
      [x + ux * radius * 0.55, height * 0.34, z + uz * radius * 0.55], 0.66, iron);
  }
  f.barrel([x, height * 0.27, z], height * 0.24, radius, radius * 0.27, finish);
  f.barrel([x, height * 0.66, z], height * 0.57, radius, radius, finish);
  f.barrel([x, height * 0.96, z], height * 0.08, radius * 0.56, radius * 1.04, zinc);
  for (const level of [0.39, 0.64, 0.88]) f.barrel([x, height * level, z], 0.55, radius * 1.025, radius * 1.025, iron);
  const ladderX = x - radius * 0.62;
  f.beam([ladderX - 0.55, height * 0.39, z + radius * 0.83], [ladderX - 0.55, height * 0.94, z + radius * 0.83], 0.14, dark);
  f.beam([ladderX + 0.55, height * 0.39, z + radius * 0.83], [ladderX + 0.55, height * 0.94, z + radius * 0.83], 0.14, dark);
  for (let y = height * 0.4; y < height * 0.93; y += 1.55) f.box([ladderX, y, z + radius * 0.83], [1.1, 0.13, 0.15], dark);
}

function stack(f: Fabrication, x: number, z: number, height: number, r: number) {
  f.barrel([x, height * 0.5, z], height, r * 0.65, r, 0x9d8b78);
  f.barrel([x, height - 0.45, z], 1.1, r * 0.77, r * 0.79, dark);
  for (const t of [0.65, 0.81]) f.barrel([x, height * t, z], 3.9, r * (1.03 - t * 0.34), r * (1.05 - t * 0.34), fadedRed);
}

function conveyor(f: Fabrication, x0: number, x1: number, y0: number, y1: number, z: number) {
  const cross = 2.2, ledge = 3.25, segments = 9;
  const xAt = (i: number) => THREE.MathUtils.lerp(x0, x1, i / segments);
  const yAt = (i: number) => THREE.MathUtils.lerp(y0, y1, i / segments);
  f.beam([x0, y0 - 0.15, z], [x1, y1 - 0.15, z], 0.5, dark, cross * 1.9);
  f.beam([x0, y0 + ledge, z], [x1, y1 + ledge, z], 0.42, zinc, cross * 2.2);
  for (const side of [-1, 1]) {
    const offset = z + cross * side;
    f.beam([x0, y0, offset], [x1, y1, offset], 0.55, iron);
    for (let i = 0; i < segments; i++) {
      f.beam([xAt(i), yAt(i), offset], [xAt(i), yAt(i) + ledge, offset], 0.29, iron);
      f.beam([xAt(i), yAt(i) + (i % 2 === 0 ? 0 : ledge), offset],
        [xAt(i + 1), yAt(i + 1) + (i % 2 === 0 ? ledge : 0), offset], 0.28, iron);
    }
    for (const i of [2, 6]) f.beam([xAt(i), 0, offset + side * 1.35], [xAt(i), yAt(i), offset], 0.54, dark);
  }
}

function crusher(f: Fabrication, quarry: boolean) {
  const deck = quarry ? 47 : 20;
  f.footing([0, 1.6, 0], [27, 3.2, 24]);
  for (const x of [-10.5, 10.5]) for (const z of [-8, 8]) f.beam([x, 2, z], [x * 0.96, deck, z * 0.93], 0.95, iron);
  for (const z of [-8, 8]) for (let y = 4; y + 7 < deck; y += 8) {
    f.beam([-10.5, y, z], [10.5, y + 7.7, z], 0.5, iron);
    f.beam([10.5, y, z], [-10.5, y + 7.7, z], 0.5, iron);
  }
  f.box([0, deck - 1.45, 0], [27, 2.9, 22.5], dark);
  f.box([0, deck + 6.15, 0], [25.4, 13.2, 20], 0x817e70);
  f.box([-6.7, deck + 13.12, 0], [14.4, 0.65, 22], zinc, 0.14);
  f.box([6.7, deck + 13.12, 0], [14.4, 0.65, 22], zinc, -0.14);
  for (const z of [-10.04, 10.04]) {
    f.box([0, deck + 8, z], [20, 2.75, 0.36], dark);
    for (let x = -12; x <= 12; x += 3) f.box([x, deck + 6, z], [0.35, 11.5, 0.43], zinc);
  }
  f.barrel([6, deck + 16.4, 0], 5.2, 5.7, 3.55, iron, 6);
  f.barrel([6, deck + 19.2, 0], 0.9, 5.85, 5.85, zinc, 6);
  silo(f, -66, -2, deck * 0.69 + 5.5, 6.2, ochre);
  silo(f, -83, -4, deck * 0.69 + 2.8, 6.4, 0x88877b);
  conveyor(f, -65, -11, deck * 0.69 + 6, deck + 5, -1);
  stack(f, 24, -6, deck * 1.53 + 4, 2.4);
  stack(f, 33, -9, deck * 1.34 + 1, 1.8);
  f.footing([27, 4.5, -1], [31, 9, 19]);
  f.box([27, 9.45, -1], [32, 1.2, 19.8], dark);
}

function salvageCrane(f: Fabrication) {
  const deck = 38;
  f.footing([0, 2.8, 0], [14, 5.6, 13.5]);
  for (const x of [-3.4, 3.4]) for (const z of [-3.4, 3.4]) {
    f.beam([x, 4, z], [x * 0.83, deck, z * 0.83], 0.85, fadedRed);
  }
  for (let y = 5; y < deck - 4; y += 4.6) for (const z of [-3.17, 3.17]) {
    f.beam([-3.15, y, z], [3.15, y + 4.6, z], 0.40, fadedRed);
    f.beam([3.15, y, z], [-3.15, y + 4.6, z], 0.32, iron);
    f.beam([z, y, 3.15], [z, y + 4.6, -3.15], 0.35, fadedRed);
  }
  f.barrel([0, deck + 0.8, 0], 1.8, 4.2, 4.3, dark);
  f.box([0, deck + 2.4, 0], [10.6, 2.1, 7.3], fadedRed);
  f.box([2.5, deck + 4.25, 3.9], [4.7, 3.6, 3.7], ochre);
  f.box([3.1, deck + 4.6, 5.79], [2.95, 1.75, 0.2], dark);
  f.box([-14.1, deck + 3.85, 0], [8.2, 4.2, 5.5], concrete);
  f.beam([-16.5, deck + 2.5, 0], [0, deck + 2.5, 0], 1.65, iron, 4.2);
  const boom = 55.5;
  const rise = 8;
  for (const z of [-1.7, 1.7]) {
    f.beam([0, deck + 2.75, z], [boom, deck + rise, z * 0.55], 0.52, fadedRed);
    f.beam([0, deck + 7.5, z], [boom, deck + rise + 0.85, z * 0.55], 0.64, ochre);
    for (let i = 0; i < 9; i++) {
      const a = i / 9, b = (i + 1) / 9;
      f.beam([boom * a, deck + 7.5 + a * (rise - 6.65), z * (1 - 0.45 * a)],
        [boom * b, deck + 2.75 + b * (rise - 2.75), z * (1 - 0.45 * b)], 0.36, fadedRed);
    }
  }
  f.beam([-1, deck + 4, 0], [-3.7, deck + 17, 0], 0.76, fadedRed);
  f.beam([-3.7, deck + 17, 0], [-16.2, deck + 4, 0], 0.32, dark);
  f.beam([-3.7, deck + 17, 0], [boom, deck + rise + 0.85, 0], 0.3, dark);
  f.beam([boom - 2.4, deck + rise + 0.5, 0], [boom - 2.4, 19.9, 0], 0.32, dark);
  f.barrel([boom - 2.4, 19.4, 0], 1.15, 1.12, 1.68, fadedRed, 8);
}

function powerLine(f: Fabrication, quarry: boolean) {
  const height = quarry ? 66 : 46;
  const poles = [-117, -44, 39, 123];
  for (const x of poles) {
    for (const dx of [-1, 1]) for (const z of [-1, 1]) {
      f.beam([x + dx * 5.15, 0, z * 5.15], [x + dx * 0.77, height, z * 0.77], 0.6, dark);
    }
    for (let y = 3.1; y < height - 4.8; y += 5.5) {
      const a = 5.15 - 4.38 * y / height;
      const b = 5.15 - 4.38 * (y + 5.5) / height;
      for (const z of [-1, 1]) {
        f.beam([x - a, y, z * a], [x + b, y + 5.5, z * b], 0.29, iron);
        f.beam([x + a, y, z * a], [x - b, y + 5.5, z * b], 0.29, iron);
      }
    }
    for (const [drop, width] of [[2.5, 7.5], [10.5, 10.5], [18.5, 9.1]] as const) {
      const y = height - drop;
      for (const z of [-1, 1]) {
        f.beam([x, y, 0], [x, y, z * width], 0.53, iron);
        f.beam([x, y - 3, 0], [x, y, z * width], 0.4, iron);
        f.barrel([x, y - 1.05, z * width * 0.93], 2.1, 0.4, 0.46, zinc, 6);
      }
    }
  }
  for (let i = 1; i < poles.length; i++) {
    const a = poles[i - 1]!;
    const b = poles[i]!;
    for (const [drop, width] of [[2.5, 7.5], [10.5, 10.5], [18.5, 9.1]] as const) {
      const y = height - drop - 2.1;
      for (const z of [-1, 1]) {
        const depth = z * width * 0.93;
        f.cable([[a, y, depth], [(a + b) * 0.5, y - 5.7, depth], [b, y, depth]], 0.21);
      }
    }
  }
}

/** Render-only scenery sits beyond the collision walls and shares three draws across the perimeter. */
export function industrialBackdrop(group: THREE.Group, map: MapDef, surfaces: Surfaces) {
  if (map.id !== 'stunt-quarry' && map.id !== 'junkyard') return;
  const quarry = map.id === 'stunt-quarry';
  const boundary = quarry ? 255 : 155;
  const steel: Batch = [];
  const stone: Batch = [];
  ridge(group, boundary, quarry, surfaces);
  const strip = boundary + 23;
  crusher(fabrication(steel, stone, [35, 0, -strip], Math.PI), quarry);
  if (quarry) {
    const loader = fabrication(steel, stone, [strip, 0, 31], -Math.PI / 2);
    silo(loader, -22, 0, 59, 8.5, zinc);
    silo(loader, 5, -1, 54, 7.6, 0xa89574);
    silo(loader, 28, -1, 49, 6.2, fadedRed);
    conveyor(loader, -88, -24, 34, 54, 3);
    stack(loader, 53, -8, 73, 2.8);
    stack(loader, 66, -8, 81, 3.17);
  } else {
    salvageCrane(fabrication(steel, stone, [-58, 0, -strip - 2], Math.PI - 0.13));
    salvageCrane(fabrication(steel, stone, [strip - 2, 0, 38], -Math.PI / 2 - 0.1));
    const smelter = fabrication(steel, stone, [18, 0, strip + 4], 0);
    crusher(smelter, false);
  }
  powerLine(fabrication(steel, stone, [-strip, 0, 0], Math.PI / 2), quarry);
  if (quarry) powerLine(fabrication(steel, stone, [-30, 0, strip], 0), true);
  const plant = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.38, roughness: 0.72 });
  batchMesh(group, steel, plant, 'Industrial steelwork');
  const foundations = surfaces.material('rough_concrete', 1, 1, 0xffffff, 0.72);
  foundations.vertexColors = true;
  batchMesh(group, stone, foundations, 'Industrial concrete');
}
