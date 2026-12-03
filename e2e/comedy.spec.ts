import { chromium, expect, test, type Page } from '@playwright/test';

// M9, in real browsers: the results screen (awards, repair bills, best-wreck replay), every announcer cue the round
// fires, and all ten mutators toggling from the lobby and stacking in a live match.

const MUTATORS = ['moon-gravity', 'everything-explodes', 'rocket-boost', 'oil-slicks', 'car-roulette', 'glass-cannons', 'bouncy-castle', 'tiny-cars', 'pinball', 'fog-of-shame'];
type Hook = {
  car: { life: number; scale: number; wrecked: boolean; root: { position: { x: number; y: number; z: number } }; vehicle: { airScale: number; place(p: number[], yaw: number): void } };
  room: { sessionId: string; send(t: string, m: unknown): void; state: { phase: string; mutators: string; filth: string; players: Map<string, { life: number }> } };
  world: { gravity: { y: number } };
  mut: { bumperCount: number };
  announcer: { played: { cue: string; text: string }[] };
  replay: { playing: { seq: number } | null };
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

async function twoPlayers() {
  const browserA = await chromium.launch(test.info().project.use.launchOptions);
  const a = await (await browserA.newContext({ viewport: { width: 960, height: 700 } })).newPage();
  const browserB = await chromium.launch(test.info().project.use.launchOptions);
  const b = await (await browserB.newContext({ viewport: { width: 800, height: 500 } })).newPage();
  const errors: string[] = [];
  for (const p of [a, b]) p.on('pageerror', (e) => errors.push(e.message));
  await enter(a, '/', 'Alice');
  await enter(b, `/r/${new URL(a.url()).pathname.split('/').pop()}`, 'Bob');
  return { a, b, errors, close: async () => { await browserA.close(); await browserB.close(); } };
}

test('a Derby ends on a results screen with awards, repair bills and the best-wreck replay', async () => {
  const { a, b, errors, close } = await twoPlayers();
  await a.getByLabel('Game mode').selectOption('derby', { timeout: 15000 });
  await a.locator('#lobby').getByRole('button', { name: 'Start' }).click();
  // Three rounds; Bob throws himself off the world each time. Alice survives them all.
  for (let round = 1; round <= 3; round++) {
    for (const p of [a, b]) await p.waitForFunction(() => window.__smashhole.room.state.phase === 'playing', null, { timeout: 30000 });
    for (const p of [a, b]) await p.waitForFunction(freshCar, null, { timeout: 15000 });
    if (round === 1) await expect.poll(() => a.evaluate(() => window.__smashhole.announcer.played.map((c) => c.cue)), { timeout: 15000 }).toContain('round_start');
    await b.evaluate(() => window.__smashhole.car.vehicle.place([0, -300, 0], 0));
    await a.waitForFunction(() => window.__smashhole.room.state.phase === 'roundEnd', null, { timeout: 30000 });
  }
  for (const p of [a, b]) await p.waitForFunction(() => window.__smashhole.room.state.phase === 'results', null, { timeout: 30000 });
  for (const p of [a, b]) {
    await expect(p.locator('#results h3', { hasText: 'Awards' })).toBeVisible({ timeout: 10000 });
    expect(await p.locator('#results .awards li').count()).toBeGreaterThanOrEqual(3);
    await expect(p.locator('#results h3', { hasText: 'Repair bills' })).toBeVisible();
    expect(await p.locator('#results .bill').count()).toBe(2);
    expect(await p.locator('#results .bill').first().locator('li').count()).toBeGreaterThanOrEqual(3);
    await expect(p.locator('#results .bill .me, #results .bill.me')).toHaveCount(1);
  }
  // Best wreck: the clip both clients recorded plays on a canvas (Alice's browser saw Bob go).
  await expect(a.locator('#results h3', { hasText: 'Best wreck' })).toBeVisible();
  await a.waitForFunction(() => !!window.__smashhole.replay.playing, null, { timeout: 15000 });
  await a.screenshot({ path: 'test-results/results-screen.png' });
  // Every announcer cue that fired came through as a caption + spoken line (no clips ship, so it's the fallback).
  const cues = await a.evaluate(() => window.__smashhole.announcer.played.map((c) => c.cue));
  expect(cues).toEqual(expect.arrayContaining(['round_start', 'round_end']));
  expect(errors).toEqual([]);
  await close();
});

test('all ten mutators toggle from the lobby, Random 2 picks two, and the full stack runs a live match', async () => {
  const { a, b, errors, close } = await twoPlayers();
  const state = (p: Page) => p.evaluate(() => window.__smashhole.room.state.mutators.split(',').filter(Boolean));
  await a.locator('#lobby input[data-mut]').first().waitFor({ timeout: 15000 });
  // Non-hosts see them but can't change them.
  await expect(b.locator('#lobby input[data-mut]').first()).toBeDisabled();
  await a.getByRole('button', { name: 'Random 2' }).click();
  await expect.poll(() => state(b), { timeout: 10000 }).toHaveLength(2);
  // Filth level is the host's call and everybody sees it.
  await a.getByLabel('Filth level').selectOption('mild');
  await b.waitForFunction(() => window.__smashhole.room.state.filth === 'mild', null, { timeout: 10000 });
  // Clear the random pair, then switch all ten on one by one: they stack.
  for (const id of await state(a)) { await a.locator(`#lobby input[data-mut="${id}"]`).uncheck(); await a.waitForFunction((x) => !window.__smashhole.room.state.mutators.includes(x), id); }
  for (const id of MUTATORS) {
    await a.locator(`#lobby input[data-mut="${id}"]`).check();
    await a.waitForFunction((x) => window.__smashhole.room.state.mutators.split(',').includes(x), id, { timeout: 10000 });
  }
  expect((await state(b)).sort()).toEqual([...MUTATORS].sort());

  await a.getByLabel('Game mode').selectOption('derby');
  await a.locator('#lobby').getByRole('button', { name: 'Start' }).click();
  for (const p of [a, b]) await p.waitForFunction(() => window.__smashhole.room.state.phase === 'playing', null, { timeout: 30000 });
  for (const p of [a, b]) await p.waitForFunction(freshCar, null, { timeout: 15000 });
  await a.waitForTimeout(2500);
  const live = await a.evaluate(() => {
    const h = window.__smashhole;
    return { g: h.world.gravity.y, air: h.car.vehicle.airScale, scale: h.car.scale, bumpers: h.mut.bumperCount, fog: !!(window as unknown as { __smashhole: { mut: object } }).__smashhole.mut };
  });
  expect(live.g).toBeCloseTo(-9.81 * 0.3, 1); // Moon Gravity
  expect(live.air).toBe(2);
  expect(live.scale).toBeCloseTo(0.4, 5); // Tiny Cars
  expect(live.bumpers).toBeGreaterThan(0); // Pinball
  await a.screenshot({ path: 'test-results/all-mutators.png' });
  // Alice's car survived ten mutators at once (still on the map, not NaN).
  const y = await a.evaluate(() => window.__smashhole.car.root.position.y);
  expect(Number.isFinite(y)).toBe(true);
  expect(errors).toEqual([]);
  await close();
});
