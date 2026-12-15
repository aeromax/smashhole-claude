import { expect, test } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import type { Page } from '@playwright/test';

// M10: loading screen, settings (quality, volume, rebinding), the F3 overlay, a dropped connection, and a redeploy.

declare global { interface Window { __smashhole: { room: { sessionId: string; roomId: string; state: { phase: string; players: Map<string, { nickname: string }> }; connection: { transport: { ws: WebSocket } } } } } }

async function enter(page: Page, path: string, nickname: string) {
  await page.goto(path);
  if (!path.includes('/r/')) await page.getByRole('button', { name: 'Multiplayer' }).click(); // the loading screen's mode menu
  await page.getByLabel('Nickname').fill(nickname);
  await page.locator('#join-go').click();
  await page.waitForFunction(() => !!window.__smashhole?.room && !!window.__smashhole.car);
}

/** On the open picker, flip right until the big name reads `name`. */
async function flipTo(page: Page, name: string) {
  const h3 = page.locator('.picker .info h3');
  for (let n = 0; n < 12 && (await h3.textContent()) !== name; n++) await page.keyboard.press('ArrowRight');
  await expect(h3).toHaveText(name);
}

test('Single player: mode, map, car, then a match with bots', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/?quality=low');
  await page.getByRole('button', { name: 'Single player' }).click({ timeout: 60_000 });
  await expect(page.getByRole('dialog', { name: 'Choose mode' })).toBeVisible();
  await flipTo(page, 'Classic Derby');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Choose map' })).toBeVisible();
  await flipTo(page, 'The Pit');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Choose car' })).toBeVisible();
  // Back keeps the map you had.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Choose map' })).toBeVisible();
  await expect(page.locator('.picker .info h3')).toHaveText('The Pit');
  await expect(page.locator('#settings')).toBeHidden(); // Esc belongs to the picker, not Settings
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => { const s = window.__smashhole?.room?.state as unknown as { phase: string; mode: string; players: Map<string, unknown> } | undefined; return s?.phase === 'playing' && s.mode === 'derby' && s.players.size === 6; }, null, { timeout: 60_000 });
  await expect(page.locator('#join')).toBeHidden();

  // A reload goes straight back into the same match: no pickers, no extra bots.
  await page.reload();
  await page.waitForFunction(() => !!window.__smashhole?.room && !!window.__smashhole.car, null, { timeout: 60_000 });
  await expect(page.locator('.picker')).toHaveCount(0);
  await page.waitForTimeout(3000);
  // 6 cars, plus our old seat the server holds for reconnectSeconds after a reload. More would mean bots were added again.
  expect(await page.evaluate(() => window.__smashhole.room.state.players.size)).toBeLessThanOrEqual(7);
});

test('Single player Free Roam has no bots and no match', async ({ page }) => {
  await page.goto('/?quality=low');
  await page.getByRole('button', { name: 'Single player' }).click({ timeout: 60_000 });
  await flipTo(page, 'Free Roam Chaos');
  for (let n = 0; n < 3; n++) await page.keyboard.press('Enter');
  await page.waitForFunction(() => !!window.__smashhole?.room && !!window.__smashhole.car);
  await expect(page.locator('#loading')).toBeHidden();
  await page.waitForTimeout(2000);
  expect(await page.evaluate(() => [window.__smashhole.room.state.phase, window.__smashhole.room.state.players.size])).toEqual(['lobby', 1]);
});

test('loading screen stays up with the mode menu, then the join form; settings persist and apply', async ({ page }) => {
  await page.goto('/?quality=low');
  await expect(page.getByRole('button', { name: 'Single player' })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('#loading-bar')).toBeHidden();
  await page.getByRole('button', { name: 'Multiplayer' }).click();
  await expect(page.locator('#join')).toBeVisible();
  await expect(page.locator('#loading')).toBeVisible(); // the art stays behind the form
  await page.getByLabel('Nickname').fill('Setter');
  await page.locator('#join-go').click();
  await page.waitForFunction(() => !!window.__smashhole?.room && !!window.__smashhole.car);

  // Esc opens Settings; the gear does too.
  await page.keyboard.press('Escape');
  await expect(page.locator('#settings')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#settings')).toBeHidden();
  await page.locator('#settings-btn').click();
  await expect(page.locator('#settings h2')).toContainText('Settings');

  // Volume slider writes localStorage.
  await page.locator('input[data-vol=sfx]').fill('40');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('settings')!).volumes.sfx)).toBe(0.4);

  // Quality: the choice is saved, and F3 reports the preset in use plus the budget readouts.
  await page.locator('select[data-act=quality]').selectOption('medium');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('settings')!).quality)).toBe('medium');
  await page.keyboard.press('Escape');
  await page.keyboard.press('F3');
  await expect(page.locator('#debug')).toContainText('quality  medium');
  for (const label of ['ping', 'jitter', 'net up', 'net down', 'particles', 'draws', 'physics', '1% low']) await expect(page.locator('#debug')).toContainText(label);
  await expect.poll(async () => (await page.locator('#debug').textContent())!.match(/ping\s+(\d+) ms/)?.[1]).toBeDefined();

  // Rebind the horn to G: the panel shows it, storage keeps it, and it survives a reload.
  await page.keyboard.press('Escape');
  await page.locator('button[data-key=horn]').click();
  await page.keyboard.press('KeyG');
  await expect(page.locator('button[data-key=horn]')).toHaveText('G');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('bindings')!).horn)).toBe('KeyG');
  await page.reload();
  await page.waitForSelector('#join:not([hidden])');
  await page.keyboard.press('Escape');
  await expect(page.locator('button[data-key=horn]')).toHaveText('G');
  await page.locator('button[data-act=reset-keys]').click();
  await expect(page.locator('button[data-key=horn]')).toHaveText('H');
});

