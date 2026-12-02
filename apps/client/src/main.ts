import * as THREE from 'three';
import { cars, damageConfig as D, graphicsConfig, maps, names, physicsConfig } from '@smashhole/shared';
import { buildArena, createRenderer } from './render/arena.ts';
import { CarCamera } from './camera.ts';
import { pollInput } from './input.ts';
import { GameAudio } from './audio.ts';
import { createWorld, initRapier } from './sim/world.ts';
import { NO_INPUT } from './sim/vehicle.ts';
import { Car, type GameCtx } from './car.ts';
import { Effects } from './vfx/effects.ts';
import { createPost } from './vfx/post.ts';
import { Debris } from './debris.ts';
import { drawDamage } from './hud.ts';
import { connect } from './net.ts';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
document.title = names.name;
$('#title').textContent = names.name;
const status = $('#status');

const map = maps['the-pit'];
const carDef = cars['placeholder-sedan'];

const renderer = createRenderer($<HTMLCanvasElement>('#scene'));
renderer.info.autoReset = false; // the composer renders several passes per frame
const arena = buildArena(renderer, map);
const cam = new CarCamera();
const composer = createPost(renderer, arena.scene, cam.camera, arena.sun);

const R = await initRapier();
const { world, bales } = createWorld(R, map, physicsConfig);
const audio = new GameAudio();
const effects = new Effects(arena.scene);
const ctx: GameCtx = { R, world, scene: arena.scene, effects, audio, debris: new Debris(world, arena.scene) };

let spawnIndex = 0;
const nextSpawn = () => map.spawns[spawnIndex++ % map.spawns.length]!;
let car = new Car(ctx, carDef, nextSpawn());
let husks: Car[] = [];
let respawnIn = -1;
const queue = new R.EventQueue(true);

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
  composer.setSize(innerWidth, innerHeight);
  cam.resize(innerWidth / innerHeight);
}
addEventListener('resize', resize);
resize();

const dt = 1 / physicsConfig.fixedHz;
const pt = new THREE.Vector3(), dir = new THREE.Vector3();
let acc = 0, last = performance.now(), physicsMs = 0, fps = 60, debug = false, slowmo = 0, scrape = 0, sparkCooldown = 0;
const help = $('#help');
setTimeout(() => help.classList.add('faded'), 12000);

/** One fixed physics step plus impact detection for the local car. */
function step(input: ReturnType<typeof pollInput>) {
  car.vehicle.step(input, dt);
  for (const h of husks) h.vehicle.step(NO_INPUT, dt);
  world.step(queue);

  let best: { impulse: number; point: THREE.Vector3; dir: THREE.Vector3 } | null = null;
  scrape *= 0.85;
  queue.drainContactForceEvents((e) => {
    const c1 = world.getCollider(e.collider1()), c2 = world.getCollider(e.collider2());
    if (!c1 || !c2 || !(car.isChassis(c1) || car.isChassis(c2))) return;
    const impulse = e.totalForceMagnitude() * dt;
    let found = false;
    world.contactPair(c1, c2, (m) => { const p = m.numSolverContacts() > 0 ? m.solverContactPoint(0) : null; if (!found && p) { pt.copy(p); found = true; } });
    if (!found) pt.copy(car.vehicle.body.translation());
    dir.copy(e.maxForceDirection());
    if (impulse >= D.minImpulse) {
      if (!best || impulse > best.impulse) best = { impulse, point: pt.clone(), dir: dir.clone() };
    } else if (impulse >= D.scrape.minImpulse && Math.abs(car.vehicle.speed) > D.scrape.minSpeed) {
      // Scraping: sparks and scrape audio, no damage.
      scrape = Math.max(scrape, Math.min(1, impulse / D.minImpulse) + 0.15);
      if (sparkCooldown <= 0) { effects.sparks(pt, new THREE.Vector3(0, 1, 0).add(dir.clone().multiplyScalar(-0.5)), 8); sparkCooldown = 0.06; }
    }
  });
  if (best && !car.wrecked) {
    const b = best as { impulse: number; point: THREE.Vector3; dir: THREE.Vector3 };
    car.applyImpact(car.impactFromContact(b.point, b.dir, b.impulse));
    effects.sparks(b.point, b.dir.clone().negate(), Math.min(60, 10 + b.impulse / 600));
    if (b.impulse > D.slowmo.impulse) slowmo = D.slowmo.seconds;
  }
  car.snapshot();
  for (const h of husks) h.snapshot();
}

