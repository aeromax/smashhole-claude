import { chromium, expect, test, type Page } from '@playwright/test';

// M5 acceptance with Chromium's fake microphone (a repeating beep): voices fade with distance,
// radio is heard by everyone at full volume, and mute silences a player.

type Hook = {
  room: { sessionId: string };
  car: { vehicle: { place(p: number[], yaw: number): void } };
  voice?: { level(id: string): number; room: { remoteParticipants: Map<string, unknown> } };
};
declare global { interface Window { __smashhole: Hook } }

// Chromium's fake capture device hangs getUserMedia on macOS, so feed a synthesized beep as the "mic".
// Everything after the mic (LiveKit transport, subscription, proximity/radio routing, mute) is the real thing.
const fakeMicScript = () => {
  navigator.mediaDevices.getUserMedia = async () => {
    const ctx = new AudioContext();
    const osc = new OscillatorNode(ctx, { frequency: 440 });
    const dest = ctx.createMediaStreamDestination();
    osc.connect(new GainNode(ctx, { gain: 0.5 })).connect(dest);
    osc.start();
    void ctx.resume();
    return dest.stream;
  };
};

async function enter(page: Page, path: string, nickname: string) {
  await page.addInitScript(fakeMicScript);
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log(nickname, m.type(), m.text().slice(0, 300)); });
  page.on('pageerror', (e) => console.log(nickname, 'pageerror', e.message));
  await page.goto(`${path}?quality=low`);
  await page.getByLabel('Nickname').fill(nickname);
  await page.locator('#join-go').click();
  await page.waitForFunction(() => !!window.__smashhole?.voice && !!window.__smashhole.car, null, { timeout: 30000 });
}

/** Peak level of one remote voice over a window, after all routing (proximity/radio/mute). */
const peak = (page: Page, id: string, ms = 2500) => page.evaluate(([who, dur]) => new Promise<number>((resolve) => {
  let max = 0;
  const t0 = performance.now();
  const iv = setInterval(() => {
    max = Math.max(max, window.__smashhole.voice!.level(who as string));
    if (performance.now() - t0 > (dur as number)) { clearInterval(iv); resolve(max); }
  }, 20);
}), [id, ms] as const);

test('proximity voice fades with distance, radio carries, mute works', async () => {
  const args = test.info().project.use.launchOptions;
  const [ba, bb] = [await chromium.launch(args), await chromium.launch(args)];
  const a = await (await ba.newContext({ viewport: { width: 640, height: 400 } })).newPage();
  const b = await (await bb.newContext({ viewport: { width: 640, height: 400 } })).newPage();
  await enter(a, '/', 'Alice');
  await enter(b, new URL(a.url()).pathname, 'Bob');
  // Four players: everyone hears the other three.
  const [bc, bd] = [await chromium.launch(args), await chromium.launch(args)];
  const c = await (await bc.newContext({ viewport: { width: 480, height: 300 } })).newPage();
  const d = await (await bd.newContext({ viewport: { width: 480, height: 300 } })).newPage();
  await enter(c, new URL(a.url()).pathname, 'Carl');
  await enter(d, new URL(a.url()).pathname, 'Dana');
  const pages = [a, b, c, d];
  const ids = await Promise.all(pages.map((p) => p.evaluate(() => window.__smashhole.room.sessionId)));
  for (const [i, p] of pages.entries()) {
    for (const [j, id] of ids.entries()) {
      if (i !== j) await p.waitForFunction((who) => window.__smashhole.voice!.level(who) > 0.001, id, { timeout: 30000 });
    }
  }
  await bc.close(); await bd.close();
  const aId = ids[0]!;

  // Near: 8 m apart.
  await b.evaluate(() => window.__smashhole.car.vehicle.place([10, 0.8, 0], -Math.PI / 2));
  await a.evaluate(() => window.__smashhole.car.vehicle.place([2, 0.8, 0], Math.PI / 2));
  await a.waitForTimeout(1500);
  const near = await peak(b, aId);
  // Far: ~108 m apart, near the 120 m silence limit.
  await a.evaluate(() => window.__smashhole.car.vehicle.place([-53, 0.8, 0], Math.PI / 2));
  await b.evaluate(() => window.__smashhole.car.vehicle.place([55, 0.8, 0], -Math.PI / 2));
  await a.waitForTimeout(1500);
  const far = await peak(b, aId);
  // Radio: same distance, Alice holds T.
  await a.keyboard.down('KeyT');
  await a.waitForTimeout(800);
  const radio = await peak(b, aId);
  await a.keyboard.up('KeyT');
  // Mute: Bob mutes Alice from the lobby.
  await b.locator('#lobby button[data-mute]').click();
  await b.waitForTimeout(500);
  const muted = await peak(b, aId, 1500);
  console.log({ near, far, radio, muted });

  expect(near).toBeGreaterThan(0.01);
  expect(far).toBeLessThan(near * 0.35);
  expect(radio).toBeGreaterThan(far * 3);
  expect(muted).toBeLessThan(near * 0.02);
  await ba.close(); await bb.close();
});
