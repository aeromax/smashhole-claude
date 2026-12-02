import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, type Room } from '@colyseus/sdk';
import { MSG, decodeSnapshot, encodeSnapshot, modesConfig, serverConfig, type CarSnapshot, type GameEvent, type Vec3 } from '@smashhole/shared';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import { createServer } from './app.ts';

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
  it('answers the health check over IPv6 localhost', async () => {
    const res = await fetch(`http://[::1]:${port}/healthz`);
    expect(await res.json()).toEqual({ ok: true });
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
    await wait(300);
    expect(got).toEqual([ev]);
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
    expect(events).toContainEqual({ type: 'wreck', victim: a.sessionId, attacker: b.sessionId, cause: 'crash' });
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
