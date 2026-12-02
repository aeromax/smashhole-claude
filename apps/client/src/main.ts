import * as THREE from 'three';
import type { Room } from '@colyseus/sdk';
import {
  MSG, cars, damageConfig as D, decodeSnapshot, encodeSnapshot, graphicsConfig, maps, modesConfig, names, netConfig, packs, physicsConfig, pickLine,
  type GameEvent, type ImpactEvent,
} from '@smashhole/shared';
import { buildArena, createRenderer } from './render/arena.ts';
import { CarCamera } from './camera.ts';
import { pollInput, type FrameInput } from './input.ts';
import { GameAudio } from './audio.ts';
import { createWorld, initRapier } from './sim/world.ts';
import { NO_INPUT } from './sim/vehicle.ts';
import { Car, type GameCtx } from './car.ts';
import { Effects } from './vfx/effects.ts';
import { createPost } from './vfx/post.ts';
import { FireWall } from './vfx/fireWall.ts';
import { Debris } from './debris.ts';
import { drawDamage } from './hud.ts';
import { SnapshotBuffer } from './net/interp.ts';
import { connect, fetchServerInfo, fetchVoiceToken, roomCodeFromUrl } from './net/session.ts';
import { VoiceChat, type VoiceWorld } from './voice.ts';
import * as ui from './ui.ts';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
document.title = names.name;
$('#title').textContent = names.name;
const status = $('#status');

const map = maps['the-pit'];
const carDef = cars['placeholder-sedan'];

// ---- World ------------------------------------------------------------------------------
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
const fireWall = new FireWall(arena.scene, map, effects);
for (const ev of ['keydown', 'pointerdown', 'gamepadconnected'] as const) addEventListener(ev, () => audio.start(), { once: true });

function resize() {
  renderer.setSize(innerWidth, innerHeight, false);
  composer.setSize(innerWidth, innerHeight);
  cam.resize(innerWidth / innerHeight);
}
addEventListener('resize', resize);
resize();

// ---- Game state -------------------------------------------------------------------------
let room: Room | undefined;
let me = 'local';
let car: Car | undefined;
let husks: Car[] = [];
interface Remote { id: string; buffer: SnapshotBuffer; car?: Car; pending: ImpactEvent[] }
const remotes = new Map<string, Remote>();
let offlineRespawn = -1;
let wreckSentFor = -1;
let spectateIndex = 0;
let killCamTarget: string | null = null;
let voice: VoiceChat | undefined;
let voiceView: ui.VoiceView | undefined;
let micTesting = false;

// room.state has no players until the first patch arrives after joining.
const state = () => (room?.state as ui.MatchView | undefined)?.players ? (room!.state as ui.MatchView) : undefined;
const myPlayer = () => state()?.players.get(me);
const spawnFor = (slot: number) => map.spawns[slot % map.spawns.length]!;
const remoteByChassis = (c: { parent(): { handle: number } | null } | null) => {
  const h = c?.parent()?.handle;
  for (const r of remotes.values()) if (r.car && r.car.vehicle.body.handle === h) return r;
  return undefined;
};

function spawnLocal(life: number) {
  if (car) { if (car.wrecked) husks.push(car); else car.dispose(); }
  const p = myPlayer();
  car = new Car(ctx, carDef, spawnFor(p?.slot ?? 0), { id: me, life, color: p?.color });
  wreckSentFor = -1;
}

function removeRemote(r: Remote) {
  if (r.car) { if (r.car.wrecked) husks.push(r.car); else r.car.dispose(); }
  remotes.delete(r.id);
}

/** Apply an impact to whichever car it names (only if that car is on the same life). */
function applyNetImpact(ev: ImpactEvent) {
  const r = remotes.get(ev.carId);
  if (!r) return;
  if (r.car && r.car.life === ev.life) r.car.applyImpact(ev);
  else if (!r.car || ev.life > r.car.life) r.pending.push(ev);
}

