import { defineConfig } from '@playwright/test';

// Spec smoke test: two browsers join a room and drive, against a server with 150 ms simulated latency.
const SERVER_PORT = 2601;
const CLIENT_PORT = 5199;

export default defineConfig({
  testDir: 'e2e',
  testIgnore: 'voice.spec.ts',
  timeout: 240_000,
  workers: 1, // each test runs two software-GL browsers; in parallel they drop below real time
  use: {
    baseURL: `http://localhost:${CLIENT_PORT}`,
    launchOptions: { args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] },
    viewport: { width: 960, height: 600 },
  },
  webServer: [
    { command: `PORT=${SERVER_PORT} SIMULATE_LATENCY_MS=150 node apps/server/src/index.ts`, port: SERVER_PORT, reuseExistingServer: false },
    { command: `VITE_SERVER_PORT=${SERVER_PORT} pnpm --filter @smashhole/client exec vite --port ${CLIENT_PORT} --strictPort --bypass-lock`, port: CLIENT_PORT, reuseExistingServer: false },
  ],
});
