/**
 * A* on the tile grid: a step costs the time it takes, so a forest is dearer and a road cheaper
 * (troops take a road when it goes their way). Scratch buffers are shared by all matches.
 */
import type { Tile } from '../world/types';
import { MAP_H, MAP_W, TILES, Terrain } from '../config/map';
import { ROAD_PACE } from '../config/network';
import { bridgeMap, roadDist, roadMap, roadSum, terrainMap } from '../state';
import { tileIndex } from '../util/geometry';
import { walkable } from '../world/terrain';
import { stepBans } from './bridges';

// enum codes read once: `Terrain.X` / `Deposit.X` go through CommonJS re-export getters, which cost
// about a third of tick time when read per tile (KAN-88)
const FOREST = Terrain.Forest;

export const gScore = new Float32Array(TILES);

export const cameFrom = new Int32Array(TILES);

export const seenIn = new Int32Array(TILES);

export const closedIn = new Int32Array(TILES);

export let searchNo = 0;

/** tiles A* expanded since the last reset (not simulation state: benchmarks read it) */
export const searchStats = { expanded: 0, settled: 0 };

/** tiles the last findPath expanded (a group order reads it to tell open ground from a detour) */
export let lastSearch = 0;

export const heapKeys: number[] = [];

export const heapVals: number[] = [];

/** push k with value v (sift up by moving the parents down into the hole: no swaps, no garbage) */
export function heapPush(k: number, v: number) {
  let i = heapKeys.length;
  heapKeys.push(k);
  heapVals.push(v);
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (heapVals[p] <= v) break;
    heapKeys[i] = heapKeys[p];
    heapVals[i] = heapVals[p];
    i = p;
  }
  heapKeys[i] = k;
  heapVals[i] = v;
}

/** pop the key of the smallest value (the last entry sifts down into the root's hole) */
export function heapPop() {
  const top = heapKeys[0];
  const lk = heapKeys.pop()!;
  const lv = heapVals.pop()!;
  const n = heapKeys.length;
  if (n) {
    let i = 0;
    for (;;) {
      const l = 2 * i + 1;
      if (l >= n) break;
      const r = l + 1;
      const m = r < n && heapVals[r] < heapVals[l] ? r : l;
      if (heapVals[m] >= lv) break;
      heapKeys[i] = heapKeys[m];
      heapVals[i] = heapVals[m];
      i = m;
    }
    heapKeys[i] = lk;
    heapVals[i] = lv;
  }
  return top;
}

export function nearestPass(x: number, y: number): Tile | null {
  x = Math.max(0, Math.min(MAP_W - 1, x | 0));
  y = Math.max(0, Math.min(MAP_H - 1, y | 0));
  if (walkable(x, y)) return [x, y];
  for (let r = 1; r < 8; r++) {
    let best: Tile | null = null;
    let bd = 1e9;
    for (let dy = -r; dy <= r; dy++)
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        if (walkable(x + dx, y + dy)) {
          const d = dx * dx + dy * dy;
          if (d < bd) {
            bd = d;
            best = [x + dx, y + dy];
          }
        }
      }
    if (best) return best;
  }
  return null;
}

export const NEIGHBOURS = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, 1.414],
  [1, -1, 1.414],
  [-1, 1, 1.414],
  [-1, -1, 1.414],
];

/**
 * the bit of each step of NEIGHBOURS in the bridges' bans (stepBans: no way on or off a bridge
 * across its side, KAN-154; a ban holds both ways, so a search back from a goal reads it too)
 */
const STEP_BITS = NEIGHBOURS.map(([dx, dy]) => 1 << ((dy + 1) * 3 + dx + 1));

const WATER = Terrain.Water;

/** the tile k lies over the water under a standing bridge */
const planks = (k: number) => bridgeMap[k] === 1 && terrainMap[k] === WATER;

/**
 * Does the diagonal step from the tile cur at (cx, cy) by (dx, dy), between two tiles off the
 * bridges' water, cut the corner of a tile over it? Walked straight, it would cross a bridge's side
 * for a moment (and be sent back along the planks to their end): a way past a bridge's end goes
 * round that corner over the land (KAN-166).
 */
