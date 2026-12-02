import { Room, type Client } from '@colyseus/core';
import {
  HostSchema, ImpactEventSchema, MSG, SNAPSHOT_BYTES, SetupSchema, WreckedSchema, maps, modesConfig, netConfig, serverConfig,
  type GameEvent, type ImpactEvent, type ModeId, type Phase,
} from '@smashhole/shared';
import { MatchState, Player } from './state.ts';
import type { GameMode, ModeContext } from '../modes/GameMode.ts';
import { FreeRoam } from '../modes/FreeRoam.ts';
import { ClassicDerby } from '../modes/ClassicDerby.ts';
import { kickFromVoice, mintVoiceToken } from '../voice.ts';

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
const RATES: Record<string, number> = { [MSG.snapshot]: netConfig.snapshotHz, [MSG.impact]: 30, [MSG.wrecked]: 2, hp: 2, [MSG.setup]: 5, [MSG.host]: 2, [MSG.voiceToken]: 1 };

export class MatchRoom extends Room<{ state: MatchState }> {
  maxClients = serverConfig.maxPlayers;
  state = new MatchState();
  private mode!: GameMode;
  private phaseTimer = 0;
  private elapsed = 0;
  private pendingMode: ModeId = 'derby';
  private readonly respawnTimers = new Map<string, number>();
  private readonly budgets = new Map<string, Budget>();
  private readonly impactLog = new Map<string, ImpactEvent[]>(); // per car, current life only
  private readonly ctx: ModeContext = {
    state: this.state,
    emit: (e) => this.broadcast(MSG.gameEvent, e),
    now: () => this.elapsed,
    lastHit: new Map(),
  };

  onCreate() {
    this.roomId = newRoomCode();
    activeCodes.add(this.roomId);
    Object.assign(this.state, { phase: 'lobby', mode: 'free-roam', mapId: Object.keys(maps)[0], round: 0, rounds: 0, timeLeft: 0, arenaScale: 1, winnerId: '' });
    this.mode = new FreeRoam(this.ctx);
    this.mode.onStart();
    this.setSimulationInterval((dt) => this.tick(dt / 1000), 100);

    this.onMessageBytes(MSG.snapshot, (client, bytes: Uint8Array) => {
      if (!this.allow(client, MSG.snapshot) || bytes.byteLength !== SNAPSHOT_BYTES) return;
      const p = this.state.players.get(client.sessionId);
      if (!p) return;
      const out = new Uint8Array(bytes.byteLength + 1);
      out[0] = p.slot;
      out.set(bytes, 1);
      this.broadcastBytes(MSG.snapshot, out, { except: client });
    });

    this.onMessage(MSG.impact, (client, raw: unknown) => {
      if (!this.allow(client, MSG.impact)) return;
      const r = ImpactEventSchema.safeParse(raw);
      const p = this.state.players.get(client.sessionId);
      // Rule one: the victim decides its own damage. Only accept impacts on your own car's current life.
      if (!r.success || !p || r.data.carId !== client.sessionId || r.data.life !== p.life) return;
      const ev = r.data;
      const log = this.impactLog.get(client.sessionId) ?? [];
      if (log.length < 400) log.push(ev);
      this.impactLog.set(client.sessionId, log);
      if (ev.attackerId && this.state.players.has(ev.attackerId)) this.ctx.lastHit.set(client.sessionId, { attacker: ev.attackerId, at: this.elapsed });
      this.broadcast(MSG.impact, ev, { except: client });
    });

    this.onMessage(MSG.wrecked, (client, raw: unknown) => {
      if (!this.allow(client, MSG.wrecked)) return;
      const r = WreckedSchema.safeParse(raw);
      const p = this.state.players.get(client.sessionId);
      if (!r.success || !p || !p.alive || r.data.life !== p.life) return;
      const hit = this.ctx.lastHit.get(client.sessionId);
      const attacker = hit && this.elapsed - hit.at <= modesConfig.derby.creditWindowSeconds ? hit.attacker : null;
      this.mode.onEvent({ type: 'wreck', victim: client.sessionId, attacker, cause: r.data.cause });
      p.alive = false;
      const ev: GameEvent = { type: 'wreck', victim: client.sessionId, attacker, cause: r.data.cause };
      this.broadcast(MSG.gameEvent, ev);
      if (this.mode.respawns) this.respawnTimers.set(client.sessionId, modesConfig['free-roam'].respawnSeconds);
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
      if (r.data.ready !== undefined) p.ready = r.data.ready;
    });

    this.onMessage(MSG.host, (client, raw: unknown) => {
      const r = HostSchema.safeParse(raw);
      if (!this.allow(client, MSG.host) || !r.success || client.sessionId !== this.state.hostId) return;
      if (r.data.action === 'start' && this.state.phase === 'lobby') {
        this.pendingMode = r.data.mode ?? 'derby';
        this.state.round = 0;
        this.state.rounds = this.pendingMode === 'derby' ? modesConfig.derby.rounds : 1;
        for (const p of this.state.players.values()) { p.score = 0; p.wrecks = 0; p.deaths = 0; }
        this.enter('countdown');
      } else if (r.data.action === 'stop') this.backToLobby();
    });
  }

