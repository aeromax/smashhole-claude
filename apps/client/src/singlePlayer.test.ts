import { describe, expect, it } from 'vitest';
import { mapsForMode, modesFor, soloPlan } from './singlePlayer.ts';

const ids = (mode: Parameters<typeof mapsForMode>[0]) => mapsForMode(mode).map((m) => m.id);

describe('single player', () => {
  it('lists the maps a mode can be played on, minus no-bots maps when bots are needed', () => {
    expect(ids('free-roam')).toContain('quarry-pit');
    expect(ids('ctf')).not.toContain('quarry-pit');
    expect(ids('ctf')).toContain('junkyard');
    expect(ids('sumo')).toEqual(['the-plate']);
  });
  it('offers only Free Roam offline', () => {
    expect(modesFor(true)).toEqual(['free-roam']);
    expect(modesFor(false)).toHaveLength(10);
  });
  it('has at least one map for every mode', () => {
    for (const m of modesFor(false)) expect(mapsForMode(m).length, m).toBeGreaterThan(0);
  });
  it('plans the start: lobby map when allowed, 5 bots and a start except in Free Roam', () => {
    expect(soloPlan('free-roam', 'junkyard')).toEqual({ lobbyMap: 'junkyard', bots: 0 });
    expect(soloPlan('derby', 'the-pit')).toEqual({ lobbyMap: 'the-pit', bots: 5, start: 'derby' });
    expect(soloPlan('sumo', 'the-plate')).toEqual({ bots: 5, start: 'sumo' });
  });
});
