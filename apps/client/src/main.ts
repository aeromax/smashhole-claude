import * as THREE from 'three';
import type { Room } from '@colyseus/sdk';
import {
  DEFAULT_CAR, LOBBY_MAP, MSG, botsConfig, serverConfig, comedyConfig, mutatorsConfig, damageConfig as D, decodePropStates, decodeSnapshot, encodeSnapshot, graphicsConfig, maps, modesConfig, names, netConfig, packs, physicsConfig, pickLine, propsConfig,
  type FxMsg, type ModeId, type GameEvent, type ImpactEvent, type MutatorId, type ResultsMsg, type MapDef, type PropBrokenMsg, type PropOwnerMsg, type PropsSnapshot, type Role,
} from '@smashhole/shared';
import { buildMapView, createScene, createRenderer, ringChunks } from './render/arena.ts';
import { CarCamera } from './camera.ts';
import { pollInput, type FrameInput } from './input.ts';
import { GameAudio } from './audio.ts';
import { buildMapPhysics, createWorld, initRapier, type RAPIER } from './sim/world.ts';
import { hazardAt, yawQuat } from './sim/layout.ts';
import { ModeView } from './vfx/modeView.ts';
import { NO_INPUT, rotate, type DriveInput } from './sim/vehicle.ts';
import { Car, type GameCtx } from './car.ts';
import { Effects } from './vfx/effects.ts';
import { createPost } from './vfx/post.ts';
import { FireWall } from './vfx/fireWall.ts';
import { Debris } from './debris.ts';
import { drawDamage } from './hud.ts';
import { SnapshotBuffer } from './net/interp.ts';
import { connect, fetchServerInfo, fetchVoiceToken, joinBot, roomCodeFromUrl, waitForServer } from './net/session.ts';
import { boundsFor, drive, newMind, type Mind, type Rival } from './bots/brain.ts';
import { chooseMode, hideLoading, showLoading } from './loading.ts';
import { currentUnits, initSettings } from './settingsUi.ts';
import { showSpeed, speedUnit } from './settings.ts';
import { FrameStats, NetStats, overBudget, type Metrics } from './perf.ts';
import { VoiceChat, type VoiceWorld } from './voice.ts';
import { goOnline } from './online.ts';
import { openGallery } from './gallery.ts';
import { openPicker } from './picker.ts';
import { mapsForMode, modesFor, soloPlan } from './singlePlayer.ts';
import * as ui from './ui.ts';
import { loadGarage } from './carAsset.ts';
import { endpoint } from './net/session.ts';
import { Announcer } from './comedy/announcer.ts';
import { DriverStats } from './comedy/stats.ts';
import { ReplayBuffer, clipFrom, type Clip, type Pose as ReplayPose } from './comedy/replay.ts';
import { ReplayView } from './comedy/replayView.ts';
import { MutatorView } from './comedy/mutators.ts';
import { Movers } from './comedy/movers.ts';
import { PropWorld, blast, loadPropAssets, type PropNet } from './props.ts';
import { GroundRuntime } from './groundRuntime.ts';
import { chunkGround, groundInbox, packGround } from './net/groundSync.ts';
import { approachSpeeds, bounceImpulse, pairNormal, remoteCredit, touchingPair, towardSelf, type Approach, type V3 } from './net/remoteHit.ts';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
document.title = names.name;
$('#title').textContent = names.name;
const status = $('#status');

let map: MapDef = maps[LOBBY_MAP]!;

// ---- World ------------------------------------------------------------------------------
showLoading('Loading…', 0.05);
const renderer = createRenderer($<HTMLCanvasElement>('#scene'));
renderer.info.autoReset = false; // the composer renders several passes per frame
const arena = createScene(renderer);
const cam = new CarCamera();
const composer = createPost(renderer, arena.scene, cam.camera, arena.sun);
const loaded = { physics: 0, cars: 0, props: 0 };
const progress = <K extends keyof typeof loaded>(k: K, f: number) => { loaded[k] = f; showLoading('Loading physics, cars and props…', 0.1 + 0.9 * (loaded.physics + loaded.cars + loaded.props) / 3); };
const [R, garage, propAssets] = await Promise.all([
  initRapier().then((r) => { progress('physics', 1); return r; }),
  loadGarage(endpoint, (d, t) => progress('cars', t ? d / t : 1)).then((g) => { progress('cars', 1); return g; }),
  loadPropAssets().then((a) => { progress('props', 1); return a; }),
]);
/** A player's car from the garage: their pick, else the default, else any car in the garage. */
const carFor = (id: string) => garage.get(state()?.players.get(id)?.car ?? (id === me ? localStorage.getItem('car') ?? '' : '')) ?? garage.get(DEFAULT_CAR) ?? [...garage.values()][0]!;
const garageList = [...garage.values()].map(({ def }) => ({ id: def.id, name: def.name, blurb: def.blurb })).sort((a, b) => a.name.localeCompare(b.name));
const world = createWorld(R, physicsConfig);
const audio = new GameAudio(endpoint);
const effects = new Effects(arena.scene);
const ctx: GameCtx = { R, world, scene: arena.scene, effects, audio, debris: new Debris(world, arena.scene), batchCars: true };
const fireWall = new FireWall(arena.scene, maps[LOBBY_MAP]!, effects); // only The Pit has a fire wall
const modeView = new ModeView(arena.scene, audio, effects.glows);
const announcer = new Announcer(audio, ui.caption);
const mut = new MutatorView(R, world, arena.scene);
const stats = new DriverStats();
const replayBuf = new ReplayBuffer(comedyConfig.replay.bufferSeconds, comedyConfig.replay.hz);
const clips = new Map<number, Clip>();
const replay = new ReplayView();
let results: ResultsMsg | undefined;
const MC = mutatorsConfig.mutators;

