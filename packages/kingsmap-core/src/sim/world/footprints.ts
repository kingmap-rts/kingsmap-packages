/**
 * Buildings' footprints and the clearings round them (KAN-169): no tiles. A building is a circle
 * (config: FOOTPRINT) round its centre (b.x, b.y); troops never stand inside one, nothing is built
 * into one, and the forest within its clearing (World.clearings) is cut: plain ground for pace and
 * yield, no trees on the map. The live footprints are filed by 4-tile buckets, filed again when the
 * buildings change (buildingsChanged).
 */
import type { Building } from './types';
import { BODY, CLEARING, FOOTPRINT } from '../config/buildings';
import { G, matchState, terrainMap } from '../state';
import { bridgeLanes, roadRoute } from '../systems/roads';
import { detCos, detSin, sq } from '../util/geometry';
import { NAV_R, navOf, sampleClear } from './navmesh';

/** a building's footprint radius, tiles (a post's by its specialisation) */
export const footprint = (b: Building) =>
  b.type === 'hq' ? FOOTPRINT.hq : FOOTPRINT[b.spec ?? 'depot'];

/** the widest pad a look by bucket answers (buildingAt): a wider one looks at every building */
const PAD_MAX = 2;

/** the bucket of a point (4 tiles a side) */
const key = (x: number, y: number) =>
  (Math.floor(y / 4) + 1) * 4096 + Math.floor(x / 4) + 1;

let filedFor: Building[] | null = null;
let filedCount = -1;
let filed = new Map<number, Building[]>();
/** where each filed building stands in G.buildings: what breaks a tie in buildingAcross */
let filedOrder = new Map<Building, number>();
/** what was filed, building by building: G.buildings as it was then, and each one's x, y,
 * footprint and whether it stood (1) or had fallen (0), four numbers a building */
const filedAs: Building[] = [];
let filedLen = 0;
let filedVals = new Float64Array(64);
/** counts the times the footprints were filed: what is built from them (the road nodes) is rebuilt
 * when it moves on */
let rev = 0;
let filedSig = 0;

/** the buildings changed (built, specialised, fallen): file their footprints again on the next look */
export function buildingsChanged() {
  filedFor = null;
}

/**
 * Files the footprints again on the next look if any building changed since they were filed in a
 * way the simulation does not tell (buildingsChanged): moved, resized or felled by hand, as a test
 * or the scene sandbox does, or swapped for another. A walk over the buildings comparing a few
 * numbers each (Game calls it on every entry): far cheaper than filing them all again (KAN-181).
 */
export function buildingsMovedByHand() {
  const bs = G?.buildings;
  if (!bs || filedFor !== bs || filedCount !== bs.length) return;
  if (filedLen !== bs.length) {
    filedFor = null;
    return;
  }
  for (let i = 0; i < bs.length; i++) {
    const b = bs[i];
    const o = i * 4;
    if (
      b !== filedAs[i] ||
      b.x !== filedVals[o] ||
      b.y !== filedVals[o + 1] ||
      footprint(b) !== filedVals[o + 2] ||
      (b.dead ? 0 : 1) !== filedVals[o + 3]
    ) {
      filedFor = null;
      return;
    }
  }
}

/** the footprints' revision (see rev): equal while they stay the same */
export function footprintsRev() {
  index();
  return rev;
}

function index() {
  const bs = G.buildings;
  if (filedFor === bs && filedCount === bs.length) return filed;
  filed = new Map();
  filedOrder = new Map();
  // what the footprints are (their centres and sizes): the revision moves on only when it changes
  let sig = 0;
  if (filedVals.length < bs.length * 4)
    filedVals = new Float64Array(Math.max(bs.length * 8, 64));
  filedLen = bs.length;
  for (let i = 0; i < bs.length; i++) {
    const b = bs[i];
    filedAs[i] = b;
    filedVals[i * 4] = b.x;
    filedVals[i * 4 + 1] = b.y;
    filedVals[i * 4 + 2] = footprint(b);
    filedVals[i * 4 + 3] = b.dead ? 0 : 1;
    if (b.dead) continue;
    filedOrder.set(b, i);
    sig = (Math.imul(sig, 31) + Math.floor(b.x * 64)) | 0;
    sig = (Math.imul(sig, 31) + Math.floor(b.y * 64)) | 0;
    sig = (Math.imul(sig, 31) + Math.floor(footprint(b) * 64)) | 0;
    // filed under every bucket a padded look may reach it from
    const r = footprint(b) + PAD_MAX;
    for (let y = Math.floor((b.y - r) / 4); y <= Math.floor((b.y + r) / 4); y++)
      for (
        let x = Math.floor((b.x - r) / 4);
        x <= Math.floor((b.x + r) / 4);
        x++
      ) {
        const k = (y + 1) * 4096 + x + 1;
        const a = filed.get(k);
        if (a) a.push(b);
        else filed.set(k, [b]);
      }
  }
  filedFor = bs;
  filedCount = bs.length;
  if (sig !== filedSig) rev++;
  filedSig = sig;
  return filed;
}

