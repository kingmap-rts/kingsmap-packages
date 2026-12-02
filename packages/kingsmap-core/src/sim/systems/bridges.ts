/**
 * Bridges: where a road between two posts crosses water the map draws a bridge, and troops walk
 * it. Whose road it is does not matter: a bridge is a bridge, a foe can cross it too (and attack
 * over it). It stands while its road does and is not burning; a road only blocked (by troops on
 * it, or by a hostile kingdom's land) keeps its bridge, so troops fighting on a bridge never drop
 * into the water because they outnumber the other side.
 *
 * A bridge is a line (KAN-169): its lane, the middle line of its planks from the land on one bank
 * to the land on the other (roads.ts: bridgeLanes, measured on the same smooth water the map
 * paints). Troops stand on it within STRIP of that line; the water beside it is no ground at all,
 * so nobody steps on or off a bridge across its side: the only way on is along it, at its ends
 * where the strip meets the walkable land (navmesh.ts). No tiles, no bans, no pulling back onto
 * the line: one shape for walking, standing and fighting.
 */
import type { Link, Match, Unit } from '../world/types';
import { MAP_H, MAP_W } from '../config/map';
import { G, matchState, terrainMap } from '../state';
import { sq } from '../util/geometry';
import { inField } from '../world/field';
import {
  navOf,
  nearestPoly,
  sampleClear,
  NAV_R,
  waterOf,
} from '../world/navmesh';
import { relookSoon } from './movement';
import { bridgeLanes } from './roads';
import { hostile } from './diplomacy';

/** does the bridge of this road stand? (while the road is there and not burning) */
export const bridgeStands = (l: Link) => (G.sab.get(l.key) || 0) <= G.t;

/** a unit's or a soldier's centre stays this close to its bridge's middle line, tiles */
export const STRIP = 0.22;

/** a landing reaches at most this far from a lane's end to the ground troops stand on, tiles */
const LANDING_REACH = 1.5;

/** a path walked this many times longer than the straight way is a detour (a new bridge may help) */
const DETOUR = 1.25;

export interface Lanes {
  /** x0, y0, x1, y1 of every lane of the standing bridges, tiles */
  ends: number[];
  /** tile → the lanes (index into ends / 4) that pass within reach of it (a lookup, not terrain) */
  at: Map<number, number[]>;
  /** where the water under every lane begins and ends: w0, w1 along it from (x0, y0), tiles */
  wet: number[];
  /** the standing roads with bridges, as their keys: what the lanes were built from */
  sig: string;
  /**
   * landings, x0, y0, x1, y1 each: where a lane's end lies on land too narrow to stand on (the tip
   * of a spit, a post at the water's very edge), the planks run on from that end to the nearest
   * ground troops stand on, so the bridge is always reached from the land at its ends
   */
  land?: number[];
}
const lanesOf = new WeakMap<Match, Lanes>();

/** the lanes indexed for a match, to save with it (Game.snapshot, KAN-106) */
export const lanesState = (m: Match): Lanes | undefined => lanesOf.get(m);

/** gives a restored match the lanes saved with it (Game.restore) */
export function putLanes(m: Match, l: Lanes): void {
  lanesOf.set(m, l);
}

/** forgets the active match's lanes (the terrain changed under them: see terrainChanged) */
export const forgetLanes = () => lanesOf.delete(matchState);

/** the lanes of a standing road's bridges (none when it crosses no water) */
const lanesOfLink = (l: Link) =>
  bridgeLanes(terrainMap, l.a.x, l.a.y, l.b.x, l.b.y);

/** the keys of the standing roads that have bridges, in the links' order */
function standing(): string {
  const keys: string[] = [];
  for (const l of G.links)
    if (bridgeStands(l) && lanesOfLink(l).length) keys.push(l.key);
  return keys.join('|');
}