// ---- Map: one physics body + one render group, swapped when the room changes map --------
let mapPhys = buildMapPhysics(R, world, map);
let mapView = buildMapView(map);
const ground = new GroundRuntime(R, world, arena.scene);
ground.load(map, mapPhys.groundBody);
const groundIn = groundInbox(() => ground.grid, () => ground.refresh());
let ringsStanding = map.plate?.rings ?? 0;
arena.scene.add(mapView.group);
effects.setMap(map, world, R);
const firstLight = arena.lightMap(map.id, mapView.group, Promise.all([mapView.ready, ground.ready]));
effects.warmUp(new THREE.Vector3(0, 1, 0)); // the waiting camera looks here, behind the loading screen
let movers = new Movers(R, world, arena.scene, map);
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
/** Set while a new map's textures and shaders load: the last frame stays up rather than stalling on the first new one. */
let loadingMap: Promise<void> | undefined;
/** A map's scenery, built a frame before the swap so that and the ground aren't one long frame. */
let nextView: { id: string; view: ReturnType<typeof buildMapView> } | undefined;
function loadMap(id: string) {
  map = maps[id] ?? maps[LOBBY_MAP]!;
  ground.dispose(); // before mapPhys: its ground body holds the tile colliders
  mapPhys.dispose();
  movers.dispose();
  mut.clearPuddles();
  props.dispose();
  mapView.dispose();
  mapPhys = buildMapPhysics(R, world, map);
  ground.load(map, mapPhys.groundBody);
  if (nextView && nextView.id !== map.id) nextView.view.dispose();
  mapView = nextView?.id === map.id ? nextView.view : buildMapView(map);
  nextView = undefined;
  ringsStanding = map.plate?.rings ?? 0;
  arena.scene.add(mapView.group);
  effects.setMap(map, world, R);
  const lit = arena.lightMap(map.id, mapView.group, Promise.all([mapView.ready, ground.ready]));
  loadingMap = lit;
  void lit.finally(() => { if (loadingMap === lit) loadingMap = undefined; });
  movers = new Movers(R, world, arena.scene, map);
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
  ground.impact(ev, car, performance.now() / 1000); // the server doesn't echo our own impacts back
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
/** Every live car, refilled each frame for the ground pass. */
const groundCars: (Car | undefined)[] = [];
let lastPhase = '';
interface Remote { id: string; buffer: SnapshotBuffer; car?: Car; pending: ImpactEvent[] }
const remotes = new Map<string, Remote>();
let offlineRespawn = -1;
/** What a page owes the room for each car it drives (its own, its bots): one wreck report per life, snapshots, health, fire-wall burns. */
interface Duty { wreckSentFor: number; sendIn: number; hpIn: number; burnIn: number; hazardIn: number; seq: number }
const newDuty = (): Duty => ({ wreckSentFor: -1, sendIn: 0, hpIn: 0, burnIn: 0, hazardIn: 0, seq: 0 });
const duty = newDuty();
type Hit = { impulse: number; point: THREE.Vector3; dir: THREE.Vector3; attacker: string | null };
/** Computer drivers this page simulates (host only). Each has its own connection, so to the server it's just another player. */
interface Bot { id: string; room: Room; mind: Mind; car?: Car; input: DriveInput; best: Hit | null; duty: Duty }
const bots = new Map<string, Bot>();
/** `?bots=N`: add N computer drivers once the room is up (the "Vs computer" entry point). Read now: joining rewrites the URL. */
const botsWanted = Math.max(0, Math.floor(Number(new URLSearchParams(location.search).get('bots')) || 0));
let spectateIndex = 0;
let killCamTarget: string | null = null;
let voice: VoiceChat | undefined;
let voiceView: ui.VoiceView | undefined;
let micTesting = false;
/** Single player: a private room with no match controls, no voice and no code to share. */
let solo = false;
let leaving = false;
let goneSeen = 0;
const remoteBoost = new Map<string, boolean>();

// room.state has no players until the first patch arrives after joining.
const state = () => (room?.state as ui.MatchView | undefined)?.players ? (room!.state as ui.MatchView) : undefined;
const myPlayer = () => state()?.players.get(me);
const spawnFor = (slot: number) => map.spawns[slot % map.spawns.length]!;
const carOf = (id: string) => (id === me ? car : remotes.get(id)?.car ?? bots.get(id)?.car);
const roleOf = (id: string) => (state()?.players.get(id)?.role ?? '') as Role;
/** A mutator is live during a match, not in the lobby. */
const mutOn = (id: MutatorId) => { const st = state(); return !!st && st.phase !== 'lobby' && st.mutators.split(',').includes(id); };
const carOpts = () => ({ scale: mutOn('tiny-cars') ? MC['tiny-cars'].scale : 1, restitution: mutOn('bouncy-castle') ? MC['bouncy-castle'].restitution : undefined });
/** Car Roulette carries damage over as a percentage: a fresh car starts at `keep` of its health. */
function carryOver(c: Car, id: string) {
  const keep = state()?.players.get(id)?.keep ?? 1;
  if (keep < 1 && mutOn('car-roulette')) for (const part of c.states.values()) part.health = Math.max(1, part.maxHealth * keep);
}
/** Modes where a wrecked car comes back; elsewhere it's out for the round. */
const respawning = (st: ui.MatchView | undefined) => !st || st.phase !== 'playing' || ['free-roam', 'ctf', 'juggernaut', 'infection', 'wreck-the-world', 'insurance-fraud', 'taxi'].includes(st.mode);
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
function damageScale(id = me): number {
  const st = state();
  if (st?.phase !== 'playing') return 1;
  if (mutOn('bouncy-castle')) return MC['bouncy-castle'].damageScale;
  const k = mutOn('glass-cannons') ? MC['glass-cannons'].damageScale : 1;
  if (st.mode === 'sumo') return modesConfig.sumo.damageScale * k;
  return (roleOf(id) === 'jugg' ? 1 / modesConfig.juggernaut.healthScale : 1) * k;
}
const CLAIM_MODES = new Set(['ctf', 'hot-potato', 'infection']);
const claimImpulse = Math.min(modesConfig.ctf.flagStealImpulse, modesConfig['hot-potato'].bombPassImpulse, modesConfig.infection.infectImpulse);
const claimCooldown = new Map<string, number>();
const botByChassis = (c: { parent(): { handle: number } | null } | null) => {
  const h = c?.parent()?.handle;
  for (const b of bots.values()) if (b.car && b.car.vehicle.body.handle === h) return b;
  return undefined;
};
const remoteByChassis = (c: { parent(): { handle: number } | null } | null) => {
  const h = c?.parent()?.handle;
  for (const r of remotes.values()) if (r.car && r.car.vehicle.body.handle === h) return r;
  return undefined;
};

function spawnLocal(life: number) {
  if (car) { if (car.wrecked) husks.push(car); else car.dispose(); }
  const p = myPlayer();
  const pick = carFor(me);
  car = new Car(ctx, pick.def, spawnFor(p?.slot ?? 0), { id: me, life, color: p?.color, asset: pick.asset, ...carOpts() });
  carryOver(car, me);
  duty.wreckSentFor = -1;
  goneSeen = 0;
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
    const bc = bots.get(e.victim)?.car;
    if (bc && !bc.wrecked) bc.wreck(e.cause);
    if (e.seq !== undefined) recordClip({ seq: e.seq, victim: e.victim, attacker: e.attacker, impulse: e.impulse ?? 0 });
    if (e.victim === me) {
      killCamTarget = e.attacker;
      const respawns = respawning(st);
      ui.banner(pickLine(respawns ? packs.taunts.respawn : packs.taunts.spectate), 3000);
    }
  } else if (e.type === 'feed') ui.killfeed(e.text);
  else if (e.type === 'cue') { if (!e.who || e.who.includes(me)) announcer.cue(e.cue, e.text, endpoint); }
  else if (e.type === 'swap') ui.banner('EVERYBODY SWITCH!', 2000);
  else if (e.type === 'fare') { if (e.by === me) { ui.money(e.amount, 1); ui.banner('Fare delivered!', 1800); } }
  else if (e.type === 'roundStart') {
    ui.banner(st && st.rounds > 1 ? `Round ${e.round}` : ui.modeName(st?.mode ?? ''), 1500);
  }
  else if (e.type === 'roundEnd') {
    const who = e.winner ? `${nick(e.winner)} wins${st && st.rounds > 1 ? ` round ${e.round}` : ''}` : 'Nobody wins. Classic.';
    ui.banner(e.text ? `${e.text} · ${who}` : who, modesConfig.roundEndSeconds * 1000);
  } else if (e.type === 'transfer') {
    // Kill-feed lines for these come from the server as `feed` events; the banner is for the person it happened to.
    const line = ({ flagGrab: 'You have the flag. Run!', flagSteal: 'You stole the flag!', bombPass: 'YOU HAVE THE BOMB. Ram someone!', infect: 'You are infected. Spread it.', jugg: 'You are the Juggernaut!', flagDrop: '', pickup: 'Passenger aboard. Floor it!', eject: '' })[e.what];
    if (e.what === 'eject') { if (e.from === me) ui.banner('You lost your passenger!', 2000); }
    else if (e.to === me) ui.banner(line, 2000);
  } else if (e.type === 'crumble') ui.banner(e.ringsLeft ? 'The outer ring is going!' : 'Last ring. Nowhere to run.', 1500);
  else if (e.type === 'bill') { if (e.by === me) ui.money(e.amount, e.mult); }
  else if (e.type === 'claim') {
    if (e.victim === me) ui.claimForm(e.amount, nick(e.attacker), packs.claims);
    else ui.killfeed(`${nick(e.victim)} filed a ${ui.dollars(e.amount)} claim against ${nick(e.attacker)}`);
  } else if (e.type === 'strike') ui.banner(`${e.by === me ? 'You' : nick(e.by)} bowled a STRIKE! +${ui.dollars(e.amount)}`, 2500);
}

