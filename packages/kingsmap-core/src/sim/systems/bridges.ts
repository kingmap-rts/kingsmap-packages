/**
 * Bridges: where a road between two posts crosses water the map draws a bridge, and troops walk
 * it like the land. Whose road it is does not matter: a bridge is a bridge, a foe can cross it too
 * (and attack over it). It stands while its road does and is not burning; a road only blocked (by
 * troops on it, or by a hostile kingdom's land) keeps its bridge, so troops fighting on a bridge
 * never drop into the water because they outnumber the other side.
 */
import type { Link, Match, Tile, Unit } from '../world/types';
import { MAP_H, MAP_W, TILES, Terrain } from '../config/map';
import { G, bridgeMap, matchState, terrainMap } from '../state';
import { findPath } from './pathfinding';
import { bridgeLanes, bridgeTiles } from './roads';
import { hostile } from './diplomacy';
import { walkable } from '../world/terrain';
import { sq } from '../util/geometry';
import { unitMoved } from '../world/unitGrid';

// enum codes read once: `Terrain.X` / `Deposit.X` go through CommonJS re-export getters, which cost
// about a third of tick time when read per tile (KAN-88)
const WATER = Terrain.Water;

/** does the bridge of this road stand? (while the road is there and not burning) */
export const bridgeStands = (l: Link) => (G.sab.get(l.key) || 0) <= G.t;

/** scratch: the bridges as they stand now */
const next = new Uint8Array(TILES);

/** a path walked from (x, y) this many times longer than the straight way is a detour */
const DETOUR = 1.25;

/** length of a tile path walked from the tile (x, y), tiles */
function tilesLen(x: number, y: number, p: Tile[]) {
  let l = 0;
  for (const [px, py] of p) {
    l += px !== x && py !== y ? 1.414 : 1;
    x = px;
    y = py;
  }
  return l;
}

/** the straight way between two tiles, the way A* counts it */
function octile(ax: number, ay: number, bx: number, by: number) {
  const dx = Math.abs(ax - bx);
  const dy = Math.abs(ay - by);
  return Math.max(dx, dy) + 0.414 * Math.min(dx, dy);
}

/**
 * Lays the bridges of the standing roads onto the map (after the road network is recomputed).
 * When one falls, everyone whose way crosses it finds another; when one is built, everyone who
 * could not reach their goal or walks a long way round looks again (it may be shorter now).
 */
export function updateBridges() {
  next.fill(0);
  for (const l of G.links) {
    if (!bridgeStands(l)) continue;
    const ts = bridgeTiles(terrainMap, l.a.x, l.a.y, l.b.x, l.b.y);
    for (let i = 0; i < ts.length; i++) next[ts[i]] = 1;
  }
  let built = false;
  let fell = false;
  for (let k = 0; k < TILES; k++)
    if (next[k] !== bridgeMap[k]) {
      if (next[k]) built = true;
      else fell = true;
    }
  if (!built && !fell) {
    indexLanes();
    return;
  }
  bridgeMap.set(next);
  matchState.mapRev++;
  indexLanes();
  for (const u of G.units) {
    if (u.dead || !u.path || !u.path.length) continue;
    const end = u.path[u.path.length - 1];
    // a chase heads for the foe (the path's end), a march for its destination
    const [gx, gy] = !u.tgt && u.dest ? u.dest : end;
    let again = false;
    if (fell)
      for (const [x, y] of u.path)
        if (!walkable(x, y)) {
          again = true;
          break;
        }
    if (!again && built) {
      const ux = u.x | 0;
      const uy = u.y | 0;
      again =
        end[0] !== gx ||
        end[1] !== gy ||
        tilesLen(ux, uy, u.path) > octile(ux, uy, gx, gy) * DETOUR + 2;
    }
    if (again) u.path = findPath(u.x | 0, u.y | 0, gx, gy);
  }
}

/*
 * Lanes: a bridge is narrower than a tile (and than a squad), so troops on it walk its middle line
 * in single file: a waypoint on or by a bridge is moved onto that line, and whoever stands over the
 * water is kept on it (pushed by a mate or a foe, cut across a corner). The map draws a squad on a
 * bridge as a file along it, so no soldier is drawn over the water.
 */

