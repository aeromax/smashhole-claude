import { Room, type Client } from '@colyseus/core';
import { schema, t, type SchemaType } from '@colyseus/schema';
import { CallSchema, ChatSchema, ONLINE } from '@smashhole/shared';
import { passwordOk } from './MatchRoom.ts';
import { mintVoiceToken } from '../voice.ts';

const OnlineUser = schema({ nickname: t.string() }, 'OnlineUser');
const OnlineState = schema({ users: t.map(OnlineUser) }, 'OnlineState');
type OnlineState = SchemaType<typeof OnlineState>;

/** Messages per second each client may send here; past that they're dropped. */
const RATE = 5;

/**
 * Who's online across the whole server, plus person-to-person text chat and voice calls. One room for everyone
 * (clients joinOrCreate it). A call is a two-person LiveKit room named from both session ids, so nobody can mint a
 * token for a call they aren't in.
 */
// ponytail: one room holds every online player; shard it if the server ever sees thousands at once.
export class OnlineRoom extends Room<{ state: OnlineState }> {
  maxClients = 1000;
  state = new OnlineState();
  private budget = new Map<string, { second: number; n: number }>();

  onCreate() {
    this.onMessage(ONLINE.chat, (client, raw) => {
      const m = ChatSchema.safeParse(raw);
      const to = m.success && this.allow(client) ? this.peer(client, m.data.to) : undefined;
      to?.send(ONLINE.chat, { from: client.sessionId, text: m.data!.text });
    });
    this.onMessage(ONLINE.call, async (client, raw) => {
      const m = CallSchema.safeParse(raw);
      const to = m.success && this.allow(client) ? this.peer(client, m.data.to) : undefined;
      if (!to) return;
      const me = this.state.users.get(client.sessionId)!;
      const voice = await mintVoiceToken(`call-${[client.sessionId, to.sessionId].sort().join('-')}`, client.sessionId, me.nickname);
      client.send(ONLINE.call, voice ? { ...voice, with: to.sessionId } : { error: 'Voice is not configured on this server.', with: to.sessionId });
      if (voice) to.send(ONLINE.call, { from: client.sessionId });
    });
    this.onMessage(ONLINE.hangup, (client, raw) => {
      const m = CallSchema.safeParse(raw);
      const to = m.success && this.allow(client) ? this.peer(client, m.data.to) : undefined;
      to?.send(ONLINE.hangup, { from: client.sessionId });
    });
  }

  onAuth(_client: Client, options: { password?: string }) {
    if (!passwordOk(options?.password)) throw new Error('Wrong password');
    return true;
  }

  onJoin(client: Client, options?: { nickname?: string }) {
    this.state.users.set(client.sessionId, new OnlineUser({ nickname: String(options?.nickname ?? '').trim().slice(0, 20) || 'Driver' }));
  }

  onLeave(client: Client) {
    this.state.users.delete(client.sessionId);
    this.budget.delete(client.sessionId);
  }

  /** Another connected player (never yourself). */
  private peer(client: Client, id: string) {
    return id === client.sessionId ? undefined : this.clients.find((c) => c.sessionId === id);
  }

  private allow(client: Client) {
    const second = Math.floor(Date.now() / 1000);
    let b = this.budget.get(client.sessionId);
    if (!b || b.second !== second) this.budget.set(client.sessionId, (b = { second, n: 0 }));
    return ++b.n <= RATE;
  }
}