/** the live building whose footprint (grown by `pad`) holds (x, y), or null */
export function buildingAt(x: number, y: number, pad = 0): Building | null {
  if (!G || !G.buildings) return null;
  const all = index();
  for (const b of pad > PAD_MAX ? G.buildings : (all.get(key(x, y)) ?? [])) {
    if (b.dead) continue;
    const r = footprint(b) + pad;
    const dx = x - b.x;
    const dy = y - b.y;
    if (dx * dx + dy * dy < r * r) return b;
  }
  return null;
}

/** the live building nearest to (x, y) whose footprint lies within `reach` of it, or null */
export function buildingNear(x: number, y: number, reach: number) {
  let best: Building | null = null;
  let bd = Infinity;
  for (const b of G.buildings) {
    if (b.dead) continue;
    const d =
      Math.sqrt((x - b.x) * (x - b.x) + (y - b.y) * (y - b.y)) - footprint(b);
    if (d <= reach && d < bd) {
      bd = d;
      best = b;
    }
  }
  return best;
}

/** clears the ground round a building: its footprint and CLEARING beyond (World.clearings) */
export function clearRound(b: Building) {
  G.clearings.push(b.x, b.y, footprint(b) + CLEARING);
}

/** is (x, y) in a clearing (the forest there is cut) */
export function cleared(x: number, y: number) {
  const c = G && G.clearings;
  if (!c || !c.length) return false;
  for (const i of clearIndex(c).get(key(x, y)) ?? []) {
    const dx = x - c[i];
    const dy = y - c[i + 1];
    if (dx * dx + dy * dy < c[i + 2] * c[i + 2]) return true;
  }
  return false;
}

/** the clearings filed by the 4-tile buckets they reach (offsets into the list), per list and length */
let clearFor: readonly number[] | null = null;
let clearLen = -1;
let clearFiled = new Map<number, number[]>();
function clearIndex(c: readonly number[]) {
  if (c === clearFor && c.length === clearLen) return clearFiled;
  clearFiled = new Map();
  for (let i = 0; i < c.length; i += 3) {
    const r = c[i + 2];
    for (
      let y = Math.floor((c[i + 1] - r) / 4);
      y <= Math.floor((c[i + 1] + r) / 4);
      y++
    )
      for (
        let x = Math.floor((c[i] - r) / 4);
        x <= Math.floor((c[i] + r) / 4);
        x++
      ) {
        const k = (y + 1) * 4096 + x + 1;
        const a = clearFiled.get(k);
        if (a) a.push(i);
        else clearFiled.set(k, [i]);
      }
  }
  clearFor = c;
  clearLen = c.length;
  return clearFiled;
}

/**
 * The live building whose footprint (grown by `pad`) the straight bit (ax, ay)-(bx, by) cuts
 * nearest its start, with how far along (0..1) the bit comes nearest its centre; a footprint that
 * already holds the start does not count (the walker steps out of it on its own)
 */
