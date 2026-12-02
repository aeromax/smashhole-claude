import { serverConfig } from '@smashhole/shared';
import { createServer } from './app.ts';

const port = Number(process.env.PORT ?? serverConfig.defaultPort);
// No host argument: Node listens dual-stack, so Coolify's `wget localhost` (::1) health check connects.
await createServer().listen(port);
console.log(`Smashhole server listening on :${port}`);