function onGameEvent(e: GameEvent) {
  const st = state();
  const nick = (id: string | null) => (id ? st?.players.get(id)?.nickname ?? '???' : '');
  if (e.type === 'wreck') {
    const r = remotes.get(e.victim);
    if (r?.car && !r.car.wrecked) r.car.wreck(e.cause);
    const list = e.attacker ? packs.killfeed.crash : packs.killfeed[e.cause === 'crash' ? 'suicide' : e.cause];
    ui.killfeed(pickLine(list, 'filthy', { attacker: nick(e.attacker), victim: nick(e.victim) }));
    if (e.victim === me) {
      killCamTarget = e.attacker;
      const respawns = st?.mode !== 'derby' || st.phase !== 'playing';
      ui.banner(pickLine(respawns ? packs.taunts.respawn : packs.taunts.spectate), 3000);
    }
  } else if (e.type === 'roundStart') ui.banner(`Round ${e.round}`, 1500);
  else if (e.type === 'roundEnd') ui.banner(e.winner ? `${nick(e.winner)} wins round ${e.round}` : 'Nobody wins. Classic.', modesConfig.roundEndSeconds * 1000);
}

async function join() {
  const info = await fetchServerInfo();
  if (!info) {
    status.textContent = `${map.name} · offline (server unreachable)`;
    spawnLocal(0);
    return;
  }
  let error: string | undefined;
  let password: string;
  for (;;) {
    const code = roomCodeFromUrl();
    const form = await ui.showJoin({ code, passwordRequired: info.passwordRequired, error });
    password = form.password;
    try {
      room = await connect(code, form.nickname, form.password);
      break;
    } catch (e) {
      error = /password/i.test(String(e)) ? 'Wrong password.' : code ? `Couldn't join ${code}. Maybe it ended? Leave the code off to start a new room.` : String(e);
      if (code && !/password/i.test(String(e))) history.replaceState(null, '', '/');
    }
  }
  me = room.sessionId;
  status.textContent = `${map.name} · room ${room.roomId}`;
  room.onMessage(MSG.snapshot, (bytes: Uint8Array) => {
    const s = decodeSnapshot(bytes, 1);
    const id = [...(state()?.players.entries() ?? [])].find(([, p]) => p.slot === bytes[0])?.[0];
    if (!s || !id || id === me) return;
    let r = remotes.get(id);
    if (!r) remotes.set(id, (r = { id, buffer: new SnapshotBuffer(), pending: [] }));
    if (r.car && s.life !== r.car.life) { if (r.car.wrecked) husks.push(r.car); else r.car.dispose(); r.car = undefined; r.buffer = new SnapshotBuffer(); }
    r.buffer.push(s, performance.now());
    if (!r.car) {
      const p = state()?.players.get(id);
      r.car = new Car(ctx, carDef, { position: s.pos, yaw: 0 }, { id, life: s.life, remote: true, color: p?.color });
      for (const ev of r.pending.filter((e) => e.life === s.life)) r.car.applyImpact(ev);
      r.pending = r.pending.filter((e) => e.life > s.life);
    }
  });
  room.onMessage(MSG.impact, (ev: ImpactEvent) => applyNetImpact(ev));
  room.onMessage(MSG.impactLog, (log: Record<string, ImpactEvent[]>) => {
    for (const [id, evs] of Object.entries(log)) {
      if (!remotes.has(id)) remotes.set(id, { id, buffer: new SnapshotBuffer(), pending: [] });
      for (const ev of evs) applyNetImpact(ev);
    }
  });
  room.onMessage(MSG.gameEvent, (e: GameEvent) => onGameEvent(e));
  room.onLeave(() => { status.textContent = `${map.name} · disconnected — reload to rejoin`; });
  while (!myPlayer()) await new Promise((r) => setTimeout(r, 30)); // first state patch
  spawnLocal(myPlayer()!.life);
  // Voice: token from our server, then LiveKit (the mic prompt appears here, as the spec's join flow says).
  voiceView = { enabled: false, error: info.voice ? 'Connecting voice…' : 'Voice is off on this server.', mode: 'open', muted: new Set(), speaking: new Set(), testing: false, level: 0 };
  if (info.voice) {
    try {
      const { token, url } = await fetchVoiceToken(room.roomId, me, password);
      voice = new VoiceChat(audio);
      await voice.connect(url, token);
    } catch (e) {
      voiceView.error = `Voice unavailable: ${e instanceof Error ? e.message : String(e)}`;
      voice?.disconnect();
      voice = undefined;
    }
  }
}
void join();

