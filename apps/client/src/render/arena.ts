import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { ConvexGeometry } from 'three/addons/geometries/ConvexGeometry.js';
import type { MapDef } from '@smashhole/shared';
import { arenaBoxes, rampPoints } from '../sim/layout.ts';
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
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.9;
  return renderer;
}

export function buildArena(renderer: THREE.WebGLRenderer, map: MapDef) {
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

  // Ground: grass outside, dirt bowl inside.
  const grass = new THREE.Mesh(new THREE.PlaneGeometry(1200, 1200), new THREE.MeshStandardMaterial({ color: 0x4f6b32, roughness: 1 }));
  grass.rotation.x = -Math.PI / 2;
  grass.position.y = -0.02;
  grass.receiveShadow = true;
  scene.add(grass);

  const { radiusX, radiusZ } = map.arena;
  const dirt = new THREE.Mesh(
    new THREE.CircleGeometry(1, 96).scale(radiusX + 12, radiusZ + 12, 1),
    new THREE.MeshStandardMaterial({ map: dirtTexture(), roughness: 0.95 }),
  );
  dirt.rotation.x = -Math.PI / 2;
  dirt.receiveShadow = true;
  scene.add(dirt);

  const mudMat = new THREE.MeshStandardMaterial({ color: 0x2e2216, roughness: 0.85, metalness: 0.0, polygonOffset: true, polygonOffsetFactor: -2 });
  for (const m of map.mud) {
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

  const rampMat = new THREE.MeshStandardMaterial({ color: 0x9c7a52, roughness: 0.7, metalness: 0.15 });
  for (const r of map.ramps) {
    const p = rampPoints(r);
    const pts = Array.from({ length: p.length / 3 }, (_, i) => new THREE.Vector3(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]));
    const geo = new ConvexGeometry(pts);
    const mesh = new THREE.Mesh(geo, rampMat);
    mesh.position.set(...r.position);
    mesh.rotation.y = r.yaw;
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

  return { scene, sun, bales };
}
