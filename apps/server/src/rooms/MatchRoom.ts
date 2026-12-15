import { CloseCode, Room, type Client } from '@colyseus/core';
import { randomBytes } from 'node:crypto';
import {
  DEFAULT_CAR, FxSchema, GROUND_CHUNK_BYTES, GROUND_CHUNK_HEADER, GROUND_MAX_CHUNKS, HitClaimSchema, HostSchema, ImpactEventSchema, LOBBY_MAP, MSG, PropBreakSchema, PropOwnSchema, SNAPSHOT_BYTES, SetupSchema, StatSchema, WreckedSchema,
  comedyConfig, damageConfig, groundConfig, mutatorsConfig, decodePropStates, decodeSnapshot, encodePropStates, mapForMode, maps, modesConfig, netConfig, propsConfig, serverConfig,
  type GameEvent, type ImpactEvent, type ModeId, type Phase, type ResultsMsg, type WreckedMsg,
} from '@smashhole/shared';
import { MatchState, Player } from './state.ts';
import type { GameMode, ModeContext } from '../modes/GameMode.ts';
import { FreeRoam } from '../modes/FreeRoam.ts';
import { ClassicDerby } from '../modes/ClassicDerby.ts';
import { CaptureTheFlag } from '../modes/CaptureTheFlag.ts';
import { HotPotato } from '../modes/HotPotato.ts';
import { Sumo } from '../modes/Sumo.ts';
import { Juggernaut } from '../modes/Juggernaut.ts';
import { Infection } from '../modes/Infection.ts';
import { WreckTheWorld } from '../modes/WreckTheWorld.ts';
import { InsuranceFraud } from '../modes/InsuranceFraud.ts';
import { TaxiFromHell } from '../modes/TaxiFromHell.ts';
import { Comedy } from '../comedy.ts';
import { cleanMutators, formatMutators, parseMutators, randomMutators, rouletteSwaps } from '../mutators.ts';
import { PropSim } from '../props.ts';

const MODE_CLASSES: Record<ModeId, new (ctx: ModeContext) => GameMode> = {
  'free-roam': FreeRoam, derby: ClassicDerby, ctf: CaptureTheFlag, 'hot-potato': HotPotato, sumo: Sumo, juggernaut: Juggernaut, infection: Infection,
  'wreck-the-world': WreckTheWorld, 'insurance-fraud': InsuranceFraud, taxi: TaxiFromHell,
};
const roundsFor = (m: ModeId) => (m === 'derby' ? modesConfig.derby.rounds : m === 'sumo' ? modesConfig.sumo.rounds : 1);
import { kickFromVoice, mintVoiceToken } from '../voice.ts';
import { listCars } from '../cars.ts';

/** A car the garage offers: built-in box cars or published Car Prep cars. */
const carExists = (id: string) => listCars().some((c) => c.def.id === id);

/** How long a bot token stays good: long enough for one join round trip. */
const BOT_TOKEN_MS = 10_000;
const PALETTE = ['#c8321e', '#1e6fc8', '#f2b705', '#2a9d3c', '#8e3ccb', '#f06b1d', '#e3e3e3', '#1b1b1b'];
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I/O, they read like 1/0
const activeCodes = new Set<string>();

export function newRoomCode() {
  for (;;) {
    const code = Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
    if (!activeCodes.has(code)) return code;
  }
}

/** Shared password gate. Unset SERVER_PASSWORD = open (dev). */
export function passwordOk(given: unknown) {
  const want = process.env.SERVER_PASSWORD;
  return !want || given === want;
}

type Budget = { second: number; count: Record<string, number> };
// Expected per-second rates; anything above rateLimitFactor x this is dropped.
const RATES: Record<string, number> = { [MSG.snapshot]: netConfig.snapshotHz, [MSG.impact]: 30, [MSG.wrecked]: 2, hp: 2, [MSG.setup]: 5, [MSG.host]: 5, [MSG.voiceToken]: 1, [MSG.botToken]: 8, [MSG.hitClaim]: 20,
  [MSG.propOwn]: 20, [MSG.propState]: propsConfig.stateHz, [MSG.propBreak]: 30, [MSG.stat]: 2, [MSG.fx]: 12, [MSG.ground]: GROUND_MAX_CHUNKS + 4 }; // ground: one snapshot's chunks in a burst

/** Joiners stop applying ground snapshotWaitSeconds after joining: drop the ones at the head of `q` past that (plus 1 s slack). */
function dropStaleWaiters(q: { at: number }[], now: number) {
  const cutoff = now - (groundConfig.snapshotWaitSeconds + 1) * 1000;
  while (q.length && q[0]!.at < cutoff) q.shift();
}

