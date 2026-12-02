import * as THREE from 'three';
import type { Room } from '@colyseus/sdk';
import {
  DEFAULT_CAR, LOBBY_MAP, MSG, cars, damageConfig as D, decodePropStates, decodeSnapshot, encodeSnapshot, graphicsConfig, maps, modesConfig, names, netConfig, packs, physicsConfig, pickLine, propsConfig,
  type GameEvent, type ImpactEvent, type MapDef, type PropBrokenMsg, type PropOwnerMsg, type PropsSnapshot, type Role,
} from '@smashhole/shared';
import { buildMapView, createScene, createRenderer, ringChunks } from './render/arena.ts';
import { CarCamera } from './camera.ts';
import { pollInput, type FrameInput } from './input.ts';
import { GameAudio } from './audio.ts';
import { buildMapPhysics, createWorld, initRapier } from './sim/world.ts';
import { yawQuat } from './sim/layout.ts';
import { ModeView } from './vfx/modeView.ts';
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
import { loadGarage } from './carAsset.ts';
import { endpoint } from './net/session.ts';
import { PropWorld, blast, loadPropAssets, type PropNet } from './props.ts';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
document.title = names.name;
$('#title').textContent = names.name;
const status = $('#status');

let map: MapDef = maps[LOBBY_MAP]!;

// ---- World ------------------------------------------------------------------------------
const renderer = createRenderer($<HTMLCanvasElement>('#scene'));
renderer.info.autoReset = false; // the composer renders several passes per frame
const arena = createScene(renderer);
const cam = new CarCamera();
const composer = createPost(renderer, arena.scene, cam.camera, arena.sun);
const [R, garage, propAssets] = await Promise.all([initRapier(), loadGarage(endpoint), loadPropAssets()]);
/** A player's car from the garage: their pick, else the default, else the bundled placeholder. */
const carFor = (id: string) => garage.get(state()?.players.get(id)?.car ?? '') ?? garage.get(DEFAULT_CAR) ?? { def: cars['placeholder-sedan'] };
const garageList = [...garage.values()].map(({ def }) => ({ id: def.id, name: def.name, blurb: def.blurb })).sort((a, b) => a.name.localeCompare(b.name));
const world = createWorld(R, physicsConfig);
const audio = new GameAudio();
const effects = new Effects(arena.scene);
const ctx: GameCtx = { R, world, scene: arena.scene, effects, audio, debris: new Debris(world, arena.scene) };
const fireWall = new FireWall(arena.scene, maps[LOBBY_MAP]!, effects); // only The Pit has a fire wall
const modeView = new ModeView(arena.scene, audio);

