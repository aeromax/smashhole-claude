import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Client, type Room } from '@colyseus/sdk';
import { GROUND_CHUNK_BYTES, GROUND_MAX_CHUNKS, MSG, MUTATOR_IDS, groundConfig, maps, ONLINE, comedyConfig, decodeSnapshot, encodeSnapshot, modesConfig, serverConfig, type CarSnapshot, type GameEvent, type ResultsMsg, type Vec3 } from '@smashhole/shared';
import { mkdtempSync, readFileSync, existsSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import { fileURLToPath } from 'node:url';
import { matchMaker } from '@colyseus/core';
import { createServer } from './app.ts';
import { createGrid } from '../../client/src/sim/ground.ts';
import { chunkGround, groundInbox, packGround } from '../../client/src/net/groundSync.ts';

const port = 34567;
const server = createServer();
const url = `http://localhost:${port}`;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 8000) {
  const t0 = Date.now();
  while (!cond()) { if (Date.now() - t0 > ms) throw new Error('timed out'); await wait(20); }
}

beforeAll(async () => { await server.listen(port); });
afterAll(async () => { await server.gracefullyShutdown(false); });

describe('server', () => {
  it('lists online players and relays direct chat only to the named player', async () => {
    const a = await new Client(url).joinOrCreate(ONLINE.room, { nickname: 'Ann' });
    const b = await new Client(url).joinOrCreate(ONLINE.room, { nickname: 'Bob' });
    const c = await new Client(url).joinOrCreate(ONLINE.room, { nickname: 'Cat' });
    expect(b.roomId).toBe(a.roomId);
    await until(() => a.state.users.size === 3);
    const got: Record<string, unknown[]> = { b: [], c: [] };
    b.onMessage(ONLINE.chat, (m) => got.b!.push(m));
    c.onMessage(ONLINE.chat, (m) => got.c!.push(m));
    a.send(ONLINE.chat, { to: b.sessionId, text: 'hi bob' });
    a.send(ONLINE.chat, { to: a.sessionId, text: 'me' });
    await until(() => got.b!.length === 1);
    await wait(100);
    expect(got.b).toEqual([{ from: a.sessionId, text: 'hi bob' }]);
    expect(got.c).toEqual([]);
    await c.leave();
    await until(() => a.state.users.size === 2);
    await a.leave(); await b.leave();
  });

  it('answers the health check over IPv6 localhost', async () => {
    const res = await fetch(`http://[::1]:${port}/healthz`);
    expect(await res.json()).toMatchObject({ ok: true, rooms: expect.any(Number), players: expect.any(Number) });
  });

  it('creates a room with a 4-letter code that a second player can join', async () => {
    const a = await new Client(url).create(serverConfig.roomName, { nickname: 'Dave' });
    expect(a.roomId).toMatch(/^[A-HJ-NP-Z]{4}$/);
    const b = await new Client(url).joinById(a.roomId, { nickname: 'Mike' });
    await until(() => a.state.players.size === 2);
    expect(a.state.hostId).toBe(a.sessionId);
    expect(b.state.players.get(b.sessionId)?.nickname).toBe('Mike');
    await a.leave(); await b.leave();
  });

  it('lets only the host add bots, never makes one host, and drops them when the host leaves', async () => {
    const host = await new Client(url).create(serverConfig.roomName, { nickname: 'Host' });
    const guest = await new Client(url).joinById(host.roomId, { nickname: 'Guest' });
    const tokenFor = (r: Room) => new Promise<string | undefined>((resolve) => {
      const off = r.onMessage(MSG.botToken, (m: { token: string }) => { off(); resolve(m.token); });
      r.send(MSG.botToken);
      setTimeout(() => { off(); resolve(undefined); }, 500);
    });
    const joinAs = (owner: string, botToken?: string) => new Client(url).joinById(host.roomId, { nickname: 'Sneaky', bot: owner, botToken });
    // The guest can't get a token, and the host's public id alone (no token, a made-up one) isn't enough.
    expect(await tokenFor(guest)).toBeUndefined();
    await expect(joinAs(host.sessionId)).rejects.toThrow(/host/);
    await expect(joinAs(host.sessionId, 'f'.repeat(32))).rejects.toThrow(/host/);
    // A real token works exactly once.
    const token = (await tokenFor(host))!;
    expect(token).toMatch(/^[0-9a-f]{32}$/);
    await expect(joinAs(guest.sessionId, token)).rejects.toThrow(/host/); // a host's token, claimed for someone else, is spent
    await expect(joinAs(host.sessionId, token)).rejects.toThrow(/host/);
    const fresh = (await tokenFor(host))!;
    const bot = await new Client(url).joinById(host.roomId, { nickname: 'Dent Vader', bot: host.sessionId, botToken: fresh });
    await expect(joinAs(host.sessionId, fresh)).rejects.toThrow(/host/);
    await until(() => guest.state.players.size === 3);
    expect(guest.state.players.get(bot.sessionId)?.bot).toBe(host.sessionId);
    expect(guest.state.players.get(guest.sessionId)?.bot).toBe('');
    // Bots get no snapshot relays (their host already has every car); people still do.
    let botSnaps = 0, guestSnaps = 0;
    bot.onMessage(MSG.snapshot, () => { botSnaps++; });
    guest.onMessage(MSG.snapshot, () => { guestSnaps++; });
    const snap: CarSnapshot = { seq: 0, time: 0, life: 0, pos: [0, 1, 0], rot: [0, 0, 0, 1], vel: [0, 0, 0], angVel: [0, 0, 0], steer: 0, throttle: 0, brake: 0, rpm: 0, wheelSpin: [0, 0, 0, 0], suspension: [0, 0, 0, 0] };
    host.sendBytes(MSG.snapshot, encodeSnapshot(snap));
    await until(() => guestSnaps > 0);
    await wait(200);
    expect(botSnaps).toBe(0);
    await host.leave();
    await until(() => guest.state.players.size === 1);
    expect(guest.state.hostId).toBe(guest.sessionId);
    await guest.leave();
  });

  it('keeps bots off maps that turn them off', async () => {
    expect(maps['quarry-pit']!.bots).toBe(false);
    const host = await new Client(url).create(serverConfig.roomName, { nickname: 'Host' });
    const tokenFor = () => new Promise<string | undefined>((resolve) => {
      const off = host.onMessage(MSG.botToken, (m: { token: string }) => { off(); resolve(m.token); });
      host.send(MSG.botToken);
      setTimeout(() => { off(); resolve(undefined); }, 500);
    });
    const anyBot = () => [...host.state.players.values()].some((p) => p.bot);
    await new Client(url).joinById(host.roomId, { nickname: 'Bot', bot: host.sessionId, botToken: (await tokenFor())! });
    await until(anyBot);
    // Switching to a no-bots map sends the bots home, and no new token is handed out there.
    host.send(MSG.host, { action: 'map', map: 'quarry-pit' });
    await until(() => host.state.mapId === 'quarry-pit' && !anyBot(), 2000);
    expect(await tokenFor()).toBeUndefined();
    // Back on a bots map they're welcome again.
    host.send(MSG.host, { action: 'map', map: 'the-pit' });
    await until(() => host.state.mapId === 'the-pit');
    expect(await tokenFor()).toMatch(/^[0-9a-f]{32}$/);
    // A token fetched before the switch is no good after it.
    const early = (await tokenFor())!;
    host.send(MSG.host, { action: 'map', map: 'quarry-pit' });
    await until(() => host.state.mapId === 'quarry-pit');
    await expect(new Client(url).joinById(host.roomId, { nickname: 'Late', bot: host.sessionId, botToken: early })).rejects.toThrow();
    // A bot whose connection dropped (seat held for reconnection) is sent home too.
    host.send(MSG.host, { action: 'map', map: 'the-pit' });
    await until(() => host.state.mapId === 'the-pit');
    const bot = await new Client(url).joinById(host.roomId, { nickname: 'Flaky', bot: host.sessionId, botToken: (await tokenFor())! });
    await until(() => host.state.players.get(bot.sessionId)?.connected === true);
    const seat = matchMaker.getLocalRoomById(host.roomId).clients.find((c) => c.sessionId === bot.sessionId) as unknown as { ref: { terminate(): void } };
    seat.ref.terminate();
    await until(() => host.state.players.get(bot.sessionId)?.connected === false);
    host.send(MSG.host, { action: 'map', map: 'quarry-pit' });
    await until(() => host.state.mapId === 'quarry-pit' && !host.state.players.has(bot.sessionId), 2000);
    await host.leave();
  }, 30000);

  it('keeps a dropped player\'s seat and lets them back in place', async () => {
    const a = await new Client(url).create(serverConfig.roomName, { nickname: 'A' });
    const b = await new Client(url).joinById(a.roomId, { nickname: 'B' });
    await until(() => a.state.players.size === 2);
    const bid = b.sessionId;
    // Cut B's socket without consent: the server holds the seat and the SDK reconnects on its own.
    let dropped = false, back = false;
    b.reconnection.minUptime = 0; // the SDK waits 5 s of uptime before its first retry; a fresh test room hasn't had it
    b.onDrop(() => { dropped = true; });
    b.onReconnect(() => { back = true; });
    // Kill the socket from the server side, as a dead network would (no close frame, so no consent).
    const seat = matchMaker.getLocalRoomById(a.roomId).clients.find((c) => c.sessionId === bid) as unknown as { ref: { terminate(): void } };
    seat.ref.terminate();
    await until(() => dropped && back, 15000);
    expect(b.sessionId).toBe(bid);
    await until(() => a.state.players.get(bid)?.connected === true);
    expect(a.state.players.size).toBe(2);
    await a.leave(); await b.leave();
  }, 30000);

  it('recreates a gone room under the same code, and refuses a code that is taken', async () => {
    const a = await new Client(url).create(serverConfig.roomName, { code: 'ZZZA' });
    expect(a.roomId).toBe('ZZZA');
    await expect(new Client(url).create(serverConfig.roomName, { code: 'zzza' })).rejects.toThrow();
    await expect(new Client(url).create(serverConfig.roomName, { code: 'no' })).rejects.toThrow();
    await a.leave();
  });

  it('rejects the wrong password when one is set', async () => {
    process.env.SERVER_PASSWORD = 'letmein';
    await expect(new Client(url).create(serverConfig.roomName, { password: 'nope' })).rejects.toThrow();
    const ok = await new Client(url).create(serverConfig.roomName, { password: 'letmein' });
    delete process.env.SERVER_PASSWORD;
    await ok.leave();
  });

  it('relays impacts only from the victim, for its current life', async () => {
    const a = await new Client(url).create(serverConfig.roomName, {});
    const b = await new Client(url).joinById(a.roomId, {});
    const got: unknown[] = [];
    b.onMessage(MSG.impact, (m) => got.push(m));
    b.onMessage(MSG.impactLog, () => {});
    const ev = { carId: a.sessionId, life: 0, partId: 'hood', localPoint: [0, 0, 2], localDir: [0, 0, -1], magnitude: 2, impulse: 9000, seed: 7, attackerId: b.sessionId };
    a.send(MSG.impact, ev);
    a.send(MSG.impact, { ...ev, carId: b.sessionId }); // not your car: dropped
    a.send(MSG.impact, { ...ev, life: 5 }); // stale life: dropped
    a.send(MSG.impact, { ...ev, attackerId: 'ghost' }); // unknown attacker: relayed as attacker-less
    await wait(300);
    expect(got).toEqual([ev, { ...ev, attackerId: null }]);
    await a.leave(); await b.leave();
  });

  it('runs a Classic Derby round to the right winner and points', async () => {
    const a = await new Client(url).create(serverConfig.roomName, { nickname: 'A' });
    const b = await new Client(url).joinById(a.roomId, { nickname: 'B' });
    const events: GameEvent[] = [];
    for (const r of [a, b] as Room[]) { r.onMessage(MSG.impactLog, () => {}); r.onMessage(MSG.impact, () => {}); }
    a.onMessage(MSG.gameEvent, (e: GameEvent) => events.push(e));
    await until(() => a.state.players.size === 2);
    a.send(MSG.host, { action: 'start', mode: 'derby' });
    await until(() => a.state.phase === 'countdown');
    await until(() => a.state.phase === 'playing', (modesConfig.countdownSeconds + 1) * 1000);
    expect(a.state.mode).toBe('derby');
    const life = a.state.players.get(a.sessionId)!.life;
    // B rams A, then A's engine blows: B gets the wreck credit and the round.
    a.send(MSG.impact, { carId: a.sessionId, life, partId: 'hood', localPoint: [0, 0, 2], localDir: [0, 0, -1], magnitude: 3, impulse: 20000, seed: 1, attackerId: b.sessionId });
    await wait(100);
    a.send(MSG.wrecked, { life, cause: 'crash' });
    await until(() => a.state.phase === 'roundEnd');
    expect(a.state.winnerId).toBe(b.sessionId);
    const pb = a.state.players.get(b.sessionId)!;
    expect(pb.score).toBe(modesConfig.derby.wreckPoints + modesConfig.derby.winPoints);
    expect(events).toContainEqual({ type: 'wreck', victim: a.sessionId, attacker: b.sessionId, cause: 'crash', impulse: 20000, seq: 1 });
    expect(events).toContainEqual({ type: 'roundEnd', winner: b.sessionId, round: 1 });
    await a.leave(); await b.leave();
  }, 15000);
});

