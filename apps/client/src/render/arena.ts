import * as THREE from 'three';
export { createScene } from './lighting.ts';
import { ConvexGeometry } from 'three/addons/geometries/ConvexGeometry.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type { MapDef } from '@smashhole/shared';
import { arenaBoxes, eulerQuat, plateSegments, rampPoints } from '../sim/layout.ts';
import { HAY_BALE } from '../sim/world.ts';

import { Surfaces, boxUVs } from './surfaces.ts';
import { dressVenue } from './venue.ts';
import { finishModel, finishBlocks, trackFixtures } from './environment.ts';

export function createRenderer(canvas: HTMLCanvasElement) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.9;
  return renderer;
}

const mapModels = import.meta.glob('../../../../content/maps/*/map.glb', { query: '?url', import: 'default', eager: true }) as Record<string, string>;
/** Marker, collider and hazard nodes from Blender (docs/MAPS.md): not drawn. userData.name is the unsanitised glTF name. */
const HIDDEN = /^(SPAWN|PROP|COLMESH|COLBOX|COL|CENTER|TAXI_PICKUP|TAXI_DROPOFF|HAZARD)(_|\.|$)/;

/** This group owns its materials. It never contains shared garage assets or live props. */
function release(root: THREE.Object3D) {
  const materials = new Set<THREE.Material>();
  const geometries = new Set<THREE.BufferGeometry>();
  const textures = new Set<THREE.Texture>();
  root.traverse(o => {
    if (o instanceof THREE.InstancedMesh) o.dispose();
    if (!(o instanceof THREE.Mesh || o instanceof THREE.Line || o instanceof THREE.Points)) return;
    geometries.add(o.geometry);
    for (const m of [o.material].flat()) materials.add(m);
  });
  for (const geo of geometries) geo.dispose();
  for (const mat of materials) {
    for (const tex of Object.values(mat)) if (tex instanceof THREE.Texture) textures.add(tex);
    mat.dispose();
  }
  for (const tex of textures) tex.dispose();
  root.removeFromParent();
}

/** A late GLB completion after a map switch must not attach itself to a dead scene. */
export function buildMapView(map: MapDef) {
  const scene = new THREE.Group();
  const surfaces = new Surfaces();
  const model = mapModels[`../../../../content/maps/${map.id}/map.glb`];
  const rings: THREE.Mesh[] = [];
  let disposed = false;
  async function load() {
    if (model) {
      try {
        const { scene: root } = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(model);
        if (disposed) { release(root); return; }
        root.traverse(o => {
          if (HIDDEN.test(String(o.userData.name ?? o.name))) o.visible = false;
          else if (o instanceof THREE.Mesh) o.castShadow = o.receiveShadow = true;
        });
        finishModel(root, map, surfaces);
        scene.add(root);
      } catch (error) { console.error('Could not load map', map.id, error); }
    }
    await surfaces.ready();
  }
  if (map.plate) buildPlate(scene, map, rings, surfaces);
  if (map.ramps.length) buildRamps(scene, map, surfaces);
  if (map.ground) buildGround(scene, map, surfaces);
  const bales = map.arena ? buildBowl(scene, map, surfaces) : [];
  dressVenue(scene, map);
  return {
    group: scene, bales, rings, ready: load(),
    dispose() {
      disposed = true;
      release(scene);
      surfaces.dispose();
    },
  };
}

