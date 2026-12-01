/** Moving along paths and move/attack orders. */
import type { Building, Entity, Tile, Unit } from '../world/types';
import { MAP_H, MAP_W, Terrain } from '../config/map';
import { ROAD_PACE } from '../config/network';
import { UNITS } from '../config/units';
import { G, bridgeMap, matchState, roadMap, terrainMap } from '../state';
import {
  crossLine,
  laneEntry,
  laneExit,
  onLane,
  overWater,
  stepOk,
  stepsAshore,
} from './bridges';
import { bodiesNear, bodyR, partingBlows, wayTo } from './combat';
import {
  fieldAt,
  findPath,
  guideField,
  lastSearch,
  nearestPass,
} from './pathfinding';
import {
  detAtan2,
  dist,
  inBounds,
  segmentDist,
  tileIndex,
  vecLen,
} from '../util/geometry';
import { dry as dryLand, paceAt, walkable } from '../world/terrain';
import { unitMoved } from '../world/unitGrid';

export function moveToward(
  e: Unit,
  tx: number,
  ty: number,
  speed: number,
  dt: number,
) {
  const dx = tx - e.x;
  const dy = ty - e.y;
  const d = vecLen(dx, dy);
  if (d < 1e-4) return true;
  // faster on a road, slower in a forest: the tile the unit stands on sets the pace
  const sp = speed * paceAt(tileIndex(e.x | 0, e.y | 0)) * dt;
  const st = Math.min(sp, d);
  const nx = e.x + (dx / d) * st;
  const ny = e.y + (dy / d) * st;
  e.ang = detAtan2(dy, dx);
  turn(e, dx / d, dy / d);
  // (never onto a bridge or off it across its side: stepOk, KAN-154)
  if (stepOk(e.x, e.y, nx, ny)) {
    e.x = nx;
    e.y = ny;
  } else if (stepOk(e.x, e.y, nx, e.y)) {
    e.x = nx;
  } else if (stepOk(e.x, e.y, e.x, ny)) {
    e.y = ny;
  } else return false;
  unitMoved(e);
  e.mv = 1;
  return st >= d;
}

/**
 * turns a unit's facing toward the unit vector (dx, dy): half the way each tick, so a squad swings
 * round over a few tenths of a second instead of snapping (an about-turn goes by its right hand)
 */
export function turn(u: Unit, dx: number, dy: number) {
  let x = u.hx + (dx - u.hx) * 0.5;
  let y = u.hy + (dy - u.hy) * 0.5;
  let l = vecLen(x, y);
  if (l < 1e-3) {
    x = -u.hy;
    y = u.hx;
    l = 1;
  }
  u.hx = x / l;
  u.hy = y / l;
}

/** how many tiles ahead along its path a unit looks for a straight way (KAN-136) */
const LOOK = 4;

// enum codes read once (KAN-88: the CommonJS re-export getters are slow per tile)
const PLAIN = Terrain.Plain;
const FOREST = Terrain.Forest;
const WATER = Terrain.Water;

/** how often marches looked ahead and how many straight lines they checked (not simulation state:
 * benchmarks read it) */
export const lookStats = { looks: 0, lines: 0, hits: 0 };

/**
 * What a march's look-ahead found (KAN-136), per unit: the answer of aheadOf, kept while the unit
 * stands on the same tile with the same path (the same array, length and next tile) and the map's
 * bridges and roads unchanged (Match.mapRev). Within a tile the unit walks along the straight way
 * it found, so the answer holds; a new order (a new path), a passed tile, a changed path, a bridge
 * built or fallen, or a road laid or cut asks again, and a blocked straight way keeps the unit on
 * the tiles until it reaches the next one. Keyed by the unit object, so several matches in one
 * process never share entries, and an entry goes with its unit. Every client keeps the same cache
 * (all run the same ticks from the start), so the answers stay the same everywhere.
 */
export interface Look {
  tile: number;
  path: Tile[];
  len: number;
  head: Tile;
  rev: number;
  ahead: number;
}
const looks = new WeakMap<Unit, Look>();

/** aheadOf, or the answer found for this unit before while nothing it depends on changed */
function lookAhead(e: Unit, p: Tile[]): number {
  const tile = tileIndex(e.x | 0, e.y | 0);
  const rev = matchState.mapRev;
  const c = looks.get(e);
  if (
    c &&
    c.tile === tile &&
    c.path === p &&
    c.len === p.length &&
    c.head === p[0] &&
    c.rev === rev
  ) {
    lookStats.hits++;
    return c.ahead;
  }
  const ahead = aheadOf(e, p);
  if (c) {
    c.tile = tile;
    c.path = p;
    c.len = p.length;
    c.head = p[0];
    c.rev = rev;
    c.ahead = ahead;
  } else looks.set(e, { tile, path: p, len: p.length, head: p[0], rev, ahead });
  return ahead;
}