describe('mode arbitration over the wire', () => {
  const base: CarSnapshot = {
    seq: 0, time: 0, life: 0, pos: [0, 0, 0], rot: [0, 0, 0, 1], vel: [0, 0, 0], angVel: [0, 0, 0],
    steer: 0, throttle: 0, brake: 0, rpm: 0, wheelSpin: [0, 0, 0, 0], suspension: [0, 0, 0, 0],
  };
  const snap = (r: Room, pos: Vec3, vel: Vec3 = [0, 0, 0]) => r.sendBytes(MSG.snapshot, encodeSnapshot({ ...base, life: r.state.players.get(r.sessionId)!.life, pos, vel }));

  it('4 players in CTF: three simultaneous rams on the carrier award the flag once; far-away claims are ignored', async () => {
    const host = await new Client(url).create(serverConfig.roomName, { nickname: 'P0' });
    const rooms: Room[] = [host];
    for (let i = 1; i < 4; i++) rooms.push(await new Client(url).joinById(host.roomId, { nickname: `P${i}` }));
    const events: GameEvent[] = [];
    for (const r of rooms) { r.onMessage(MSG.impactLog, () => {}); r.onMessage(MSG.impact, () => {}); r.onMessage(MSG.snapshot, () => {}); }
    host.onMessage(MSG.gameEvent, (e: GameEvent) => events.push(e));
    await until(() => host.state.players.size === 4);
    host.send(MSG.host, { action: 'start', mode: 'ctf' });
    await until(() => host.state.phase === 'playing', (modesConfig.countdownSeconds + 2) * 1000);
    const [p0, p1, p2, p3] = rooms as [Room, Room, Room, Room];
    snap(p0, [0, 1, 0]); snap(p1, [40, 1, 0]); snap(p2, [-40, 1, 0]); snap(p3, [0, 1, 30]);
    await until(() => host.state.holderId === p0.sessionId);
    // A claim from across the arena is rejected.
    p3.send(MSG.hitClaim, { targetId: p0.sessionId, impulse: 50000, time: 0 });
    await wait(modesConfig.claimImmunitySeconds * 1000 + 200);
    expect(host.state.holderId).toBe(p0.sessionId);
    // Everyone piles in at once, and the carrier reports each hit too.
    snap(p0, [0, 1, 0], [0, 0, 0]); snap(p1, [3, 1, 0], [-12, 0, 0]); snap(p2, [-3, 1, 0], [12, 0, 0]); snap(p3, [0, 1, 3], [0, 0, -12]);
    await wait(150);
    const life = host.state.players.get(p0.sessionId)!.life;
    for (const r of [p1, p2, p3]) {
      r.send(MSG.hitClaim, { targetId: p0.sessionId, impulse: 20000, time: 0 });
      p0.send(MSG.impact, { carId: p0.sessionId, life, partId: 'door_l', localPoint: [1, 0, 0], localDir: [-1, 0, 0], magnitude: 2, impulse: 20000, seed: 1, attackerId: r.sessionId });
    }
    await wait(400);
    const steals = events.filter((e) => e.type === 'transfer' && e.what === 'flagSteal');
    expect(steals.length).toBe(1);
    const carriers = [...host.state.players.entries()].filter(([, p]) => p.role === 'carrier').map(([id]) => id);
    expect(carriers).toEqual([host.state.holderId]);
    expect(host.state.holderId).not.toBe(p0.sessionId);
    for (const r of rooms) await r.leave();
  }, 20000);

  it('drops a car snapshot that teleports, but not a flip reset or a fall back to spawn', async () => {
    const a = await new Client(url).create(serverConfig.roomName, {});
    const b = await new Client(url).joinById(a.roomId, {});
    const seen: number[] = [];
    b.onMessage(MSG.snapshot, (bytes: Uint8Array) => seen.push(decodeSnapshot(bytes.subarray(1))!.pos[0]));
    for (const r of [a, b]) { r.onMessage(MSG.impactLog, () => {}); r.onMessage(MSG.gameEvent, () => {}); }
    await until(() => a.state.players.size === 2);
    snap(a, [0, 1, 0]); await wait(50);
    snap(a, [400, 1, 0]); await wait(50); // teleport across the map: dropped
    snap(a, [1, 2.2, 0]); await wait(50); // flip reset lifts it in place: kept
    await wait(300); snap(a, [2, -30, 0]); await wait(300); // falls out of the map...
    snap(a, [300, 1, 0]); await wait(50); // ...somewhere that isn't a spawn point: dropped
    snap(a, [44, 1, 0]); await wait(50); // ...back on The Pit's first spawn point: kept
    a.sendBytes(MSG.snapshot, encodeSnapshot({ ...base, life: 99, pos: [45, 1, 0] })); await wait(100); // another life: dropped
    expect(seen).toEqual([0, 1, 2, 44]);
    await a.leave(); await b.leave();
  });

  it('asks the host for the ground when someone joins a terrain map and relays its chunks to the joiner only', async () => {
    const quiet = (r: Room) => { r.onMessage(MSG.impactLog, () => {}); r.onMessage(MSG.props, () => {}); };
    const a = await new Client(url).create(serverConfig.roomName, {});
    const asks: unknown[] = [], aGot: Uint8Array[] = [];
    a.onMessage(MSG.ground, (m: unknown) => { if (m instanceof Uint8Array) aGot.push(m); else asks.push(m); });
    quiet(a);
    await until(() => a.state.players?.size === 1);
    expect(asks).toEqual([]); // nobody to ask for the first player
    const joiner = async () => {
      const r = await new Client(url).joinById(a.roomId, {}), got: Uint8Array[] = [];
      r.onMessage(MSG.ground, (m: Uint8Array) => got.push(m));
      quiet(r);
      await until(() => asks.length === joiners.length + 1);
      joiners.push(r);
      return { r, got };
    };
    const joiners: Room[] = [];
    const b = await joiner(), c = await joiner(), d = await joiner();
    expect(asks).toEqual([b, c, d].map((j) => ({ for: j.r.sessionId })));

    // b: a rutted grid that packs past the transport's 4 KB cap arrives whole and unpacks.
    const src = createGrid(maps['the-pit']!)!;
    let s = 1;
    for (let i = 0; i < src.height.length; i += 16) { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; src.height[i] = -(s % 60) * 0.005; src.disturbed[i] = s >>> 24; }
    const packed = await packGround(src);
    expect(packed.byteLength).toBeGreaterThan(4096);
    const chunks = chunkGround(packed);
    b.r.sendBytes(MSG.ground, chunks[0]!); // nobody is waiting on b: dropped
    for (const ch of chunks) a.sendBytes(MSG.ground, ch);
    await until(() => b.got.length === chunks.length);
    const dst = createGrid(maps['the-pit']!)!, inbox = groundInbox(() => dst, () => {});
    inbox.open();
    let applied = false;
    for (const ch of b.got) applied = await inbox.receive(ch);
    expect(applied).toBe(true);
    expect(dst.disturbed).toEqual(src.disturbed);

    // c: a snapshot claiming more than GROUND_MAX_CHUNKS chunks reaches nobody.
    const chunk = (index: number, count: number, payload: number) => {
      const out = new Uint8Array(4 + payload), v = new DataView(out.buffer);
      v.setUint16(0, index, true); v.setUint16(2, count, true);
      return out;
    };
    a.sendBytes(MSG.ground, chunk(0, GROUND_MAX_CHUNKS + 1, 100));
    // d: full chunks past snapshotMaxBytes: relayed until the total goes over, then d is dropped and never sees the last.
    for (let i = 0; i < GROUND_MAX_CHUNKS; i++) a.sendBytes(MSG.ground, chunk(i, GROUND_MAX_CHUNKS, GROUND_CHUNK_BYTES - 4));
    a.sendBytes(MSG.ground, chunk(0, 1, 10)); // nobody waiting on a any more: dropped
    const under = Math.floor(groundConfig.snapshotMaxBytes / (GROUND_CHUNK_BYTES - 4));
    await until(() => d.got.length === under);
    await wait(300);
    expect(d.got.length).toBe(under);
    expect(c.got).toEqual([]);
    expect(b.got.length).toBe(chunks.length);
    expect(aGot).toEqual([]);
    for (const r of [a, ...joiners]) await r.leave();
  });

  it('a joiner whose source never answers stops holding up the next joiner\'s ground', async () => {
    const quiet = (r: Room) => { r.onMessage(MSG.impactLog, () => {}); r.onMessage(MSG.props, () => {}); };
    const realNow = Date.now.bind(Date);
    let skew = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + skew);
    try {
      const a = await new Client(url).create(serverConfig.roomName, {});
      const asks: unknown[] = [];
      a.onMessage(MSG.ground, (m: unknown) => { if (!(m instanceof Uint8Array)) asks.push(m); });
      quiet(a);
      await until(() => a.state.players?.size === 1);
      const joiner = async () => {
        const r = await new Client(url).joinById(a.roomId, {}), got: Uint8Array[] = [];
        r.onMessage(MSG.ground, (m: Uint8Array) => got.push(m));
        quiet(r);
        return { r, got };
      };
      const b = await joiner();
      await until(() => asks.length === 1); // a never answers b
      skew = 5000;
      const c = await joiner();
      await until(() => asks.length === 2);
      const one = new Uint8Array(14), v = new DataView(one.buffer);
      v.setUint16(0, 0, true); v.setUint16(2, 1, true);
      a.sendBytes(MSG.ground, one);
      await until(() => c.got.length === 1, 2000);
      expect(b.got).toEqual([]);
      for (const r of [a, b.r, c.r]) await r.leave();
    } finally { clock.mockRestore(); }
  });

  it('starting Sumo moves the room to The Plate, and the lobby comes back to The Pit', async () => {
    const a = await new Client(url).create(serverConfig.roomName, {});
    a.onMessage(MSG.impactLog, () => {}); a.onMessage(MSG.gameEvent, () => {});
    await until(() => a.state.players?.size === 1);
    const life = a.state.players.get(a.sessionId)!.life;
    a.send(MSG.host, { action: 'start', mode: 'sumo' });
    await until(() => a.state.phase === 'countdown');
    expect(a.state.mapId).toBe('the-plate');
    expect(a.state.rounds).toBe(modesConfig.sumo.rounds);
    expect(a.state.players.get(a.sessionId)!.life).toBe(life + 1); // fresh car on the new map
    a.send(MSG.host, { action: 'stop' });
    await until(() => a.state.phase === 'lobby');
    expect(a.state.mapId).toBe('the-pit');
    await a.leave();
  });
});

