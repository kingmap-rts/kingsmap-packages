/**
 * The standing roads over the walkable ground (KAN-169): where troops walk faster, and the second
 * layer of the way-finding graph (pathfinding.ts). Every standing road (not burning: its bridges
 * stand too) is a polyline (roads.ts: roadRoute, the line the map draws); points along it at most
 * NODE_STEP apart are nodes of the graph, joined along the road at the road's pace and each to the
 * mesh piece it stands in. Over the water a road's nodes stand on its bridge (no piece of the mesh
 * there), so the only way across is along the bridge, from end to end.
 *
 * Worked out again from the links whenever the map's roads or bridges change (Match.mapRev), the
 * same on every client; never saved (a restored match builds it from the same links).
 */
import type { Match } from '../world/types';
import { MAP_H, MAP_W } from '../config/map';
import { ROAD_PACE } from '../config/network';
import { G, matchState, terrainMap } from '../state';
import { sq } from '../util/geometry';
import {
  navOf,
  nearestPoly,
  polyAt,
  sampleClear,
  NAV_R,
} from '../world/navmesh';
import { openLine } from '../world/terrain';
import { BODY } from '../config/buildings';
import { footprintsRev, inShutYard, shutAt } from '../world/footprints';
import { laneGeometry, onStrip } from './bridges';
import { roadRoute } from './roads';

/** a point this close to a standing road's middle line is on the road, tiles */
export const ROAD_HALF = 0.4;
/** nodes along a road at most this far apart, tiles */
const NODE_STEP = 1;
/** a node off the mesh joins a piece at most this far off, tiles */
const ATTACH = 1.2;

export interface Ways {
  /** Match.mapRev these were built at */
  rev: number;
  /** and the footprints' revision (footprintsRev): no node stands inside a building */
  fp: number;
  /** the mesh they were built on */
  m: object;
  /** which points of the laid roads the footprints shut (see shutNow) */
  shut: string;
  /** the standing roads' segments, x0, y0, x1, y1 each (tiles) */
  seg: number[];
  /** tile → the segments passing within ROAD_HALF of it (a lookup): segIds[segFrom[t] ..
   * segFrom[t + 1]) */
  segFrom: Int32Array;
  segIds: Int32Array;
  /** nodes: positions */
  x: number[];
  y: number[];
  /** the mesh piece each node stands in (-1 on a bridge over the water) */
  poly: number[];
  /** each node's neighbours along the roads and the cost to each (length / ROAD_PACE) */
  next: number[][];
  cost: number[][];
  /** mesh piece → the nodes standing in it */
  inPoly: Map<number, number[]>;
  /** each mesh piece's walk to the nearest road node, tiles (straight from piece to piece; 1e9 none) */
  roadDist: Float64Array;
  /** each mesh piece's walk to its own nearest road node (1e9 none) */
  seed: Float64Array;
  /** the piece each piece's walk came from (itself at its own road node, -1 none) */
  roadFrom: Int32Array;
  /** per lane of a standing bridge: the nodes at its two ends on the ground and how far along the
   * lane each lies (n0, n1, t0, t1) */
  laneNodes: number[];
  /** per landing: the nodes at its two ends (on the ground, at the lane's end) */
  landNodes: number[];
}

const waysOf = new WeakMap<Match, Ways>();

/** is the straight bit (x0, y0)-(x1, y1) of a road walkable all along (land or planks) */
function walkableBit(
  m: ReturnType<typeof navOf>,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
) {
  const n = Math.max(1, Math.ceil(Math.sqrt(sq(x1 - x0) + sq(y1 - y0)) / 0.1));
  for (let i = 0; i <= n; i++) {
    const x = x0 + ((x1 - x0) * i) / n;
    const y = y0 + ((y1 - y0) * i) / n;
    if (sampleClear(m, x, y) < NAV_R - 0.05 && !onStrip(x, y)) return false;
  }
  return true;
}

