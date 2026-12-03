/**
 * Finding a way (KAN-169): A* over the walkable ground's convex pieces (navmesh.ts) and the nodes of
 * the standing roads (ways.ts), then the way pulled taut across the portals between the pieces
 * (the funnel), so it runs straight from corner to corner of the obstacles instead of from tile to
 * tile. A step costs the time it takes: a forest is dearer, a road cheaper (troops take a road when
 * it goes their way). A path is a list of points (tiles, not tile indices), the last one its goal.
 * Scratch buffers are shared by all matches.
 */
import type { Building, Tile } from '../world/types';
import { ROAD_PACE } from '../config/network';
import { G, matchState, terrainMap } from '../state';
import { sq } from '../util/geometry';
import {
  nearestIn,
  nearestPoly,
  navOf,
  NAV_R,
  polyAt,
  type NavMesh,
} from '../world/navmesh';
import {
  laneEnds,
  laneGeometry,
  type Lanes,
  onStrip,
  plankAt,
  STRIP,
} from './bridges';
import { ways, type Ways } from './ways';
import { clearAt, forestAt, openLine, walkable } from '../world/terrain';
import { BODY } from '../config/buildings';
import {
  buildingAcross,
  buildingAt,
  footprint,
  footprintsRev,
  gateMouths,
  shutAt,
  shutKey,
} from '../world/footprints';

/** pieces and road nodes A* expanded since the last reset (not simulation state: benchmarks read it) */
export const searchStats = { expanded: 0, settled: 0 };

/** nodes the last findPath expanded (a group order reads it to tell open ground from a detour) */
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

/** a step through the forest costs this much more than over open ground */
const FOREST_COST = 1.3;
/** a step along a road costs this share of one over open ground */
const ROAD_COST = 1 / ROAD_PACE;

// scratch, grown to the biggest graph seen
let gScore = new Float64Array(0);
/** where the way entered each node (its point: a portal's middle, a road node, the start) */
let enX = new Float64Array(0);
let enY = new Float64Array(0);
let fenX = new Float64Array(0);
let fenY = new Float64Array(0);
let cameFrom = new Int32Array(0);
let seenIn = new Int32Array(0);
let closedIn = new Int32Array(0);
let searchNo = 0;
let fieldD = new Float64Array(0);
let fieldIn = new Int32Array(0);
let fieldSeen = new Int32Array(0);
let fieldNeed = new Int32Array(0);
let fieldNo = 0;
/** the graph the field arrays belong to (a field of another match's graph is never read) */
let fieldOf: { m: NavMesh; w: Ways } | null = null;

function room(n: number) {
  if (gScore.length >= n) return;
  const c = Math.max(n, gScore.length * 2);
  gScore = new Float64Array(c);
  enX = new Float64Array(c);
  enY = new Float64Array(c);
  fenX = new Float64Array(c);
  fenY = new Float64Array(c);
  cameFrom = new Int32Array(c);
  seenIn = new Int32Array(c);
  closedIn = new Int32Array(c);
  fieldD = new Float64Array(c);
  fieldIn = new Int32Array(c);
  fieldSeen = new Int32Array(c);
  fieldNeed = new Int32Array(c);
  searchNo = 0;
  fieldNo = 0;
  fieldOf = null;
}

/** a step through the forest at (x, y) costs FOREST_COST, over open ground 1 */
const going = (m: NavMesh, x: number, y: number) =>
  forestAt(x, y) ? FOREST_COST : 1;

/**
 * per portal of the mesh: 0 not looked at, 1 open, 2 shut by buildings. Each answer is what the
 * buildings standing now give: when they change (built, fallen, a road through a gate), only the
 * portals within reach of the ones that changed are looked at again; when the bridges' lanes change
 * (the planks count as room), all of them.
 */
let shutOf: Uint8Array | null = null;
let shutMesh: NavMesh | null = null;
let shutRev = -1;
let shutMap = -1;
let shutLanes: Lanes | null = null;
/** what each building closed when the answers were last brought up to date (shutKey) */
let shutBy = new Map<Building, string>();

/** the portals of a mesh filed by the 4-tile bucket of their middle, and the longest half-portal */
const portalBuckets = new WeakMap<
  NavMesh,
  { at: Map<number, number[]>; half: number }
>();
function bucketsOf(m: NavMesh) {
  let b = portalBuckets.get(m);
  if (b) return b;
  const at = new Map<number, number[]>();
  let half = 0;
  for (let k = 0; k < m.adjN.length; k++) {
    const x0 = m.adjP[k * 4];
    const y0 = m.adjP[k * 4 + 1];
    const x1 = m.adjP[k * 4 + 2];
    const y1 = m.adjP[k * 4 + 3];
    half = Math.max(half, Math.sqrt(sq(x1 - x0) + sq(y1 - y0)) / 2);
    const key = Math.floor((y0 + y1) / 8) * 4096 + Math.floor((x0 + x1) / 8);
    const a = at.get(key);
    if (a) a.push(k);
    else at.set(key, [k]);
  }
  b = { at, half };
  portalBuckets.set(m, b);
  return b;
}

/** forgets the answers of every portal a footprint of radius r at (x, y) may reach */
function forgetNear(
  m: NavMesh,
  shut: Uint8Array,
  x: number,
  y: number,
  r: number,
) {
  const { at, half } = bucketsOf(m);
  const reach = r + BODY + PORTAL_MARGIN + 0.2;
  const R = reach + half;
  for (let by = Math.floor((y - R) / 4); by <= Math.floor((y + R) / 4); by++)
    for (let bx = Math.floor((x - R) / 4); bx <= Math.floor((x + R) / 4); bx++)
      for (const k of at.get(by * 4096 + bx) ?? []) {
        if (!shut[k]) continue;
        const x0 = m.adjP[k * 4];
        const y0 = m.adjP[k * 4 + 1];
        const x1 = m.adjP[k * 4 + 2];
        const y1 = m.adjP[k * 4 + 3];
        const h = Math.sqrt(sq(x1 - x0) + sq(y1 - y0)) / 2;
        if (sq((x0 + x1) / 2 - x) + sq((y0 + y1) / 2 - y) < sq(reach + h))
          shut[k] = 0;
      }
}

