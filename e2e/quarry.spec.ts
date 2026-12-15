import { expect, test, type Page } from '@playwright/test';

// Quarry Pit acceptance (docs/superpowers/specs/2026-12-14-quarry-redesign-design.md): spawns land upright, no heading at
// full speed escapes the map, and every hazard fires, including for a car arriving from the air.

type V3 = [number, number, number];
type Hazard = { center: V3; half: V3; damage: number; kill: boolean; cause: string };
type Hook = {
  map: { id: string; center: V3; spawns: { position: V3; yaw: number }[]; hazards: Hazard[]; blocks: { center: V3; half: V3 }[]; hulls: { points: number[] }[]; trimeshes: { vertices: number[] }[] };
  car: {
    wrecked: boolean; wreckCause?: string; healthFraction: number;
    vehicle: { place(p: V3, yaw: number): void; controller: { wheelIsInContact(i: number): boolean }; body: { translation(): { x: number; y: number; z: number }; rotation(): { x: number; y: number; z: number; w: number }; linvel(): { x: number; y: number; z: number }; setLinvel(v: object, w: boolean): void } };
  };
};
declare global { interface Window { __smashhole: Hook } }

test.describe.configure({ mode: 'serial', timeout: 300_000 });
let page: Page;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 640, height: 400 } });
  await page.goto('/?quality=low');
  await page.getByRole('button', { name: 'Single player' }).click();
  await page.keyboard.press('Enter'); // Free Roam is first
  const h3 = page.locator('.picker .info h3');
  for (let n = 0; n < 12 && (await h3.textContent()) !== 'Quarry Pit'; n++) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter'); // map
  await page.keyboard.press('Enter'); // car
  await page.waitForFunction(() => window.__smashhole?.map?.id === 'quarry-pit' && !!window.__smashhole.car && !window.__smashhole.car.wrecked, null, { timeout: 30000 });
  await page.waitForTimeout(1500);
});
test.afterAll(async () => { await page.close(); });

/** Wait out a wreck: free roam respawns the car. */
const alive = () => page.waitForFunction(() => !window.__smashhole.car.wrecked, null, { timeout: 15000 });

test('every spawn lands upright', async () => {
  const count = await page.evaluate(() => window.__smashhole.map.spawns.length);
  for (let i = 0; i < count; i++) {
    await alive();
    await page.evaluate((i) => { const s = window.__smashhole.map.spawns[i]!; window.__smashhole.car.vehicle.place(s.position, s.yaw); }, i);
    await page.waitForTimeout(1500);
    const { up, wrecked } = await page.evaluate(() => {
      const q = window.__smashhole.car.vehicle.body.rotation();
      return { up: 1 - 2 * (q.x * q.x + q.z * q.z), wrecked: window.__smashhole.car.wrecked };
    });
    expect(wrecked, `spawn ${i}`).toBe(false);
    expect(up, `spawn ${i} up`).toBeGreaterThan(0.9);
  }
});

test('kill hazards fire from the air', async () => {
  const kills = await page.evaluate(() => window.__smashhole.map.hazards.filter((h) => h.kill));
  for (const h of kills) {
    await alive();
    await page.evaluate((h) => window.__smashhole.car.vehicle.place([h.center[0], h.center[1] + 10, h.center[2]], 0), h);
    await page.waitForFunction(() => window.__smashhole.car.wrecked, null, { timeout: 4000 });
    expect(await page.evaluate(() => window.__smashhole.car.wreckCause)).toBe(h.cause);
  }
});

test('damage hazards hurt', async () => {
  const hurts = await page.evaluate(() => window.__smashhole.map.hazards.filter((h) => !h.kill && h.damage > 0));
  for (const h of hurts) {
    await alive();
    await page.waitForTimeout(1000);
    const before = await page.evaluate(() => window.__smashhole.car.healthFraction);
    await page.evaluate((h) => window.__smashhole.car.vehicle.place([h.center[0], h.center[1], h.center[2]], 0), h);
    await page.waitForFunction((b) => window.__smashhole.car.healthFraction < b || window.__smashhole.car.wrecked, before, { timeout: 2000 });
  }
});

// Last: it is expected red on today's map, and the suite is serial.
test('no heading escapes the perimeter', async () => {
  // The colliders' bounding rectangle, plus 5 m of slack on every side.
  const box = await page.evaluate(() => {
    const m = window.__smashhole.map, r = { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity };
    const at = (x: number, z: number) => { r.x0 = Math.min(r.x0, x); r.x1 = Math.max(r.x1, x); r.z0 = Math.min(r.z0, z); r.z1 = Math.max(r.z1, z); };
    for (const b of m.blocks) { at(b.center[0] - b.half[0], b.center[2] - b.half[2]); at(b.center[0] + b.half[0], b.center[2] + b.half[2]); }
    for (const h of m.hulls) for (let i = 0; i < h.points.length; i += 3) at(h.points[i]!, h.points[i + 2]!);
    for (const t of m.trimeshes) for (let i = 0; i < t.vertices.length; i += 3) at(t.vertices[i]!, t.vertices[i + 2]!);
    return { x0: r.x0 - 5, x1: r.x1 + 5, z0: r.z0 - 5, z1: r.z1 + 5 };
  });
  const escaped: string[] = [];
  for (let k = 0; k < 12; k++) {
    await alive();
    const yaw = (k * Math.PI) / 6;
    const out = await page.evaluate(({ yaw, box }) => new Promise<string>((done) => {
      const h = window.__smashhole, c = h.map.center, dir = { x: Math.sin(yaw), z: Math.cos(yaw) };
      h.car.vehicle.place([c[0], c[1] + 1, c[2]], yaw);
      const t0 = performance.now();
      const id = setInterval(() => {
        const car = window.__smashhole.car, v = car.vehicle, b = v.body, p = b.translation(), q = b.rotation();
        if (p.x < box.x0 || p.x > box.x1 || p.z < box.z0 || p.z > box.z1) { clearInterval(id); done(`left at (${p.x.toFixed(0)}, ${p.z.toFixed(0)})`); return; }
        if (car.wrecked || performance.now() - t0 > 12_000) { clearInterval(id); done(''); return; }
        // Drive like a car could: top speed up only with wheels on the ground and the body near level (not up a wall),
        // and only forwards along the heading. Collisions and airtime keep whatever speed physics leaves.
        const grounded = [0, 1, 2, 3].filter((i) => v.controller.wheelIsInContact(i)).length >= 2;
        const level = 1 - 2 * (q.x * q.x + q.z * q.z) > 0.85;
        const lv = b.linvel(), along = lv.x * dir.x + lv.z * dir.z, push = Math.min(4, 40 - along);
        if (grounded && level && push > 0) b.setLinvel({ x: lv.x + dir.x * push, y: lv.y, z: lv.z + dir.z * push }, true);
      }, 50);
    }), { yaw, box });
    if (out) escaped.push(`${k * 30}°: ${out}`);
  }
  expect(escaped, `bounds x ${box.x0.toFixed(0)}..${box.x1.toFixed(0)}, z ${box.z0.toFixed(0)}..${box.z1.toFixed(0)}`).toEqual([]);
});
