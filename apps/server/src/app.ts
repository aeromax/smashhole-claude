import { existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server, matchMaker } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';
import { CUES, ONLINE, netConfig, serverConfig } from '@smashhole/shared';
import { MatchRoom } from './rooms/MatchRoom.ts';
import { OnlineRoom } from './rooms/OnlineRoom.ts';
import { voiceEnv } from './voice.ts';
import { carModelPath, deleteCar, enginePath, isAdmin, listCars, listEngines, publishCar, saveEngine } from './cars.ts';

const announcerDir = fileURLToPath(new URL('../../../content/packs/announcer', import.meta.url));
const CLIP = /^[\w. -]+\.(ogg|mp3|wav)$/i;
/** Announcer clips by cue, read from disk on every request so a dropped-in file shows up without a restart. */
export function announcerClips(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (!existsSync(announcerDir)) return out;
  for (const cue of CUES) {
    const dir = `${announcerDir}/${cue}`;
    const files = existsSync(dir) ? readdirSync(dir).filter((f) => CLIP.test(f)).sort() : [];
    if (files.length) out[cue] = files.map((f) => `/content/packs/announcer/${cue}/${encodeURIComponent(f)}`);
  }
  return out;
}

const clientDist = fileURLToPath(new URL('../../client/dist', import.meta.url));

export function createServer() {
  const transport = new WebSocketTransport();
  const latency = Number(process.env.SIMULATE_LATENCY_MS ?? netConfig.simulatedLatencyMs);
  if (latency > 0) { transport.simulateLatency(latency); console.log(`Simulating ${latency} ms latency`); }
  const server = new Server({
    transport,
    greet: false,
    express: (app) => {
      // Counts only, no names or codes: the endpoint is public.
      app.get('/healthz', (_req, res) => {
        res.json({ ok: true, uptime: Math.round(process.uptime()), rooms: matchMaker.stats.local.roomCount, players: matchMaker.stats.local.ccu });
      });
      app.get('/api/config', (_req, res) => { res.json({ passwordRequired: Boolean(process.env.SERVER_PASSWORD), voice: Boolean(voiceEnv()) }); });
      app.get('/api/cars', (_req, res) => { res.json(listCars()); });
      app.get('/api/announcer', (_req, res) => { res.json(announcerClips()); });
      app.get('/api/engines', (_req, res) => { res.json(listEngines()); });
      app.get('/content/cars/:id/engine/:file', (req, res) => {
        const file = enginePath(req.params.id, req.params.file);
        if (file) res.sendFile(file, { dotfiles: 'allow' }); else res.sendStatus(404);
      });
      app.get('/content/packs/announcer/:cue/:file', (req, res) => {
        const cue = (CUES as readonly string[]).find((c) => c === req.params.cue);
        const file = req.params.file;
        if (!cue || !CLIP.test(file) || !existsSync(`${announcerDir}/${cue}/${file}`)) { res.sendStatus(404); return; }
        res.sendFile(`${announcerDir}/${cue}/${file}`, { dotfiles: 'allow' });
      });
      app.get('/content/cars/:id/car.glb', (req, res) => {
        const file = carModelPath(req.params.id);
        if (file) res.sendFile(file, { maxAge: '1y', dotfiles: 'allow' }); else res.sendStatus(404);
      });
      // Car Prep admin API (Authorization: Bearer <ADMIN_PASSWORD>), checked before any body is read. Wrong passwords
      // are slowed down and share one global budget: past 20 in 10 minutes, admin answers 429 without checking until
      // the window ends. Behind a proxy every client has the same IP, so per-IP counting would lock out everyone anyway;
      // this keeps no per-client state. Trade-off: a flood of guesses blocks the admin page (not the game) for up to
      // 10 minutes, so use a long ADMIN_PASSWORD.
      const budget = { fails: 0, windowEnd: 0 };
      const admin: express.RequestHandler = (req, res, next) => {
        if (!process.env.ADMIN_PASSWORD) { res.status(503).json({ error: 'ADMIN_PASSWORD is not set on the server' }); return; }
        if (Date.now() > budget.windowEnd) Object.assign(budget, { fails: 0, windowEnd: Date.now() + 10 * 60_000 });
        if (budget.fails >= 20) { res.status(429).json({ error: 'Too many wrong passwords; try again in a few minutes' }); return; }
        if (isAdmin(req.get('authorization'))) { next(); return; }
        budget.fails++;
        setTimeout(() => res.status(401).json({ error: 'Wrong admin password' }), 600);
      };
      app.post('/api/admin/login', admin, (_req, res) => { res.sendStatus(204); });
      app.post('/api/admin/cars', admin, express.raw({ type: 'model/gltf-binary', limit: '100mb' }), async (req, res) => {
        try { res.json(await publishCar(new Uint8Array(req.body as Buffer))); } catch (e) { res.status(400).json({ error: e instanceof Error ? e.message : String(e) }); }
      });
      app.delete('/api/admin/cars/:id', admin, (req, res) => {
        try { deleteCar(String(req.params.id)); res.sendStatus(204); } catch (e) { res.status(400).json({ error: e instanceof Error ? e.message : String(e) }); }
      });
      app.post('/api/admin/engines/:id/:bank', admin, express.raw({ type: 'application/octet-stream', limit: '20mb' }), (req, res) => {
        const bank = req.params.bank;
        if (bank !== 'engine' && bank !== 'exhaust') { res.status(404).json({ error: 'Bank is engine or exhaust' }); return; }
        try { res.json(saveEngine(String(req.params.id), bank, new Uint8Array(req.body as Buffer))); } catch (e) { res.status(400).json({ error: e instanceof Error ? e.message : String(e) }); }
      });
      // Production: serve the built client from the same origin. In dev, Vite serves it.
      if (existsSync(clientDist)) {
        app.use(express.static(clientDist));
        app.get('/r/:code', (_req, res) => res.sendFile(`${clientDist}/index.html`, { dotfiles: 'allow' }));
      }
    },
  });
  server.define(serverConfig.roomName, MatchRoom);
  server.define(ONLINE.room, OnlineRoom);
  return server;
}