/** the bits of the bridges' planks (lanes and landings), x0, y0, x1, y1 each, as keys */
function plankBits(L: Lanes): Set<string> {
  const out = new Set<string>();
  for (const a of [L.ends, L.land ?? []])
    for (let i = 0; i < a.length; i += 4)
      out.add(a[i] + ',' + a[i + 1] + ',' + a[i + 2] + ',' + a[i + 3]);
  return out;
}

/** the portals' answers brought up to date with the buildings and the lanes standing now */
function freshPortals(m: NavMesh) {
  const lanes = laneGeometry();
  const now = new Map<Building, string>();
  for (const b of G.buildings) if (!b.dead) now.set(b, shutKey(b));
  if (shutMesh !== m || !shutOf || !shutLanes)
    shutOf = new Uint8Array(m.adjN.length);
  else {
    const shut = shutOf;
    const gone = (key: string) => {
      const [x, y, r] = key.split(':')[0].split(',').map(Number);
      forgetNear(m, shut, x, y, r);
    };
    for (const [b, key] of shutBy) if (now.get(b) !== key) gone(key);
    for (const [b, key] of now) if (shutBy.get(b) !== key) gone(key);
    // (the planks count as room: the portals by a bridge that rose or fell are looked at again)
    if (shutLanes !== lanes) {
      const was = plankBits(shutLanes);
      const is = plankBits(lanes);
      for (const [a, b] of [
        [was, is],
        [is, was],
      ])
        for (const k of a) {
          if (b.has(k)) continue;
          const [x0, y0, x1, y1] = k.split(',').map(Number);
          const len = Math.sqrt(sq(x1 - x0) + sq(y1 - y0));
          const n = Math.max(1, Math.ceil(len));
          for (let i = 0; i <= n; i++)
            forgetNear(
              m,
              shut,
              x0 + ((x1 - x0) * i) / n,
              y0 + ((y1 - y0) * i) / n,
              STRIP + 0.5,
            );
        }
    }
  }
  shutMesh = m;
  shutLanes = lanes;
  shutRev = searchRev;
  shutMap = matchState.mapRev;
  shutBy = now;
}

/** the footprints' revision at the start of the search going on (looked up once a search) */
let searchRev = -1;

/** the open stretch a portal needs between buildings for a body to pass, tiles */
const PORTAL_ROOM = 0.1;
/** and the room it needs past a body's own, from the shore and from a footprint, tiles: a gap a
 * body fits by a hair is shut to the way (troops sent through it slid to and fro there, KAN-169) */
const PORTAL_MARGIN = 0.1;

/** a body stands at (x, y) with PORTAL_MARGIN to spare (on a bridge's planks: as they are) */
const roomy = (x: number, y: number) =>
  walkable(x, y) &&
  (onStrip(x, y) ||
    (clearAt(x, y) >= NAV_R - 0.05 + PORTAL_MARGIN &&
      !shutAt(x, y, BODY + PORTAL_MARGIN)));

/**
 * Which ground hangs together (KAN-169): per node of the graph (the mesh's pieces, then the roads'
 * nodes), a label shared by every node reachable from it, over the open portals, the roads and the
 * bridges standing now. A goal on other ground than the start needs no search across all the
 * start's land to find it out of reach. Worked out again when the footprints or the roads change.
 */
let compOf: Int32Array | null = null;
let compMesh: NavMesh | null = null;
let compWays: Ways | null = null;
let compRev = -1;
let compMap = -1;

function comps(m: NavMesh, w: Ways): Int32Array {
  if (
    compOf &&
    compMesh === m &&
    compWays === w &&
    compRev === searchRev &&
    compMap === matchState.mapRev
  )
    return compOf;
  const total = m.n + w.x.length;
  const up = new Int32Array(total);
  for (let i = 0; i < total; i++) up[i] = i;
  const root = (i: number) => {
    while (up[i] !== i) {
      up[i] = up[up[i]];
      i = up[i];
    }
    return i;
  };
  const join = (a: number, b: number) => {
    const ra = root(a);
    const rb = root(b);
    if (ra !== rb) up[Math.max(ra, rb)] = Math.min(ra, rb);
  };
  for (let p = 0; p < m.n; p++)
    for (let k = m.adjAt[p]; k < m.adjAt[p + 1]; k++)
      if (!portalShut(m, k)) join(p, m.adjN[k]);
  for (let r = 0; r < w.x.length; r++) {
    for (const nb of w.next[r]) join(m.n + r, m.n + nb);
    if (w.poly[r] >= 0) join(m.n + r, w.poly[r]);
  }
  for (let i = 0; i < total; i++) up[i] = root(i);
  compOf = up;
  compMesh = m;
  compWays = w;
  compRev = searchRev;
  compMap = matchState.mapRev;
  return up;
}

/**
 * Is the portal k of the mesh shut by buildings (KAN-169): the mesh knows the land, not the posts,
 * so a footprint (with a body's room, its gates open) may close the gap a portal spans, between a
 * post and the shore, say. Shut when no stretch of PORTAL_ROOM along it is walkable. Kept until the
 * footprints change.
 */
function portalShut(m: NavMesh, k: number): boolean {
  if (
    shutMesh !== m ||
    shutRev !== searchRev ||
    shutMap !== matchState.mapRev ||
    !shutOf
  )
    freshPortals(m);
  const shutOf_ = shutOf!;
  if (shutOf_[k]) return shutOf_[k] === 2;
  const x0 = m.adjP[k * 4];
  const y0 = m.adjP[k * 4 + 1];
  const x1 = m.adjP[k * 4 + 2];
  const y1 = m.adjP[k * 4 + 3];
  const len = Math.sqrt(sq(x1 - x0) + sq(y1 - y0));
  // a portal no building comes near is open at once
  const mx = (x0 + x1) / 2;
  const my = (y0 + y1) / 2;
  if (!buildingAt(mx, my, len / 2 + BODY + 0.05)) {
    shutOf_[k] = 1;
    return false;
  }
  const n = Math.max(2, Math.ceil(len / 0.05));
  let run = 0;
  let open = false;
  for (let s = 0; s <= n && !open; s++) {
    const x = x0 + ((x1 - x0) * s) / n;
    const y = y0 + ((y1 - y0) * s) / n;
    if (roomy(x, y)) {
      run += len / n;
      if (run >= PORTAL_ROOM || len < PORTAL_ROOM) open = true;
    } else run = 0;
  }
  shutOf_[k] = open ? 1 : 2;
  return !open;
}

