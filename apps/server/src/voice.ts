import { AccessToken } from 'livekit-server-sdk';
import { matchMaker } from '@colyseus/core';
import { voiceConfig } from '@smashhole/shared';
import { passwordOk } from './rooms/MatchRoom.ts';
import type { MatchState } from './rooms/state.ts';

/** LiveKit Cloud (or a local livekit-server --dev) from env. Voice is off when any is missing. */
export function voiceEnv() {
  const { LIVEKIT_URL: url, LIVEKIT_API_KEY: key, LIVEKIT_API_SECRET: secret } = process.env;
  return url && key && secret ? { url, key, secret } : null;
}

/**
 * Mint a LiveKit token for one authenticated player: right password, and a session that is in that room right now.
 * Scoped to the LiveKit room named after the room code; identity = Colyseus sessionId so voices map to cars.
 */
export async function mintVoiceToken(body: unknown): Promise<{ status: number; json: object }> {
  const env = voiceEnv();
  if (!env) return { status: 503, json: { error: 'Voice is not configured on this server.' } };
  const { roomCode, sessionId, password } = (body ?? {}) as Record<string, unknown>;
  if (typeof roomCode !== 'string' || typeof sessionId !== 'string') return { status: 400, json: { error: 'roomCode and sessionId required' } };
  if (!passwordOk(password)) return { status: 401, json: { error: 'Wrong password' } };
  const room = matchMaker.getLocalRoomById(roomCode) as { state?: MatchState } | undefined;
  const player = room?.state?.players.get(sessionId);
  if (!player) return { status: 403, json: { error: 'Not in that room' } };
  const at = new AccessToken(env.key, env.secret, { identity: sessionId, name: player.nickname, ttl: voiceConfig.tokenTtl });
  at.addGrant({ roomJoin: true, room: roomCode, canPublish: true, canSubscribe: true, canPublishData: true, canUpdateOwnMetadata: true });
  return { status: 200, json: { token: await at.toJwt(), url: env.url } };
}