/** per way out of a mesh piece (adjN): the straight step from its centre to the neighbour's */
const hops = new WeakMap<object, Float64Array>();
function hopsOf(m: ReturnType<typeof navOf>): Float64Array {
  let h = hops.get(m);
  if (h) return h;
  h = new Float64Array(m.adjN.length);
  for (let p = 0; p < m.n; p++)
    for (let j = m.adjAt[p]; j < m.adjAt[p + 1]; j++) {
      const q = m.adjN[j];
      h[j] = Math.sqrt(sq(m.cx[q] - m.cx[p]) + sq(m.cy[q] - m.cy[p]));
    }
  hops.set(m, h);
  return h;
}

/** a standing road laid out over the ground: what does not change while the bridges stand as they do */
interface Laid {
  /** its segments, x0, y0, x1, y1 each */
  seg: number[];
  /** (tile, segment) pairs: each segment filed under every tile within ROAD_HALF of it */
  filed: number[];
  /** the points along it at most NODE_STEP apart (x, y each), the first post's first */
  pts: number[];
  /** walkable all along from each point to the next (1) */
  walk: Uint8Array;
  /** the mesh piece each point stands in (-1 none) */
  at: Int32Array;
}

/** the piece an off-mesh road node at a place joins (-1 none), per bridges' lanes and mesh */
const attachedOf = new WeakMap<
  object,
  { m: object; by: Map<string, number> }
>();
function attachedNow(m: object): Map<string, number> {
  const L = laneGeometry();
  const had = attachedOf.get(L);
  if (had && had.m === m) return had.by;
  const by = new Map<string, number>();
  attachedOf.set(L, { m, by });
  return by;
}

/** the roads laid out, per link, for the mesh and the bridges' lanes they were laid on */
const laidOf = new WeakMap<object, { m: object; by: Map<string, Laid> }>();

function laidNow(m: object): Map<string, Laid> {
  const L = laneGeometry();
  const had = laidOf.get(L);
  if (had && had.m === m) return had.by;
  const by = new Map<string, Laid>();
  laidOf.set(L, { m, by });
  return by;
}

/** the road between the posts at (ax, ay) and (bx, by) laid out */
function lay(
  m: ReturnType<typeof navOf>,
  ax0: number,
  ay0: number,
  bx0: number,
  by0: number,
): Laid {
  const route = roadRoute(terrainMap, [ax0, ay0], [bx0, by0]);
  const seg: number[] = [];
  const filed: number[] = [];
  const pts: number[] = [route[0][0], route[0][1]];
  for (let s = 1; s < route.length; s++) {
    const [ax, ay] = route[s - 1];
    const [bx, by] = route[s];
    const id = seg.length / 4;
    seg.push(ax, ay, bx, by);
    const len = Math.sqrt(sq(bx - ax) + sq(by - ay));
    const k = Math.max(1, Math.ceil(len / 0.25));
    for (let i = 0; i <= k; i++) {
      const px = ax + ((bx - ax) * i) / k;
      const py = ay + ((by - ay) * i) / k;
      for (let oy = -1; oy <= 1; oy++)
        for (let ox = -1; ox <= 1; ox++) {
          const tx = Math.floor(px + ox * ROAD_HALF);
          const ty = Math.floor(py + oy * ROAD_HALF);
          if (tx < 0 || ty < 0 || tx >= MAP_W || ty >= MAP_H) continue;
          const t = ty * MAP_W + tx;
          const n = filed.length;
          if (n && filed[n - 2] === t && filed[n - 1] === id) continue;
          filed.push(t, id);
        }
    }
    const steps = Math.max(1, Math.ceil(len / NODE_STEP));
    for (let i = 1; i <= steps; i++)
      pts.push(
        i === steps ? bx : ax + ((bx - ax) * i) / steps,
        i === steps ? by : ay + ((by - ay) * i) / steps,
      );
  }
  const walk = new Uint8Array(Math.max(0, pts.length / 2 - 1));
  for (let i = 0; i + 1 < pts.length / 2; i++)
    walk[i] = walkableBit(
      m,
      pts[i * 2],
      pts[i * 2 + 1],
      pts[i * 2 + 2],
      pts[i * 2 + 3],
    )
      ? 1
      : 0;
  const at = new Int32Array(pts.length / 2);
  for (let i = 0; i < at.length; i++)
    at[i] = polyAt(m, pts[i * 2], pts[i * 2 + 1]);
  return { seg, filed, pts, walk, at };
}

