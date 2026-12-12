import * as THREE from 'three';
import type { MapDef } from '@smashhole/shared';
import { arenaBoxes } from '../sim/layout.ts';
import { flagTexture, signPanels, wireTexture, type Sign } from './venueGraphics.ts';
import { dressLandscape } from './venueLandscape.ts';

type Random = () => number;
type Paint = THREE.ColorRepresentation;
const up = new THREE.Vector3(0, 1, 0);

function seededRandom(seed: number): Random {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

function pick<T>(options: readonly T[], random: Random) {
  return options[Math.floor(random() * options.length)]!;
}

class Instances {
  private readonly matrices: THREE.Matrix4[] = [];
  private readonly colors: THREE.Color[] = [];

  put(position: THREE.Vector3, size: THREE.Vector3, rotation: THREE.Quaternion, paint: Paint) {
    this.matrices.push(new THREE.Matrix4().compose(position, rotation, size));
    this.colors.push(new THREE.Color(paint));
  }

  mesh(geometry: THREE.BufferGeometry, material: THREE.Material, castShadow = false) {
    const mesh = new THREE.InstancedMesh(geometry, material, this.matrices.length);
    this.matrices.forEach((matrix, i) => {
      mesh.setMatrixAt(i, matrix);
      mesh.setColorAt(i, this.colors[i]!);
    });
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    return mesh;
  }
}

class Frame {
  private readonly sine: number;
  private readonly cosine: number;
  private readonly center: readonly number[];
  readonly yaw: number;

  constructor(center: readonly number[], yaw: number) {
    this.center = center;
    this.yaw = yaw;
    this.sine = Math.sin(yaw);
    this.cosine = Math.cos(yaw);
  }

  point(x: number, y: number, z: number) {
    return new THREE.Vector3(
      this.center[0]! + x * this.cosine + z * this.sine,
      this.center[1]! + y,
      this.center[2]! - x * this.sine + z * this.cosine,
    );
  }

  part(batch: Instances, x: number, y: number, z: number, w: number, h: number, d: number, paint: Paint, pitch = 0, roll = 0) {
    const rotation = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, this.yaw, roll, 'YXZ'));
    batch.put(this.point(x, y, z), new THREE.Vector3(w, h, d), rotation, paint);
  }

  sign(signs: Sign[], art: Sign['art'], x: number, y: number, z: number, width: number, height: number) {
    const p = this.point(x, y, z);
    signs.push({ art, x: p.x, y: p.y, z: p.z, width, height, yaw: this.yaw });
  }
}

function tube(batch: Instances, a: THREE.Vector3, b: THREE.Vector3, diameter: number, paint: Paint) {
  const axis = new THREE.Vector3().subVectors(b, a);
  const center = new THREE.Vector3().lerpVectors(a, b, 0.5);
  const length = axis.length();
  const rotation = new THREE.Quaternion().setFromUnitVectors(up, axis.divideScalar(length));
  batch.put(center, new THREE.Vector3(diameter, length, diameter), rotation, paint);
}

function standard(roughness: number, metalness = 0) {
  return new THREE.MeshStandardMaterial({ roughness, metalness });
}

/** The chase camera can cross the decorative fence above the solid barrier.
 * Cull the near section from the outside so it never hides the player's car. */
function fadeFence(material: THREE.MeshStandardMaterial, arena: Arena) {
  material.onBeforeCompile = shader => {
    shader.uniforms.venueRadii = { value: new THREE.Vector2(arena.radiusX, arena.radiusZ) };
    shader.fragmentShader = 'uniform vec2 venueRadii;\n' + shader.fragmentShader
      .replace('#include <alphatest_fragment>', `
        #include <alphatest_fragment>
        if(length(cameraPosition.xz / venueRadii) > .99 && length(vViewPosition) < 16.) discard;
      `);
  };
  return material;
}