/** the lanes of the bridges as they stand: from the same links on every client */
function indexLanes(sig: string): Lanes {
  const ends: number[] = [];
  const at = new Map<number, number[]>();
  const water = waterOf(terrainMap);
  for (const l of G.links) {
    if (!bridgeStands(l)) continue;
    const ls = lanesOfLink(l);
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
            const tx = Math.floor(x + ox);
            const ty = Math.floor(y + oy);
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
      if (!inField(water, x, y)) continue;
      const t = (len * j) / n;
      if (t < w0) w0 = t;
      if (t > w1) w1 = t;
    }
    wet.push(w0, w1);
  }
  // landings: from an end with no ground to stand on near the line, on to the nearest ground
  const land: number[] = [];
  for (let id = 0; id < ends.length / 4; id++)
    for (const e of [0, 1]) {
      const m = navOf(terrainMap);
      const ex = ends[id * 4 + e * 2];
      const ey = ends[id * 4 + e * 2 + 1];
      const [x0, y0, x1, y1] = ends.slice(id * 4, id * 4 + 4);
      const len = Math.sqrt(sq(x1 - x0) + sq(y1 - y0)) || 1;
      // the lane's run on the land at this end: is any of it ground to stand on
      const from = e === 0 ? 0 : wet[id * 2 + 1];
      const to = e === 0 ? wet[id * 2] : len;
      let stands = false;
      for (let t = from; t <= to && !stands; t += 0.05) {
        const x = x0 + ((x1 - x0) * t) / len;
        const y = y0 + ((y1 - y0) * t) / len;
        stands = sampleClear(m, x, y) >= NAV_R - 0.05;
      }
      if (stands) continue;
      const near = nearestPoly(m, ex, ey, LANDING_REACH);
      if (!near) continue;
      // over the painted land only: never across a bit of water to some other shore
      const n = Math.max(
        1,
        Math.ceil(Math.sqrt(sq(near.x - ex) + sq(near.y - ey)) / 0.05),
      );
      let dry = true;
      for (let k = 0; k <= n && dry; k++)
        dry = !inField(
          water,
          ex + ((near.x - ex) * k) / n,
          ey + ((near.y - ey) * k) / n,
        );
      if (dry) land.push(ex, ey, near.x, near.y);
    }
  const lanes: Lanes = { ends, at, wet, sig, land };
  lanesOf.set(matchState, lanes);
  return lanes;
}

/** the active match's lanes (indexed on the first look, or after a restore without them) */
function lanes(): Lanes {
  return lanesOf.get(matchState) || indexLanes(standing());
}

/** length of a polyline walked from (x, y) */
function pathLen(x: number, y: number, p: readonly (readonly number[])[]) {
  let l = 0;
  for (const [px, py] of p) {
    l += Math.sqrt(sq(px - x) + sq(py - y));
    x = px;
    y = py;
  }
  return l;
}

/** does the polyline from (x, y) along p pass over one of the lanes `ids` of L */
function crosses(
  L: Lanes,
  ids: Set<number>,
  x: number,
  y: number,
  p: readonly (readonly number[])[],
) {
  for (const [px, py] of p) {
    const n = Math.max(1, Math.ceil(Math.sqrt(sq(px - x) + sq(py - y)) / 0.25));
    for (let i = 1; i <= n; i++) {
      const qx = x + ((px - x) * i) / n;
      const qy = y + ((py - y) * i) / n;
      const near = nearestLaneIn(L, qx, qy);
      if (near && ids.has(near.id) && near.d <= STRIP + 0.1) return true;
    }
    x = px;
    y = py;
  }
  return false;
}

/**
 * Lays the bridges of the standing roads (after the road network is recomputed). When one falls,
 * everyone whose way crosses it finds another; when one is built, everyone who could not reach
 * their goal or walks a long way round looks again (it may be shorter now).
 */
