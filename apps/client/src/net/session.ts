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

/**
 * `recreate`: the server was just redeployed, so the room is probably gone. Join it if it's back, else make it again under
 * the same code. Every friend's page does this at once; the server refuses a second create for a live code, so whoever
 * loses that race joins the winner's room on the third try.
 */
export async function connect(code: string | undefined, nickname: string, password: string, recreate = false): Promise<Room> {
  const client = new Client(endpoint);
  const opts = { nickname, password, color: localStorage.getItem('color') ?? undefined, car: localStorage.getItem('car') ?? undefined };
  const room = !code ? await client.create(serverConfig.roomName, opts)
    : !recreate ? await client.joinById(code, opts)
      : await client.joinById(code, opts).catch((e) => (/password/i.test(String(e)) ? Promise.reject(e) : client.create(serverConfig.roomName, { ...opts, code })))
        .catch((e) => (/password/i.test(String(e)) ? Promise.reject(e) : client.joinById(code, opts)));
  if (!code) history.replaceState(null, '', `/r/${room.roomId}`);
  return room;
}

/**
 * A computer driver: its own connection to the room, so the server scores, relays and wrecks it like anyone else, while
 * this page simulates its car. Only the host may add one (`bot` names the host's session); it leaves when the host does.
 */
export async function joinBot(host: Room, nickname: string, car?: string): Promise<Room> {
  // A one-time token only the host's own connection can get proves the bot is the host's.
  const botToken = await new Promise<string>((resolve, reject) => {
    const off = host.onMessage(MSG.botToken, (m: { token: string }) => { off(); resolve(m.token); });
    host.send(MSG.botToken);
    setTimeout(() => { off(); reject(new Error('bot token timed out')); }, 5000);
  });
  const room = await new Client(endpoint).joinById(host.roomId, { nickname, car, bot: host.sessionId, botToken, password: localStorage.getItem('password') ?? '' });
  room.onMessage('*', () => { /* everything a bot needs, the host's own connection already gets */ });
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

/** Poll /healthz until the server answers (after `minDownMs` of silence or `maxWaitMs`, whichever first), then resolve. */
export async function waitForServer(opts: { everyMs?: number; graceMs?: number; onTick?: (up: boolean) => void } = {}): Promise<void> {
  const { everyMs = 2000, graceMs = 8000, onTick } = opts;
  const t0 = Date.now();
  let sawDown = false;
  for (;;) {
    const up = await fetch(`${endpoint}/healthz`, { cache: 'no-store' }).then((r) => r.ok, () => false);
    onTick?.(up);
    if (!up) sawDown = true;
    // Right after a shutdown the old process can still answer for a moment; wait to see it go down, or give it graceMs.
    else if (sawDown || Date.now() - t0 > graceMs) return;
    await new Promise((r) => setTimeout(r, everyMs));
  }
}