/** the unit's look-ahead answers "no straight way" until it stands on another tile */
function stayOnTiles(e: Unit, p: Tile[]) {
  looks.set(e, {
    tile: tileIndex(e.x | 0, e.y | 0),
    path: p,
    len: p.length,
    head: p[0],
    rev: matchState.mapRev,
    ahead: 0,
  });
}

/** a path this short (or the last this many tiles of a longer one) is walked tile by tile */
const TAIL = 6;

/** half the width of the strip a straight way must keep clear, tiles (a unit's body) */
const STRIP = 0.3;

/**
 * The farthest index k (at most LOOK, never the path's last tile, whose end is exact; none on the
 * path's last TAIL tiles) such that the
 * unit can walk from where it stands straight to the centre of p[k]: the strip STRIP either side of
 * that line stays on walkable tiles off the bridges' water, and none of them is slower going than the
 * path's own tiles up to p[k] (so a way along a road never cuts across the grass or a forest beside
 * it). 0 when no tile past the next is in a straight line.
 */
function aheadOf(e: Unit, p: Tile[]): number {
  // the last stretch is walked tile by tile: there the ranks form and fights start as before
  const last = Math.min(LOOK, p.length - TAIL);
  if (last < 1) return 0;
  lookStats.looks++;
  let slow = paceAt(tileIndex(e.x | 0, e.y | 0));
  for (let k = 0; k <= last; k++) {
    if (overWater(p[k][0], p[k][1])) return 0;
    slow = Math.min(slow, paceAt(tileIndex(p[k][0], p[k][1])));
  }
  for (let k = last; k >= 1; k--)
    if (straight(e.x, e.y, p[k][0] + 0.5, p[k][1] + 0.5, slow)) return k;
  return 0;
}

/** can a unit walk straight from (x0, y0) to (x1, y1), at least at pace `slow` all the way */
function straight(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  slow: number,
) {
  lookStats.lines++;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const l = vecLen(dx, dy);
  if (l < 1e-6) return true;
  // across the way, the strip's half width
  const sx = (-dy / l) * STRIP;
  const sy = (dx / l) * STRIP;
  const n = Math.ceil(l * 4);
  // each of the strip's three lines steps through mostly the same tiles from one point to the
  // next: a tile its line has just checked is not checked again (the answer is the same, only
  // sooner, KAN-136)
  let m0 = -1;
  let m1 = -1;
  let m2 = -1;
  for (let i = 0; i <= n; i++) {
    const x = x0 + (dx * i) / n;
    const y = y0 + (dy * i) / n;
    for (let side = -1; side <= 1; side++) {
      const px = (x + sx * side) | 0;
      const py = (y + sy * side) | 0;
      if (!inBounds(px, py)) return false;
      const k = tileIndex(px, py);
      if (side < 0) {
        if (k === m0) continue;
        m0 = k;
      } else if (side > 0) {
        if (k === m2) continue;
        m2 = k;
      } else {
        if (k === m1) continue;
        m1 = k;
      }
      // walkable and off a bridge's water, read straight from the maps: plain, forest, or a
      // bridge over anything but water
      const t = terrainMap[k];
      if (t !== PLAIN && t !== FOREST && (bridgeMap[k] !== 1 || t === WATER))
        return false;
      if ((roadMap[k] === 1 ? ROAD_PACE : t === FOREST ? 0.75 : 1) < slow)
        return false;
    }
  }
  return true;
}

/** the last waypoint counts as reached this close to its centre (to the exact end point: END) */
const ARRIVE = 0.25;
const END = 0.06;

/** this close to its place in the ranks, a unit that a mate standing still bars from it stops, tiles */
const CROWD_END = 0.6;

/**
 * a mate of u standing still (arrived, not fighting) is in u's way to the point (x, y) where u is to
 * stop: u stops short instead of shoving it aside tick after tick (a crowd pushing to its exact
 * places in a narrow spot shakes) (KAN-57)
 */
function blocked(u: Unit, x: number, y: number) {
  // (a soldier on its way to merge with its squad squeezes on through)
  if (u.joinTo) return false;
  const d = dist(u.x, u.y, x, y);
  for (const j of bodiesNear(u.x, u.y)) {
    const o = G.units[j];
    if (o === u || o.dead || o.owner !== u.owner || o.tgt) continue;
    if (o.path && o.path.length) continue;
    const rr = bodyR(o) + bodyR(u);
    const od = dist(o.x, o.y, x, y);
    // on u's place, or ahead of u on its way there
    if (od < rr) return true;
    if (od < d && segmentDist(o.x, o.y, u.x, u.y, x, y) < rr) return true;
  }
  return false;
}

