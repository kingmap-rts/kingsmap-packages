/**
 * Terrain queries (KAN-169): points, not tiles. Where troops may stand is the walkable ground of the
 * map's mesh (navmesh.ts: NAV_R clear of the water, the mountains and the map's edge, measured from
 * the same smooth coast the map paints) and the planks of the standing bridges (bridges.ts).
 */
import { BODY } from '../config/buildings';
import { buildingAt, cleared, shutAt } from './footprints';
import { MAP_H, MAP_W, Terrain } from '../config/map';
import { ROAD_PACE } from '../config/network';
import { matchState, terrainMap } from '../state';
import { inBounds, sq, tileIndex } from '../util/geometry';
import { sampleField } from './field';
import {
  checkNav,
  NAV_R,
  navOf,
  sampleClear,
  type NavMesh,
  forestOf,
} from './navmesh';
import { forgetLanes, laneDir, onStrip } from '../systems/bridges';
import { forgetRoads } from '../systems/roads';
import { onRoad } from '../systems/ways';

// enum codes read once: `Terrain.X` / `Deposit.X` go through CommonJS re-export getters, which cost
// about a third of tick time when read per tile (KAN-88)
const PLAIN = Terrain.Plain;
const FOREST = Terrain.Forest;

/** the active match's mesh */
export const nav = (): NavMesh => navOf(terrainMap);

/**
 * a point counts as standing on the ground a little inside the mesh's own edge: the way between
 * the pieces turns at their corners (on that edge), and the smooth field between the lattice's
 * nodes may differ from the edge's straight bits by a hair
 */
const STAND = NAV_R - 0.05;

/** dry land tile: plain or forest (where things are built and troops are hired) */
export const dry = (x: number, y: number) =>
  inBounds(x, y) &&
  (terrainMap[tileIndex(x, y)] === PLAIN ||
    terrainMap[tileIndex(x, y)] === FOREST);

/** how far (x, y) is from the nearest water, mountain or the map's edge, tiles (below 0 inside) */
export const clearAt = (x: number, y: number) => sampleClear(nav(), x, y);

/** troops can stand at the point (x, y): on the walkable ground, or on a standing bridge's planks */
export const walkable = (x: number, y: number) =>
  x >= 0 &&
  y >= 0 &&
  x < MAP_W &&
  y < MAP_H &&
  // (a bridge's planks stay open where they start at a post: they are the way onto it)
  (onStrip(x, y) || (sampleClear(nav(), x, y) >= STAND && !shutAt(x, y, BODY)));

/**
 * May a walker step from (x0, y0) to (x, y): onto walkable ground, or, when a push left it inside a
 * building's footprint, outward (farther from that building's centre) over the ground, so it never
 * stays shut in there
 */
export function stepOk(x0: number, y0: number, x: number, y: number) {
  if (walkable(x, y)) return true;
  const b = buildingAt(x0, y0, BODY);
  if (!b) return false;
  if (sq(x - b.x) + sq(y - b.y) <= sq(x0 - b.x) + sq(y0 - b.y)) return false;
  if (x < 0 || y < 0 || x >= MAP_W || y >= MAP_H) return false;
  if (!onStrip(x, y) && sampleClear(nav(), x, y) < STAND) return false;
  const o = buildingAt(x, y, BODY);
  return !o || o === b || !shutAt(x, y, BODY);
}

/** on the ground off the bridges' planks over the water: the land itself, `r` clear of its edge */
export const onLand = (x: number, y: number, r = 0) =>
  x >= 0 &&
  y >= 0 &&
  x < MAP_W &&
  y < MAP_H &&
  sampleClear(nav(), x, y) >= STAND + r &&
  !buildingAt(x, y, BODY + r);

/** is (x, y) in the forest: its smooth field, less the clearings round the buildings (KAN-169) */
export const forestAt = (x: number, y: number) =>
  sampleField(forestOf(terrainMap), x, y) >= 0.5 && !cleared(x, y);

/** a share of a unit's speed at the point (x, y): faster on a road, slower in a forest */
export function paceAt(x: number, y: number) {
  if (onRoad(x, y)) return ROAD_PACE;
  return forestAt(x, y) ? 0.75 : 1;
}

/**
 * can troops walk straight from (x0, y0) to (x1, y1): every point on the way one they stand on (no
 * water without a bridge, no mountain between), `margin` more clear of the edge than a stand needs.
 * Blades never reach across such a gap. Walked by the distance to the edge (a point that far clear
 * has no edge nearer, so the line may skip that far), finely on a bridge's planks and near the edge.
 */
export function openLine(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  margin = 0,
) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.sqrt(dx * dx + dy * dy);
  const m = nav();
  const need = STAND + margin;
  let t = 0;
  for (;;) {
    const k = len > 0 ? t / len : 1;
    const x = x0 + dx * k;
    const y = y0 + dy * k;
    if (x < 0 || y < 0 || x >= MAP_W || y >= MAP_H) return false;
    const c = sampleClear(m, x, y);
    let step: number;
    if (c >= need) step = Math.max(LINE_STEP, c - need);
    else if (onStrip(x, y)) step = LINE_STEP;
    else return false;
    if (t >= len) return true;
    t = Math.min(len, t + step);
  }
}

/** the finest step openLine takes, tiles */
const LINE_STEP = 0.02;

/** the way away from the nearest water, mountain or map edge at (x, y): a unit vector, or null */
export function awayFromEdge(x: number, y: number): [number, number] | null {
  // out of a building's footprint (KAN-169)
  const b = buildingAt(x, y, BODY + 0.15);
  if (b) {
    const dx = x - b.x;
    const dy = y - b.y;
    const l = Math.sqrt(dx * dx + dy * dy);
    return l > 1e-9 ? [dx / l, dy / l] : [0, 1];
  }
  const m = nav();
  const h = 0.05;
  const gx = sampleClear(m, x + h, y) - sampleClear(m, x - h, y);
  const gy = sampleClear(m, x, y + h) - sampleClear(m, x, y - h);
  const l = Math.sqrt(gx * gx + gy * gy);
  return l > 1e-9 ? [gx / l, gy / l] : null;
}

/**
 * The line of the edge troops stand by at (x, y): along a bridge's planks on them, else along the
 * shore (across the slope of the clearance). A unit vector, or null in open ground. A step that
 * would leave the ground slides along it instead.
 */
export function alongEdge(x: number, y: number): [number, number] | null {
  // round a building's footprint (KAN-169)
  const b = buildingAt(x, y, BODY + 0.15);
  if (b) {
    const dx = x - b.x;
    const dy = y - b.y;
    const l = Math.sqrt(dx * dx + dy * dy) || 1;
    return [-dy / l, dx / l];
  }
  const lane = laneDir(x, y);
  if (lane) return lane;
  const m = nav();
  const h = 0.05;
  const gx = sampleClear(m, x + h, y) - sampleClear(m, x - h, y);
  const gy = sampleClear(m, x, y + h) - sampleClear(m, x, y - h);
  const l = Math.sqrt(gx * gx + gy * gy);
  return l > 1e-9 ? [-gy / l, gx / l] : null;
}

/**
 * The active match's terrain codes were painted over after it began (the scene sandbox, a test; a
 * real match never does): everything worked out from them (the mesh, the roads' routes and
 * bridges) is worked out again on the next look. Game calls it on every entry; code that changes
 * the terrain and then calls the systems itself calls it first.
 */
export function terrainChanged() {
  if (!checkNav(terrainMap)) return;
  forgetRoads(terrainMap);
  forgetLanes();
  matchState.mapRev++;
}