export function buildingAcross(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  pad: number,
  skip?: ReadonlySet<Building>,
): { b: Building; t: number } | null {
  if (!G || !G.buildings) return null;
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let best: Building | null = null;
  let bestT = 0;
  // the nearest cut along the bit; a tie goes to the building first in G.buildings, as a walk
  // over them all in order would find it
  const look = (b: Building, order: number) => {
    if (b.dead || skip?.has(b)) return;
    const r = footprint(b) + pad;
    if (sq(ax - b.x) + sq(ay - b.y) < r * r) return;
    let t = l2 ? ((b.x - ax) * dx + (b.y - ay) * dy) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    if (sq(ax + dx * t - b.x) + sq(ay + dy * t - b.y) >= r * r) return;
    if (
      !best ||
      t < bestT ||
      (t === bestT &&
        b !== best &&
        (order < 0 ? filedOrder.get(b)! : order) < filedOrder.get(best)!)
    ) {
      best = b;
      bestT = t;
    }
  };
  const bs = G.buildings;
  const X0 = Math.floor(Math.min(ax, bx) / 4);
  const X1 = Math.floor(Math.max(ax, bx) / 4);
  const Y0 = Math.floor(Math.min(ay, by) / 4);
  const Y1 = Math.floor(Math.max(ay, by) / 4);
  if (pad > PAD_MAX || (X1 - X0 + 1) * (Y1 - Y0 + 1) > bs.length) {
    // a wide pad (not filed for) or a bit across more buckets than there are buildings: each in turn
    index();
    for (let i = 0; i < bs.length; i++) look(bs[i], i);
  } else {
    // only the buckets of the bit's box: a building is filed under every bucket within
    // footprint + PAD_MAX of its centre, so the bucket of the bit's point nearest it holds it (a
    // building met twice gives the same t and keeps the same winner)
    const all = index();
    for (let y = Y0; y <= Y1; y++)
      for (let x = X0; x <= X1; x++) {
        const a = all.get((y + 1) * 4096 + x + 1);
        if (a) for (const b of a) look(b, -1);
      }
  }
  return best ? { b: best, t: bestT } : null;
}

/** a road leaves a building through a gate this wide each side of its line, tiles */
const GATE_HALF = 0.45;

/** each building's gates: the bits of its roads inside its footprint (x0, y0, x1, y1 each) */
let gates = new Map<Building, number[]>();
/** the buildings whose yard is a way through (yardIsWay), found with their gates */
let throughYard = new Set<Building>();
let gatesFor = '';

/** a road's bridge starts by its post when a lane's end lies within this much past the post's
 * footprint and a body's room, tiles (a lane runs on 0.8 onto the land: roads.ts, LANDING) */
const BRIDGE_BY = 1.2;

/**
 * Does the bridge of a road from building b start right by it (a lane's end within BRIDGE_BY past
 * R of its centre): a post on the shore, whose yard may be the only way onto the planks
 */
function bridgeBy(
  b: Building,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  R: number,
) {
  const ls = bridgeLanes(terrainMap, ax, ay, bx, by);
  const reach = sq(R + BRIDGE_BY);
  for (let i = 0; i < ls.length; i += 2)
    if (sq(ls[i] - b.x) + sq(ls[i + 1] - b.y) <= reach) return true;
  return false;
}

/** points round a ring, cos and sin each (worked out once, deterministic) */
const RING: readonly (readonly [number, number])[] = Array.from(
  { length: 24 },
  (_, k) => [detCos((k * Math.PI) / 12), detSin((k * Math.PI) / 12)] as const,
);

/**
 * Does building b plug a passage: round its footprint, a body's room out (R), the ground breaks
 * into two or more stretches (a post across a neck of land, between a lake and a mountain), so the
 * way from one side to the other is through its yard or not near at all
 */
function plugs(b: Building, R: number) {
  const m = navOf(terrainMap);
  const free = RING.map(
    ([c, s]) => sampleClear(m, b.x + c * R, b.y + s * R) >= NAV_R - 0.05,
  );
  let runs = 0;
  for (let k = 0; k < free.length; k++)
    if (free[k] && !free[(k + free.length - 1) % free.length]) runs++;
  return runs >= 2;
}

/**
 * Is building b's yard a way through: a road's bridge starts right by it (on the shore, the planks
 * may leave the land no room round the yard), or it plugs a passage. Anywhere else troops walk
 * round a post, never into its yard by a road and out at its back (KAN-213).
 */
function yardIsWay(b: Building, R: number) {
  if (plugs(b, R)) return true;
  for (const l of G.links)
    if ((l.a === b || l.b === b) && bridgeBy(b, l.a.x, l.a.y, l.b.x, l.b.y, R))
      return true;
  return false;
}

/** the straight bits of building b's roads from its centre out of its footprint (and BODY beyond),
 * and, where its yard is a way through (yardIsWay), each one's run straight back out the other side */