export function followPath(e: Unit, speed: number, dt: number) {
  const p = e.path;
  if (!p || !p.length) return true;
  // a waypoint on the way is passed as soon as the unit stands in its tile: it never has to hit
  // the exact centre (separation keeps units apart, so two of them sharing a waypoint would block
  // each other there forever), and no tick is spent on the last few hundredths of a tile.
  // Heading from anywhere in a tile to the centre of the next one stays on walkable ground:
  // A* never cuts a corner.
  while (p.length > 1 && (e.x | 0) === p[0][0] && (e.y | 0) === p[0][1])
    p.shift();
  // a unit that cut a bend stands on a tile further along: the tiles before it are behind it
  // (KAN-136; the path keeps every tile still ahead, for the bridges and roads that read it)
  const ex = e.x | 0;
  const ey = e.y | 0;
  for (let i = Math.min(LOOK, p.length - 2); i > 0; i--)
    if (p[i][0] === ex && p[i][1] === ey) {
      p.splice(0, i + 1);
      break;
    }
  // heads for the farthest of the next tiles it can walk to in a straight line instead of from
  // tile centre to tile centre: no zig-zag along the grid (string pulling)
  // (only on a march: a unit closing in on a foe keeps to the tiles, so a group spreads round it
  // instead of lining up on one straight way)
  const ahead = e.tgt || e.ftgt ? 0 : lookAhead(e, p);
  if (ahead > 0) {
    const [ax, ay] = p[ahead];
    const bx = e.x;
    const by = e.y;
    if (moveToward(e, ax + 0.5, ay + 0.5, speed, dt)) {
      p.splice(0, ahead + 1);
      return !p.length;
    }
    if (e.x !== bx || e.y !== by) return !p.length;
    // the straight way is blocked (a body, a bridge that fell): tile by tile from here until the
    // unit stands on another tile
    stayOnTiles(e, p);
  }
  // walled off from the point it heads for on its last tick (a bridge's side between): tile by
  // tile along its path until it stands on another tile (KAN-166)
  if (
    byTiles.get(e) === tileIndex(e.x | 0, e.y | 0) &&
    stepByTiles(e, p, speed, dt)
  )
    return !p.length;
  byTiles.delete(e);
  const [wx, wy] = p[0];
  // a group march ends at the unit's exact place in the ranks, not at its tile's centre
  // (an end over a bridge's water, a place a bot or a fight left there, is walked to on the planks'
  // middle line instead: held on the line, the unit would never reach it and shake, KAN-166)
  const exact =
    p.length === 1 &&
    !!e.end &&
    walkable(e.end[0] | 0, e.end[1] | 0) &&
    !overWater(e.end[0], e.end[1]);
  let tx = exact ? e.end![0] : wx + 0.5;
  let ty = exact ? e.end![1] : wy + 0.5;
  // on a bridge (or by its end) troops walk its middle line in single file
  const lane = exact ? null : onLane(tx, ty);
  if (lane) [tx, ty] = lane;
  if (
    p.length === 1 &&
    (dist(e.x, e.y, tx, ty) < (exact ? END : ARRIVE) ||
      (exact && dist(e.x, e.y, tx, ty) < CROWD_END && blocked(e, tx, ty)))
  ) {
    p.shift();
    return true;
  }
  // pushed off its path (a crowd at a bridge's end): the next tile is not beside it and the
  // straight way there crosses a bridge's side: it finds its way again (KAN-166)
  if (
    (Math.abs(wx - (e.x | 0)) > 1 || Math.abs(wy - (e.y | 0)) > 1) &&
    !crossLine(e.x, e.y, tx, ty)
  ) {
    const [gx, gy] = p[p.length - 1];
    e.path = findPath(e.x | 0, e.y | 0, gx, gy);
    return !e.path || !e.path.length;
  }
  const x0 = e.x;
  const y0 = e.y;
  // over a bridge's water, bound for a point off its own lane (its place in the ranks on the bank,
  // a waypoint beside the bridge or on another bridge where two meet): along its file to the end
  // first. Heading straight there, it would be held on the file and stand still (KAN-59)
  // (and onto the planks from the land: in line with them first, then on along the bridge,
  // KAN-154)
  const exit =
    (!stepsAshore(e) && laneExit(e.x, e.y, tx, ty)) ||
    laneEntry(e.x, e.y, tx, ty);
  if (exit) {
    moveToward(e, exit[0], exit[1], speed, dt);
    if (e.x !== x0 || e.y !== y0) return false;
  }
  if (moveToward(e, tx, ty, speed, dt)) {
    p.shift();
  } else if (e.x === x0 && e.y === y0) {
    // the straight way to the point crosses a bridge's side (the unit stands on a tile border, the
    // point lies on the planks beyond a corner): the path's tiles never do, so tile by tile along
    // them, from this tile's centre to the next one's, until it stands on another tile (KAN-166)
    if (stepByTiles(e, p, speed, dt)) {
      byTiles.set(e, tileIndex(e.x | 0, e.y | 0));
      return !p.length;
    }
    // pushed off the path onto a tile from which the waypoint cannot be walked to: route again
    const [gx, gy] = p[p.length - 1];
    e.path = findPath(e.x | 0, e.y | 0, gx, gy);
    return !e.path || !e.path.length;
  }
  return !p.length;
}

/**
 * Units walking their path tile by tile for now, each with the tile it stands on (see followPath):
 * kept by the unit object, saved with a snapshot (marchMemory)
 */
const byTiles = new WeakMap<Unit, number>();