type Arena = NonNullable<MapDef['arena']>;
function catchFence(venue: THREE.Group, map: MapDef, pipes: Instances, steel: Instances, signs: Sign[]) {
  const panels = new Instances();
  const walls = arenaBoxes(map).filter((box) => box.kind === 'wall');
  const { wallHeight, wallThickness } = map.arena!;
  const fenceBottom = wallHeight - 0.09;
  const fenceTop = wallHeight + 2.35;
  const cableTop = fenceTop + 0.58;
  const outer = -wallThickness / 2 - 0.48;
  const wallLabels: Sign['art'][] = ['turn1', 'warning', 'ridge', 'clover', 'marshal', 'caldwell', 'cinder', 'rebar'];
  for (const [i, box] of walls.entries()) {
    const frame = new Frame([box.center[0], 0, box.center[2]], box.yaw);
    const nextBox = walls[(i + 1) % walls.length]!;
    const next = new Frame([nextBox.center[0], 0, nextBox.center[2]], nextBox.yaw);
    const end = box.half[0] - 0.05;
    const nextEnd = nextBox.half[0] - 0.05;
    const post = frame.point(-end, 0, outer);
    const endPost = next.point(-nextEnd, 0, outer);
    const bottom = post.clone().setY(fenceBottom);
    const top = post.clone().setY(fenceTop);
    const lip = top.clone().addScaledVector(frame.point(0, 0, 1).sub(frame.point(0, 0, 0)), 0.45).setY(cableTop);
    const nextLip = endPost.clone().addScaledVector(next.point(0, 0, 1).sub(next.point(0, 0, 0)), 0.45).setY(cableTop);
    const postPaint = i % 4 === 0 ? 0x716b5e : 0x59594e;
    tube(pipes, post.clone().setY(0.15), top, i % 4 === 0 ? 0.14 : 0.09, postPaint);
    tube(pipes, top, lip, 0.08, postPaint);
    tube(pipes, lip, nextLip, 0.022, 0x5c5c52);
    tube(pipes, top, endPost.clone().setY(fenceTop), 0.04, 0x66675b);
    tube(pipes, bottom, endPost.clone().setY(fenceBottom), 0.025, 0x626257);
    if (i % 4 === 0) {
      const foot = frame.point(-end, 0.08, outer - 0.18);
      tube(pipes, top.clone().setY(wallHeight + 1.57), foot, 0.086, postPaint);
      frame.part(steel, -end, 0.10, outer, 0.25, 0.18, 0.28, 0x696454);
    }
    const edge = new THREE.Vector3().subVectors(endPost, post);
    const middle = post.clone().lerp(endPost, 0.5).setY((fenceTop + fenceBottom) / 2);
    panels.put(middle, new THREE.Vector3(edge.length() - 0.06, fenceTop - fenceBottom, 1),
      new THREE.Quaternion().setFromAxisAngle(up, Math.atan2(-edge.z, edge.x)), 0xffffff);
    if (i % 4 === 1 || i % 4 === 2) {
      const label = (i === 33 || i === 34) ? 'turn2' : wallLabels[Math.floor(i / 4) % wallLabels.length]!;
      const width = Math.min(3.28, 2 * end - 0.45);
      frame.part(steel, 0, 0.71, wallThickness / 2 + 0.022, width + 0.06, 0.75, 0.067, 0x51493c);
      frame.sign(signs, label, 0, 0.71, wallThickness / 2 + 0.06, width, 0.69);
    }
  }
  const material = new THREE.MeshStandardMaterial({
    map: wireTexture(), side: THREE.DoubleSide, alphaTest: 0.27, alphaToCoverage: true, roughness: 0.84,
  });
  venue.add(panels.mesh(new THREE.PlaneGeometry(1, 1), fadeFence(material, map.arena!)));
}

const clothing = [
  0x364148, 0x4b655e, 0x466270, 0xa28762, 0xa86a50, 0x58554a, 0xc6bfb1, 0x473e38,
  0x787962, 0x33363a, 0x575f6e, 0x79493e, 0xc7a36e, 0x8d8e80, 0x657989, 0xbfb4a2,
];
const skin = [0xa9714e, 0xbc8c68, 0xd2aa87, 0x885c49, 0x6d4b38, 0xc79d83, 0xdbbca2, 0xa57965];
const trousers = [0x333d43, 0x353732, 0x4d565d, 0x2c3239, 0x726756, 0x4d4940, 0x7a7166];