function cutsPlanks(
  cur: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
) {
  const ni = cur + dy * MAP_W + dx;
  if (planks(cur) || planks(ni)) return false;
  return planks(cy * MAP_W + cx + dx) || planks((cy + dy) * MAP_W + cx);
}

/** a step onto a road tile costs this share of a step over open ground */
const ROAD_COST = 1 / ROAD_PACE;

/** road tiles in the box x0..x1 × y0..y1 (inclusive, clipped to the map), from roadSum */
function roadsIn(x0: number, y0: number, x1: number, y1: number) {
  x0 = Math.max(0, x0);
  y0 = Math.max(0, y0);
  x1 = Math.min(MAP_W - 1, x1) + 1;
  y1 = Math.min(MAP_H - 1, y1) + 1;
  if (x0 >= x1 || y0 >= y1) return 0;
  const W = MAP_W + 1;
  return (
    roadSum[y1 * W + x1] -
    roadSum[y0 * W + x1] -
    roadSum[y1 * W + x0] +
    roadSum[y0 * W + x0]
  );
}

/**
 * A lower bound of the cost from a tile to the goal `oct` away (octile) with roads about: a way off
 * the roads costs at least oct; a way by road walks at least `from` - 1.414 off-road to its first road
 * tile (the step onto it is a road step) and `to` from its last one to the goal, at full cost, and
 * the rest at ROAD_COST at best. Far from every road it is the plain estimate, near one it shrinks.
 */
function roadEstimate(oct: number, from: number, to: number) {
  const off = Math.max(0, from - 1.414) + to;
  return Math.min(oct, oct * ROAD_COST + off * (1 - ROAD_COST));
}

/**
 * A group's guide (KAN-136): the cost of the cheapest walk from a tile to the group's target, for
 * every tile settled by one search back from the target (Dijkstra over the same step costs as A*).
 * It serves a group order twice. Its places in the ranks are taken only where the target is
 * reached by a short walk (not on the far bank of a river beside it), and every unit's A* to its
 * place uses it as an estimate: from a tile x to a place p, the walk is at least
 * field(x) - field(p) (else going on from p to the target would beat field(x)). That estimate never
 * overshoots and is as tight as the walk itself when p lies near the target, so A* walks straight
 * down the way round a lake instead of searching the whole shore first; the path it finds costs the
 * same as without it.
 */
export const fieldD = new Float32Array(TILES);
/** a tile's fieldD is final in the field with this number */
export const fieldIn = new Int32Array(TILES);
const fieldSeen = new Int32Array(TILES);
const fieldNeed = new Int32Array(TILES);
let fieldNo = 0;

/**
 * Searches back from (tx, ty) (a walkable tile) until every tile of `need` is settled (or found
 * out of reach), then `slack` further, and at least out to `floor` from the target. With a `box`
 * (x0, y0, x1, y1, inclusive) it never leaves that box. Returns the field's number (for fieldIn and
 * findPath's `guide`).
 */
export function guideField(
  tx: number,
  ty: number,
  need: readonly number[],
  slack: number,
  floor: number,
  box?: readonly [number, number, number, number],
): number {
  fieldNo++;
  const no = fieldNo;
  const ban = stepBans();
  let left = 0;
  for (const k of need)
    if (fieldNeed[k] !== no) {
      fieldNeed[k] = no;
      left++;
    }
  let limit = left ? Infinity : floor;
  const t = tileIndex(tx, ty);
  heapKeys.length = 0;
  heapVals.length = 0;
  fieldD[t] = 0;
  fieldSeen[t] = no;
  heapPush(t, 0);
  while (heapKeys.length) {
    const cur = heapPop();
    if (fieldIn[cur] === no) continue;
    const d = fieldD[cur];
    if (d > limit) break;
    fieldIn[cur] = no;
    searchStats.settled++;
    if (fieldNeed[cur] === no && --left === 0)
      limit = Math.max(d + slack, floor);
    const cx = cur % MAP_W;
    const cy = (cur / MAP_W) | 0;
    // a unit steps from the neighbour onto cur: the step costs what entering cur costs
    const enter =
      roadMap[cur] === 1 ? ROAD_COST : terrainMap[cur] === FOREST ? 1.3 : 1;
    const banned = ban[cur];
    for (let q = 0; q < 8; q++) {
      const [dx, dy, c] = NEIGHBOURS[q];
      if (banned & STEP_BITS[q]) continue;
      const nx = cx + dx;
      const ny = cy + dy;
      if (box && (nx < box[0] || ny < box[1] || nx > box[2] || ny > box[3]))
        continue;
      if (!walkable(nx, ny)) continue;
      if (dx && dy && (!walkable(cx + dx, cy) || !walkable(cx, cy + dy)))
        continue;
      if (dx && dy && cutsPlanks(cur, cx, cy, dx, dy)) continue;
      const ni = tileIndex(nx, ny);
      if (fieldIn[ni] === no) continue;
      const nd = d + c * enter;
      if (fieldSeen[ni] !== no || nd < fieldD[ni]) {
        fieldSeen[ni] = no;
        fieldD[ni] = nd;
        heapPush(ni, nd);
      }
    }
  }
  heapKeys.length = 0;
  heapVals.length = 0;
  return no;
}