/** how near its tile's centre a unit walking tile by tile counts as there, tiles */
const CENTRE = 0.05;

/**
 * One step of a unit along its path's tiles: to its own tile's centre, then on to the centre of the
 * next tile of the path (a step A* allows, so it crosses no bridge's side). False when the next
 * tile is not beside its own, or it could not move at all.
 */
function stepByTiles(e: Unit, p: Tile[], speed: number, dt: number) {
  const ux = e.x | 0;
  const uy = e.y | 0;
  const [wx, wy] = p[0];
  if (
    (wx === ux && wy === uy) ||
    Math.abs(wx - ux) > 1 ||
    Math.abs(wy - uy) > 1
  )
    return false;
  if (!stepOk(ux + 0.5, uy + 0.5, wx + 0.5, wy + 0.5)) return false;
  const x0 = e.x;
  const y0 = e.y;
  // on the way from its tile's centre to the next one's (on that line, past the centre) it goes on;
  // off it, back to the centre first
  const cx = ux + 0.5;
  const cy = uy + 0.5;
  const sx = wx - ux;
  const sy = wy - uy;
  const ox = e.x - cx;
  const oy = e.y - cy;
  const sl = Math.sqrt(sx * sx + sy * sy);
  const along = (ox * sx + oy * sy) / sl;
  const off = Math.abs(ox * sy - oy * sx) / sl;
  if (dist(e.x, e.y, cx, cy) <= CENTRE || (along > 0 && off <= CENTRE))
    moveToward(e, wx + 0.5, wy + 0.5, speed, dt);
  else moveToward(e, cx, cy, speed, dt);
  return e.x !== x0 || e.y !== y0;
}

export const SPIRAL = (() => {
  const a = [[0, 0]];
  for (let r = 1; r < 6; r++)
    for (let dy = -r; dy <= r; dy++)
      for (let dx = -r; dx <= r; dx++)
        if (Math.max(Math.abs(dx), Math.abs(dy)) === r) a.push([dx, dy]);
  return a;
})();

/** a tile to stand on: walkable and not over the water under a bridge */
const dry = (x: number, y: number) => walkable(x, y) && !overWater(x, y);

/** the tile (x, y) and all eight round it are dry land (no water, no planks, no mountain) */
function inland(x: number, y: number) {
  for (let oy = -1; oy <= 1; oy++)
    for (let ox = -1; ox <= 1; ox++) if (!dryLand(x + ox, y + oy)) return false;
  return true;
}

/** the first tile of SPIRAL round (x, y) that is `ok` and not taken, or null */
function freeTile(
  x: number,
  y: number,
  taken: Set<number>,
  ok: (x: number, y: number) => boolean,
): Tile | null {
  for (const [ox, oy] of SPIRAL)
    if (ok(x + ox, y + oy) && !taken.has(tileIndex(x + ox, y + oy)))
      return [x + ox, y + oy];
  return null;
}

/** a group of this many units or more finds its ways with the group's field (see fieldD) */
const GUIDED = 3;

/** how much further than its farthest unit a group's field reaches, in steps of walk */
const GUIDE_SLACK = 12;

/** a group's march counts as one round an obstacle when the probe A* expands more tiles than
 * this many times its path's length plus PROBE_PLUS */
const PROBE_TIMES = 8;
const PROBE_PLUS = 60;

/** is any tile within r of (x, y) (a square) one troops cannot stand on */
function blockedNear(x: number, y: number, r: number) {
  for (let dy = -r; dy <= r; dy++)
    for (let dx = -r; dx <= r; dx++)
      if (inBounds(x + dx, y + dy) && !walkable(x + dx, y + dy)) return true;
  return false;
}

/** a place in the ranks counts as near the target when the walk there is at most this many times
 * the straight way, plus NEAR_PLUS steps (else it lies across water from the target) */
const NEAR_TIMES = 1.5;
const NEAR_PLUS = 3;

/** room between neighbouring squads in a marching group's ranks, tiles (a squad is 1 tile wide) */
const RANK = 1.4;

/** the same for a group of single soldiers (a soldier's body is 0.55 tiles across): close ranks,
 * not spread out as if each were a squad (KAN-136) */
const RANK_SOLDIER = 0.9;

/**
 * The tile each unit's last group order sent it to (KAN-136): an order to that same tile, the group
 * standing in its ranks, changes nothing. Keyed by the unit object (several matches in one process
 * never share it); every client gives the same orders from the start, so every client keeps the same.
 */
const lastGoal = new WeakMap<Unit, number>();

/**
 * What movement keeps per unit outside the world (the last group goals and the look-ahead answers:
 * both decide what a unit does next), to save with the match (Game.snapshot, KAN-106)
 */
export interface MarchMemory {
  goals: Map<Unit, number>;
  looks: Map<Unit, Look>;
  /** units walking their path tile by tile, with their tile (KAN-166; absent in older saves) */
  tiles?: Map<Unit, number>;
}

