import { monitorEventLoopDelay } from 'node:perf_hooks';
import { Client, type Room } from '@colyseus/sdk';
import { matchMaker } from '@colyseus/core';
import { MODES, MSG, encodeSnapshot, serverConfig, type ModeId } from '@smashhole/shared';
import { createServer } from '../app.ts';

export interface SoakOptions {
  seconds: number;
  players?: number;
  port?: number;
  /** Cut one player's socket this often (0 = never). The server must hold the seat and the SDK must come back. */
  dropEverySeconds?: number;
  /** Shut the server down and start a fresh one on the same port this far in (0 = never): a Coolify redeploy. */
  redeployAtSeconds?: number;
  /** No socket cuts this close to the end or to the redeploy (default 35 s: the SDK's reconnect backoff needs room). */
  quietSeconds?: number;
  /** How long the host lets each mode run before sending it back to the lobby. */
  modeSeconds?: number;
  log?: (line: string) => void;
}
export interface SoakReport {
  seconds: number; players: number; phases: string[]; modesPlayed: ModeId[]; drops: number; reconnects: number; redeploys: number; rejoined: number;
  errors: string[]; socketErrors: number; rssStartMb: number; rssEndMb: number; loopLagP99Ms: number; maxPlayersSeen: number; messagesPerClientPerSecond: number; downKbPerClientPerSecond: number;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const mb = (n: number) => Math.round(n / 1048576);

/**
 * N simulated browsers against an in-process server: each drives a fake car in a circle at 30 Hz, trades impacts, honks,
 * reports wrecks; the host cycles every mode; sockets get cut and the whole server gets redeployed. Returns what happened.
 * It cannot see rendering or physics (those live in the browser); it covers the server, the netcode and the lifecycle.
 */
export async function soak(o: SoakOptions): Promise<SoakReport> {
  const n = o.players ?? serverConfig.maxPlayers;
  const port = o.port ?? 34600 + Math.floor(Math.random() * 300);
  const log = o.log ?? (() => {});
  const url = `http://localhost:${port}`;
  const modes = MODES.filter((m) => m !== 'free-roam');
  const errors: string[] = [];
  const phases = new Set<string>(), modesPlayed = new Set<ModeId>();
  let socketErrors = 0, drops = 0, reconnects = 0, redeploys = 0, rejoined = 0, msgs = 0, bytes = 0, maxSeen = 0;

  let server = createServer();
  await server.listen(port);
  const lag = monitorEventLoopDelay({ resolution: 10 }); lag.enable();
  const rssStart = process.memoryUsage().rss;

  interface Sim { i: number; room: Room; t: number; gone: boolean }
  const sims: Sim[] = [];
  const hook = (s: Sim) => {
    s.room.onMessage('*', (_t, m: unknown) => { msgs++; if (m instanceof Uint8Array) bytes += m.byteLength; });
    s.room.onError(() => { socketErrors++; }); // fires on every cut socket; the SDK recovers, and the end-of-run checks catch it if it doesn't
    s.room.onReconnect(() => { reconnects++; });
    s.room.onLeave(() => { s.gone = true; });
    s.room.reconnection.minUptime = 0;
  };
  const opts = (i: number) => ({ nickname: `Soak${i}`, password: process.env.SERVER_PASSWORD });
  const first = await new Client(url).create(serverConfig.roomName, opts(0));
  const code = first.roomId;
  sims.push({ i: 0, room: first, t: 0, gone: false });
  for (let i = 1; i < n; i++) sims.push({ i, room: await new Client(url).joinById(code, opts(i)), t: 0, gone: false });
  sims.forEach(hook);
  log(`room ${code}: ${n} players joined`);

  const start = Date.now();
  const elapsed = () => (Date.now() - start) / 1000;
  const state = () => sims.find((s) => !s.gone)?.room.state as { phase: string; mode: string; players: Map<string, { life: number }>; hostId: string } | undefined;
  let stop = false;

  // Each simulated car: a circle of its own radius at ~15 m/s, so the server's plausibility check is satisfied.
  const driveTimer = setInterval(() => {
    for (const s of sims) {
      if (s.gone || s.room.connection.isOpen === false) continue;
      s.t += 1 / 30;
      const r = 20 + s.i * 4, w = 15 / r, a = s.t * w + s.i;
      const life = (s.room.state as { players: Map<string, { life: number }> }).players?.get(s.room.sessionId)?.life ?? 0;
      s.room.sendBytes(MSG.snapshot, encodeSnapshot({ seq: Math.floor(s.t * 30), time: Date.now() % 1e7, life, pos: [r * Math.cos(a), 0.6, r * Math.sin(a)], rot: [0, 0, 0, 1], vel: [-15 * Math.sin(a), 0, 15 * Math.cos(a)], angVel: [0, w, 0], steer: 0.1, throttle: 0.8, brake: 0, rpm: 3500, wheelSpin: [1, 1, 1, 1], suspension: [0.1, 0.1, 0.1, 0.1] }));
    }
  }, 33);

  // Chaos: hits between random pairs, horns, the odd wreck.
  const chaosTimer = setInterval(() => {
    const st = state();
    if (st) phases.add(st.phase);
    for (const s of sims) {
      if (s.gone || Math.random() > 0.35) continue;
      const life = (s.room.state as { players: Map<string, { life: number }> }).players?.get(s.room.sessionId)?.life ?? 0;
      const other = sims[Math.floor(Math.random() * n)]!.room.sessionId;
      const roll = Math.random();
      if (roll < 0.6) s.room.send(MSG.impact, { carId: s.room.sessionId, life, partId: 'hood', localPoint: [0, 0.5, 2], localDir: [0, 0, -1], magnitude: 2 + Math.random() * 3, impulse: 3000 + Math.random() * 25000, seed: Math.floor(Math.random() * 1e6), attackerId: other === s.room.sessionId ? null : other });
      else if (roll < 0.8) s.room.send(MSG.fx, { k: 'horn', v: Math.floor(Math.random() * 5) });
      else if (roll < 0.85 && st?.phase === 'playing') s.room.send(MSG.wrecked, { life, cause: 'crash' });
    }
  }, 200);

  // The host runs the lobby: next mode, let it play, then back to the lobby.
  let modeIdx = 0;
  const hostLoop = (async () => {
    while (!stop) {
      await sleep(500);
      const st = state();
      const host = sims.find((s) => !s.gone && s.room.sessionId === st?.hostId);
      if (!st || !host) continue;
      if (st.phase === 'lobby') {
        const mode = modes[modeIdx++ % modes.length]!;
        if (Math.random() < 0.3) host.room.send(MSG.host, { action: 'mutators', random: true });
        host.room.send(MSG.host, { action: 'start', mode });
        modesPlayed.add(mode);
        const t0 = elapsed();
        while (!stop && elapsed() - t0 < (o.modeSeconds ?? 20) && state()?.phase !== 'results') await sleep(250);
        if (state()?.phase === 'countdown' || state()?.phase === 'playing' || state()?.phase === 'roundEnd') host.room.send(MSG.host, { action: 'stop' });
      }
    }
  })();

  // No cuts near the end (nothing left to see them reconnect) or around the redeploy (that tests rejoining instead).
  const q = o.quietSeconds ?? 35;
  const quiet = () => elapsed() > o.seconds - q || (!!o.redeployAtSeconds && Math.abs(elapsed() - o.redeployAtSeconds) < q);
  const dropTimer = o.dropEverySeconds ? setInterval(() => {
    if (quiet()) return;
    const st = state();
    const victim = sims.filter((s) => !s.gone && s.room.sessionId !== st?.hostId)[Math.floor(Math.random() * (n - 1))];
    const seat = victim && matchMaker.getLocalRoomById(code)?.clients.find((c) => c.sessionId === victim.room.sessionId) as unknown as { ref: { terminate(): void } } | undefined;
    if (seat) { seat.ref.terminate(); drops++; log(`t=${Math.round(elapsed())}s dropped ${victim!.room.sessionId}`); }
  }, o.dropEverySeconds * 1000) : undefined;

  // A redeploy: the old process stops, a new one starts empty, every client rejoins by code (or recreates the room).
  async function redeploy() {
    log(`t=${Math.round(elapsed())}s redeploy`);
    await server.gracefullyShutdown(false);
    await sleep(500);
    server = createServer();
    await server.listen(port);
    redeploys++;
    for (const s of sims) {
      s.gone = false;
      for (let attempt = 0; attempt < 20; attempt++) {
        try {
          const c = new Client(url);
          s.room = await c.joinById(code, opts(s.i)).catch(() => c.create(serverConfig.roomName, { ...opts(s.i), code })).catch(() => c.joinById(code, opts(s.i)));
          hook(s); rejoined++; break;
        } catch { await sleep(200); }
      }
      if (s.gone) errors.push(`client ${s.i} could not rejoin after the redeploy`);
    }
  }

  const sampler = setInterval(() => {
    const st = state();
    maxSeen = Math.max(maxSeen, st?.players.size ?? 0);
    log(`t=${Math.round(elapsed())}s phase=${st?.phase} mode=${st?.mode} players=${st?.players.size} rss=${mb(process.memoryUsage().rss)}MB lagP99=${(lag.percentile(99) / 1e6).toFixed(1)}ms`);
  }, 10000);

  let redeployed = !o.redeployAtSeconds;
  while (elapsed() < o.seconds) {
    await sleep(250);
    if (!redeployed && elapsed() >= o.redeployAtSeconds!) { redeployed = true; await redeploy(); }
  }
  stop = true;
  clearInterval(driveTimer); clearInterval(chaosTimer); clearInterval(sampler); if (dropTimer) clearInterval(dropTimer);
  await hostLoop;
  const secs = elapsed();
  const live = sims.filter((s) => !s.gone).length;
  if (live < n) errors.push(`${n - live} of ${n} clients were not connected at the end`);
  const report: SoakReport = {
    seconds: Math.round(secs), players: n, phases: [...phases], modesPlayed: [...modesPlayed], drops, reconnects, redeploys, rejoined, errors, socketErrors,
    rssStartMb: mb(rssStart), rssEndMb: mb(process.memoryUsage().rss), loopLagP99Ms: +(lag.percentile(99) / 1e6).toFixed(1), maxPlayersSeen: maxSeen,
    messagesPerClientPerSecond: Math.round(msgs / n / secs), downKbPerClientPerSecond: Math.round(bytes / n / secs / 1024),
  };
  lag.disable();
  for (const s of sims) await s.room.leave().catch(() => {});
  await server.gracefullyShutdown(false);
  return report;
}
