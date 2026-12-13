import { expect, type Page } from '@playwright/test';

// Drives the Car Prep page like the owner would: sign in, import, check tags, (optionally) paint-split a part,
// set physics and paint, drive it in the test bay, publish. Shared by the acceptance test and the script that
// builds the shipped cars.

export interface CarRecipe {
  source: string; id: string; name: string; blurb: string; rating: 'mild' | 'crude' | 'filthy';
  /** Fix auto-tag guesses in the parts list, as the owner would: [guessed tag, right tag]. */
  retag?: [string, string][];
  length: number; mass?: number; topSpeed?: number; toughness?: number; hulls?: number; color: string;
}

type Prep = { camera: { position: { x: number } }; settings: { mass: number; wheelCenter: Record<string, [number, number, number]> }; model: { pieces: { tag: string }[] } | null; wheels: { id: string }[]; bay?: { car?: { vehicle: { speed: number; place(p: [number, number, number], yaw: number): void; body: { translation(): { z: number }; setLinvel(v: { x: number; y: number; z: number }, wake: boolean): void } }; view: { parts: Map<string, { rest: Float32Array; mesh: { geometry: { attributes: { position: { array: Float32Array } } } } }> } } } };
declare global { interface Window { __carprep: Prep } }

export const ADMIN_PASSWORD = 'e2e-admin';
/** Car Prep shows US units; recipes are metric. */
export const FT = 3.28084, LB = 2.20462, MPH = 0.621371;

/** How far any vertex of the test-bay car has moved from rest. */
export const maxDent = () => {
  let m = 0;
  for (const p of window.__carprep.bay!.car!.view.parts.values()) {
    const a = p.mesh.geometry.attributes.position.array;
    for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i]! - p.rest[i]!));
  }
  return m;
};