/** a unit over the water stays this close to its bridge's middle line, tiles */
const LANE = 0.04;

/** a waypoint this close to a bridge's middle line (on the land at its ends) is moved onto it */
const CATCH = 0.9;

export interface Lanes {
  /** x0, y0, x1, y1 of every lane of the standing bridges, tiles */
  ends: number[];
  /** tile → the lanes (index into ends / 4) that pass within reach of it */
  at: Map<number, number[]>;
  /**
   * where the water under every lane begins and ends: w0, w1 along it from (x0, y0), tiles (the
   * planks between them have no land beside them to step on from: only the ends do)
   */
  wet: number[];
  /** tile → the steps out of it that cross a bridge's side (bits of stepBit), see indexBans */
  ban: Uint16Array;
}
const lanesOf = new WeakMap<Match, Lanes>();

/** the lanes indexed for a match, to save with it (Game.snapshot, KAN-106) */
export const lanesState = (m: Match): Lanes | undefined => lanesOf.get(m);

/** gives a restored match the lanes saved with it (Game.restore) */
export function putLanes(m: Match, l: Lanes): void {
  lanesOf.set(m, l);
}

/**
 * The lanes of the bridges as they stand (on the map now): rebuilt after every recompute of the
 * network, and on the first look after a match is restored, from the same links and bridge tiles,
 * so every client finds the same lanes.
 */
function indexLanes(): Lanes {
  const ends: number[] = [];
  const at = new Map<number, number[]>();
  for (const l of G.links) {
    const ts = bridgeTiles(terrainMap, l.a.x, l.a.y, l.b.x, l.b.y);
    let on = false;
    for (let i = 0; i < ts.length && !on; i++) on = bridgeMap[ts[i]] === 1;
    if (!on) continue;
    const ls = bridgeLanes(terrainMap, l.a.x, l.a.y, l.b.x, l.b.y);
    for (let i = 0; i < ls.length; i += 4) {
      const id = ends.length / 4;
      const [x0, y0, x1, y1] = [ls[i], ls[i + 1], ls[i + 2], ls[i + 3]];
      ends.push(x0, y0, x1, y1);
      const len = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
      const n = Math.max(1, Math.ceil(len / 0.25));
      for (let j = 0; j <= n; j++) {
        const x = x0 + ((x1 - x0) * j) / n;
        const y = y0 + ((y1 - y0) * j) / n;
        for (let oy = -1; oy <= 1; oy++)
          for (let ox = -1; ox <= 1; ox++) {
            const tx = (x + ox) | 0;
            const ty = (y + oy) | 0;
            if (tx < 0 || ty < 0 || tx >= MAP_W || ty >= MAP_H) continue;
            const k = ty * MAP_W + tx;
            const a = at.get(k);
            if (!a) at.set(k, [id]);
            else if (a[a.length - 1] !== id) a.push(id);
          }
      }
    }
  }
  const wet: number[] = [];
  for (let id = 0; id < ends.length / 4; id++) {
    const [x0, y0, x1, y1] = ends.slice(id * 4, id * 4 + 4);
    const len = Math.sqrt(sq(x1 - x0) + sq(y1 - y0));
    const n = Math.max(1, Math.ceil(len / 0.05));
    let w0 = len;
    let w1 = 0;
    for (let j = 0; j <= n; j++) {
      const x = x0 + ((x1 - x0) * j) / n;
      const y = y0 + ((y1 - y0) * j) / n;
      if (x < 0 || y < 0 || x >= MAP_W || y >= MAP_H) continue;
      if (terrainMap[(y | 0) * MAP_W + (x | 0)] !== WATER) continue;
      const t = (len * j) / n;
      if (t < w0) w0 = t;
      if (t > w1) w1 = t;
    }
    wet.push(w0, w1);
  }
  const lanes: Lanes = { ends, at, wet, ban: new Uint16Array(TILES) };
  indexBans(lanes);
  lanesOf.set(matchState, lanes);
  return lanes;
}

