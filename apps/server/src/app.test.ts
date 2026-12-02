import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, type Room } from '@colyseus/sdk';
import { MSG, modesConfig, serverConfig, type GameEvent } from '@smashhole/shared';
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

describe('voice token', () => {
  const post = (body: object) => fetch(`${url}/api/voice-token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('is 503 without LiveKit env, and only mints for a player who is in the room', async () => {
    expect((await post({ roomCode: 'ABCD', sessionId: 'x' })).status).toBe(503);
    Object.assign(process.env, { LIVEKIT_URL: 'wss://example.livekit.cloud', LIVEKIT_API_KEY: 'devkey', LIVEKIT_API_SECRET: 'secret-secret-secret-secret-secret' });
    try {
      const a = await new Client(url).create(serverConfig.roomName, { nickname: 'Dave' });
      await until(() => a.state.players?.size === 1);
      expect((await post({ roomCode: a.roomId, sessionId: 'not-a-player' })).status).toBe(403);
      expect((await post({ roomCode: 'ZZZZ', sessionId: a.sessionId })).status).toBe(403);
      const ok = await post({ roomCode: a.roomId, sessionId: a.sessionId });
      expect(ok.status).toBe(200);
      const { token, url: lk } = (await ok.json()) as { token: string; url: string };
      expect(lk).toBe('wss://example.livekit.cloud');
      const claims = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()) as { sub: string; exp: number; nbf?: number; video: { room: string; roomJoin: boolean } };
      expect(claims.sub).toBe(a.sessionId);
      expect(claims.video).toMatchObject({ room: a.roomId, roomJoin: true });
      expect(claims.exp - Math.floor(Date.now() / 1000)).toBeGreaterThan(5.9 * 3600);
      await a.leave();
    } finally {
      delete process.env.LIVEKIT_URL; delete process.env.LIVEKIT_API_KEY; delete process.env.LIVEKIT_API_SECRET;
    }
  });
});