/**
 * calls f(neighbour, cost, ex, ey) for every way out of node i entered at (x, y): to a neighbouring
 * piece through the middle of the portal between them (ex, ey: that middle), to a road node in the
 * piece, along a road to the next node, off a road into the piece the node stands in. Measured from
 * where the way came in, not from the pieces' centres (a piece may be 8 tiles across).
 */
function eachNext(
  m: NavMesh,
  w: Ways,
  i: number,
  x: number,
  y: number,
  plain: boolean,
  f: (j: number, c: number, ex: number, ey: number) => void,
) {
  if (i < m.n) {
    for (let k = m.adjAt[i]; k < m.adjAt[i + 1]; k++) {
      if (portalShut(m, k)) continue;
      const j = m.adjN[k];
      const mx = (m.adjP[k * 4] + m.adjP[k * 4 + 2]) / 2;
      const my = (m.adjP[k * 4 + 1] + m.adjP[k * 4 + 3]) / 2;
      const d = Math.sqrt(sq(mx - x) + sq(my - y));
      f(j, plain ? d : d * going(m, (x + mx) / 2, (y + my) / 2), mx, my);
    }
    const on = w.inPoly.get(i);
    if (on)
      for (const r of on) {
        const d = Math.sqrt(sq(w.x[r] - x) + sq(w.y[r] - y));
        f(
          m.n + r,
          plain ? d : d * going(m, (x + w.x[r]) / 2, (y + w.y[r]) / 2),
          w.x[r],
          w.y[r],
        );
      }
  } else {
    const r = i - m.n;
    const nb = w.next[r];
    const cs = w.cost[r];
    for (let k = 0; k < nb.length; k++)
      f(m.n + nb[k], plain ? cs[k] * ROAD_PACE : cs[k], w.x[nb[k]], w.y[nb[k]]);
    const p = w.poly[r];
    if (p >= 0) f(p, 0, w.x[r], w.y[r]);
  }
}

/**
 * Where the point (x, y) joins the graph: the piece it stands in (or the nearest one within reach),
 * or, on a bridge's planks, the road nodes of the bridge either side of it. Each with the walk from
 * the point to that node; `px, py` is the point moved onto the ground when it was off it.
 */
function anchors(
  m: NavMesh,
  w: Ways,
  x: number,
  y: number,
): { ids: number[]; cost: number[]; px: number; py: number } | null {
  const id = polyAt(m, x, y);
  if (id >= 0) return { ids: [id], cost: [0], px: x, py: y };
  // on a bridge's planks: its two ends, along the planks
  const on = plankAt(x, y);
  if (on && 'id' in on) {
    const k = on.id * 4;
    const [n0, n1, t0, t1] = w.laneNodes.slice(k, k + 4);
    return {
      ids: [m.n + n0, m.n + n1],
      cost: [Math.abs(on.t - t0) / ROAD_PACE, Math.abs(t1 - on.t) / ROAD_PACE],
      px: x,
      py: y,
    };
  }
  if (on && 'land' in on) {
    const [a, b] = w.landNodes.slice(on.land * 2, on.land * 2 + 2);
    return {
      ids: [m.n + a, m.n + b],
      cost: [
        Math.sqrt(sq(w.x[a] - x) + sq(w.y[a] - y)),
        Math.sqrt(sq(w.x[b] - x) + sq(w.y[b] - y)),
      ],
      px: x,
      py: y,
    };
  }
  // on a bridge: the road nodes along it either side of the point
  const ids: number[] = [];
  const cost: number[] = [];
  let bd = Infinity;
  let bx = x;
  let by = y;
  for (let r = 0; r < w.x.length; r++) {
    for (const s of w.next[r]) {
      if (s < r) continue;
      const ax = w.x[r];
      const ay = w.y[r];
      const dx = w.x[s] - ax;
      const dy = w.y[s] - ay;
      const l2 = dx * dx + dy * dy;
      let t = l2 ? ((x - ax) * dx + (y - ay) * dy) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const qx = ax + dx * t;
      const qy = ay + dy * t;
      const d = sq(qx - x) + sq(qy - y);
      if (d < bd) {
        bd = d;
        bx = qx;
        by = qy;
        ids.length = 0;
        cost.length = 0;
        ids.push(m.n + r, m.n + s);
        cost.push(
          Math.sqrt(sq(ax - qx) + sq(ay - qy)) / ROAD_PACE,
          Math.sqrt(sq(w.x[s] - qx) + sq(w.y[s] - qy)) / ROAD_PACE,
        );
      }
    }
  }
  if (ids.length && bd <= sq(STRIP + 0.3)) return { ids, cost, px: bx, py: by };
  const near = nearestPoly(m, x, y, 8);
  if (!near) return null;
  return { ids: [near.id], cost: [0], px: near.x, py: near.y };
}

/** a start by a building looks this far round it for the goal's ground (outOfPocket), tiles, over
 * at most POCKET pieces */
const POCKET_R = 1;
const POCKET = 32;

type Anchor = ReturnType<typeof anchors>;

/**
 * A start in a pocket by a building (KAN-218): a body may stand a hair inside the room a portal by a
 * post needs (PORTAL_MARGIN past its footprint and a body), jostled there by its mates at a bridge's
 * end. The mesh by a shore is cut fine, and a piece wholly inside that band, every portal of it shut,
 * hangs together with nothing (or only with more of the band): every search from it found the goal
 * on other ground and the squad stood there for good. Such a start joins the graph at the nearest
 * piece round it on the goal's ground (within POCKET_R, across the shut portals: the body stands a
 * hair from it), and the way starts at that piece's point nearest to it. Any other
 * start (on a road node or the planks, not by a building, on the goal's ground already, or with none
 * of it near) as it was.
 */
function outOfPocket(
  m: NavMesh,
  w: Ways,
  s: Anchor,
  t: Anchor,
  x: number,
  y: number,
): Anchor {
  if (!s || !t || s.ids.some(id => id >= m.n)) return s;
  if (!buildingAt(x, y, BODY + PORTAL_MARGIN + POCKET_R)) return s;
  const c = comps(m, w);
  const goal = new Set(t.ids.map(id => c[id]));
  if (s.ids.some(id => goal.has(c[id]))) return s;
  // the pieces round the start, found in the mesh's own order (the same on every client); of those
  // on the goal's ground the nearest (ties to the first found)
  const seen = new Set<number>(s.ids);
  const q = [...s.ids];
  let best = -1;
  let bd = Infinity;
  let bx = x;
  let by = y;
  for (let i = 0; i < q.length; i++) {
    const p = q[i];
    for (let k = m.adjAt[p]; k < m.adjAt[p + 1]; k++) {
      const j = m.adjN[k];
      if (seen.has(j) || seen.size >= POCKET) continue;
      const [nx, ny] = nearestIn(m.poly[j], x, y);
      const d = sq(nx - x) + sq(ny - y);
      if (d > POCKET_R * POCKET_R) continue;
      seen.add(j);
      q.push(j);
      if (goal.has(c[j]) && d < bd) {
        bd = d;
        best = j;
        bx = nx;
        by = ny;
      }
    }
  }
  if (best < 0) return s;
  return { ids: [best], cost: [0], px: bx, py: by };
}

