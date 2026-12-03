/**
 * A live grid of the units for finding foes near a point (KAN-78): target finding, a unit's foe
 * in reach, parting blows and turret volleys look at the units around them instead of every unit
 * of the match.
 *
 * It is exact: a query returns every unit that could be within the asked radius, as indices into
 * G.units in ascending order, so a loop over it visits the same units in the same order as a loop
 * over G.units that skips the far ones, and finds the same foe (ties included).
 *
 * What a query returns is fixed by 4-tile buckets: every unit whose bucket (where it stood when it
 * last moved to another bucket) meets the buckets of the asked box. The units sit in a point index
 * (sim/world/spatial.ts, KAN-209) filed at the start of the tick; a unit that moves to another
 * bucket is set aside on a short list (the index is filed again when the list grows), so a query is
 * a box of whole buckets in the index, less the units set aside, plus those of them now in the box.
 *
 * It lives for one tick: fileUnits() builds it in update() (before the first query), every change
 * of a unit's position re-files the unit (unitMoved, called where the sim moves units), units added
 * during the tick are taken in by every query, and dropUnitGrid() ends it before G.units is
 * compacted. Outside a tick (intents applied between ticks, tests) a query returns every unit.
 */
import type { Unit } from './types';
import { MAP_H, MAP_W } from '../config/map';
import { G } from '../state';
import { makeIndex, spatialKind, type PointIndex } from './spatial';

/** a bucket's side, tiles */
const CELL = 4;
const GW = Math.ceil(MAP_W / CELL);
const GH = Math.ceil(MAP_H / CELL);

let index: PointIndex | null = null;
/** where each unit (by its index) stood when the index was filed */
let ix = new Float64Array(64);
let iy = new Float64Array(64);
/** each unit's bucket when the index was filed, and now */
let filedIn = new Int32Array(64);
let bucketNow = new Int32Array(64);
/** where each unit set aside stood when it changed buckets last */
let mx = new Float64Array(64);
let my = new Float64Array(64);
/** units set aside (moved to another bucket since the filing), and a mark for each */
let moved = new Int32Array(64);
let movedN = 0;
let isMoved = new Uint8Array(64);
/** a query's scratch: the index's answer */
let hits = new Int32Array(64);
/** each filed unit's index in G.units */
const indexOf = new Map<Unit, number>();
/** the G.units the grid was built for (null: no grid) */
let filedFor: Unit[] | null = null;
/** units at indices from here on were added after the grid was built */
let filed = 0;

const clampX = (b: number) => (b < 0 ? 0 : b >= GW ? GW - 1 : b);
const clampY = (b: number) => (b < 0 ? 0 : b >= GH ? GH - 1 : b);
const bucketOf = (x: number, y: number) =>
  clampY(Math.floor(y / CELL)) * GW + clampX(Math.floor(x / CELL));

function room(n: number) {
  if (ix.length >= n) return;
  const cap = Math.max(n, ix.length * 2);
  ix = new Float64Array(cap);
  iy = new Float64Array(cap);
  filedIn = new Int32Array(cap);
  bucketNow = new Int32Array(cap);
  mx = new Float64Array(cap);
  my = new Float64Array(cap);
  moved = new Int32Array(cap);
  isMoved = new Uint8Array(cap);
  hits = new Int32Array(cap);
}

/** files the index again, every unit where it stands in the grid now */
function refile() {
  for (let k = 0; k < movedN; k++) {
    const i = moved[k];
    ix[i] = mx[i];
    iy[i] = my[i];
    filedIn[i] = bucketNow[i];
    isMoved[i] = 0;
  }
  movedN = 0;
  index!.build(ix, iy, filed);
}