function grandstands(venue: THREE.Group, map: MapDef, steel: Instances, pipes: Instances, signs: Sign[], random: Random) {
  const bodies = new Instances();
  const heads = new Instances();
  const caps = new Instances();
  const limbs = new Instances();
  const boards = ['ridge', 'caldwell', 'cinder', 'clover'] as const;
  for (const [index, stand] of map.grandstands.entries()) {
    const frame = new Frame(stand.position, stand.yaw);
    const width = stand.length / 5;
    const furthest = -1.1 * (stand.rows - 1);
    const walkway = 0.98;
    const rail = (a: readonly [number, number, number], b: readonly [number, number, number], size = 0.066, paint = 0x827d68) =>
      tube(pipes, frame.point(...a), frame.point(...b), size, paint);

    for (let section = 0; section <= 5; section++) {
      const aisle = stand.length / 2 - section * width;
      const end = section === 0 || section === 5;
      const railX = aisle + (end ? 0 : walkway / 2);
      for (let row = 0; row < stand.rows; row++) {
        const z = -row * 1.1;
        const y = (row + 1) * 0.6;
        frame.part(steel, aisle, y - 0.404, z + 0.60, end ? 0.58 : walkway, 0.21, 0.22, 0x44473e);
        frame.part(steel, aisle, y - 0.199, z + 0.45, end ? 0.58 : walkway, 0.071, 0.25, 0x757267);
        frame.part(steel, aisle, y + 0.017, z + 0.48, end ? 0.58 : walkway, 0.038, 0.12, 0x9b8d69);
        rail([railX, y, z - 0.32], [railX, y + 0.95, z - 0.32], 0.059);
      }
      rail([railX, 1.55, -0.32], [railX, stand.rows * 0.6 + 0.95, furthest - 0.32]);
    }
    const rearY = stand.rows * 0.6;
    const railEnd = stand.length / 2 + 0.07;
    for (const height of [0.54, 1.11]) rail([-railEnd, rearY + height, furthest - 0.54], [railEnd, rearY + height, furthest - 0.54], 0.086);
    for (let x = -railEnd; x <= railEnd + 0.01; x += stand.length / 10) {
      rail([x, rearY, furthest - 0.54], [x, rearY + 1.11, furthest - 0.54], 0.084);
    }

    for (let section = 0; section < 5; section++) {
      const start = -stand.length / 2 + section * width + walkway / 2;
      const bench = width - walkway;
      for (let row = 0; row < stand.rows; row++) {
        const z = -row * 1.1, y = (row + 1) * 0.6;
        frame.part(steel, start + bench / 2, y + 0.055, z + 0.47, bench, 0.11, 0.18, row % 2 ? 0x5a5b50 : 0x68675a);
        frame.part(steel, start + bench / 2, y + 0.40, z - 0.22, bench, 0.1, 0.34, row % 3 === 0 ? 0x5d645b : 0x74766c);
        for (const t of [0.10, 0.5, 0.90]) frame.part(steel, start + bench * t, y + 0.19, z - 0.2, 0.08, 0.38, 0.16, 0x66685e);

        for (let seat = 0.42; seat <= bench - 0.25; seat += 0.63 + random() * 0.15) {
          if (random() < (section === 0 || section === 4 ? 0.27 : 0.14)) continue;
          const x = start + seat + 0.057 * (random() - 0.5);
          const person = new Frame(frame.point(x, y, z - 0.19).toArray(), stand.yaw + (random() - 0.5) * 0.8);
          const shirt = pick(clothing, random);
          const complexion = pick(skin, random);
          const pants = pick(trousers, random);
          const s = 0.79 + random() * 0.33;
          const standing = random() < 0.105;
          const hip = standing ? 0.86 * s : 0.46;
          const leaning = (random() - 0.34) * 0.36;
          person.part(bodies, 0, hip + 0.26 * s, 0.03, 0.41 * s, 0.54 * s, 0.24 * s, shirt, leaning);
          person.part(heads, 0.015, hip + 0.66 * s, 0.045 - leaning / 7, 0.22 * s, 0.26 * s, 0.221 * s, complexion);
          const hat = random() < 0.27;
          person.part(caps, 0.016, hip + 0.735 * s, 0.039 - leaning / 7, 0.232 * s, 0.145 * s, 0.236 * s,
            hat ? pick(clothing, random) : pick([0x4c382c, 0x423a34, 0x332d29, 0x9c805e, 0x706b5c], random));
          if (hat) person.part(steel, 0.016, hip + 0.713 * s, 0.18 - leaning / 7, 0.18 * s, 0.028, 0.19 * s, shirt, 0.08);

          for (const side of [-1, 1]) {
            const leg = side * 0.105 * s;
            const elbow = side * (0.233 + random() * 0.043) * s;
            const kneeY = standing ? hip / 2 : 0.37;
            const kneeZ = standing ? 0.046 : 0.36;
            tube(limbs, person.point(leg, hip, 0.01), person.point(leg, kneeY, kneeZ), 0.157 * s, pants);
            tube(limbs, person.point(leg, kneeY, kneeZ), person.point(leg * 1.2, 0.061, kneeZ + 0.04), 0.125 * s, pants);
            const raised = standing && side === 1 && random() < 0.44;
            const elbowY = hip + (raised ? 0.62 : 0.24) * s;
            tube(limbs, person.point(side * 0.168 * s, hip + 0.44 * s, 0.025), person.point(elbow, elbowY, 0.085), 0.14 * s, shirt);
            tube(limbs, person.point(elbow, elbowY, 0.085),
              person.point(elbow * (raised ? 1.45 : 0.76), hip + (raised ? 0.90 : 0.17) * s, 0.28), 0.093 * s, complexion);
          }
        }
      }
    }

    for (const t of [-0.35, 0, 0.35]) {
      const x = t * stand.length;
      const primary = t === 0;
      const y = primary ? 1.43 : 1.02;
      const plaqueW = primary ? 7.5 : 5.8;
      const plaqueH = primary ? 1.44 : 1.22;
      frame.part(steel, x, y, 1.47, plaqueW + 0.16, plaqueH + 0.10, 0.22, 0x49463e);
      for (const side of [-1, 1]) frame.part(steel, x + side * (plaqueW / 2 - 0.47), y / 2, 1.43, 0.114, y, 0.17, 0x616055);
      frame.sign(signs, primary && index < 2 ? (index === 0 ? 'standA' : 'standB') : boards[index % boards.length]!, x, y, 1.59, plaqueW, plaqueH);
    }

    if (index === 0) {
      const roof = stand.length / 2 - 2.85, roofBack = furthest - 1.15, roofFront = 1.12;
      const y = 8.72, depth = roofFront - roofBack;
      const slope = 0.07;
      const roofY = (z: number) => y + z * slope;
      const framePaint = 0x4d524b;
      const roofColor = 0x656458;
      frame.part(steel, 0, roofY((roofFront + roofBack) / 2), (roofFront + roofBack) / 2, roof * 2 + 0.3, 0.24, depth, roofColor, -slope);
      frame.part(steel, 0, roofY(roofFront) - 0.20, roofFront, roof * 2 + 0.3, 0.51, 0.27, 0x534e43);
      for (let x = -roof; x < roof; x += 0.58) {
        const shade = random() < 0.22 ? 0x57584f : 0x767365;
        frame.part(steel, x, roofY((roofFront + roofBack) / 2) + 0.143, (roofFront + roofBack) / 2, 0.035, 0.079, depth, shade, -slope);
      }
      for (let bay = 0; bay <= 6; bay++) {
        const x = -roof + bay * roof / 3;
        const awning = roofY(roofBack) - 0.08;
        frame.part(steel, x, awning / 2, roofBack, 0.25, awning, 0.34, framePaint);
        frame.part(steel, x, 0.32, roofBack, 0.61, 0.64, 0.66, 0x686252);
        rail([x, awning, roofBack], [x, roofY(roofFront) - 0.21, roofFront], 0.21, framePaint);
        rail([x, awning - 1.62, roofBack], [x, roofY(roofFront) - 0.41, roofFront], 0.155, framePaint);
        if (bay === 0 || bay === 6) frame.part(steel, x, 4.23, roofFront - 0.23, 0.22, 8.46, 0.26, framePaint);
        if (bay !== 6) {
          const next = x + roof / 3;
          rail([x, 5.70, roofBack], [next, 7.75, roofBack], 0.12, framePaint);
          rail([x, 7.75, roofBack], [next, 5.70, roofBack], 0.12, framePaint);
        }
      }
      const fasciaZ = roofFront + 0.21, fasciaY = 8.86;
      frame.part(steel, 0, fasciaY, fasciaZ, 13.8, 2.53, 0.25, 0x47483e);
      frame.sign(signs, 'fair', 0, fasciaY, fasciaZ + 0.135, 13.50, 2.30);
    }
  }

  venue.add(
    bodies.mesh(new THREE.CylinderGeometry(0.49, 0.36, 1, 6, 1), standard(0.93)),
    heads.mesh(new THREE.IcosahedronGeometry(0.5, 1), standard(0.97)),
    caps.mesh(new THREE.IcosahedronGeometry(0.5, 0), standard(0.95)),
    limbs.mesh(new THREE.CylinderGeometry(0.5, 0.38, 1, 5, 1, true), standard(0.97)),
  );
}

