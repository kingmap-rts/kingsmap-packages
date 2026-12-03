/**
 * Moving along paths and move/attack orders (KAN-169: points, not tiles). A path is a list of
 * points pulled taut round the obstacles (pathfinding.ts); a unit walks from one to the next and
 * steps only where troops may stand (terrain.ts: the walkable ground, a bridge's planks), sliding
 * along the shore or the planks when a push sends it at them.
 */
import type { Building, Entity, Tile, Unit } from '../world/types';
import { MAP_H, MAP_W } from '../config/map';
import { UNITS } from '../config/units';
import { G } from '../state';
import { onLane, overWater } from './bridges';
import { bodiesNear, bodyR, partingBlows, wayTo } from './combat';
import {
  findPath,
  pathReached,
  fieldAt,
  guideField,
  inSight,
  lastSearch,
  nearestPass,
  walkWithin,
} from './pathfinding';
import { detAtan2, dist, segmentDist, sq, vecLen } from '../util/geometry';
import {
  alongEdge,
  awayFromEdge,
  clearAt,
  onLand,
  openLine,
  paceAt,
  stepOk,
  walkable,
} from '../world/terrain';
import { BODY } from '../config/buildings';
import { unitMoved } from '../world/unitGrid';
import { NAV_R } from '../world/navmesh';
import { buildingAt, footprint, shutAt } from '../world/footprints';

/**
 * one step of a unit toward (tx, ty) at its pace there (a road faster, a forest slower). A step
 * onto ground troops cannot stand on slides along the edge instead (the shore's line, or a bridge's
 * planks); none at all when that is shut too. True when it reached the point.
 */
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
  const sp = speed * paceAt(e.x, e.y) * dt;
  const st = Math.min(sp, d);
  const ux = dx / d;
  const uy = dy / d;
  const nx = e.x + ux * st;
  const ny = e.y + uy * st;
  e.ang = detAtan2(dy, dx);
  turn(e, ux, uy);
  if (stepOk(e.x, e.y, nx, ny)) {
    e.x = nx;
    e.y = ny;
  } else {
    // along the planks on a bridge, along the shore on the land, round a building's footprint
    const t = alongEdge(e.x, e.y);
    if (!t) return shortStep(e, ux, uy, st, d);
    let s = (ux * t[0] + uy * t[1]) * st;
    // round a building's footprint at full pace, the way it leans (on its left when head on): its
    // path may have been laid before the building stood there
    const round = shutAt(nx, ny, BODY);
    if (round) s = s < 0 ? -st : st;
    let sx = e.x + t[0] * s;
    let sy = e.y + t[1] * s;
    // round a building the other way when this one is shut (the shore on that side)
    if (round && !stepOk(e.x, e.y, sx, sy)) {
      s = -s;
      sx = e.x + t[0] * s;
      sy = e.y + t[1] * s;
    }
    if (Math.abs(s) >= 1e-6 && stepOk(e.x, e.y, sx, sy)) {
      e.x = sx;
      e.y = sy;
    } else {
      // shut inside a footprint, heading in: straight out of it first
      const b = buildingAt(e.x, e.y, BODY);
      if (!b) return shortStep(e, ux, uy, st, d);
      const out = awayFromEdge(e.x, e.y);
      if (!out) return false;
      const ox = e.x + out[0] * st;
      const oy = e.y + out[1] * st;
      if (!stepOk(e.x, e.y, ox, oy)) return false;
      e.x = ox;
      e.y = oy;
    }
  }
  unitMoved(e);
  e.mv = 1;
  return st >= d;
}

/** a step cut short (shortStep) is this share of the one refused, then of that, … this many times */
const SHORTER = 0.5;
const SHORTER_TRIES = 2;

/**
 * A step refused and no edge to slide along (KAN-218): a shorter one straight on. The land a body
 * stands on and a bridge's planks may leave a hair's gap between them by the planks' land end (the
 * shore's room ends a little before the strip begins); a squad whose every step landed in it never
 * got onto the bridge, and every search again gave it the same way. Half the step (then a quarter)
 * stays on the land short of the gap, and the next one clears it. True when it reached the point.
 */