function build(prev?: Ways): Ways {
  const m = navOf(terrainMap);
  const seg: number[] = [];
  // (the (tile, segment) pairs, filed into segFrom / segIds once all are in)
  const laidHere: (Laid | number)[] = [];
  const x: number[] = [];
  const y: number[] = [];
  const poly: number[] = [];
  const next: number[][] = [];
  const cost: number[][] = [];
  // (a point already a node: by its x, then its y, as they are)
  const byPoint = new Map<number, Map<number, number>>();
  const node = (px: number, py: number, at?: number) => {
    let row = byPoint.get(px);
    if (!row) byPoint.set(px, (row = new Map()));
    const had = row.get(py);
    if (had !== undefined) return had;
    const id = x.length;
    row.set(py, id);
    x.push(px);
    y.push(py);
    poly.push(at ?? polyAt(m, px, py));
    next.push([]);
    cost.push([]);
    return id;
  };
  const join = (a: number, b: number) => {
    if (a === b || next[a].includes(b)) return;
    const c = Math.sqrt(sq(x[a] - x[b]) + sq(y[a] - y[b])) / ROAD_PACE;
    next[a].push(b);
    cost[a].push(c);
    next[b].push(a);
    cost[b].push(c);
  };
  const laid = laidNow(m);
  const shut: number[] = [];
  // (the roads standing as the last network update took them in, matchState.roadKeys: a fire
  // that ended since counts from the next update, the same whenever the graph is built)
  const standing = new Set(matchState.roadKeys);
  for (const l of G.links) {
    if (!standing.has(l.key)) continue;
    let r = laid.get(l.key);
    if (!r) {
      r = lay(m, l.a.x, l.a.y, l.b.x, l.b.y);
      laid.set(l.key, r);
    }
    const base = seg.length / 4;
    for (const v of r.seg) seg.push(v);
    laidHere.push(r, base);
    // a road runs from post to post through their gates (footprints.ts: inGate); a node in a
    // footprint off the road's line (a bend) is left out
    let prev = -1;
    shut.push(-1);
    for (let i = 0; i < r.pts.length; i += 2) {
      const px = r.pts[i];
      const py = r.pts[i + 1];
      if (shutAt(px, py, BODY)) {
        shut.push(i / 2);
        prev = -1;
        continue;
      }
      // (a point in a yard that is no way through: kept off the open ground below, KAN-213)
      if (inShutYard(px, py)) shut.push(-2 - i / 2);
      const cur = node(px, py, r.at[i / 2]);
      if (prev >= 0 && r.walk[i / 2 - 1]) join(prev, cur);
      prev = cur;
    }
  }
  // tile -> the segments filed under it, each once in a row, in the order filed
  const segFrom = new Int32Array(MAP_W * MAP_H + 1);
  const lastId = new Int32Array(MAP_W * MAP_H).fill(-1);
  let nFiled = 0;
  let segIds = new Int32Array(0);
  let fill = segFrom;
  // (two passes over the laid roads' own filings: count, then fill)
  for (let pass = 0; pass < 2; pass++) {
    lastId.fill(-1);
    for (let j = 0; j < laidHere.length; j += 2) {
      const r = laidHere[j] as Laid;
      const base = laidHere[j + 1] as number;
      const f = r.filed;
      for (let i = 0; i < f.length; i += 2) {
        const t = f[i];
        const id = base + f[i + 1];
        if (lastId[t] === id) continue;
        lastId[t] = id;
        if (pass === 0) {
          segFrom[t + 1]++;
          nFiled++;
        } else segIds[fill[t]++] = id;
      }
    }
    if (pass === 0) {
      for (let t = 0; t < MAP_W * MAP_H; t++) segFrom[t + 1] += segFrom[t];
      segIds = new Int32Array(nFiled);
      fill = segFrom.slice(0, MAP_W * MAP_H);
    }
  }
  // every bridge an edge of its own, end to end over the planks, whatever the road's route does by
  // its ends: its ends are where the lane meets the walkable ground (or its landings' land ends)
  const link = (a: number, b: number, c: number) => {
    if (a === b || next[a].includes(b)) return;
    next[a].push(b);
    cost[a].push(c);
    next[b].push(a);
    cost[b].push(c);
  };
  const LG = laneGeometry();
  const land = LG.land ?? [];
  const laneNodes: number[] = [];
  const landNodes: number[] = [];
  for (let i = 0; i < land.length; i += 4) {
    const a = node(land[i], land[i + 1]);
    const b = node(land[i + 2], land[i + 3]);
    link(a, b, Math.sqrt(sq(x[a] - x[b]) + sq(y[a] - y[b])));
    landNodes.push(b, a);
  }
  for (let id = 0; id < LG.ends.length / 4; id++) {
    const [x0, y0, x1, y1] = LG.ends.slice(id * 4, id * 4 + 4);
    const len = Math.sqrt(sq(x1 - x0) + sq(y1 - y0)) || 1;
    const w0 = LG.wet[id * 2];
    const w1 = LG.wet[id * 2 + 1];
    // from each end toward the water: the last point on the mesh before it (the end itself when
    // none is, a landing carrying it on to the ground)
    const endAt = (from: number, to: number) => {
      let best = from;
      const step = from < to ? 0.05 : -0.05;
      for (let t = from; step > 0 ? t <= to : t >= to; t += step) {
        const px = x0 + ((x1 - x0) * t) / len;
        const py = y0 + ((y1 - y0) * t) / len;
        if (polyAt(m, px, py) >= 0) best = t;
        else if (best !== from) break;
      }
      return best;
    };
    const t0 = endAt(0, Math.max(0, w0));
    const t1 = endAt(len, Math.min(len, w1));
    const a = node(x0 + ((x1 - x0) * t0) / len, y0 + ((y1 - y0) * t0) / len);
    const b = node(x0 + ((x1 - x0) * t1) / len, y0 + ((y1 - y0) * t1) / len);
    link(a, b, Math.abs(t1 - t0) / ROAD_PACE);
    // the lane's own ends join their landings
    for (let i = 0; i < land.length; i += 4)
      for (const [ex, ey, nn] of [
        [x0, y0, a],
        [x1, y1, b],
      ])
        if (land[i] === ex && land[i + 1] === ey)
          link(
            nn,
            landNodes[(i / 4) * 2 + 1],
            Math.sqrt(sq(x[nn] - ex) + sq(y[nn] - ey)),
          );
    laneNodes.push(a, b, t0, t1);
  }
  // a road node in the yard of a post no bridge starts by (a road's end, or its way through)
  // joins no piece: troops get on and off a road outside the yard, never walk into a post by its
  // road and out again (KAN-213). The ends of a bridge's lanes and landings stay joined.
  const yard = new Uint8Array(x.length);
  const keep = new Set([
    ...laneNodes.filter((_, k) => k % 4 < 2),
    ...landNodes,
  ]);
  for (let i = 0; i < x.length; i++)
    if (!keep.has(i) && inShutYard(x[i], y[i])) {
      yard[i] = 1;
      poly[i] = -1;
    }
  // a node off the mesh (on a bridge's planks, or on a road hugging the shore) joins the piece
  // nearest to it that it sees straight: where the planks meet the land, the way off them
  // (by the node's place, per mesh and bridges' lanes: the answer depends on nothing else)
  const attached = attachedNow(m);
  for (let i = 0; i < x.length; i++) {
    if (poly[i] >= 0 || yard[i]) continue;
    const key = x[i] + ',' + y[i];
    let id = attached.get(key);
    if (id === undefined) {
      const near = nearestPoly(m, x[i], y[i], ATTACH);
      id = near && openLine(x[i], y[i], near.x, near.y) ? near.id : -1;
      attached.set(key, id);
    }
    poly[i] = id;
  }
  const inPoly = new Map<number, number[]>();
  for (let i = 0; i < x.length; i++) {
    if (poly[i] < 0) continue;
    const a = inPoly.get(poly[i]);
    if (a) a.push(i);
    else inPoly.set(poly[i], [i]);
  }
  // every piece's walk to the nearest road node (for the search's estimate)
  // each piece's walk to its own nearest road node (from its centre), 1e9 none
  const seed = new Float64Array(m.n).fill(1e9);
  for (const [p, ids] of inPoly) {
    let d = 1e9;
    for (const i of ids)
      d = Math.min(d, Math.sqrt(sq(x[i] - m.cx[p]) + sq(y[i] - m.cy[p])));
    seed[p] = d;
  }
  // (from the last walks on the same mesh: the pieces whose walk led back to a road node now gone
  // or farther are wiped, and only they, the pieces nearer a road than before and the rim of the
  // wiped ones spread again. The walks are the least that every way to a road gives, so this ends
  // where working them out afresh would, number for number, KAN-90/KAN-183)
  const again = !!prev && prev.m === m;
  const roadDist = again
    ? prev!.roadDist.slice()
    : new Float64Array(m.n).fill(1e9);
  /** the piece each walk came from (the piece itself for its own road node, -1 none) */
  const roadFrom = again
    ? prev!.roadFrom.slice()
    : new Int32Array(m.n).fill(-1);
  const hop = hopsOf(m);
  const wiped = new Uint8Array(m.n);
  // (nothing to wipe when no piece's own road node went farther: a road only built)
  let farther = false;
  if (again)
    for (let p = 0; p < m.n && !farther; p++)
      if (seed[p] > prev!.seed[p]) farther = true;
  if (farther) {
    // each walk's road piece (where its chain of `roadFrom` ends), worked out once a piece
    const root = new Int32Array(m.n).fill(-2);
    const chain: number[] = [];
    for (let p = 0; p < m.n; p++) {
      if (root[p] !== -2) continue;
      chain.length = 0;
      let q = p;
      // up the chain to a piece whose road piece is known, its own road piece, or none
      while (q >= 0 && root[q] === -2 && roadFrom[q] !== q) {
        chain.push(q);
        q = roadFrom[q];
      }
      let r: number;
      if (q < 0) r = -1;
      else if (root[q] !== -2) r = root[q];
      else r = root[q] = q;
      for (const c of chain) root[c] = r;
    }
    for (let p = 0; p < m.n; p++) {
      const r = root[p];
      if (r >= 0 && seed[r] > prev!.seed[r]) {
        roadDist[p] = 1e9;
        roadFrom[p] = -1;
        wiped[p] = 1;
      }
    }
  }
  // (a binary heap of pieces by their walk so far: plain arrays, no pair made per step)
  const heap: number[] = [];
  const val: number[] = [];
  const push = (k: number, v: number) => {
    let i = heap.length;
    heap.push(k);
    val.push(v);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (val[p] <= v) break;
      heap[i] = heap[p];
      val[i] = val[p];
      i = p;
    }
    heap[i] = k;
    val[i] = v;
  };
  /** takes the nearest piece off the heap into popK, popV */
  let popK = 0;
  let popV = 0;
  const pop = () => {
    popK = heap[0];
    popV = val[0];
    const lk = heap.pop()!;
    const lv = val.pop()!;
    const n = heap.length;
    if (!n) return;
    let i = 0;
    for (;;) {
      const l = 2 * i + 1;
      if (l >= n) break;
      const r = l + 1;
      const c = r < n && val[r] < val[l] ? r : l;
      if (val[c] >= lv) break;
      heap[i] = heap[c];
      val[i] = val[c];
      i = c;
    }
    heap[i] = lk;
    val[i] = lv;
  };
  for (const [p] of [...inPoly.entries()].sort((a, b) => a[0] - b[0])) {
    const d = seed[p];
    if (d < roadDist[p]) {
      roadDist[p] = d;
      roadFrom[p] = p;
      push(p, d);
    }
  }
  // the rim of the wiped pieces: walks that still stand, spread into them again
  if (farther)
    for (let p = 0; p < m.n; p++) {
      if (wiped[p] || roadDist[p] >= 1e9) continue;
      for (let j = m.adjAt[p]; j < m.adjAt[p + 1]; j++)
        if (wiped[m.adjN[j]]) {
          push(p, roadDist[p]);
          break;
        }
    }
  while (heap.length) {
    pop();
    const p = popK;
    const d = popV;
    if (d > roadDist[p]) continue;
    for (let j = m.adjAt[p]; j < m.adjAt[p + 1]; j++) {
      const q = m.adjN[j];
      const nd = d + hop[j];
      if (nd < roadDist[q]) {
        roadDist[q] = nd;
        roadFrom[q] = p;
        push(q, nd);
      }
    }
  }
  return {
    rev: matchState.mapRev,
    fp: footprintsRev(),
    m,
    shut: shut.join(),
    seg,
    segFrom,
    segIds,
    x,
    y,
    poly,
    next,
    cost,
    inPoly,
    roadDist,
    roadFrom,
    seed,
    laneNodes,
    landNodes,
  };
}

