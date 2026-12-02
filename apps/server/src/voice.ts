import { AccessToken, RoomServiceClient } from 'livekit-server-sdk';
import { voiceConfig } from '@smashhole/shared';

/** LiveKit Cloud (or a local livekit-server --dev) from env. Voice is off when any is missing. */
export function voiceEnv() {
  const { LIVEKIT_URL: url, LIVEKIT_API_KEY: key, LIVEKIT_API_SECRET: secret } = process.env;
  return url && key && secret ? { url, key, secret } : null;
}

/**
 * Mint a LiveKit token for a player who is connected to the room. Called from inside the Colyseus room with the
 * sender's own sessionId, so a player can only ever get a token as themselves. Scoped to the LiveKit room named after
 * the room code; 6 h expiry per the spec. Grants: join, publish audio, subscribe, and update own attributes (radio).
 */
export async function mintVoiceToken(roomCode: string, identity: string, name: string) {
  const env = voiceEnv();
  if (!env) return null;
  const at = new AccessToken(env.key, env.secret, { identity, name, ttl: voiceConfig.tokenTtl });
  at.addGrant({ roomJoin: true, room: roomCode, canPublish: true, canSubscribe: true, canPublishData: false, canUpdateOwnMetadata: true });
  return { token: await at.toJwt(), url: env.url };
}

/** Drop a player who left the game from voice too, so their still-valid token can't keep them listening. */
export async function kickFromVoice(roomCode: string, identity: string) {
  const env = voiceEnv();
  if (!env) return;
  const host = env.url.replace(/^ws/, 'http');
  await new RoomServiceClient(host, env.key, env.secret).removeParticipant(roomCode, identity).catch(() => undefined);
}