export function updateBridges() {
  const sig = standing();
  const old = lanesOf.get(matchState);
  if (old && old.sig === sig) return;
  const before = old || indexLanes('');
  const now = indexLanes(sig);
  matchState.mapRev++;
  // which lanes of the old index are gone, and is any new
  const key = (L: Lanes, id: number) =>
    L.ends
      .slice(id * 4, id * 4 + 4)
      .map(v => v.toFixed(4))
      .join(',');
  const nowKeys = new Set<string>();
  for (let id = 0; id < now.ends.length / 4; id++) nowKeys.add(key(now, id));
  const oldKeys = new Set<string>();
  const gone = new Set<number>();
  for (let id = 0; id < before.ends.length / 4; id++) {
    const k = key(before, id);
    oldKeys.add(k);
    if (!nowKeys.has(k)) gone.add(id);
  }
  let built = false;
  for (const k of nowKeys) if (!oldKeys.has(k)) built = true;
  for (const u of G.units) {
    if (u.dead || !u.path || !u.path.length) continue;
    const end = u.path[u.path.length - 1];
    // a chase heads for the foe (the path's end), a march for its destination
    const [gx, gy] = !u.tgt && u.dest ? u.dest : end;
    // (its way crossed a fallen bridge: it looks for another soon, the units spread over the
    // ticks, movement.ts: relookSoon)
    if (gone.size > 0 && crosses(before, gone, u.x, u.y, u.path)) {
      relookSoon(u, true);
      continue;
    }
    if (!built) continue;
    // a new bridge: one whose goal was out of reach or who walks far round looks again soon (it
    // may be nearer now; movement.ts: relookSoon spreads them over the ticks)
    if (
      Math.abs(end[0] - gx) > 0.5 ||
      Math.abs(end[1] - gy) > 0.5 ||
      pathLen(u.x, u.y, u.path) >
        Math.sqrt(sq(u.x - gx) + sq(u.y - gy)) * DETOUR + 2
    )
      relookSoon(u);
  }
}

/** where (x, y) projects onto the lane `id`: how far along it, how far off it, and its direction */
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
  return { t, off, ux, uy, len };
}