/*
 * A bridge is walked on and off at its two ends only (KAN-154): its long sides stand over the
 * water, however near the shore runs beside them. Every step between a tile over a bridge's water
 * and a neighbouring tile is checked once, when the lanes are indexed; a step that would cross the
 * side of the planks is banned both ways. A*, every unit and soldier on the move and every push
 * read the bans (stepOk), so nobody ever climbs on or off a bridge sideways.
 */

/** the bit of the step (dx, dy) (each -1, 0 or 1) in Lanes.ban */
export const stepBit = (dx: number, dy: number) => 1 << ((dy + 1) * 3 + dx + 1);

/** a tile over the water belongs to a lane this close to its centre, tiles */
const OWN = 1.1;

/**
 * half the width of a bridge's planks as a step reads them: a step between the water and the land
 * goes along the bridge when the border it crosses comes this close to the middle line, tiles
 */
const STRIP = 0.3;

/**
 * a step onto the land crosses the planks' end when that border lies this near (along the lane)
 * to where the water under them begins or ends, tiles
 */
const END_T = 0.6;

/** the length of the lane id, tiles */
const laneLen = (L: Lanes, id: number) =>
  Math.sqrt(
    sq(L.ends[id * 4 + 2] - L.ends[id * 4]) +
      sq(L.ends[id * 4 + 3] - L.ends[id * 4 + 1]),
  );

/** where the point (x, y) lies against the lane id: along it from (x0, y0) and off its line, tiles */
function laneAt(L: Lanes, id: number, x: number, y: number) {
  const x0 = L.ends[id * 4];
  const y0 = L.ends[id * 4 + 1];
  const dx = L.ends[id * 4 + 2] - x0;
  const dy = L.ends[id * 4 + 3] - y0;
  const len = Math.sqrt(dx * dx + dy * dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const t = (x - x0) * ux + (y - y0) * uy;
  const off = Math.abs((x - x0) * uy - (y - y0) * ux);
  return { t, off, ux, uy };
}

/**
 * Where the border between the tiles w and n = w + (dx, dy) comes nearest to the middle line of
 * the lane id: how far off it (d) and where along the lane (t), tiles. The border is the edge the
 * two tiles share, or the corner of a diagonal step; it is sampled, a few points are plenty.
 */
function border(L: Lanes, id: number, w: number, dx: number, dy: number) {
  const x0 = L.ends[id * 4];
  const y0 = L.ends[id * 4 + 1];
  const lx = L.ends[id * 4 + 2] - x0;
  const ly = L.ends[id * 4 + 3] - y0;
  const len = Math.sqrt(lx * lx + ly * ly) || 1;
  const ux = lx / len;
  const uy = ly / len;
  const wx = w % MAP_W;
  const wy = (w / MAP_W) | 0;
  // the shared edge (or corner) from (bx0, by0) to (bx1, by1)
  const ex = dx > 0 ? wx + 1 : dx < 0 ? wx : -1;
  const ey = dy > 0 ? wy + 1 : dy < 0 ? wy : -1;
  const bx0 = ex >= 0 ? ex : wx;
  const by0 = ey >= 0 ? ey : wy;
  const bx1 = ex >= 0 ? ex : wx + 1;
  const by1 = ey >= 0 ? ey : wy + 1;
  let d = Infinity;
  let at = 0;
  const n = bx0 === bx1 && by0 === by1 ? 0 : 10;
  for (let k = 0; k <= n; k++) {
    const x = n ? bx0 + ((bx1 - bx0) * k) / n : bx0;
    const y = n ? by0 + ((by1 - by0) * k) / n : by0;
    const t = Math.max(0, Math.min(len, (x - x0) * ux + (y - y0) * uy));
    const o = Math.sqrt(sq(x - x0 - ux * t) + sq(y - y0 - uy * t));
    if (o < d) {
      d = o;
      at = t;
    }
  }
  return { d, t: at };
}

/** does the middle line of the lane id run through the tile k (an islet under the planks) */
function runsThrough(L: Lanes, id: number, k: number) {
  const x0 = L.ends[id * 4];
  const y0 = L.ends[id * 4 + 1];
  const lx = L.ends[id * 4 + 2] - x0;
  const ly = L.ends[id * 4 + 3] - y0;
  const n = Math.max(1, Math.ceil(Math.sqrt(lx * lx + ly * ly) / 0.05));
  for (let j = 0; j <= n; j++)
    if (((y0 + (ly * j) / n) | 0) * MAP_W + ((x0 + (lx * j) / n) | 0) === k)
      return true;
  return false;
}

/**
 * May a unit step between the tile w over a bridge's water and its neighbour n (dx, dy away)?
 * Over the water of the same bridge: yes. Onto the land: only where the planks themselves cross
 * the border of the two tiles (it lies within STRIP of the middle line), and at one of the
 * bridge's ends (or onto an islet the bridge runs over). So the rule does not depend on how the
 * bridge lies on the grid: a slanting or a steep one is walked off its end by whatever step the
 * planks take there, straight or diagonal (KAN-166). A tile over the water with no lane near it (a
 * corner a road clips) is as the land is: free.
 */
function stepAllowed(
  L: Lanes,
  w: number,
  n: number,
  dx: number,
  dy: number,
  nWet: boolean,
) {
  const ids = L.at.get(w);
  if (!ids) return true;
  const wx = (w % MAP_W) + 0.5;
  const wy = ((w / MAP_W) | 0) + 0.5;
  let owned = false;
  for (const id of ids) {
    if (laneAt(L, id, wx, wy).off > OWN) continue;
    owned = true;
    if (nWet) {
      if (laneAt(L, id, wx + dx, wy + dy).off <= OWN) return true;
      continue;
    }
    const b = border(L, id, w, dx, dy);
    if (b.d > STRIP) continue;
    if (b.t <= L.wet[id * 2] + END_T || b.t >= L.wet[id * 2 + 1] - END_T)
      return true;
    if (runsThrough(L, id, n)) return true;
  }
  return !owned;
}

/** bans every step across a bridge's side (see stepAllowed), both ways */
function indexBans(L: Lanes) {
  const ban = L.ban;
  for (let w = 0; w < TILES; w++) {
    if (bridgeMap[w] !== 1 || terrainMap[w] !== WATER) continue;
    const x = w % MAP_W;
    const y = (w / MAP_W) | 0;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = x + dx;
        const ny = y + dy;
        if (!walkable(nx, ny)) continue;
        const n = ny * MAP_W + nx;
        const nWet = terrainMap[n] === WATER;
        if (stepAllowed(L, w, n, dx, dy, nWet)) continue;
        ban[w] |= stepBit(dx, dy);
        ban[n] |= stepBit(-dx, -dy);
      }
  }
}

