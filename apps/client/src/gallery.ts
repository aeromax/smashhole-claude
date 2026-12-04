import * as THREE from 'three';
import type { GarageCar } from './carAsset.ts';
import { carStats } from './carStats.ts';
import { buildCarView } from './render/carView.ts';
import { currentUnits } from './settingsUi.ts';
import { esc } from './ui.ts';

const weight = (kg: number) => (currentUnits() === 'imperial' ? `${Math.round(kg * 2.20462).toLocaleString('en-US')} lb` : `${kg.toLocaleString('en-US')} kg`);
const bar = (label: string, v: number) => `<div class="stat"><span>${label}</span><div class="bar" role="meter" aria-label="${label}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(v * 100)}"><i style="width:${Math.round(v * 100)}%"></i></div></div>`;

/** Full-screen car picker: flip through the garage, see a turning model and its stats. Resolves the chosen id, or null. */
export function openGallery(garage: GarageCar[], current: string, paint: string): Promise<string | null> {
  const cars = [...garage].sort((a, b) => a.def.name.localeCompare(b.def.name));
  const stats = carStats(cars.map((c) => c.def));
  let i = Math.max(0, cars.findIndex((c) => c.def.id === current));

  const el = document.createElement('div');
  el.id = 'gallery';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Choose your car');
  el.innerHTML = `<h2>Garage</h2>
    <div class="stage"><button class="ghost flip" data-go="-1" aria-label="Previous car">‹</button><canvas width="560" height="300" aria-hidden="true"></canvas><button class="ghost flip" data-go="1" aria-label="Next car">›</button></div>
    <div class="card"></div>
    <div class="row"><button class="ghost" data-act="cancel">Back</button><button data-act="choose">Choose this car</button></div>`;
  document.body.append(el);
  const canvas = el.querySelector('canvas')!;

  // Its own small renderer, so the preview doesn't fight the game's post-processing.
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(2, devicePixelRatio));
  const scene = new THREE.Scene();
  const sun = new THREE.DirectionalLight(0xffffff, 2.5);
  sun.position.set(4, 6, 3);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 2), sun);
  const camera = new THREE.PerspectiveCamera(30, canvas.width / canvas.height, 0.1, 100);
  const turntable = new THREE.Group();
  scene.add(turntable);

  const show = () => {
    const { def, asset } = cars[i]!;
    const s = stats.get(def.id)!;
    turntable.clear();
    const view = buildCarView(def, paint || def.paintColor, asset);
    const box = new THREE.Box3().setFromObject(view.root);
    view.root.position.sub(box.getCenter(new THREE.Vector3()));
    turntable.add(view.root);
    const r = box.getSize(new THREE.Vector3()).length() / 2;
    camera.position.set(0, r * 0.55, r / Math.tan(THREE.MathUtils.degToRad(15)) * 0.95);
    camera.lookAt(0, 0, 0);
    el.querySelector('.card')!.innerHTML = `<h3>${esc(def.name)} <small>${i + 1} / ${cars.length}</small></h3>
      <p class="blurb">${esc(def.blurb)}</p>
      <div class="nums"><div><b>${s.hp}</b><span>horsepower</span></div><div><b>${weight(s.kg)}</b><span>weight</span></div></div>
      ${bar('Toughness', s.toughness)}${bar('Handling', s.handling)}${bar('Acceleration', s.acceleration)}`;
  };
  const go = (d: number) => { i = (i + d + cars.length) % cars.length; show(); };

  let raf = 0;
  const spin = () => { turntable.rotation.y += 0.008; renderer.render(scene, camera); raf = requestAnimationFrame(spin); };
  show();
  spin();
  el.querySelector<HTMLButtonElement>('[data-act=choose]')!.focus();

  return new Promise((resolve) => {
    const close = (id: string | null) => {
      cancelAnimationFrame(raf);
      removeEventListener('keydown', keys, true);
      turntable.clear();
      renderer.dispose();
      renderer.forceContextLoss();
      el.remove();
      resolve(id);
    };
    // Capture phase: arrows, Enter and Esc belong to the gallery while it's open, not to driving or settings.
    const keys = (e: KeyboardEvent) => {
      const act = ({ ArrowLeft: () => go(-1), ArrowRight: () => go(1), Enter: () => close(cars[i]!.def.id), Escape: () => close(null) } as Record<string, () => void>)[e.key];
      if (!act) return;
      e.preventDefault();
      e.stopPropagation();
      act();
    };
    addEventListener('keydown', keys, true);
    el.onclick = (e) => {
      const b = (e.target as HTMLElement).closest('button');
      if (b?.dataset.go) go(Number(b.dataset.go));
      else if (b?.dataset.act === 'choose') close(cars[i]!.def.id);
      else if (b?.dataset.act === 'cancel') close(null);
    };
  });
}