// ---- Map: one physics body + one render group, swapped when the room changes map --------
let mapPhys = buildMapPhysics(R, world, map);
let mapView = buildMapView(map);
let ringsStanding = map.plate?.rings ?? 0;
arena.scene.add(mapView.group);
/** The server's latest whole prop state; applied when its map is the one loaded. */
let propSnap: PropsSnapshot | undefined;
const propNet: PropNet = {
  me: () => me,
  send: (type, msg) => {
    if (room) room.send(type, msg);
    else if (type === MSG.propBreak) props.onBroken({ ...(msg as Omit<PropBrokenMsg, 'by'>), by: me }); // offline: be our own server
  },
  sendBytes: (type, bytes) => room?.sendBytes(type, bytes),
};
let props = buildProps();
function buildProps() {
  const p = new PropWorld(ctx, map, propAssets, propNet);
  p.onExplode = onExplode;
  arena.scene.add(p.group);
  if (propSnap?.mapId === map.id) p.applySnapshot(propSnap);
  return p;
}
function loadMap(id: string) {
  map = maps[id] ?? maps[LOBBY_MAP]!;
  mapPhys.dispose();
  props.dispose();
  mapView.group.removeFromParent();
  mapPhys = buildMapPhysics(R, world, map);
  mapView = buildMapView(map);
  ringsStanding = map.plate?.rings ?? 0;
  arena.scene.add(mapView.group);
  props = buildProps();
  status.textContent = `${map.name}${room ? ` · room ${room.roomId}` : ''}`;
}
/** A prop exploded: shove everything nearby, and the local car takes the hit (credited to whoever set it off). */
function onExplode(at: THREE.Vector3, ex: { radius: number; impulse: number }, by: string | null) {
  blast(world, at, ex.radius, ex.impulse, D.explosion.upwardBias);
  if (by === me) props.claimNear(at, ex.radius);
  if (!car || car.wrecked) return;
  const p = car.root.position.clone();
  const d = p.distanceTo(at);
  const impulse = (1 - d / ex.radius) * ex.impulse * 1.5;
  if (d >= ex.radius || impulse < D.minImpulse) return;
  const away = p.clone().sub(at).normalize();
  const ev = car.impactFromContact(p.clone().addScaledVector(away, -1), away, impulse);
  ev.attackerId = by && by !== me && remotes.has(by) ? by : null;
  car.applyImpact(ev);
  room?.send(MSG.impact, ev);
}
ctx.debris.others = () => props.awakeCount() + husks.length + 1;
/** Sumo: drop The Plate's outer rings down to `left`, as falling chunks. */
function crumbleTo(left: number) {
  while (ringsStanding > left) {
    const i = --ringsStanding;
    for (const c of mapPhys.rings[i]!) world.removeCollider(c, true);
    const mesh = mapView.rings[i]!;
    mesh.visible = false;
    for (const { seg, mesh: chunk } of ringChunks(map, i, (mesh.material as THREE.MeshStandardMaterial).color)) {
      const body = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(...seg.center).setRotation(yawQuat(seg.yaw))
        .setLinvel((Math.random() - 0.5) * 2, -1 - Math.random() * 3, (Math.random() - 0.5) * 2)
        .setAngvel({ x: (Math.random() - 0.5) * 1.5, y: 0, z: (Math.random() - 0.5) * 1.5 }));
      world.createCollider(R.ColliderDesc.cuboid(...seg.half).setDensity(400), body);
      ctx.debris.add(body, chunk, 6);
    }
    effects.shake = Math.max(effects.shake, 0.6);
    audio.explosion(new THREE.Vector3(0, -2, 0));
  }
}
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
const roleOf = (id: string) => (state()?.players.get(id)?.role ?? '') as Role;
/** Modes where a wrecked car comes back; elsewhere it's out for the round. */
const respawning = (st: ui.MatchView | undefined) => !st || st.phase !== 'playing' || ['free-roam', 'ctf', 'juggernaut', 'infection', 'wreck-the-world', 'insurance-fraud'].includes(st.mode);
/** Mass, torque and top-speed multipliers for a car in the current mode. */
function scalesFor(id: string): [number, number, number] {
  const st = state();
  if (st?.phase !== 'playing') return [1, 1, 1];
  const role = roleOf(id);
  const M = modesConfig;
  if (st.mode === 'sumo') return [M.sumo.massScale, M.sumo.massScale, 1];
  if (role === 'jugg') return [M.juggernaut.massScale, M.juggernaut.torqueScale, 1];
  if (role === 'infected') return [M.infection.massScale, M.infection.massScale, 1];
  if (role === 'carrier') return [1, 1, M.ctf.carrierSpeedScale];
  return [1, 1, 1];
}
/** Sumo halves damage; the Juggernaut has 3x health. Applied by the victim before sending, so every client dents the same. */
function damageScale(): number {
  const st = state();
  if (st?.phase !== 'playing') return 1;
  if (st.mode === 'sumo') return modesConfig.sumo.damageScale;
  return roleOf(me) === 'jugg' ? 1 / modesConfig.juggernaut.healthScale : 1;
}
const CLAIM_MODES = new Set(['ctf', 'hot-potato', 'infection']);
const claimImpulse = Math.min(modesConfig.ctf.flagStealImpulse, modesConfig['hot-potato'].bombPassImpulse, modesConfig.infection.infectImpulse);
const claimCooldown = new Map<string, number>();
const remoteByChassis = (c: { parent(): { handle: number } | null } | null) => {
  const h = c?.parent()?.handle;
  for (const r of remotes.values()) if (r.car && r.car.vehicle.body.handle === h) return r;
  return undefined;
};