const lobby: ui.LobbyHandlers = {
  color: (c) => { localStorage.setItem('color', c); room?.send(MSG.setup, { color: c }); },
  ready: (r) => room?.send(MSG.setup, { ready: r }),
  start: (mode) => room?.send(MSG.host, { action: 'start', mode }),
  mute: (id) => { if (!voice) return; if (voice.muted.has(id)) voice.muted.delete(id); else voice.muted.add(id); },
  micMode: (m) => voice?.setMode(m),
  micTest: (on) => { micTesting = on; voice?.micTest(on); },
};

const voiceWorld: VoiceWorld = {
  positionOf: (id) => {
    const c = remotes.get(id)?.car;
    if (!c) return null;
    return c.ragdoll?.airborne() ? new THREE.Vector3().copy(c.ragdoll.torso.translation()) : c.root.position;
  },
  radioOnly: (id) => { const p = state()?.players.get(id); return !!p && !p.alive; },
  burning: (id) => { const c = remotes.get(id)?.car; return !!c && !c.wrecked && (100 * c.engine.health) / c.engine.maxHealth < D.engine.fireBelow; },
};

// ---- Fixed step -------------------------------------------------------------------------
const dt = 1 / physicsConfig.fixedHz;
const queue = new R.EventQueue(true);
const pt = new THREE.Vector3(), dir = new THREE.Vector3();
let scrape = 0, sparkCooldown = 0, slowmo = 0;
const boostCooldown = new Map<string, number>();

function step(input: FrameInput) {
  const now = performance.now();
  for (const r of remotes.values()) {
    const pose = r.buffer.sample(now);
    if (pose && r.car) r.car.driveRemote(pose);
  }
  car?.vehicle.step(input, dt);
  for (const h of husks) if (!h.remote) h.vehicle.step(NO_INPUT, dt);
  world.step(queue);

  let best: { impulse: number; point: THREE.Vector3; dir: THREE.Vector3; attacker: string | null } | null = null;
  scrape *= 0.85;
  queue.drainContactForceEvents((e) => {
    if (!car) return;
    const c1 = world.getCollider(e.collider1()), c2 = world.getCollider(e.collider2());
    if (!c1 || !c2 || !(car.isChassis(c1) || car.isChassis(c2))) return;
    const other = car.isChassis(c1) ? c2 : c1;
    const remote = remoteByChassis(other);
    const impulse = e.totalForceMagnitude() * dt;
    let found = false;
    world.contactPair(c1, c2, (m) => { const p = m.numSolverContacts() > 0 ? m.solverContactPoint(0) : null; if (!found && p) { pt.copy(p); found = true; } });
    if (!found) pt.copy(car.vehicle.body.translation());
    dir.copy(e.maxForceDirection());
    if (remote?.car) {
      car.lastAttacker = remote.id;
      // Collision boost: remote cars are kinematic here, so add the shove their mass and closing speed deserve.
      const cd = boostCooldown.get(remote.id) ?? 0;
      const rv = remote.car.remotePose?.vel ?? [0, 0, 0];
      const away = new THREE.Vector3().copy(car.vehicle.body.translation()).sub(remote.car.vehicle.body.translation()).setY(0).normalize();
      const closing = rv[0] * away.x + rv[2] * away.z;
      if (now > cd && closing > 1) {
        const k = netConfig.remoteHitBoost * closing * carDef.mass;
        car.vehicle.body.applyImpulse({ x: away.x * k, y: k * 0.15, z: away.z * k }, true);
        boostCooldown.set(remote.id, now + 300);
      }
    }
    if (impulse >= D.minImpulse) {
      if (!best || impulse > best.impulse) best = { impulse, point: pt.clone(), dir: dir.clone(), attacker: remote?.id ?? null };
    } else if (impulse >= D.scrape.minImpulse && Math.abs(car.vehicle.speed) > D.scrape.minSpeed) {
      scrape = Math.max(scrape, Math.min(1, impulse / D.minImpulse) + 0.15);
      if (sparkCooldown <= 0) { effects.sparks(pt, new THREE.Vector3(0, 1, 0).add(dir.clone().multiplyScalar(-0.5)), 8); sparkCooldown = 0.06; }
    }
  });
  const b = best as { impulse: number; point: THREE.Vector3; dir: THREE.Vector3; attacker: string | null } | null;
  if (b && car && !car.wrecked) {
    // Rule one: the victim decides its own damage, then tells everyone.
    if (b.attacker) car.lastAttacker = b.attacker;
    else if (car.lastAttacker && !remotes.has(car.lastAttacker)) car.lastAttacker = null;
    const ev = car.impactFromContact(b.point, b.dir, b.impulse);
    if (!b.attacker) ev.attackerId = null;
    car.applyImpact(ev);
    room?.send(MSG.impact, ev);
    effects.sparks(b.point, b.dir.clone().negate(), Math.min(60, 10 + b.impulse / 600));
    if (b.impulse > D.slowmo.impulse) slowmo = D.slowmo.seconds;
  }
  car?.snapshot();
  for (const r of remotes.values()) r.car?.snapshot();
  for (const h of husks) h.snapshot();
}

