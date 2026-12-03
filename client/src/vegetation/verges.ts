// Roads run between cleared verges (defs/roadside.json): no trees right beside a way, only
// young ones a little further out, wider along the bigger roads. Worked out where each tree
// is placed, from the roads in vectors.json, so the Forest panel can widen and narrow them.

import type { Roadside } from '@spar/shared';

/** Side of the grid squares the road pieces are sorted into. */
const CELL = 32;

/** The ways as placement needs them: what kind, how wide, and where (local metres). */
export interface VergeRoad {
  kind: string;
  width: number;
  points: number[][];
}

export interface VergeIndex {
  /** Per piece of way: from x, z, to x, z, half the width, verge. */
  pieces: Float64Array;
  /** Pieces near each grid square, by row * cols + column. */
  cells: Map<number, number[]>;
  cols: number;
  young: number;
  youngHeight: number;
}

/** Metres of verge for a kind of way. */
export function vergeOf(roadside: Roadside, kind: string): number {
  const base = kind.endsWith('_link') ? kind.slice(0, -5) : kind;
  for (const group of Object.values(roadside.verges)) {
    const v = group[base];
    if (v !== undefined) return v;
  }
  return roadside.other;
}

export function vergeIndex(roads: VergeRoad[], roadside: Roadside, size: number): VergeIndex {
  const cols = Math.ceil(size / CELL);
  const count = roads.reduce((n, r) => n + Math.max(0, r.points.length - 1), 0);
  const pieces = new Float64Array(count * 6);
  const cells = new Map<number, number[]>();
  let n = 0;
  for (const road of roads) {
    const half = road.width / 2;
    const verge = vergeOf(roadside, road.kind);
    if (verge <= 0) continue;
    const reach = half + verge * roadside.young;
    for (let k = 0; k + 1 < road.points.length; k++) {
      const [ax, az] = road.points[k]!;
      const [bx, bz] = road.points[k + 1]!;
      pieces.set([ax!, az!, bx!, bz!, half, verge], n * 6);
      const i0 = Math.max(0, Math.floor((Math.min(ax!, bx!) - reach) / CELL));
      const i1 = Math.min(cols - 1, Math.floor((Math.max(ax!, bx!) + reach) / CELL));
      const j0 = Math.max(0, Math.floor((Math.min(az!, bz!) - reach) / CELL));
      const j1 = Math.min(cols - 1, Math.floor((Math.max(az!, bz!) + reach) / CELL));
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const key = j * cols + i;
          const list = cells.get(key);
          if (list) list.push(n);
          else cells.set(key, [n]);
        }
      }
      n++;
    }
  }
  return { pieces: pieces.subarray(0, n * 6), cells, cols, young: roadside.young, youngHeight: roadside.youngHeight };
}

/** 2 inside a verge (no trees), 1 in the young trees beyond it, 0 clear of every way. */
export function vergeAt(ix: VergeIndex, x: number, z: number): 0 | 1 | 2 {
  const list = ix.cells.get(Math.floor(z / CELL) * ix.cols + Math.floor(x / CELL));
  if (!list) return 0;
  let worst: 0 | 1 | 2 = 0;
  const p = ix.pieces;
  for (const n of list) {
    const o = n * 6;
    const ax = p[o]!, az = p[o + 1]!, dx = p[o + 2]! - ax, dz = p[o + 3]! - az;
    const len2 = dx * dx + dz * dz;
    let t = len2 > 0 ? ((x - ax) * dx + (z - az) * dz) / len2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const ex = ax + t * dx - x, ez = az + t * dz - z;
    // Metres from the way's edge.
    const edge = Math.sqrt(ex * ex + ez * ez) - p[o + 4]!;
    const verge = p[o + 5]!;
    if (edge < verge) return 2;
    if (edge < verge * ix.young) worst = 1;
  }
  return worst;
}
