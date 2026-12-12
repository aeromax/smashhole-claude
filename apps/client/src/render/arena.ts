import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { ConvexGeometry } from 'three/addons/geometries/ConvexGeometry.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type { MapDef } from '@smashhole/shared';
import { arenaBoxes, eulerQuat, plateSegments, rampPoints } from '../sim/layout.ts';
import { HAY_BALE } from '../sim/world.ts';

/** Procedural dirt texture: speckled noise so the arena floor reads as ground, not plastic. */
function dirtTexture() {
  const size = 512;
  const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#6e5435';
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 26000; i++) {
    const l = 25 + Math.random() * 25;
    ctx.fillStyle = `hsla(${28 + Math.random() * 10}, 35%, ${l}%, ${0.15 + Math.random() * 0.35})`;
    const r = Math.random() * 2.2;
    ctx.fillRect(Math.random() * size, Math.random() * size, r, r);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(14, 14);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

export function createRenderer(canvas: HTMLCanvasElement) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.9;
  return renderer;
}

/** Sky, sun and fog shared by every map. */
export function createScene(renderer: THREE.WebGLRenderer) {
  const scene = new THREE.Scene();

  // Sky dome doubles as the image-based light for PBR reflections.
  const sky = new Sky();
  sky.scale.setScalar(4000);
  const sunDir = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(58), THREE.MathUtils.degToRad(140));
  const u = sky.material.uniforms;
  u.turbidity!.value = 6; u.rayleigh!.value = 1.6; u.mieCoefficient!.value = 0.005; u.mieDirectionalG!.value = 0.8;
  u.sunPosition!.value.copy(sunDir);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.add(sky.clone());
  scene.environment = pmrem.fromScene(envScene, 0.02).texture;
  scene.environmentIntensity = 0.22;
  scene.add(sky);
  scene.fog = new THREE.Fog(0xb9c8d6, 140, 520);

  const sun = new THREE.DirectionalLight(0xfff0d8, 3.2);
  sun.position.copy(sunDir).multiplyScalar(120);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.04;
  Object.assign(sun.shadow.camera, { left: -45, right: 45, top: 45, bottom: -45, near: 1, far: 300 });
  scene.add(sun, sun.target);
  scene.add(new THREE.HemisphereLight(0xbfd8ff, 0x4a3b28, 0.35));
  return { scene, sun };
}

const mapModels = import.meta.glob('../../../../content/maps/*/map.glb', { query: '?url', import: 'default', eager: true }) as Record<string, string>;
/** Marker, collider and hazard nodes from Blender (docs/MAPS.md): not drawn. userData.name is the unsanitised glTF name. */
const HIDDEN = /^(SPAWN|PROP|COLMESH|COLBOX|COL|CENTER|TAXI_PICKUP|TAXI_DROPOFF|HAZARD)(_|\.|$)/;

/** A Blender-built map's visual model, added to `group` once it has loaded. */
function loadMapModel(group: THREE.Group, url: string) {
  new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(url).then(({ scene }) => {
    const hidden: THREE.Object3D[] = [];
    scene.traverse((o) => {
      if (HIDDEN.test(String(o.userData.name ?? ''))) hidden.push(o);
      else if (o instanceof THREE.Mesh) o.castShadow = o.receiveShadow = true;
    });
    for (const o of hidden) o.removeFromParent();
    group.add(scene);
  }, (e: unknown) => console.error('map model failed to load', url, e));
}