function buildBowl(scene: THREE.Group, map: MapDef, surfaces: Surfaces) {
  const { radiusX, radiusZ } = map.arena!;
  // With deformable terrain, the grass gets a rectangular hole and the ground tiles show through it instead of the dirt disc.
  const t = map.terrain;
  const grassShape = new THREE.Shape().moveTo(-600, -600).lineTo(600, -600).lineTo(600, 600).lineTo(-600, 600).closePath();
  if (t) {
    // Planes are rotated -pi/2 about X, so shape y maps to world -z.
    const [x0, x1, y0, y1] = [t.center[0] - t.size[0] / 2, t.center[0] + t.size[0] / 2, -t.center[1] - t.size[1] / 2, -t.center[1] + t.size[1] / 2];
    grassShape.holes.push(new THREE.Path().moveTo(x0, y0).lineTo(x0, y1).lineTo(x1, y1).lineTo(x1, y0).closePath());
  }
  // ShapeGeometry UVs are in metres, PlaneGeometry's are 0..1: same texel density either way.
  const grass = new THREE.Mesh(t ? new THREE.ShapeGeometry(grassShape) : new THREE.PlaneGeometry(1200, 1200), surfaces.material('sparse_grass', t ? 270 / 1200 : 270));
  grass.rotation.x = -Math.PI / 2;
  grass.position.y = -0.02;
  grass.receiveShadow = true;
  scene.add(grass);
  // With terrain the ground tiles replace the dirt disc (mud is one of their surfaces).
  if (!t) {
    const rx = radiusX + .7, rz = radiusZ + .7;
    const dirt = new THREE.Mesh(
      new THREE.CircleGeometry(1, 128).scale(rx, rz, 1),
      surfaces.bowl(map, rx * 2, rz * 2),
    );
    dirt.rotation.x = -Math.PI / 2;
    dirt.receiveShadow = true;
    scene.add(dirt);
  }

  // Walls and grandstands as instanced boxes.
  const boxes = arenaBoxes(map);
  const kinds = {
    wall: surfaces.material('rough_concrete', 3.5, 1),
    stand: surfaces.material('rough_concrete', 28, 2, 0x92959a),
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

  const { baleGeo, baleMat } = trackFixtures(scene, map, HAY_BALE);
  const bales = map.hayBales.map(() => {
    const m = new THREE.Mesh(baleGeo, baleMat);
    m.castShadow = m.receiveShadow = true;
    scene.add(m);
    return m;
  });

  return bales;
}

function buildRamps(scene: THREE.Group, map: MapDef, surfaces: Surfaces) {
  const rampMat = surfaces.material('rough_concrete', 1, 1, 0xc1b5a4);
  // Project the edge paint in ramp space. The concrete albedo breaks up worn
  // paint, so the markings share the same lighting, texture detail and shadows.
  rampMat.onBeforeCompile = shader => {
    shader.vertexShader = 'attribute vec2 stripeUv; attribute float halfWidth; varying vec4 ramp;\n' + shader.vertexShader
      .replace('#include <begin_vertex>', `
        #include <begin_vertex>
        ramp = vec4(stripeUv,normal.y,halfWidth);`);
    shader.fragmentShader = 'varying vec4 ramp;\n' + shader.fragmentShader
      .replace('#include <map_fragment>', `
        #include <map_fragment>
        float edge = ramp.w-abs(ramp.x);
        float key = texture2D(map,vMapUv*1.81).r;
        float coverage = smoothstep(.038,.205,key);
        float lane = smoothstep(.93,1.,edge)* (1.-smoothstep(1.25,1.53,edge));
        float warning = step(.5,fract((vMapUv.x-vMapUv.y)*3.6));
        vec3 hazard = mix(vec3(.022,.023,.025),vec3(.94,.46,.04),warning);
        if (ramp.z > .1) {
          float dash = step(.5,fract(ramp.y*.91));
          hazard = mix(vec3(.82,.077,.019),vec3(.82,.78,.66),dash);
          diffuseColor.rgb *= 1.-lane*.35;
          float lip = 1.-smoothstep(.10,.12,ramp.y);
          coverage *= max(lip,1.-smoothstep(.30,.32,edge));
        } else {
          float beam = step(.91,fract(vMapUv.x*2.6));
          diffuseColor.rgb *= .52+.38*beam;
          coverage *= smoothstep(.38,.42,fract(vMapUv.y*.67));
        }
        diffuseColor.rgb = mix(diffuseColor.rgb,hazard,coverage*.89);
      `);
  }
  for (const r of map.ramps) {
    const p = rampPoints(r);
    const pts = Array.from({ length: p.length / 3 }, (_, i) => new THREE.Vector3(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]));
    const geo = boxUVs(new ConvexGeometry(pts), 2.6);
    const pos = geo.getAttribute('position');
    // Local x is interpolated across each triangle before taking its absolute value.
    const stripe = new THREE.BufferAttribute(new Float32Array(pos.count * 2),2);
    for (let i=0; i<pos.count; i++) stripe.setXY(i, pos.getX(i), r.length/2-pos.getZ(i));
    geo.setAttribute('stripeUv',stripe);
    geo.setAttribute('halfWidth',new THREE.BufferAttribute(new Float32Array(pos.count).fill(r.width/2),1));
    const mesh = new THREE.Mesh(geo, rampMat);
    mesh.position.set(...r.position);
    mesh.rotation.y = r.yaw;
    mesh.castShadow = mesh.receiveShadow = true;
    scene.add(mesh);
  }
}

/** Flat open maps: a ground plane and the blockout boxes (houses, roads, loop, half-pipe) as one instanced mesh. */
function buildGround(scene: THREE.Group, map: MapDef, surfaces: Surfaces) {
  const g = map.ground!;
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(g.size, g.size), surfaces.openGround(map.id === 'suburbia', g.size));
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);
  const beyond = new THREE.Mesh(new THREE.PlaneGeometry(3000, 3000), new THREE.MeshStandardMaterial({ color: new THREE.Color(g.color).multiplyScalar(0.8), roughness: 1 }));
  beyond.rotation.x = -Math.PI / 2;
  beyond.position.y = -0.05;
  scene.add(beyond);
  const blocks = finishBlocks(scene, map, surfaces);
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
function buildPlate(group: THREE.Group, map: MapDef, rings: THREE.Mesh[], surfaces: Surfaces) {
  const p = map.plate!;
  const mat = (c: number) => surfaces.material('rough_concrete', 1, 1, c);
  const core = new THREE.Mesh(boxUVs(new THREE.CylinderGeometry(p.coreRadius, p.coreRadius * 0.92, p.thickness, 96), 3), mat(0xd9d4c7));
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
    const ring = new THREE.Mesh(boxUVs(geo, 3), mat(i % 2 ? 0xc9c3b4 : 0xb5ae9d));
    ring.castShadow = ring.receiveShadow = true;
    group.add(ring);
    rings.push(ring);
  }
  // Canyon: two rock walls and a riverbed far below.
  const rock = surfaces.material('rock_wall_15', 28, 7, 0xc99268);
  for (const side of [-1, 1]) {
    const geo = new THREE.BoxGeometry(80, 220, 900, 3, 23, 90);
    const pos = geo.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i), z = pos.getZ(i);
      pos.setX(i, pos.getX(i) + 12*Math.sin(z*.04) + 6*Math.sin(y*.27+z*.07) + 4*Math.cos(z*.37+y*.16));
      pos.setY(i, y + 9*Math.sin(z*.057) + 3*Math.cos(z*.41));
    }
    geo.computeVertexNormals();
    const wall = new THREE.Mesh(geo, rock);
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