function services(group: THREE.Group, map: MapDef, steel: Instances, pipes: Instances, signs: Sign[]) {
  const { radiusX, radiusZ } = map.arena!;
  const glass = new Instances();
  const lit = new Instances();
  const control = new Frame([-radiusX * 0.75, 0, -radiusZ * 1.14], 0.57);
  const wall = 0x757262, trim = 0x424a48, base = 0x534f44;
  control.part(steel, 0, 0.25, 0, 14.5, 0.50, 6.18, 0x7b7462);
  control.part(steel, 0, 2.01, 0, 13, 3.47, 5.35, base);
  control.part(steel, 0, 3.92, 0, 13.3, 0.40, 5.65, wall);
  control.part(steel, 0, 5.20, -0.51, 12.4, 2.30, 4.31, trim);
  control.part(steel, 0, 6.54, -0.22, 13.6, 0.28, 5.22, base, -0.035);
  control.part(steel, 0, 1.48, 2.699, 6.3, 2.5, 0.14, 0x585c52);
  for (let x = -6.3; x < 6.3; x += 0.23) {
    control.part(steel, x, 1.91, 2.707, 0.036, 3.24, 0.035, x < 0 ? 0x595447 : 0x635e50);
  }
  for (const x of [-4.88, -2.45, 0, 2.45, 4.88]) {
    control.part(steel, x, 5.18, 1.659, 2.24, 1.52, 0.12, 0x797d72);
    control.part(glass, x, 5.21, 1.733, 2.11, 1.38, 0.041, 0x4b5a58, -0.008);
    control.part(steel, x, 5.21, 1.782, 0.043, 1.36, 0.043, 0x73776c);
    control.part(steel, x, 4.88, 1.782, 2.10, 0.03, 0.043, 0x696d62);
  }
  for (const side of [-1, 1]) {
    control.part(glass, side * 6.229, 5.20, -0.46, 0.063, 1.39, 3.41, 0x475652);
    control.part(steel, side * 6.268, 5.21, -0.72, 0.044, 1.42, 0.037, 0x73776c);
    control.part(steel, side * 6.268, 4.89, -0.46, 0.044, 0.03, 3.39, 0x696d62);
    control.part(lit, side * 5.78, 4.52, 1.95, 0.36, 0.13, 0.13, 0xd5ba83);
    control.part(steel, side * 6.39, 6.18, 0.73, 0.40, 0.53, 0.29, 0x383c37);
  }
  control.part(steel, 0, 3.84, 2.86, 9.86, 1.03, 0.16, trim);
  control.sign(signs, 'race', 0, 3.84, 2.947, 9.68, 0.89);
  tube(pipes, control.point(-4.71, 6.58, -0.66), control.point(-4.71, 9.37, -0.66), 0.074, 0x6a6a5a);
  tube(pipes, control.point(-5.40, 8.65, -0.66), control.point(-4.02, 8.65, -0.66), 0.045, 0x6a6a5a);
  control.part(lit, 4.8, 6.88, 0, 0.19, 0.20, 0.19, 0xc59053);

  const shed = new Frame([radiusX * 0.79, 0, radiusZ * 1.13], -2.54);
  shed.part(steel, 0, 0.11, 0.15, 17.3, 0.22, 7.8, 0x81765e);
  shed.part(steel, 0, 1.83, 0, 16.6, 3.59, 6.7, 0x8c8570);
  shed.part(steel, 0, 3.72, 0, 17.22, 0.25, 7.13, 0x605e50, -0.032);
  for (let x = -8.25; x < 8.25; x += 0.25) {
    shed.part(steel, x, 1.92, 3.365, 0.04, 3.32, 0.068, 0x756c57);
  }
  for (const x of [-5.18, 1.14]) {
    shed.part(steel, x, 1.40, 3.44, 4.7, 2.67, 0.16, 0x554f43);
    for (let y = 0.2; y < 2.64; y += 0.13) shed.part(steel, x, y, 3.529, 4.54, 0.053, 0.04, 0x666154);
  }
  shed.part(steel, 5.95, 1.12, 3.415, 1.15, 2.12, 0.12, 0x4e5b55);
  shed.part(glass, 5.95, 1.63, 3.487, 0.72, 0.51, 0.033, 0x606961);
  shed.part(steel, 0.62, 3.14, 3.52, 5.20, 0.89, 0.17, 0x4c4b41);
  shed.sign(signs, 'service', 0.62, 3.14, 3.614, 5.04, 0.78);

  const tire = new Instances();
  for (const x of [4.39, 7.46, -8.13]) {
    const elevation = x > 6 ? 3 : 4;
    for (let y = 0; y < elevation; y++) shed.part(tire, x + 0.04 * (y % 2), 0.145 + y * 0.23, 4.28, 1.08, 0.9, 1.08, y % 2 ? 0x3a3932 : 0x33342e);
  }
  const tireGeometry = new THREE.TorusGeometry(0.37, 0.125, 8, 16).rotateX(Math.PI / 2);
  group.add(glass.mesh(new THREE.BoxGeometry(1, 1, 1), standard(0.24, 0.35)), tire.mesh(tireGeometry, standard(0.94)));
  group.add(lit.mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({
    roughness: 0.55, emissive: 0xbf8955, emissiveIntensity: 0.52,
  })));

  for (const [x, , z] of map.lightPoles) {
    const side = Math.atan2(-x, -z);
    const stand = new Frame([x, 0, z], side);
    stand.part(steel, 0, 0.30, 0, 1.03, 0.60, 0.98, 0x6e6957);
    stand.part(steel, 0.36, 0.97, 0.06, 0.43, 0.84, 0.38, 0x686b5d);
    stand.part(steel, 0, 20.96, 0.08, 4.25, 0.16, 0.38, 0x66675c);
    for (const end of [-1.95, 1.95]) tube(pipes, stand.point(end, 20.93, 0.07), stand.point(0, 19.67, 0), 0.11, 0x63665d);
  }
}