export function marchMemory(units: readonly Unit[]): MarchMemory {
  const goals = new Map<Unit, number>();
  const seen = new Map<Unit, Look>();
  const tiles = new Map<Unit, number>();
  for (const u of units) {
    const g = lastGoal.get(u);
    if (g !== undefined) goals.set(u, g);
    const l = looks.get(u);
    if (l) seen.set(u, { ...l });
    const t = byTiles.get(u);
    if (t !== undefined) tiles.set(u, t);
  }
  return { goals, looks: seen, tiles };
}

/** puts back what marchMemory() saved, keyed by the restored units (Game.restore) */
export function putMarchMemory(m: MarchMemory): void {
  for (const [u, g] of m.goals) lastGoal.set(u, g);
  for (const [u, l] of m.looks) looks.set(u, l);
  if (m.tiles) for (const [u, t] of m.tiles) byTiles.set(u, t);
}

/** two exact places closer than this share of the room between ranks count as one */
const CLOSE = 0.8;

/** a unit standing this near its place in the ranks counts as standing in them, tiles */
const SETTLED = 1.2;

/** a unit whose walk is this many seconds longer than the group's middle one is a straggler: it
 * does not set the group's pace (KAN-136). A group that sets off together (ranks 1.4 tiles apart,
 * about a second's walk each) stays within it; a unit a few tiles behind does not */
const STRAGGLER = 2;

/** the slowest pace a unit is held back to on a group march, a share of its speed */
const MIN_PACE = 0.35;

/**
 * time to walk a path from (x, y) at speed 1, seconds: each leg at the pace of the tiles it runs
 * over (half of it on the tile it starts from, half on the one it ends on), so a unit going by road
 * counts on arriving sooner than one going over the grass beside it
 */
function pathTime(x: number, y: number, p: Tile[], end: Tile | null) {
  let t = 0;
  let k = tileIndex(x | 0, y | 0);
  for (let i = 0; i < p.length; i++) {
    const last = i === p.length - 1 && end;
    const nx = last ? end[0] : p[i][0] + 0.5;
    const ny = last ? end[1] : p[i][1] + 0.5;
    const nk = tileIndex(p[i][0], p[i][1]);
    t += (dist(x, y, nx, ny) * (1 / paceAt(k) + 1 / paceAt(nk))) / 2;
    x = nx;
    y = ny;
    k = nk;
  }
  return t;
}

/**
 * Sends units to (tx, ty) as one group: they end in ranks across the way they came, the front rank
 * at the target, every unit keeping its side (the left ones stay on the left), and they walk at one
 * pace so the group arrives together instead of trickling in. Each unit still finds its own way
 * (A*), so a group squeezes through a gap and spreads out again behind it.
 */