/** files every unit of the match under its bucket: the start of a tick's grid */
export function fileUnits() {
  if (!index || index.kind !== spatialKind)
    index = makeIndex(CELL, MAP_W, MAP_H);
  indexOf.clear();
  const us = G.units;
  const n = us.length;
  room(n);
  for (let i = 0; i < n; i++) {
    const u = us[i];
    ix[i] = u.x;
    iy[i] = u.y;
    filedIn[i] = bucketNow[i] = bucketOf(u.x, u.y);
    isMoved[i] = 0;
    indexOf.set(u, i);
  }
  movedN = 0;
  filedFor = us;
  filed = n;
  index.build(ix, iy, n);
}

/** the grid is over (G.units is about to be compacted, or the tick is done) */
export function dropUnitGrid() {
  filedFor = null;
  indexOf.clear();
}

/** the units set aside before the index is filed again (the flat grid files in a few µs, a tree not) */
const refileAt = () => (index!.kind === 'grid' ? 16 : Math.max(16, filed >> 3));

/** u's position changed: it moves to its new bucket */
export function unitMoved(u: Unit) {
  if (filedFor !== G.units) return;
  const i = indexOf.get(u);
  if (i === undefined) return;
  const k = bucketOf(u.x, u.y);
  if (k === bucketNow[i]) return;
  bucketNow[i] = k;
  mx[i] = u.x;
  my[i] = u.y;
  if (!isMoved[i]) {
    isMoved[i] = 1;
    moved[movedN++] = i;
    if (movedN > refileAt()) refile();
  }
}

/** a little more than asked, so a unit right on the edge is never lost to rounding, tiles */
const PAD = 0.5;

const found: number[] = [];

/**
 * Indices into G.units (ascending) of every unit within r tiles of (x, y) along each axis, and
 * maybe some farther ones: the caller still checks the distance. The array is reused by the next
 * query.
 */
export function unitsNear(x: number, y: number, r: number): number[] {
  const us = G.units;
  if (filedFor !== us) {
    found.length = us.length;
    for (let i = 0; i < us.length; i++) found[i] = i;
    return found;
  }
  const bx0 = clampX(Math.floor((x - r - PAD) / CELL));
  const bx1 = clampX(Math.floor((x + r + PAD) / CELL));
  const by0 = clampY(Math.floor((y - r - PAD) / CELL));
  const by1 = clampY(Math.floor((y + r + PAD) / CELL));
  // the box of those buckets (an edge bucket reaches beyond the map)
  const m = index!.box(
    bx0 === 0 ? -Infinity : bx0 * CELL,
    by0 === 0 ? -Infinity : by0 * CELL,
    bx1 === GW - 1 ? Infinity : (bx1 + 1) * CELL,
    by1 === GH - 1 ? Infinity : (by1 + 1) * CELL,
    hits,
  );
  let k = 0;
  for (let j = 0; j < m; j++) {
    const i = hits[j];
    if (isMoved[i] && bucketNow[i] !== filedIn[i]) continue;
    found[k++] = i;
  }
  // the units set aside that are in those buckets now, ascending, merged in
  let extra = 0;
  for (let j = 0; j < movedN; j++) {
    const i = moved[j];
    const b = bucketNow[i];
    if (b === filedIn[i]) continue;
    const by = (b / GW) | 0;
    const bx = b - by * GW;
    if (bx < bx0 || bx > bx1 || by < by0 || by > by1) continue;
    // (insertion from the back: the list is short)
    let at = k + extra;
    found[at] = i;
    while (at > k && found[at - 1] > i) {
      found[at] = found[at - 1];
      at--;
    }
    found[at] = i;
    extra++;
  }
  if (extra) mergeTail(k, extra);
  k += extra;
  for (let i = filed; i < us.length; i++) found[k++] = i;
  found.length = k;
  return found;
}

/** found[0..k) and found[k..k+e) are each ascending: merges them in place */
function mergeTail(k: number, e: number) {
  if (!k || found[k - 1] < found[k]) return;
  // (the tail is a handful: each is put in its place from the back)
  for (let t = k; t < k + e; t++) {
    const v = found[t];
    let at = t;
    while (at > 0 && found[at - 1] > v) {
      found[at] = found[at - 1];
      at--;
    }
    found[at] = v;
  }
}
