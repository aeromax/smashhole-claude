// M8 performance check: Suburbia with the 300-body budget full of wall fragments, in a real (GPU) Chrome window.
// Start `pnpm dev` first, then: node scripts/perf-destruction.mjs [quality=high] [gpu|software] [url=http://localhost:5173]
import { chromium } from '@playwright/test';
const [quality = 'high', mode = 'gpu', url = 'http://localhost:5173'] = process.argv.slice(2);
const browser = await chromium.launch(mode === 'gpu' ? { headless: false, args: ['--ignore-gpu-blocklist'] } : { args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
await page.goto(`${url}/?quality=${quality}`);
await page.fill('#nickname', 'Perf');
await page.click('#join-go');
await page.waitForFunction(() => !!window.__smashhole?.room && !!window.__smashhole.car, null, { timeout: 30000 });
await page.evaluate(() => window.__smashhole.room.send('host', { action: 'map', map: 'suburbia' }));
await page.waitForFunction(() => window.__smashhole.map.id === 'suburbia', null, { timeout: 30000 });
await page.evaluate(() => { document.querySelector('#lobby').style.display = 'none'; window.__smashhole.car.vehicle.place([-30, 1, -10], 0.6); });
await page.waitForTimeout(2000);
const sample = (secs) => page.evaluate(async (secs) => {
  const times = []; let last = performance.now();
  await new Promise((r) => { const f = (t) => { times.push(t - last); last = t; if (times.length < secs * 400 && t - times[0] < 1e9 && times.reduce((a, b) => a + b, 0) < secs * 1000) requestAnimationFrame(f); else r(); }; requestAnimationFrame(f); });
  times.shift();
  const sorted = [...times].sort((a, b) => b - a);
  const low1 = sorted.slice(0, Math.max(1, Math.floor(times.length / 100)));
  const dbg = document.querySelector('#debug').textContent;
  return { avgFps: +(1000 / (times.reduce((a, b) => a + b, 0) / times.length)).toFixed(1), low1Fps: +(1000 / (low1.reduce((a, b) => a + b, 0) / low1.length)).toFixed(1), dbg };
}, secs);
await page.keyboard.press('F3');
console.log('baseline', JSON.stringify(await sample(3)));
// Break every house wall around the car until the debris budget is full, then keep it full.
await page.evaluate(() => {
  const h = window.__smashhole, p = h.car.root.position;
  const walls = h.props.rts.filter((r) => r.info.type === 'wall' && !r.broken).sort((a, b) => Math.hypot(a.info.position[0] - p.x, a.info.position[2] - p.z) - Math.hypot(b.info.position[0] - p.x, b.info.position[2] - p.z));
  for (const r of walls.slice(0, 16)) h.props.onBroken({ idx: r.info.idx, by: null, dir: [1, 0, 0] });
});
await page.waitForTimeout(300);
console.log('300-body', JSON.stringify(await sample(4)));
console.log(JSON.stringify(await page.evaluate(() => ({ debris: window.__smashhole.debris.count, bodies: window.__smashhole.world.bodies.len() }))));
await browser.close();