function shortStep(e: Unit, ux: number, uy: number, st: number, d: number) {
  let s = st;
  for (let i = 0; i < SHORTER_TRIES; i++) {
    s *= SHORTER;
    const nx = e.x + ux * s;
    const ny = e.y + uy * s;
    if (!walkable(nx, ny)) continue;
    e.x = nx;
    e.y = ny;
    unitMoved(e);
    e.mv = 1;
    return s >= d;
  }
  return false;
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

/** a corner of the way counts as passed this close, tiles (the next one in sight) */
const PASS = 0.2;
/** and this close whatever lies beyond it */
const ON_CORNER = 0.05;
/** and this close when the next one is in plain sight from here */
const CORNER_NEAR = 0.8;
/** the last point counts as reached this close (an exact place in the ranks: END) */
const ARRIVE = 0.25;
const END = 0.06;

/** this close to its place in the ranks, a unit that a mate standing still bars from it stops, tiles */
const CROWD_END = 0.6;

/** a way ending this far from its goal ends short of it (the goal is out of reach), tiles */
const SHORT_OF = 0.5;

/** the end of a way short of its goal counts as reached this close, tiles */
const OUT_OF_REACH = 1.5;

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
    const rr = bodyR(o) + bodyR(u);
    if (o.path && o.path.length) {
      // a mate on its way to the very same spot (two orders to one point): the one nearer to it
      // (or, as near, the older one) takes it, the other stops beside it
      const [ox, oy] = o.path[o.path.length - 1];
      const od = dist(o.x, o.y, x, y);
      if (dist(ox, oy, x, y) < rr && (od < d || (od === d && o.id < u.id)))
        return true;
      continue;
    }
    const od = dist(o.x, o.y, x, y);
    // on u's place, or ahead of u on its way there
    if (od < rr) return true;
    if (od < d && segmentDist(o.x, o.y, u.x, u.y, x, y) < rr) return true;
  }
  return false;
}

/**
 * how much wider the end of a way short of its goal counts as reached, tiles: the shore there
 * fills with mates who were sent the same way and stand there, so each comer stops at the crowd's
 * edge (a little more room for every mate standing near it)
 */
function crowdAt(u: Unit, x: number, y: number) {
  let n = 0;
  for (const j of bodiesNear(x, y)) {
    const o = G.units[j];
    if (o === u || o.dead || o.owner !== u.owner) continue;
    if (o.path && o.path.length) continue;
    if (dist(o.x, o.y, x, y) < 2.5) n++;
  }
  return 0.45 * Math.sqrt(n);
}

/**
 * One step along the unit's path. Corners are passed as soon as the unit is near them, or past
 * them on the way to the next with that next in plain sight (a push or a crowd moved it aside);
 * the last point is its goal (an exact place in the ranks when `end` is set). A unit that cannot
 * step toward its next point at all (pushed off its way onto a spot from which that point is not
 * in a straight line) finds its way again from where it stands. True when the path is done.
 */
