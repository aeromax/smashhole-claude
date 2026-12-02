import { defineConfig } from '@playwright/test';

// Voice check against a local LiveKit dev server in Docker (stand-in for LiveKit Cloud). Run: pnpm e2e:voice
const LK = 7880, SERVER_PORT = 2602, CLIENT_PORT = 5198;
export const fakeMic = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--enable-unsafe-swiftshader'];

export default defineConfig({
  testDir: 'e2e',
  testMatch: 'voice.spec.ts',
  timeout: 180_000,
  use: { baseURL: `http://localhost:${CLIENT_PORT}`, launchOptions: { args: fakeMic } },
  webServer: [
    { command: `docker run --rm --name smashhole-livekit-test -p ${LK}:7880 -p 7881:7881 -p 7882:7882/udp livekit/livekit-server:v1.13.11 --dev --bind 0.0.0.0 --node-ip 127.0.0.1`, port: LK, reuseExistingServer: true, timeout: 120_000 },
    { command: `PORT=${SERVER_PORT} LIVEKIT_URL=ws://localhost:${LK} LIVEKIT_API_KEY=devkey LIVEKIT_API_SECRET=secret node apps/server/src/index.ts`, port: SERVER_PORT, reuseExistingServer: false },
    { command: `VITE_SERVER_PORT=${SERVER_PORT} pnpm --filter @smashhole/client exec vite --port ${CLIENT_PORT} --strictPort --bypass-lock`, port: CLIENT_PORT, reuseExistingServer: false },
  ],
});