/** the point of the nearest lane of L to (x, y) and how far off it (x, y) lies, or null if none is near */
function nearestLaneIn(L: Lanes, x: number, y: number) {
  if (x < 0 || y < 0 || x >= MAP_W || y >= MAP_H) return null;
  const ids = L.at.get(Math.floor(y) * MAP_W + Math.floor(x));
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

/** the nearest lane of the active match to (x, y) (see nearestLaneIn) */
const nearestLane = (x: number, y: number) => nearestLaneIn(lanes(), x, y);

/** (x, y) stands on a standing bridge's planks: within STRIP of its middle line, between its ends,
 * or on a landing */
export function onStrip(x: number, y: number) {
  if (!G || !G.links) return false;
  const L = lanes();
  const n = nearestLaneIn(L, x, y);
  if (n && !n.end && n.d <= STRIP) return true;
  const land = L.land;
  if (land)
    for (let i = 0; i < land.length; i += 4) {
      const ax = land[i];
      const ay = land[i + 1];
      const dx = land[i + 2] - ax;
      const dy = land[i + 3] - ay;
      const l2 = dx * dx + dy * dy;
      let t = l2 ? ((x - ax) * dx + (y - ay) * dy) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      if (sq(ax + dx * t - x) + sq(ay + dy * t - y) <= STRIP * STRIP)
        return true;
    }
  return false;
}

/** (x, y) stands over the water: off the walkable land, on a bridge's planks */
export const overWater = (x: number, y: number) =>
  onStrip(x, y) && sampleClear(navOf(terrainMap), x, y) < NAV_R - 0.05;

/**
 * Where to head for the point (x, y) (a place in the ranks, a queued point): on a bridge's planks,
 * the nearest point of its middle line; null anywhere else
 */
export function onLane(x: number, y: number): [number, number] | null {
  if (!overWater(x, y)) return null;
  const n = nearestLane(x, y);
  return n ? [n.x, n.y] : null;
}

/**
 * The way along the bridge at (x, y) (over its water): the unit vector of its middle line, or null
 * off a bridge's water
 */
export function laneDir(x: number, y: number): [number, number] | null {
  if (!overWater(x, y)) return null;
  const n = nearestLane(x, y);
  if (!n) return null;
  const p = laneAt(lanes(), n.id, x, y);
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

/**
 * Mates pass through each other on a bridge (KAN-59): on its single file nobody can step aside, so
 * a mate standing on it (fighting, or left there), a slower one ahead, or one coming the other way
 * would otherwise bar the file for good. It holds when either of the two stands on the planks
 * (onPlanks), so one still on the bank by the bridge's end does not bar one already on it either.
 * Foes still meet.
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
 * Does (x, y) stand in a bridge's file: on its planks, or on the land its middle line runs onto at
 * both ends (where troops line up). Two mates meeting there pass through each other: in the file
 * nobody can step aside.
 */
export function onPlanks(x: number, y: number) {
  const n = nearestLane(x, y);
  return !!n && n.d <= IN_FILE;
}

/** a point this close to the line of a bridge's lane lies on it (a side spot of a foe on it), tiles */
const ON_SIDE = 0.35;

/** does (x, y) lie on the line (run on past its ends) of the bridge at (bx, by) (over its water) */
export function onLineOf(bx: number, by: number, x: number, y: number) {
  if (!overWater(bx, by)) return false;
  const n = nearestLane(bx, by);
  if (!n) return false;
  return laneAt(lanes(), n.id, x, y).off <= ON_SIDE;
}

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
  if (!n || n.d > LANDING_ON || n.end) return null;
  const p = laneAt(lanes(), n.id, x, y);
  const c = p.ux * hx + p.uy * hy;
  if (Math.abs(c) < LANDING_ALONG) return null;
  return c < 0 ? [-p.ux, -p.uy] : [p.ux, p.uy];
}

/** a unit this close to a bridge's file (its lane, on or off the planks) is by the bridge, tiles */
const BY_FILE = 2;

/**
 * Does (x, y) stand by a bridge's file: within BY_FILE of a lane. Mates there are shoved apart
 * gently, never thrown (two who passed through each other in the file part as they step off it,
 * KAN-166).
 */
export function byFile(x: number, y: number) {
  const n = nearestLane(x, y);
  return !!n && n.d <= BY_FILE;
}

/**
 * Where a body at (x, y) gets onto the bridge whose planks (ux, uy) stands on: the end of that
 * bridge's lane nearer to it, or the land end of that end's landing. Null when (ux, uy) is on no
 * bridge.
 */
export function wayOnto(
  ux: number,
  uy: number,
  x: number,
  y: number,
): [number, number] | null {
  const L = lanes();
  const n = nearestLaneIn(L, ux, uy);
  if (!n || n.d > STRIP + 0.1) return null;
  const e = L.ends;
  const i = n.id * 4;
  const d0 = sq(e[i] - x) + sq(e[i + 1] - y);
  const d1 = sq(e[i + 2] - x) + sq(e[i + 3] - y);
  const [ex, ey] = d0 <= d1 ? [e[i], e[i + 1]] : [e[i + 2], e[i + 3]];
  const land = L.land ?? [];
  for (let k = 0; k < land.length; k += 4)
    if (land[k] === ex && land[k + 1] === ey) return [land[k + 2], land[k + 3]];
  return [ex, ey];
}

/** the lanes of the standing bridges with their landings (for the ways between the mesh's pieces) */
export const laneGeometry = (): Lanes => lanes();

/**
 * Where (x, y) stands on the planks: on lane `id`, `t` along it from its first end; or on landing
 * `land` (an index into Lanes.land / 4); null off them
 */
export function plankAt(
  x: number,
  y: number,
): { id: number; t: number } | { land: number } | null {
  if (!G || !G.links) return null;
  const L = lanes();
  const n = nearestLaneIn(L, x, y);
  if (n && !n.end && n.d <= STRIP)
    return { id: n.id, t: laneAt(L, n.id, x, y).t };
  const land = L.land ?? [];
  for (let i = 0; i < land.length; i += 4) {
    const ax = land[i];
    const ay = land[i + 1];
    const dx = land[i + 2] - ax;
    const dy = land[i + 3] - ay;
    const l2 = dx * dx + dy * dy;
    let k = l2 ? ((x - ax) * dx + (y - ay) * dy) / l2 : 0;
    k = k < 0 ? 0 : k > 1 ? 1 : k;
    if (sq(ax + dx * k - x) + sq(ay + dy * k - y) <= STRIP * STRIP)
      return { land: i / 4 };
  }
  return null;
}

/** the lanes of the standing bridges, x0, y0, x1, y1 each (for the ways between the mesh's pieces) */
export const laneEnds = (): readonly number[] => lanes().ends;