/**
 * A lower bound of the cost from a node to the goal `d` away (straight) with roads about: a way off
 * the roads costs at least d; a way by road walks at least `from` to its first road node and `to`
 * from its last one at full cost, and the rest at ROAD_COST at best.
 */
function roadEstimate(d: number, from: number, to: number) {
  const off = Math.max(0, from - 1) + to;
  return Math.min(d, d * ROAD_COST + off * (1 - ROAD_COST));
}

interface Search {
  /** the goal was reached (else the node nearest to it is the way's end) */
  found: boolean;
  end: number;
  /** nodes from the first after the start to `end` */
  nodes: number[];
  sx: number;
  sy: number;
  gx: number;
  gy: number;
}

/**
 * A* from (sx, sy) to (gx, gy). `plain`: costs are lengths (no forest, no road), and with `cap` a
 * node whose cheapest finish lies past it is dropped. `guide`: a field (guideField) to tighten the
 * estimate. Null when either point has no ground near.
 */
function search(
  sx: number,
  sy: number,
  gx: number,
  gy: number,
  plain: boolean,
  cap: number,
  guide: number,
  budget = QUICK,
): Search | null {
  const gx0 = gx;
  const gy0 = gy;
  const m = navOf(terrainMap);
  searchRev = footprintsRev();
  const w = ways();
  const total = m.n + w.x.length;
  room(total);
  const t = anchors(m, w, gx, gy);
  const s = outOfPocket(m, w, anchors(m, w, sx, sy), t, sx, sy);
  if (!s || !t) return null;
  gx = t.px;
  gy = t.py;
  // the goal on other ground: out of reach, found without a search over all the start's land. A
  // capped search gives up; else the way goes to the point of the start's ground nearest the goal.
  // (Asked only of a search that did not reach its goal within QUICK nodes: one that did is on the
  // start's ground, and the table, worked out again on every change of the roads or the buildings,
  // is spared. KAN-182)
  const c = budget < Infinity ? null : comps(m, w);
  if (c && !s.ids.some(a => t.ids.some(b => c[a] === c[b]))) {
    if (cap < Infinity || guide < 0) return null;
    const near = nearestOn(m, w, c, s.ids, gx, gy);
    if (!near) return null;
    const to = search(sx, sy, near[0], near[1], plain, cap, -1);
    if (!to) return null;
    return { ...to, found: false, gx, gy };
  }
  searchNo++;
  const no = searchNo;
  heapKeys.length = 0;
  heapVals.length = 0;
  // the goal is a virtual node: from a piece it stands in, the walk from where the way entered
  // that piece to it; from a road node of its bridge, along the planks
  const goalCost = new Map<number, number>();
  t.ids.forEach((id, i) => goalCost.set(id, id < m.n ? -1 : t.cost[i]));
  const roads = !plain && w.x.length > 0;
  const toRoad = roads
    ? Math.min(...t.ids.map(id => (id < m.n ? w.roadDist[id] : 0)))
    : 0;
  const base = guide > 0 && guideOk(m, w) ? fieldAtNode(guide, t.ids) : -1;
  const est = (i: number, x: number, y: number) => {
    const d = Math.sqrt(sq(x - gx) + sq(y - gy));
    let e = roads ? roadEstimate(d, i < m.n ? w.roadDist[i] : 0, toRoad) : d;
    if (base >= 0 && fieldIn[i] === guide) e = Math.max(e, fieldD[i] - base);
    return e;
  };
  // where each start node is entered: the start itself in its piece, the node on its bridge
  s.ids.forEach((id, i) => {
    const g = s.cost[i];
    if (seenIn[id] !== no || g < gScore[id]) {
      const x = id < m.n ? s.px : w.x[id - m.n];
      const y = id < m.n ? s.py : w.y[id - m.n];
      seenIn[id] = no;
      gScore[id] = g;
      enX[id] = x;
      enY[id] = y;
      cameFrom[id] = -1;
      heapPush(id, g + est(id, x, y));
    }
  });
  let best = s.ids[0];
  let bestH = Infinity;
  let bestDone = Infinity;
  let doneAt = -1;
  let it = 0;
  let over = false;
  while (heapKeys.length && it++ < total * 4) {
    if (it > budget) {
      over = true;
      break;
    }
    const top = heapVals[0];
    const cur = heapPop();
    if (closedIn[cur] === no) continue;
    // done once nothing left in the heap can beat the best finish found
    if (doneAt >= 0 && top >= bestDone) break;
    closedIn[cur] = no;
    searchStats.expanded++;
    const g = gScore[cur];
    const cx = enX[cur];
    const cy = enY[cur];
    const fin = goalCost.get(cur);
    if (fin !== undefined) {
      const f = fin < 0 ? Math.sqrt(sq(cx - gx) + sq(cy - gy)) : fin;
      if (g + f < bestDone) {
        bestDone = g + f;
        doneAt = cur;
      }
    }
    const h = Math.sqrt(sq(cx - gx) + sq(cy - gy));
    if (h < bestH) {
      bestH = h;
      best = cur;
    }
    eachNext(m, w, cur, cx, cy, plain, (j, c, jx, jy) => {
      if (closedIn[j] === no) return;
      const ng = g + c;
      if (seenIn[j] === no && ng >= gScore[j]) return;
      const f = ng + est(j, jx, jy);
      if (cap < Infinity && f > cap) return;
      seenIn[j] = no;
      gScore[j] = ng;
      enX[j] = jx;
      enY[j] = jy;
      cameFrom[j] = cur;
      heapPush(j, f);
    });
  }
  heapKeys.length = 0;
  heapVals.length = 0;
  // (past the budget, or not reached: the search again in full, the table asked first, as a
  // search always was; reached within it, the very same answer the full one gives)
  if (budget < Infinity && (over || doneAt < 0))
    return search(sx, sy, gx0, gy0, plain, cap, guide, Infinity);
  lastSearch = it;
  const found = doneAt >= 0;
  const end = found ? doneAt : best;
  const nodes: number[] = [];
  for (let c = end; c !== -1; c = cameFrom[c]) nodes.push(c);
  nodes.reverse();
  return { found, end, nodes, sx: s.px, sy: s.py, gx, gy };
}

