import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@colyseus/sdk';
import { serverConfig } from '@smashhole/shared';
import { createServer } from './app.ts';

const port = 34567;
const server = createServer();

beforeAll(async () => { await server.listen(port); });
afterAll(async () => { await server.gracefullyShutdown(false); });

describe('server', () => {
  it('answers the health check over IPv6 localhost', async () => {
    const res = await fetch(`http://[::1]:${port}/healthz`);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('lets a client join a match room', async () => {
    const client = new Client(`http://localhost:${port}`);
    const room = await client.joinOrCreate(serverConfig.roomName, { nickname: 'Tester' });
    await new Promise((r) => setTimeout(r, 100));
    expect(room.state.players.get(room.sessionId)?.nickname).toBe('Tester');
    await room.leave();
  });
});
