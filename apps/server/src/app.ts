import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';
import { netConfig, serverConfig } from '@smashhole/shared';
import { MatchRoom } from './rooms/MatchRoom.ts';
import { mintVoiceToken, voiceEnv } from './voice.ts';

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
      app.post('/api/voice-token', express.json({ limit: '2kb' }), async (req, res) => {
        const { status, json } = await mintVoiceToken(req.body);
        res.status(status).json(json);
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
