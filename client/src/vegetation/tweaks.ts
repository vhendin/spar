// Turning the forest up and down while looking at it (the Forest panel: F3, then Y). Each
// layer (trees, rocks, …) and each species gets a multiplier on its chance to stand in a
// cell; 1 is what defs/biomes.json says. Kept in this browser only, until saved into defs/.

import type { VegetationRules } from '@spar/shared';

export interface ForestTweaks {
  /** Multiplier on every chance in a layer, by layer name. */
  layers: Record<string, number>;
  /** Multiplier on every chance of a species, by species name. */
  species: Record<string, number>;
}

const KEY = 'spar.forest';
/** The most any multiplier goes to. */
export const MOST = 4;

export const noTweaks = (): ForestTweaks => ({ layers: {}, species: {} });

const clean = (v: unknown): Record<string, number> => {
  const out: Record<string, number> = {};
  if (v && typeof v === 'object') {
    for (const [k, n] of Object.entries(v)) if (typeof n === 'number' && Number.isFinite(n) && n >= 0 && n !== 1) out[k] = Math.min(MOST, n);
  }
  return out;
};

export function loadTweaks(store: Pick<Storage, 'getItem'> | null = globalThis.localStorage ?? null): ForestTweaks {
  try {
    const raw = JSON.parse(store?.getItem(KEY) ?? 'null') as Partial<ForestTweaks> | null;
    return { layers: clean(raw?.layers), species: clean(raw?.species) };
  } catch {
    return noTweaks();
  }
}

export function storeTweaks(t: ForestTweaks, store: Pick<Storage, 'setItem' | 'removeItem'> | null = globalThis.localStorage ?? null): void {
  try {
    if (isTuned(t)) store?.setItem(KEY, JSON.stringify({ layers: clean(t.layers), species: clean(t.species) }));
    else store?.removeItem(KEY);
  } catch {
    // Storage refused: the tweaks last until the page loads again.
  }
}

/** Whether anything differs from defs/. */
export function isTuned(t: ForestTweaks): boolean {
  return Object.keys(clean(t.layers)).length > 0 || Object.keys(clean(t.species)).length > 0;
}

/**
 * The rules with every chance multiplied by its layer's and species' multipliers. `round`
 * keeps three significant digits, for writing back into defs/.
 */
export function tuneRules(rules: VegetationRules, t: ForestTweaks, round = false): VegetationRules {
  return {
    ...rules,
    rules: rules.rules.map((r) => {
      const k = (t.layers[r.layer] ?? 1) * (t.species[r.species] ?? 1);
      if (k === 1) return r;
      const biomes: Record<string, number> = {};
      for (const [name, chance] of Object.entries(r.biomes)) {
        const v = chance * k;
        biomes[name] = round ? Number(v.toPrecision(3)) : v;
      }
      return { ...r, biomes };
    }),
  };
}