test('a dropped connection shows the banner and comes back in the same seat', async ({ page }) => {
  await enter(page, '/?quality=low', 'Blip');
  const before = await page.evaluate(() => window.__smashhole.room.sessionId);
  await page.waitForTimeout(6000); // the SDK only reconnects a room that has been up for 5 s
  await page.context().setOffline(true);
  await expect(page.locator('#netstate')).toContainText('reconnecting', { timeout: 20_000 });
  await page.context().setOffline(false);
  await expect(page.locator('#netstate')).toBeHidden({ timeout: 60_000 });
  expect(await page.evaluate(() => window.__smashhole.room.sessionId)).toBe(before);
});

test.describe('redeploy', () => {
  const SERVER = 2651, CLIENT = 5251;
  const procs: ChildProcess[] = [];
  const start = (cmd: string, args: string[], env: Record<string, string>) => {
    const p = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: 'ignore' });
    procs.push(p);
    return p;
  };
  const up = async (url: string) => { for (let i = 0; i < 120; i++) { if (await fetch(url).then((r) => r.ok, () => false)) return; await new Promise((r) => setTimeout(r, 250)); } throw new Error(`${url} never came up`); };
  test.afterAll(() => { for (const p of procs) p.kill('SIGKILL'); });

  test('a restarted server brings every player back into the same room code', async ({ browser }) => {
    test.setTimeout(240_000);
    let server = start('node', ['apps/server/src/index.ts'], { PORT: String(SERVER) });
    start('pnpm', ['--filter', '@smashhole/client', 'exec', 'vite', '--port', String(CLIENT), '--strictPort', '--bypass-lock'], { VITE_SERVER_PORT: String(SERVER) });
    await up(`http://localhost:${SERVER}/healthz`); await up(`http://localhost:${CLIENT}/`);
    const base = `http://localhost:${CLIENT}`;
    const a = await (await browser.newContext({ viewport: { width: 640, height: 400 } })).newPage();
    const b = await (await browser.newContext({ viewport: { width: 640, height: 400 } })).newPage();
    await enter(a, `${base}/?quality=low`, 'Alice');
    const code = new URL(a.url()).pathname.split('/').pop()!;
    await enter(b, `${base}/r/${code}?quality=low`, 'Bob');
    await expect(a.locator('#lobby')).toContainText('Bob');

    // Redeploy: SIGTERM (graceful), a gap with the server down, then a fresh process.
    const exited = new Promise((r) => server.once('exit', r));
    server.kill('SIGTERM');
    await exited;
    await expect(a.locator('#netstate')).toContainText('Server restarting', { timeout: 30_000 });
    await expect(b.locator('#netstate')).toContainText('Server restarting', { timeout: 30_000 });
    await new Promise((r) => setTimeout(r, 3000));
    server = start('node', ['apps/server/src/index.ts'], { PORT: String(SERVER) });
    await up(`http://localhost:${SERVER}/healthz`);

    // Both pages reload themselves and land in the same room: same code, both players present.
    for (const p of [a, b]) {
      await p.waitForFunction((c) => window.__smashhole?.room?.roomId === c && window.__smashhole.room.state?.players?.size === 2, code, { timeout: 90_000 });
      expect(new URL(p.url()).pathname).toBe(`/r/${code}`);
      await expect(p.locator('#netstate')).toBeHidden();
    }
    await expect(a.locator('#lobby')).toContainText('Alice');
    await expect(a.locator('#lobby')).toContainText('Bob');
  });
});