/** Everything that belongs to one map, in one group so switching maps is remove + build. */
export function buildMapView(map: MapDef) {
  const scene = new THREE.Group();
  const model = mapModels[`../../../../content/maps/${map.id}/map.glb`];
  if (model) loadMapModel(scene, model);
  const rings: THREE.Mesh[] = [];
  if (map.plate) buildPlate(scene, map, rings);
  buildRamps(scene, map);
  if (map.ground) buildGround(scene, map);
  if (!map.arena) return { group: scene, bales: [] as THREE.Mesh[], rings };

  // Ground: grass outside, dirt bowl inside.
  // With a deformable terrain the flat planes get a rectangular hole so the ground tiles show through.
  const t = map.terrain;
  const hole = (shape: THREE.Shape) => {
    if (!t) return;
    // Planes are rotated -pi/2 about X, so shape y maps to world -z.
    const [x0, x1, y0, y1] = [t.center[0] - t.size[0] / 2, t.center[0] + t.size[0] / 2, -t.center[1] - t.size[1] / 2, -t.center[1] + t.size[1] / 2];
    shape.holes.push(new THREE.Path().moveTo(x0, y0).lineTo(x0, y1).lineTo(x1, y1).lineTo(x1, y0).closePath());
  };
  const grassShape = new THREE.Shape().moveTo(-600, -600).lineTo(600, -600).lineTo(600, 600).lineTo(-600, 600).closePath();
  hole(grassShape);
  const grass = new THREE.Mesh(t ? new THREE.ShapeGeometry(grassShape) : new THREE.PlaneGeometry(1200, 1200), new THREE.MeshStandardMaterial({ color: 0x4f6b32, roughness: 1 }));
  grass.rotation.x = -Math.PI / 2;
  grass.position.y = -0.02;
  grass.receiveShadow = true;
  scene.add(grass);

  const { radiusX, radiusZ } = map.arena;
  let dirtGeo: THREE.BufferGeometry = new THREE.CircleGeometry(1, 96).scale(radiusX + 12, radiusZ + 12, 1);
  if (t) {
    const shape = new THREE.Shape().absellipse(0, 0, radiusX + 12, radiusZ + 12, 0, Math.PI * 2, false);
    hole(shape);
    dirtGeo = new THREE.ShapeGeometry(shape, 48);
    // ShapeGeometry UVs are world units; remap to 0..1 over the disc like CircleGeometry.
    const p = dirtGeo.getAttribute('position'), uv = dirtGeo.getAttribute('uv');
    for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / (2 * (radiusX + 12)) + 0.5, p.getY(i) / (2 * (radiusZ + 12)) + 0.5);
  }
  const dirt = new THREE.Mesh(
    dirtGeo,
    new THREE.MeshStandardMaterial({ map: dirtTexture(), roughness: 0.95 }),
  );
  dirt.rotation.x = -Math.PI / 2;
  dirt.receiveShadow = true;
  scene.add(dirt);

  const mudMat = new THREE.MeshStandardMaterial({ color: 0x2e2216, roughness: 0.85, metalness: 0.0, polygonOffset: true, polygonOffsetFactor: -2 });
  for (const m of map.mud) {
    if (t && Math.abs(m.position[0] - t.center[0]) <= t.size[0] / 2 && Math.abs(m.position[2] - t.center[1]) <= t.size[1] / 2) continue;
    const mud = new THREE.Mesh(new THREE.CircleGeometry(m.radius, 40), mudMat);
    mud.rotation.x = -Math.PI / 2;
    mud.position.set(m.position[0], 0.01, m.position[2]);
    mud.receiveShadow = true;
    scene.add(mud);
  }

  // Walls and grandstands as instanced boxes.
  const boxes = arenaBoxes(map);
  const kinds = {
    wall: new THREE.MeshStandardMaterial({ color: 0xc9c4b8, roughness: 0.85 }),
    stand: new THREE.MeshStandardMaterial({ color: 0x8a9098, roughness: 0.5, metalness: 0.6 }),
  };
  for (const kind of ['wall', 'stand'] as const) {
    const list = boxes.filter((b) => b.kind === kind);
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(2, 2, 2), kinds[kind], list.length);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
    const color = new THREE.Color();
    list.forEach((b, i) => {
      m4.compose(new THREE.Vector3(...b.center), q.setFromAxisAngle(up, b.yaw), new THREE.Vector3(...b.half));
      mesh.setMatrixAt(i, m4);
      // Derby stripes: alternate red/white wall segments.
      if (kind === 'wall') mesh.setColorAt(i, color.set(i % 2 ? 0xd8d4cc : 0xb8352a));
    });
    mesh.castShadow = mesh.receiveShadow = true;
    scene.add(mesh);
  }

  const poleMat = new THREE.MeshStandardMaterial({ color: 0x555b63, metalness: 0.8, roughness: 0.4 });
  const lampMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff4d0, emissiveIntensity: 2 });
  for (const [x, , z] of map.lightPoles) {
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.35, 22, 10), poleMat);
    pole.position.set(x, 11, z);
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(4, 1.6, 0.6), lampMat);
    lamp.position.set(x, 22, z);
    lamp.lookAt(0, 0, 0);
    pole.castShadow = lamp.castShadow = true;
    scene.add(pole, lamp);
  }

  const baleGeo = new THREE.CylinderGeometry(HAY_BALE.radius, HAY_BALE.radius, HAY_BALE.halfLength * 2, 24).rotateZ(Math.PI / 2);
  const baleMat = new THREE.MeshStandardMaterial({ color: 0xd8b25a, roughness: 1 });
  const bales = map.hayBales.map(() => {
    const m = new THREE.Mesh(baleGeo, baleMat);
    m.castShadow = m.receiveShadow = true;
    scene.add(m);
    return m;
  });

  return { group: scene, bales, rings };
}