export function followPath(e: Unit, speed: number, dt: number) {
  const r = relookAt.get(e);
  if (r !== undefined && G.t >= Math.abs(r)) {
    relookAt.delete(e);
    relook(e, r < 0);
  }
  const p = e.path;
  if (!p || !p.length) return true;
  while (p.length > 1) {
    const [ax, ay] = p[0];
    const [bx, by] = p[1];
    // near the corner: passed, when the next leg's end is in sight from here (by a shore or a
    // building's edge it may not be: the corner is where the way turns clear of it, so the unit
    // steps onto it first, KAN-169)
    const dc = dist(e.x, e.y, ax, ay);
    if (dc < ON_CORNER || (dc < PASS && inSight(e.x, e.y, bx, by))) {
      p.shift();
      continue;
    }
    // past the corner, on the next leg's side of it, or close by it (mates may stand on it: a
    // corner round a building is where troops wait), and that leg's end is in sight
    if (
      ((e.x - ax) * (bx - ax) + (e.y - ay) * (by - ay) > 0 ||
        dist(e.x, e.y, ax, ay) < CORNER_NEAR) &&
      inSight(e.x, e.y, bx, by)
    ) {
      p.shift();
      continue;
    }
    break;
  }
  // the way's end in a crowd of mates standing there (a goal out of reach, the last free spot of
  // the shore taken): it stops short, however many corners are left before it
  const [ex, ey] = p[p.length - 1];
  // (a way that ends short of its goal, the goal out of reach: the shore there fills with all who
  // were sent, so it counts as reached a little wider)
  const short = !!e.end && dist(ex, ey, e.end[0], e.end[1]) > SHORT_OF;
  const d = dist(e.x, e.y, ex, ey);
  if (
    (short && d < OUT_OF_REACH + crowdAt(e, ex, ey)) ||
    (d < CROWD_END && blocked(e, ex, ey)) ||
    (!e.end && d < OUT_OF_REACH && blocked(e, ex, ey))
  ) {
    p.length = 0;
    return true;
  }
  const [tx, ty] = p[0];
  // getting nowhere (sliding to and fro along a building's edge by the shore, say): the way again
  // from where it stands
  // (and on along it in the same tick: a search never makes a walker stand, KAN-198; the new way
  // starts with its progress cleared, so this is done once)
  if (noProgress(e, tx, ty, p.length, dt)) {
    const [gx, gy] = p[p.length - 1];
    e.path = findPath(e.x, e.y, gx, gy);
    if (!e.path || !e.path.length) return true;
    return followPath(e, speed, dt);
  }
  const last = p.length === 1;
  const exact = last && !!e.end;
  if (
    last &&
    (dist(e.x, e.y, tx, ty) < (exact ? END : ARRIVE) ||
      (exact && dist(e.x, e.y, tx, ty) < CROWD_END && blocked(e, tx, ty)))
  ) {
    p.shift();
    return true;
  }
  const x0 = e.x;
  const y0 = e.y;
  if (moveToward(e, tx, ty, speed, dt)) {
    p.shift();
    return !p.length;
  }
  if (e.x === x0 && e.y === y0) {
    // pressed against the shore (a push put it on the ground's very rim, where the straight way to
    // its next point grazes the water): a step away from the edge first, then on
    const out = awayFromEdge(e.x, e.y);
    if (out && clearAt(e.x, e.y) < NAV_R) {
      const st = speed * dt * 0.5;
      const ox = e.x + out[0] * st;
      const oy = e.y + out[1] * st;
      if (walkable(ox, oy)) {
        e.x = ox;
        e.y = oy;
        unitMoved(e);
        e.mv = 1;
        return false;
      }
    }
    // walled off from its next point: the way again from here (once a WALLED_AGAIN at most: one
    // wedged in a jam stays walled off tick after tick, and a search a tick for each was a freeze)
    const w = walledAt.get(e);
    if (w !== undefined && G.t - w < WALLED_AGAIN) return false;
    walledAt.set(e, G.t);
    const [gx, gy] = p[p.length - 1];
    e.path = findPath(e.x, e.y, gx, gy);
    return !e.path || !e.path.length;
  }
  return false;
}

/**
 * Offsets round a point to look for a free place at, nearest first: rings half a tile apart out to
 * 5.5 tiles, each ring's points evenly round it (a fixed list: the same on every client)
 */
export const SPOTS: readonly (readonly [number, number])[] = (() => {
  const a: [number, number][] = [[0, 0]];
  for (let r = 1; r <= 11; r++) {
    const R = r * 0.5;
    const k = r * 6;
    for (let i = 0; i < k; i++) {
      // a rational turn round the ring (no trigonometry needed): the points of a regular 4k-gon
      // laid on its square's sides, pushed out onto the circle
      const t = (i / k) * 4;
      const q = Math.floor(t);
      const f = t - q;
      const [sx, sy] =
        q === 0
          ? [1, -1 + 2 * f]
          : q === 1
            ? [1 - 2 * f, 1]
            : q === 2
              ? [-1, 1 - 2 * f]
              : [-1 + 2 * f, -1];
      const l = vecLen(sx, sy);
      a.push([(sx / l) * R, (sy / l) * R]);
    }
  }
  return a;
})();