export class MatchRoom extends Room<{ state: MatchState }> {
  maxClients = serverConfig.maxPlayers;
  state = new MatchState();
  private mode!: GameMode;
  private phaseTimer = 0;
  private elapsed = 0;
  private pendingMode: ModeId = 'derby';
  /** Where the lobby drives around (Free Roam); a mode plays here if this map supports it. */
  private lobbyMap = LOBBY_MAP;
  private props!: PropSim;
  private readonly respawnTimers = new Map<string, number>();
  private readonly budgets = new Map<string, Budget>();
  private readonly impactLog = new Map<string, ImpactEvent[]>(); // per car, current life only
  private readonly snapAt = new Map<string, number>(); // wall-clock seconds of each car's last accepted snapshot
  private readonly comedy = new Comedy({
    state: this.state, random: Math.random, now: () => this.elapsed,
    survivors: () => {
      // Elimination modes: who's still in. Infection counts the clean cars. Everything else never runs out of players.
      if (this.state.phase !== 'playing') return null;
      if (this.state.mode === 'infection') return [...this.state.players].filter(([, p]) => p.alive && p.connected && p.role !== 'infected').map(([id]) => id);
      return this.mode.respawns ? null : [...this.state.players].filter(([, p]) => p.alive && p.connected).map(([id]) => id);
    },
  });
  private lastResults: ResultsMsg | null = null;
  /** One-time bot join tokens: token -> the host it was minted for and when it expires (ms). */
  private readonly botTokens = new Map<string, { host: string; until: number }>();
  private rouletteIn = 0;
  /** What each player picked in the garage, while Car Roulette has swapped them. */
  private readonly picks = new Map<string, string>();
  /** Late joiners each source still owes its ground to, oldest first, with the payload bytes relayed so far and when asked (ms). */
  private readonly groundWaiting = new Map<string, { to: string; bytes: number; at: number }[]>();
  private readonly ctx: ModeContext = {
    state: this.state,
    emit: (e) => this.emit(e),
    now: () => this.elapsed,
    lastHit: new Map(),
    cars: new Map(),
    wreck: (id, cause) => this.handleWreck(id, cause),
    respawn: (id) => this.respawn(id),
    random: Math.random,
  };

