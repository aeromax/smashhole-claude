import * as THREE from 'three';
import { cars, maps, names, physicsConfig } from '@smashhole/shared';
import { buildArena, createRenderer } from './render/arena.ts';
import { buildCarMesh } from './render/carMesh.ts';
import { CarCamera } from './camera.ts';
import { pollInput } from './input.ts';
import { GameAudio } from './audio.ts';
import { createWorld, initRapier } from './sim/world.ts';
import { Vehicle } from './sim/vehicle.ts';
import { connect } from './net.ts';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
document.title = names.name;
$('#title').textContent = names.name;
const status = $('#status');

const map = maps['the-pit'];
const carDef = cars['placeholder-sedan'];
const spawn = map.spawns[0]!;

const canvas = $<HTMLCanvasElement>('#scene');
const renderer = createRenderer(canvas);
const arena = buildArena(renderer, map);
const car = buildCarMesh(carDef);
arena.scene.add(car.root);
const cam = new CarCamera();

const R = await initRapier();
const { world, bales } = createWorld(R, map, physicsConfig);
const vehicle = new Vehicle(R, world, carDef, physicsConfig, spawn);

const audio = new GameAudio();
for (const ev of ['keydown', 'pointerdown', 'gamepadconnected'] as const) addEventListener(ev, () => audio.start(), { once: true });

connect(localStorage.getItem('nickname') ?? 'Idiot')
  .then((room) => {
    const show = () => { status.textContent = `${map.name} · online, ${room.state.players.size} in room`; };
    room.onStateChange(show);
    show();
  })
  .catch(() => { status.textContent = `${map.name} · offline`; });

function resize() {
  renderer.setSize(innerWidth, innerHeight, false);
  cam.resize(innerWidth / innerHeight);
}
addEventListener('resize', resize);
resize();

// Fixed 60 Hz physics, decoupled from rendering; visuals interpolate between the last two steps.
const dt = 1 / physicsConfig.fixedHz;
const prev = { p: new THREE.Vector3(), q: new THREE.Quaternion() };
const curr = { p: new THREE.Vector3(), q: new THREE.Quaternion() };
const snap = (s: typeof curr) => { s.p.copy(vehicle.body.translation()); s.q.copy(vehicle.body.rotation()); };
snap(curr);
let acc = 0, last = performance.now(), physicsMs = 0, fps = 60, debug = false;
const help = $('#help');
setTimeout(() => help.classList.add('faded'), 12000);

renderer.setAnimationLoop((now) => {
  const frameDt = Math.min(0.25, (now - last) / 1000);
  last = now;
  fps += (1 / Math.max(frameDt, 1e-4) - fps) * 0.05;
  const input = pollInput();
  if (input.cameraPressed) cam.cycle();
  if (input.debugPressed) { debug = !debug; $('#debug').hidden = !debug; }
  if (input.reset) vehicle.reset();

  const t0 = performance.now();
  acc += frameDt;
  let steps = 0;
  while (acc >= dt && steps < physicsConfig.maxStepsPerFrame) {
    prev.p.copy(curr.p); prev.q.copy(curr.q);
    vehicle.step(input, dt);
    world.step();
    snap(curr);
    acc -= dt;
    steps++;
  }
  if (steps === physicsConfig.maxStepsPerFrame) acc = 0;
  if (steps) physicsMs = (performance.now() - t0) / steps;
  if (vehicle.position[1] < -20) { vehicle.place(spawn.position, spawn.yaw); snap(curr); prev.p.copy(curr.p); prev.q.copy(curr.q); }

  const alpha = acc / dt;
  car.root.position.lerpVectors(prev.p, curr.p, alpha);
  car.root.quaternion.slerpQuaternions(prev.q, curr.q, alpha);
  car.root.updateMatrixWorld();
  carDef.wheels.forEach((w, i) => {
    const { pivot, spin } = car.wheels[i]!;
    const susp = vehicle.controller.wheelSuspensionLength(i) ?? 0;
    pivot.position.set(w.position[0], w.position[1] - susp, w.position[2]);
    pivot.rotation.y = vehicle.controller.wheelSteering(i) ?? 0;
    spin.rotation.x = vehicle.controller.wheelRotation(i) ?? 0;
  });
  bales.forEach((b, i) => { arena.bales[i]!.position.copy(b.translation()); arena.bales[i]!.quaternion.copy(b.rotation()); });
  // Keep the shadow camera centred on the player.
  arena.sun.target.position.copy(car.root.position);
  arena.sun.position.copy(car.root.position).add(new THREE.Vector3(...[-60, 95, -70]));

  const speed = vehicle.speed;
  cam.update(frameDt, car.root, speed, input.lookBack);
  audio.update(vehicle.rpm, vehicle.throttleOut, input.horn);

  $('#speed').textContent = String(Math.round(Math.abs(speed) * 3.6));
  $('#gear').textContent = vehicle.reversing ? 'R' : String(vehicle.gear + 1);
  $('#rpm-fill').style.width = `${(vehicle.rpm / carDef.redlineRpm) * 100}%`;
  $('#hint').textContent = vehicle.canReset ? 'Stuck? Hold R to flip back over' : '';
  if (debug) {
    $('#debug').textContent = [
      `fps      ${fps.toFixed(0)}`,
      `physics  ${physicsMs.toFixed(2)} ms`,
      `bodies   ${world.bodies.len()}`,
      `draws    ${renderer.info.render.calls}`,
      `tris     ${renderer.info.render.triangles}`,
      `wheels   ${vehicle.wheelsOnGround}/4`,
      `reset cd ${vehicle.resetCooldown.toFixed(1)} s`,
    ].join('\n');
  }

  renderer.render(arena.scene, cam.camera);
});

// Dev/test hook: lets Playwright read live telemetry.
if (import.meta.env.DEV) Object.assign(window, { __smashhole: { vehicle, audio, fps: () => fps } });