export function orderMove(
  units: Unit[],
  tx: number,
  ty: number,
  mode?: 'move' | 'amove',
) {
  tx = Math.max(0, Math.min(MAP_W - 1, tx | 0));
  ty = Math.max(0, Math.min(MAP_H - 1, ty | 0));
  if (!units.length) return;
  // a fighting unit sent away (a plain move) turns its back: every foe striking it gets a free blow
  if (mode === 'move') for (const u of units) partingBlows(u);
  const n = units.length;
  let cx = 0;
  let cy = 0;
  for (const u of units) {
    cx += u.x;
    cy += u.y;
  }
  cx /= n;
  cy /= n;
  const px = tx + 0.5;
  const py = ty + 0.5;
  const cols = n <= 3 ? n : Math.ceil(Math.sqrt(n * 2));
  // a group with a squad in it keeps the squads' room; single soldiers close up
  const room = units.some(u => u.n > 1) ? RANK : RANK_SOLDIER;
  // the way the group goes; a group ordered onto the spot it already stands on (its ranks reach
  // back from the front this far) keeps the way it faces, so its ranks are laid out as they stand
  // and nobody swaps places (KAN-57)
  let dx = px - cx;
  let dy = py - cy;
  const dl = vecLen(dx, dy);
  const onSpot = dl < 0.5 + ((Math.ceil(n / cols) - 1) * room) / 2;
  if (onSpot) {
    dx = 0;
    dy = 0;
    for (const u of units) {
      dx += u.hx;
      dy += u.hy;
    }
    const hl = vecLen(dx, dy);
    if (hl > 1e-3) {
      dx /= hl;
      dy /= hl;
    } else {
      dx = units[0].hx;
      dy = units[0].hy;
    }
  } else {
    dx /= dl;
    dy /= dl;
  }
  // the whole group was sent to this very tile last time and stands in its ranks round it: the
  // order changes nothing, so nobody is shuffled to a new place (KAN-57). Sent anywhere else, even
  // a tile off, it goes there: a click near standing troops is an order like any other (KAN-136;
  // the spot used to count as "the same" anywhere within the ranks' reach, about 4 tiles for one
  // soldier, so a click that near did nothing)
  const goalTile = tileIndex(tx, ty);
  const reach = 3 + Math.sqrt(n * 2) * 0.8;
  if (
    units.every(
      u =>
        lastGoal.get(u) === goalTile &&
        !u.tgt &&
        !(u.path && u.path.length) &&
        !!u.end &&
        dist(u.x, u.y, u.end[0], u.end[1]) < SETTLED &&
        dist(u.end[0], u.end[1], px, py) <= reach,
    )
  ) {
    for (const u of units) {
      u.path = null;
      u.gsp = 1;
      u.ftgt = 0;
      u.slot = -1;
      u.chg = 0;
      u.chT = 0;
      u.capB = 0;
      u.task = null;
      u.job = null;
      u.joinTo = 0;
      u.order = mode || 'amove';
      u.wps = null;
    }
    return;
  }
  // across the way (to the right of a unit walking along it)
  const ax = -dy;
  const ay = dx;
  // the units nearest to the target make the front rank; in a rank, left to right
  const along = (u: Unit) => (u.x - cx) * dx + (u.y - cy) * dy;
  const side = (u: Unit) => (u.x - cx) * ax + (u.y - cy) * ay;
  const sorted = [...units].sort((a, b) => along(b) - along(a) || a.id - b.id);
  const taken = new Set<number>();
  // the exact places given so far, and the tiles of the units sent to a tile's centre instead
  const ends: Tile[] = [];
  const whole = new Set<number>();
  const plan: { u: Unit; end: Tile; path: Tile[] | null; time: number }[] = [];
  // the group's field from the target tile (KAN-136). The ranks reach this far from the target
  // (and the spiral a few tiles more): where water or a mountain lies within it, a place there may
  // be across water from the target, and the field tells which. On a march round an obstacle (the
  // A* of the unit in the group's middle searched far more tiles than its way is long) the field
  // also reaches back to every unit and guides each one's A* down the way.
  const goal = nearestPass(tx, ty);
  const slotR = Math.ceil(
    vecLen(((cols - 1) / 2) * room, (Math.ceil(n / cols) - 1) * room) + 6,
  );
  let guided = false;
  if (goal && n >= GUIDED) {
    let lead = units[0];
    for (const u of units)
      if (dist(u.x, u.y, cx, cy) < dist(lead.x, lead.y, cx, cy)) lead = u;
    const probe = findPath(lead.x | 0, lead.y | 0, goal[0], goal[1]);
    guided = !!probe && lastSearch > probe.length * PROBE_TIMES + PROBE_PLUS;
  }
  const field =
    goal && (guided || blockedNear(goal[0], goal[1], slotR))
      ? guideField(
          goal[0],
          goal[1],
          guided ? units.map(u => tileIndex(u.x | 0, u.y | 0)) : [],
          GUIDE_SLACK,
          slotR * NEAR_TIMES + NEAR_PLUS,
          // only the places matter: the walk to them inside their square
          guided
            ? undefined
            : [
                goal[0] - slotR,
                goal[1] - slotR,
                goal[0] + slotR,
                goal[1] + slotR,
              ],
        )
      : 0;
  // a place reached from the target by a short walk: not on the far bank of a river beside it
  const near = (x: number, y: number) => {
    if (!field || !goal) return true;
    if (!inBounds(x, y)) return false;
    const d = fieldAt(field, tileIndex(x, y));
    if (d < 0) return false;
    const ox = Math.abs(x - goal[0]);
    const oy = Math.abs(y - goal[1]);
    return (
      d <=
      (Math.max(ox, oy) + 0.414 * Math.min(ox, oy)) * NEAR_TIMES + NEAR_PLUS
    );
  };
  const stand = (x: number, y: number) => dry(x, y) && near(x, y);
  // a group ordered onto its own spot: each place goes to the unit standing nearest to it, so units
  // already in their places stay put (KAN-57)
  const free = onSpot ? [...units].sort((a, b) => a.id - b.id) : [];
  for (let r = 0; r * cols < n; r++) {
    const rank = sorted
      .slice(r * cols, r * cols + cols)
      .sort((a, b) => side(a) - side(b) || a.id - b.id);
    for (let c = 0; c < rank.length; c++) {
      let u = rank[c];
      const lat = (c - (rank.length - 1) / 2) * room;
      let ex = px + ax * lat - dx * r * room;
      let ey = py + ay * lat - dy * r * room;
      ex = Math.max(0.5, Math.min(MAP_W - 0.5, ex));
      ey = Math.max(0.5, Math.min(MAP_H - 0.5, ey));
      // its place falls on water, a bridge, a mountain, a mate's tile or across water from the target
      // (KAN-136): the nearest free walkable
      // tile off the bridges (a unit standing on a bridge's single file would bar it, KAN-59)
      let gx = ex | 0;
      let gy = ey | 0;
      let exact = true;
      // a place is free when no other place is near it: closer than a tile apart two places may
      // share a tile, so then it is the distance to the places taken that counts (and no unit sent
      // to a whole tile's centre stands there)
      const busy =
        room < 1
          ? whole.has(tileIndex(gx, gy)) ||
            ends.some(([x, y]) => dist(x, y, ex, ey) < room * CLOSE)
          : taken.has(tileIndex(gx, gy));
      if (!stand(gx, gy) || busy) {
        exact = false;
        const spot =
          freeTile(gx, gy, taken, stand) ||
          freeTile(gx, gy, taken, dry) ||
          freeTile(gx, gy, taken, walkable);
        if (spot) [gx, gy] = spot;
      }
      // a squad's place on a tile by the water: on a free tile beside it with land all round, if
      // there is one, so its soldiers and its ring stand clear of the shore (KAN-168)
      if (u.n > 1 && !inland(gx, gy)) {
        for (const [ox, oy] of SPIRAL.slice(1, 9))
          if (
            stand(gx + ox, gy + oy) &&
            inland(gx + ox, gy + oy) &&
            !taken.has(tileIndex(gx + ox, gy + oy))
          ) {
            gx += ox;
            gy += oy;
            exact = false;
            break;
          }
      }
      taken.add(tileIndex(gx, gy));
      if (exact) ends.push([ex, ey]);
      else whole.add(tileIndex(gx, gy));
      let end: Tile = exact ? [ex, ey] : [gx + 0.5, gy + 0.5];
      // a place over a bridge's water: on its middle line
      if (overWater(end[0], end[1])) end = onLane(end[0], end[1]) || end;
      if (onSpot) {
        let k = 0;
        for (let i = 1; i < free.length; i++)
          if (
            dist(free[i].x, free[i].y, end[0], end[1]) <
            dist(free[k].x, free[k].y, end[0], end[1])
          )
            k = i;
        u = free.splice(k, 1)[0];
      }
      const path = findPath(u.x | 0, u.y | 0, gx, gy, guided ? field : 0);
      plan.push({
        u,
        end,
        path,
        time: path ? pathTime(u.x, u.y, path, end) / UNITS[u.type].speed : 0,
      });
    }
  }
  // one pace for the group: the unit with the longest walk for its speed sets the time (a road
  // or a forest on its way counted in), so the ranks reach their places together. A unit behind
  // the rest (its walk over STRAGGLER seconds longer than the group's middle one) does not set it:
  // it walks at full speed and catches up, instead of holding
  // the others to a crawl (KAN-136). And nobody outruns the group's slowest kind of unit (a wagon:
  // the troops keep within its reach even when it is the one behind).
  const times = plan.map(q => q.time).sort((a, b) => a - b);
  const middle = times.length ? times[(times.length - 1) >> 1] : 0;
  const limit = middle + STRAGGLER;
  let time = 0;
  for (const q of plan) if (q.time <= limit) time = Math.max(time, q.time);
  let slowest = Infinity;
  for (const u of units) slowest = Math.min(slowest, UNITS[u.type].speed);
  for (const u of units) lastGoal.set(u, goalTile);
  for (const { u, end, path, time: own } of plan) {
    u.path = path;
    u.dest = [end[0] | 0, end[1] | 0];
    u.end = end;
    const pace =
      time > 0 && own <= limit
        ? Math.max(MIN_PACE, Math.min(1, own / time))
        : 1;
    u.gsp = Math.min(pace, slowest / UNITS[u.type].speed);
    u.tgt = 0;
    u.ftgt = 0;
    u.slot = -1;
    u.chg = 0;
    u.chT = 0;
    u.capB = 0;
    u.task = null;
    u.job = null;
    u.joinTo = 0;
    u.order = mode || 'amove';
    u.wps = null;
  }
}

