import { expect, test, type Page } from '@playwright/test';
import { LB, openCarPrep, prepCar } from './carprep.ts';

test.describe.configure({ mode: 'serial' });

async function pickInGame(page: Page, id: string, name: string) {
  await page.goto('/?quality=low');
  await page.getByRole('button', { name: 'Multiplayer' }).click();
  await page.getByLabel('Nickname').fill('Undertaker');
  await page.locator('#join-go').click();
  await page.waitForFunction(() => !!(window as unknown as { __smashhole?: { car?: unknown } }).__smashhole?.car);
  // The garage gallery: flip to the car, then choose it.
  await page.getByRole('button', { name: /· change/ }).click();
  const gallery = page.getByRole('dialog', { name: 'Choose your car' });
  for (let n = 0; n < 30 && !(await gallery.locator('.card h3').textContent())?.startsWith(name); n++) await gallery.getByRole('button', { name: 'Next car' }).click();
  await gallery.getByRole('button', { name: 'Choose this car' }).click();
  await page.waitForFunction(`window.__smashhole.car.def.id === '${id}'`, null, { timeout: 10_000 });
}

// M7 acceptance: a single-mesh car becomes drivable and crumple-ready in under 15 minutes, without code or Blender,
// and is then in the game's garage.
test('a single-mesh model goes through Car Prep into the garage, drives and crumples', async ({ page }) => {
  const t0 = Date.now();
  await prepCar(page, {
    source: 'hearse', id: 'e2e-hearse', name: 'E2E Hearse', blurb: 'Test passenger, very quiet.', rating: 'crude',
    length: 5.8, mass: 2100, color: '#222222',
  }, { paintSplit: true });
  expect(Date.now() - t0).toBeLessThan(15 * 60_000);

  // The game: pick it in the garage, then hit the bowl wall.
  await pickInGame(page, 'e2e-hearse', 'E2E Hearse');
  const hook = 'window.__smashhole';
  expect(await page.evaluate(`[...${hook}.car.view.parts.keys()].includes('fender_FL')`)).toBe(true);
  await page.evaluate(`${hook}.car.vehicle.place([0, 0.9, 20], 0)`);
  await page.waitForTimeout(500);
  await page.evaluate(`(() => { const t0 = performance.now(); const id = setInterval(() => { ${hook}.car.vehicle.body.setLinvel({ x: 0, y: 0, z: 16 }, true); if (performance.now() - t0 > 2500) clearInterval(id); }, 30); })()`);
  await page.waitForFunction(`(() => { let m = 0; for (const p of ${hook}.car.view.parts.values()) { const a = p.mesh.geometry.attributes.position.array; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - p.rest[i])); } return m > 0.05; })()`, null, { timeout: 15_000 });
  await page.screenshot({ path: 'test-results/carprep-hearse-crashed.png' });
});

// Open the car just published, re-place a wheel centre and change its mass, save over it, and see it in the game.
test('an existing garage car opens in Car Prep, is edited and saved over', async ({ page }) => {
  await openCarPrep(page);
  await page.getByLabel('Garage car').selectOption('e2e-hearse');
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.locator('#status')).toContainText('Editing E2E Hearse', { timeout: 20_000 });
  // Everything set when it was made came back: name, mass, the paint-split fender, four wheels.
  await expect(page.locator('#car-id')).toHaveValue('e2e-hearse');
  await expect(page.locator('#mass')).toHaveValue(String(Math.round(2100 * LB)));
  const tags = await page.evaluate(() => window.__carprep.model!.pieces.map((p) => p.tag));
  expect(tags).toContain('fender_FL');
  expect(await page.evaluate(() => window.__carprep.wheels.length)).toBe(4);

  // Re-place the front-left wheel's centre: Place, then click the tyre a little above and ahead of its middle.
  await page.locator('#step-wheels summary').click();
  await page.locator('[data-place="wheel_FL"]').click();
  const box = (await page.locator('#canvas').boundingBox())!;
  const at = await page.evaluate(() => {
    const w = (window.__carprep.wheels as unknown as { id: string; center: { x: number; y: number; z: number } }[]).find((x) => x.id === 'wheel_FL')!;
    const cam = window.__carprep.camera as unknown as { matrixWorldInverse: { elements: number[] }; projectionMatrix: { elements: number[] } };
    const mul = (m: number[], p: number[]) => [0, 1, 2, 3].map((r) => m[r]! * p[0]! + m[4 + r]! * p[1]! + m[8 + r]! * p[2]! + m[12 + r]! * p[3]!);
    const c = mul(cam.projectionMatrix.elements, mul(cam.matrixWorldInverse.elements, [w.center.x + 0.1, w.center.y + 0.08, w.center.z + 0.08, 1]));
    return [c[0]! / c[3]!, c[1]! / c[3]!];
  });
  await page.mouse.click(box.x + ((at[0]! + 1) / 2) * box.width, box.y + ((1 - at[1]!) / 2) * box.height);
  await expect(page.locator('#status')).toContainText('wheel_FL centre set');
  const centre = await page.evaluate(() => window.__carprep.settings.wheelCenter.wheel_FL!);

  await page.locator('#step-physics summary').click();
  await page.locator('#mass').fill(String(Math.round(2500 * LB)));
  await page.locator('#mass').dispatchEvent('change');
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.locator('#status')).toContainText('Published "E2E Hearse" (e2e-hearse)', { timeout: 60_000 });

  // The game uses the edited car.
  await pickInGame(page, 'e2e-hearse', 'E2E Hearse');
  const def = await page.evaluate(() => (window as unknown as { __smashhole: { car: { def: { mass: number; suspension: { restLength: number }; wheels: { node: string; position: number[] }[] } } } }).__smashhole.car.def);
  expect(def.mass).toBeCloseTo(2500, 0);
  const fl = def.wheels.find((w) => w.node === 'wheel_FL')!;
  expect(fl.position[0]).toBeCloseTo(centre[0], 2);
  expect(fl.position[2]).toBeCloseTo(centre[2], 2);
  expect(fl.position[1] - centre[1]).toBeCloseTo(def.suspension.restLength * 0.75, 2);
});
