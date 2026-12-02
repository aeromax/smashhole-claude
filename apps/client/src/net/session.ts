import { Client, type Room } from '@colyseus/sdk';
import { MSG, serverConfig } from '@smashhole/shared';

// Dev: Vite serves the page and the game server runs on its own port. Prod: same origin.
export const endpoint = import.meta.env.DEV
  ? `${location.protocol}//${location.hostname}:${import.meta.env.VITE_SERVER_PORT ?? serverConfig.defaultPort}`
  : location.origin;

export function roomCodeFromUrl() {
  return /^\/r\/([a-z]{4})\/?$/i.exec(location.pathname)?.[1]?.toUpperCase();
}

/** null = server unreachable. */
export async function fetchServerInfo(): Promise<{ passwordRequired: boolean; voice: boolean } | null> {
  try {
    const r = await fetch(`${endpoint}/api/config`);
    return r.ok ? ((await r.json()) as { passwordRequired: boolean; voice: boolean }) : null;
  } catch { return null; }
}

export async function connect(code: string | undefined, nickname: string, password: string): Promise<Room> {
  const client = new Client(endpoint);
  const opts = { nickname, password, color: localStorage.getItem('color') ?? undefined, car: localStorage.getItem('car') ?? undefined };
  const room = code ? await client.joinById(code, opts) : await client.create(serverConfig.roomName, opts);
  if (!code) history.replaceState(null, '', `/r/${room.roomId}`);
  return room;
}

/** Ask the room for a LiveKit token; the server mints it for this connection's own session only. */
export function fetchVoiceToken(room: Room) {
  return new Promise<{ token: string; url: string }>((resolve, reject) => {
    const off = room.onMessage(MSG.voiceToken, (m: { token?: string; url?: string; error?: string }) => {
      off();
      if (m.token && m.url) resolve({ token: m.token, url: m.url }); else reject(new Error(m.error ?? 'no voice token'));
    });
    room.send(MSG.voiceToken);
    setTimeout(() => { off(); reject(new Error('voice token timed out')); }, 10000);
  });
}
