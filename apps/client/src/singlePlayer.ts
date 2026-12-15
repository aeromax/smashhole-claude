import { MODES, maps, type MapDef, type ModeId } from '@smashhole/shared';

const SOLO_BOTS = 5;

/** The modes Single player offers. Offline there's no room to add bots to, so only Free Roam. */
export const modesFor = (offline: boolean): ModeId[] => (offline ? ['free-roam'] : [...MODES]);

/** Maps a mode can be played on. Every mode but Free Roam needs bots, so no-bots maps drop out. */
export const mapsForMode = (mode: ModeId): MapDef[] =>
  Object.values(maps).filter((m) => m.modes.includes(mode) && (mode === 'free-roam' || m.bots !== false));

/** How to get a fresh solo room into the picked match. The server only takes lobby maps that allow Free Roam; for the
 *  rest (The Plate) `start` moves the room itself. */
export function soloPlan(mode: ModeId, mapId: string): { lobbyMap?: string; bots: number; start?: ModeId } {
  const lobbyMap = maps[mapId]?.modes.includes('free-roam') ? mapId : undefined;
  return { ...(lobbyMap && { lobbyMap }), bots: mode === 'free-roam' ? 0 : SOLO_BOTS, ...(mode !== 'free-roam' && { start: mode }) };
}