// ---- Frame loop -------------------------------------------------------------------------
let acc = 0, last = performance.now(), physicsMs = 0, fps = 60, debug = false, sendIn = 0, hpIn = 0, burnIn = 0, seq = 0, orbit = 0;
const help = $('#help');
setTimeout(() => help.classList.add('faded'), 12000);

renderer.setAnimationLoop((now) => {
  const realDt = Math.min(0.25, (now - last) / 1000);
  last = now;
  fps += (1 / Math.max(realDt, 1e-4) - fps) * 0.05;
  const frameDt = slowmo > 0 ? realDt * D.slowmo.timeScale : realDt;
  slowmo = Math.max(0, slowmo - realDt);
  sparkCooldown -= frameDt;
  const st = state();
  const mine = myPlayer();

  // Server-driven respawns: a new life number means a fresh car.
  if (mine && car && mine.life !== car.life) spawnLocal(mine.life);
  if (!room && car?.wrecked) {
    if (offlineRespawn < 0) offlineRespawn = modesConfig['free-roam'].respawnSeconds;
    offlineRespawn -= realDt;
    if (offlineRespawn < 0) spawnLocal(car.life + 1);
  }
  for (const r of remotes.values()) if (r.car && !st?.players.has(r.id)) removeRemote(r);

  const raw = pollInput();
  const locked = st && (st.phase === 'countdown' || st.phase === 'roundEnd' || st.phase === 'results');
  const input: FrameInput = locked || !car || car.wrecked ? { ...raw, ...NO_INPUT, brake: locked ? 1 : 0 } : raw;
  if (raw.cameraPressed) cam.cycle();
  if (raw.debugPressed) { debug = !debug; $('#debug').hidden = !debug; }
  if (raw.reset && car && !car.wrecked && !locked) car.vehicle.reset();
  if (raw.spectate) spectateIndex += raw.spectate;

  const t0 = performance.now();
  acc += frameDt;
  let steps = 0;
  while (acc >= dt && steps < physicsConfig.maxStepsPerFrame) { step(input); acc -= dt; steps++; }
  if (steps === physicsConfig.maxStepsPerFrame) acc = 0;
  if (steps) physicsMs = (performance.now() - t0) / steps;

  if (car) {
    if (car.vehicle.position[1] < -20 && !car.wrecked) {
      if (st?.mode === 'derby' && st.phase === 'playing') car.wreck('fall');
      else { const s = spawnFor(mine?.slot ?? 0); car.vehicle.place(s.position, s.yaw); car.snapshot(); car.snapshot(); }
    }
    // Report our own wreck exactly once per life.
    if (car.wrecked && wreckSentFor !== car.life) { wreckSentFor = car.life; room?.send(MSG.wrecked, { life: car.life, cause: car.wreckCause ?? 'crash' }); }
    // Snapshots at 30 Hz.
    sendIn -= realDt;
    if (room && sendIn <= 0) {
      sendIn += 1 / netConfig.snapshotHz;
      if (sendIn < 0) sendIn = 0;
      const b = car.vehicle.body, c = car.vehicle.controller;
      const p = b.translation(), q = b.rotation(), v = b.linvel(), w = b.angvel();
      room.sendBytes(MSG.snapshot, encodeSnapshot({
        seq: seq++, time: performance.now(), life: car.life, pos: [p.x, p.y, p.z], rot: [q.x, q.y, q.z, q.w], vel: [v.x, v.y, v.z], angVel: [w.x, w.y, w.z],
        steer: car.vehicle.steer, throttle: car.vehicle.throttleOut, brake: input.brake, rpm: car.vehicle.rpm,
        wheelSpin: [0, 1, 2, 3].map((i) => c.wheelRotation(i) ?? 0) as [number, number, number, number],
        suspension: [0, 1, 2, 3].map((i) => c.wheelSuspensionLength(i) ?? 0) as [number, number, number, number],
      }));
    }
    hpIn -= realDt;
    if (room && hpIn <= 0) { hpIn = 1; room.send('hp', car.healthFraction); }
    // Derby fire wall: outside it, burn.
    const scale = st?.arenaScale ?? 1;
    burnIn -= realDt;
    if (!car.wrecked && scale < 1 && fireWall.outside(car.root.position, scale) && burnIn <= 0) {
      burnIn = 0.5;
      const ev = car.fireImpact(modesConfig.fireDamagePerSecond * 0.5);
      car.applyImpact(ev);
      room?.send(MSG.impact, ev);
    }
  }
  fireWall.update(realDt, st?.mode === 'derby' && st.phase === 'playing' ? st.arenaScale : 1);

  husks = husks.filter((h) => (h.wreckAge < D.huskSeconds ? true : (h.dispose(), false)));
  const alpha = acc / dt;
  car?.update(frameDt, alpha, input.handbrake);
  for (const r of remotes.values()) r.car?.update(frameDt, 1, false);
  for (const h of husks) h.update(frameDt, alpha, false);
  bales.forEach((b, i) => { arena.bales[i]!.position.copy(b.translation()); arena.bales[i]!.quaternion.copy(b.rotation()); });
  ctx.debris.update(frameDt);
  effects.update(frameDt);

  // Camera: own car, or spectate a living player when we're out for the round.
  const out = car?.wrecked && st?.mode === 'derby' && st.phase === 'playing' && !mine?.alive;
  const living = [...remotes.values()].filter((r) => r.car && !r.car.wrecked);
  const killer = killCamTarget ? remotes.get(killCamTarget)?.car : undefined;
  const target = out ? (living.length ? living[((spectateIndex % living.length) + living.length) % living.length]!.car! : killer ?? car) : car;
  if (target) {
    const focus = target.root;
    arena.sun.target.position.copy(focus.position);
    arena.sun.position.copy(focus.position).add(new THREE.Vector3(-60, 95, -70));
    cam.update(realDt, focus, target === car && !car.wrecked ? car.vehicle.speed : 0, input.lookBack, effects.shake);
  } else {
    orbit += realDt * 0.08; // waiting to join: slow orbit of the bowl
    cam.camera.position.set(Math.cos(orbit) * 70, 26, Math.sin(orbit) * 50);
    cam.camera.lookAt(0, 0, 0);
  }
  // Keep the camera out of walls: pull it in along a ray from the focus.
  if (target) {
    const from = target.root.position.clone().setY(target.root.position.y + 1);
    const to = cam.camera.position.clone().sub(from);
    const len = to.length();
    if (len > 0.01) {
      const hit = world.castRay(new R.Ray(from, to.normalize()), len, true, R.QueryFilterFlags.EXCLUDE_DYNAMIC);
      if (hit) cam.camera.position.copy(from).addScaledVector(to, Math.max(0.2, hit.timeOfImpact - graphicsConfig.cameraClearance));
    }
  }
  audio.listen(cam.camera);
  audio.update(car && !car.wrecked ? car.vehicle.rpm : 0, car?.vehicle.throttleOut ?? 0, raw.horn && !!car && !car.wrecked, scrape);

  // HUD
  const speed = car?.vehicle.speed ?? 0;
  $('#speed').textContent = String(Math.round(Math.abs(speed) * 3.6));
  $('#gear').textContent = car?.vehicle.reversing ? 'R' : String((car?.vehicle.gear ?? 0) + 1);
  $('#rpm-fill').style.width = `${((car?.vehicle.rpm ?? 0) / carDef.redlineRpm) * 100}%`;
  $('#hint').textContent = !car ? ''
    : st?.phase === 'countdown' ? String(Math.ceil(st.timeLeft) || 'GO')
      : out ? `Spectating${living.length > 1 ? ' · ←/→ to switch' : ''}`
        : car.wrecked ? (room ? 'WRECKED' : `WRECKED · back in ${Math.max(0, Math.ceil(offlineRespawn))}`)
          : car.fuse !== null ? `ENGINE FUSE ${car.fuse.toFixed(1)}s`
            : scaleWarning(st, car) ?? (car.vehicle.canReset ? 'Stuck? Hold R to flip back over' : '');
  if (car) drawDamage($<HTMLCanvasElement>('#damage'), car);
  if (voice) {
    voice.update(raw.pushToTalk, raw.radio, !!car?.wrecked || mine?.alive === false, voiceWorld);
    voiceView = { enabled: true, error: '', mode: voice.mode, muted: voice.muted, speaking: voice.speaking, testing: micTesting, level: voice.micLevel };
  }
  if (st && room) {
    ui.renderLobby(st, me, room.roomId, lobby, voiceView);
    ui.renderModeBar(st);
    ui.renderResults(st, me);
    ui.renderScoreboard(st, me, raw.scoreboard, voiceView, lobby.mute);
    ui.renderTalking(st, me, voiceView);
  }
  if (debug) {
    $('#debug').textContent = [
      `fps      ${fps.toFixed(0)}`,
      `physics  ${physicsMs.toFixed(2)} ms`,
      `bodies   ${world.bodies.len()}`,
      `debris   ${ctx.debris.count}`,
      `draws    ${renderer.info.render.calls}`,
      `tris     ${renderer.info.render.triangles}`,
      `remotes  ${[...remotes.values()].filter((r) => r.car).length}`,
      `quality  ${composer.quality}`,
    ].join('\n');
  }
  renderer.info.reset();
  composer.render(frameDt, realDt);
});

function scaleWarning(st: ui.MatchView | undefined, c: Car) {
  return st && st.arenaScale < 1 && fireWall.outside(c.root.position, st.arenaScale) ? 'GET INSIDE THE FIRE WALL' : undefined;
}

// Dev/test hook: lets Playwright read live telemetry.
if (import.meta.env.DEV) {
  Object.assign(window, { __smashhole: {
    get car() { return car; }, get vehicle() { return car?.vehicle; }, get room() { return room; }, get voice() { return voice; }, remotes, audio, effects, world, fps: () => fps,
  } });
}
