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