/** the tiles round a building (castle hire spots and the like): the tile's 8 neighbours, then rings */
export const SPIRAL = (() => {
  const a = [[0, 0]];
  for (let r = 1; r < 6; r++)
    for (let dy = -r; dy <= r; dy++)
      for (let dx = -r; dx <= r; dx++)
        if (Math.max(Math.abs(dx), Math.abs(dy)) === r) a.push([dx, dy]);
  return a;
})();

/** a place to stand: on the land itself (not over the water on a bridge's planks) */
const dry = (x: number, y: number) => onLand(x, y);

/** a squad's place stands this far clear of the shore at least, tiles: its ranks and its ring keep
 * off the water (KAN-168) */
const SQUAD_CLEAR = 0.6;

/** the first point of SPOTS round (x, y) that is `ok` and farther than `gap` from every point of
 * `ends`, or null */
function freeSpot(
  x: number,
  y: number,
  ends: readonly Tile[],
  gap: number,
  ok: (x: number, y: number) => boolean,
): Tile | null {
  for (const [ox, oy] of SPOTS) {
    const px = x + ox;
    const py = y + oy;
    if (px < 0 || py < 0 || px >= MAP_W || py >= MAP_H) continue;
    if (!ok(px, py)) continue;
    if (ends.some(([ex, ey]) => dist(ex, ey, px, py) < gap)) continue;
    return [px, py];
  }
  return null;
}

/** a group of this many units or more finds its ways with the group's field (see guideField) */
const GUIDED = 3;

/** how much further than its farthest unit a group's field reaches, in walk */
const GUIDE_SLACK = 12;

/** a group's march counts as one round an obstacle when the probe A* expands more nodes than
 * this many times its path's length plus PROBE_PLUS */
const PROBE_TIMES = 8;
const PROBE_PLUS = 60;

/** a place in the ranks counts as near the target when the walk there is at most this many times
 * the straight way, plus NEAR_PLUS (else it lies across water from the target) */
const NEAR_TIMES = 1.5;
const NEAR_PLUS = 3;
/** a place's walk read off the near field (through the portals' middles) counts as short up to
 * this share over its cap */
const NEAR_LOOSE = 1.1;

/** room between neighbouring squads in a marching group's ranks, tiles (a squad is 1 tile wide) */
const RANK = 1.4;

/** the same for a group of single soldiers (a soldier's body is 0.55 tiles across): close ranks,
 * not spread out as if each were a squad (KAN-136) */
const RANK_SOLDIER = 0.9;

/** a goal point as one number (to a sixteenth of a tile, as orders come) */
const goalKey = (x: number, y: number) =>
  Math.round(x * 16) * 4096 + Math.round(y * 16);

/**
 * The point each unit's last group order sent it to (KAN-136): an order to that same point, the
 * group standing in its ranks, changes nothing. Keyed by the unit object (several matches in one
 * process never share it); every client gives the same orders from the start, so every client keeps
 * the same.
 */
const lastGoal = new WeakMap<Unit, number>();

/**
 * What movement keeps per unit outside the world (the last group goals: they decide what a unit
 * does next), to save with the match (Game.snapshot, KAN-106)
 */
export interface MarchMemory {
  goals: Map<Unit, number>;
  progress: Map<Unit, Progress>;
  relook: Map<Unit, number>;
  walled: Map<Unit, number>;
}

export function marchMemory(units: readonly Unit[]): MarchMemory {
  const goals = new Map<Unit, number>();
  const progress = new Map<Unit, Progress>();
  const relook = new Map<Unit, number>();
  const walled = new Map<Unit, number>();
  for (const u of units) {
    const g = lastGoal.get(u);
    if (g !== undefined) goals.set(u, g);
    const q = progressOf.get(u);
    if (q) progress.set(u, { ...q });
    const r = relookAt.get(u);
    if (r !== undefined) relook.set(u, r);
    const w = walledAt.get(u);
    if (w !== undefined) walled.set(u, w);
  }
  return { goals, progress, relook, walled };
}

/** puts back what marchMemory() saved, keyed by the restored units (Game.restore) */
export function putMarchMemory(m: MarchMemory): void {
  for (const [u, g] of m.goals) lastGoal.set(u, g);
  for (const [u, q] of m.progress ?? []) progressOf.set(u, { ...q });
  for (const [u, r] of m.relook ?? []) relookAt.set(u, r);
  for (const [u, w] of m.walled ?? []) walledAt.set(u, w);
}

