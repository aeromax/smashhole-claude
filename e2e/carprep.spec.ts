import { expect, test } from '@playwright/test';
import { prepCar } from './carprep.ts';

// M7 acceptance: a single-mesh car becomes drivable and crumple-ready in under 15 minutes, without code or Blender,
// and is then in the game's garage.
test('a single-mesh model goes through Car Prep into the garage, drives and crumples', async ({ page }) => {
  const t0 = Date.now();
  await prepCar(page, {
    source: 'hearse', id: 'e2e-hearse', name: 'E2E Hearse', blurb: 'Test passenger, very quiet.', rating: 'crude',
    length: 5.8, preset: 'Sedan', mass: 2100, color: '#222222',
  }, { paintSplit: true });
  expect(Date.now() - t0).toBeLessThan(15 * 60_000);

  // The game: pick it in the garage, then hit the bowl wall.
  await page.goto('/?quality=low');
  await page.getByRole('button', { name: 'Multiplayer' }).click();
  await page.getByLabel('Nickname').fill('Undertaker');
  await page.locator('#join-go').click();
  await page.waitForFunction(() => !!(window as unknown as { __smashhole?: { car?: unknown } }).__smashhole?.car);
  await page.getByLabel('Car', { exact: true }).selectOption('e2e-hearse');
  const hook = 'window.__smashhole';
  await page.waitForFunction(`${hook}.car.def.id === 'e2e-hearse'`, null, { timeout: 10_000 });
  expect(await page.evaluate(`[...${hook}.car.view.parts.keys()].includes('fender_FL')`)).toBe(true);
  await page.evaluate(`${hook}.car.vehicle.place([0, 0.9, 20], 0)`);
  await page.waitForTimeout(500);
  await page.evaluate(`(() => { const t0 = performance.now(); const id = setInterval(() => { ${hook}.car.vehicle.body.setLinvel({ x: 0, y: 0, z: 16 }, true); if (performance.now() - t0 > 2500) clearInterval(id); }, 30); })()`);
  await page.waitForFunction(`(() => { let m = 0; for (const p of ${hook}.car.view.parts.values()) { const a = p.mesh.geometry.attributes.position.array; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - p.rest[i])); } return m > 0.05; })()`, null, { timeout: 15_000 });
  await page.screenshot({ path: 'test-results/carprep-hearse-crashed.png' });
});