const NO_BANS = new Uint16Array(TILES);

/** the bans of the active match's bridges as they stand (see indexBans) */
export function stepBans(): Uint16Array {
  if (!G || !G.links) return NO_BANS;
  const L = lanesOf.get(matchState) || indexLanes();
  // (a match saved before the bans were kept: worked out again from the same lanes)
  if (!L.ban || !L.wet) return indexLanes().ban;
  return L.ban;
}

/**
 * May a unit (or a soldier) move from (x0, y0) to (x1, y1), a step of at most a tile: (x1, y1)
 * stands on ground troops can stand on, and the step does not cross a bridge's side.
 */
export function stepOk(x0: number, y0: number, x1: number, y1: number) {
  const bx = x1 | 0;
  const by = y1 | 0;
  if (!walkable(bx, by)) return false;
  const ax = x0 | 0;
  const ay = y0 | 0;
  if (ax === bx && ay === by) return true;
  const dx = bx - ax;
  const dy = by - ay;
  if (dx < -1 || dx > 1 || dy < -1 || dy > 1) return true;
  if (ax < 0 || ay < 0 || ax >= MAP_W || ay >= MAP_H) return true;
  return (stepBans()[ay * MAP_W + ax] & stepBit(dx, dy)) === 0;
}

/** the point of the nearest lane to (x, y) and how far off it (x, y) lies, or null if none is near */
function nearestLane(x: number, y: number) {
  if (x < 0 || y < 0 || x >= MAP_W || y >= MAP_H) return null;
  const L = lanesOf.get(matchState) || indexLanes();
  const ids = L.at.get((y | 0) * MAP_W + (x | 0));
  if (!ids) return null;
  let best: {
    x: number;
    y: number;
    d: number;
    id: number;
    /** (x, y) lies past an end of the lane (its nearest point is that end) */
    end: boolean;
  } | null = null;
  for (const id of ids) {
    const x0 = L.ends[id * 4];
    const y0 = L.ends[id * 4 + 1];
    const dx = L.ends[id * 4 + 2] - x0;
    const dy = L.ends[id * 4 + 3] - y0;
    const l2 = dx * dx + dy * dy;
    const raw = l2 ? ((x - x0) * dx + (y - y0) * dy) / l2 : 0;
    const t = Math.max(0, Math.min(1, raw));
    const px = x0 + dx * t;
    const py = y0 + dy * t;
    const d = Math.sqrt(sq(x - px) + sq(y - py));
    if (!best || d < best.d)
      best = { x: px, y: py, d, id, end: raw <= 0 || raw >= 1 };
  }
  return best;
}

