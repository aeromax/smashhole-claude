import { Room, type Client } from '@colyseus/core';
import { schema, t, type SchemaType } from '@colyseus/schema';
import { serverConfig } from '@smashhole/shared';

export const Player = schema({ nickname: t.string() }, 'Player');
export type Player = SchemaType<typeof Player>;

export const MatchState = schema({ players: t.map(Player) }, 'MatchState');
export type MatchState = SchemaType<typeof MatchState>;

export class MatchRoom extends Room<{ state: MatchState }> {
  maxClients = serverConfig.maxPlayers;
  state = new MatchState();

  onJoin(client: Client, options?: { nickname?: string }) {
    const nickname = String(options?.nickname ?? 'Idiot').slice(0, 24);
    this.state.players.set(client.sessionId, new Player({ nickname }));
    console.log(`[room ${this.roomId}] client connected: ${client.sessionId} (${nickname}), ${this.clients.length} in room`);
  }

  onLeave(client: Client) {
    this.state.players.delete(client.sessionId);
    console.log(`[room ${this.roomId}] client left: ${client.sessionId}`);
  }
}
