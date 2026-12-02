import { expect, test, type Page } from '@playwright/test';

// M4 acceptance, automated: two browsers on a 150 ms-latency server see each other drive smoothly,
// a hit dents identically on both screens, and a Derby round ends with the right winner.

type Hook = {
  car: { life: number; wrecked: boolean; view: { parts: Map<string, { rest: Float32Array; mesh: { geometry: { attributes: { position: { array: Float32Array } } } } }> }; states: Map<string, { gone: boolean }>; wreck(c: string): void; vehicle: { place(p: number[], yaw: number): void; body: { setLinvel(v: object, w: boolean): void } } };
  room: { sessionId: string; roomId: string; state: { phase: string; winnerId: string; players: Map<string, { life: number }> } };
  remotes: Map<string, { car?: Hook['car'] & { root: { position: { x: number; z: number } } } }>;
};
declare global { interface Window { __smashhole: Hook } }

async function enter(page: Page, path: string, nickname: string) {
  await page.goto(path);
  await page.getByLabel('Nickname').fill(nickname);
  await page.locator('#join-go').click();
  await page.waitForFunction(() => !!window.__smashhole?.room && !!window.__smashhole.car);
}

/** Order-sensitive fingerprint of every part's vertices plus which parts fell off. */
const fingerprint = (which: 'local' | string) => (w: Window) => {
  const car = which === 'local' ? w.__smashhole.car : w.__smashhole.remotes.get(which)?.car;
  if (!car) return 'missing';
  let h = 0;
  for (const [id, p] of car.view.parts) {
    const a = p.mesh.geometry.attributes.position.array;
    for (let i = 0; i < a.length; i++) h = (h * 31 + Math.round(a[i]! * 1e5)) | 0;
    if (car.states.get(id)!.gone) h ^= id.length * 7919;
  }
  return String(h);
};

test('two players drive, dent and finish a Derby round', async ({ browser }) => {
  const a = await (await browser.newContext()).newPage();
  const b = await (await browser.newContext()).newPage();
  await enter(a, '/', 'Alice');
  const code = new URL(a.url()).pathname.split('/').pop()!;
  expect(code).toMatch(/^[A-Z]{4}$/);
  await enter(b, `/r/${code}`, 'Bob');
  await expect(a.locator('#lobby')).toContainText('Bob');
  const aId = await a.evaluate(() => window.__smashhole.room.sessionId);
  const bId = await b.evaluate(() => window.__smashhole.room.sessionId);
  await b.waitForFunction((id) => !!window.__smashhole.remotes.get(id)?.car, aId);
  await a.waitForFunction((id) => !!window.__smashhole.remotes.get(id)?.car, bId);

  // 1. Smooth remote driving: Alice floors it, Bob samples Alice's car every frame.
  await a.evaluate(() => { window.__smashhole.car.vehicle.place([20, 0.8, -30], 0); });
  await a.waitForTimeout(500);
  await a.keyboard.down('KeyW');
  const track = await b.evaluate((id) => new Promise<number[]>((resolve) => {
    const zs: number[] = [];
    const t0 = performance.now();
    const tick = () => {
      zs.push(window.__smashhole.remotes.get(id)!.car!.root.position.z);
      if (performance.now() - t0 < 1500) requestAnimationFrame(tick); else resolve(zs);
    };
    setTimeout(() => requestAnimationFrame(tick), 600);
  }), aId);
  await a.keyboard.up('KeyW');
  const steps = track.slice(1).map((z, i) => z - track[i]!).filter((d) => d !== 0);
  expect(track[track.length - 1]! - track[0]!).toBeGreaterThan(5); // it moved
  expect(Math.min(...steps)).toBeGreaterThan(-0.01); // never jumps backwards
  const sortedSteps = [...steps].sort((x, y) => x - y);
  const median = sortedSteps[Math.floor(sortedSteps.length / 2)]!;
  expect(Math.max(...steps)).toBeLessThan(median * 3.5 + 0.05); // no snapping

  // 2. Alice rams Bob: each car's dents must match on both screens.
  await b.evaluate(() => { window.__smashhole.car.vehicle.place([-20, 0.8, -8], 0); });
  await a.evaluate(() => { window.__smashhole.car.vehicle.place([-20, 0.8, -26], 0); });
  await a.waitForTimeout(1200);
  await a.evaluate(() => { window.__smashhole.car.vehicle.body.setLinvel({ x: 0, y: 0, z: 16 }, true); });
  await a.waitForTimeout(3500);
  const bobOnBob = await b.evaluate(fingerprint('local'));
  const bobOnAlice = await a.evaluate(fingerprint(bId));
  const aliceOnAlice = await a.evaluate(fingerprint('local'));
  const aliceOnBob = await b.evaluate(fingerprint(aId));
  expect(bobOnAlice).toBe(bobOnBob);
  expect(aliceOnBob).toBe(aliceOnAlice);
  // ...and the hit actually dented Bob (rear end, since Alice came from behind).
  const bobDent = await b.evaluate(() => {
    let max = 0;
    for (const p of window.__smashhole.car.view.parts.values()) {
      const a = p.mesh.geometry.attributes.position.array;
      for (let i = 0; i < a.length; i++) max = Math.max(max, Math.abs(a[i]! - p.rest[i]!));
    }
    return max;
  });
  expect(bobDent).toBeGreaterThan(0.05);

  // 3. Classic Derby: Alice (host) starts, Bob wrecks, Alice wins the round.
  await a.locator('#lobby').getByRole('button', { name: 'Start' }).click();
  await a.waitForFunction(() => window.__smashhole.room.state.phase === 'playing', null, { timeout: 15000 });
  await b.waitForFunction(() => window.__smashhole.car.life === window.__smashhole.room.state.players.get(window.__smashhole.room.sessionId)!.life);
  await b.evaluate(() => window.__smashhole.car.wreck('crash'));
  await a.waitForFunction(() => window.__smashhole.room.state.phase === 'roundEnd', null, { timeout: 10000 });
  expect(await a.evaluate(() => window.__smashhole.room.state.winnerId)).toBe(aId);
  await expect(a.locator('#banner')).toContainText('Alice wins round 1');
  await a.screenshot({ path: 'test-results/derby-round-end.png' });
});
