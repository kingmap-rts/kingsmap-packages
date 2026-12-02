/**
 * Types of the simulated world. The shared ones live in @kingmap-rts/kingsmap-types and are
 * re-exported here for the simulation's own imports; Match and NewGameOptions are internal.
 */
import type { MapKind, Site, Tile, World } from '@kingmap-rts/kingsmap-types';

export type * from '@kingmap-rts/kingsmap-types';

export interface NewGameOptions {
  seed?: number;
  /** seat -> display name for human players; every other seat is a bot */
  humans?: Record<number, string>;
  /** the shape of the land (default: continent) */
  map?: MapKind;
}

/** Everything that belongs to one match: its world, map layers and random state. */
export interface Match {
  seed: number;
  /** state of the seeded random stream */
  rng: number;
  /** passable tiles on the map (for land shares) */
  landTiles: number;
  world: World;
  /** terrain code of every tile */
  terrain: Uint8Array;
  /** deposit code of every tile */
  deposits: Uint8Array;
  sites: Site[];
  /** site index on every tile (-1 = none) */
  siteAt: Int16Array;
  crystalFields: Tile[];
  /** 1 on the water tiles a standing bridge covers (troops walk them), from the road network */
  bridges: Uint8Array;
  /** 1 on every tile under a standing road, its bridges included (troops walk faster there) */
  roads: Uint8Array;
  /** sums of `roads` over every box from the map's corner, (MAP_W + 1) × (MAP_H + 1) */
  roadSum: Int32Array;
  /** every tile's distance to the nearest road tile, tiles (octile, past any obstacle; 1e9 with no road) */
  roadDist: Float32Array;
  /** the keys of the standing roads as last taken in (roadways.ts: a change rebuilds the roads'
   * layer of the way-finding) */
  roadKeys: string[];
  /** counts the changes to `bridges` and `roads` (where troops walk and how fast): what was worked
   * out from them before a change is stale after it (the marches' look-ahead, KAN-136) */
  mapRev: number;
}