/**
 * The point of the ground the nodes `from` stand on (labels c) nearest to (gx, gy): in the piece
 * whose nearest point to it is nearest, or a road node over the water; ties to the lowest node
 */
function nearestOn(
  m: NavMesh,
  w: Ways,
  c: Int32Array,
  from: readonly number[],
  gx: number,
  gy: number,
): Tile | null {
  const on = new Set(from.map(a => c[a]));
  let best: Tile | null = null;
  let bd = Infinity;
  for (let i = 0; i < m.n; i++) {
    if (!on.has(c[i])) continue;
    // (a piece whose centre lies farther than the best found plus its own reach cannot beat it)
    const p = m.poly[i];
    let reach = 0;
    for (let k = 0; k < p.length; k += 2)
      reach = Math.max(reach, sq(p[k] - m.cx[i]) + sq(p[k + 1] - m.cy[i]));
    const dc = Math.sqrt(sq(m.cx[i] - gx) + sq(m.cy[i] - gy));
    if (best && dc - Math.sqrt(reach) >= bd) continue;
    const [px, py] = nearestIn(p, gx, gy);
    const d = Math.sqrt(sq(px - gx) + sq(py - gy));
    if (d < bd) {
      bd = d;
      best = [px, py];
    }
  }
  for (let r = 0; r < w.x.length; r++) {
    if (!on.has(c[m.n + r]) || w.poly[r] >= 0) continue;
    const d = Math.sqrt(sq(w.x[r] - gx) + sq(w.y[r] - gy));
    if (d < bd) {
      bd = d;
      best = [w.x[r], w.y[r]];
    }
  }
  return best;
}

/** the cross product of (b - a) and (c - a): which side of a→b the point c lies */
const side = (
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);

/**
 * The way from (ax, ay) through the pieces `run` (each next to the one before) to (bx, by), pulled
 * taut across their portals (the simple stupid funnel): the corners it turns at, then (bx, by).
 */
function funnel(
  m: NavMesh,
  run: number[],
  ax: number,
  ay: number,
  bx: number,
  by: number,
  out: Tile[],
) {
  const from = out.length;
  // the portals, each as its left and right end seen walking from one piece into the next
  const L: number[] = [ax, ay];
  const R: number[] = [ax, ay];
  for (let i = 0; i + 1 < run.length; i++) {
    const a = run[i];
    const b = run[i + 1];
    let p = -1;
    for (let k = m.adjAt[a]; k < m.adjAt[a + 1]; k++)
      if (m.adjN[k] === b) {
        p = k;
        break;
      }
    if (p < 0) continue;
    const x0 = m.adjP[p * 4];
    const y0 = m.adjP[p * 4 + 1];
    const x1 = m.adjP[p * 4 + 2];
    const y1 = m.adjP[p * 4 + 3];
    // walking from a's centre out through the portal's middle, the end on the left has the
    // greater side
    const mx = (x0 + x1) / 2;
    const my = (y0 + y1) / 2;
    if (
      side(m.cx[a], m.cy[a], mx, my, x0, y0) >
      side(m.cx[a], m.cy[a], mx, my, x1, y1)
    ) {
      L.push(x0, y0);
      R.push(x1, y1);
    } else {
      L.push(x1, y1);
      R.push(x0, y0);
    }
  }
  L.push(bx, by);
  R.push(bx, by);
  const n = L.length / 2;
  let apx = ax;
  let apy = ay;
  let lx = L[0];
  let ly = L[1];
  let rx = R[0];
  let ry = R[1];
  let li = 0;
  let ri = 0;
  for (let i = 1; i < n; i++) {
    const plx = L[i * 2];
    const ply = L[i * 2 + 1];
    const prx = R[i * 2];
    const pry = R[i * 2 + 1];
    // the right side: tighten it, or the funnel crosses over and the left end is a corner
    if (side(apx, apy, rx, ry, prx, pry) >= 0) {
      if ((apx === rx && apy === ry) || side(apx, apy, lx, ly, prx, pry) < 0) {
        rx = prx;
        ry = pry;
        ri = i;
      } else {
        out.push([lx, ly]);
        apx = lx;
        apy = ly;
        rx = lx;
        ry = ly;
        ri = li;
        i = li;
        continue;
      }
    }
    // the left side, the same mirrored
    if (side(apx, apy, lx, ly, plx, ply) <= 0) {
      if ((apx === lx && apy === ly) || side(apx, apy, rx, ry, plx, ply) > 0) {
        lx = plx;
        ly = ply;
        li = i;
      } else {
        out.push([rx, ry]);
        apx = rx;
        apy = ry;
        lx = rx;
        ly = ry;
        li = ri;
        i = ri;
        continue;
      }
    }
  }
  const last = out[out.length - 1];
  if (!last || last[0] !== bx || last[1] !== by) out.push([bx, by]);
  smooth(out, from, ax, ay);
}

/**
 * Drops the corners of out[from..] that the way does not need: from each point kept (the first
 * being (ax, ay)), on straight to the farthest later point in plain sight. The funnel pulls the way
 * taut inside the pieces A* chose; this pulls it taut across them too.
 */
function smooth(out: Tile[], from: number, ax: number, ay: number) {
  const pts = out.splice(from);
  let cx = ax;
  let cy = ay;
  let i = 0;
  while (i < pts.length) {
    let j = pts.length - 1;
    while (j > i && !openLine(cx, cy, pts[j][0], pts[j][1], STRAIGHT_MARGIN))
      j--;
    out.push(pts[j]);
    [cx, cy] = pts[j];
    i = j + 1;
  }
}

/** a corner is dropped only for a line this much clearer of the edge than a stand needs, tiles
 * (on the mesh's own edge: the line never grazes a corner the funnel turned at) */
const STRAIGHT_MARGIN = 0.05;

/** two points of a way closer than this are one, tiles */
const SAME = 0.1;

