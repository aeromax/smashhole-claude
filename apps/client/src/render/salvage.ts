import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { MapDef } from '@smashhole/shared';
import { eulerQuat } from '../sim/layout.ts';

type Point = [number, number, number];
type Block = MapDef['blocks'][number];

const axle = 1.36;
const tireRadius = .374;
const axleHeight = -.241;

function randomSource(seed: number) {
  return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
}

function weatheredPaint() {
  const size = 256, rand = randomSource(692);
  const data = new Uint8Array(size * size * 4);
  const noiseGrid = new Float32Array(32 * 32).map(rand);
  const noise = (x: number, y: number, scale: number) => {
    const gx = x * scale / size, gy = y * scale / size;
    const ix = Math.floor(gx), iy = Math.floor(gy);
    const h = gx - ix, v = gy - iy;
    const u = h * h * (3 - 2 * h), w = v * v * (3 - 2 * v);
    const grid = (a: number, b: number) => noiseGrid[(a & 31) + (b & 31) * 32]!;
    return THREE.MathUtils.lerp(
      THREE.MathUtils.lerp(grid(ix, iy), grid(ix + 1, iy), u),
      THREE.MathUtils.lerp(grid(ix, iy + 1), grid(ix + 1, iy + 1), u),
      w,
    );
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const granule = rand();
      const coarse = noise(x, y, 8), medium = noise(x + 12, y + 90, 21);
      const patina = coarse * .73 + medium * .24 + granule * .11;
      const amount = THREE.MathUtils.smoothstep(patina, .59, .71);
      const scratch = Math.sin((x + y * .21) * .69 + medium * .9) > .982 ? .1 : 0;
      const i = (x + y * size) * 4;
      const tone = granule * 31 + medium * 24 + scratch * 90;
      data[i] = 98 + tone * 2.08;
      data[i + 1] = 43 + tone * .84;
      data[i + 2] = 23 + tone * .5;
      data[i + 3] = Math.round(255 * Math.min(1, amount + scratch));
    }
  }
  const map = new THREE.DataTexture(data, size, size);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.generateMipmaps = true;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.magFilter = THREE.LinearFilter;
  map.anisotropy = 8;
  map.needsUpdate = true;
  const paint = new THREE.MeshStandardMaterial({ map, bumpMap: map, bumpScale: .016, roughness: .84, metalness: .11 });
  paint.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <map_fragment>', '')
      .replace('#include <color_fragment>', `
        #include <color_fragment>
        vec4 oxidation = texture2D(map, vMapUv);
        diffuseColor.rgb = mix(diffuseColor.rgb * (.79 + oxidation.r * .29), oxidation.rgb, oxidation.a);
      `);
  };
  return paint;
}

class Panels {
  private readonly coordinates: number[] = [];
  private readonly uvs: number[] = [];

  quad(a: Point, b: Point, c: Point, d: Point) {
    const horizontal = Math.abs(a[0] - c[0]) > .015;
    for (const p of [a, b, d, d, b, c]) {
      this.coordinates.push(...p);
      this.uvs.push((horizontal ? p[0] : p[2]) * .56, p[2] * .37 + p[1] * 1.1);
    }
  }

  geometry() {
    const shape = new THREE.BufferGeometry();
    shape.setAttribute('position', new THREE.Float32BufferAttribute(this.coordinates, 3));
    shape.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
    shape.computeVertexNormals();
    return shape;
  }
}