renderer.setAnimationLoop((now) => {
  const realDt = Math.min(0.25, (now - last) / 1000);
  last = now;
  fps += (1 / Math.max(realDt, 1e-4) - fps) * 0.05;
  // Slow-mo flash: local time scale only.
  const frameDt = slowmo > 0 ? realDt * D.slowmo.timeScale : realDt;
  slowmo = Math.max(0, slowmo - realDt);
  sparkCooldown -= frameDt;

  const input = pollInput();
  if (input.cameraPressed) cam.cycle();
  if (input.debugPressed) { debug = !debug; $('#debug').hidden = !debug; }
  if (input.reset && !car.wrecked) car.vehicle.reset();

  const t0 = performance.now();
  acc += frameDt;
  let steps = 0;
  while (acc >= dt && steps < physicsConfig.maxStepsPerFrame) { step(input); acc -= dt; steps++; }
  if (steps === physicsConfig.maxStepsPerFrame) acc = 0;
  if (steps) physicsMs = (performance.now() - t0) / steps;
  if (car.vehicle.position[1] < -20) { const s = nextSpawn(); car.vehicle.place(s.position, s.yaw); car.snapshot(); car.snapshot(); }

  // Wreck -> respawn after a delay; the burning husk stays behind for a while.
  if (car.wrecked && respawnIn < 0) respawnIn = D.respawnSeconds;
  if (respawnIn >= 0) {
    respawnIn -= realDt;
    if (respawnIn < 0) { husks.push(car); car = new Car(ctx, carDef, nextSpawn()); }
  }
  husks = husks.filter((h) => (h.wreckAge < D.huskSeconds ? true : (h.dispose(), false)));

  const alpha = acc / dt;
  car.update(frameDt, alpha, input.handbrake);
  for (const h of husks) h.update(frameDt, alpha, false);
  bales.forEach((b, i) => { arena.bales[i]!.position.copy(b.translation()); arena.bales[i]!.quaternion.copy(b.rotation()); });
  ctx.debris.update(frameDt);
  effects.update(frameDt);
  arena.sun.target.position.copy(car.root.position);
  arena.sun.position.copy(car.root.position).add(new THREE.Vector3(-60, 95, -70));

  const speed = car.vehicle.speed;
  cam.update(realDt, car.root, car.wrecked ? 0 : speed, input.lookBack, effects.shake);
  // Keep the camera out of walls: pull it in along a ray from the car.
  const from = car.root.position.clone().setY(car.root.position.y + 1);
  const to = cam.camera.position.clone().sub(from);
  const len = to.length();
  if (len > 0.01) {
    const hit = world.castRay(new R.Ray(from, to.normalize()), len, true, R.QueryFilterFlags.EXCLUDE_DYNAMIC);
    if (hit) cam.camera.position.copy(from).addScaledVector(to, Math.max(0.2, hit.timeOfImpact - graphicsConfig.cameraClearance));
  }
  audio.listen(cam.camera);
  audio.update(car.wrecked ? 0 : car.vehicle.rpm, car.vehicle.throttleOut, input.horn, scrape);

  $('#speed').textContent = String(Math.round(Math.abs(speed) * 3.6));
  $('#gear').textContent = car.vehicle.reversing ? 'R' : String(car.vehicle.gear + 1);
  $('#rpm-fill').style.width = `${(car.vehicle.rpm / carDef.redlineRpm) * 100}%`;
  $('#hint').textContent = car.wrecked ? `WRECKED · back in ${Math.max(0, Math.ceil(respawnIn))}`
    : car.fuse !== null ? `ENGINE FUSE ${car.fuse.toFixed(1)}s`
      : car.vehicle.canReset ? 'Stuck? Hold R to flip back over' : '';
  drawDamage($<HTMLCanvasElement>('#damage'), car);
  if (debug) {
    $('#debug').textContent = [
      `fps      ${fps.toFixed(0)}`,
      `physics  ${physicsMs.toFixed(2)} ms`,
      `bodies   ${world.bodies.len()}`,
      `debris   ${ctx.debris.count}`,
      `draws    ${renderer.info.render.calls}`,
      `tris     ${renderer.info.render.triangles}`,
      `wheels   ${car.vehicle.wheelsOnGround}/4`,
      `quality  ${composer.quality}`,
    ].join('\n');
  }

  renderer.info.reset();
  composer.render(frameDt, realDt);
});

// Dev/test hook: lets Playwright read live telemetry.
if (import.meta.env.DEV) Object.assign(window, { __smashhole: { get car() { return car; }, get vehicle() { return car.vehicle; }, audio, effects, world, fps: () => fps } });
