import { expect, test, type Page } from '@playwright/test';

// Quarry Pit acceptance (docs/superpowers/specs/2026-12-14-quarry-redesign-design.md): spawns land upright, no heading at
// full speed escapes the map, and every hazard fires, including for a car arriving from the air.

type V3 = [number, number, number];
type Hazard = { center: V3; half: V3; damage: number; kill: boolean; cause: string };
type Hook = {
  map: { id: string; center: V3; spawns: { position: V3; yaw: number }[]; hazards: Hazard[]; blocks: { center: V3; half: V3 }[]; hulls: { points: number[] }[]; trimeshes: { vertices: number[] }[] };
  car: {
    wrecked: boolean; wreckCause?: string; healthFraction: number;
    vehicle: { place(p: V3, yaw: number): void; body: { translation(): { x: number; y: number; z: number }; rotation(): { x: number; y: number; z: number; w: number }; linvel(): { y: number }; setLinvel(v: object, w: boolean): void } };
  };
};
declare global { interface Window { __smashhole: Hook } }

test.describe.configure({ mode: 'serial', timeout: 300_000 });
let page: Page;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 640, height: 400 } });
  await page.goto('/?quality=low');
  await page.getByRole('button', { name: 'Free drive' }).click();
  await page.getByLabel('Map').selectOption('quarry-pit', { timeout: 15000 });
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

test('no heading escapes the perimeter', async () => {
  // Half the widest collider extent, plus 5 m of slack.
  const limit = await page.evaluate(() => {
    const m = window.__smashhole.map;
    let r = 0;
    const at = (x: number, z: number) => { r = Math.max(r, Math.abs(x - m.center[0]), Math.abs(z - m.center[2])); };
    for (const b of m.blocks) at(b.center[0] + Math.sign(b.center[0]) * b.half[0], b.center[2] + Math.sign(b.center[2]) * b.half[2]);
    for (const h of m.hulls) for (let i = 0; i < h.points.length; i += 3) at(h.points[i]!, h.points[i + 2]!);
    for (const t of m.trimeshes) for (let i = 0; i < t.vertices.length; i += 3) at(t.vertices[i]!, t.vertices[i + 2]!);
    return Math.SQRT2 * r + 5;
  });
  const escaped: string[] = [];
  for (let k = 0; k < 12; k++) {
    await alive();
    const yaw = (k * Math.PI) / 6;
    const far = await page.evaluate(({ yaw }) => new Promise<number>((done) => {
      const h = window.__smashhole, c = h.map.center, dir = { x: Math.sin(yaw), z: Math.cos(yaw) };
      h.car.vehicle.place([c[0], c[1] + 1, c[2]], yaw);
      let max = 0;
      const t0 = performance.now();
      const id = setInterval(() => {
        const car = window.__smashhole.car, p = car.vehicle.body.translation();
        max = Math.max(max, Math.hypot(p.x - c[0], p.z - c[2]));
        if (car.wrecked || performance.now() - t0 > 12_000) { clearInterval(id); done(max); return; }
        car.vehicle.body.setLinvel({ x: dir.x * 40, y: car.vehicle.body.linvel().y, z: dir.z * 40 }, true);
      }, 50);
    }), { yaw });
    if (far > limit) escaped.push(`${k * 30}° reached ${far.toFixed(0)} m`);
  }
  expect(escaped, `limit ${limit.toFixed(0)} m`).toEqual([]);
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