/**
 * Shift+click (KAN-61): (tx, ty) goes after the points the units already march to. Each unit keeps
 * its place in the group: its spot there is the point plus where it stands (or ends) now from the
 * group's middle. A group with nowhere to go yet gets a plain order instead.
 */
export function queueMove(
  units: Unit[],
  tx: number,
  ty: number,
  mode?: 'move' | 'amove',
) {
  tx = Math.max(0, Math.min(MAP_W - 1, tx | 0));
  ty = Math.max(0, Math.min(MAP_H - 1, ty | 0));
  if (!units.length) return;
  const busy = (u: Unit) =>
    !!(u.path && u.path.length) || !!(u.wps && u.wps.length) || !!u.ftgt;
  if (!units.some(busy)) {
    orderMove(units, tx, ty, mode);
    return;
  }
  // where each unit will be once its marches so far are done
  const last = (u: Unit): Tile => {
    const w = u.wps && u.wps[u.wps.length - 1];
    if (w) return [w.x, w.y];
    if (u.end) return u.end;
    if (u.dest) return [u.dest[0] + 0.5, u.dest[1] + 0.5];
    return [u.x, u.y];
  };
  const at = units.map(last);
  let cx = 0;
  let cy = 0;
  for (const [x, y] of at) {
    cx += x;
    cy += y;
  }
  cx /= units.length;
  cy /= units.length;
  units.forEach((u, i) => {
    const x = Math.max(0.5, Math.min(MAP_W - 0.5, tx + 0.5 + at[i][0] - cx));
    const y = Math.max(0.5, Math.min(MAP_H - 0.5, ty + 0.5 + at[i][1] - cy));
    // (a full queue drops its oldest point: a bound on what a stream of clicks can pile up)
    const wps = (u.wps ||= []);
    if (wps.length >= MAX_WPS) wps.shift();
    wps.push({ x, y, mode: mode || 'amove' });
  });
}