function spawnLocal(life: number) {
  if (car) { if (car.wrecked) husks.push(car); else car.dispose(); }
  const p = myPlayer();
  const pick = carFor(me);
  car = new Car(ctx, pick.def, spawnFor(p?.slot ?? 0), { id: me, life, color: p?.color, asset: pick.asset });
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
    if (e.victim === me && car && !car.wrecked) car.wreck(e.cause); // server-side wrecks (the bomb)
    const list = e.attacker ? packs.killfeed.crash : packs.killfeed[e.cause === 'crash' ? 'suicide' : e.cause];
    ui.killfeed(pickLine(list, 'filthy', { attacker: nick(e.attacker), victim: nick(e.victim) }));
    if (e.victim === me) {
      killCamTarget = e.attacker;
      const respawns = respawning(st);
      ui.banner(pickLine(respawns ? packs.taunts.respawn : packs.taunts.spectate), 3000);
    }
  } else if (e.type === 'roundStart') ui.banner(st && st.rounds > 1 ? `Round ${e.round}` : ui.modeName(st?.mode ?? ''), 1500);
  else if (e.type === 'roundEnd') {
    const who = e.winner ? `${nick(e.winner)} wins${st && st.rounds > 1 ? ` round ${e.round}` : ''}` : 'Nobody wins. Classic.';
    ui.banner(e.text ? `${e.text} · ${who}` : who, modesConfig.roundEndSeconds * 1000);
  } else if (e.type === 'transfer') {
    // Steals and passes name the taker as {attacker}; an infection names the infector. First bomb / patient zero get no line.
    const who = e.what === 'infect' ? { attacker: nick(e.from), victim: nick(e.to) }
      : e.what === 'flagDrop' ? { attacker: '', victim: nick(e.from) } : { attacker: nick(e.to), victim: nick(e.from) };
    if ((e.what !== 'bombPass' && e.what !== 'infect') || e.from) ui.killfeed(pickLine(packs.killfeed[e.what], 'filthy', who));
    if (e.to === me) ui.banner(({ flagGrab: 'You have the flag. Run!', flagSteal: 'You stole the flag!', bombPass: 'YOU HAVE THE BOMB. Ram someone!', infect: 'You are infected. Spread it.', jugg: 'You are the Juggernaut!', flagDrop: '' })[e.what], 2000);
  } else if (e.type === 'crumble') ui.banner(e.ringsLeft ? 'The outer ring is going!' : 'Last ring. Nowhere to run.', 1500);
  else if (e.type === 'bill') { if (e.by === me) ui.money(e.amount, e.mult); }
  else if (e.type === 'claim') {
    if (e.victim === me) ui.claimForm(e.amount, nick(e.attacker), packs.claims);
    else ui.killfeed(`${nick(e.victim)} filed a ${ui.dollars(e.amount)} claim against ${nick(e.attacker)}`);
  } else if (e.type === 'strike') ui.banner(`${e.by === me ? 'You' : nick(e.by)} bowled a STRIKE! +${ui.dollars(e.amount)}`, 2500);
}

