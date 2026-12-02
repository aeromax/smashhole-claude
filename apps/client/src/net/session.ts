import { Client, type Room } from '@colyseus/sdk';
import { serverConfig } from '@smashhole/shared';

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
  const opts = { nickname, password, color: localStorage.getItem('color') ?? undefined };
  const room = code ? await client.joinById(code, opts) : await client.create(serverConfig.roomName, opts);
  if (!code) history.replaceState(null, '', `/r/${room.roomId}`);
  return room;
}

export async function fetchVoiceToken(roomCode: string, sessionId: string, password: string) {
  const r = await fetch(`${endpoint}/api/voice-token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ roomCode, sessionId, password }) });
  const json = (await r.json()) as { token?: string; url?: string; error?: string };
  if (!r.ok || !json.token || !json.url) throw new Error(json.error ?? `voice token ${r.status}`);
  return { token: json.token, url: json.url };
}
