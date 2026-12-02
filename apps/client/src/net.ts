import { Client } from '@colyseus/sdk';
import { serverConfig } from '@smashhole/shared';

// Dev: Vite serves the page and the game server runs on its own port. Prod: same origin.
const endpoint = import.meta.env.DEV
  ? `${location.protocol}//${location.hostname}:${serverConfig.defaultPort}`
  : location.origin;

export function connect(nickname: string) {
  return new Client(endpoint).joinOrCreate(serverConfig.roomName, { nickname });
}
