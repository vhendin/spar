import { describe, expect, it } from 'vitest';
import { RULES } from './defs';
import { isTuned, loadTweaks, noTweaks, storeTweaks, tuneRules } from './tweaks';

class Store {
  readonly map = new Map<string, string>();
  getItem(k: string): string | null {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, v);
  }
  removeItem(k: string): void {
    this.map.delete(k);
  }
}

describe('forest tweaks', () => {
  it('leaves the rules alone at 1×', () => {
    expect(tuneRules(RULES, noTweaks())).toEqual(RULES);
  });

  it('multiplies by layer and species together', () => {
    const tuned = tuneRules(RULES, { layers: { trees: 0.5 }, species: { spruce: 2 } });
    RULES.rules.forEach((rule, i) => {
      const k = (rule.layer === 'trees' ? 0.5 : 1) * (rule.species === 'spruce' ? 2 : 1);
      for (const [biome, chance] of Object.entries(rule.biomes)) expect(tuned.rules[i]!.biomes[biome]).toBeCloseTo(chance * k, 12);
    });
    expect(tuned.layers).toBe(RULES.layers);
  });

  it('rounds to three digits for defs/', () => {
    const tuned = tuneRules(RULES, { layers: {}, species: { spruce: 1 / 3 } }, true);
    const spruce = tuned.rules.find((r) => r.species === 'spruce')!;
    for (const chance of Object.values(spruce.biomes)) expect(String(chance).replace(/^0\.0*/, '').length).toBeLessThanOrEqual(3);
  });

  it('keeps only what differs from 1, within bounds', () => {
    const store = new Store();
    storeTweaks({ layers: { trees: 1, rocks: 9 }, species: { pine: 0, birch: Number.NaN } }, store);
    expect(loadTweaks(store)).toEqual({ layers: { rocks: 4 }, species: { pine: 0 } });
    storeTweaks(noTweaks(), store);
    expect(store.map.size).toBe(0);
    expect(isTuned(loadTweaks(store))).toBe(false);
  });

  it('survives a broken store', () => {
    const store = new Store();
    store.setItem('spar.forest', '{not json');
    expect(loadTweaks(store)).toEqual(noTweaks());
  });
});