function bannerPoles(venue: THREE.Group, map: MapDef, pipes: Instances, steel: Instances) {
  const flags = new Instances();
  const phase = { value: 0 };
  const { radiusX, radiusZ } = map.arena!;
  for (const [i, a] of [0.65, 0.75, 2.55, 2.64, 3.70, 3.79, 5.37, 5.46].entries()) {
    const x = (radiusX + 12) * Math.cos(a), z = (radiusZ + 10) * Math.sin(a);
    const h = i % 2 ? 9.4 : 8.3;
    const frame = new Frame([x, 0, z], 0.52 + (i % 3) * 0.10);
    const color = [0xbfb5a5, 0xbd7a52, 0x98a5aa, 0xc2a570][i % 4]!;
    tube(pipes, frame.point(0, 0, 0), frame.point(0, h, 0), 0.095, 0x767468);
    tube(pipes, frame.point(0.11, h - 1.96, 0), frame.point(0.11, h - 0.10, 0), 0.023, 0xaca391);
    frame.part(steel, 0, 0.14, 0, 0.51, 0.28, 0.51, 0x777060);
    frame.part(flags, 1.56, h - 1.07, 0, 2.98, 1.49, 1, color);
  }
  const cloth = new THREE.MeshStandardMaterial({
    map: flagTexture(), side: THREE.DoubleSide, roughness: 0.96,
  });
  cloth.onBeforeCompile = (shader) => {
    shader.uniforms.windTime = phase;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float windTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        float freeEdge = position.x + 0.5;
        float wave = windTime * 3.4 + position.x * -9.0 + position.y * 2.5;
        transformed.z += sin(wave) * freeEdge * 0.43 + sin(windTime * 2.4 - position.x * 5.0) * freeEdge * 0.19;
        transformed.y += cos(wave) * freeEdge * 0.077 - freeEdge * freeEdge * 0.095;
      `);
  };
  const mesh = flags.mesh(new THREE.PlaneGeometry(1, 1, 17, 6), cloth);
  mesh.onBeforeRender = () => { phase.value = performance.now() * 0.001; };
  venue.add(mesh);
}

export function dressVenue(group: THREE.Group, map: MapDef): void {
  if (map.id !== 'the-pit' || !map.arena) return;
  const venue = new THREE.Group();
  venue.name = 'The Pit / County Fair Motor Club';
  const steel = new Instances();
  const pipes = new Instances();
  const signs: Sign[] = [];

  catchFence(venue, map, pipes, steel, signs);
  grandstands(venue, map, steel, pipes, signs, seededRandom(4420));
  services(venue, map, steel, pipes, signs);
  bannerPoles(venue, map, pipes, steel);
  dressLandscape(venue, map.arena, seededRandom(25637));

  venue.add(
    steel.mesh(new THREE.BoxGeometry(1, 1, 1), standard(0.83, 0.22), true),
    pipes.mesh(new THREE.CylinderGeometry(0.5, 0.5, 1, 6, 1), fadeFence(standard(0.79, 0.22), map.arena)),
    signPanels(signs, seededRandom(4555)),
  );
  group.add(venue);
}
