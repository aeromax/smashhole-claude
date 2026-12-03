import { serverConfig } from '@smashhole/shared';
import { createServer } from './app.ts';
import { checkEnv } from './env.ts';

const env = checkEnv();
if (env.error) { console.error(`Refusing to start: ${env.error}`); process.exit(1); }
for (const w of env.warnings) console.warn(`[env] ${w}`);

// A bug in one message handler must not end everyone's session: log it and keep serving.
process.on('uncaughtException', (e) => console.error('[uncaughtException]', e));
process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e));

const port = env.port ?? serverConfig.defaultPort;
const server = createServer();
// Colyseus already closes rooms and exits on SIGTERM/SIGINT (a redeploy sends SIGTERM). This is the backstop: Docker
// SIGKILLs after 10 s, so exit ourselves a little sooner if a room won't close.
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.once(sig, () => {
    console.log(`${sig}: shutting down, clients will reconnect to the new server`);
    setTimeout(() => process.exit(0), serverConfig.shutdownGraceSeconds * 1000).unref();
  });
}
// No host argument: Node listens dual-stack, so Coolify's `wget localhost` (::1) health check connects.
await server.listen(port);
console.log(`Smashhole server listening on :${port}`);
