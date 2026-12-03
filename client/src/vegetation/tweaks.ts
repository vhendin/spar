// Turning the forest up and down while looking at it (the Forest panel: F3, then Y). Each
// layer (trees, rocks, …) and each species gets a multiplier on its chance to stand in a
// cell, and each group of ways (roads, tracks, paths) on its verge; 1 is what defs/ says.
// Kept in this browser only, until saved into defs/.

import type { Roadside, VegetationRules } from '@spar/shared';

export interface ForestTweaks {
  /** Multiplier on every chance in a layer, by layer name. */
  layers: Record<string, number>;
  /** Multiplier on every chance of a species, by species name. */
  species: Record<string, number>;
  /** Multiplier on the verges of a group of ways (roads, tracks, paths) in defs/roadside.json. */
  verges: Record<string, number>;
}

const KEY = 'spar.forest';
/** The most a multiplier goes to: on chances, and on verges. */
export const MOST = 4;
export const MOST_VERGE = 10;

export const noTweaks = (): ForestTweaks => ({ layers: {}, species: {}, verges: {} });

const clean = (v: unknown): Record<string, number> => {
  const out: Record<string, number> = {};
  if (v && typeof v === 'object') {
    for (const [k, n] of Object.entries(v)) if (typeof n === 'number' && Number.isFinite(n) && n >= 0 && n !== 1) out[k] = Math.min(MOST_VERGE, n);
  }
  return out;
};

export function loadTweaks(store: Pick<Storage, 'getItem'> | null = globalThis.localStorage ?? null): ForestTweaks {
  try {
    const raw = JSON.parse(store?.getItem(KEY) ?? 'null') as Partial<ForestTweaks> | null;
    return { layers: clean(raw?.layers), species: clean(raw?.species), verges: clean(raw?.verges) };
  } catch {
    return noTweaks();
  }
}

export function storeTweaks(t: ForestTweaks, store: Pick<Storage, 'setItem' | 'removeItem'> | null = globalThis.localStorage ?? null): void {
  try {
    if (isTuned(t)) store?.setItem(KEY, JSON.stringify({ layers: clean(t.layers), species: clean(t.species), verges: clean(t.verges) }));
    else store?.removeItem(KEY);
  } catch {
    // Storage refused: the tweaks last until the page loads again.
  }
}

/** Whether anything differs from defs/. */
export function isTuned(t: ForestTweaks): boolean {
  return [t.layers, t.species, t.verges].some((m) => Object.keys(clean(m)).length > 0);
}

/** defs/roadside.json with each group's verges multiplied; other ways go with the roads. */
export function tuneRoadside(roadside: Roadside, t: ForestTweaks, round = false): Roadside {
  const r = (v: number): number => (round ? Number(v.toPrecision(3)) : v);
  const scaled = (group: Record<string, number>, k: number): Record<string, number> =>
    Object.fromEntries(Object.entries(group).map(([kind, v]) => [kind, r(v * k)]));
  const k = (name: string): number => t.verges[name] ?? 1;
  return {
    ...roadside,
    verges: { roads: scaled(roadside.verges.roads, k('roads')), tracks: scaled(roadside.verges.tracks, k('tracks')), paths: scaled(roadside.verges.paths, k('paths')) },
    other: r(roadside.other * k('roads')),
  };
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
