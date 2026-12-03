import { expect, it } from 'vitest';
import { soak } from './soak.ts';

// A short version of `node apps/server/src/soak/run.ts`: 8 clients, a cut socket and a redeploy inside 40 s.
it('survives 8 clients, a dropped socket and a redeploy', async () => {
  const r = await soak({ seconds: 40, players: 8, dropEverySeconds: 4, redeployAtSeconds: 24, quietSeconds: 6, modeSeconds: 5 });
  expect(r.errors).toEqual([]);
  expect(r.maxPlayersSeen).toBe(8);
  expect(r.drops).toBeGreaterThan(0);
  expect(r.reconnects).toBeGreaterThanOrEqual(r.drops);
  expect(r.redeploys).toBe(1);
  expect(r.rejoined).toBe(8);
  expect(r.modesPlayed.length).toBeGreaterThan(1);
  expect(r.loopLagP99Ms).toBeLessThan(200);
}, 90_000);
