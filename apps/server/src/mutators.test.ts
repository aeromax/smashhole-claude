import { describe, expect, it } from 'vitest';
import { MUTATOR_IDS, mutatorsConfig } from '@smashhole/shared';
import { cleanMutators, formatMutators, parseMutators, randomMutators, rouletteSwaps } from './mutators.ts';

describe('mutators', () => {
  it('config defines exactly the spec\'s ten', () => {
    expect(Object.keys(mutatorsConfig.mutators).sort()).toEqual([...MUTATOR_IDS].sort());
    expect(MUTATOR_IDS).toHaveLength(10);
  });

  it('all ten can be on at once and round-trip through the room state string', () => {
    const csv = formatMutators(MUTATOR_IDS);
    expect(parseMutators(csv)).toEqual([...MUTATOR_IDS]);
    expect(csv.split(',')).toHaveLength(10);
  });

  it('drops unknown and repeated ids and keeps config order', () => {
    expect(cleanMutators(['pinball', 'nope', 'moon-gravity', 'pinball', 7, undefined])).toEqual(['moon-gravity', 'pinball']);
    expect(parseMutators('')).toEqual([]);
  });

  it('Random 2 picks two different mutators', () => {
    for (let i = 0; i < 100; i++) {
      const list = randomMutators(Math.random);
      expect(list).toHaveLength(2);
      expect(new Set(list).size).toBe(2);
    }
    expect(randomMutators(() => 0, 3)).toEqual(['moon-gravity', 'everything-explodes', 'rocket-boost']);
  });

  it('Car Roulette gives everyone a different car', () => {
    const garage = ['sedan', 'muscle', 'pickup', 'hearse'];
    const current = new Map([['a', 'sedan'], ['b', 'muscle'], ['c', 'pickup']]);
    for (let i = 0; i < 50; i++) {
      const next = rouletteSwaps(current, garage, Math.random);
      expect(next.size).toBe(3);
      for (const [id, car] of next) { expect(car).not.toBe(current.get(id)); expect(garage).toContain(car); }
    }
    // A one-car garage can only keep what you have.
    expect(rouletteSwaps(new Map([['a', 'sedan']]), ['sedan'], () => 0).get('a')).toBe('sedan');
  });
});
