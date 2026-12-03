import { describe, expect, it } from 'vitest';
import { ROADSIDE, RULES } from './defs';
import { isTuned, loadTweaks, noTweaks, storeTweaks, tuneRoadside, tuneRules } from './tweaks';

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
    const tuned = tuneRules(RULES, { layers: { trees: 0.5 }, species: { spruce: 2 }, verges: {} });
    RULES.rules.forEach((rule, i) => {
      const k = (rule.layer === 'trees' ? 0.5 : 1) * (rule.species === 'spruce' ? 2 : 1);
      for (const [biome, chance] of Object.entries(rule.biomes)) expect(tuned.rules[i]!.biomes[biome]).toBeCloseTo(chance * k, 12);
    });
    expect(tuned.layers).toBe(RULES.layers);
  });

  it('rounds to three digits for defs/', () => {
    const tuned = tuneRules(RULES, { layers: {}, species: { spruce: 1 / 3 }, verges: {} }, true);
    const spruce = tuned.rules.find((r) => r.species === 'spruce')!;
    for (const chance of Object.values(spruce.biomes)) expect(String(chance).replace(/^0\.0*/, '').length).toBeLessThanOrEqual(3);
  });

  it('keeps only what differs from 1, within bounds', () => {
    const store = new Store();
    storeTweaks({ layers: { trees: 1, rocks: 2 }, species: { pine: 0, birch: Number.NaN }, verges: { roads: 99 } }, store);
    expect(loadTweaks(store)).toEqual({ layers: { rocks: 2 }, species: { pine: 0 }, verges: { roads: 10 } });
    storeTweaks(noTweaks(), store);
    expect(store.map.size).toBe(0);
    expect(isTuned(loadTweaks(store))).toBe(false);
  });

  it('widens each group of verges by its own slider, other ways with the roads', () => {
    expect(tuneRoadside(ROADSIDE, noTweaks())).toEqual(ROADSIDE);
    const tuned = tuneRoadside(ROADSIDE, { layers: {}, species: {}, verges: { roads: 2, paths: 0 } });
    expect(tuned.verges.roads.tertiary).toBe(ROADSIDE.verges.roads.tertiary! * 2);
    expect(tuned.other).toBe(ROADSIDE.other * 2);
    expect(tuned.verges.tracks).toEqual(ROADSIDE.verges.tracks);
    expect(Object.values(tuned.verges.paths).every((v) => v === 0)).toBe(true);
    expect(tuned.young).toBe(ROADSIDE.young);
  });

  it('survives a broken store', () => {
    const store = new Store();
    store.setItem('spar.forest', '{not json');
    expect(loadTweaks(store)).toEqual(noTweaks());
  });
});