function buildCar(variant: number) {
  const skin = new Panels();
  const detail: THREE.BufferGeometry[] = [];
  const color = new THREE.Color();
  const add = (geometry: THREE.BufferGeometry, tint: number) => {
    const part = geometry.index ? geometry.toNonIndexed() : geometry;
    if (part !== geometry) geometry.dispose();
    color.setHex(tint);
    const colors = new Float32Array(part.getAttribute('position').count * 3);
    for (let offset = 0; offset < colors.length; offset += 3) color.toArray(colors, offset);
    part.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    detail.push(part);
  };
  const box = (width: number, height: number, depth: number, x: number, y: number, z: number, tint: number, yaw = 0, roll = 0) =>
    add(new THREE.BoxGeometry(width, height, depth).rotateY(yaw).rotateZ(roll).translate(x, y, z), tint);
  const lines = (from: Point, to: Point, thickness: number, tint: number) => {
    const a = new THREE.Vector3(...from), b = new THREE.Vector3(...to), direction = b.clone().sub(a);
    const center = a.lerp(b, .5);
    add(new THREE.BoxGeometry(thickness, direction.length(), thickness)
      .applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize()))
      .translate(center.x, center.y, center.z), tint);
  };
  const scuff = (x: number, z: number) => Math.sin(x * 5.3 + z * 4.6 + variant * 2.3) * .027
    + Math.sin(x * 11.5 - z * 8.4 + variant) * .015;

  const cuts = [-2.13, -2.04, -1.96, -.72, -.4, 0, .42, .72, 1.96, 2.05, 2.13];
  for (const wheel of [-axle, axle]) {
    for (let i = -5; i <= 5; i++) cuts.push(wheel + i * .094);
  }
  cuts.sort((a, b) => a - b);
  const crossSections: Point[][] = [];
  for (const x of cuts) {
    const width = .98 - Math.max(0, Math.abs(x) - 1.83) * .45;
    const shoulder = .136 + Math.sin(x * .73 + variant * .6) * .024;
    const sag = Math.max(0, Math.abs(x) - 1.82) * .28;
    const distanceToAxle = Math.abs(Math.abs(x) - axle);
    const arch = distanceToAxle < .47 ? axleHeight + Math.sqrt(.47 ** 2 - distanceToAxle ** 2) * .84 : -.478;
    const sill = Math.max(-.478 + sag * .28, Math.min(shoulder - .035, arch));
    crossSections.push([
      [x, sill, -width * .965], [x, sill + (shoulder - sill) * .59, -width],
      [x, shoulder + scuff(x, -width) - sag, -width * .93],
      [x, shoulder + .065 + scuff(x, -.41) - sag, -.54],
      [x, shoulder + .066 + scuff(x, .4) - sag, .51],
      [x, shoulder + scuff(x, width) - sag, width * .93],
      [x, sill + (shoulder - sill) * .59, width], [x, sill, width * .965],
    ]);
  }
  for (let i = 1; i < crossSections.length; i++) {
    const previous = crossSections[i - 1]!, current = crossSections[i]!;
    for (let j = 1; j < current.length; j++) skin.quad(previous[j - 1]!, previous[j]!, current[j]!, current[j - 1]!);
  }
  for (const side of [-1, 1]) {
    const rim = crossSections[side < 0 ? 0 : crossSections.length - 1]!;
    const rear = side < 0 ? [...rim].reverse() : rim;
    skin.quad(rear[0]!, rear[2]!, rear[5]!, rear[7]!);
    skin.quad(rear[2]!, rear[3]!, rear[4]!, rear[5]!);
  }

  // The pinched cabin sits just inside the stack envelope. Irregular rakes and slopes vary the silhouette.
  const rear = variant === 1 ? -1.42 : -1.24;
  const windshield = variant === 2 ? 1.02 : 1.22;
  const roofRear = variant === 1 ? -1.19 : -.68;
  const roofFront = variant === 2 ? .51 : .73;
  const roofY = variant === 2 ? .475 : .61;
  const glassLeft = new Panels(), glassRight = new Panels();
  const cabinFoot = (x: number, side: number): Point => [x, .155 + scuff(x, side * .55), side * .69];
  const roofEdge = (x: number, side: number): Point => [x, Math.min(.613, roofY + scuff(x, side) + side * .023), side * .55];
  const lowerRearLeft = cabinFoot(rear, -1), lowerRearRight = cabinFoot(rear, 1);
  const lowerFrontLeft = cabinFoot(windshield, -1), lowerFrontRight = cabinFoot(windshield, 1);
  const upperRearLeft = roofEdge(roofRear, -1), upperRearRight = roofEdge(roofRear, 1);
  const upperFrontLeft = roofEdge(roofFront, -1), upperFrontRight = roofEdge(roofFront, 1);
  const crushedLeft: Point = [-.09, roofY - .074 + variant * .015, -.559];
  const crushedRight: Point = [.04, roofY - .084, .54];
  const beltLeft = cabinFoot(-.09, -1), beltRight = cabinFoot(.04, 1);
  glassLeft.quad(lowerRearLeft, upperRearLeft, crushedLeft, beltLeft);
  glassLeft.quad(beltLeft, crushedLeft, upperFrontLeft, lowerFrontLeft);
  glassLeft.quad(lowerRearRight, upperRearRight, upperRearLeft, lowerRearLeft);
  glassRight.quad(lowerFrontRight, upperFrontRight, crushedRight, beltRight);
  glassRight.quad(beltRight, crushedRight, upperRearRight, lowerRearRight);
  glassRight.quad(lowerFrontLeft, upperFrontLeft, upperFrontRight, lowerFrontRight);
  add(glassLeft.geometry(), variant === 1 ? 0x323c3a : 0x232a29);
  add(glassRight.geometry(), variant === 2 ? 0x283331 : 0x3c4846);
  skin.quad(upperRearLeft, upperRearRight, crushedRight, crushedLeft);
  skin.quad(crushedLeft, crushedRight, upperFrontRight, upperFrontLeft);
  for (const side of [-1, 1]) {
    const a = cabinFoot(rear, side), b = roofEdge(roofRear, side);
    const c = cabinFoot(windshield, side), d = roofEdge(roofFront, side);
    lines(a, b, .065, 0x514741);
    lines(c, d, .075, 0x55514a);
    const crushed = side < 0 ? crushedLeft : crushedRight;
    lines(b, crushed, .055, 0x4c453d);
    lines(crushed, d, .058, 0x514b41);
    lines(cabinFoot(-.18, side), [crushed[0] - .098, crushed[1] + .012, crushed[2]], .065, 0x45443c);
    lines([rear, .152, side * .701], [windshield, .137, side * .701], .026, 0x7e7669);
    for (const x of [-.62, .46]) {
      box(.17, .036, .031, x, .035 + scuff(x, side), side * .956, 0x8f8270);
      lines([x + .17, .115, side * .918], [x + .14, -.45, side * .962], .012, 0x463937);
    }
    for (const x of [-axle, axle]) {
      const missing = variant === 1 && x * side > 0 || variant === 2 && x < 0 && side > 0;
      const well = new THREE.CylinderGeometry(.406, .406, .074, 16).rotateX(Math.PI / 2).translate(x, axleHeight, side * .832);
      add(well, 0x242321);
      if (!missing) {
        const tire = new THREE.TorusGeometry(tireRadius - .082, .082, 5, 15)
          .scale(1, .958, 1.21).translate(x, axleHeight, side * .909);
        add(tire, variant === 2 ? 0x393632 : 0x343230);
        const lip = new THREE.TorusGeometry(.221, .025, 4, 12).translate(x, axleHeight, side * .978);
        add(lip, variant === 0 ? 0x777065 : 0x665847);
      }
      const drumRadius = missing ? .194 : .219;
      const drum = new THREE.CylinderGeometry(drumRadius, drumRadius * .95, .063, 12)
        .rotateX(Math.PI / 2).translate(x, axleHeight, side * (missing ? .891 : .942));
      add(drum, missing ? 0x583724 : 0x504842);
      for (let hole = 0; hole < 5; hole++) {
        const angle = hole * Math.PI * .4 + variant, r = drumRadius * .61;
        const bolt = new THREE.CylinderGeometry(.026, .026, .017, 5)
          .rotateX(Math.PI / 2).translate(x + Math.cos(angle) * r, axleHeight + Math.sin(angle) * r, side * (missing ? .925 : .978));
        add(bolt, hole % 2 ? 0x322b26 : 0x807363);
      }
      add(new THREE.CylinderGeometry(.077, .086, .048, 8).rotateX(Math.PI / 2)
        .translate(x, axleHeight, side * (missing ? .913 : .971)), missing ? 0x84533b : 0x83786b);
    }
  }

  box(4.18, .22, 1.53, 0, -.48, 0, 0x322d27);
  for (const end of [-1, 1]) {
    const front = end > 0;
    box(.073, .156, 1.65, end * 2.128, -.257, .02, 0x777066, end * .038);
    box(.059, .09, 1.47, end * 2.138, -.259, .015, 0x3c3832, end * .038);
    box(.059, .191, .82, end * 2.128, -.061, -.008, 0x342e29);
    for (const side of [-1, 1]) {
      box(.067, .154, .396, end * 2.112, -.044 + side * .015, side * .659, 0x463c32, side * .16);
      box(.034, .092, .308, end * (2.14 + (variant === 2 && side > 0 ? -.02 : .012)), -.037 + side * .015, side * .662,
        front ? (variant === 2 && side < 0 ? 0x534b38 : 0xb3aa87) : (variant === 1 && side < 0 ? 0x56382c : 0x8e392a), side * .16);
    }
    if (front) {
      for (let i = 0; i < 4; i++) box(.03, .015, .77, 2.166, -.13 + i * .042, 0, 0x786c5a);
    } else {
      box(.029, .103, .33, -2.17, -.087, 0, 0x9b9279);
      box(.035, .016, .218, -2.181, -.086, 0, 0x5e5546);
    }
  }

  const merged = mergeGeometries(detail);
  for (const part of detail) part.dispose();
  return { shell: skin.geometry(), details: merged };
}

