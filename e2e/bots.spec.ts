import { expect, test } from '@playwright/test';

// Vs computer: one person opens /?bots=2, the bots drive around the lobby, then a Derby round where they ram each other
// (and the human) until it ends.

type Hook = {
  room: { sessionId: string; state: { phase: string; mode: string; winnerId: string; players: Map<string, { bot: string; health: number; alive: boolean; nickname: string }> } };
  bots: Map<string, { car?: { wrecked: boolean; wreck(cause: string): void; root: { position: { x: number; z: number } } } }>;
  car: unknown;
};
declare global { interface Window { __smashhole: Hook } }

const botIds = () => [...window.__smashhole.room.state.players].filter(([, p]) => p.bot).map(([id]) => id);

test('a single player adds bots, they drive, and a Derby round ends with them dented', async ({ page }) => {
  await page.goto('/?bots=2&quality=low');
  await page.getByRole('button', { name: 'Multiplayer' }).click(); // the loading screen's mode menu
  await page.getByLabel('Nickname').fill('Solo');
  await page.locator('#join-go').click();
  await page.waitForFunction(() => !!window.__smashhole?.room && !!window.__smashhole.car);
  await page.waitForFunction(() => [...window.__smashhole.room.state.players.values()].filter((p) => p.bot).length === 2 && [...window.__smashhole.bots.values()].every((b) => b.car), null, { timeout: 20000 });
  await expect(page.locator('#lobby')).toContainText('bot');
  await expect(page.locator('#lobby').getByRole('button', { name: 'Remove bot' })).toBeEnabled();

  // Free roam: the bots actually go somewhere.
  const start = await page.evaluate(() => [...window.__smashhole.bots.values()].map((b) => ({ ...b.car!.root.position })));
  await page.waitForTimeout(4000);
  const moved = await page.evaluate((s) => [...window.__smashhole.bots.values()].map((b, i) => Math.hypot(b.car!.root.position.x - s[i]!.x, b.car!.root.position.z - s[i]!.z)), start);
  for (const m of moved) expect(m).toBeGreaterThan(3);

  // Classic Derby from the lobby. The human sits still; the bots hunt.
  await page.getByLabel('Game mode').selectOption('derby');
  await page.locator('#lobby').getByRole('button', { name: 'Start' }).click();
  await page.waitForFunction(() => window.__smashhole.room.state.phase === 'playing', null, { timeout: 20000 });
  await page.waitForFunction((ids) => ids.every((id) => (window.__smashhole.room.state.players.get(id)?.health ?? 1) < 0.97), await page.evaluate(botIds), { timeout: 120000 });
  await page.screenshot({ path: 'test-results/bots-derby.png' });

  // Finish the round: whatever bots are still running blow up, through the same wreck report a real crash sends.
  await page.evaluate(() => { for (const b of window.__smashhole.bots.values()) if (b.car && !b.car.wrecked) b.car.wreck('crash'); });
  await page.waitForFunction(() => window.__smashhole.room.state.phase === 'roundEnd', null, { timeout: 15000 });
  expect(await page.evaluate(() => window.__smashhole.room.state.winnerId)).toBe(await page.evaluate(() => window.__smashhole.room.sessionId));
  await expect(page.locator('#banner')).toContainText('Solo wins');
});