  onCreate(options?: { code?: unknown }) {
    // After a redeploy the room is gone; clients recreate it under the same code so friends land together.
    const want = typeof options?.code === 'string' ? options.code.toUpperCase() : '';
    if (want) {
      if (!/^[A-Z]{4}$/.test(want) || activeCodes.has(want)) throw new Error('Room code in use');
      this.roomId = want;
    } else this.roomId = newRoomCode();
    activeCodes.add(this.roomId);
    Object.assign(this.state, { phase: 'lobby', mode: 'free-roam', mapId: LOBBY_MAP, round: 0, rounds: 0, timeLeft: 0, arenaScale: 1, winnerId: '', fuse: -1, filth: comedyConfig.defaultFilth, mutators: '' });
    this.mode = new FreeRoam(this.ctx);
    this.mode.onStart();
    this.resetProps();
    this.setSimulationInterval((dt) => this.tick(dt / 1000), 100);

    this.onMessageBytes(MSG.snapshot, (client, bytes: Uint8Array) => {
      if (!this.allow(client, MSG.snapshot) || bytes.byteLength !== SNAPSHOT_BYTES) return;
      const p = this.state.players.get(client.sessionId);
      if (!p) return;
      // Keep each car's latest position/velocity: pickups, hit-claim sanity checks and who-hit-whom.
      const snap = decodeSnapshot(bytes);
      // Cars are client-authoritative, but only for their current life (another life would make every client rebuild
      // the car) and without teleporting within it: drop the rest, neither stored nor relayed.
      if (!snap || snap.life !== p.life || !this.plausibleMove(client.sessionId, snap.pos)) return;
      this.ctx.cars.set(client.sessionId, { pos: snap.pos, vel: snap.vel, at: this.elapsed });
      this.snapAt.set(client.sessionId, performance.now() / 1000);
      const out = new Uint8Array(bytes.byteLength + 1);
      out[0] = p.slot;
      out.set(bytes, 1);
      this.broadcastBytes(MSG.snapshot, out, { except: [client, ...this.botClients()] });
    });

    // A source's ground, chunk by chunk, for the oldest joiner waiting on it. Relayed as it comes, never stored. A
    // snapshot over snapshotMaxBytes or GROUND_MAX_CHUNKS loses its joiner, who keeps fresh ground; so does one whose
    // final chunk is rate-limited, or who has waited past the time it would still apply the snapshot.
    this.onMessageBytes(MSG.ground, (client, bytes: Uint8Array) => {
      const allowed = this.allow(client, MSG.ground);
      const q = this.groundWaiting.get(client.sessionId);
      if (!q) return;
      dropStaleWaiters(q, Date.now());
      const w = q[0];
      if (!w) return;
      const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const ok = bytes.byteLength > GROUND_CHUNK_HEADER && bytes.byteLength <= GROUND_CHUNK_BYTES;
      const index = ok ? v.getUint16(0, true) : 0, count = ok ? v.getUint16(2, true) : 0;
      if (!allowed) { if (ok && index === count - 1) q.shift(); return; }
      w.bytes += bytes.byteLength - GROUND_CHUNK_HEADER;
      if (!ok || index >= count || count > GROUND_MAX_CHUNKS || w.bytes > groundConfig.snapshotMaxBytes) { q.shift(); return; }
      this.clients.find((c) => c.sessionId === w.to)?.sendBytes(MSG.ground, bytes);
      if (index === count - 1) q.shift();
    });

    this.onMessage(MSG.impact, (client, raw: unknown) => {
      if (!this.allow(client, MSG.impact)) return;
      const r = ImpactEventSchema.safeParse(raw);
      const p = this.state.players.get(client.sessionId);
      // Rule one: the victim decides its own damage. Only accept impacts on your own car's current life.
      if (!r.success || !p || r.data.carId !== client.sessionId || r.data.life !== p.life) return;
      // An attacker that isn't a current player is nulled before anyone sees it: clients dedupe craters per attacker pair.
      const ev = r.data.attackerId && !this.state.players.has(r.data.attackerId) ? { ...r.data, attackerId: null } : r.data;
      const log = this.impactLog.get(client.sessionId) ?? [];
      if (log.length < 400) log.push(ev);
      this.impactLog.set(client.sessionId, log);
      if (this.state.phase === 'playing') this.comedy.onImpact(client.sessionId, ev.attackerId, ev.impulse);
      if (ev.attackerId) {
        this.ctx.lastHit.set(client.sessionId, { attacker: ev.attackerId, at: this.elapsed, impulse: ev.impulse });
        this.contact(client.sessionId, ev.attackerId, ev.impulse);
        if (this.state.phase === 'playing') this.damage(client.sessionId, ev.attackerId, ev.impulse);
      }
      this.broadcast(MSG.impact, ev, { except: client });
    });

    // Attacker's side of a hit. The victim's impact (above) is the other side; whichever arrives first counts.
    this.onMessage(MSG.hitClaim, (client, raw: unknown) => {
      const r = HitClaimSchema.safeParse(raw);
      if (!this.allow(client, MSG.hitClaim) || !r.success) return;
      this.contact(client.sessionId, r.data.targetId, r.data.impulse);
    });

    // Props: ownership requests, owners' states (relayed), and break reports. See PropSim.
    this.onMessage(MSG.propOwn, (client, raw: unknown) => {
      const r = PropOwnSchema.safeParse(raw);
      if (this.allow(client, MSG.propOwn) && r.success) this.props.request(client.sessionId, r.data);
    });
    this.onMessageBytes(MSG.propState, (client, bytes: Uint8Array) => {
      const list = this.allow(client, MSG.propState) ? decodePropStates(bytes) : null;
      const ok = list && this.props.state(client.sessionId, list);
      if (ok?.length) this.broadcastBytes(MSG.propState, encodePropStates(ok), { except: [client, ...this.botClients()] });
    });
    this.onMessage(MSG.propBreak, (client, raw: unknown) => {
      const r = PropBreakSchema.safeParse(raw);
      if (this.allow(client, MSG.propBreak) && r.success) this.props.breakBy(client.sessionId, r.data.idx, r.data.dir, this.ctx.cars.get(client.sessionId)?.pos);
    });

    this.onMessage(MSG.wrecked, (client, raw: unknown) => {
      if (!this.allow(client, MSG.wrecked)) return;
      const r = WreckedSchema.safeParse(raw);
      const p = this.state.players.get(client.sessionId);
      if (!r.success || !p || r.data.life !== p.life) return;
      this.handleWreck(client.sessionId, r.data.cause);
    });

    // Driver-side stats (airtime, flips, parts lost, fire, reverse) and cosmetic effects: relayed with the sender's id.
    this.onMessage(MSG.stat, (client, raw: unknown) => {
      const r = StatSchema.safeParse(raw);
      if (!this.allow(client, MSG.stat) || !r.success || this.state.phase !== 'playing') return;
      for (const e of this.comedy.onStat(client.sessionId, r.data)) this.broadcast(MSG.gameEvent, e);
    });
    this.onMessage(MSG.fx, (client, raw: unknown) => {
      const r = FxSchema.safeParse(raw);
      if (!this.allow(client, MSG.fx) || !r.success || !this.state.players.has(client.sessionId)) return;
      if (r.data.k === 'horn' && this.state.phase === 'playing') this.comedy.onHorn(client.sessionId);
      this.broadcast(MSG.fx, { ...r.data, id: client.sessionId }, { except: client });
    });

    // Bot tokens: only the host, over its own connection, can get one; each lets exactly one bot join, within a few seconds.
    this.onMessage(MSG.botToken, (client) => {
      if (!this.allow(client, MSG.botToken) || client.sessionId !== this.state.hostId || maps[this.state.mapId]?.bots === false) return;
      const now = Date.now();
      for (const [t, v] of this.botTokens) if (v.until < now) this.botTokens.delete(t);
      const token = randomBytes(16).toString('hex');
      this.botTokens.set(token, { host: client.sessionId, until: now + BOT_TOKEN_MS });
      client.send(MSG.botToken, { token });
    });

    // Voice tokens are minted for the sender's own session over its own connection: no way to ask for someone else's.
    this.onMessage(MSG.voiceToken, async (client) => {
      const p = this.state.players.get(client.sessionId);
      if (!p || !this.allow(client, MSG.voiceToken)) return;
      client.send(MSG.voiceToken, (await mintVoiceToken(this.roomId, client.sessionId, p.nickname)) ?? { error: 'Voice is not configured on this server.' });
    });

    this.onMessage('hp', (client, hp: unknown) => {
      const p = this.state.players.get(client.sessionId);
      if (p && this.allow(client, 'hp') && typeof hp === 'number' && hp >= 0 && hp <= 1) p.health = hp;
    });

    this.onMessage(MSG.setup, (client, raw: unknown) => {
      const r = SetupSchema.safeParse(raw);
      const p = this.state.players.get(client.sessionId);
      if (!this.allow(client, MSG.setup) || !r.success || !p) return;
      if (r.data.color) p.color = r.data.color;
      // Cars change only in the lobby; the life bump makes every client rebuild it.
      if (r.data.car && r.data.car !== p.car && this.state.phase === 'lobby' && carExists(r.data.car)) { p.car = r.data.car; p.life++; }
      if (r.data.ready !== undefined) p.ready = r.data.ready;
    });

    this.onMessage(MSG.host, (client, raw: unknown) => {
      const r = HostSchema.safeParse(raw);
      if (!this.allow(client, MSG.host) || !r.success || client.sessionId !== this.state.hostId) return;
      if (r.data.action === 'map' && this.state.phase === 'lobby' && r.data.map && maps[r.data.map]?.modes.includes('free-roam')) {
        this.lobbyMap = r.data.map;
        this.backToLobby();
      } else if (r.data.action === 'start' && this.state.phase === 'lobby') {
        this.startMatch(r.data.mode && r.data.mode !== 'free-roam' ? r.data.mode : 'derby');
      } else if (r.data.action === 'again' && this.state.phase === 'results') {
        this.startMatch(this.pendingMode);
      } else if (r.data.action === 'filth' && this.state.phase === 'lobby' && r.data.filth) this.state.filth = r.data.filth;
      else if (r.data.action === 'mutators' && this.state.phase === 'lobby') {
        this.state.mutators = formatMutators(r.data.random ? randomMutators(this.ctx.random) : cleanMutators(r.data.mutators));
      } else if (r.data.action === 'stop') this.backToLobby();
    });
  }

