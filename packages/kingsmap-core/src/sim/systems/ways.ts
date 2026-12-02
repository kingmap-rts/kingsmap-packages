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
import { footprintsRev, shutAt } from '../world/footprints';
import { bridgeStands, laneGeometry, onStrip } from './bridges';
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
  /** the standing roads' segments, x0, y0, x1, y1 each (tiles) */
  seg: number[];
  /** tile → the segments passing within ROAD_HALF of it (a lookup) */
  segAt: Map<number, number[]>;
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
  /** per lane of a standing bridge: the nodes at its two ends on the ground and how far along the
   * lane each lies (n0, n1, t0, t1) */
  laneNodes: number[];
  /** per landing: the nodes at its two ends (on the ground, at the lane's end) */
  landNodes: number[];
}

const waysOf = new WeakMap<Match, Ways>();

/** is the straight bit (x0, y0)-(x1, y1) of a road walkable all along (land or planks) */
function walkableBit(x0: number, y0: number, x1: number, y1: number) {
  const m = navOf(terrainMap);
  const n = Math.max(1, Math.ceil(Math.sqrt(sq(x1 - x0) + sq(y1 - y0)) / 0.1));
  for (let i = 0; i <= n; i++) {
    const x = x0 + ((x1 - x0) * i) / n;
    const y = y0 + ((y1 - y0) * i) / n;
    if (sampleClear(m, x, y) < NAV_R - 0.05 && !onStrip(x, y)) return false;
  }
  return true;
}

function build(): Ways {
  const m = navOf(terrainMap);
  const seg: number[] = [];
  const segAt = new Map<number, number[]>();
  const x: number[] = [];
  const y: number[] = [];
  const poly: number[] = [];
  const next: number[][] = [];
  const cost: number[][] = [];
  const byPoint = new Map<string, number>();
  const node = (px: number, py: number) => {
    const key = px + ',' + py;
    const had = byPoint.get(key);
    if (had !== undefined) return had;
    const id = x.length;
    byPoint.set(key, id);
    x.push(px);
    y.push(py);
    poly.push(polyAt(m, px, py));
    next.push([]);
    cost.push([]);
    return id;
  };
  const join = (a: number, b: number) => {
    if (a === b || next[a].includes(b)) return;
    if (!walkableBit(x[a], y[a], x[b], y[b])) return;
    const c = Math.sqrt(sq(x[a] - x[b]) + sq(y[a] - y[b])) / ROAD_PACE;
    next[a].push(b);
    cost[a].push(c);
    next[b].push(a);
    cost[b].push(c);
  };
  for (const l of G.links) {
    if (!bridgeStands(l)) continue;
    const pts = roadRoute(terrainMap, [l.a.x, l.a.y], [l.b.x, l.b.y]);
    // a road runs from post to post through their gates (footprints.ts: inGate); a node in a
    // footprint off the road's line (a bend) is left out
    const off = (px: number, py: number) => shutAt(px, py, BODY);
    let prev = off(pts[0][0], pts[0][1]) ? -1 : node(pts[0][0], pts[0][1]);
    for (let s = 1; s < pts.length; s++) {
      const [ax, ay] = pts[s - 1];
      const [bx, by] = pts[s];
      const id = seg.length / 4;
      seg.push(ax, ay, bx, by);
      // filed under every tile within ROAD_HALF of it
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
            const a = segAt.get(t);
            if (!a) segAt.set(t, [id]);
            else if (a[a.length - 1] !== id) a.push(id);
          }
      }
      const steps = Math.max(1, Math.ceil(len / NODE_STEP));
      for (let i = 1; i <= steps; i++) {
        const px = i === steps ? bx : ax + ((bx - ax) * i) / steps;
        const py = i === steps ? by : ay + ((by - ay) * i) / steps;
        if (off(px, py)) {
          prev = -1;
          continue;
        }
        const cur = node(px, py);
        if (prev >= 0) join(prev, cur);
        prev = cur;
      }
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
  // a node off the mesh (on a bridge's planks, or on a road hugging the shore) joins the piece
  // nearest to it that it sees straight: where the planks meet the land, the way off them
  for (let i = 0; i < x.length; i++) {
    if (poly[i] >= 0) continue;
    const near = nearestPoly(m, x[i], y[i], ATTACH);
    if (near && openLine(x[i], y[i], near.x, near.y)) poly[i] = near.id;
  }
  const inPoly = new Map<number, number[]>();
  for (let i = 0; i < x.length; i++) {
    if (poly[i] < 0) continue;
    const a = inPoly.get(poly[i]);
    if (a) a.push(i);
    else inPoly.set(poly[i], [i]);
  }
  // every piece's walk to the nearest road node (for the search's estimate)
  const roadDist = new Float64Array(m.n).fill(1e9);
  const heap: number[] = [];
  const val: number[] = [];
  const push = (k: number, v: number) => {
    heap.push(k);
    val.push(v);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (val[p] <= val[i]) break;
      [heap[p], heap[i]] = [heap[i], heap[p]];
      [val[p], val[i]] = [val[i], val[p]];
      i = p;
    }
  };
  const pop = () => {
    const k = heap[0];
    const v = val[0];
    const lk = heap.pop()!;
    const lv = val.pop()!;
    if (heap.length) {
      heap[0] = lk;
      val[0] = lv;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        if (l >= heap.length) break;
        const r = l + 1;
        const c = r < heap.length && val[r] < val[l] ? r : l;
        if (val[c] >= val[i]) break;
        [heap[c], heap[i]] = [heap[i], heap[c]];
        [val[c], val[i]] = [val[i], val[c]];
        i = c;
      }
    }
    return [k, v];
  };
  for (const [p, ids] of [...inPoly.entries()].sort((a, b) => a[0] - b[0])) {
    let d = 1e9;
    for (const i of ids)
      d = Math.min(d, Math.sqrt(sq(x[i] - m.cx[p]) + sq(y[i] - m.cy[p])));
    if (d < roadDist[p]) {
      roadDist[p] = d;
      push(p, d);
    }
  }
  while (heap.length) {
    const [p, d] = pop();
    if (d > roadDist[p]) continue;
    for (let j = m.adjAt[p]; j < m.adjAt[p + 1]; j++) {
      const q = m.adjN[j];
      const nd = d + Math.sqrt(sq(m.cx[q] - m.cx[p]) + sq(m.cy[q] - m.cy[p]));
      if (nd < roadDist[q]) {
        roadDist[q] = nd;
        push(q, nd);
      }
    }
  }
  return {
    rev: matchState.mapRev,
    fp: footprintsRev(),
    seg,
    segAt,
    x,
    y,
    poly,
    next,
    cost,
    inPoly,
    roadDist,
    laneNodes,
    landNodes,
  };
}

/** the active match's roads as they stand now */
export function ways(): Ways {
  const w = waysOf.get(matchState);
  if (w && w.rev === matchState.mapRev && w.fp === footprintsRev()) return w;
  const nw = build();
  waysOf.set(matchState, nw);
  return nw;
}

/** is (x, y) on a standing road: within ROAD_HALF of its middle line */
export function onRoad(x: number, y: number) {
  if (!G || !G.links) return false;
  if (x < 0 || y < 0 || x >= MAP_W || y >= MAP_H) return false;
  const w = ways();
  const ids = w.segAt.get(Math.floor(y) * MAP_W + Math.floor(x));
  if (!ids) return false;
  const s = w.seg;
  for (const id of ids) {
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