/** the points of a found way: the runs of pieces pulled taut, the road nodes as they stand */
function pointsOf(
  m: NavMesh,
  w: Ways,
  sr: Search,
  gx: number,
  gy: number,
): Tile[] {
  const out: Tile[] = [];
  let ax = sr.sx;
  let ay = sr.sy;
  let run: number[] = [];
  for (const id of sr.nodes) {
    if (id < m.n) {
      run.push(id);
      continue;
    }
    const r = id - m.n;
    if (run.length) {
      funnel(m, run, ax, ay, w.x[r], w.y[r], out);
      run = [];
    } else out.push([w.x[r], w.y[r]]);
    ax = w.x[r];
    ay = w.y[r];
  }
  if (run.length) funnel(m, run, ax, ay, gx, gy, out);
  else out.push([gx, gy]);
  // no two points within a hair of each other (the later kept: the goal stays exact), none on the
  // start itself
  const clean: Tile[] = [];
  let px = sr.sx;
  let py = sr.sy;
  for (const p of out) {
    if (sq(p[0] - px) + sq(p[1] - py) < SAME * SAME) {
      if (clean.length) clean[clean.length - 1] = p;
      else if (sq(p[0] - sr.sx) + sq(p[1] - sr.sy) < 1e-18) continue;
      else clean.push(p);
    } else clean.push(p);
    px = p[0];
    py = p[1];
  }
  return skirt(clean, sr.sx, sr.sy);
}

/** turns round a rim, nearest first: cos and sin of 0, ±30°, ±60° … 180° (no trigonometry) */
const RIM_TURNS: readonly (readonly [number, number])[] = (() => {
  const c = [1, 0.8660254037844386, 0.5, 0, -0.5, -0.8660254037844386, -1];
  const s = [0, 0.5, 0.8660254037844386, 1, 0.8660254037844386, 0.5, 0];
  const out: [number, number][] = [[1, 0]];
  for (let k = 1; k < 7; k++) {
    out.push([c[k], s[k]]);
    if (k < 6) out.push([c[k], -s[k]]);
  }
  return out;
})();

/** a way passes a building's footprint this far out from its rim at least, tiles (BODY plus a hair) */
const SKIRT = BODY + 0.15;
/** detour points stand this much farther out than SKIRT asks (a chord, not the arc) */
const SKIRT_OUT = 1.2;
/** at most this many detours a way (a ring of posts never loops it) */
const SKIRTS = 24;

/**
 * Is (bx, by) in plain sight from (ax, ay): the straight line clear of the ground's edge and of
 * every building's footprint (a gate along its road aside)
 */
export function inSight(ax: number, ay: number, bx: number, by: number) {
  if (!openLine(ax, ay, bx, by, 0.05)) return false;
  // (the buildings passed through a gate: most lines meet none, so made only once one is)
  let skip: Set<Building> | undefined;
  for (;;) {
    const hit = buildingAcross(ax, ay, bx, by, BODY, skip);
    if (!hit) return true;
    if (!openThrough(ax, ay, bx, by, hit.b)) return false;
    (skip ??= new Set<Building>()).add(hit.b);
  }
}

/** on the ground itself (not the planks over the water) */
const ground = (x: number, y: number) => clearAt(x, y) >= NAV_R - 0.05;

/** is the straight bit (ax, ay)-(bx, by) walkable all along, building b's footprint aside (a way
 * round it is laid afterwards) */
function walkLine(ax: number, ay: number, bx: number, by: number, b: Building) {
  const r = footprint(b) + SKIRT;
  const dx = bx - ax;
  const dy = by - ay;
  const n = Math.max(1, Math.ceil(Math.sqrt(dx * dx + dy * dy) / 0.1));
  for (let i = 0; i <= n; i++) {
    const x = ax + (dx * i) / n;
    const y = ay + (dy * i) / n;
    if (sq(x - b.x) + sq(y - b.y) < r * r) continue;
    if (!walkable(x, y)) return false;
  }
  return true;
}

/** does the straight bit (ax, ay)-(bx, by) stay walkable where it passes building b (its gate) */
function openThrough(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  b: Building,
) {
  const r = footprint(b) + BODY;
  const dx = bx - ax;
  const dy = by - ay;
  const n = Math.max(1, Math.ceil(Math.sqrt(dx * dx + dy * dy) / 0.1));
  for (let i = 0; i <= n; i++) {
    const x = ax + (dx * i) / n;
    const y = ay + (dy * i) / n;
    if (sq(x - b.x) + sq(y - b.y) < r * r && !walkable(x, y)) return false;
  }
  return true;
}

/**
 * The way taken round the buildings (KAN-169): the mesh knows the land, not the posts, so a straight
 * bit that cuts a footprint gets two points round it on the side it passes (the other when that side
 * is water), and a point inside one is moved out onto its rim. No tiles: circles round centres.
 */