function gatesOf(b: Building): number[] {
  const at = matchState.mapRev + ':' + footprintsRev();
  if (at !== gatesFor) {
    gates = new Map();
    throughYard = new Set();
    gatesFor = at;
  }
  let g = gates.get(b);
  if (g) return g;
  g = [];
  const R = footprint(b) + BODY + 0.1;
  const through = yardIsWay(b, R);
  if (through) throughYard.add(b);
  for (const l of G.links) {
    if (l.a !== b && l.b !== b) continue;
    const route = roadRoute(terrainMap, [l.a.x, l.a.y], [l.b.x, l.b.y]);
    const pts = l.a === b ? route : route.slice().reverse();
    // and straight on through the yard and out at its back, only where the yard is a way through
    // (yardIsWay): any other road ends in the yard, nobody walks in by it and out at the back
    if (through) {
      const dx = pts[1][0] - b.x;
      const dy = pts[1][1] - b.y;
      const dl = Math.sqrt(dx * dx + dy * dy) || 1;
      g.push(b.x, b.y, b.x - (dx / dl) * R * 1.2, b.y - (dy / dl) * R * 1.2);
    }
    for (let i = 1; i < pts.length; i++) {
      g.push(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
      if (sq(pts[i][0] - b.x) + sq(pts[i][1] - b.y) >= R * R) break;
    }
  }
  gates.set(b, g);
  return g;
}

/**
 * Is (x, y) in the yard of a building whose yard is no way through (yardIsWay): inside its
 * footprint, where a road only passes through or ends. The way-finding joins no road node there to
 * the open ground round it, so nobody walks into a post by its road and back out again (KAN-213);
 * a post a bridge starts by, or one across a neck of land, keeps its yard open.
 */
export function inShutYard(x: number, y: number) {
  const b = buildingAt(x, y);
  if (!b) return false;
  gatesOf(b);
  return !throughYard.has(b);
}

/** what of building b closes ground: its centre, footprint and gates (equal while they stay) */
export const shutKey = (b: Building) =>
  b.x + ',' + b.y + ',' + footprint(b) + ':' + gatesOf(b).join();

/**
 * Is (x, y), inside building b's footprint, in one of its gates: on a road through it. Roads run
 * from post to post through their yards, so troops pass a post along its roads (a bridge's planks
 * may start right by a post on the shore); the rest of the footprint stays closed.
 */
export function inGate(b: Building, x: number, y: number) {
  const g = gatesOf(b);
  for (let i = 0; i < g.length; i += 4) {
    const ax = g[i];
    const ay = g[i + 1];
    const dx = g[i + 2] - ax;
    const dy = g[i + 3] - ay;
    const l2 = dx * dx + dy * dy;
    let t = l2 ? ((x - ax) * dx + (y - ay) * dy) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    if (sq(ax + dx * t - x) + sq(ay + dy * t - y) <= GATE_HALF * GATE_HALF)
      return true;
  }
  return false;
}

/** is (x, y) closed by a building: inside a footprint (grown by `pad`) and not in its gate */
export function shutAt(x: number, y: number, pad: number) {
  const b = buildingAt(x, y, pad);
  return b !== null && !inGate(b, x, y);
}

/**
 * Where building b's gates open out of it: on each of its roads, the point just outside its
 * footprint (and a body's room), x, y each. A way to a point inside a gate goes in through one.
 */
export function gateMouths(b: Building): number[] {
  const g = gatesOf(b);
  const R = footprint(b) + BODY + 0.05;
  const out: number[] = [];
  for (let i = 0; i < g.length; i += 4) {
    const ax = g[i];
    const ay = g[i + 1];
    const bx = g[i + 2];
    const by = g[i + 3];
    const da = sq(ax - b.x) + sq(ay - b.y);
    const db = sq(bx - b.x) + sq(by - b.y);
    if (da >= R * R || db < R * R) continue;
    // where the bit crosses the circle R (from inside a to outside b)
    const dx = bx - ax;
    const dy = by - ay;
    const A = dx * dx + dy * dy;
    const B = 2 * ((ax - b.x) * dx + (ay - b.y) * dy);
    const C = da - R * R;
    const t = (-B + Math.sqrt(B * B - 4 * A * C)) / (2 * A);
    out.push(ax + dx * t, ay + dy * t);
  }
  return out;
}