/** (x, y) stands over the water of a bridge */
export const overWater = (x: number, y: number) => {
  const k = (y | 0) * MAP_W + (x | 0);
  return bridgeMap[k] === 1 && terrainMap[k] === WATER;
};

/**
 * Where to head for the point (x, y) of a way (a waypoint's centre, a place in the ranks): on a
 * bridge, or on the land by its end, the nearest point of its middle line; null anywhere else.
 */
export function onLane(x: number, y: number): [number, number] | null {
  const n = nearestLane(x, y);
  if (!n) return null;
  if (!overWater(x, y)) {
    if (n.d > CATCH) return null;
    // on the land beside the planks (not past an end of the water): no lane, the bridge's side
    // is no way on (KAN-154)
    const L = lanesOf.get(matchState)!;
    const t = laneAt(L, n.id, x, y).t;
    if (t > L.wet[n.id * 2] && t < L.wet[n.id * 2 + 1]) return null;
    // past the lane's end (not beside its run onto the land): the point itself (pulled onto the
    // end, every such waypoint would count as reached where the unit stands, KAN-166)
    if (t < 0 || t > laneLen(L, n.id)) return null;
  }
  return walkable(n.x | 0, n.y | 0) ? [n.x, n.y] : null;
}

/**
 * The way along the bridge at (x, y) (over its water): the unit vector of its middle line, or null
 * off a bridge's water
 */
export function laneDir(x: number, y: number): [number, number] | null {
  if (!overWater(x, y)) return null;
  const n = nearestLane(x, y);
  if (!n) return null;
  const L = lanesOf.get(matchState)!;
  const p = laneAt(L, n.id, x, y);
  return [p.ux, p.uy];
}

/**
 * The nearest point of the middle line of the bridge at (x, y) (over its water) and how far off it
 * (x, y) lies, or null off a bridge's water
 */
export function laneSpot(x: number, y: number) {
  if (!overWater(x, y)) return null;
  return nearestLane(x, y);
}

/** a point this close to a unit's own lane lies on its planks (their half width), tiles */
const ON_OWN = 0.3;

/** a point this close to a lane lies on it; a unit this close to a lane's end stands at it, tiles */
const ON = 0.1;

/** distance from (x, y) to the lane `id`, tiles */
function laneDist(L: Lanes, id: number, x: number, y: number) {
  const x0 = L.ends[id * 4];
  const y0 = L.ends[id * 4 + 1];
  const dx = L.ends[id * 4 + 2] - x0;
  const dy = L.ends[id * 4 + 3] - y0;
  const l2 = dx * dx + dy * dy;
  const t = l2
    ? Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / l2))
    : 0;
  const px = x0 + dx * t - x;
  const py = y0 + dy * t - y;
  return Math.sqrt(px * px + py * py);
}

/**
 * Where a unit at (x, y) over the water of a bridge heads first on its way to the point (tx, ty)
 * that does not lie on its own lane (a place on the bank beside the bridge, a waypoint on another
 * lane where two bridges meet): the end of its own lane nearer to that point, so it walks the file
 * there instead of cutting across the planks. Kept on its lane, it would stand still (KAN-59).
 * Null when (x, y) is not over a bridge's water, the point lies on its lane, or the unit already
 * stands at that end.
 */