/** the walk from tile k to the field's target, or -1 where the field did not settle it */
export const fieldAt = (no: number, k: number) =>
  fieldIn[k] === no ? fieldD[k] : -1;

export function findPath(
  sx: number,
  sy: number,
  tx: number,
  ty: number,
  guide = 0,
): Tile[] | null {
  lastSearch = 0;
  const s = nearestPass(sx, sy);
  const t = nearestPass(tx, ty);
  if (!s || !t) return null;
  [sx, sy] = s;
  [tx, ty] = t;
  const si = tileIndex(sx, sy);
  const ti = tileIndex(tx, ty);
  if (si === ti) return [[tx, ty]];
  const ban = stepBans();
  // The straight way is the goal's distance only where every step costs at least 1; with a road
  // near (in the box of start and goal, widened by a share of the trip: a road farther off is never
  // worth the walk to it) a step may cost ROAD_COST, so the estimate shrinks to stay below the cost
  // and the search still finds the bend off to the road. Without one the search is exactly the
  // quick one over open ground.
  const ox = Math.abs(sx - tx);
  const oy = Math.abs(sy - ty);
  const m = 2 + ((Math.max(ox, oy) * 0.15) | 0);
  const roads =
    roadsIn(
      Math.min(sx, tx) - m,
      Math.min(sy, ty) - m,
      Math.max(sx, tx) + m,
      Math.max(sy, ty) + m,
    ) > 0;
  // the goal's own walk from the nearest road: no way by road avoids it
  const toRoad = roadDist[ti];
  // a group's field settled the goal: field(x) - field(goal) is a second estimate (see fieldD)
  const base = guide && fieldIn[ti] === guide ? fieldD[ti] : -1;
  searchNo++;
  heapKeys.length = 0;
  heapVals.length = 0;
  gScore[si] = 0;
  seenIn[si] = searchNo;
  cameFrom[si] = -1;
  heapPush(si, 0);
  // every pop expands a tile once or drops a stale entry, and a tile pushes at most 8:
  // the search always finishes, the cap only guards against a broken heap
  let it = 0;
  let found = false;
  // the explored tile nearest to the goal: an unreachable goal still gets a path to its edge
  let best = si;
  let bestH = 1e9;
  while (heapKeys.length && it++ < TILES * 8) {
    const cur = heapPop();
    if (cur === ti) {
      found = true;
      break;
    }
    if (closedIn[cur] === searchNo) continue;
    closedIn[cur] = searchNo;
    searchStats.expanded++;
    const cx = cur % MAP_W;
    const cy = (cur / MAP_W) | 0;
    const hx = Math.abs(cx - tx);
    const hy = Math.abs(cy - ty);
    const h = Math.max(hx, hy) + 0.414 * Math.min(hx, hy);
    if (h < bestH) {
      bestH = h;
      best = cur;
    }
    const banned = ban[cur];
    for (let q = 0; q < 8; q++) {
      const [dx, dy, c] = NEIGHBOURS[q];
      if (banned & STEP_BITS[q]) continue;
      const nx = cx + dx;
      const ny = cy + dy;
      if (!walkable(nx, ny)) continue;
      if (dx && dy && (!walkable(cx + dx, cy) || !walkable(cx, cy + dy)))
        continue;
      if (dx && dy && cutsPlanks(cur, cx, cy, dx, dy)) continue;
      const ni = tileIndex(nx, ny);
      if (closedIn[ni] === searchNo) continue;
      const ng =
        gScore[cur] +
        c *
          (roadMap[ni] === 1 ? ROAD_COST : terrainMap[ni] === FOREST ? 1.3 : 1);
      if (seenIn[ni] !== searchNo || ng < gScore[ni]) {
        seenIn[ni] = searchNo;
        gScore[ni] = ng;
        cameFrom[ni] = cur;
        const ax = Math.abs(nx - tx);
        const ay = Math.abs(ny - ty);
        let est = roads
          ? roadEstimate(
              Math.max(ax, ay) + 0.414 * Math.min(ax, ay),
              roadDist[ni],
              toRoad,
            )
          : Math.max(ax, ay) + 0.414 * Math.min(ax, ay);
        if (base >= 0 && fieldIn[ni] === guide)
          est = Math.max(est, fieldD[ni] - base);
        heapPush(ni, ng + est);
      }
    }
  }
  lastSearch = it;
  const end = found ? ti : best;
  if (end === si) return null;
  const out: Tile[] = [];
  let c = end;
  while (c !== si && c !== -1) {
    out.push([c % MAP_W, (c / MAP_W) | 0]);
    c = cameFrom[c];
  }
  out.reverse();
  return out;
}

