import * as THREE from 'three';
import type { GarageCar } from './carAsset.ts';
import { carStats } from './carStats.ts';
import { openPicker } from './picker.ts';
import { buildCarView } from './render/carView.ts';
import { currentUnits } from './settingsUi.ts';

const weight = (kg: number) => (currentUnits() === 'imperial' ? `${Math.round(kg * 2.20462).toLocaleString('en-US')} lb` : `${kg.toLocaleString('en-US')} kg`);
const bar = (label: string, v: number) => `<div class="stat"><span>${label}</span><div class="bar" role="meter" aria-label="${label}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(v * 100)}"><i style="width:${Math.round(v * 100)}%"></i></div></div>`;

/** Full-screen car picker: flip through the garage, see a turning model and its stats. Resolves the chosen id, or null. */
export function openGallery(garage: GarageCar[], current: string, paint: string, step = ''): Promise<string | null> {
  const cars = [...garage].sort((a, b) => a.def.name.localeCompare(b.def.name));
  const byId = new Map(cars.map((c) => [c.def.id, c]));
  const stats = carStats(cars.map((c) => c.def));

  // Its own small renderer, so the preview doesn't fight the game's post-processing.
  const canvas = document.createElement('canvas');
  canvas.width = 960;
  canvas.height = 540;
  canvas.setAttribute('aria-hidden', 'true');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(2, devicePixelRatio));
  renderer.setSize(canvas.width, canvas.height, false);
  const scene = new THREE.Scene();
  const sun = new THREE.DirectionalLight(0xffffff, 2.5);
  sun.position.set(4, 6, 3);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 2), sun);
  const camera = new THREE.PerspectiveCamera(30, canvas.width / canvas.height, 0.1, 100);
  const turntable = new THREE.Group();
  scene.add(turntable);
  const place = (c: GarageCar) => {
    turntable.clear();
    const view = buildCarView(c.def, paint || c.def.paintColor, c.asset);
    const box = new THREE.Box3().setFromObject(view.root);
    view.root.position.sub(box.getCenter(new THREE.Vector3()));
    turntable.add(view.root);
    const r = box.getSize(new THREE.Vector3()).length() / 2;
    camera.position.set(0, r * 0.45, r / Math.tan(THREE.MathUtils.degToRad(15)) * 0.9);
    camera.lookAt(0, 0, 0);
  };

  // Thumbnails: each car once, three-quarter view, off the same renderer.
  turntable.rotation.y = -0.7;
  const thumbs = new Map(cars.map((c) => { place(c); renderer.render(scene, camera); return [c.def.id, canvas.toDataURL('image/webp', 0.7)]; }));

  return openPicker({
    title: 'Choose car',
    step,
    initial: current,
    items: cars.map(({ def }) => ({ id: def.id, name: def.name, blurb: def.blurb, image: thumbs.get(def.id) })),
    info: (it) => {
      const s = stats.get(it.id)!;
      return `<div class="nums"><div><b>${s.hp}</b><span>horsepower</span></div><div><b>${weight(s.kg)}</b><span>weight</span></div></div>
        ${bar('Toughness', s.toughness)}${bar('Handling', s.handling)}${bar('Acceleration', s.acceleration)}`;
    },
    stage: (host) => {
      host.append(canvas);
      let raf = 0;
      const spin = () => { turntable.rotation.y += 0.008; renderer.render(scene, camera); raf = requestAnimationFrame(spin); };
      spin();
      return {
        show: (it) => place(byId.get(it.id)!),
        dispose: () => { cancelAnimationFrame(raf); turntable.clear(); renderer.dispose(); renderer.forceContextLoss(); },
      };
    },
  });
}