  onAuth(_client: Client, options: { password?: string }) {
    if (!passwordOk(options?.password)) throw new Error('Wrong password');
    return true;
  }

  onJoin(client: Client, options?: { nickname?: string; color?: string; car?: string; bot?: string; botToken?: string }) {
    // A computer driver is a second connection from the host's page, which simulates its car (physics lives on clients).
    // The host's id is public state, so a bot join must also carry a one-time token the host fetched over its own connection.
    const bot = typeof options?.bot === 'string' ? options.bot : '';
    if (bot) {
      const t = typeof options?.botToken === 'string' ? this.botTokens.get(options.botToken) : undefined;
      if (t) this.botTokens.delete(options!.botToken!); // single use, even when the rest of the check fails
      if (!t || t.host !== bot || t.until < Date.now() || bot !== this.state.hostId || !this.clients.some((c) => c.sessionId === bot)) throw new Error('Only the host can add bots');
      if (maps[this.state.mapId]?.bots === false) throw new Error('No bots on this map');
    }
    const used = new Set([...this.state.players.values()].map((p) => p.slot));
    const slot = [...Array(serverConfig.maxPlayers).keys()].find((i) => !used.has(i)) ?? 0;
    const nickname = String(options?.nickname ?? '').trim().slice(0, 20) || `Idiot ${slot + 1}`;
    const color = typeof options?.color === 'string' && /^#[0-9a-f]{6}$/i.test(options.color) ? options.color : PALETTE[slot]!;
    const car = typeof options?.car === 'string' && carExists(options.car) ? options.car : DEFAULT_CAR;
    this.state.players.set(client.sessionId, new Player({
      nickname, color, car, slot, ready: false, connected: true, alive: true, life: 0, health: 1, score: 0, wrecks: 0, deaths: 0, role: '', keep: 1, swaps: 0, bot,
    }));
    if (!this.state.hostId && !bot) this.state.hostId = client.sessionId;
    this.mode.onPlayerJoin(client.sessionId);
    // Late joiners rebuild everyone's dents from the impact log.
    client.send(MSG.impactLog, Object.fromEntries(this.impactLog));
    client.send(MSG.props, this.props.snapshot()); // walls already down, toppled props where they came to rest
    if (this.state.phase === 'results' && this.lastResults) client.send(MSG.results, this.lastResults);
    if (!bot) this.requestGround(client.sessionId);
    console.log(`[room ${this.roomId}] ${nickname} joined (${client.sessionId}), ${this.clients.length} in room`);
  }

