import * as THREE from 'three';

/** M1 placeholder arena: a lit, shadowed bowl blockout so we can see the renderer works. */
export function createScene(canvas: HTMLCanvasElement) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x8fb4d9);
  scene.fog = new THREE.Fog(0x8fb4d9, 80, 260);

  const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 500);
  camera.position.set(0, 18, 38);

  scene.add(new THREE.HemisphereLight(0xcfe3ff, 0x5a4630, 1.2));
  const sun = new THREE.DirectionalLight(0xfff1d6, 3);
  sun.position.set(30, 50, 20);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -70, right: 70, top: 70, bottom: -70, far: 150 });
  scene.add(sun);

  const ground = new THREE.Mesh(
    new THREE.CircleGeometry(60, 64),
    new THREE.MeshStandardMaterial({ color: 0x6b5236, roughness: 0.95 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  // Ring of concrete barriers around the bowl.
  const barrierGeo = new THREE.BoxGeometry(5.6, 1.2, 0.8);
  const barrierMat = new THREE.MeshStandardMaterial({ color: 0xb8b4ab, roughness: 0.8 });
  for (let i = 0; i < 64; i++) {
    const a = (i / 64) * Math.PI * 2;
    const b = new THREE.Mesh(barrierGeo, barrierMat);
    b.position.set(Math.cos(a) * 58, 0.6, Math.sin(a) * 58);
    b.rotation.y = -a + Math.PI / 2;
    b.castShadow = b.receiveShadow = true;
    scene.add(b);
  }

  // Placeholder car: a painted box on four wheels.
  const car = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(1.9, 0.9, 4.4),
    new THREE.MeshPhysicalMaterial({ color: 0xd23a1e, metalness: 0.6, roughness: 0.35, clearcoat: 1 }),
  );
  body.position.y = 0.9;
  body.castShadow = true;
  car.add(body);
  const wheelGeo = new THREE.CylinderGeometry(0.38, 0.38, 0.3, 24).rotateZ(Math.PI / 2);
  const wheelMat = new THREE.MeshStandardMaterial({ color: 0x151515, roughness: 0.9 });
  for (const [x, z] of [[-1, 1.4], [1, 1.4], [-1, -1.4], [1, -1.4]] as const) {
    const w = new THREE.Mesh(wheelGeo, wheelMat);
    w.position.set(x, 0.38, z);
    w.castShadow = true;
    car.add(w);
  }
  scene.add(car);

  function resize() {
    const { clientWidth: w, clientHeight: h } = canvas;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  addEventListener('resize', resize);
  resize();

  renderer.setAnimationLoop((t) => {
    car.rotation.y = t * 0.0004;
    camera.lookAt(0, 1, 0);
    renderer.render(scene, camera);
  });
}
