import { describe, expect, it } from 'vitest';
import { names, serverConfig, parseConfig, GameNamesSchema } from './index.ts';

describe('config', () => {
  it('loads and validates the shipped config files', () => {
    expect(names.name).toBe('Smashhole');
    expect(serverConfig.maxPlayers).toBe(8);
  });

  it('rejects a broken config with the file name in the error', () => {
    expect(() => parseConfig('game.json', GameNamesSchema, { name: '' })).toThrow(/game\.json/);
  });
});

import { packs, pickLine } from './index.ts';
describe('content packs', () => {
  it('fills placeholders and respects the filth level', () => {
    for (let i = 0; i < 50; i++) {
      const line = pickLine(packs.killfeed.crash, 'mild', { attacker: 'Dave', victim: 'Mike' });
      expect(line).toContain('Mike');
      expect(packs.killfeed.crash.find((l) => l.text.replace('{attacker}', 'Dave').replace(/\{victim\}/g, 'Mike') === line)?.rating).toBe('mild');
    }
  });
  it('never repeats the same line twice in a row', () => {
    let prev = '';
    for (let i = 0; i < 30; i++) { const l = pickLine(packs.taunts.respawn); expect(l).not.toBe(prev); prev = l; }
  });
});