export function laneExit(
  x: number,
  y: number,
  tx: number,
  ty: number,
): [number, number] | null {
  if (!overWater(x, y)) return null;
  const n = nearestLane(x, y);
  if (!n) return null;
  // (a waypoint over a corner of the water the road clips, with no lane of its own: straight
  // there, it lies right beside the planks, KAN-166)
  if (overWater(tx, ty) && !nearestLane(tx, ty)) return null;
  // (a point on the land straight there across no bridge's side: it steps off at the planks' end
  // and walks there; onto the planks of another bridge it goes by their shared end, below)
  if (!overWater(tx, ty) && crossLine(x, y, tx, ty)) return null;
  const L = lanesOf.get(matchState)!;
  // (a point on its own lane's planks, within their width of the middle line: along them, KAN-168)
  if (laneDist(L, n.id, tx, ty) <= ON_OWN) return null;
  const e = L.ends;
  const i = n.id * 4;
  let d0 = sq(e[i] - tx) + sq(e[i + 1] - ty);
  let d1 = sq(e[i + 2] - tx) + sq(e[i + 3] - ty);
  // bound for the planks of another bridge: the end the two share (the post they both leave,
  // where its lane begins), not the one nearer the point: the planks are joined at their ends
  // (KAN-166)
  const to = overWater(tx, ty) ? nearestLane(tx, ty) : null;
  if (to && to.id !== n.id) {
    const j0 = laneDist(L, to.id, e[i], e[i + 1]);
    const j1 = laneDist(L, to.id, e[i + 2], e[i + 3]);
    if (Math.abs(j0 - j1) > ON) {
      d0 = j0;
      d1 = j1;
    }
  }
  const [ex, ey] = d0 <= d1 ? [e[i], e[i + 1]] : [e[i + 2], e[i + 3]];
  if (!walkable(ex | 0, ey | 0)) return null;
  const ox = ex - x;
  const oy = ey - y;
  return Math.sqrt(ox * ox + oy * oy) <= ON ? null : [ex, ey];
}

/**
 * The unit steps off a bridge: its next waypoint is a tile of the bank next to the one it stands on,
 * and the step there is one a unit may take (stepOk: off the planks' end, never across their side,
 * KAN-154). It walks there straight, over a little water: kept on the middle line, or sent along
 * it to the bridge's far end, it would be turned back every tick and never get off (KAN-59,
 * KAN-166: a waypoint just past the end, on the lane's run onto the land, counts too).
 */
export function stepsAshore(u: Unit) {
  if (!u.path || !u.path.length) return false;
  const [wx, wy] = u.path[0];
  return (
    Math.abs(wx - (u.x | 0)) <= 1 &&
    Math.abs(wy - (u.y | 0)) <= 1 &&
    stepOk(u.x, u.y, wx + 0.5, wy + 0.5) &&
    !overWater(wx + 0.5, wy + 0.5)
  );
}

/** a unit crosses over to the planks of another bridge this near, tiles */
const OVER = 2;

/**
 * The unit crosses over to the lane of another bridge right beside its own (two bridges leave the
 * same post): its next waypoint lies on that lane, near, and the way there crosses no side. Held on its own lane meanwhile, it would be pulled back every
 * tick (KAN-166).
 */
function crossesOver(u: Unit) {
  if (!u.path || !u.path.length) return false;
  const [wx, wy] = u.path[0];
  const to = onLane(wx + 0.5, wy + 0.5);
  if (!to) return false;
  // (along its own lane it is kept on it as ever)
  const own = nearestLane(u.x, u.y);
  const next = nearestLane(to[0], to[1]);
  if (!own || !next || own.id === next.id) return false;
  const d = Math.sqrt(sq(to[0] - u.x) + sq(to[1] - u.y));
  return d <= OVER && d > 1e-6 && crossLine(u.x, u.y, to[0], to[1]);
}