/** when each unit last looked for its way again, walled off from its next point (followPath);
 * kept outside the world like lastGoal (and saved with it) */
const walledAt = new WeakMap<Unit, number>();
/** a unit walled off from its next point looks for its way again at most this often, s */
const WALLED_AGAIN = 1;

/**
 * Units that look for their way again soon, and when (KAN-169): a bridge on their way fell (they
 * must), or a new road by the way a unit walks or a new bridge where its goal was out of reach or
 * far round (it may be quicker now). Spread over RELOOK_SPREAD steps of RELOOK_STEP seconds by the
 * unit's id, so a road built or a bridge burnt by an army's march costs a few searches a tick, not
 * all of them in one. The time is negative for a unit that must. Kept outside the world like
 * lastGoal (and saved with it).
 */
const relookAt = new WeakMap<Unit, number>();
const RELOOK_SPREAD = 10;
const RELOOK_STEP = 0.1;
/** a unit with no way to its goal looks for one costing at most this many times the straight
 * distance, plus RELOOK_SLACK tiles */
const RELOOK_DETOUR = 3;
const RELOOK_SLACK = 30;

/** u looks for its way again soon (see relookAt): `must` when its way is gone */
export function relookSoon(u: Unit, must = false) {
  const had = relookAt.get(u);
  const at = G.t + 1e-6 + (u.id % RELOOK_SPREAD) * RELOOK_STEP;
  if (had === undefined) relookAt.set(u, must ? -at : at);
  else if (must && had > 0) relookAt.set(u, -had);
}

/**
 * u looks for its way again (a chase to its foe, a march to its destination). One that must takes
 * what it finds (to the point nearest its goal, when that is out of reach now). One that only may
 * looks no dearer than the way it walks (or a fair detour when that falls short of its goal) and
 * keeps what it finds only when it reaches the goal within that, so a goal still out of reach costs
 * the ground round the unit, not the whole land.
 */
function relook(u: Unit, must: boolean) {
  const p = u.path;
  if (!p || !p.length) return;
  if (!must && (u.tgt || !u.dest)) return;
  const end = p[p.length - 1];
  const [gx, gy] = !u.tgt && u.dest ? u.dest : end;
  if (must) {
    u.path = findPath(u.x, u.y, gx, gy);
    return;
  }
  const far = dist(u.x, u.y, gx, gy) * RELOOK_DETOUR + RELOOK_SLACK;
  const reaches = Math.abs(end[0] - gx) <= 0.5 && Math.abs(end[1] - gy) <= 0.5;
  let len = 0;
  let x = u.x;
  let y = u.y;
  for (const [px, py] of p) {
    len += dist(x, y, px, py);
    x = px;
    y = py;
  }
  const q = findPath(u.x, u.y, gx, gy, 0, reaches ? len : far);
  if (q && pathReached()) u.path = q;
}

/**
 * How a unit gets on toward the next corner of its way (KAN-169): the corners left when it was
 * last measured, the nearest it has come to that corner, and how long since it last came nearer.
 * Kept outside the world like lastGoal (and saved with it): a unit sliding back and forth along a
 * building's edge by the shore moves every tick but gets nowhere, and finds its way again.
 */
interface Progress {
  left: number;
  best: number;
  idle: number;
}
const progressOf = new WeakMap<Unit, Progress>();

/** a unit that has come no nearer its next corner for this long finds its way again, seconds */
const NO_PROGRESS = 2;
/** coming this much nearer counts as getting on, tiles */
const GETTING_ON = 0.1;

/** true when u has got nowhere toward its next corner (tx, ty) for NO_PROGRESS seconds */
function noProgress(u: Unit, tx: number, ty: number, left: number, dt: number) {
  const d = dist(u.x, u.y, tx, ty);
  const q = progressOf.get(u);
  if (!q || q.left !== left || d < q.best - GETTING_ON) {
    progressOf.set(u, { left, best: d, idle: 0 });
    return false;
  }
  q.idle += dt;
  if (q.idle < NO_PROGRESS) return false;
  progressOf.delete(u);
  return true;
}