  /** A dropped connection keeps its seat (car, score, role) for `reconnectSeconds`; onLeave runs if it doesn't come back. */
  async onDrop(client: Client) {
    const p = this.state.players.get(client.sessionId);
    if (!p) return;
    p.connected = false;
    this.groundWaiting.delete(client.sessionId); // its replies in flight are lost; those joiners keep fresh ground
    console.log(`[room ${this.roomId}] ${p.nickname} dropped, holding the seat for ${serverConfig.reconnectSeconds}s`);
    try { await this.allowReconnection(client, serverConfig.reconnectSeconds); } catch { /* seat expired, or the room is shutting down: onLeave follows */ }
  }

  onReconnect(client: Client) {
    const p = this.state.players.get(client.sessionId);
    if (!p) { client.leave(CloseCode.CONSENTED); return; } // its seat went (a bot on a map that bans bots)
    if (p) p.connected = true;
    client.send(MSG.impactLog, Object.fromEntries(this.impactLog));
    client.send(MSG.props, this.props.snapshot());
    if (this.state.phase === 'results' && this.lastResults) client.send(MSG.results, this.lastResults);
    if (p && !p.bot) this.requestGround(client.sessionId); // it may have missed carving while away
    console.log(`[room ${this.roomId}] ${p?.nickname ?? client.sessionId} reconnected`);
  }

  onLeave(client: Client) {
    const p = this.state.players.get(client.sessionId);
    this.state.players.delete(client.sessionId);
    this.impactLog.delete(client.sessionId);
    this.ctx.cars.delete(client.sessionId); this.snapAt.delete(client.sessionId);
    void kickFromVoice(this.roomId, client.sessionId);
    this.props.release(client.sessionId);
    this.budgets.delete(client.sessionId);
    this.groundWaiting.delete(client.sessionId);
    for (const [id, q] of this.groundWaiting) this.groundWaiting.set(id, q.filter((w) => w.to !== client.sessionId));
    this.mode.onPlayerLeave(client.sessionId);
    if (this.state.hostId === client.sessionId) this.state.hostId = [...this.state.players].find(([, q]) => !q.bot)?.[0] ?? '';
    // Bots go with the page that drives them.
    for (const c of this.clients) if (this.state.players.get(c.sessionId)?.bot === client.sessionId) c.leave(CloseCode.CONSENTED);
    console.log(`[room ${this.roomId}] ${p?.nickname ?? client.sessionId} left`);
  }

  onDispose() { activeCodes.delete(this.roomId); }