async function join() {
  const info = await fetchServerInfo();
  if (!info) {
    status.textContent = `${map.name} · offline (server unreachable)`;
    spawnLocal(0);
    return;
  }
  let error: string | undefined;
  for (;;) {
    const code = roomCodeFromUrl();
    const form = await ui.showJoin({ code, passwordRequired: info.passwordRequired, error });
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
      const pick = carFor(id);
      r.car = new Car(ctx, pick.def, { position: s.pos, yaw: 0 }, { id, life: s.life, remote: true, color: p?.color, asset: pick.asset });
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
  room.onMessage(MSG.props, (s: PropsSnapshot) => { propSnap = s; if (s.mapId === map.id) { props.dispose(); props = buildProps(); } });
  room.onMessage(MSG.propOwn, (m: PropOwnerMsg) => props.setOwner(m));
  room.onMessage(MSG.propState, (bytes: Uint8Array) => { const list = decodePropStates(bytes); if (list) props.onStates(list); });
  room.onMessage(MSG.propBreak, (m: PropBrokenMsg) => props.onBroken(m));
  room.onLeave(() => { status.textContent = `${map.name} · disconnected — reload to rejoin`; });
  while (!myPlayer()) await new Promise((r) => setTimeout(r, 30)); // first state patch
  spawnLocal(myPlayer()!.life);
  // Voice: token from our server, then LiveKit (the mic prompt appears here, as the spec's join flow says).
  voiceView = { enabled: false, error: info.voice ? 'Connecting voice…' : 'Voice is off on this server.', mode: 'open', muted: new Set(), speaking: new Set(), testing: false, level: 0 };
  if (info.voice) {
    try {
      const { token, url } = await fetchVoiceToken(room);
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
  car: (id) => { localStorage.setItem('car', id); room?.send(MSG.setup, { car: id }); },
  ready: (r) => room?.send(MSG.setup, { ready: r }),
  start: (mode) => room?.send(MSG.host, { action: 'start', mode }),
  map: (id) => room?.send(MSG.host, { action: 'map', map: id }),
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
  const chassis = car && !car.wrecked ? Array.from({ length: car.vehicle.body.numColliders() }, (_, i) => car!.vehicle.body.collider(i)) : [];
  props.beforeStep(chassis);
  const before = car ? { ...car.vehicle.body.linvel() } : null;
  let brokeThrough = false;
  world.step(queue);

  let best: { impulse: number; point: THREE.Vector3; dir: THREE.Vector3; attacker: string | null } | null = null;
  scrape *= 0.85;
  queue.drainContactForceEvents((e) => {
    if (!car) return;
    const c1 = world.getCollider(e.collider1()), c2 = world.getCollider(e.collider2());
    if (!c1 || !c2 || !(car.isChassis(c1) || car.isChassis(c2))) return;
    const other = car.isChassis(c1) ? c2 : c1;
    const remote = remoteByChassis(other);
    let impulse = e.totalForceMagnitude() * dt;
    const prop = props.propOf(other);
    if (prop && before) {
      const heading = new THREE.Vector3(before.x, 0, before.z);
      if (props.touch(prop, impulse, heading.lengthSq() > 1 ? heading.normalize() : new THREE.Vector3().copy(e.maxForceDirection()))) brokeThrough = true;
    }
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
        const k = netConfig.remoteHitBoost * closing * remote.car.def.mass * scalesFor(remote.id)[0];
        car.vehicle.body.applyImpulse({ x: away.x * k, y: k * 0.15, z: away.z * k }, true);
        // Rapier's contact force against a kinematic body depends on how the overlap lands in a step, so a hard ram can
        // read as a tap. Count the first contact as at least the impulse of a bounce between the two masses.
        const mr = remote.car.def.mass * scalesFor(remote.id)[0], ml = car.vehicle.body.mass();
        impulse = Math.max(impulse, 2 * closing * (mr * ml) / (mr + ml));
        boostCooldown.set(remote.id, now + 300);
      }
      // Attacker's side of a hit: flag steals, bomb passes, infections. The server decides who it counts for.
      const st = state();
      if (room && st?.phase === 'playing' && CLAIM_MODES.has(st.mode) && impulse >= claimImpulse && now > (claimCooldown.get(remote.id) ?? 0)) {
        room.send(MSG.hitClaim, { targetId: remote.id, impulse, time: Date.now() });
        claimCooldown.set(remote.id, now + 250);
      }
    }
    if (impulse >= D.minImpulse) {
      if (!best || impulse > best.impulse) best = { impulse, point: pt.clone(), dir: dir.clone(), attacker: remote?.id ?? null };
    } else if (impulse >= D.scrape.minImpulse && Math.abs(car.vehicle.speed) > D.scrape.minSpeed) {
      scrape = Math.max(scrape, Math.min(1, impulse / D.minImpulse) + 0.15);
      if (sparkCooldown <= 0) { effects.sparks(pt, new THREE.Vector3(0, 1, 0).add(dir.clone().multiplyScalar(-0.5)), 8); sparkCooldown = 0.06; }
    }
  });
  // Smashed through a wall or fence: keep most of the speed instead of stopping dead.
  if (brokeThrough && car && before) car.vehicle.body.setLinvel({ x: before.x * propsConfig.breakSpeedKeep, y: before.y, z: before.z * propsConfig.breakSpeedKeep }, true);
  const b = best as { impulse: number; point: THREE.Vector3; dir: THREE.Vector3; attacker: string | null } | null;
  if (b && car && !car.wrecked) {
    // Rule one: the victim decides its own damage, then tells everyone.
    if (b.attacker) car.lastAttacker = b.attacker;
    else if (car.lastAttacker && !remotes.has(car.lastAttacker)) car.lastAttacker = null;
    const ev = car.impactFromContact(b.point, b.dir, b.impulse);
    if (!b.attacker) ev.attackerId = null;
    const k = damageScale();
    if (k !== 1) { ev.impulse = D.minImpulse + (ev.impulse - D.minImpulse) * k; ev.magnitude *= k; }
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
let acc = 0, last = performance.now(), physicsMs = 0, fps = 60, debug = false, sendIn = 0, hpIn = 0, burnIn = 0, seq = 0, orbit = 0, padReady = 0;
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

  // The room's map first (cars spawn on it), then Sumo's rings, then server-driven respawns.
  if (st && st.mapId && st.mapId !== map.id) loadMap(st.mapId);
  if (map.plate) {
    const want = st?.mode === 'sumo' && st.phase === 'playing' ? st.ringsLeft : map.plate.rings;
    if (want > ringsStanding) loadMap(map.id); // new round: rings back
    crumbleTo(want);
    const warn = st?.mode === 'sumo' && st.phase === 'playing' && st.objTimer < 5 ? mapView.rings[ringsStanding - 1] : undefined;
    for (const r of mapView.rings) (r.material as THREE.MeshStandardMaterial).emissive.set(r === warn && Math.sin(now / 90) > 0 ? 0x801000 : 0x000000);
  }
  if (mine && car && mine.life !== car.life) spawnLocal(mine.life);
  if (car && !car.wrecked) car.vehicle.setScales(...scalesFor(me));
  if (!room && car?.wrecked) {
    if (offlineRespawn < 0) offlineRespawn = modesConfig['free-roam'].respawnSeconds;
    offlineRespawn -= realDt;
    if (offlineRespawn < 0) spawnLocal(car.life + 1);
  }
  for (const r of remotes.values()) if (r.car && !st?.players.has(r.id)) removeRemote(r);

  const raw = pollInput();
  const locked = st && (st.phase === 'countdown' || st.phase === 'roundEnd' || st.phase === 'results');
  // Locked = handbrake, not brake: holding the brake at a standstill engages reverse and backs the car off The Plate.
  const input: FrameInput = locked || !car || car.wrecked ? { ...raw, ...NO_INPUT, handbrake: !!locked } : raw;
  if (raw.cameraPressed) cam.cycle();
  if (raw.debugPressed) { debug = !debug; $('#debug').hidden = !debug; }
  if (raw.reset && car && !car.wrecked && !locked && roleOf(me) !== 'jugg') car.vehicle.reset(); // the Juggernaut gets no flip reset
  // Catapult / trebuchet: on the pad, press E, fly along its facing.
  const pad = car && !car.wrecked && !locked ? props.padUnder(car.root.position) : undefined;
  if (pad && raw.usePressed && now > padReady) {
    padReady = now + propsConfig.padCooldownSeconds * 1000;
    const { position: [px, py, pz], yaw } = pad.rt.info;
    const pitch = THREE.MathUtils.degToRad(pad.launch.pitchDeg), sp = pad.launch.speed;
    car!.vehicle.place([px, py + 1, pz], yaw);
    car!.vehicle.body.setLinvel({ x: Math.sin(yaw) * Math.cos(pitch) * sp, y: Math.sin(pitch) * sp, z: Math.cos(yaw) * Math.cos(pitch) * sp }, true);
    audio.explosion(car!.root.position);
  }
  if (raw.spectate) spectateIndex += raw.spectate;

  const t0 = performance.now();
  acc += frameDt;
  let steps = 0;
  while (acc >= dt && steps < physicsConfig.maxStepsPerFrame) { step(input); acc -= dt; steps++; }
  if (steps === physicsConfig.maxStepsPerFrame) acc = 0;
  if (steps) physicsMs = (performance.now() - t0) / steps;

  if (car) {
    if (car.vehicle.position[1] < map.killY && !car.wrecked) {
      if (!respawning(st)) car.wreck('fall');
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
  props.afterStep(realDt);
  mapPhys.bales.forEach((b, i) => { mapView.bales[i]!.position.copy(b.translation()); mapView.bales[i]!.quaternion.copy(b.rotation()); });
  modeView.update(frameDt, st, (id) => (id === me ? car : remotes.get(id)?.car));
  ctx.debris.update(frameDt);
  effects.update(frameDt);

  // Camera: own car, or spectate a living player when we're out for the round.
  const out = car?.wrecked && !respawning(st) && !mine?.alive;
  const living = [...remotes.values()].filter((r) => r.car && !r.car.wrecked);
  const killer = killCamTarget ? remotes.get(killCamTarget)?.car : undefined;
  const target = out ? (living.length ? living[((spectateIndex % living.length) + living.length) % living.length]!.car! : killer ?? car) : car;
  if (target) {
    const focus = target.root;
    arena.sun.target.position.copy(focus.position);
    arena.sun.position.copy(focus.position).add(new THREE.Vector3(-60, 95, -70));
    cam.update(realDt, focus, target === car && !car.wrecked ? car.vehicle.speed : 0, input.lookBack, effects.shake, target.size);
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
  $('#rpm-fill').style.width = `${((car?.vehicle.rpm ?? 0) / (car?.def.redlineRpm ?? 1)) * 100}%`;
  $('#hint').textContent = !car ? ''
    : st?.phase === 'countdown' ? String(Math.ceil(st.timeLeft) || 'GO')
      : out ? `Spectating${living.length > 1 ? ' · ←/→ to switch' : ''}`
        : car.wrecked ? (room ? 'WRECKED' : `WRECKED · back in ${Math.max(0, Math.ceil(offlineRespawn))}`)
          : car.fuse !== null ? `ENGINE FUSE ${car.fuse.toFixed(1)}s`
            : pad ? 'Press E to launch'
              : scaleWarning(st, car) ?? roleHint(st) ?? (car.vehicle.canReset && roleOf(me) !== 'jugg' ? 'Stuck? Hold R to flip back over' : '');
  if (car) drawDamage($<HTMLCanvasElement>('#damage'), car);
  if (voice) {
    voice.update(raw.pushToTalk, raw.radio, !!car?.wrecked || mine?.alive === false, voiceWorld);
    voiceView = { enabled: true, error: '', mode: voice.mode, muted: voice.muted, speaking: voice.speaking, testing: micTesting, level: voice.micLevel };
  }
  if (st && room) {
    ui.renderLobby(st, me, room.roomId, lobby, garageList, voiceView);
    ui.renderModeBar(st, me);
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
      `props    ${props.awakeCount()} awake`,
      `draws    ${renderer.info.render.calls}`,
      `tris     ${renderer.info.render.triangles}`,
      `remotes  ${[...remotes.values()].filter((r) => r.car).length}`,
      `quality  ${composer.quality}`,
    ].join('\n');
  }
  renderer.info.reset();
  composer.render(frameDt, realDt);
});

function roleHint(st: ui.MatchView | undefined) {
  if (st?.phase !== 'playing') return undefined;
  const role = roleOf(me);
  const immune = st.holderId === me && st.immune > 0 ? ' · IMMUNE' : '';
  if (role === 'carrier') return `YOU HAVE THE FLAG${immune}`;
  if (role === 'bomb') return `YOU HAVE THE BOMB — RAM SOMEONE${immune}`;
  if (role === 'infected') return 'INFECTED — ram the survivors';
  if (role === 'jugg') return 'JUGGERNAUT — no flip reset, so stay on your wheels';
  return undefined;
}

function scaleWarning(st: ui.MatchView | undefined, c: Car) {
  return st && st.arenaScale < 1 && fireWall.outside(c.root.position, st.arenaScale) ? 'GET INSIDE THE FIRE WALL' : undefined;
}

// Dev/test hook: lets Playwright read live telemetry.
if (import.meta.env.DEV) {
  Object.assign(window, { __smashhole: {
    get car() { return car; }, get vehicle() { return car?.vehicle; }, get room() { return room; }, get voice() { return voice; }, get props() { return props; }, get map() { return map; }, debris: ctx.debris, remotes, audio, effects, world, fps: () => fps,
  } });
}