export async function openCarPrep(page: Page) {
  await page.goto('/admin/cars/');
  if (await page.locator('#admin-password').isVisible()) {
    await page.locator('#admin-password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
  }
  await expect(page.locator('#login')).toHaveCount(0);
}

export async function prepCar(page: Page, r: CarRecipe, opts: { paintSplit?: boolean } = {}) {
  await openCarPrep(page);

  // 1. Import at the target length; auto-orient, auto-split and auto-tag run on import.
  await page.locator('#length').fill((r.length * FT).toFixed(1));
  await page.locator('#file').setInputFiles(`content/sources/${r.source}.glb`);
  await expect(page.locator('#status')).toContainText('wheels found', { timeout: 20_000 });
  // 2. Tags the tool guessed from a model with no part names at all, corrected by hand where it guessed wrong.
  for (const [from, to] of r.retag ?? []) await page.locator(`#pieces select:has(option[selected][value="${from}"])`).selectOption(to);
  const tags = await page.evaluate(() => window.__carprep.model!.pieces.map((p) => p.tag));
  for (const t of ['hood', 'door_FL', 'door_FR', 'glass_front', 'bumper_F', 'light_FL']) expect(tags).toContain(t);

  // 3. Paint-split: box-select the front-left corner of the shell and make it a fender.
  if (opts.paintSplit) {
    await page.locator('#step-paint summary').click();
    await page.getByRole('button', { name: 'Box', exact: true }).click();
    const box = await page.locator('#canvas').boundingBox();
    const rect = await page.evaluate(([len]) => {
      // Screen rectangle around the body's front-left corner, above the wheel arch.
      const cam = window.__carprep.camera as unknown as { matrixWorldInverse: { elements: number[] }; projectionMatrix: { elements: number[] } };
      const proj = (x: number, y: number, z: number) => {
        const v = [x, y, z, 1], mul = (m: number[], p: number[]) => [0, 1, 2, 3].map((r) => m[r]! * p[0]! + m[4 + r]! * p[1]! + m[8 + r]! * p[2]! + m[12 + r]! * p[3]!);
        const c = mul(cam.projectionMatrix.elements, mul(cam.matrixWorldInverse.elements, v));
        return [c[0]! / c[3]!, c[1]! / c[3]!];
      };
      const pts = [[0.55, 0.05, len / 2 - 0.45], [0.95, 0.05, len / 2 - 0.45], [0.55, 0.2, len / 2 - 0.05], [0.95, 0.2, len / 2 - 0.05]].map(([x, y, z]) => proj(x!, y!, z!));
      return { x0: Math.min(...pts.map((p) => p[0]!)), x1: Math.max(...pts.map((p) => p[0]!)), y0: Math.min(...pts.map((p) => p[1]!)), y1: Math.max(...pts.map((p) => p[1]!)) };
    }, [r.length]);
    const sx = (x: number) => box!.x + ((x + 1) / 2) * box!.width, sy = (y: number) => box!.y + ((1 - y) / 2) * box!.height;
    await page.mouse.move(sx(rect.x0), sy(rect.y1));
    await page.mouse.down();
    await page.mouse.move(sx(rect.x1), sy(rect.y0), { steps: 5 });
    await page.mouse.up();
    await expect(page.locator('#selcount')).not.toHaveText('0 triangles');
    await page.getByRole('button', { name: 'Grow' }).click();
    await page.getByLabel('New part type').selectOption('fender_FL');
    await page.getByRole('button', { name: 'Make part from selection' }).click();
    await expect(page.locator('#status')).toContainText('New part: fender_FL');
    await page.getByRole('button', { name: 'Select', exact: true }).click();
  }

  // 4. Wheels.
  await page.locator('#step-wheels summary').click();
  await page.getByRole('button', { name: 'Detect wheels' }).click();
  await expect(page.locator('#status')).toContainText('wheels');
  // 5. Physics.
  await page.locator('#step-physics summary').click();
  const set = async (sel: string, v: number | undefined, unit = 1) => { if (v === undefined) return; await page.locator(sel).fill(String(Math.round(v * unit))); await page.locator(sel).dispatchEvent('change'); };
  await set('#mass', r.mass, LB); await set('#topspeed', r.topSpeed, MPH); await set('#toughness', r.toughness); await set('#hulls', r.hulls);
  // 6. Paint.
  await page.locator('#step-paintslot summary').click();
  await expect(page.locator('#paintmat')).toHaveValue('Body_Paint');
  await page.locator('#paintcolor').fill(r.color);

  // 7. Test bay: floor it into the ramp and the wall, check it crumpled.
  await page.locator('#step-test summary').click();
  await page.getByRole('button', { name: 'Drive it' }).click();
  await page.waitForFunction(() => !!window.__carprep.bay?.car, null, { timeout: 20_000 });
  // The bay is 800 m long: start 20 m short of the far wall (z = 400) and drive into it.
  await page.evaluate(() => window.__carprep.bay!.car!.vehicle.place([0, 0.9, 380], 0));
  await page.keyboard.down('KeyW');
  await page.evaluate(() => { const v = window.__carprep.bay!.car!.vehicle, t0 = performance.now(); const id = setInterval(() => { if (window.__carprep.bay?.car?.vehicle !== v || performance.now() - t0 > 2500) return clearInterval(id); v.body.setLinvel({ x: 0, y: 0, z: 16 }, true); }, 30); });
  await page.waitForFunction(`(${maxDent.toString()})() > 0.05`, null, { timeout: 15_000, polling: 200 }).catch(() => {});
  await page.keyboard.up('KeyW');
  expect(await page.evaluate(maxDent)).toBeGreaterThan(0.05);
  await page.getByRole('button', { name: 'Back to editor' }).click();

  // 8. Publish.
  await page.locator('#car-id').fill(r.id); await page.locator('#car-id').dispatchEvent('change');
  await page.locator('#car-name').fill(r.name); await page.locator('#car-name').dispatchEvent('change');
  await page.locator('#car-blurb').fill(r.blurb); await page.locator('#car-blurb').dispatchEvent('change');
  await page.locator('#rating').selectOption(r.rating);
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.locator('#status')).toContainText(`Published "${r.name}"`, { timeout: 60_000 });
}