/** Keep each pressed car registered to its collision block. The server owns the stack. */
export function addScrapCars(group: THREE.Group, blocks: MapDef['blocks']): void {
  const cars = blocks.filter(block => block.visible && block.half[0] === 2.2);
  if (!cars.length) return;
  const paint = weatheredPaint();
  const fittings = new THREE.MeshStandardMaterial({ vertexColors: true, color: 0xffffff, roughness: .8, metalness: .1 });
  // Panels are open over the tire arches and end stamping, with visible steel edges on both sides.
  paint.side = THREE.DoubleSide;
  fittings.side = THREE.DoubleSide;
  const variants = [0, 1, 2].map(() => [] as Block[]);
  cars.forEach((car, i) => variants[(i + Math.abs(Math.round(car.center[0] * 17 + car.center[2] * 29))) % 3]!.push(car));
  const matrix = new THREE.Matrix4(), translation = new THREE.Vector3(), rotation = new THREE.Quaternion();
  const dimensions = new THREE.Vector3(1, 1, 1), tint = new THREE.Color();
  for (const [variant, cars] of variants.entries()) {
    if (!cars.length) continue;
    const art = buildCar(variant);
    const shell = new THREE.InstancedMesh(art.shell, paint, cars.length);
    const details = new THREE.InstancedMesh(art.details, fittings, cars.length);
    shell.name = 'Pressed and weathered car shells';
    details.name = 'Scrap car wheels, windows and fittings';
    for (const [i, car] of cars.entries()) {
      const position = car.center;
      rotation.copy(eulerQuat(car.rot));
      if ((Math.round(position[0]) + Math.round(position[1] * 5)) % 2) {
        rotation.multiply(new THREE.Quaternion(0, 1, 0, 0));
      }
      matrix.compose(translation.set(...position), rotation, dimensions);
      shell.setMatrixAt(i, matrix);
      details.setMatrixAt(i, matrix);
      shell.setColorAt(i, tint.set(car.color).multiplyScalar(1.34));
    }
    shell.castShadow = shell.receiveShadow = true;
    details.receiveShadow = true;
    group.add(shell, details);
  }
}