function skirt(pts: Tile[], sx: number, sy: number): Tile[] {
  const out = pts.slice();
  // a point inside a footprint (the goal on a post): out onto its rim, toward where the way comes from
  for (let i = 0; i < out.length; i++) {
    const b = buildingAt(out[i][0], out[i][1], SKIRT);
    if (!b) continue;
    const [fx0, fy0] = i ? out[i - 1] : [sx, sy];
    // a point in a building's gate, on the road through it, stays (a bridge may start there); the
    // way goes in through the gate's mouth nearest to where it comes from, unless it is in already
    if (walkable(out[i][0], out[i][1])) {
      if (openThrough(fx0, fy0, out[i][0], out[i][1], b)) continue;
      const ms = gateMouths(b);
      let bm = -1;
      let bd = Infinity;
      for (let k = 0; k < ms.length; k += 2) {
        if (!walkable(ms[k], ms[k + 1])) continue;
        if (!openThrough(ms[k], ms[k + 1], out[i][0], out[i][1], b)) continue;
        // the nearest whose mouth it can walk straight to (round the building: not across the
        // water to the planks' side); any other only when none is
        let d = sq(ms[k] - fx0) + sq(ms[k + 1] - fy0);
        if (!walkLine(fx0, fy0, ms[k], ms[k + 1], b)) d += 1e6;
        // a mouth on the planks is for one coming off them
        if (ground(fx0, fy0) && !ground(ms[k], ms[k + 1])) d += 1e6;
        if (d < bd) {
          bd = d;
          bm = k;
        }
      }
      if (bm >= 0) {
        out.splice(i, 0, [ms[bm], ms[bm + 1]]);
        i++;
      }
      continue;
    }
    const [fx, fy] = i ? out[i - 1] : [sx, sy];
    let dx = out[i][0] - b.x;
    let dy = out[i][1] - b.y;
    let l = Math.sqrt(dx * dx + dy * dy);
    if (l < 1e-6) {
      dx = fx - b.x;
      dy = fy - b.y;
      l = Math.sqrt(dx * dx + dy * dy) || 1;
    }
    // onto its rim, toward where the way comes from; round the rim to the nearest free spot when
    // that one is not (the shore there), the point left out when none is
    const ux = dx / l;
    const uy = dy / l;
    let moved = false;
    for (const r of [(footprint(b) + SKIRT) * 1.05, footprint(b) + BODY + 0.08])
      for (const [c, s] of RIM_TURNS) {
        if (moved) break;
        const px = b.x + (ux * c - uy * s) * r;
        const py = b.y + (ux * s + uy * c) * r;
        if (walkable(px, py)) {
          out[i] = [px, py];
          moved = true;
        }
      }
    if (!moved && i < out.length - 1) {
      out.splice(i, 1);
      i--;
    }
  }
  let ax = sx;
  let ay = sy;
  let added = 0;
  // the buildings a bit no longer looks at: those its detour already goes round
  const done = new Map<Tile, Set<Building>>();
  for (let i = 0; i < out.length && added < SKIRTS; i++) {
    const [bx, by] = out[i];
    // from inside a building (in its gate) out through its closed side: by the gate's mouth
    // nearest to where it goes instead
    const inB = buildingAt(ax, ay, BODY);
    if (
      inB &&
      !done.get(out[i])?.has(inB) &&
      !openThrough(ax, ay, bx, by, inB)
    ) {
      const ms = gateMouths(inB);
      let bm = -1;
      let bd = Infinity;
      for (let k = 0; k < ms.length; k += 2) {
        if (!walkable(ms[k], ms[k + 1])) continue;
        if (!openThrough(ax, ay, ms[k], ms[k + 1], inB)) continue;
        let d = sq(ms[k] - bx) + sq(ms[k + 1] - by);
        if (!walkLine(ms[k], ms[k + 1], bx, by, inB)) d += 1e6;
        if (ground(bx, by) && !ground(ms[k], ms[k + 1])) d += 1e6;
        if (d < bd) {
          bd = d;
          bm = k;
        }
      }
      added++;
      if (bm >= 0) {
        const m: Tile = [ms[bm], ms[bm + 1]];
        for (const q of [m, out[i]]) {
          const s = done.get(q) ?? new Set<Building>();
          s.add(inB);
          done.set(q, s);
        }
        out.splice(i, 0, m);
        i--;
        continue;
      }
    }
    // a bit through a building's gate (along its road) passes; any other cut gets a detour
    const skip = new Set(done.get(out[i]));
    let hit = buildingAcross(ax, ay, bx, by, SKIRT, skip);
    while (hit && openThrough(ax, ay, bx, by, hit.b)) {
      skip.add(hit.b);
      hit = buildingAcross(ax, ay, bx, by, SKIRT, skip);
    }
    if (!hit) {
      ax = bx;
      ay = by;
      continue;
    }
    const c = hit.b;
    const R = (footprint(c) + SKIRT) * SKIRT_OUT;
    const sdx = bx - ax;
    const sdy = by - ay;
    const sl = Math.sqrt(sdx * sdx + sdy * sdy) || 1;
    const ux = sdx / sl;
    const uy = sdy / sl;
    // the side the bit passes the centre on (its left when it heads straight at it)
    let nx = ax + sdx * hit.t - c.x;
    let ny = ay + sdy * hit.t - c.y;
    let nl = Math.sqrt(nx * nx + ny * ny);
    if (nl < 1e-6) {
      nx = uy;
      ny = -ux;
      nl = 1;
    }
    nx /= nl;
    ny /= nl;
    const round = (s: number, r: number): Tile[] | null => {
      const pts2: Tile[] = [];
      for (const k of [-0.7, 0.7]) {
        const qx = nx * s + ux * k;
        const qy = ny * s + uy * k;
        const ql = Math.sqrt(qx * qx + qy * qy);
        const p: Tile = [c.x + (qx / ql) * r, c.y + (qy / ql) * r];
        if (!walkable(p[0], p[1])) return null;
        pts2.push(p);
      }
      return pts2;
    };
    // on the side it passes, then the other; well clear first, then close by its rim (a narrow
    // gap between the building and the shore), then wide
    const tight = footprint(c) + BODY + 0.08;
    let det: Tile[] | null = null;
    for (const r of [R, tight, R * 1.4])
      for (const s of [1, -1]) det ??= round(s, r);
    added++;
    if (!det) {
      ax = bx;
      ay = by;
      continue;
    }
    // look at the new bits again (another building may stand by this one), not at this one
    for (const q of [...det, out[i]]) {
      const s = done.get(q) ?? new Set<Building>();
      s.add(c);
      done.set(q, s);
    }
    out.splice(i, 0, ...det);
    i--;
  }
  return out;
}

/**
 * The way from (sx, sy) to (tx, ty) (points, tiles): the points to walk through, the last the goal
 * (or, when the goal cannot be reached, the point nearest to it that can). Null when the start or
 * the goal has no ground near, or the start already stands at the nearest point. `guide`: a group's
 * field (guideField) to steer the search. `cap`: no way dearer than this is looked for (its cost,
 * tiles at the walking pace): a goal out of reach then costs only the ground within the cap, not
 * every piece the start's land holds.
 */
export function findPath(
  sx: number,
  sy: number,
  tx: number,
  ty: number,
  guide = 0,
  cap = Infinity,
): Tile[] | null {
  lastSearch = 0;
  reached = false;
  const sr = search(sx, sy, tx, ty, false, cap, guide);
  if (!sr) return null;
  reached = sr.found;
  const m = navOf(terrainMap);
  const w = ways();
  let gx = sr.gx;
  let gy = sr.gy;
  if (!sr.found) {
    // out of reach: to the point of the nearest node's piece nearest to the goal
    const e = sr.end;
    if (e < m.n) [gx, gy] = nearestIn(m.poly[e], gx, gy);
    else {
      gx = w.x[e - m.n];
      gy = w.y[e - m.n];
    }
  }
  const p = pointsOf(m, w, sr, gx, gy);
  return p.length ? p : null;
}