  /**
   * On a terrain map, ask someone who has the ground (the host, else the earliest-joined connected human) to send it to
   * `joiner`. Nobody else connected: the joiner keeps its fresh ground.
   */
  private requestGround(joiner: string) {
    if (!maps[this.state.mapId]?.terrain) return;
    const able = (id: string) => { const p = this.state.players.get(id); return id !== joiner && !!p?.connected && !p.bot; };
    const sourceId = able(this.state.hostId) ? this.state.hostId : [...this.state.players.keys()].find(able);
    const source = sourceId ? this.clients.find((c) => c.sessionId === sourceId) : undefined;
    if (!source) return;
    source.send(MSG.ground, { for: joiner });
    const q = this.groundWaiting.get(source.sessionId) ?? [];
    dropStaleWaiters(q, Date.now());
    q.push({ to: joiner, bytes: 0, at: Date.now() });
    this.groundWaiting.set(source.sessionId, q);
  }

  /** Bot sockets live in the host's page, which already has every car: no point relaying snapshots to them. */
  private botClients() { return this.clients.filter((c) => this.state.players.get(c.sessionId)?.bot); }

  /** Drop anything above rateLimitFactor x the expected rate so a buggy client can't flood the room. */
  private allow(client: Client, type: string) {
    const now = Math.floor(Date.now() / 1000);
    let b = this.budgets.get(client.sessionId);
    if (!b || b.second !== now) { b = { second: now, count: {} }; this.budgets.set(client.sessionId, b); }
    b.count[type] = (b.count[type] ?? 0) + 1;
    return b.count[type]! <= (RATES[type] ?? 10) * netConfig.rateLimitFactor;
  }

  /** One wreck per life, from the owner's report or the server itself (bomb). */
  private handleWreck(id: string, cause: WreckedMsg['cause']) {
    const p = this.state.players.get(id);
    if (!p?.alive) return;
    const hit = this.ctx.lastHit.get(id);
    const attacker = hit && this.elapsed - hit.at <= modesConfig.derby.creditWindowSeconds ? hit.attacker : null;
    this.mode.onEvent({ type: 'wreck', victim: id, attacker, cause });
    p.alive = false;
    // Wrecked cars explode: the fire sets off explosive props nearby, credited like any chain reaction.
    // The attacker is credited only if their car is actually near the wreck; otherwise the wrecked driver is.
    const at = this.ctx.cars.get(id)?.pos, ap = attacker ? this.ctx.cars.get(attacker)?.pos : undefined;
    const near = !!at && !!ap && Math.hypot(at[0] - ap[0], at[1] - ap[1], at[2] - ap[2]) <= propsConfig.maxOwnDistance;
    if (at) this.props.ignite(at, damageConfig.explosion.radius, near ? attacker : id);
    this.ctx.cars.delete(id);
    for (const e of this.comedy.wreck({ victim: id, attacker, cause, impulse: hit?.impulse ?? 0 })) this.broadcast(MSG.gameEvent, e);
    if (this.mode.respawns) this.respawnTimers.set(id, modesConfig['free-roam'].respawnSeconds);
  }

  private respawn(id: string) {
    const p = this.state.players.get(id);
    if (!p) return;
    p.life++; p.alive = true; p.health = 1; p.keep = 1;
    this.impactLog.delete(id);
    this.ctx.cars.delete(id);
    this.ctx.lastHit.delete(id);
    this.respawnTimers.delete(id);
  }

  /**
   * Respawns start a new life (no previous position), a flip reset lifts ~1 m, and falling out of the map puts the car
   * back at a spawn point, so only a jump from below the map onto a spawn point is excused. Anything else must be reachable at maxCarSpeed since the last accepted snapshot. A rejected
   * jump heals itself: the allowance grows until the next snapshot is in reach.
   * ponytail: a cheat can still drive at maxCarSpeed anywhere; per-car top speeds if that matters.
   */
  private plausibleMove(id: string, pos: [number, number, number]) {
    const prev = this.ctx.cars.get(id), at = this.snapAt.get(id);
    if (!prev || at === undefined) return true;
    // Fell out of the map and was put back on a spawn point (the client does this without a new life).
    const map = maps[this.state.mapId];
    const nearSpawn = map?.spawns.some((sp) => Math.hypot(pos[0] - sp.position[0], pos[2] - sp.position[2]) < 5);
    if (nearSpawn && prev.pos[1] < (map?.killY ?? -20) + 5) return true;
    const dt = performance.now() / 1000 - at;
    return Math.hypot(pos[0] - prev.pos[0], pos[1] - prev.pos[1], pos[2] - prev.pos[2]) <= netConfig.maxCarSpeed * (dt + netConfig.jumpSlackSeconds);
  }

