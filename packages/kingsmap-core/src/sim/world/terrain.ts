/** Terrain queries. */
import { Terrain } from '../config/map';
import { ROAD_PACE } from '../config/network';
import { bridgeMap, roadMap, terrainMap } from '../state';
import { tileIndex, inBounds } from '../util/geometry';

// enum codes read once: `Terrain.X` / `Deposit.X` go through CommonJS re-export getters, which cost
// about a third of tick time when read per tile (KAN-88)
const PLAIN = Terrain.Plain;
const FOREST = Terrain.Forest;

/** dry land: plain or forest (where things are built and troops are hired) */
export const dry = (x: number, y: number) =>
  inBounds(x, y) &&
  (terrainMap[tileIndex(x, y)] === PLAIN ||
    terrainMap[tileIndex(x, y)] === FOREST);

/** troops can stand here: dry land, or water under a standing bridge */
export const walkable = (x: number, y: number) =>
  inBounds(x, y) &&
  (terrainMap[tileIndex(x, y)] === PLAIN ||
    terrainMap[tileIndex(x, y)] === FOREST ||
    bridgeMap[tileIndex(x, y)] === 1);

/** a unit's pace on the tile k, a share of its speed: faster on a road, slower in a forest */
export const paceAt = (k: number) =>
  roadMap[k] === 1 ? ROAD_PACE : terrainMap[k] === FOREST ? 0.75 : 1;

/**
 * can troops walk straight from (x0, y0) to (x1, y1): every tile on the way one they stand on (no
 * water without a bridge, no mountain between). Blades never reach across such a gap.
 */
export function openLine(x0: number, y0: number, x1: number, y1: number) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const n = Math.ceil(Math.sqrt(dx * dx + dy * dy) / 0.3);
  for (let i = 1; i <= n; i++) {
    const k = i / n;
    if (!walkable((x0 + dx * k) | 0, (y0 + dy * k) | 0)) return false;
  }
  return true;
}