describe('voice token', () => {
  const ask = (r: Room) => new Promise<{ token?: string; url?: string; error?: string }>((resolve) => { r.onMessage(MSG.voiceToken, resolve); r.send(MSG.voiceToken); });

  it('says voice is off without LiveKit env', async () => {
    const a = await new Client(url).create(serverConfig.roomName, {});
    expect((await ask(a)).error).toMatch(/not configured/);
    await a.leave();
  });

  it('mints a 6 h token scoped to the room, always for the asking session (no impersonation)', async () => {
    Object.assign(process.env, { LIVEKIT_URL: 'wss://example.livekit.cloud', LIVEKIT_API_KEY: 'devkey', LIVEKIT_API_SECRET: 'secret-secret-secret-secret-secret' });
    try {
      const a = await new Client(url).create(serverConfig.roomName, { nickname: 'Dave' });
      const b = await new Client(url).joinById(a.roomId, { nickname: 'Mike' });
      for (const r of [a, b]) r.onMessage(MSG.impactLog, () => {});
      const res = await ask(b);
      expect(res.url).toBe('wss://example.livekit.cloud');
      const claims = JSON.parse(Buffer.from(res.token!.split('.')[1]!, 'base64url').toString()) as { sub: string; exp: number; video: Record<string, unknown> };
      expect(claims.sub).toBe(b.sessionId);
      expect(claims.video).toMatchObject({ room: a.roomId, roomJoin: true, canPublishData: false });
      expect(claims.exp - Math.floor(Date.now() / 1000)).toBeGreaterThan(5.9 * 3600);
      const http = await fetch(`${url}/api/voice-token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ roomCode: a.roomId, sessionId: a.sessionId }) });
      expect(http.status).toBe(404); // the old HTTP endpoint that trusted a client-supplied sessionId is gone
      await a.leave(); await b.leave();
    } finally {
      delete process.env.LIVEKIT_URL; delete process.env.LIVEKIT_API_KEY; delete process.env.LIVEKIT_API_SECRET;
    }
  });
});

describe('garage and Car Prep publishing', () => {
  it('lists the shipped cars, each with its model', async () => {
    const list = await (await fetch(`${url}/api/cars`)).json() as { def: { id: string; model?: string } }[];
    const ids = list.map((c) => c.def.id);
    for (const id of ['shitbox', 'sedan', 'muscle', 'pickup', 'garbage-truck', 'hearse']) {
      expect(ids).toContain(id);
      expect((await fetch(`${url}/content/cars/${id}/car.glb`)).status).toBe(200);
    }
    expect((await fetch(`${url}/content/cars/..%2F..%2Fpackage.json/car.glb`)).status).toBe(404);
  });

  it('players pick a garage car in the lobby; unknown ids are ignored; a change respawns', async () => {
    const a = await new Client(url).create(serverConfig.roomName, { nickname: 'Garage', car: 'muscle' });
    await until(() => a.state.players?.get(a.sessionId)?.car === 'muscle');
    const life = a.state.players.get(a.sessionId)!.life;
    a.send(MSG.setup, { car: 'no-such-car' });
    a.send(MSG.setup, { car: 'hearse' });
    await until(() => a.state.players?.get(a.sessionId)?.car === 'hearse');
    expect(a.state.players.get(a.sessionId)!.life).toBe(life + 1);
    await a.leave();
  });

  it('admin API: off without ADMIN_PASSWORD, refuses a wrong one, publishes a model carrying its car.json', async () => {
    const post = (body: Uint8Array | undefined, pw?: string) => fetch(`${url}/api/admin/cars`, {
      method: 'POST', body: body as BodyInit | undefined, headers: { 'Content-Type': 'model/gltf-binary', ...(pw ? { Authorization: `Bearer ${pw}` } : {}) },
    });
    delete process.env.ADMIN_PASSWORD;
    expect((await post(new Uint8Array(4), 'x')).status).toBe(503);
    process.env.ADMIN_PASSWORD = 'pit-boss';
    process.env.CARS_DIR = mkdtempSync(`${tmpdir()}/cars-`);
    try {
      expect((await post(new Uint8Array(4), 'wrong')).status).toBe(401);
      // A Car Prep-style upload: the shipped shitbox model with its car.json in the scene extras, under a new id.
      await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready]);
      const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
      const root = new URL('../../../content/cars/shitbox/', import.meta.url);
      const doc = await io.read(new URL('car.glb', root).pathname);
      const def = { ...JSON.parse(readFileSync(new URL('car.json', root), 'utf8')), id: 'roundtrip' };
      doc.getRoot().listScenes()[0]!.setExtras({ smashhole: def });
      const res = await post(await io.writeBinary(doc), 'pit-boss');
      expect(res.status).toBe(200);
      expect(existsSync(`${process.env.CARS_DIR}/roundtrip/car.glb`)).toBe(true);
      const list = await (await fetch(`${url}/api/cars`)).json() as { def: { id: string } }[];
      expect(list.map((c) => c.def.id)).toContain('roundtrip');
      // A car.json naming a node the model doesn't have is refused.
      doc.getRoot().listScenes()[0]!.setExtras({ smashhole: { ...def, id: 'broken', parts: [...def.parts, { id: 'x', type: 'hood', node: 'nope', maxCrush: 0.2 }] } });
      const bad = await post(await io.writeBinary(doc), 'pit-boss');
      expect(bad.status).toBe(400);
      expect(((await bad.json()) as { error: string }).error).toContain('nope');
      // Delete: a published car goes, a built-in one is refused.
      const del = (id: string) => fetch(`${url}/api/admin/cars/${id}`, { method: 'DELETE', headers: { Authorization: 'Bearer pit-boss' } });
      expect((await del('roundtrip')).status).toBe(204);
      expect(existsSync(`${process.env.CARS_DIR}/roundtrip`)).toBe(false);
      expect(((await (await fetch(`${url}/api/cars`)).json()) as { def: { id: string } }[]).map((c) => c.def.id)).not.toContain('roundtrip');
      const builtIn = await del('shitbox');
      expect(builtIn.status).toBe(400);
      expect(((await builtIn.json()) as { error: string }).error).toContain('built into');
      // Past 20 wrong passwords in the window, admin stops checking passwords at all.
      const guesses = await Promise.all(Array.from({ length: 20 }, () => post(undefined, 'guess')));
      expect(guesses.filter((r) => r.status === 401).length).toBeGreaterThanOrEqual(17); // 3 already spent above
      expect((await post(undefined, 'pit-boss')).status).toBe(429);
    } finally {
      delete process.env.ADMIN_PASSWORD;
      delete process.env.CARS_DIR;
    }
  });
});

describe('humor layer over the wire', () => {
  const quiet = (r: Room) => { r.onMessage(MSG.impactLog, () => {}); r.onMessage(MSG.impact, () => {}); r.onMessage(MSG.snapshot, () => {}); r.onMessage(MSG.props, () => {}); r.onMessage(MSG.propOwn, () => {}); };

  it('only the host sets the Filth Level and mutators, only in the lobby; Random 2 picks two; all ten stack', async () => {
    const a = await new Client(url).create(serverConfig.roomName, {});
    const b = await new Client(url).joinById(a.roomId, {});
    for (const r of [a, b]) { quiet(r); r.onMessage(MSG.gameEvent, () => {}); }
    await until(() => a.state.players?.size === 2);
    expect(a.state.filth).toBe('filthy');
    expect(a.state.mutators).toBe('');
    b.send(MSG.host, { action: 'filth', filth: 'mild' });
    b.send(MSG.host, { action: 'mutators', mutators: ['pinball'] });
    await wait(200);
    expect(a.state.filth).toBe('filthy');
    expect(a.state.mutators).toBe('');
    a.send(MSG.host, { action: 'filth', filth: 'mild' });
    await until(() => a.state.filth === 'mild');
    a.send(MSG.host, { action: 'mutators', random: true });
    await until(() => a.state.mutators.split(',').filter(Boolean).length === 2);
    a.send(MSG.host, { action: 'mutators', mutators: [...MUTATOR_IDS] });
    await until(() => a.state.mutators.split(',').length === 10);
    expect(a.state.mutators.split(',').sort()).toEqual([...MUTATOR_IDS].sort());
    a.send(MSG.host, { action: 'mutators', mutators: ['not-a-mutator'] }); // rejected by the schema: unchanged
    await wait(150);
    expect(a.state.mutators.split(',')).toHaveLength(10);
    await a.leave(); await b.leave();
  });

  it('sends a numbered wreck with its kill feed line and announcer cues; stats trigger air and rollover cues; horns reach the others', async () => {
    const a = await new Client(url).create(serverConfig.roomName, { nickname: 'Dave' });
    const b = await new Client(url).joinById(a.roomId, { nickname: 'Mike' });
    const c = await new Client(url).joinById(a.roomId, { nickname: 'Cat' });
    for (const r of [a, b, c]) quiet(r);
    const events: GameEvent[] = [], fx: unknown[] = [];
    a.onMessage(MSG.gameEvent, (e: GameEvent) => events.push(e));
    b.onMessage(MSG.gameEvent, () => {});
    c.onMessage(MSG.gameEvent, () => {});
    b.onMessage(MSG.fx, (m) => fx.push(m));
    await until(() => a.state.players?.size === 3);
    a.send(MSG.host, { action: 'start', mode: 'derby' });
    await until(() => a.state.phase === 'playing', (modesConfig.countdownSeconds + 2) * 1000);
    const life = a.state.players.get(b.sessionId)!.life;
    b.send(MSG.impact, { carId: b.sessionId, life, partId: 'hood', localPoint: [0, 0, 2], localDir: [0, 0, -1], magnitude: 3, impulse: 60000, seed: 1, attackerId: a.sessionId });
    await wait(100);
    b.send(MSG.wrecked, { life, cause: 'crash' });
    a.send(MSG.stat, { air: 4, flips: 1 });
    c.send(MSG.fx, { k: 'horn', v: 3 });
    b.send(MSG.fx, { k: 'horn', v: 99 }); // not a horn: dropped
    await until(() => events.some((e) => e.type === 'cue' && e.cue === 'rollover'));
    const cues = events.filter((e) => e.type === 'cue').map((e) => e.type === 'cue' && e.cue);
    expect(cues).toEqual(expect.arrayContaining(['round_start', 'first_blood', 'big_air', 'rollover']));
    expect(events.find((e) => e.type === 'wreck')).toMatchObject({ victim: b.sessionId, attacker: a.sessionId, impulse: 60000, seq: 1 });
    const feed = events.find((e) => e.type === 'feed');
    expect(feed && feed.type === 'feed' && feed.text).toMatch(/Dave/);
    expect(feed && feed.type === 'feed' && feed.text).toMatch(/Mike/);
    await until(() => fx.length > 0);
    expect(fx).toEqual([{ k: 'horn', v: 3, id: c.sessionId }]);
    for (const r of [a, b, c]) await r.leave();
  }, 20000);

  it('ends a match with the Repair Bills, 3+ awards and the best wreck, and Again starts another', async () => {
    const a = await new Client(url).create(serverConfig.roomName, { nickname: 'Dave' });
    const b = await new Client(url).joinById(a.roomId, { nickname: 'Mike' });
    for (const r of [a, b]) { quiet(r); r.onMessage(MSG.gameEvent, () => {}); }
    let results: ResultsMsg | undefined;
    b.onMessage(MSG.results, (m: ResultsMsg) => { results = m; });
    await until(() => a.state.players?.size === 2);
    a.send(MSG.host, { action: 'start', mode: 'derby' });
    for (let round = 1; round <= modesConfig.derby.rounds; round++) {
      await until(() => a.state.phase === 'playing' && a.state.round === round, 12000);
      const life = a.state.players.get(b.sessionId)!.life;
      b.send(MSG.impact, { carId: b.sessionId, life, partId: 'hood', localPoint: [0, 0, 2], localDir: [0, 0, -1], magnitude: 3, impulse: 8000 * round, seed: 1, attackerId: a.sessionId });
      await wait(60);
      b.send(MSG.wrecked, { life, cause: 'crash' });
      await until(() => a.state.phase === 'roundEnd' || a.state.phase === 'results', 5000);
    }
    await until(() => a.state.phase === 'results', 12000);
    await until(() => !!results);
    expect(results!.awards.length).toBeGreaterThanOrEqual(3);
    expect(results!.bills.map((x) => x.nickname).sort()).toEqual(['Dave', 'Mike']);
    for (const bill of results!.bills) expect(bill.lines.reduce((t, l) => t + l.amount, 0)).toBe(bill.total);
    const mike = results!.bills.find((x) => x.nickname === 'Mike')!;
    expect(mike.total).toBeGreaterThan(comedyConfig.bill.baseFee);
    expect(results!.best).toMatchObject({ victimName: 'Mike', attackerName: 'Dave', impulse: 8000 * modesConfig.derby.rounds, seq: modesConfig.derby.rounds });
    // A late joiner during the results screen still gets them.
    const late = await new Client(url).joinById(a.roomId, { nickname: 'Late' });
    let lateGot: ResultsMsg | undefined;
    late.onMessage(MSG.results, (m: ResultsMsg) => { lateGot = m; });
    quiet(late); late.onMessage(MSG.gameEvent, () => {});
    await until(() => !!lateGot);
    // Only the host can play again.
    b.send(MSG.host, { action: 'again' });
    await wait(150);
    expect(a.state.phase).toBe('results');
    a.send(MSG.host, { action: 'again' });
    await until(() => a.state.phase === 'countdown');
    expect(a.state.round).toBe(0);
    for (const r of [a, b, late]) await r.leave();
  }, 60000);

  it('lists announcer clips dropped into a cue folder, and serves them', async () => {
    const dir = fileURLToPath(new URL('../../../content/packs/announcer/winner', import.meta.url));
    const file = `${dir}/zz-test-clip.ogg`;
    mkdirSync(dir, { recursive: true });
    try {
      writeFileSync(file, 'OggS fake');
      const list = await (await fetch(`${url}/api/announcer`)).json() as Record<string, string[]>;
      expect(list.winner).toContain('/content/packs/announcer/winner/zz-test-clip.ogg');
      expect((await fetch(`${url}/content/packs/announcer/winner/zz-test-clip.ogg`)).status).toBe(200);
      expect((await fetch(`${url}/content/packs/announcer/winner/..%2Fannouncer.json`)).status).toBe(404);
      expect((await fetch(`${url}/content/packs/announcer/nope/zz-test-clip.ogg`)).status).toBe(404);
    } finally { rmSync(file, { force: true }); }
    expect(((await (await fetch(`${url}/api/announcer`)).json()) as Record<string, string[]>).winner ?? []).not.toContain('/content/packs/announcer/winner/zz-test-clip.ogg');
  });
});