/** Cut the wreck's clip once its tail has played out; keep only the biggest few. */
function recordClip(info: { seq: number; victim: string; attacker: string | null; impulse: number }) {
  const R_ = comedyConfig.replay, impactAt = performance.now() / 1000;
  setTimeout(() => {
    clips.set(info.seq, clipFrom(replayBuf, info, impactAt, R_.clipBeforeSeconds, R_.clipAfterSeconds));
    while (clips.size > R_.maxClips) clips.delete([...clips.values()].sort((a, b) => a.impulse - b.impulse)[0]!.seq);
  }, R_.clipAfterSeconds * 1000);
}

const netBanner = (text: string) => { const el = $('#netstate'); el.textContent = text; el.hidden = !text; };
const netStats = new NetStats();
let ping = 0;

/** The server went away (a redeploy, a crash) and the SDK gave up: wait for it, then reload and rejoin the same room code. */
async function serverLost(code: string) {
  netBanner('Server restarting — hang tight, rejoining…');
  await waitForServer({ onTick: (up) => netBanner(up ? 'Server is back — rejoining…' : 'Server restarting — hang tight, rejoining…') });
  sessionStorage.setItem('rejoin', code);
  location.reload();
}

async function join() {
  // After a redeploy this page reloads itself: skip the form and go straight back into the same room.
  const rejoinCode = sessionStorage.getItem('rejoin');
  sessionStorage.removeItem('rejoin');
  let auto = !!rejoinCode && rejoinCode === roomCodeFromUrl() && !!localStorage.getItem('nickname');
  const [config] = await Promise.all([fetchServerInfo(), firstLight]);
  let info = config;
  if (!info && auto) { showLoading('Waiting for the server…'); await waitForServer({ graceMs: 0 }); info = await fetchServerInfo(); }
  if (!info) {
    let solo0: SoloPick | null = null;
    while (!solo0) { await chooseMode(true); solo0 = await pickSingle(true); }
    localStorage.setItem('car', solo0.car);
    if (solo0.map !== map.id) loadMap(solo0.map);
    hideLoading();
    status.textContent = `${map.name} · offline (server unreachable)`;
    spawnLocal(0);
    return;
  }
  let error: string | undefined, pick: 'single' | 'multi' | undefined, singleFailed = false;
  let soloPick: SoloPick | null = null; // set only when the pickers ran this load (not on a reload back into our room)
  for (;;) {
    const code = roomCodeFromUrl();
    // This tab's own Single player room (a reload or a redeploy): straight back into it.
    if (code && code === sessionStorage.getItem('solo')) pick = 'single';
    // An invite link (/r/CODE) or a rejoin already says multiplayer; otherwise the loading screen asks.
    if (!auto && !code && !pick) pick = await chooseMode(false);
    if (pick === 'single' && !code && !soloPick) {
      soloPick = await pickSingle(false);
      if (!soloPick) { pick = undefined; continue; }
      localStorage.setItem('car', soloPick.car); // the join sends it
    }
    const saved = { nickname: localStorage.getItem('nickname') || 'Driver', password: localStorage.getItem('password') ?? '', code: undefined as string | undefined };
    // Single player skips the form: a room of your own nobody else has the code for. The form still shows if it needs a password or that last failed.
    const quick = auto || (pick === 'single' && !singleFailed && !(info.passwordRequired && !saved.password));
    const form = quick ? saved : await ui.showJoin({ code, passwordRequired: info.passwordRequired, error, back: !code });
    if (!form) { pick = undefined; soloPick = null; error = undefined; singleFailed = false; continue; }
    const target = code ?? form.code;
    showLoading(target ? `Joining room ${target}…` : pick === 'single' ? 'Starting your game…' : 'Creating your room…');
    try {
      room = await connect(target, form.nickname, form.password, auto);
      solo = pick === 'single';
      if (solo) sessionStorage.setItem('solo', room.roomId); else sessionStorage.removeItem('solo');
      if (!solo) void goOnline(form.nickname, form.password);
      break;
    } catch (e) {
      error = /password/i.test(String(e)) ? 'Wrong password.' : target ? `Couldn't join ${target}. Maybe it ended? Check the code, or start a new room.` : String(e);
      if (code && !/password/i.test(String(e))) history.replaceState(null, '', '/');
      // Our Single player room is gone: quietly start a new one.
      if (pick === 'single' && code && !/password/i.test(String(e))) { sessionStorage.removeItem('solo'); error = undefined; auto = false; continue; }
      singleFailed = pick === 'single';
      auto = false;
    }
  }
  me = room.sessionId;
  groundIn.open();
  // Network meter for the F3 overlay: count every byte through the one connection (it survives reconnects).
  const conn = room.connection;
  const send = conn.send.bind(conn), onmessage = conn.events.onmessage;
  conn.send = (d: Uint8Array) => { netStats.addUp(d.byteLength); send(d); };
  conn.events.onmessage = (e: MessageEvent) => { netStats.addDown((e.data as ArrayBuffer).byteLength ?? 0); onmessage?.(e); };
  setInterval(() => room?.ping((ms) => { ping = ms; }), 2000);
  status.textContent = solo ? `${map.name} · single player` : `${map.name} · room ${room.roomId}`;
  room.onMessage(MSG.snapshot, (bytes: Uint8Array) => {
    const s = decodeSnapshot(bytes, 1);
    const id = [...(state()?.players.entries() ?? [])].find(([, p]) => p.slot === bytes[0])?.[0];
    if (!s || !id || id === me || bots.has(id)) return; // our own bots' cars are simulated right here
    netStats.snapshot(id);
    let r = remotes.get(id);
    if (!r) remotes.set(id, (r = { id, buffer: new SnapshotBuffer(), pending: [] }));
    if (r.car && s.life !== r.car.life) { if (r.car.wrecked) husks.push(r.car); else r.car.dispose(); r.car = undefined; r.buffer = new SnapshotBuffer(); }
    r.buffer.push(s, performance.now());
    if (!r.car) {
      const p = state()?.players.get(id);
      const pick = carFor(id);
      r.car = new Car(ctx, pick.def, { position: s.pos, yaw: 0 }, { id, life: s.life, remote: true, color: p?.color, asset: pick.asset, ...carOpts() });
      carryOver(r.car, id);
      for (const ev of r.pending.filter((e) => e.life === s.life)) r.car.applyImpact(ev);
      r.pending = r.pending.filter((e) => e.life > s.life);
    }
  });
  room.onMessage(MSG.impact, (ev: ImpactEvent) => { applyNetImpact(ev); ground.impact(ev, carOf(ev.carId), performance.now() / 1000); });
  room.onMessage(MSG.impactLog, (log: Record<string, ImpactEvent[]>) => {
    for (const [id, evs] of Object.entries(log)) {
      if (bots.has(id)) continue;
      if (!remotes.has(id)) remotes.set(id, { id, buffer: new SnapshotBuffer(), pending: [] });
      for (const ev of evs) applyNetImpact(ev);
    }
  });
  room.onMessage(MSG.gameEvent, (e: GameEvent) => onGameEvent(e));
  room.onMessage(MSG.results, (m: ResultsMsg) => { results = m; });
  room.onMessage(MSG.fx, (m: FxMsg) => {
    if (m.k === 'horn') audio.horn(m.v === 0 ? 'default' : comedyConfig.horns.soundboard[m.v - 1]!, remotes.get(m.id)?.car?.root.position);
    else if (m.k === 'boost') remoteBoost.set(m.id, m.on);
    else mut.addPuddle(m.x, m.z, performance.now());
  });
  void announcer.load(endpoint);
  room.onMessage(MSG.props, (s: PropsSnapshot) => { propSnap = s; if (s.mapId === map.id) { props.dispose(); props = buildProps(); } });
  room.onMessage(MSG.propOwn, (m: PropOwnerMsg) => props.setOwner(m));
  room.onMessage(MSG.propState, (bytes: Uint8Array) => { const list = decodePropStates(bytes); if (list) props.onStates(list); });
  room.onMessage(MSG.propBreak, (m: PropBrokenMsg) => props.onBroken(m));
  // Late joiners: the server asks one of us for our ground ({ for }) and relays its deflated chunks to the joiner.
  room.onMessage(MSG.ground, (m: Uint8Array | { for: string }) => {
    if (!(m instanceof Uint8Array)) {
      if (ground.grid) void packGround(ground.grid).then((packed) => { for (const c of chunkGround(packed)) room?.sendBytes(MSG.ground, c); });
      return;
    }
    const st = state();
    if (st?.mapId && st.mapId !== map.id) loadMap(st.mapId); // the room's map, before its ground goes on it
    void groundIn.receive(m);
  });
  // A dropped socket: the server holds our seat for serverConfig.reconnectSeconds and the SDK retries by itself. If it
  // gives up (the server restarted, so the room is gone), onLeave fires and serverLost() reloads into the same room code.
  room.onDrop(() => netBanner('Connection lost — reconnecting…'));
  room.onReconnect(() => { netBanner(''); groundIn.open(); });
  const code = room.roomId;
  room.onLeave(() => { if (leaving) return; status.textContent = `${map.name} · disconnected`; void serverLost(code); });
  while (!myPlayer()) await new Promise((r) => setTimeout(r, 30)); // first state patch
  spawnLocal(myPlayer()!.life);
  hideLoading();
  for (let i = 0; i < botsWanted; i++) await addBot();
  if (solo && soloPick) await startSolo(soloPick);
  // Voice: token from our server, then LiveKit (the mic prompt appears here, as the spec's join flow says).
  voiceView = { enabled: false, error: info.voice ? 'Connecting voice…' : 'Voice is off on this server.', mode: 'open', muted: new Set(), speaking: new Set(), testing: false, level: 0 };
  if (info.voice && !solo) {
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
  filth: (r) => room?.send(MSG.host, { action: 'filth', filth: r }),
  mutators: (ids) => room?.send(MSG.host, { action: 'mutators', mutators: ids }),
  randomMutators: () => room?.send(MSG.host, { action: 'mutators', random: true }),
  again: () => room?.send(MSG.host, { action: 'again' }),
  addBot: () => void addBot(),
  removeBot: () => { const b = [...bots.values()].pop(); if (b) void b.room.leave(); },
  mute: (id) => { if (!voice) return; if (voice.muted.has(id)) voice.muted.delete(id); else voice.muted.add(id); },
  micMode: (m) => voice?.setMode(m),
  micTest: (on) => { micTesting = on; voice?.micTest(on); },
  gallery: () => {
    const p = myPlayer();
    void openGallery([...garage.values()], p?.car ?? DEFAULT_CAR, p?.color ?? '').then((id) => { if (id) lobby.car(id); });
  },
  leave: () => {
    leaving = true;
    sessionStorage.removeItem('solo');
    voice?.disconnect();
    // Leave for real (so the server frees the seat now), but don't hang on it.
    void Promise.race([room?.leave(true), new Promise((r) => setTimeout(r, 1500))]).finally(() => location.assign('/'));
  },
};

// Esc in a game asks before going back to the main menu (Esc again or "No" keeps playing).
const leaveBox = $<HTMLElement>('#leave-confirm');
$('#leave-yes').onclick = () => { leaveBox.hidden = true; lobby.leave(); };
$('#leave-no').onclick = () => { leaveBox.hidden = true; };

type SoloPick = { mode: ModeId; map: string; car: string };
const menuArt = import.meta.glob('../../../content/graphics/menu/*/*.webp', { query: '?url', import: 'default', eager: true }) as Record<string, string>;
const art = (kind: 'modes' | 'maps', id: string): string | undefined => menuArt[`../../../content/graphics/menu/${kind}/${id}.webp`];

/** Single player's three screens: mode, map, car. Back steps one screen and keeps what you had picked; Back on the first is null. */
async function pickSingle(offline: boolean): Promise<SoloPick | null> {
  let mode: ModeId | undefined, mapId: string | undefined, step = 0;
  for (;;) {
    if (step === 0) {
      const items = modesFor(offline).map((m) => ({ id: m, name: ui.modeName(m), blurb: modesConfig[m].blurb, image: art('modes', m) }));
      const id = await openPicker({ title: 'Choose mode', step: '1 / 3', initial: mode, items }) as ModeId | null;
      if (!id) return null;
      if (id !== mode) mapId = undefined;
      mode = id;
      step = 1;
    } else if (step === 1) {
      const items = mapsForMode(mode!).map((m) => ({ id: m.id, name: m.name, blurb: m.blurb, image: art('maps', m.id) }));
      const id = await openPicker({ title: 'Choose map', step: '2 / 3', initial: mapId, items });
      if (!id) { step = 0; continue; }
      mapId = id;
      step = 2;
    } else {
      const id = await openGallery([...garage.values()], localStorage.getItem('car') ?? DEFAULT_CAR, localStorage.getItem('color') ?? '', '3 / 3');
      if (!id) { step = 1; continue; }
      return { mode: mode!, map: mapId!, car: id };
    }
  }
}

/** A fresh solo room into the picked match: the map, then bots, then the start. */
async function startSolo({ mode, map: mapId }: SoloPick) {
  const plan = soloPlan(mode, mapId);
  if (plan.lobbyMap && state()?.mapId !== plan.lobbyMap) {
    lobby.map(plan.lobbyMap);
    for (let t = 0; t < 300 && state()?.mapId !== plan.lobbyMap; t++) await new Promise((r) => setTimeout(r, 30));
  }
  for (let i = 0; i < plan.bots; i++) await addBot();
  if (plan.start) lobby.start(plan.start);
}

/** Host only: open a bot's connection. The room is capped at maxPlayers, bots included. */
async function addBot() {
  const st = state();
  if (!room || !st || st.hostId !== me || st.players.size >= serverConfig.maxPlayers || maps[st.mapId]?.bots === false) return;
  const taken = new Set([...st.players.values()].map((p) => p.nickname));
  const name = botsConfig.names.find((n) => !taken.has(n)) ?? `Bot ${st.players.size + 1}`;
  const pick = garageList[Math.floor(Math.random() * garageList.length)]?.id;
  try {
    const r = await joinBot(room, name, pick);
    bots.set(r.sessionId, { id: r.sessionId, room: r, mind: newMind(), input: NO_INPUT, best: null, duty: newDuty() });
    r.onLeave(() => {
      const b = bots.get(r.sessionId);
      if (b?.car) { if (b.car.wrecked) husks.push(b.car); else b.car.dispose(); }
      bots.delete(r.sessionId);
    });
  } catch (e) { console.warn('Could not add a bot:', e); }
}

/** A bot's car follows its player's life like ours does; its brain reads the arena and every other living car. */
function thinkBots(st: ui.MatchView | undefined, locked: boolean, dtSec: number) {
  const living: { id: string; car: Car; vel: [number, number] }[] = [];
  if (car && !car.wrecked) { const v = car.vehicle.body.linvel(); living.push({ id: me, car, vel: [v.x, v.z] }); }
  for (const r of remotes.values()) if (r.car && !r.car.wrecked) { const v = r.car.remotePose?.vel ?? [0, 0, 0]; living.push({ id: r.id, car: r.car, vel: [v[0], v[2]] }); }
  for (const b of bots.values()) if (b.car && !b.car.wrecked) { const v = b.car.vehicle.body.linvel(); living.push({ id: b.id, car: b.car, vel: [v.x, v.z] }); }
  const bounds = boundsFor(map, ringsStanding);
  for (const b of bots.values()) {
    const p = st?.players.get(b.id);
    if (!p) continue; // not in the state yet
    if (!b.car || b.car.life !== p.life) {
      if (b.car) { if (b.car.wrecked) husks.push(b.car); else b.car.dispose(); }
      const pick = carFor(b.id);
      b.car = new Car(ctx, pick.def, spawnFor(p.slot), { id: b.id, life: p.life, color: p.color, asset: pick.asset, ...carOpts() });
      carryOver(b.car, b.id);
      b.mind = newMind();
      b.duty.wreckSentFor = -1;
    }
    const v = b.car.vehicle;
    if (!b.car.wrecked) v.setScales(...scalesFor(b.id));
    if (locked || b.car.wrecked) { b.input = { ...NO_INPUT, handbrake: locked }; continue; }
    const pos = v.body.translation(), fwd = rotate(v.body.rotation(), [0, 0, 1]);
    const rivals: Rival[] = living.filter((o) => o.id !== b.id && st?.players.get(o.id)?.alive !== false)
      .map((o) => ({ id: o.id, pos: [o.car.root.position.x, o.car.root.position.z], vel: o.vel, health: st?.players.get(o.id)?.health ?? 1 }));
    const d = drive(b.mind, { pos: [pos.x, pos.z], yaw: Math.atan2(fwd[0], fwd[2]), speed: v.speed, upY: v.up[1] }, rivals, bounds, dtSec, botsConfig);
    b.input = d.input;
    if (d.reset && roleOf(b.id) !== 'jugg') v.reset();
  }
}

const voiceWorld: VoiceWorld = {
  positionOf: (id) => {
    const c = remotes.get(id)?.car;
    if (!c) return null;
    return c.root.position;
  },
  radioOnly: (id) => { const p = state()?.players.get(id); return !!p && !p.alive; },
  burning: (id) => { const c = remotes.get(id)?.car; return !!c && !c.wrecked && (100 * c.engine.health) / c.engine.maxHealth < D.engine.fireBelow; },
};

initSettings({
  escape: () => { if (room) leaveBox.hidden = !leaveBox.hidden; },
  setVolume: (bus, v) => audio.setVolume(bus, v),
  setQuality: (q) => composer.choose(q),
  currentQuality: () => composer.quality,
  micTest: { available: () => !!voice, active: () => micTesting, toggle: () => lobby.micTest(!micTesting) },
});

// ---- Fixed step -------------------------------------------------------------------------
const dt = 1 / physicsConfig.fixedHz;
const queue = new R.EventQueue(true);
const pt = new THREE.Vector3(), dir = new THREE.Vector3();
let scrape = 0, sparkCooldown = 0, slowmo = 0;
const boostCooldown = new Map<string, number>();
let boosting = false, explodeCooldown = 0, boostLeft = MC['rocket-boost'].boostSeconds, oilIn = MC['oil-slicks'].intervalSeconds, oilGrip = 0, hornReady = 0, statIn = 2;

function step(input: FrameInput) {
  const now = performance.now();
  for (const r of remotes.values()) {
    const pose = r.buffer.sample(now);
    if (pose && r.car) r.car.driveRemote(pose);
  }
  car?.vehicle.step(input, dt);
  for (const b of bots.values()) b.car?.vehicle.step(b.input, dt);
  if (car) ground.own(car, dt);
  for (const b of bots.values()) if (b.car) ground.own(b.car, dt);
  for (const h of husks) if (!h.remote) h.vehicle.step(NO_INPUT, dt);
  const chassis = car && !car.wrecked ? Array.from({ length: car.vehicle.body.numColliders() }, (_, i) => car!.vehicle.body.collider(i)) : [];
  props.beforeStep(chassis);
  movers.step(Date.now() / 1000);
  if (boosting && car && !car.wrecked) {
    const b = car.vehicle.body, f = new THREE.Vector3(0, 0, 1).applyQuaternion(b.rotation()), k = b.mass() * 9.81 * MC['rocket-boost'].force * dt;
    b.applyImpulse({ x: f.x * k, y: f.y * k, z: f.z * k }, true);
  }
  const before = car ? { ...car.vehicle.body.linvel() } : null;
  let brokeThrough = false;
  world.step(queue);

  let best: Hit | null = null;
  scrape *= 0.85;
  const onContact = (c1: RAPIER.Collider, c2: RAPIER.Collider, force: number, fdir: { x: number; y: number; z: number }) => {
    for (const bot of bots.values()) botContact(bot, c1, c2, force, fdir, now);
    if (!car || !(car.isChassis(c1) || car.isChassis(c2))) return;
    const other = car.isChassis(c1) ? c2 : c1;
    const remote = remoteByChassis(other);
    let impulse = force;
    const prop = props.propOf(other);
    if (prop && before) {
      const heading = new THREE.Vector3(before.x, 0, before.z);
      if (props.touch(prop, impulse, heading.lengthSq() > 1 ? heading.normalize() : new THREE.Vector3().copy(fdir))) brokeThrough = true;
    }
    pt.copy(contactPoint(c1, c2, car));
    dir.copy(fdir);
    let credit: string | null = null; // a remote is the attacker only if it brought the hit itself
    if (remote?.car) {
      ({ impulse, credit } = shove(car, remote, impulse, now, remote.id, c1, c2));
      if (credit) car.lastAttacker = credit;
      // Attacker's side of a hit: flag steals, bomb passes, infections. The server decides who it counts for.
      const st = state();
      if (room && st?.phase === 'playing' && CLAIM_MODES.has(st.mode) && impulse >= claimImpulse && now > (claimCooldown.get(remote.id) ?? 0)) {
        room.send(MSG.hitClaim, { targetId: remote.id, impulse, time: Date.now() });
        claimCooldown.set(remote.id, now + 250);
      }
    }
    if (impulse >= D.minImpulse) {
      if (!best || impulse > best.impulse) best = { impulse, point: pt.clone(), dir: dir.clone(), attacker: remote ? credit : botByChassis(other)?.id ?? null };
    } else if (impulse >= D.scrape.minImpulse && Math.abs(car.vehicle.speed) > D.scrape.minSpeed) {
      scrape = Math.max(scrape, Math.min(1, impulse / D.minImpulse) + 0.15);
      if (sparkCooldown <= 0) { effects.sparks(pt, new THREE.Vector3(0, 1, 0).add(dir.clone().multiplyScalar(-0.5)), 8); sparkCooldown = 0.06; }
    }
  };
  queue.drainContactForceEvents((e) => {
    const c1 = world.getCollider(e.collider1()), c2 = world.getCollider(e.collider2());
    if (c1 && c2) onContact(c1, c2, e.totalForceMagnitude() * dt, e.maxForceDirection());
  });
  // A remote that stopped against us in its own world comes to rest here inside Rapier's prediction distance, usually
  // without overlapping, so no contact force (and no event) fires and the ram is lost. If it was just coming at us,
  // count the touch as a contact: shove() gives it the impulse its closing speed deserves (a repeat is on cooldown).
  // Near pairs are tracked every step so the approach is still in the window when the touch shows; only a remote's own
  // share counts (driving into a parked one is no hit from it).
  localCars.length = 0;
  localCars.push([car, '']);
  for (const o of bots.values()) localCars.push([o.car, `${o.id}>`]);
  for (const r of remotes.values()) {
    const rc = r.car;
    if (!rc || rc.wrecked || !rc.remotePose || rc.remotePose.stale) continue;
    const rp = rc.vehicle.body.translation();
    for (const [c, prefix] of localCars) {
      if (!c || c.wrecked) continue;
      const p = c.vehicle.body.translation();
      if ((p.x - rp.x) ** 2 + (p.y - rp.y) ** 2 + (p.z - rp.z) ** 2 > NEAR * NEAR) continue;
      const pair = touchingPair(world, c.vehicle.body, rc.vehicle.body);
      const n = towardSelf(pair && pairNormal(world, pair[0], pair[1]), p, rp, nNear);
      if (rammingSpeed(c, r, prefix + r.id, n, now).own > 1 && pair) onContact(pair[0], pair[1], 0, n);
    }
  }
  // Smashed through a wall or fence: keep most of the speed instead of stopping dead.
  if (brokeThrough && car && before) car.vehicle.body.setLinvel({ x: before.x * propsConfig.breakSpeedKeep, y: before.y, z: before.z * propsConfig.breakSpeedKeep }, true);
  const b = best as Hit | null;
  if (b && car && !car.wrecked) {
    // Rule one: the victim decides its own damage, then tells everyone.
    if (b.attacker) car.lastAttacker = b.attacker;
    else if (car.lastAttacker && !remotes.has(car.lastAttacker) && !bots.has(car.lastAttacker)) car.lastAttacker = null;
    const ev = car.impactFromContact(b.point, b.dir, b.impulse);
    if (!b.attacker) ev.attackerId = null;
    const k = damageScale();
    if (k !== 1) { ev.impulse = D.minImpulse + (ev.impulse - D.minImpulse) * k; ev.magnitude *= k; }
    car.applyImpact(ev);
    room?.send(MSG.impact, ev);
    ground.impact(ev, car, now / 1000);
    effects.sparks(b.point, b.dir.clone().negate(), Math.min(60, 10 + b.impulse / 600));
    if (mutOn('everything-explodes') && now > explodeCooldown) {
      explodeCooldown = now + MC['everything-explodes'].cooldownSeconds * 1000;
      effects.explosion(b.point, 1.2);
      audio.explosion(b.point);
      onExplode(b.point, { radius: MC['everything-explodes'].radius, impulse: MC['everything-explodes'].impulse }, b.attacker);
    }
    if (b.impulse > D.slowmo.impulse) slowmo = D.slowmo.seconds;
  }
  // Bots decide their own damage too, through their own connections.
  for (const bot of bots.values()) {
    const h = bot.best, c = bot.car;
    bot.best = null;
    if (!h || !c || c.wrecked) continue;
    if (h.attacker) c.lastAttacker = h.attacker;
    const ev = c.impactFromContact(h.point, h.dir, h.impulse);
    ev.attackerId = h.attacker;
    const k = damageScale(bot.id);
    if (k !== 1) { ev.impulse = D.minImpulse + (ev.impulse - D.minImpulse) * k; ev.magnitude *= k; }
    c.applyImpact(ev);
    bot.room.send(MSG.impact, ev);
    effects.sparks(h.point, h.dir.clone().negate(), Math.min(60, 10 + h.impulse / 600));
  }
  car?.snapshot();
  for (const bot of bots.values()) bot.car?.snapshot();
  for (const r of remotes.values()) r.car?.snapshot();
  for (const h of husks) h.snapshot();
}

/** Where two colliders touch, or the car's centre if Rapier has no solver contact for them. */
function contactPoint(c1: Parameters<typeof world.contactPair>[0], c2: Parameters<typeof world.contactPair>[1], c: Car) {
  let p: { x: number; y: number; z: number } | null = null;
  world.contactPair(c1, c2, (m) => { if (!p && m.numSolverContacts() > 0) p = m.solverContactPoint(0); });
  return new THREE.Vector3().copy(p ?? c.vehicle.body.translation());
}

/**
 * Collision boost: remote cars are kinematic here, so give `self` the shove their mass and closing speed deserve, and
 * return the impulse to count and who it is credited to (the remote, or null if it didn't bring the hit itself). `key`
 * rate-limits it per pair of cars; c1/c2 are the colliders in contact.
 */
function shove(self: Car, remote: Remote, impulse: number, now: number, key: string, c1: RAPIER.Collider, c2: RAPIER.Collider) {
  const n = towardSelf(pairNormal(world, c1, c2), self.vehicle.body.translation(), remote.car!.vehicle.body.translation(), nHit);
  // Relative speed gates; the push and the impulse counted use what the remote itself brought. Driving into a parked
  // one is no hit from it: only the real contact impulse counts, and the contact has already stopped us.
  const { own } = rammingSpeed(self, remote, key, n, now);
  const credit = remoteCredit(own, remote.id);
  if (now <= (boostCooldown.get(key) ?? 0) || own <= 1) return { impulse, credit };
  const k = netConfig.remoteHitBoost * own * remote.car!.def.mass * scalesFor(remote.id)[0], h = Math.hypot(n.x, n.z) || 1;
  self.vehicle.body.applyImpulse({ x: (n.x / h) * k, y: k * 0.15, z: (n.z / h) * k }, true);
  boostCooldown.set(key, now + 300);
  // Rapier's contact force against a kinematic body depends on how the overlap lands in a step, so a hard ram can
  // read as a tap. Count the first contact as at least the impulse of a bounce between the two masses.
  return { impulse: Math.max(impulse, bounceImpulse(own, remote.car!.def.mass * scalesFor(remote.id)[0], self.vehicle.body.mass())), credit };
}

/** Remote-to-local-car pairs further apart than this (m, centre to centre) can't be touching. */
const NEAR = 12;
/**
 * How long a closing speed holds. pose.vel leads the drawn pose by up to one snapshot interval, the contact manifold
 * shows a step after the proxy arrives, and both are sampled once a step: measured, the touch came 68 ms after the last
 * closing sample (e2e Insurance Fraud ram).
 */
const APPROACH_MS = 1000 / netConfig.snapshotHz + 3 * 1000 / physicsConfig.fixedHz;
const NO_VEL = [0, 0, 0] as const;
const nNear: V3 = { x: 0, y: 0, z: 0 }, nHit: V3 = { x: 0, y: 0, z: 0 };
/** Our car and the bots' (with their shove-key prefixes), refilled each step for the near-contact pass. */
const localCars: [Car | undefined, string][] = [];
/** Per pair of cars (shove's key): the fastest-closing recent approach sample (see approachSpeeds). */
const approach = new Map<string, Approach>();

/** How fast a remote is coming at `self` along `n` (unit, remote to self), m/s: relative (gate) and its own share (counted). */
function rammingSpeed(self: Car, remote: Remote, key: string, n: V3, now: number) {
  const pose = remote.car!.remotePose;
  return approachSpeeds(approach, key, pose?.vel ?? NO_VEL, !pose || pose.stale, self.vehicle.body.linvel(), n, now, APPROACH_MS);
}

/** A bot's side of one contact: keep the step's biggest hit, with whoever caused it (a remote, us, or another bot). */
function botContact(bot: Bot, c1: Parameters<typeof world.contactPair>[0], c2: Parameters<typeof world.contactPair>[1], force: number, fdir: { x: number; y: number; z: number }, now: number) {
  const c = bot.car;
  if (!c || c.wrecked || !(c.isChassis(c1) || c.isChassis(c2))) return;
  const other = c.isChassis(c1) ? c2 : c1;
  const remote = remoteByChassis(other);
  const hit = remote?.car ? shove(c, remote, force, now, `${bot.id}>${remote.id}`, c1, c2) : null;
  const impulse = hit ? hit.impulse : force;
  if (impulse < D.minImpulse || (bot.best && bot.best.impulse >= impulse)) return;
  const attacker = hit ? hit.credit : (car?.isChassis(other) ? me : botByChassis(other)?.id) ?? null;
  bot.best = { impulse, point: contactPoint(c1, c2, c), dir: new THREE.Vector3().copy(fdir), attacker };
}

/** Per frame for a car this page drives: falls, map hazards, the one wreck report per life, snapshots, health, the Derby fire wall. */
function carDuties(c: Car, d: Duty, conn: Room | undefined, slot: number, brake: number, st: ui.MatchView | undefined, realDt: number) {
  if (c.vehicle.position[1] < map.killY && !c.wrecked) {
    if (!respawning(st)) c.wreck('fall');
    else { const s = spawnFor(slot); c.vehicle.place(s.position, s.yaw); c.snapshot(); c.snapshot(); }
  }
  // Map hazards (docs/MAPS.md): kill boxes wreck at once, damage boxes hurt the engine twice a second.
  const hazard = c.wrecked ? undefined : hazardAt(map.hazards, c.vehicle.position);
  d.hazardIn -= realDt;
  if (hazard?.kill) c.wreck(hazard.cause);
  else if (hazard && d.hazardIn <= 0) {
    d.hazardIn = 0.5;
    const ev = c.fireImpact(hazard.damage * 0.5);
    c.applyImpact(ev);
    conn?.send(MSG.impact, ev);
  }
  if (c.wrecked && d.wreckSentFor !== c.life) { d.wreckSentFor = c.life; conn?.send(MSG.wrecked, { life: c.life, cause: c.wreckCause ?? 'crash' }); }
  // Snapshots at 30 Hz.
  d.sendIn -= realDt;
  if (conn && d.sendIn <= 0) {
    d.sendIn += 1 / netConfig.snapshotHz;
    if (d.sendIn < 0) d.sendIn = 0;
    const b = c.vehicle.body, vc = c.vehicle.controller;
    const p = b.translation(), q = b.rotation(), v = b.linvel(), w = b.angvel();
    conn.sendBytes(MSG.snapshot, encodeSnapshot({
      seq: d.seq++, time: performance.now(), life: c.life, pos: [p.x, p.y, p.z], rot: [q.x, q.y, q.z, q.w], vel: [v.x, v.y, v.z], angVel: [w.x, w.y, w.z],
      steer: c.vehicle.steer, throttle: c.vehicle.throttleOut, brake, rpm: c.vehicle.rpm,
      wheelSpin: [0, 1, 2, 3].map((i) => vc.wheelRotation(i) ?? 0) as [number, number, number, number],
      suspension: [0, 1, 2, 3].map((i) => vc.wheelSuspensionLength(i) ?? 0) as [number, number, number, number],
    }));
  }
  d.hpIn -= realDt;
  if (conn && d.hpIn <= 0) { d.hpIn = 1; conn.send('hp', c.healthFraction); }
  // Derby fire wall: outside it, burn.
  const scale = st?.arenaScale ?? 1;
  d.burnIn -= realDt;
  if (!c.wrecked && scale < 1 && fireWall.outside(c.root.position, scale) && d.burnIn <= 0) {
    d.burnIn = 0.5;
    const ev = c.fireImpact(modesConfig.fireDamagePerSecond * 0.5);
    c.applyImpact(ev);
    conn?.send(MSG.impact, ev);
  }
}

// ---- Frame loop -------------------------------------------------------------------------
const frames = new FrameStats();
let acc = 0, last = performance.now(), physicsMs = 0, fps = 60, debug = false, orbit = 0, padReady = 0;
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
  if (st && st.mapId && st.mapId !== map.id) {
    const next = maps[st.mapId];
    if (!next || nextView?.id === next.id) loadMap(st.mapId);
    else { nextView?.view.dispose(); nextView = { id: next.id, view: buildMapView(next) }; }
  }
  // New round: flat ground for the countdown, so the rebuild isn't in the GO frame and old ruts don't show meanwhile.
  if (st && st.phase !== lastPhase) { if (st.phase === 'countdown') ground.reset(); lastPhase = st.phase; }
  if (map.plate) {
    const want = st?.mode === 'sumo' && st.phase === 'playing' ? st.ringsLeft : map.plate.rings;
    if (want > ringsStanding) loadMap(map.id); // new round: rings back
    crumbleTo(want);
    const warn = st?.mode === 'sumo' && st.phase === 'playing' && st.objTimer < 5 ? mapView.rings[ringsStanding - 1] : undefined;
    for (const r of mapView.rings) (r.material as THREE.MeshStandardMaterial).emissive.set(r === warn && Math.sin(now / 90) > 0 ? 0x801000 : 0x000000);
  }
  // Wait for the room's map: the first frame after a map change only builds its view, and spawning then uses the old map's spawns.
  if (mine && car && mine.life !== car.life && (!st?.mapId || st.mapId === map.id)) spawnLocal(mine.life);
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
  thinkBots(st, !!locked, realDt);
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

  // ---- Comedy layer: horns, mutators, stats ----
  const alive = !!car && !car.wrecked && !locked;
  const send = (m: FxMsg extends infer F ? (F extends { id: string } ? Omit<F, 'id'> : never) : never) => room?.send(MSG.fx, m);
  if (alive && now > hornReady && (raw.horn || raw.sound)) {
    hornReady = now + comedyConfig.horns.cooldownSeconds * 1000;
    audio.horn(raw.sound ? comedyConfig.horns.soundboard[raw.sound - 1]! : 'default');
    send({ k: 'horn', v: raw.sound });
  }
  const ready = !!st && st.phase !== 'lobby';
  world.gravity = { x: 0, y: physicsConfig.gravity * (mutOn('moon-gravity') ? MC['moon-gravity'].gravityScale : 1), z: 0 };
  mut.setFog(mutOn('fog-of-shame'));
  mut.setPinball(mutOn('pinball'), map);
  if (!ready) mut.clearPuddles();
  if (car) {
    car.vehicle.airScale = mutOn('moon-gravity') ? MC['moon-gravity'].airControlScale : 1;
    // Rocket boost: Shift burns the tank (3 s), which refills over 6 s.
    const B = MC['rocket-boost'], want = mutOn('rocket-boost') && alive && raw.boost && boostLeft > 0;
    boostLeft = Math.min(B.boostSeconds, Math.max(0, boostLeft + (want ? -realDt : (realDt * B.boostSeconds) / B.rechargeSeconds)));
    if (want !== boosting) send({ k: 'boost', on: want });
    boosting = want;
    // Oil: leak a puddle on a timer; touching any puddle takes the grip for a second.
    if (mutOn('oil-slicks') && alive) {
      const O = MC['oil-slicks'];
      oilIn -= realDt;
      if (oilIn <= 0) { oilIn = O.intervalSeconds; mut.addPuddle(car.root.position.x, car.root.position.z, now); send({ k: 'oil', x: car.root.position.x, z: car.root.position.z }); }
      if (mut.inPuddle(car.root.position.x, car.root.position.z) && car.vehicle.wheelsOnGround) oilGrip = O.noGripSeconds;
    } else oilGrip = 0;
    oilGrip = Math.max(0, oilGrip - realDt);
    car.vehicle.gripScale = oilGrip > 0 ? 0.05 : 1;
    if (mutOn('pinball') && alive) {
      const fling = mut.bump(car.root.position.x, car.root.position.z, now);
      if (fling) car.vehicle.body.setLinvel({ x: fling[0] * MC.pinball.flingSpeed, y: 5, z: fling[1] * MC.pinball.flingSpeed }, true);
    }
    // Stats only the driver can see, reported every couple of seconds.
    if (st?.phase === 'playing' && !car.wrecked) {
      const gone = [...car.states.values()].filter((p) => p.gone).length;
      for (; goneSeen < gone; goneSeen++) stats.partLost();
      stats.update({ dt: realDt, grounded: car.vehicle.wheelsOnGround, upY: car.vehicle.up[1], speed: car.vehicle.speed, burning: car.fuse !== null || (100 * car.engine.health) / car.engine.maxHealth < D.engine.fireBelow });
    }
  }
  statIn -= realDt;
  if (statIn <= 0) { statIn = 2; const m = stats.take(); if (m) room?.send(MSG.stat, m); }
  for (const [id, on] of remoteBoost) {
    const c = remotes.get(id)?.car;
    if (!on || !c || c.wrecked) continue;
    effects.sparks(c.root.localToWorld(new THREE.Vector3(0, 0.6, -2.4)), new THREE.Vector3(0, 0.2, -1).applyQuaternion(c.root.quaternion), 6);
  }
  if (boosting && car) effects.sparks(car.root.localToWorld(new THREE.Vector3(0, 0.6, -2.4 * car.scale)), new THREE.Vector3(0, 0.2, -1).applyQuaternion(car.root.quaternion), 8);
  mut.update(now);
  movers.update(Date.now() / 1000);

  const t0 = performance.now();
  acc += frameDt;
  let steps = 0;
  while (acc >= dt && steps < physicsConfig.maxStepsPerFrame) { step(input); acc -= dt; steps++; }
  if (steps === physicsConfig.maxStepsPerFrame) acc = 0;
  if (steps) physicsMs = (performance.now() - t0) / steps;
  // Ground: remote cars carve from their interpolated poses, every car can land hard, then due tiles rebuild.
  for (const r of remotes.values()) if (r.car) ground.remote(r.car, realDt);
  groundCars.length = 0;
  groundCars.push(car);
  for (const o of bots.values()) groundCars.push(o.car);
  for (const o of remotes.values()) groundCars.push(o.car);
  for (const c of groundCars) if (c) ground.landing(c);
  ground.flush(now / 1000);
  for (const c of groundCars) if (c) ground.fx(c);
  for (const h of husks) ground.fx(h);

  if (car) carDuties(car, duty, room, mine?.slot ?? 0, input.brake, st, realDt);
  for (const b of bots.values()) if (b.car) carDuties(b.car, b.duty, b.room, st?.players.get(b.id)?.slot ?? 0, b.input.brake, st, realDt);
  fireWall.update(realDt, st?.mode === 'derby' && st.phase === 'playing' ? st.arenaScale : 1);

  husks = husks.filter((h) => (h.wreckAge < D.huskSeconds ? true : (h.dispose(), false)));
  const alpha = acc / dt;
  car?.update(frameDt, alpha, input.handbrake);
  for (const b of bots.values()) b.car?.update(frameDt, alpha, b.input.handbrake);
  for (const r of remotes.values()) r.car?.update(frameDt, 1, false);
  for (const h of husks) h.update(frameDt, alpha, false);
  props.afterStep(realDt);
  mapPhys.bales.forEach((b, i) => { mapView.bales[i]!.position.copy(b.translation()); mapView.bales[i]!.quaternion.copy(b.rotation()); });
  modeView.update(frameDt, st, carOf);
  ctx.debris.update(frameDt);
  effects.update(frameDt);

  // Camera: own car, or spectate a living player when we're out for the round.
  const out = car?.wrecked && !respawning(st) && !mine?.alive;
  const living = [...remotes.values(), ...bots.values()].filter((r) => r.car && !r.car.wrecked);
  const killer = killCamTarget ? remotes.get(killCamTarget)?.car ?? bots.get(killCamTarget)?.car : undefined;
  const target = out ? (living.length ? living[((spectateIndex % living.length) + living.length) % living.length]!.car! : killer ?? car) : car;
  if (target) {
    const focus = target.root;
    arena.follow(focus.position);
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
  audio.update(car && !car.wrecked ? car.vehicle.rpm : 0, car?.vehicle.throttleOut ?? 0, scrape, car?.def);
  // The replay buffer: every visible car's pose, ~30 times a second.
  const poses = new Map<string, ReplayPose>();
  for (const [id, c] of [[me, car], ...[...remotes, ...bots].map(([rid, r]) => [rid, r.car] as const)] as [string, Car | undefined][]) {
    if (c) poses.set(id, { p: c.root.position.toArray() as [number, number, number], q: c.root.quaternion.toArray() as [number, number, number, number] });
  }
  replayBuf.push(now / 1000, poses);

  // HUD
  const speed = car?.vehicle.speed ?? 0;
  $('#speed').textContent = String(showSpeed(speed, currentUnits()));
  $('#speed-unit').textContent = speedUnit(currentUnits());
  $('#gear').textContent = car?.vehicle.reversing ? 'R' : String((car?.vehicle.gear ?? 0) + 1);
  $('#rpm-fill').style.width = `${((car?.vehicle.rpm ?? 0) / (car?.def.redlineRpm ?? 1)) * 100}%`;
  $('#hint').textContent = !car ? ''
    : st?.phase === 'countdown' ? String(Math.ceil(st.timeLeft) || 'GO')
      : out ? `Spectating${living.length > 1 ? ' · ←/→ to switch' : ''}`
        : mutOn('rocket-boost') && (boosting || boostLeft < MC['rocket-boost'].boostSeconds) ? `BOOST ${boostLeft.toFixed(1)}s`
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
    ui.renderLobby(st, me, room.roomId, lobby, garageList, voiceView, solo);
    ui.renderModeBar(st, me);
    // Results are sent the moment the server enters 'results', before that phase reaches us: keep them through 'roundEnd'.
    if (st.phase !== 'results' && st.phase !== 'roundEnd') { results = undefined; replay.stop(); }
    ui.renderResults(st, me, results, () => room?.send(MSG.host, { action: 'again' }));
    if (st.phase === 'results') replay.show(document.querySelector<HTMLCanvasElement>('#replay'), results?.best ? clips.get(results.best.seq) : undefined, (id) => st.players.get(id)?.color ?? '#888888');
    ui.renderScoreboard(st, me, raw.scoreboard, voiceView, lobby.mute);
    ui.renderTalking(st, me, voiceView);
  }
  frames.add(realDt);
  netStats.tick(now);
  if (debug) {
    // The spec's budgets, live: any line over its budget turns red. Bodies = what the 300 cap counts (debris, awake props, our car, husks).
    const m: Metrics = {
      fps: frames.fps, lowFps: frames.lowFps, physicsMs, drawCalls: renderer.info.render.calls, bodies: ctx.debris.count + props.awakeCount() + (car ? 1 : 0) + husks.length,
      particles: effects.particleCount(), upKBs: netStats.upKBs, downKBs: netStats.downKBs,
    };
    const bad = overBudget(m);
    const line = (k: keyof Metrics | undefined, text: string) => (k && bad.has(k) ? `<span class="bad">${text} ⚠</span>` : text);
    $('#debug').innerHTML = [
      line('fps', `fps      ${m.fps.toFixed(0)} avg · ${m.lowFps.toFixed(0)} 1% low`),
      line('physicsMs', `physics  ${physicsMs.toFixed(2)} ms`),
      line('bodies', `bodies   ${m.bodies} dynamic`),
      line('drawCalls', `draws    ${m.drawCalls}`),
      line('particles', `particles ${m.particles}`),
      `tris     ${renderer.info.render.triangles}`,
      room ? `ping     ${ping.toFixed(0)} ms · jitter ${netStats.jitterMs.toFixed(0)} ms` : 'ping     offline',
      line('upKBs', `net up   ${netStats.upKBs.toFixed(1)} KB/s`),
      line('downKBs', `net down ${netStats.downKBs.toFixed(1)} KB/s`),
      `remotes  ${[...remotes.values()].filter((r) => r.car).length}`,
      `quality  ${composer.quality}${composer.benchmarking ? ' (benchmarking…)' : ''}`,
    ].join('\n');
  }
  if (loadingMap) return;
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
    get car() { return car; }, get vehicle() { return car?.vehicle; }, get room() { return room; }, bots, addBot, get voice() { return voice; }, get props() { return props; }, get map() { return map; }, debris: ctx.debris, remotes, audio, announcer, mut, clips, replay, get results() { return results; }, effects, world, fps: () => fps,
  } });
}
