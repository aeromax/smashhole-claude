import { chromium, expect, test, type Page } from '@playwright/test';

// M6, in real browsers: a CTF steal from an actual collision shows on both screens, and Sumo moves the room
// to The Plate where falling off ends the round.

type Hook = {
  car: { life: number; wrecked: boolean; root: { position: { x: number; y: number; z: number } }; vehicle: { place(p: number[], yaw: number): void; body: { setLinvel(v: object, w: boolean): void } } };
  room: { sessionId: string; send(t: string, m: unknown): void; state: { phase: string; mode: string; mapId: string; holderId: string; winnerId: string; ringsLeft: number; players: Map<string, { life: number; role: string }> } };
  remotes: Map<string, { car?: unknown }>;
};
declare global { interface Window { __smashhole: Hook } }

async function enter(page: Page, path: string, nickname: string) {
  await page.goto(`${path}?quality=low`);
  if (!path.includes('/r/')) await page.getByRole('button', { name: 'Multiplayer' }).click(); // the loading screen's mode menu
  await page.getByLabel('Nickname').fill(nickname);
  await page.locator('#join-go').click();
  await page.waitForFunction(() => !!window.__smashhole?.room && !!window.__smashhole.car);
}
const freshCar = () => window.__smashhole.car.life === window.__smashhole.room.state.players.get(window.__smashhole.room.sessionId)!.life;

test('CTF steal by collision, then Sumo on The Plate', async () => {
  const browserA = await chromium.launch(test.info().project.use.launchOptions);
  const a = await (await browserA.newContext({ viewport: { width: 800, height: 500 } })).newPage();
  const browserB = await chromium.launch(test.info().project.use.launchOptions);
  const b = await (await browserB.newContext({ viewport: { width: 800, height: 500 } })).newPage();
  await enter(a, '/', 'Alice');
  const code = new URL(a.url()).pathname.split('/').pop()!;
  await enter(b, `/r/${code}`, 'Bob');
  const aId = await a.evaluate(() => window.__smashhole.room.sessionId);
  const bId = await b.evaluate(() => window.__smashhole.room.sessionId);

  // Capture the Flag from the lobby's own mode picker.
  await a.getByLabel('Game mode').selectOption('ctf', { timeout: 15000 });
  await a.locator('#lobby').getByRole('button', { name: 'Start' }).click();
  for (const p of [a, b]) await p.waitForFunction(() => window.__smashhole.room.state.phase === 'playing', null, { timeout: 15000 });
  for (const p of [a, b]) await p.waitForFunction(freshCar, null, { timeout: 10000 });
  // Alice drives onto the flag.
  await a.evaluate(() => window.__smashhole.car.vehicle.place([0, 0.8, 0], 0));
  await a.waitForFunction((id) => window.__smashhole.room.state.holderId === id, aId, { timeout: 10000 });
  await expect(a.locator('#modebar')).toContainText('You have the flag');
  await expect(b.locator('#modebar')).toContainText('Alice has the flag');
  await b.waitForFunction((id) => !!window.__smashhole.remotes.get(id)?.car, aId);
  await a.screenshot({ path: 'test-results/ctf-carrier.png' });
  await a.waitForTimeout(1800); // past the grab immunity
  // Bob rams her from behind at speed.
  await a.evaluate(() => { window.__smashhole.car.vehicle.place([0, 0.8, 10], 0); });
  await a.waitForTimeout(800);
  await b.evaluate(() => {
    window.__smashhole.car.vehicle.place([0, 0.8, -4], 0);
    const t0 = performance.now();
    const id = setInterval(() => {
      window.__smashhole.car.vehicle.body.setLinvel({ x: 0, y: 0, z: 22 }, true);
      if (performance.now() - t0 > 1200) clearInterval(id);
    }, 30);
  });
  for (const p of [a, b]) await p.waitForFunction((id) => window.__smashhole.room.state.holderId === id, bId, { timeout: 10000 });
  await expect(b.locator('#modebar')).toContainText('You have the flag');
  await b.screenshot({ path: 'test-results/ctf-stolen.png' });

  // Sumo: the room moves to The Plate; Bob drives off the edge and Alice takes the round.
  a.evaluate(() => window.__smashhole.room.send('host', { action: 'stop' }));
  await a.waitForFunction(() => window.__smashhole.room.state.phase === 'lobby', null, { timeout: 10000 });
  await a.getByLabel('Game mode').selectOption('sumo', { timeout: 15000 });
  await a.locator('#lobby').getByRole('button', { name: 'Start' }).click();
  for (const p of [a, b]) await p.waitForFunction(() => window.__smashhole.room.state.phase === 'playing' && window.__smashhole.room.state.mapId === 'the-plate', null, { timeout: 15000 });
  for (const p of [a, b]) await p.waitForFunction(freshCar, null, { timeout: 10000 });
  await a.waitForTimeout(1500);
  // Alice's car is resting on The Plate, not falling through.
  expect(await a.evaluate(() => window.__smashhole.car.root.position.y)).toBeGreaterThan(0);
  await a.screenshot({ path: 'test-results/sumo-plate.png' });
  await b.evaluate(() => window.__smashhole.car.vehicle.place([55, 0.8, 0], 0));
  await a.waitForFunction(() => window.__smashhole.room.state.phase === 'roundEnd', null, { timeout: 15000 });
  expect(await a.evaluate(() => window.__smashhole.room.state.winnerId)).toBe(aId);
  await expect(a.locator('#banner')).toContainText('Alice wins round 1');
  await browserA.close();
  await browserB.close();
});