  /** A hit between two living cars that are actually near each other goes to the mode (flag steals, bomb passes, infections). */
  private contact(a: string, b: string, impulse: number) {
    if (a === b || this.state.phase !== 'playing') return;
    const pa = this.state.players.get(a), pb = this.state.players.get(b);
    const ca = this.ctx.cars.get(a), cb = this.ctx.cars.get(b);
    if (!pa?.alive || !pb?.alive || !ca || !cb) return;
    if (Math.hypot(ca.pos[0] - cb.pos[0], ca.pos[1] - cb.pos[1], ca.pos[2] - cb.pos[2]) > modesConfig.claimMaxDistance) return;
    this.mode.onEvent({ type: 'contact', a, b, impulse });
  }

  /**
   * Insurance Fraud payouts trust the victim's impulse only as far as physics allows: both cars must be near each other
   * (server's latest snapshots), and the impulse is capped at what their closing speed and the heavier car could deliver.
   */
  private damage(victim: string, attacker: string, impulse: number) {
    const cv = this.ctx.cars.get(victim), ca = this.ctx.cars.get(attacker);
    if (!cv || !ca || Math.hypot(cv.pos[0] - ca.pos[0], cv.pos[1] - ca.pos[1], cv.pos[2] - ca.pos[2]) > modesConfig.claimMaxDistance) return;
    const mass = (id: string) => listCars().find((c) => c.def.id === this.state.players.get(id)?.car)?.def.mass ?? 2000;
    // Snapshot velocities are client-reported; clamp the closing speed to what two cars at maxCarSpeed could reach.
    const closing = Math.min(Math.hypot(ca.vel[0] - cv.vel[0], ca.vel[1] - cv.vel[1], ca.vel[2] - cv.vel[2]), 2 * netConfig.maxCarSpeed);
    const cap = damageConfig.minImpulse + closing * Math.max(mass(victim), mass(attacker)) * 2;
    this.mode.onDamage?.(victim, attacker, Math.min(impulse, cap));
  }

  private clearRoles() {
    for (const p of this.state.players.values()) p.role = '';
    Object.assign(this.state, { holderId: '', objOnGround: false, immune: 0, fuse: -1, ringsLeft: 0, objTimer: 0 });
  }

  /** Every event goes to all clients, then whatever the humor layer makes of it (kill feed line, announcer cue). */
  private emit(e: GameEvent) {
    this.broadcast(MSG.gameEvent, e);
    for (const x of this.comedy.observe(e)) this.broadcast(MSG.gameEvent, x);
  }

  /** The host pressed Start (or Again): fresh scores, stats and the first countdown. */
  private startMatch(mode: ModeId) {
    this.pendingMode = mode;
    this.state.round = 0;
    this.state.rounds = roundsFor(mode);
    this.state.mapId = maps[this.lobbyMap]!.modes.includes(mode) ? this.lobbyMap : mapForMode(mode);
    this.dropBotsIfBanned();
    for (const p of this.state.players.values()) { p.score = 0; p.wrecks = 0; p.deaths = 0; }
    this.comedy.reset();
    this.lastResults = null;
    this.enter('countdown');
  }

  private mutatorOn(id: string) { return parseMutators(this.state.mutators).some((m) => m === id); }

  /** Car Roulette: everyone alive gets a different car, keeping their health as a share. The old car's dents don't carry over. */
  private swapCars() {
    const live = new Map([...this.state.players].filter(([, p]) => p.alive && p.connected).map(([id, p]) => [id, p.car]));
    for (const [id, car] of rouletteSwaps(live, listCars().map((c) => c.def.id), this.ctx.random)) {
      const p = this.state.players.get(id)!;
      if (!this.picks.has(id)) this.picks.set(id, p.car);
      Object.assign(p, { car, keep: Math.max(mutatorsConfig.mutators['car-roulette'].minHealth, p.health), life: p.life + 1, swaps: p.swaps + 1 });
      this.impactLog.delete(id);
    }
    this.emit({ type: 'swap' });
  }

  private restorePicks() {
    for (const [id, car] of this.picks) { const p = this.state.players.get(id); if (p) p.car = car; }
    this.picks.clear();
  }