/**
 * u's last group order sent it to the point (x, y) and it has done that march: it stands where the
 * way ended (its place, or a shore short of a goal out of reach), fighting nobody (a fight it was
 * drawn into sends it on along its way again afterwards). The same order again would only find the
 * same way (KAN-169: a bot's stragglers were sent again every time it thought, each one a search
 * across a whole island toward an objective over the water)
 */
export function marchedTo(u: Unit, x: number, y: number) {
  return (
    lastGoal.get(u) === goalKey(inMap(x, MAP_W), inMap(y, MAP_H)) &&
    !u.tgt &&
    !(u.path && u.path.length) &&
    !!u.end
  );
}

/** two exact places closer than this share of the room between ranks count as one */
const CLOSE = 0.8;

/** a unit standing this near its place in the ranks counts as standing in them, tiles */
const SETTLED = 1.2;

/** a unit whose walk is this many seconds longer than the group's middle one is a straggler: it
 * does not set the group's pace (KAN-136) */
const STRAGGLER = 2;

/** the slowest pace a unit is held back to on a group march, a share of its speed */
const MIN_PACE = 0.35;

/** time to walk a path from (x, y) at speed 1, seconds: each leg at the pace of its middle */
function pathTime(x: number, y: number, p: Tile[]) {
  let t = 0;
  for (const [px, py] of p) {
    t += dist(x, y, px, py) / paceAt((x + px) / 2, (y + py) / 2);
    x = px;
    y = py;
  }
  return t;
}

/** a point kept inside the map */
const inMap = (v: number, max: number) =>
  Math.max(0.05, Math.min(max - 0.05, v));

/**
 * Sends units to the point (tx, ty) as one group: they end in ranks across the way they came, the
 * front rank at the target, every unit keeping its side (the left ones stay on the left), and they
 * walk at one pace so the group arrives together instead of trickling in. Each unit still finds its
 * own way, so a group squeezes through a gap and spreads out again behind it.
 */
