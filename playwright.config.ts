import { defineConfig } from '@playwright/test';

// Spec smoke test: two browsers join a room and drive, against a server with 150 ms simulated latency.
const SERVER_PORT = 2601;
const ADMIN_PASSWORD = 'e2e-admin'; // matches e2e/carprep.ts
const CLIENT_PORT = 5199;

export default defineConfig({
  testDir: 'e2e',
  // ship-cars only runs from `pnpm cars:build`, which points CARS_DIR at content/cars.
  testIgnore: ['voice.spec.ts', ...(process.env.CARS_DIR ? [] : ['ship-cars.spec.ts'])],
  timeout: 240_000,
  workers: 1, // each test runs two software-GL browsers; in parallel they drop below real time
  use: {
    baseURL: `http://localhost:${CLIENT_PORT}`,
    launchOptions: { args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] },
    viewport: { width: 960, height: 600 },
  },
  webServer: [
    { command: `PORT=${SERVER_PORT} SIMULATE_LATENCY_MS=150 ADMIN_PASSWORD=${ADMIN_PASSWORD} CARS_DIR=${process.env.CARS_DIR ?? 'test-results/cars'} node apps/server/src/index.ts`, port: SERVER_PORT, reuseExistingServer: false },
    { command: `VITE_SERVER_PORT=${SERVER_PORT} pnpm --filter @smashhole/client exec vite --port ${CLIENT_PORT} --strictPort --bypass-lock`, port: CLIENT_PORT, reuseExistingServer: false },
  ],
});