/** a search runs this many nodes before it asks whether the goal is on its ground at all */
const QUICK = 3000;

/** did the last findPath reach its goal (within its cap), or only the point nearest to it */
let reached = false;
export const pathReached = () => reached;

/**
 * Is there a walk from (sx, sy) to (tx, ty) no longer than `cap` tiles (over the land and the
 * standing bridges)? Lengths only (a road or a forest does not change how far it is); the search
 * drops every node whose cheapest finish lies past the cap, so a river with no bridge near costs
 * only the ground round the start.
 */
export function walkWithin(
  sx: number,
  sy: number,
  tx: number,
  ty: number,
  cap: number,
): boolean {
  if (sq(sx - tx) + sq(sy - ty) > cap * cap) return false;
  // in plain sight: the straight way, no search
  if (openLine(sx, sy, tx, ty)) return true;
  const sr = search(sx, sy, tx, ty, true, cap + 2, 0);
  if (!sr || !sr.found) return false;
  const m = navOf(terrainMap);
  searchRev = footprintsRev();
  const w = ways();
  const p = pointsOf(m, w, sr, sr.gx, sr.gy);
  let l = 0;
  let x = sr.sx;
  let y = sr.sy;
  for (const [px, py] of p) {
    l += Math.sqrt(sq(px - x) + sq(py - y));
    x = px;
    y = py;
  }
  return l <= cap;
}

/** the field's arrays still belong to the active match's graph */
const guideOk = (m: NavMesh, w: Ways) =>
  !!fieldOf && fieldOf.m === m && fieldOf.w === w;

/** the smallest field value of the nodes `ids` (-1 when the field settled none) */
function fieldAtNode(no: number, ids: readonly number[]) {
  let d = -1;
  for (const id of ids)
    if (fieldIn[id] === no && (d < 0 || fieldD[id] < d)) d = fieldD[id];
  return d;
}

/**
 * A group's guide (KAN-136): the cost of the cheapest walk from a node to the group's target, for
 * every node settled by one search back from the target (Dijkstra over the same costs as A*). Its
 * places in the ranks are taken only where the target is reached by a short walk (not on the far
 * bank of a river beside it), and every unit's A* to its place uses it as an estimate. Searches
 * until every point of `need` is settled (or found out of reach), then `slack` further, and at
 * least out to `floor`. `plain`: lengths only (a road or a forest does not change how far it is),
 * as walkWithin measures. Returns the field's number (for fieldAt and findPath's `guide`); 0 when the
 * target has no ground near.
 */
export function guideField(
  tx: number,
  ty: number,
  need: readonly (readonly [number, number])[],
  slack: number,
  floor: number,
  plain = false,
): number {
  const m = navOf(terrainMap);
  searchRev = footprintsRev();
  const w = ways();
  const total = m.n + w.x.length;
  room(total);
  const t = anchors(m, w, tx, ty);
  if (!t) return 0;
  fieldNo++;
  const no = fieldNo;
  fieldOf = { m, w };
  let left = 0;
  const c = comps(m, w);
  for (const [x, y] of need) {
    const a = anchors(m, w, x, y);
    // (a unit on other ground than the target is never reached: not waited for)
    if (!a || !a.ids.some(i => t.ids.some(j => c[i] === c[j]))) continue;
    for (const id of a.ids)
      if (fieldNeed[id] !== no) {
        fieldNeed[id] = no;
        left++;
      }
  }
  let limit = left ? Infinity : floor;
  heapKeys.length = 0;
  heapVals.length = 0;
  t.ids.forEach((id, i) => {
    fieldD[id] = t.cost[i];
    fieldSeen[id] = no;
    fenX[id] = id < m.n ? t.px : w.x[id - m.n];
    fenY[id] = id < m.n ? t.py : w.y[id - m.n];
    heapPush(id, t.cost[i]);
  });
  while (heapKeys.length) {
    const cur = heapPop();
    if (fieldIn[cur] === no) continue;
    const d = fieldD[cur];
    if (d > limit) break;
    fieldIn[cur] = no;
    searchStats.settled++;
    if (fieldNeed[cur] === no && --left === 0)
      limit = Math.max(d + slack, floor);
    eachNext(m, w, cur, fenX[cur], fenY[cur], plain, (j, c, jx, jy) => {
      if (fieldIn[j] === no) return;
      const nd = d + c;
      if (fieldSeen[j] !== no || nd < fieldD[j]) {
        fieldSeen[j] = no;
        fieldD[j] = nd;
        fenX[j] = jx;
        fenY[j] = jy;
        heapPush(j, nd);
      }
    });
  }
  heapKeys.length = 0;
  heapVals.length = 0;
  return no;
}

/** the walk from (x, y) to the field's target, or -1 where the field did not settle its ground */
export function fieldAt(no: number, x: number, y: number) {
  if (!no) return -1;
  const m = navOf(terrainMap);
  const w = ways();
  if (!guideOk(m, w)) return -1;
  const a = anchors(m, w, x, y);
  if (!a) return -1;
  let d = -1;
  a.ids.forEach((id, i) => {
    if (fieldIn[id] !== no) return;
    const v =
      id < m.n
        ? fieldD[id] + Math.sqrt(sq(a.px - fenX[id]) + sq(a.py - fenY[id]))
        : fieldD[id] + a.cost[i];
    if (d < 0 || v < d) d = v;
  });
  return d;
}

/** the walkable point nearest to (x, y) within `r` tiles (itself on the ground or a bridge), or null */
export function nearestPass(x: number, y: number, r = 8): Tile | null {
  const m = navOf(terrainMap);
  const id = polyAt(m, x, y);
  if (id >= 0) return [x, y];
  const lanes = laneEnds();
  for (let i = 0; i < lanes.length; i += 4) {
    const ax = lanes[i];
    const ay = lanes[i + 1];
    const dx = lanes[i + 2] - ax;
    const dy = lanes[i + 3] - ay;
    const l2 = dx * dx + dy * dy;
    const t = l2 ? ((x - ax) * dx + (y - ay) * dy) / l2 : 0;
    if (t <= 0 || t >= 1) continue;
    if (sq(ax + dx * t - x) + sq(ay + dy * t - y) <= STRIP * STRIP)
      return [x, y];
  }
  const n = nearestPoly(m, x, y, r);
  return n ? [n.x, n.y] : null;
}
