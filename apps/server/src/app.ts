import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';
import { netConfig, serverConfig } from '@smashhole/shared';
import { MatchRoom } from './rooms/MatchRoom.ts';
import { voiceEnv } from './voice.ts';
import { carModelPath, isAdmin, listCars, publishCar } from './cars.ts';

const clientDist = fileURLToPath(new URL('../../client/dist', import.meta.url));

export function createServer() {
  const transport = new WebSocketTransport();
  const latency = Number(process.env.SIMULATE_LATENCY_MS ?? netConfig.simulatedLatencyMs);
  if (latency > 0) { transport.simulateLatency(latency); console.log(`Simulating ${latency} ms latency`); }
  const server = new Server({
    transport,
    greet: false,
    express: (app) => {
      app.get('/healthz', (_req, res) => { res.json({ ok: true }); });
      app.get('/api/config', (_req, res) => { res.json({ passwordRequired: Boolean(process.env.SERVER_PASSWORD), voice: Boolean(voiceEnv()) }); });
      app.get('/api/cars', (_req, res) => { res.json(listCars()); });
      app.get('/content/cars/:id/car.glb', (req, res) => {
        const file = carModelPath(req.params.id);
        if (file) res.sendFile(file, { maxAge: '1y' }); else res.sendStatus(404);
      });
      // Car Prep admin API (Authorization: Bearer <ADMIN_PASSWORD>). A failed check waits, to slow guessing.
      const admin = (req: express.Request, res: express.Response) => {
        if (!process.env.ADMIN_PASSWORD) { res.status(503).json({ error: 'ADMIN_PASSWORD is not set on the server' }); return false; }
        if (isAdmin(req.get('authorization'))) return true;
        setTimeout(() => res.status(401).json({ error: 'Wrong admin password' }), 600);
        return false;
      };
      app.post('/api/admin/login', (req, res) => { if (admin(req, res)) res.sendStatus(204); });
      app.post('/api/admin/cars', express.raw({ type: 'model/gltf-binary', limit: '100mb' }), async (req, res) => {
        if (!admin(req, res)) return;
        try { res.json(await publishCar(new Uint8Array(req.body as Buffer))); } catch (e) { res.status(400).json({ error: e instanceof Error ? e.message : String(e) }); }
      });
      // Production: serve the built client from the same origin. In dev, Vite serves it.
      if (existsSync(clientDist)) {
        app.use(express.static(clientDist));
        app.get('/r/:code', (_req, res) => res.sendFile(`${clientDist}/index.html`));
      }
    },
  });
  server.define(serverConfig.roomName, MatchRoom);
  return server;
}