  onAuth(_client: Client, options: { password?: string }) {
    if (!passwordOk(options?.password)) throw new Error('Wrong password');
    return true;
  }

  onJoin(client: Client, options?: { nickname?: string; color?: string }) {
    const used = new Set([...this.state.players.values()].map((p) => p.slot));
    const slot = [...Array(serverConfig.maxPlayers).keys()].find((i) => !used.has(i)) ?? 0;
    const nickname = String(options?.nickname ?? '').trim().slice(0, 20) || `Idiot ${slot + 1}`;
    const color = typeof options?.color === 'string' && /^#[0-9a-f]{6}$/i.test(options.color) ? options.color : PALETTE[slot]!;
    this.state.players.set(client.sessionId, new Player({
      nickname, color, slot, ready: false, connected: true, alive: true, life: 0, health: 1, score: 0, wrecks: 0, deaths: 0,
    }));
    if (!this.state.hostId) this.state.hostId = client.sessionId;
    this.mode.onPlayerJoin(client.sessionId);
    // Late joiners rebuild everyone's dents from the impact log.
    client.send(MSG.impactLog, Object.fromEntries(this.impactLog));
    console.log(`[room ${this.roomId}] ${nickname} joined (${client.sessionId}), ${this.clients.length} in room`);
  }

  onLeave(client: Client) {
    const p = this.state.players.get(client.sessionId);
    this.state.players.delete(client.sessionId);
    this.impactLog.delete(client.sessionId);
    void kickFromVoice(this.roomId, client.sessionId);
    this.budgets.delete(client.sessionId);
    this.mode.onPlayerLeave(client.sessionId);
    if (this.state.hostId === client.sessionId) this.state.hostId = [...this.state.players.keys()][0] ?? '';
    console.log(`[room ${this.roomId}] ${p?.nickname ?? client.sessionId} left`);
  }

  onDispose() { activeCodes.delete(this.roomId); }

  /** Drop anything above rateLimitFactor x the expected rate so a buggy client can't flood the room. */
  private allow(client: Client, type: string) {
    const now = Math.floor(Date.now() / 1000);
    let b = this.budgets.get(client.sessionId);
    if (!b || b.second !== now) { b = { second: now, count: {} }; this.budgets.set(client.sessionId, b); }
    b.count[type] = (b.count[type] ?? 0) + 1;
    return b.count[type]! <= (RATES[type] ?? 10) * netConfig.rateLimitFactor;
  }

  private enter(phase: Phase) {
    this.state.phase = phase;
    this.phaseTimer = phase === 'countdown' ? modesConfig.countdownSeconds
      : phase === 'roundEnd' ? modesConfig.roundEndSeconds
        : phase === 'results' ? modesConfig.resultsSeconds : 0;
  }

  private startRound() {
    this.mode = this.pendingMode === 'derby' ? new ClassicDerby(this.ctx) : new FreeRoam(this.ctx);
    this.state.mode = this.mode.id;
    this.state.round++;
    this.state.winnerId = '';
    this.impactLog.clear();
    this.ctx.lastHit.clear();
    this.respawnTimers.clear();
    this.mode.onStart();
    this.enter('playing');
    this.ctx.emit({ type: 'roundStart', round: this.state.round });
  }

  private backToLobby() {
    this.mode = new FreeRoam(this.ctx);
    this.state.mode = 'free-roam';
    this.mode.onStart();
    for (const p of this.state.players.values()) { p.alive = true; p.life++; p.ready = false; }
    this.impactLog.clear();
    this.enter('lobby');
  }

  private tick(dt: number) {
    this.elapsed += dt;
    for (const [id, left] of this.respawnTimers) {
      if (left - dt > 0) { this.respawnTimers.set(id, left - dt); continue; }
      this.respawnTimers.delete(id);
      const p = this.state.players.get(id);
      if (p && this.mode.respawns) { p.life++; p.alive = true; p.health = 1; this.impactLog.delete(id); }
    }
    const s = this.state;
    if (s.phase === 'playing' || s.phase === 'lobby') {
      this.mode.onTick(dt);
      if (s.phase === 'playing' && this.mode.isRoundOver()) {
        const { winner } = this.mode.getResults();
        s.winnerId = winner ?? '';
        this.ctx.emit({ type: 'roundEnd', winner, round: s.round });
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