function buildRamps(scene: THREE.Group, map: MapDef) {
  const rampMat = new THREE.MeshStandardMaterial({ color: 0x9c7a52, roughness: 0.7, metalness: 0.15 });
  for (const r of map.ramps) {
    const p = rampPoints(r);
    const pts = Array.from({ length: p.length / 3 }, (_, i) => new THREE.Vector3(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]));
    const mesh = new THREE.Mesh(new ConvexGeometry(pts), rampMat);
    mesh.position.set(...r.position);
    mesh.rotation.y = r.yaw;
    mesh.castShadow = mesh.receiveShadow = true;
    scene.add(mesh);
  }
}

/** Flat open maps: a ground plane and the blockout boxes (houses, roads, loop, half-pipe) as one instanced mesh. */
function buildGround(scene: THREE.Group, map: MapDef) {
  const g = map.ground!;
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(g.size, g.size), new THREE.MeshStandardMaterial({ color: g.color, roughness: 1 }));
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);
  const beyond = new THREE.Mesh(new THREE.PlaneGeometry(3000, 3000), new THREE.MeshStandardMaterial({ color: new THREE.Color(g.color).multiplyScalar(0.8), roughness: 1 }));
  beyond.rotation.x = -Math.PI / 2;
  beyond.position.y = -0.05;
  scene.add(beyond);
  const blocks = map.blocks.filter((b) => b.visible);
  if (!blocks.length) return;
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshStandardMaterial({ roughness: 0.85 }), blocks.length);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), color = new THREE.Color();
  blocks.forEach((b, i) => {
    m4.compose(new THREE.Vector3(...b.center), q.copy(eulerQuat(b.rot)), new THREE.Vector3(...b.half));
    mesh.setMatrixAt(i, m4);
    mesh.setColorAt(i, color.set(b.color));
  });
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.frustumCulled = false; // instances span the whole map
  scene.add(mesh);
}

/** The Plate: solid core, extruded rings (one mesh each so a crumble removes one), canyon walls and a long drop. */
function buildPlate(group: THREE.Group, map: MapDef, rings: THREE.Mesh[]) {
  const p = map.plate!;
  const mat = (c: number) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.55, metalness: 0.35 });
  const core = new THREE.Mesh(new THREE.CylinderGeometry(p.coreRadius, p.coreRadius * 0.92, p.thickness, 96), mat(0xd9d4c7));
  core.position.y = -p.thickness / 2;
  core.castShadow = core.receiveShadow = true;
  group.add(core);
  // Painted bullseye on the core.
  const eye = new THREE.Mesh(new THREE.RingGeometry(p.coreRadius * 0.55, p.coreRadius * 0.65, 72), new THREE.MeshStandardMaterial({ color: 0xb8352a, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -2 }));
  eye.rotation.x = -Math.PI / 2;
  eye.position.y = 0.005;
  group.add(eye);
  for (let i = 0; i < p.rings; i++) {
    const r0 = p.coreRadius + i * p.ringWidth, r1 = r0 + p.ringWidth;
    const shape = new THREE.Shape().absarc(0, 0, r1 - 0.06, 0, Math.PI * 2, false);
    shape.holes.push(new THREE.Path().absarc(0, 0, r0 + 0.06, 0, Math.PI * 2, true));
    const geo = new THREE.ExtrudeGeometry(shape, { depth: p.thickness, bevelEnabled: false, curveSegments: 96 }).rotateX(Math.PI / 2);
    const ring = new THREE.Mesh(geo, mat(i % 2 ? 0xc9c3b4 : 0xb5ae9d));
    ring.castShadow = ring.receiveShadow = true;
    group.add(ring);
    rings.push(ring);
  }
  // Canyon: two rock walls and a riverbed far below.
  const rock = new THREE.MeshStandardMaterial({ color: 0x8a5a3c, roughness: 1 });
  for (const side of [-1, 1]) {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(80, 220, 900), rock);
    wall.position.set(side * 150, -60, 0);
    wall.receiveShadow = true;
    group.add(wall);
  }
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(400, 1200), new THREE.MeshStandardMaterial({ color: 0x3b2a20, roughness: 1 }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -160;
  group.add(floor);
}

/** Box meshes matching a crumbled ring's physics segments, for the falling debris. */
export function ringChunks(map: MapDef, ring: number, color: THREE.Color) {
  const m = new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.3 });
  return plateSegments(map).filter((s) => s.ring === ring).map((s) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(s.half[0] * 2, s.half[1] * 2, s.half[2] * 2 * 0.98), m);
    mesh.castShadow = true;
    return { seg: s, mesh };
  });
}
