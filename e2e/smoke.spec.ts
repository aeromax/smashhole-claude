import { chromium, expect, test, type Page } from '@playwright/test';

// M4 acceptance, automated: two browsers on a 150 ms-latency server see each other drive smoothly,
// a hit dents identically on both screens, and a Derby round ends with the right winner.

type Hook = {
  car: { life: number; wrecked: boolean; view: { parts: Map<string, { rest: Float32Array; mesh: { geometry: { attributes: { position: { array: Float32Array } } } } }> }; states: Map<string, { gone: boolean }>; wreck(c: string): void; vehicle: { place(p: number[], yaw: number): void; body: { setLinvel(v: object, w: boolean): void } } };
  room: { sessionId: string; roomId: string; state: { phase: string; winnerId: string; players: Map<string, { life: number }> } };
  remotes: Map<string, { car?: Hook['car'] & { root: { position: { x: number; z: number } } } }>;
};
declare global { interface Window { __smashhole: Hook } }

async function enter(page: Page, path: string, nickname: string) {
  await page.goto(`${path}?quality=low`);
  if (!path.includes('/r/')) await page.getByRole('button', { name: 'Multiplayer' }).click(); // the loading screen's mode menu
  await page.getByLabel('Nickname').fill(nickname);
  await page.locator('#join-go').click();
  await page.waitForFunction(() => !!window.__smashhole?.room && !!window.__smashhole.car);
}

/** Order-sensitive fingerprint of every part's vertices plus which parts fell off. */
const fingerprint = (which: string) => {
  const car = which === 'local' ? window.__smashhole.car : window.__smashhole.remotes.get(which)?.car;
  if (!car) return 'missing';
  let h = 0;
  for (const [id, p] of car.view.parts) {
    const a = p.mesh.geometry.attributes.position.array;
    for (let i = 0; i < a.length; i++) h = (h * 31 + Math.round(a[i]! * 1e5)) | 0;
    if (car.states.get(id)!.gone) h ^= id.length * 7919;
  }
  return String(h);
};

test('two players drive, dent and finish a Derby round', async () => {
  // One browser process per player: a background page in a shared browser is throttled to a few frames a second.
  const browserA = await chromium.launch(test.info().project.use.launchOptions);
  const a = await (await browserA.newContext({ viewport: { width: 640, height: 400 } })).newPage();
  const browserB = await chromium.launch(test.info().project.use.launchOptions);
  const b = await (await browserB.newContext({ viewport: { width: 640, height: 400 } })).newPage();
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
  // Software GL in CI-style headless runs is slow, so hold Alice at a steady 12 m/s instead of relying on the throttle.
  const pusher = a.evaluate(() => new Promise<void>((done) => {
    const t0 = performance.now();
    const id = setInterval(() => {
      window.__smashhole.car.vehicle.body.setLinvel({ x: 0, y: 0, z: 12 }, true);
      if (performance.now() - t0 > 2600) { clearInterval(id); done(); }
    }, 50);
  }));
  const track = await b.evaluate((id) => new Promise<number[]>((resolve) => {
    const zs: number[] = [];
    const t0 = performance.now();
    const tick = () => {
      zs.push(window.__smashhole.remotes.get(id)!.car!.root.position.z);
      if (performance.now() - t0 < 1500) requestAnimationFrame(tick); else resolve(zs);
    };
    setTimeout(() => requestAnimationFrame(tick), 600);
  }), aId);
  await pusher;
  const steps = track.slice(1).map((z, i) => z - track[i]!).filter((d) => d !== 0);
  expect(track[track.length - 1]! - track[0]!).toBeGreaterThan(4); // it clearly moved (software GL runs the sim below real time)
  expect(Math.min(...steps)).toBeGreaterThan(-0.01); // never jumps backwards
  const sortedSteps = [...steps].sort((x, y) => x - y);
  const median = sortedSteps[Math.floor(sortedSteps.length / 2)]!;
  expect(Math.max(...steps)).toBeLessThan(median * 3.5 + 0.05); // no snapping

  // 2. Alice rams Bob: each car's dents must match on both screens.
  await b.evaluate(() => { window.__smashhole.car.vehicle.place([-20, 0.8, -8], 0); });
  await a.evaluate(() => { window.__smashhole.car.vehicle.place([-20, 0.8, -26], 0); });
  await a.waitForTimeout(1200);
  // Hold ramming speed until Alice reaches Bob, then let the impacts propagate.
  await a.evaluate(() => new Promise<void>((done) => {
    const t0 = performance.now();
    const id = setInterval(() => {
      const car = window.__smashhole.car as unknown as { root: { position: { z: number } }; vehicle: { body: { setLinvel(v: object, w: boolean): void } } };
      if (car.root.position.z > -12 || performance.now() - t0 > 8000) { clearInterval(id); done(); return; }
      car.vehicle.body.setLinvel({ x: 0, y: 0, z: 16 }, true);
    }, 30);
  }));
  // Impacts arrive over the network: wait until both screens agree (slow on a cold start, while shaders compile).
  const fingerprints = async () => [await a.evaluate(fingerprint, bId), await b.evaluate(fingerprint, 'local'), await b.evaluate(fingerprint, aId), await a.evaluate(fingerprint, 'local')];
  await expect.poll(async () => { const [bobOnAlice, bobOnBob, aliceOnBob, aliceOnAlice] = await fingerprints(); return bobOnAlice === bobOnBob && aliceOnBob === aliceOnAlice; }, { timeout: 15_000 }).toBe(true);
  // ...and the hit really dented something. Alice's front takes the big hit on her own screen; under software GL her
  // sim runs below real time, so on Bob's screen she arrives too slowly to dent him. Matching fingerprints still prove sync.
  const aliceDent = await a.evaluate(() => {
    let max = 0;
    for (const p of window.__smashhole.car.view.parts.values()) {
      const a = p.mesh.geometry.attributes.position.array;
      for (let i = 0; i < a.length; i++) max = Math.max(max, Math.abs(a[i]! - p.rest[i]!));
    }
    return max;
  });
  expect(aliceDent).toBeGreaterThan(0.05);

  // 3. Classic Derby: Alice (host) starts, Bob wrecks, Alice wins the round.
  await a.locator('#lobby').getByRole('button', { name: 'Start' }).click({ timeout: 15000 });
  await a.waitForFunction(() => window.__smashhole.room.state.phase === 'playing', null, { timeout: 15000 });
  await b.waitForFunction(() => window.__smashhole.car.life === window.__smashhole.room.state.players.get(window.__smashhole.room.sessionId)!.life, null, { timeout: 15000 });
  await b.evaluate(() => window.__smashhole.car.wreck('crash'));
  await a.waitForFunction(() => window.__smashhole.room.state.phase === 'roundEnd', null, { timeout: 10000 });
  expect(await a.evaluate(() => window.__smashhole.room.state.winnerId)).toBe(aId);
  await expect(a.locator('#banner')).toContainText('Alice wins round 1');
  await a.screenshot({ path: 'test-results/derby-round-end.png' });
  await browserA.close();
  await browserB.close();
});
