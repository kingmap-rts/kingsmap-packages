/** Buildings, post specialisations and production sites. */
import type {
  BuildingSpec,
  BuildingType,
  SiteSpec,
  SiteType,
  SpecSpec,
  SpecType,
} from '@kingmap-rts/kingsmap-types';

export const BUILDINGS: Record<BuildingType, BuildingSpec> = {
  hq: { hp: 900, icon: '★' },
  depot: { hp: 320, wood: 60, steel: 10, icon: '▣' },
};

export const POST_SPECS: Record<SpecType, SpecSpec> = {
  forge: { icon: '⚒', wood: 60, steel: 10 },
  barracks: {
    icon: '⚔',
    wood: 60,
    steel: 20,
  },
  fort: {
    icon: '⛨',
    wood: 50,
    steel: 25,
  },
};

/** the most archers a fort or the castle holds: the first comes with it, the others are bought (KAN-30) */
export const ARCHERS_MAX = 3;

/**
 * what the 2nd and the 3rd archer cost, on a fort and on the castle: mostly steel (the arms), a
 * little wood (the walls); about the price of 5 and 7 foot soldiers' steel
 */
export const ARCHER_COST: Record<
  'fort' | 'hq',
  readonly { wood: number; steel: number }[]
> = {
  fort: [
    { wood: 20, steel: 40 },
    { wood: 30, steel: 60 },
  ],
  hq: [
    { wood: 30, steel: 60 },
    { wood: 45, steel: 90 },
  ],
};

/** the walls an added archer brings (hit points; the walls perk adds its share) */
export const ARCHER_HP = { fort: 150, hq: 200 };

/** one archer's arrow: damage, and a volley every second (a free archer looks again in 0.3 s) */
export const ARROW_DMG = { fort: 7, hq: 8 };

/** how far the archers of a fort or the castle shoot, tiles */
export const ARROW_RANGE = 3.6;

export const SITE_TYPES: Record<SiteType, SiteSpec> = {
  mine: { icon: '⛏', res: 'ore', y: 0.5 },
  farm: { icon: '🌾', res: 'food', y: 0.45 },
  vein: { icon: '💎', res: 'crystal', y: 1 / 60 },
  mill: { icon: '🪓', res: 'wood', y: 0.3 },
};

export const SITE_WORKERS = 4;

/** builders mend a building of their realm they stand by (tiles from its centre) */
export const REPAIR_R = 2.2;
/** health a second one builder gives back, and how many builders work on one building at once */
export const BUILDER_REPAIR = 6;
export const REPAIR_CREW_MAX = 3;
/** repair crews (perk): a building left alone this long (s) mends itself this fast (health a second) */
export const REPAIR_CALM = 8;
export const REPAIR_SELF = 2;

/**
 * Every building's footprint (KAN-169): a circle round its centre, as wide as its picture stands on
 * the ground, tiles. Troops walk round it, nothing is built into it, and the trees within it and
 * CLEARING beyond are cut when it is built (the post's grows with its specialisation).
 */
export const FOOTPRINT: Record<'hq' | 'depot' | SpecType, number> = {
  hq: 1.1,
  depot: 0.7,
  forge: 0.8,
  barracks: 0.8,
  fort: 0.95,
};

/** the trees and rocks are cleared this far beyond a building's footprint, tiles */
export const CLEARING = 0.9;

/**
 * a new post's centre keeps this far from the water, the mountains and the map's edge, tiles: it
 * stands right by a shore or a range, only not on them (its footprint may reach over the edge; the
 * whole footprint, FOOTPRINT.depot, shut out the land beside them, KAN-216); the tile under its
 * centre must be dry land as well (KAN-213: the smooth coast may run past a tile coded water)
 */
export const POST_CLEAR = 0.4;

/** two buildings' footprints keep at least this far apart, tiles (troops pass between) */
export const BUILD_GAP = 0.6;

/** a production site keeps this much room round its centre clear of buildings, tiles */
export const SITE_ROOM = 0.6;

/** a unit's body round its point: how near a building's footprint it may stand, tiles */
export const BODY = 0.25;