/** points one unit may have queued */
const MAX_WPS = 16;

/**
 * The unit has done its march: it sets off to the next queued point, alone and at its own pace
 * (its mates set off as they arrive, each to its own spot, so the group keeps its shape).
 */
export function nextLeg(u: Unit) {
  const w = u.wps && u.wps.shift();
  if (!u.wps || !u.wps.length) u.wps = null;
  if (!w) return;
  let gx = w.x | 0;
  let gy = w.y | 0;
  let end: Tile = [w.x, w.y];
  if (!walkable(gx, gy)) {
    for (const [ox, oy] of SPIRAL)
      if (walkable(gx + ox, gy + oy)) {
        gx += ox;
        gy += oy;
        end = [gx + 0.5, gy + 0.5];
        break;
      }
  }
  if (overWater(end[0], end[1])) end = onLane(end[0], end[1]) || end;
  if (w.mode === 'move') partingBlows(u);
  u.path = findPath(u.x | 0, u.y | 0, gx, gy);
  u.dest = [gx, gy];
  u.end = end;
  u.gsp = 1;
  u.tgt = 0;
  u.slot = -1;
  u.chg = 0;
  u.chT = 0;
  u.order = w.mode;
}

/**
 * Take a hostile post: walk to it like a plain move (not stopping for foes on the way), then stand
 * by it and fight back the enemy troops that come, but never shoot that post (see acquireTarget).
 * The order lapses when the post is ours, gone, or cannot be captured any more.
 */
export function orderCapture(units: Unit[], b: Building) {
  orderMove(units, b.x, b.y, 'move');
  for (const u of units) u.capB = b.id;
}

export function orderAttack(units: Unit[], ent: Entity) {
  for (const u of units) {
    // a foe it has no way to (across the water with no bridge within a sensible detour): the order
    // is not taken, the unit goes on with what it did
    if (!wayTo(u, ent, true)) continue;
    u.slot = -1;
    u.chT = 0;
    u.gsp = 1;
    u.end = null;
    u.joinTo = 0;
    u.order = 'amove';
    u.wps = null;
    u.ftgt = ent.id;
    u.capB = 0;
    u.task = null;
    u.tgt = ent.id;
    u.path = null;
    u.repath = 0;
    u.dest = null;
    u.job = null;
  }
}

export function walkTo(u: Unit, t: Unit) {
  const gx = Math.round(t.x - 0.5);
  const gy = Math.round(t.y - 0.5);
  u.path = findPath(u.x | 0, u.y | 0, gx, gy);
  u.dest = [gx, gy];
  u.end = null;
  u.gsp = 1;
}

/** a unit wades at this share of its pace */
const WADE = 0.5;

/** the walkable tile nearest to the point (x, y), looking up to 20 tiles out, or null */
function shore(x: number, y: number): Tile | null {
  const cx = x | 0;
  const cy = y | 0;
  let best: Tile | null = null;
  let bd = 1e9;
  let lastRing = 20;
  for (let r = 1; r <= lastRing; r++) {
    for (let dy = -r; dy <= r; dy++)
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        if (!walkable(cx + dx, cy + dy)) continue;
        const d = dist(x, y, cx + dx + 0.5, cy + dy + 0.5);
        if (d < bd) {
          bd = d;
          best = [cx + dx, cy + dy];
        }
      }
    // a nearer tile can still sit in the next ring (a corner of this one is farther than its side)
    if (best && lastRing > r + 1) lastRing = r + 1;
  }
  return best;
}

/**
 * A unit left in the water (its bridge burnt or gone from under it) wades to the nearest shore at
 * half its pace and does nothing else meanwhile: it neither drowns nor stays stuck. Once ashore it
 * walks on to where it was going. Returns false when the unit stands on walkable ground.
 */
export function wade(u: Unit, speed: number, dt: number): boolean {
  if (walkable(u.x | 0, u.y | 0)) return false;
  const s = shore(u.x, u.y);
  if (!s) return true;
  const dx = s[0] + 0.5 - u.x;
  const dy = s[1] + 0.5 - u.y;
  const d = vecLen(dx, dy);
  const st = Math.min(speed * WADE * dt, d);
  if (d > 1e-4) {
    u.x += (dx / d) * st;
    u.y += (dy / d) * st;
    unitMoved(u);
    u.ang = detAtan2(dy, dx);
    turn(u, dx / d, dy / d);
  }
  u.mv = 1;
  // ashore: on to where it was going, if its way was lost in the water
  if (
    walkable(u.x | 0, u.y | 0) &&
    !u.tgt &&
    u.dest &&
    !(u.path && u.path.length)
  )
    u.path = findPath(u.x | 0, u.y | 0, u.dest[0], u.dest[1]);
  return true;
}
