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

import { groundConfig, MapDefSchema, maps, MSG } from './index.ts';
describe('ground config', () => {
  it('has the per-surface depths, grips and message id', () => {
    const s = groundConfig.surfaces;
    expect([s.mud.maxDepth, s.dirt.maxDepth, s.grass.maxDepth, s.concrete.maxDepth]).toEqual([0.35, 0.15, 0.08, 0]);
    expect([s.concrete.grip, s.grass.grip, s.dirt.grip, s.mud.grip]).toEqual([1, 0.85, 0.85, 0.5]);
    expect(s.dirt.churnedGrip).toBe(0.75);
    expect(s.concrete.spray).toBeNull();
    expect(groundConfig.craterMaxRadius).toBeLessThanOrEqual(3);
    expect(MSG.ground).toBe('gr');
  });
  it('churned dirt and grass are at least 25% darker than fresh', () => {
    const lum = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => { const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    for (const s of [groundConfig.surfaces.dirt, groundConfig.surfaces.grass]) expect(lum(s.churned)).toBeLessThanOrEqual(lum(s.color) * 0.75);
  });
  it('defaults map terrain', () => {
    const m = MapDefSchema.parse({ ...maps['the-pit']!, terrain: { center: [0, 0], size: [120, 84] } });
    expect(m.terrain).toMatchObject({ cell: 0.25, surface: 'dirt', zones: [] });
    expect(maps['the-pit']?.terrain).toMatchObject({ center: [0, 0], size: [124, 88], cell: 0.25, surface: 'dirt' });
    expect(maps.suburbia?.terrain).toBeUndefined();
  });
});

import { MODES, modesConfig } from './index.ts';
describe('modes', () => {
  it('every mode has a blurb', () => {
    for (const m of MODES) expect((modesConfig[m] as { blurb?: string }).blurb?.length ?? 0, m).toBeGreaterThan(10);
  });
});