  private enter(phase: Phase) {
    this.state.phase = phase;
    if (phase === 'results') {
      this.lastResults = this.comedy.buildResults();
      this.broadcast(MSG.results, this.lastResults);
    }
    // Every round starts with fresh cars on the round's map, placed during the countdown.
    if (phase === 'countdown') {
      this.groundWaiting.clear(); // any ground in flight is from before this round's map and reset
      this.restorePicks();
      this.resetProps();
      this.clearRoles();
      this.respawnTimers.clear();
      for (const [id, p] of this.state.players) if (p.connected) this.respawn(id);
    }
    this.phaseTimer = phase === 'countdown' ? modesConfig.countdownSeconds
      : phase === 'roundEnd' ? modesConfig.roundEndSeconds
        : phase === 'results' ? modesConfig.resultsSeconds : 0;
  }

  private startRound() {
    this.mode = new MODE_CLASSES[this.pendingMode](this.ctx);
    this.state.mode = this.mode.id;
    this.state.round++;
    this.state.winnerId = '';
    this.ctx.lastHit.clear();
    this.comedy.startRound();
    this.rouletteIn = mutatorsConfig.mutators['car-roulette'].intervalSeconds;
    this.mode.onStart();
    this.enter('playing');
    this.ctx.emit({ type: 'roundStart', round: this.state.round });
  }

  /** Maps with `bots: false` send every computer driver home: they'd only drive off the edges. */
  private dropBotsIfBanned() {
    if (maps[this.state.mapId]?.bots !== false) return;
    this.botTokens.clear();
    for (const c of this.botClients()) c.leave(CloseCode.CONSENTED);
    // Bots that dropped are off `clients` while their seat is held: free the seat too (onReconnect turns them away).
    for (const [id, p] of this.state.players) if (p.bot && !p.connected) this.state.players.delete(id);
  }

  private backToLobby() {
    this.mode = new FreeRoam(this.ctx);
    this.state.mode = 'free-roam';
    this.state.mapId = this.lobbyMap;
    this.dropBotsIfBanned();
    this.groundWaiting.clear();
    this.restorePicks();
    this.resetProps();
    this.clearRoles();
    this.respawnTimers.clear();
    this.mode.onStart();
    for (const [id, p] of this.state.players) { this.respawn(id); p.ready = false; }
    this.enter('lobby');
  }

  /** Fresh props for the current map (round start, map change), sent to everyone. */
  private resetProps() {
    this.props = new PropSim(maps[this.state.mapId]!, {
      owner: (m) => this.broadcast(MSG.propOwn, m),
      broken: (m) => this.broadcast(MSG.propBreak, m),
      destroyed: (by, value) => { if (this.state.phase === 'playing') this.mode.onProp?.(by, value); },
      strike: (by) => {
        this.broadcast(MSG.gameEvent, { type: 'strike', by, amount: propsConfig.strikeBonus } satisfies GameEvent);
        if (this.state.phase === 'playing') this.mode.onProp?.(by, propsConfig.strikeBonus);
      },
      now: () => this.elapsed,
      carPos: (id) => this.ctx.cars.get(id)?.pos,
    });
    this.broadcast(MSG.props, this.props.snapshot());
  }

  private tick(dt: number) {
    this.elapsed += dt;
    this.props.tick();
    for (const [id, left] of this.respawnTimers) {
      if (left - dt > 0) { this.respawnTimers.set(id, left - dt); continue; }
      this.respawnTimers.delete(id);
      const p = this.state.players.get(id);
      if (p && this.mode.respawns) this.respawn(id);
    }
    const s = this.state;
    if (s.phase === 'playing' && this.mutatorOn('car-roulette') && (this.rouletteIn -= dt) <= 0) {
      this.rouletteIn = mutatorsConfig.mutators['car-roulette'].intervalSeconds;
      this.swapCars();
    }
    if (s.phase === 'playing' || s.phase === 'lobby') {
      this.mode.onTick(dt);
      if (s.phase === 'playing' && this.mode.isRoundOver()) {
        const { winner, text } = this.mode.getResults();
        s.winnerId = winner ?? '';
        this.ctx.emit({ type: 'roundEnd', winner, round: s.round, text });
        this.enter('roundEnd');
      }
      return;
    }
    this.phaseTimer -= dt;
    s.timeLeft = Math.max(0, this.phaseTimer); // countdown / banner timers are visible to clients
    if (this.phaseTimer > 0) return;
    if (s.phase === 'countdown') this.startRound();
    else if (s.phase === 'roundEnd') { if (s.round < s.rounds) this.enter('countdown'); else this.enter('results'); }
    else if (s.phase === 'results') this.backToLobby();
  }
}
