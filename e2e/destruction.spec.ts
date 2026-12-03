import { chromium, expect, test, type Browser, type Page } from '@playwright/test';

// M8 acceptance in real browsers: ramming a gas pump sets off the whole station on every client and pays the driver
// in Wreck the World; a player who joins afterwards sees it destroyed; the body budget holds; Insurance Fraud pays the
// car that gets hit.

type Rt = { broken: boolean; info: { idx: number; type: string; group?: string; position: number[] } };
type Hook = {
  car: { life: number; vehicle: { place(p: number[], yaw: number): void; body: { setLinvel(v: object, w: boolean): void } } };
  room: { sessionId: string; send(t: string, m: unknown): void; state: { phase: string; mode: string; mapId: string; players: Map<string, { life: number; score: number }> } };
  props: { rts: Rt[]; onBroken(m: unknown): void; awakeCount(): number };
  debris: { count: number };
  map: { id: string };
  remotes: Map<string, { car?: unknown }>;
};
declare global { interface Window { __smashhole: Hook } }

const browsers: Browser[] = [];
async function enter(path: string, nickname: string) {
  const b = await chromium.launch(test.info().project.use.launchOptions);
  browsers.push(b);
  const page = await (await b.newContext({ viewport: { width: 800, height: 500 } })).newPage();
  await page.goto(`${path}?quality=low`);
  if (!path.includes('/r/')) await page.getByRole('button', { name: 'Multiplayer' }).click(); // the loading screen's mode menu
  await page.getByLabel('Nickname').fill(nickname);
  await page.locator('#join-go').click();
  await page.waitForFunction(() => !!window.__smashhole?.room && !!window.__smashhole.car);
  return page;
}
const freshCar = () => window.__smashhole.car.life === window.__smashhole.room.state.players.get(window.__smashhole.room.sessionId)!.life;
async function start(host: Page, players: Page[], map: string, mode: string) {
  await host.getByLabel('Map').selectOption(map, { timeout: 15000 });
  for (const p of players) await p.waitForFunction((m) => window.__smashhole.map.id === m, map, { timeout: 20000 });
  await host.getByLabel('Game mode').selectOption(mode);
  await host.locator('#lobby').getByRole('button', { name: 'Start' }).click();
  for (const p of players) await p.waitForFunction(() => window.__smashhole.room.state.phase === 'playing', null, { timeout: 20000 });
  for (const p of players) await p.waitForFunction(freshCar, null, { timeout: 10000 });
}
/** Drive at `speed` m/s along +Z (yaw 0) from `from` for a second. */
const ram = (p: Page, from: number[], speed = 20) => p.evaluate(([from, speed]) => new Promise<void>((done) => {
  window.__smashhole.car.vehicle.place(from as number[], 0);
  const t0 = performance.now();
  const id = setInterval(() => {
    window.__smashhole.car.vehicle.body.setLinvel({ x: 0, y: 0, z: speed as number }, true);
    if (performance.now() - t0 > 1000) { clearInterval(id); done(); }
  }, 30);
}), [from, speed] as const);
const gasDown = () => window.__smashhole.props.rts.filter((r) => r.info.group === 'gas').every((r) => r.broken);

test.afterAll(async () => { for (const b of browsers) await b.close(); });

test('gas station chain on every client, late joiner sees the wreckage, budget holds, Insurance Fraud pays the victim', async () => {
  const alice = await enter('/', 'Alice');
  const code = new URL(alice.url()).pathname.split('/').pop()!;
  const bob = await enter(`/r/${code}`, 'Bob');
  const aliceId = await alice.evaluate(() => window.__smashhole.room.sessionId);

  // Wreck the World on Suburbia. Alice drives into a pump.
  await start(alice, [alice, bob], 'suburbia', 'wreck-the-world');
  await ram(alice, [56, 1, 46]);
  for (const p of [alice, bob]) await p.waitForFunction(gasDown, null, { timeout: 15000 });
  // Bob's screen played it too: the canopy's pieces are flying on his client, and the shop's walls went with it.
  expect(await bob.evaluate(() => window.__smashhole.debris.count)).toBeGreaterThan(10);
  const brokenA = await alice.evaluate(() => window.__smashhole.props.rts.filter((r) => r.broken).map((r) => r.info.idx).sort((a, b) => a - b));
  await bob.waitForFunction((n) => window.__smashhole.props.rts.filter((r) => r.broken).length >= n, brokenA.length);
  expect(await bob.evaluate(() => window.__smashhole.props.rts.filter((r) => r.broken).map((r) => r.info.idx).sort((a, b) => a - b))).toEqual(brokenA);
  await alice.waitForFunction((id) => window.__smashhole.room.state.players.get(id)!.score > 40000, aliceId);
  await expect(alice.locator('#modebar')).toContainText('Damage bill: $');
  await bob.screenshot({ path: 'test-results/gas-station-bob.png' });

  // Carol joins afterwards and sees the same wreckage.
  const carol = await enter(`/r/${code}`, 'Carol');
  await carol.waitForFunction(() => window.__smashhole.map.id === 'suburbia', null, { timeout: 20000 });
  await carol.waitForFunction((n) => window.__smashhole.props.rts.filter((r) => r.broken).length >= n, brokenA.length, { timeout: 15000 });
  expect(await carol.evaluate(gasDown)).toBe(true);
  expect(await carol.evaluate(() => window.__smashhole.props.rts.some((r) => r.broken && r.info.type === 'wall'))).toBe(true);
  await carol.screenshot({ path: 'test-results/gas-station-late-joiner.png' });

  // Body budget: shatter a street's worth of walls locally; debris + awake props never pass 300.
  await alice.evaluate(() => {
    const h = window.__smashhole;
    for (const r of h.props.rts.filter((x) => x.info.type === 'wall' && !x.broken).slice(0, 20)) h.props.onBroken({ idx: r.info.idx, by: null, dir: [1, 0, 0] });
  });
  expect(await alice.evaluate(() => window.__smashhole.debris.count + window.__smashhole.props.awakeCount())).toBeLessThanOrEqual(300);
  expect(await alice.evaluate(() => window.__smashhole.debris.count)).toBeGreaterThan(250);
  await carol.close();

  // Insurance Fraud on The Pit: Bob rams Alice from behind; Alice gets paid and sees her claim form.
  await alice.evaluate(() => window.__smashhole.room.send('host', { action: 'stop' }));
  await alice.waitForFunction(() => window.__smashhole.room.state.phase === 'lobby', null, { timeout: 15000 });
  await start(alice, [alice, bob], 'the-pit', 'insurance-fraud');
  await alice.evaluate(() => window.__smashhole.car.vehicle.place([0, 0.8, 10], 0));
  // Wait until Bob's screen shows her parked there, so he drives into where she really is.
  await bob.waitForFunction((id) => {
    const c = window.__smashhole.remotes.get(id)?.car as { root: { position: { z: number } } } | undefined;
    return !!c && Math.abs(c.root.position.z - 10) < 0.5;
  }, aliceId, { timeout: 15000 });
  await ram(bob, [0, 0.8, -4], 22);
  await alice.waitForFunction((id) => window.__smashhole.room.state.players.get(id)!.score > 0, aliceId, { timeout: 15000 });
  await expect(alice.locator('#claim')).toBeVisible();
  await expect(alice.locator('#claim')).toContainText('CLAIM #');
  await alice.screenshot({ path: 'test-results/insurance-claim.png' });
});