/** keeps every unit and soldier standing over the water of a bridge on its middle line (after separation) */
export function keepOnBridges() {
  for (const u of G.units) {
    if (u.dead || !overWater(u.x, u.y)) continue;
    const n = nearestLane(u.x, u.y);
    // (one on its way, past the end of its lane where the planks of several roads meet by a post,
    // is going from one onto another: held at the end it would be pulled back every tick, KAN-168)
    if (
      !n ||
      n.d <= LANE ||
      stepsAshore(u) ||
      crossesOver(u) ||
      (n.end && !!u.path && u.path.length > 0)
    )
      continue;
    const k = (n.d - LANE) / n.d;
    const x = u.x + (n.x - u.x) * k;
    const y = u.y + (n.y - u.y) * k;
    if (!stepOk(u.x, u.y, x, y)) continue;
    u.x = x;
    u.y = y;
    unitMoved(u);
  }
  // and every soldier over a bridge's water, a fight's step or a shove aside notwithstanding
  // (KAN-154)
  for (const u of G.units) {
    if (u.dead || !u.sol) continue;
    for (const s of u.sol) {
      if (!overWater(s.x, s.y)) continue;
      const n = nearestLane(s.x, s.y);
      if (!n || n.d <= LANE) continue;
      const k = (n.d - LANE) / n.d;
      const x = s.x + (n.x - s.x) * k;
      const y = s.y + (n.y - s.y) * k;
      if (!stepOk(s.x, s.y, x, y)) continue;
      s.x = x;
      s.y = y;
    }
  }
}

/**
 * Mates pass through each other on a bridge (KAN-59): on its single file nobody can step aside, so
 * a mate standing on it (fighting, or left there), a slower one ahead, or one coming the other way
 * would otherwise bar the file for good. It holds when either of the two stands on the planks (onPlanks), so
 * one still on the bank by the bridge's end does not bar one already on it either. Foes still meet.
 */
export const passOnBridge = (a: Unit, b: Unit) =>
  !hostile(a.owner, b.owner) &&
  (onPlanks(a.x, a.y) ||
    onPlanks(b.x, b.y) ||
    // a supply wagon and the troops of its side pass through each other anywhere: on a narrow neck
    // of land a squad would shove a wagon along before it, or stick behind one standing (KAN-168)
    a.type === 'wagon' ||
    b.type === 'wagon');

/** a point on the land this close to a lane's line stands in its file, tiles */
const IN_FILE = 0.3;

/**
 * Does (x, y) stand in a bridge's file: over its water, or on the land its middle line runs over
 * (the corners of a jagged shore between its waters, and its run onto the land at both ends where
 * troops line up, KAN-166). Two mates meeting there pass through each other as over the water: in
 * the file nobody can step aside.
 */
export function onPlanks(x: number, y: number) {
  if (overWater(x, y)) return true;
  const n = nearestLane(x, y);
  return !!n && n.d <= IN_FILE;
}

/** crossLine looks at the line every this many tiles */
const CROSS_STEP = 0.1;

/**
 * Can troops walk straight from (x0, y0) to (x1, y1): openLine (no water without a bridge, no
 * mountain between), and the line climbs on or off no bridge across its side (KAN-154). Blades
 * never reach over a bridge's side either: a foe on the planks is fought from its ends.
 */
export function crossLine(x0: number, y0: number, x1: number, y1: number) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  // (fine enough to see each tile the line enters: a coarse step would skip over a corner)
  const n = Math.ceil(Math.sqrt(dx * dx + dy * dy) / CROSS_STEP);
  let px = x0;
  let py = y0;
  for (let i = 1; i <= n; i++) {
    const k = i / n;
    const x = x0 + dx * k;
    const y = y0 + dy * k;
    if (!stepOk(px, py, x, y)) return false;
    px = x;
    py = y;
  }
  return true;
}

/** a point this close to the line of a bridge's lane lies on it (a side spot of a foe on it), tiles */
const ON_SIDE = 0.35;

/** does (x, y) lie on the line (run on past its ends) of the bridge at (bx, by) (over its water) */
export function onLineOf(bx: number, by: number, x: number, y: number) {
  if (!overWater(bx, by)) return false;
  const n = nearestLane(bx, by);
  if (!n) return false;
  return laneAt(lanesOf.get(matchState)!, n.id, x, y).off <= ON_SIDE;
}

