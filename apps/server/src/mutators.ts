import { MUTATOR_IDS, mutatorsConfig, type MutatorId } from '@smashhole/shared';

/** The host's list, cleaned: known ids only, no repeats, in the config's order. Unknown ids are dropped. */
export function cleanMutators(list: readonly unknown[] | undefined): MutatorId[] {
  const want = new Set(list ?? []);
  return MUTATOR_IDS.filter((id) => want.has(id));
}

/** "Random 2": `count` different mutators. */
export function randomMutators(random: () => number, count = mutatorsConfig.randomCount): MutatorId[] {
  const pool = [...MUTATOR_IDS];
  const out: MutatorId[] = [];
  while (out.length < count && pool.length) out.push(pool.splice(Math.floor(random() * pool.length), 1)[0]!);
  return cleanMutators(out);
}

export const parseMutators = (csv: string): MutatorId[] => cleanMutators(csv.split(','));
export const formatMutators = (list: readonly MutatorId[]) => cleanMutators(list).join(',');

/**
 * Car Roulette: a different car for each player (never the one they already have, when the garage has another).
 * ponytail: plain random per player, so two players can land on the same car; fine for a joke mode.
 */
export function rouletteSwaps(current: ReadonlyMap<string, string>, garage: readonly string[], random: () => number): Map<string, string> {
  const out = new Map<string, string>();
  for (const [id, now] of current) {
    const others = garage.filter((c) => c !== now);
    const pool = others.length ? others : [...garage];
    if (pool.length) out.set(id, pool[Math.floor(random() * pool.length)]!);
  }
  return out;
}
