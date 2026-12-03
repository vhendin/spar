// Generated from schemas/roadside.schema.json by scripts/gen-types.ts. Do not edit.

/**
 * How trees keep back from roads, tracks and paths. Lives in defs/roadside.json. Measured from the way's edge: no trees at all within its verge, only young ones out to `young` times as far.
 */
export interface Roadside {
  /**
   * Verge in metres by OpenStreetMap highway value, in three groups each with its own slider in the Forest panel. A *_link takes its road's verge.
   */
  verges: {
    roads: Verges;
    tracks: Verges;
    paths: Verges;
  };
  /**
   * Verge in metres of any other kind of way; it goes with the roads.
   */
  other: number;
  /**
   * How many verges out from the edge only young trees stand.
   */
  young: number;
  /**
   * Metres the young trees grow to at most.
   */
  youngHeight: number;
}
export interface Verges {
  [k: string]: number;
}