/**
 * Where a unit or a soldier at (x, y) on the land heads first on its way to the point (tx, ty) over
 * a bridge's water (KAN-154): the nearest point of that bridge's lane on the land at its nearer end,
 * so it lines up with the planks before it steps on and walks onto them along the bridge (stepping
 * on off the line, it would be pulled onto it at once: a jump). Null when (x, y) is over the water,
 * (tx, ty) is not, or (x, y) already stands on that point.
 */
export function laneEntry(
  x: number,
  y: number,
  tx: number,
  ty: number,
): [number, number] | null {
  if (overWater(x, y) || !overWater(tx, ty)) return null;
  const n = nearestLane(tx, ty);
  if (!n) return null;
  const L = lanesOf.get(matchState)!;
  const p = laneAt(L, n.id, x, y);
  const w0 = L.wet[n.id * 2];
  const w1 = L.wet[n.id * 2 + 1];
  const len = Math.sqrt(
    sq(L.ends[n.id * 4 + 2] - L.ends[n.id * 4]) +
      sq(L.ends[n.id * 4 + 3] - L.ends[n.id * 4 + 1]),
  );
  // already on the planks' line (where it runs over a corner of the shore, KAN-166): along it
  if (p.off <= ENTRY_LINE && p.t >= 0 && p.t <= len) return null;
  const t =
    p.t < (w0 + w1) / 2
      ? Math.max(0, Math.min(p.t, w0 - ENTRY_GAP))
      : Math.min(len, Math.max(p.t, w1 + ENTRY_GAP));
  const ex = L.ends[n.id * 4] + p.ux * t;
  const ey = L.ends[n.id * 4 + 1] + p.uy * t;
  // (a lane that begins over the water, where a road bends by a post, has no end on the land to
  // line up at: the unit goes on as it is, KAN-168)
  if (!walkable(ex | 0, ey | 0) || overWater(ex, ey)) return null;
  return Math.sqrt(sq(ex - x) + sq(ey - y)) <= ENTRY_ON ? null : [ex, ey];
}

/** where a unit lines up before the planks: this far short of the water, along the lane, tiles */
const ENTRY_GAP = 0.3;

/** a unit this close to its point before the planks stands on it, tiles */
const ENTRY_ON = 0.06;

/** a unit on the land this close to a lane's line walks along it, on and off the planks, tiles */
const ENTRY_LINE = 0.15;

/** a squad this close to a lane's line on the land at a bridge's end walks it in single file, tiles */
const LANDING_ON = 0.2;

/** a squad heading at least this much along a lane (the cosine) walks it, rather than across it */
const LANDING_ALONG = 0.7;

/**
 * Does a squad at (x, y) facing (hx, hy) (a unit vector) stand on the land at a bridge's end on
 * its way along the lane: within LANDING_ON of the lane (its run onto the land) and facing along
 * it. Its soldiers then line up in single file before the planks, not as they step on (KAN-154).
 * Gives the lane's direction (the way the squad faces), or null.
 */
export function onLanding(
  x: number,
  y: number,
  hx: number,
  hy: number,
): [number, number] | null {
  if (overWater(x, y)) return null;
  const n = nearestLane(x, y);
  if (!n || n.d > LANDING_ON) return null;
  const p = laneAt(lanesOf.get(matchState)!, n.id, x, y);
  const c = p.ux * hx + p.uy * hy;
  if (Math.abs(c) < LANDING_ALONG) return null;
  return c < 0 ? [-p.ux, -p.uy] : [p.ux, p.uy];
}

/** a unit this close to a bridge's file (its lane, on or off the planks) is by the bridge, tiles */
const BY_FILE = 2;

/**
 * Does (x, y) stand by a bridge's file: over its water, or within BY_FILE of a lane. Mates there
 * are shoved apart gently, never thrown (two who passed through each other in the file part as
 * they step off it, KAN-166).
 */
export function byFile(x: number, y: number) {
  if (overWater(x, y)) return true;
  const n = nearestLane(x, y);
  return !!n && n.d <= BY_FILE;
}