/** which points of the laid roads the footprints shut now, as build() notes them */
function shutNow(m: object): string {
  const laid = laidNow(m);
  const shut: number[] = [];
  const standing = new Set(matchState.roadKeys);
  for (const l of G.links) {
    if (!standing.has(l.key)) continue;
    const r = laid.get(l.key);
    if (!r) return '';
    shut.push(-1);
    for (let i = 0; i < r.pts.length; i += 2)
      if (shutAt(r.pts[i], r.pts[i + 1], BODY)) shut.push(i / 2);
      else if (inShutYard(r.pts[i], r.pts[i + 1])) shut.push(-2 - i / 2);
  }
  return shut.join();
}

/** the roads as a build from nothing gives them (tests: what ways() keeps must be the same) */
export const freshWays = (): Ways => build();

/** the active match's roads as they stand now */
export function ways(): Ways {
  const w = waysOf.get(matchState);
  const fp = footprintsRev();
  if (w && w.rev === matchState.mapRev && w.fp === fp) return w;
  // only the buildings changed, and none of them took a road's point or gave one back: the roads'
  // graph stands as it was (the same nodes, the same joins)
  if (
    w &&
    w.rev === matchState.mapRev &&
    w.m === navOf(terrainMap) &&
    shutNow(w.m) === w.shut
  ) {
    w.fp = fp;
    return w;
  }
  const nw = build(w);
  waysOf.set(matchState, nw);
  return nw;
}

/** is (x, y) on a standing road: within ROAD_HALF of its middle line */
export function onRoad(x: number, y: number) {
  if (!G || !G.links) return false;
  if (x < 0 || y < 0 || x >= MAP_W || y >= MAP_H) return false;
  const w = ways();
  const t = Math.floor(y) * MAP_W + Math.floor(x);
  const s = w.seg;
  for (let k = w.segFrom[t]; k < w.segFrom[t + 1]; k++) {
    const id = w.segIds[k];
    const ax = s[id * 4];
    const ay = s[id * 4 + 1];
    const dx = s[id * 4 + 2] - ax;
    const dy = s[id * 4 + 3] - ay;
    const l2 = dx * dx + dy * dy;
    let t = l2 ? ((x - ax) * dx + (y - ay) * dy) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    if (sq(ax + dx * t - x) + sq(ay + dy * t - y) <= ROAD_HALF * ROAD_HALF)
      return true;
  }
  return false;
}