/**
 * Is there a walk from tile (sx, sy) to tile (tx, ty) no longer than `cap` tiles (over the land and
 * the standing bridges)? A* that drops every step whose cheapest finish lies past the cap, so a
 * river with no bridge near costs only the few tiles round the start. Step costs are plain lengths
 * (a road or a forest does not change how far it is).
 */
export function walkWithin(
  sx: number,
  sy: number,
  tx: number,
  ty: number,
  cap: number,
): boolean {
  const s = nearestPass(sx, sy);
  const t = nearestPass(tx, ty);
  if (!s || !t) return false;
  [sx, sy] = s;
  [tx, ty] = t;
  const si = tileIndex(sx, sy);
  const ti = tileIndex(tx, ty);
  if (si === ti) return true;
  const ban = stepBans();
  searchNo++;
  heapKeys.length = 0;
  heapVals.length = 0;
  gScore[si] = 0;
  seenIn[si] = searchNo;
  heapPush(si, 0);
  let found = false;
  while (heapKeys.length) {
    const cur = heapPop();
    if (cur === ti) {
      found = true;
      break;
    }
    if (closedIn[cur] === searchNo) continue;
    closedIn[cur] = searchNo;
    searchStats.expanded++;
    const cx = cur % MAP_W;
    const cy = (cur / MAP_W) | 0;
    const banned = ban[cur];
    for (let q = 0; q < 8; q++) {
      const [dx, dy, c] = NEIGHBOURS[q];
      if (banned & STEP_BITS[q]) continue;
      const nx = cx + dx;
      const ny = cy + dy;
      if (!walkable(nx, ny)) continue;
      if (dx && dy && (!walkable(cx + dx, cy) || !walkable(cx, cy + dy)))
        continue;
      if (dx && dy && cutsPlanks(cur, cx, cy, dx, dy)) continue;
      const ni = tileIndex(nx, ny);
      if (closedIn[ni] === searchNo) continue;
      const ng = gScore[cur] + c;
      const ax = Math.abs(nx - tx);
      const ay = Math.abs(ny - ty);
      const f = ng + Math.max(ax, ay) + 0.414 * Math.min(ax, ay);
      if (f > cap) continue;
      if (seenIn[ni] !== searchNo || ng < gScore[ni]) {
        seenIn[ni] = searchNo;
        gScore[ni] = ng;
        heapPush(ni, f);
      }
    }
  }
  heapKeys.length = 0;
  heapVals.length = 0;
  return found;
}