export function orderMove(
  units: Unit[],
  tx: number,
  ty: number,
  mode?: 'move' | 'amove',
) {
  const px = inMap(tx, MAP_W);
  const py = inMap(ty, MAP_H);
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
  // the whole group was sent to this very point last time and stands in its ranks round it: the
  // order changes nothing, so nobody is shuffled to a new place (KAN-57)
  const goal0 = goalKey(px, py);
  const reach = 3 + Math.sqrt(n * 2) * 0.8;
  if (
    units.every(
      u =>
        lastGoal.get(u) === goal0 &&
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
  // the places given so far
  const ends: Tile[] = [];
  const plan: { u: Unit; end: Tile; path: Tile[] | null; time: number }[] = [];
  /** each unit's place, in the order given */
  const placed: [Unit, Tile][] = [];
  // the group's field from the target (KAN-136). The ranks reach this far from the target: where
  // water or a mountain lies within it, a place there may be across water from the target, and the
  // field tells which. On a march round an obstacle (the probe's search expanded far more than its
  // way is long) the field also reaches back to every unit and guides each one's search.
  const goal = nearestPass(px, py);
  const slotR =
    vecLen(((cols - 1) / 2) * room, (Math.ceil(n / cols) - 1) * room) + 6;
  let guided = false;
  if (goal && n >= GUIDED) {
    let lead = units[0];
    for (const u of units)
      if (dist(u.x, u.y, cx, cy) < dist(lead.x, lead.y, cx, cy)) lead = u;
    const probe = findPath(lead.x, lead.y, goal[0], goal[1]);
    guided = !!probe && lastSearch > probe.length * PROBE_TIMES + PROBE_PLUS;
  }
  // a place reached from the target by a short walk: not on the far bank of a river beside it.
  // The walks from the target are laid out once, as far as the ranks reach (plain lengths, as
  // walkWithin measures), and each place tried is read off them: a target by the water has every
  // place across it tried, hundreds a unit, and a search each was a freeze
  // (a place in plain sight of the target is near whatever the walks say: the field is laid out
  // only once a place out of sight is tried, KAN-182)
  const nearR = slotR * NEAR_TIMES + NEAR_PLUS;
  let nearField = -1;
  const near = (x: number, y: number) => {
    if (!goal) return true;
    if (openLine(goal[0], goal[1], x, y)) return true;
    const cap = dist(x, y, goal[0], goal[1]) * NEAR_TIMES + NEAR_PLUS;
    if (nearField < 0)
      nearField = guideField(goal[0], goal[1], [], 0, nearR, true);
    const f = fieldAt(nearField, x, y);
    // (the field's walk goes through the middles of the mesh's portals: a little longer than the
    // way pulled tight)
    if (f >= 0 && f <= cap * NEAR_LOOSE) return true;
    if (f >= 0 || cap <= nearR) return openLine(goal[0], goal[1], x, y);
    return walkWithin(goal[0], goal[1], x, y, cap);
  };
  const stand = (x: number, y: number) => dry(x, y) && near(x, y);
  // a group ordered onto its own spot: each place goes to the unit standing nearest to it, so units
  // already in their places stay put (KAN-57)
  const free = onSpot ? [...units].sort((a, b) => a.id - b.id) : [];
  const gap = room * CLOSE;
  for (let r = 0; r * cols < n; r++) {
    const rank = sorted
      .slice(r * cols, r * cols + cols)
      .sort((a, b) => side(a) - side(b) || a.id - b.id);
    for (let c = 0; c < rank.length; c++) {
      let u = rank[c];
      const lat = (c - (rank.length - 1) / 2) * room;
      let ex = inMap(px + ax * lat - dx * r * room, MAP_W);
      let ey = inMap(py + ay * lat - dy * r * room, MAP_H);
      // a squad's place keeps clear of the shore, so its soldiers and its ring stand off the water
      // (KAN-168)
      const squad = u.n > 1;
      const fits = (x: number, y: number) =>
        stand(x, y) && (!squad || onLand(x, y, SQUAD_CLEAR));
      // its place falls on water, a bridge's planks, a mountain, a mate's place or across water from
      // the target (KAN-136): the nearest free place that fits (a unit standing on a bridge's single
      // file would bar it, KAN-59)
      if (!fits(ex, ey) || ends.some(([x, y]) => dist(x, y, ex, ey) < gap)) {
        const spot =
          freeSpot(ex, ey, ends, gap, fits) ||
          freeSpot(ex, ey, ends, gap, stand) ||
          freeSpot(ex, ey, ends, gap, dry) ||
          freeSpot(ex, ey, ends, gap, walkable);
        if (spot) [ex, ey] = spot;
      }
      ends.push([ex, ey]);
      let end: Tile = [ex, ey];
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
      placed.push([u, end]);
    }
  }
  // the group's field (made after the places: it takes the near field's room)
  const field =
    goal && guided
      ? guideField(
          goal[0],
          goal[1],
          units.map((u): [number, number] => [u.x, u.y]),
          GUIDE_SLACK,
          nearR,
        )
      : 0;
  for (const [u, end] of placed) {
    const path = findPath(u.x, u.y, end[0], end[1], guided ? field : 0);
    plan.push({
      u,
      end,
      path,
      time: path ? pathTime(u.x, u.y, path) / UNITS[u.type].speed : 0,
    });
  }
  // one pace for the group: the unit with the longest walk for its speed sets the time (a road
  // or a forest on its way counted in), so the ranks reach their places together. A unit behind
  // the rest (its walk over STRAGGLER seconds longer than the group's middle one) does not set it:
  // it walks at full speed and catches up (KAN-136). And nobody outruns the group's slowest kind of
  // unit (a wagon: the troops keep within its reach even when it is the one behind).
  const times = plan.map(q => q.time).sort((a, b) => a - b);
  const middle = times.length ? times[(times.length - 1) >> 1] : 0;
  const limit = middle + STRAGGLER;
  let time = 0;
  for (const q of plan) if (q.time <= limit) time = Math.max(time, q.time);
  let slowest = Infinity;
  for (const u of units) slowest = Math.min(slowest, UNITS[u.type].speed);
  for (const u of units) lastGoal.set(u, goal0);
  for (const { u, end, path, time: own } of plan) {
    u.path = path;
    u.dest = [end[0], end[1]];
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
 * Shift+click (KAN-61): the point (tx, ty) goes after the points the units already march to. Each
 * unit keeps its place in the group: its spot there is the point plus where it stands (or ends) now
 * from the group's middle. A group with nowhere to go yet gets a plain order instead.
 */
export function queueMove(
  units: Unit[],
  tx: number,
  ty: number,
  mode?: 'move' | 'amove',
) {
  tx = inMap(tx, MAP_W);
  ty = inMap(ty, MAP_H);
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
    if (u.dest) return [u.dest[0], u.dest[1]];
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
    const x = inMap(tx + at[i][0] - cx, MAP_W);
    const y = inMap(ty + at[i][1] - cy, MAP_H);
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
  let end: Tile = [w.x, w.y];
  if (!walkable(end[0], end[1])) {
    const s = freeSpot(end[0], end[1], [], 0, walkable);
    if (s) end = s;
  }
  if (overWater(end[0], end[1])) end = onLane(end[0], end[1]) || end;
  if (w.mode === 'move') partingBlows(u);
  u.path = findPath(u.x, u.y, end[0], end[1]);
  u.dest = [end[0], end[1]];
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
  u.path = findPath(u.x, u.y, t.x, t.y);
  u.dest = [t.x, t.y];
  u.end = null;
  u.gsp = 1;
}

/** a unit wades at this share of its pace */
const WADE = 0.5;
/** a unit shut in a footprint looks this far round it for a spot to step out to, tiles */
const WADE_LOOK = 2;

/**
 * A unit left in the water (its bridge burnt or gone from under it) wades to the nearest shore at
 * half its pace and does nothing else meanwhile: it neither drowns nor stays stuck. Once ashore it
 * walks on to where it was going. Returns false when the unit stands on walkable ground.
 */
export function wade(u: Unit, speed: number, dt: number): boolean {
  if (walkable(u.x, u.y)) return false;
  // put down inside a building's footprint (hired, summoned or shoved there): out of it first, to
  // the nearest point it may stand on (not straight away from the building: a mountain or the
  // water may be there)
  let s: Tile | null = null;
  const inB = buildingAt(u.x, u.y, BODY);
  if (inB) {
    // straight out from its centre when the ground there is free (a fixed aim: it never turns
    // back and forth between two free spots), else the first free spot round it
    const dx = u.x - inB.x;
    const dy = u.y - inB.y;
    const l = vecLen(dx, dy) || 1;
    const r = footprint(inB) + BODY + 0.05;
    const ox = inB.x + (dx / l) * r;
    const oy = inB.y + (dy / l) * r;
    if (walkable(ox, oy)) s = [ox, oy];
    else {
      // the free spot nearest to that straight way out (KAN-169: the first free one round the unit
      // changed as it moved, and in a gap between a building and the shore it waded back and forth
      // between two of them)
      let best = Infinity;
      for (const [sx, sy] of SPOTS) {
        if (sx * sx + sy * sy > WADE_LOOK * WADE_LOOK) break;
        const px = u.x + sx;
        const py = u.y + sy;
        const d = sq(px - ox) + sq(py - oy);
        if (d < best && walkable(px, py)) {
          best = d;
          s = [px, py];
        }
      }
    }
  }
  if (!s) s = nearestPass(u.x, u.y, 20);
  if (!s) return true;
  const dx = s[0] - u.x;
  const dy = s[1] - u.y;
  const d = vecLen(dx, dy);
  // (a little past the edge, so the unit ends on the ground and not on its very line)
  const st = Math.min(speed * WADE * dt, d + 0.05);
  if (d > 1e-4) {
    u.x += (dx / d) * st;
    u.y += (dy / d) * st;
    unitMoved(u);
    u.ang = detAtan2(dy, dx);
    turn(u, dx / d, dy / d);
  }
  u.mv = 1;
  // ashore: on to where it was going, if its way was lost in the water
  if (walkable(u.x, u.y) && !u.tgt && u.dest && !(u.path && u.path.length))
    u.path = findPath(u.x, u.y, u.dest[0], u.dest[1]);
  return true;
}
