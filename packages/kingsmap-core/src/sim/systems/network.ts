/** Road network: links between posts, cut roads, territory, population capacity and supply. */
import type { PreviewRoad, RoadPreview } from '@kingmap-rts/kingsmap-types';
import type { Building, Player, Unit } from '../world/types';
import { SITE_TYPES } from '../config/buildings';
import {
  RESOURCES,
  TUNE,
  YIELD_CRYSTAL,
  YIELD_FOREST,
  YIELD_GRAIN,
  YIELD_ORE,
  YIELD_PLAIN,
} from '../config/economy';
import { Deposit, SEATS } from '../config/map';
import {
  HQ_RADIUS,
  POST_RADIUS,
  ROAD_BETA,
  ROAD_DETOUR,
} from '../config/network';
import { WAGON_R } from '../config/units';
import { claimRadius, hasPerk, roadLength, siteWorkers } from '../modifiers';
import { G, matchState, depositMap, sites, terrainMap } from '../state';
import { updateBridges } from './bridges';
import { updateRoads } from './roadways';
import { captureTick } from './capture';
import { hostile, supplyDeps } from './diplomacy';
import { roadRoute } from './roads';
import { routeLength } from './roadTravel';
import { builderTick, sabotageTick } from './sabotage';
import { UnitBuckets } from './unitBuckets';
import { dist, segmentDist, sq } from '../util/geometry';
import { FIELD_H, FIELD_SUB, FIELD_W, inField } from '../world/field';
import { forestOf, mountainOf, waterOf } from '../world/navmesh';
import { CLAIM, claimAt } from '../world/territory';
import { depositFields, depositIn } from '../world/deposits';
import { isDepot, linkKey } from '../world/entities';
import { logEvent, msg, notify } from '../world/events';

// enum codes read once: `Terrain.X` / `Deposit.X` go through CommonJS re-export getters, which cost
// about a third of tick time when read per tile (KAN-88)
const ORE = Deposit.Ore;
const CRYSTAL = Deposit.Crystal;
const GRAIN = Deposit.Grain;

/** what linkBlocked says (one object, filled again by every call: read it before the next) */
const cutNow = { blocked: false, by: -1 };
/** per seat: its troops on the road being looked at (linkBlocked's scratch) */
const onRoad = new Array<number>(SEATS).fill(0);

/**
 * Is the road a–b cut for its owner? `by` is the seat with the most soldiers on it (-1 when it
 * burns). The units along it come from `ub` when given (the network update files them once,
 * KAN-184), else from all of G.units; the answer is the same. The result is reused by the next call.
 */
export function linkBlocked(
  a: Building,
  b: Building,
  owner: number,
  ub?: UnitBuckets,
): { blocked: boolean; by: number } {
  if ((G.sab.get(linkKey(a, b)) || 0) > G.t) {
    cutNow.blocked = true;
    cutNow.by = -1;
    return cutNow;
  }
  const ax = a.x;
  const ay = a.y;
  const bx = b.x;
  const by = b.y;
  let foe = 0;
  let fr = 0;
  onRoad.fill(0);
  const us = G.units;
  const near = ub ? ub.along(ax, ay, bx, by, 1.2) : null;
  const n = near ? near.length : us.length;
  for (let k = 0; k < n; k++) {
    const u = us[near ? near[k] : k];
    if (u.dead) continue;
    if (
      u.x < Math.min(ax, bx) - 1.2 ||
      u.x > Math.max(ax, bx) + 1.2 ||
      u.y < Math.min(ay, by) - 1.2 ||
      u.y > Math.max(ay, by) + 1.2
    )
      continue;
    if (segmentDist(u.x, u.y, ax, ay, bx, by) <= 1.1) {
      const nn = u.n || 1;
      if (u.owner === owner) fr += nn;
      else if (hostile(owner, u.owner)) {
        foe += nn;
        onRoad[u.owner] += nn;
      }
    }
  }
  let most = onRoad[0];
  let cutter = 0;
  for (let i = 1; i < SEATS; i++)
    if (onRoad[i] > most) {
      most = onRoad[i];
      cutter = i;
    }
  cutNow.by = cutter;
  cutNow.blocked =
    a.spec === 'fort' || b.spec === 'fort'
      ? foe >= 3 && foe > fr * 2
      : foe > 0 && foe > fr;
  return cutNow;
}

/**
 * The land the posts that are linked now claim, as circles (territory.ts: World.claims): oldest
 * first, each disc round its post's centre. First come, first served: a newer post never takes land
 * that already belongs to another kingdom, its land simply flows around the border. Between your
 * own posts the nearest wins. A disc's radius is sqrt(R² + 0.5) for a claim of R tiles: the area the
 * tile claims had (every tile whose centre lay within that), so no realm's land grows or shrinks.
 * Pure: reads only the buildings.
 */
export function makeClaims(): number[] {
  const c: number[] = [];
  const claim = G.buildings
    .filter(b => !b.dead && isDepot(b) && b.linked)
    .sort((a, b) => a.id - b.id);
  for (const b of claim) {
    const R = b.type === 'hq' ? HQ_RADIUS : claimRadius(b);
    c.push(
      b.owner,
      b.id,
      b.x,
      b.y,
      Math.sqrt(R * R + 0.5),
      b.type === 'hq' ? 1 : 0,
    );
  }
  return c;
}

/** the lattice the land is measured on: FIELD_SUB cells a tile, each a share of a tile's yield */
const SUBC = FIELD_SUB;
const CELL = 1 / (SUBC * SUBC);

/**
 * What each lattice cell of a map is, by its middle: 0 no land (water or mountain), 1 plain, 2
 * forest, plus 4 × its deposit (ore, grain, crystal: the smooth patches, deposits.ts). Kept per
 * map, worked out again when its terrain or deposit codes change (a test, the scene sandbox).
 */
let cellsFor: {
  terrain: object;
  deposits: object;
  sum: string;
  c: Uint8Array;
} | null = null;
/** a checksum of a map's codes (to tell when the cells must be worked out again) */
function sumOf(a: ArrayLike<number>) {
  let h = 0x811c9dc5;
  for (let i = 0; i < a.length; i++) {
    h ^= a[i];
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function landCells(): Uint8Array {
  const sum = `${sumOf(terrainMap)}:${sumOf(depositMap)}`;
  if (
    cellsFor &&
    cellsFor.terrain === terrainMap &&
    cellsFor.deposits === depositMap &&
    cellsFor.sum === sum
  )
    return cellsFor.c;
  const W = FIELD_W;
  const H = FIELD_H;
  const c = new Uint8Array(W * H);
  const water = waterOf(terrainMap);
  const mountain = mountainOf(terrainMap);
  const forest = forestOf(terrainMap);
  const deps = depositFields(depositMap);
  for (let Y = 0; Y < H; Y++)
    for (let X = 0; X < W; X++) {
      const x = (X + 0.5) / SUBC;
      const y = (Y + 0.5) / SUBC;
      if (inField(water, x, y) || inField(mountain, x, y)) continue;
      const kind = inField(forest, x, y) ? 2 : 1;
      c[Y * W + X] = kind + 4 * depositIn(deps, x, y);
    }
  cellsFor = { terrain: terrainMap, deposits: depositMap, sum, c };
  return c;
}

/** the land measured: per post its yields, per realm its land and its people's work */
interface Measured {
  /** lattice cells held by each realm (all, land, the work its deposits and forests give) */
  cells: number[];
  land: number[];
  labor: number[];
}

/** the lattice cells inside the clearings round the buildings (their forest is cut, KAN-169) */
function clearedCells(): Uint8Array {
  const W = FIELD_W;
  const H = FIELD_H;
  const out = new Uint8Array(W * H);
  const c = G.clearings;
  for (let i = 0; i < c.length; i += 3) {
    const r = c[i + 2];
    const X0 = Math.max(0, Math.floor((c[i] - r) * SUBC));
    const X1 = Math.min(W - 1, Math.floor((c[i] + r) * SUBC));
    const Y0 = Math.max(0, Math.floor((c[i + 1] - r) * SUBC));
    const Y1 = Math.min(H - 1, Math.floor((c[i + 1] + r) * SUBC));
    for (let Y = Y0; Y <= Y1; Y++)
      for (let X = X0; X <= X1; X++)
        if (
          sq((X + 0.5) / SUBC - c[i]) + sq((Y + 0.5) / SUBC - c[i + 1]) <
          r * r
        )
          out[Y * W + X] = 1;
  }
  return out;
}

/** a cell's kind with the forest in a clearing cut: plain ground there */
const kindAt = (kinds: Uint8Array, cut: Uint8Array, k: number) =>
  (kinds[k] & 3) === 2 && cut[k] ? (kinds[k] & ~3) | 1 : kinds[k];

/**
 * The lattice as last measured (measureLand, KAN-169): each cell's realm (-1 nobody), the post its
 * yield goes to and its kind, with integer counts of the cells per realm and per post. A network
 * recompute that changes a few claims (a post built, taken, burnt) or clearings measures again only
 * the cells inside those discs; the counts are whole numbers, so they come out the same however
 * the map got here (a game restored from a snapshot measures from scratch and agrees exactly).
 * Kept outside the match: a pure cache of the claims, the clearings and the map.
 */
let measure: {
  kinds: Uint8Array;
  claims: string[];
  clears: string[];
  own: Int8Array;
  dep: Int32Array;
  kind: Uint8Array;
  /** per realm: cells held, of them land, deposit cells, forest cells */
  seat: number[][];
  /** post id -> its cells of ore, crystal, grain, forest, plain */
  post: Map<number, number[]>;
} | null = null;

/** a claim (or a clearing) as one string, to tell which changed */
function pieces(a: readonly number[], n: number) {
  const out: string[] = [];
  for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n).join(','));
  return out;
}

/** the counts' slot for a cell of kind `kind` (0 ore, 1 crystal, 2 grain, 3 forest, 4 plain) */
function slotOf(kind: number) {
  const d = kind >> 2;
  if (d === ORE) return 0;
  if (d === CRYSTAL) return 1;
  if (d === GRAIN) return 2;
  return (kind & 3) === 2 ? 3 : 4;
}

/** adds (s = 1) or takes away (s = -1) cell k as it stands in the measure */
function count(m: NonNullable<typeof measure>, k: number, s: number) {
  const o = m.own[k];
  if (o < 0) return;
  const q = m.seat[o];
  q[0] += s;
  const kind = m.kind[k];
  if (!kind) return;
  q[1] += s;
  if (kind >> 2) q[2] += s;
  else if ((kind & 3) === 2) q[3] += s;
  let p = m.post.get(m.dep[k]);
  if (!p) m.post.set(m.dep[k], (p = [0, 0, 0, 0, 0]));
  p[slotOf(kind)] += s;
}

function measureLand(c: readonly number[]): Measured {
  const W = FIELD_W;
  const H = FIELD_H;
  const kinds = landCells();
  const claims = pieces(c, CLAIM);
  const clears = pieces(G.clearings, 3);
  // the boxes of lattice cells to measure again
  const boxes: number[] = [];
  const box = (x: number, y: number, r: number) =>
    boxes.push(
      Math.max(0, Math.floor((x - r) * SUBC)),
      Math.max(0, Math.floor((y - r) * SUBC)),
      Math.min(W - 1, Math.floor((x + r) * SUBC)),
      Math.min(H - 1, Math.floor((y + r) * SUBC)),
    );
  let m = measure;
  if (!m || m.kinds !== kinds) {
    m = measure = {
      kinds,
      claims: [],
      clears: [],
      own: new Int8Array(W * H).fill(-1),
      dep: new Int32Array(W * H),
      kind: new Uint8Array(W * H),
      seat: Array.from({ length: SEATS }, () => [0, 0, 0, 0]),
      post: new Map(),
    };
  }
  // the claims and clearings that came or went: their discs (a claim's order among those holding a
  // cell only matters where its own disc lies)
  const diff = (was: string[], now: string[], fn: (v: number[]) => void) => {
    const a = new Set(was);
    const b = new Set(now);
    for (const p of was) if (!b.has(p)) fn(p.split(',').map(Number));
    for (const p of now) if (!a.has(p)) fn(p.split(',').map(Number));
  };
  diff(m.claims, claims, v => box(v[2], v[3], v[4]));
  diff(m.clears, clears, v => box(v[0], v[1], v[2]));
  if (boxes.length) {
    const cut = clearedCells();
    const done = new Uint8Array(W * H);
    for (let b = 0; b < boxes.length; b += 4)
      for (let Y = boxes[b + 1]; Y <= boxes[b + 3]; Y++)
        for (let X = boxes[b]; X <= boxes[b + 2]; X++) {
          const k = Y * W + X;
          if (done[k]) continue;
          done[k] = 1;
          count(m, k, -1);
          const at = claimAt(c, (X + 0.5) / SUBC, (Y + 0.5) / SUBC);
          m.own[k] = at.owner;
          m.dep[k] = at.owner < 0 ? 0 : at.dep;
          m.kind[k] = kindAt(kinds, cut, k);
          count(m, k, 1);
        }
  }
  m.claims = claims;
  m.clears = clears;
  // the yields of each post from its cells
  // (a post the measure has seen may be gone, its cells counted out: after a restored snapshot its
  // id may even be a unit's now)
  for (const [id, p] of m.post) {
    const b = G.byId.get(id);
    if (!b || b.dead || b.kind !== 'b') continue;
    b.yld.wood += (p[3] * YIELD_FOREST + p[4] * YIELD_PLAIN) * CELL;
    b.yld.ore += p[0] * YIELD_ORE * CELL;
    b.yld.food += (p[2] * YIELD_GRAIN + p[4] * YIELD_PLAIN) * CELL;
    b.yld.crystal += p[1] * YIELD_CRYSTAL * TUNE.crystal * CELL;
  }
  return {
    cells: m.seat.map(q => q[0] * CELL),
    land: m.seat.map(q => q[1] * CELL),
    labor: m.seat.map(q => (q[2] * 0.6 + q[3] * 0.15) * CELL),
  };
}

/**
 * What a new post of `seat` with its centre at (x, y) would bring (KAN-162, the preview while
 * placing one): the free land its disc would claim (land nobody holds now, tiles of area), what
 * that land yields a minute, and the production sites on it nobody holds. An estimate: the people
 * at work and the roads still decide what arrives.
 */
export function claimGain(seat: number, x: number, y: number) {
  const p = G.players[seat];
  const R = POST_RADIUS + (p && hasPerk(p, 'claim') ? 1 : 0);
  const r = Math.sqrt(R * R + 0.5);
  const out = { land: 0, wood: 0, ore: 0, food: 0, crystal: 0, sites: 0, r };
  const kinds = landCells();
  const cut = clearedCells();
  const W = FIELD_W;
  const X0 = Math.max(0, Math.floor((x - r) * SUBC));
  const X1 = Math.min(W - 1, Math.floor((x + r) * SUBC));
  const Y0 = Math.max(0, Math.floor((y - r) * SUBC));
  const Y1 = Math.min(FIELD_H - 1, Math.floor((y + r) * SUBC));
  for (let Y = Y0; Y <= Y1; Y++)
    for (let X = X0; X <= X1; X++) {
      const cx = (X + 0.5) / SUBC;
      const cy = (Y + 0.5) / SUBC;
      if (sq(cx - x) + sq(cy - y) > r * r) continue;
      if (claimAt(G.claims, cx, cy).owner >= 0) continue;
      const kind = kindAt(kinds, cut, Y * W + X);
      if (!kind) continue;
      out.land += CELL;
      const dep = kind >> 2;
      if (dep === ORE) out.ore += YIELD_ORE * CELL;
      else if (dep === CRYSTAL)
        out.crystal += YIELD_CRYSTAL * TUNE.crystal * CELL;
      else if (dep === GRAIN) out.food += YIELD_GRAIN * CELL;
      else if ((kind & 3) === 2) out.wood += YIELD_FOREST * CELL;
      else {
        out.wood += YIELD_PLAIN * CELL;
        out.food += YIELD_PLAIN * CELL;
      }
    }
  for (const st of sites) {
    if (st.owner >= 0) continue;
    if (sq(st.x + 0.5 - x) + sq(st.y + 0.5 - y) > r * r) continue;
    if (claimAt(G.claims, st.x + 0.5, st.y + 0.5).owner >= 0) continue;
    const S = SITE_TYPES[st.type];
    out[S.res as 'wood' | 'ore' | 'food' | 'crystal'] +=
      S.y * (st.type === 'vein' ? TUNE.crystal : 1);
    out.sites++;
  }
  for (const k of ['wood', 'ore', 'food', 'crystal'] as const) out[k] *= 60;
  return out;
}

/** the land measured at the last recompute (computeTerritory) */
let measured: Measured | null = null;

/**
 * What the land was last measured from, per world (KAN-90): the claims, the clearings and the map's
 * cells. Measured again from the very same, the land, the yields and the sites' owners come out as
 * they already stand in the world, so nothing is done. A world (a restored snapshot is a new one)
 * is measured in full the first time.
 */
interface Laid {
  claims: number[];
  clearings: number[];
  kinds: object;
  measured: Measured;
}
const laidFor = new WeakMap<object, Laid>();

const same = (a: readonly number[], b: readonly number[]) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

/**
 * How often the land was measured and how often the last measure was kept, nothing having changed
 * (KAN-90; for audits and benches, not part of the simulated state)
 */
export const territoryStats = { measured: 0, kept: 0 };

export function computeTerritory() {
  const claims = makeClaims();
  const was = laidFor.get(G);
  if (
    was &&
    was.kinds === landCells() &&
    same(was.claims, claims) &&
    same(was.clearings, G.clearings) &&
    same(G.claims, claims)
  ) {
    G.terrV = (G.terrV || 0) + 1; // render hint, not part of the simulated state
    territoryStats.kept++;
    measured = was.measured;
    return measured;
  }
  territoryStats.measured++;
  G.claims = claims;
  for (const b of G.buildings) {
    if (!b.dead && isDepot(b)) for (const k of RESOURCES) b.yld[k] = 0;
  }
  measured = measureLand(G.claims);
  // production sites: whoever's linked territory covers them
  for (const st of sites) {
    const at = claimAt(G.claims, st.x + 0.5, st.y + 0.5);
    const o = at.owner;
    const prev = st.owner;
    let b: Building | null | undefined = null;
    if (o >= 0) {
      b = G.byId.get(at.dep) as Building | undefined;
      if (!b || b.dead) b = null;
    }
    st.owner = b ? o : -1;
    st.dep = b ? b.id : 0;
    if (b)
      b.yld[SITE_TYPES[st.type].res] +=
        SITE_TYPES[st.type].y * (st.type === 'vein' ? TUNE.crystal : 1);
    if (prev !== st.owner && G.t > 1) {
      const S = SITE_TYPES[st.type];
      if (st.owner >= 0 && G.players[st.owner].stats)
        G.players[st.owner].stats.sitesGained++;
      if (st.owner >= 0)
        notify(
          st.owner,
          msg('notice.siteGained', {
            site: st.type,
            amount: Math.round(S.y * 60),
            res: S.res,
          }),
        );
      if (prev >= 0) notify(prev, msg('notice.siteLost', { site: st.type }));
    }
    if (prev !== st.owner && st.owner >= 0)
      logEvent('site', st.owner, { s: st.type, v: prev });
  }
  G.terrV = (G.terrV || 0) + 1; // render hint, not part of the simulated state
  laidFor.set(G, {
    claims: claims.slice(),
    clearings: G.clearings.slice(),
    kinds: landCells(),
    measured,
  });
  return measured;
}

/**
 * Per world, the roads' answers to roadLandCut (by link key and owner) for the claims `c` and the
 * seats' hostility they were found under (KAN-90): the same claims and the same foes give the same
 * answer, and each is a walk along the road every quarter tile
 */
const cutsFor = new WeakMap<
  object,
  { claims: number[]; foes: string; by: Map<string, number> }
>();
function landCuts(c: readonly number[]): Map<string, number> {
  let foes = '';
  for (let a = 0; a < SEATS; a++)
    for (let b = 0; b < SEATS; b++) foes += hostile(a, b) ? '1' : '0';
  const was = cutsFor.get(G);
  if (was && was.foes === foes && same(was.claims, c)) return was.by;
  const by = new Map<string, number>();
  cutsFor.set(G, { claims: c.slice(), foes, by });
  return by;
}

/** the first hostile seat of `owner` whose claims hold a point of the route, or -1 */
function routeCut(
  route: readonly (readonly number[])[],
  owner: number,
  c: readonly number[],
) {
  for (let s = 1; s < route.length; s++) {
    const [ax, ay] = route[s - 1];
    const [bx, by] = route[s];
    const n = Math.max(
      1,
      Math.ceil(Math.sqrt(sq(bx - ax) + sq(by - ay)) / 0.25),
    );
    for (let i = 0; i <= n; i++) {
      const o = claimAt(
        c,
        ax + ((bx - ax) * i) / n,
        ay + ((by - ay) * i) / n,
      ).owner;
      if (o >= 0 && hostile(owner, o)) return o;
    }
  }
  return -1;
}

/**
 * The first hostile seat whose land the road a–b runs through for `owner` (by the claims `c`), or
 * -1. Allied land never cuts. The road is the one the map draws (roads.ts), every quarter tile.
 */
export function roadLandCut(
  a: Building,
  b: Building,
  owner: number,
  c: readonly number[] = G.claims,
): number {
  return routeCut(roadRoute(terrainMap, [a.x, a.y], [b.x, b.y]), owner, c);
}

/** links each realm's posts from its castle along the open roads (sets linked and hop) */
function linkFromCastle(ds: Building[], ward: boolean) {
  for (const b of ds) {
    b.linked = false;
    b.hop = 99;
  }
  const h = ds.find(b => b.type === 'hq');
  if (!h) return; // no castle: nothing is linked, not even by a road ward
  h.linked = true;
  h.hop = 0;
  const q = [h];
  let qi = 0;
  while (qi < q.length) {
    const a = q[qi++];
    for (const { nb } of a.adj)
      if (!nb.linked) {
        nb.linked = true;
        nb.hop = a.hop + 1;
        q.push(nb);
      }
  }
  if (ward)
    for (const b of ds)
      if (!b.linked) {
        b.linked = true;
        b.hop = 50;
      }
}

/** a post as the road rule sees it: tiles */
export interface RoadPost {
  id: number;
  x: number;
  y: number;
}

/**
 * Could a road run between posts a and b at all: in range (straight line ≤ R) and, with ROAD_DETOUR
 * on, its route around the mountains no longer than ROAD_DETOUR times the straight line.
 */
function roadPossible(a: RoadPost, b: RoadPost, R: number): boolean {
  const d2 = sq(a.x - b.x) + sq(a.y - b.y);
  if (d2 > R * R) return false;
  if (ROAD_DETOUR === Infinity) return true;
  const route = roadRoute(terrainMap, [a.x, a.y], [b.x, b.y]);
  return routeLength(route) <= ROAD_DETOUR * Math.sqrt(d2);
}

/**
 * Does post c stand in the lune of the road a–b (ROAD_BETA; 1: inside the circle on a–b as its
 * diameter, or on it)? Only +, -, * on whole tiles and halves: exact, the same in every JS engine.
 */
function inLune(a: RoadPost, b: RoadPost, c: RoadPost): boolean {
  const ex = b.x - a.x;
  const ey = b.y - a.y;
  const h = ROAD_BETA / 2;
  const r2 = h * h * (ex * ex + ey * ey);
  // the two centres: a + h·(b − a) and b − h·(b − a)
  const d1 = sq(c.x - a.x - h * ex) + sq(c.y - a.y - h * ey);
  const d2 = sq(c.x - b.x + h * ex) + sq(c.y - b.y + h * ey);
  // on the edge counts as inside: four posts on one circle would otherwise keep both (crossing)
  // diagonals. Not at β = 2, where it would take all three sides of an equilateral triangle; below
  // 2 a post on the edge is still nearer both ends than they are to each other, so no post is lost
  const edge = ROAD_BETA < 2;
  return (d1 < r2 || (edge && d1 === r2)) && (d2 < r2 || (edge && d2 === r2));
}

/**
 * The roads of one realm (KAN-54): which pairs of its posts get a road, as index pairs [i, j],
 * i < j, in that order. The one source of truth for the network and for the build preview.
 *  1. candidates: the pairs a road could join (roadPossible: in range R, no too long detour);
 *  2. the road a–b is not built while a post c stands in its lune (ROAD_BETA) and the roads a–c
 *     and c–b are candidates themselves: then the way runs a–c–b. So the rule never cuts a post
 *     off that a road could reach (the shortest road out of a post always stays), and the roads
 *     never cross. A pure function of the posts (and the terrain with ROAD_DETOUR on).
 */
export function roadPairs(
  posts: readonly RoadPost[],
  R: number,
): [number, number][] {
  const n = posts.length;
  const ok = new Uint8Array(n * n);
  const near: number[][] = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++)
      if (roadPossible(posts[i], posts[j], R)) {
        ok[i * n + j] = ok[j * n + i] = 1;
        near[i].push(j);
        near[j].push(i);
      }
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++)
    for (const j of near[i]) {
      if (j < i) continue;
      let keep = true;
      for (const k of near[i])
        if (k !== j && ok[j * n + k] && inLune(posts[i], posts[j], posts[k])) {
          keep = false;
          break;
        }
      if (keep) out.push([i, j]);
    }
  out.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  return out;
}

/**
 * The posts of `posts` a new post at (x, y) would get a road to (indices), by roadPairs' rule.
 * Cheaper than roadPairs over all the posts: for the bot weighing places for a post.
 */
export function newPostRoads(
  posts: readonly RoadPost[],
  x: number,
  y: number,
  R: number,
): number[] {
  const p: RoadPost = { id: -1, x, y };
  const near: number[] = [];
  for (let i = 0; i < posts.length; i++)
    if (roadPossible(p, posts[i], R)) near.push(i);
  return near.filter(
    j =>
      !near.some(
        k =>
          k !== j &&
          roadPossible(posts[j], posts[k], R) &&
          inLune(p, posts[j], posts[k]),
      ),
  );
}

/**
 * The roads a new post of `p` at (x, y) would get and the roads it would take away (a road a–b
 * goes when the new post stands in its lune), by the same roadPairs as the network. Changes
 * nothing. Whether the post may stand there is buildCheck's business.
 */
export function roadPreview(p: Player, x: number, y: number): RoadPreview {
  const ds = G.buildings.filter(b => !b.dead && b.owner === p.id && isDepot(b));
  const R = roadLength(p);
  const before = roadPairs(ds, R);
  const n = ds.length;
  const after = roadPairs([...ds, { id: -1, x, y }], R);
  const kept = new Set<number>();
  const add: PreviewRoad[] = [];
  for (const [i, j] of after) {
    if (j !== n) {
      kept.add(i * n + j);
      continue;
    }
    const b = ds[i];
    const route = roadRoute(terrainMap, [x, y], [b.x, b.y]);
    add.push({ a: -1, b: b.id, route, cut: routeCut(route, p.id, G.claims) });
  }
  const drop = before
    .filter(([i, j]) => !kept.has(i * n + j))
    .map(([i, j]) => ({ a: ds[i].id, b: ds[j].id }));
  return { add, drop };
}

export function recomputeNetwork() {
  // the live units filed once for the passes below (nobody moves in this update, KAN-184)
  const ub = new UnitBuckets();
  captureTick(0.4, ub);
  sabotageTick(0.4, ub);
  builderTick(ub);
  G.links = [];
  const deps = Array.from({ length: SEATS }, (): Building[] => []);
  const wasLinked = new Set<number>();
  for (const b of G.buildings) {
    if (b.dead) continue;
    if (isDepot(b)) {
      if (b.linked) wasLinked.add(b.id);
      b.linked = false;
      b.adj = [];
      b.hop = 99;
      deps[b.owner].push(b);
    }
  }
  // first pass: roads cut only by troops and fire, as before
  const guarded: boolean[] = []; // per link: a road ward or a king's highway, nothing cuts it
  for (const p of G.players) {
    if (!p.alive) continue;
    const ds = deps[p.id];
    // the roads by the road rule (KAN-54), in the order the pairs come
    for (const [i, j] of roadPairs(ds, roadLength(p))) {
      const a = ds[i];
      const b = ds[j];
      const key = linkKey(a, b);
      // a road ward or a king's highway cannot be cut
      const safe = p.wardUntil > G.t || (G.royal.get(key) || 0) > G.t;
      const cut = safe ? null : linkBlocked(a, b, p.id, ub);
      const bl = cut ? cut.blocked : false;
      if (cut && cut.blocked) {
        p.stats.cutSuffer += 0.4;
        if (cut.by >= 0) G.players[cut.by].stats.cutInflict += 0.4;
      }
      G.links.push({ a, b, owner: p.id, blocked: bl, key });
      guarded.push(safe);
      if (!bl) {
        a.adj.push({ nb: b, key });
        b.adj.push({ nb: a, key });
      }
    }
    linkFromCastle(ds, p.wardUntil > G.t);
  }
  // second pass: a road through a hostile kingdom's land is cut too. The land is the one these
  // links would give (the first pass), never last turn's: the result depends on this moment only,
  // so it cannot flicker (cut → land shrinks → open → land grows → cut) from one turn to the next.
  const claims0 = makeClaims();
  const linked0 = new Set<number>();
  for (const ds of deps) for (const b of ds) if (b.linked) linked0.add(b.id);
  const landBy = new Array(SEATS).fill(-1);
  let anyCut = false;
  const cuts = landCuts(claims0);
  for (let i = 0; i < G.links.length; i++) {
    const l = G.links[i];
    if (l.blocked || guarded[i]) continue;
    // (by where its ends stand: a post moved by hand, as the sandbox does, gets its road again)
    const ck = l.a.x + ',' + l.a.y + ',' + l.b.x + ',' + l.b.y + '|' + l.owner;
    let by = cuts.get(ck);
    if (by === undefined) {
      by = roadLandCut(l.a, l.b, l.owner, claims0);
      cuts.set(ck, by);
    }
    if (by < 0) continue;
    l.blocked = true;
    anyCut = true;
    if (landBy[l.owner] < 0) landBy[l.owner] = by;
  }
  if (anyCut) {
    for (const ds of deps) for (const b of ds) b.adj = [];
    for (const l of G.links)
      if (!l.blocked) {
        l.a.adj.push({ nb: l.b, key: l.key });
        l.b.adj.push({ nb: l.a, key: l.key });
      }
    for (const p of G.players) {
      if (!p.alive || landBy[p.id] < 0) continue;
      linkFromCastle(deps[p.id], p.wardUntil > G.t);
      // posts this road cut just took off the network
      let lost = 0;
      for (const b of deps[p.id])
        if (!b.linked && linked0.has(b.id) && wasLinked.has(b.id)) lost++;
      if (lost && G.t > 1)
        notify(
          p.id,
          msg('notice.roadThroughLand', { owner: landBy[p.id], amount: lost }),
        );
    }
  }
  const m = computeTerritory();
  // population stats
  const lb = m.labor.slice();
  for (const st of sites)
    if (st.owner >= 0) lb[st.owner] += siteWorkers(G.players[st.owner]);
  for (const p of G.players) {
    p.tiles = m.cells[p.id];
    p.land = m.land[p.id] / matchState.landTiles;
    p.cap = 10 + 0.13 * m.cells[p.id];
    p.labor = Math.max(4, lb[p.id]);
  }
  // supply (each seat's posts that feed its troops and its wagons with food, listed once, in the
  // order they were looked at one by one before: the same post or wagon is found first, KAN-90)
  const feeds: { b: Building; R: number }[][] = [];
  const wagons: Unit[][] = [];
  for (let pid = 0; pid < SEATS; pid++) {
    feeds.push([]);
    wagons.push([]);
  }
  const fed = new Uint8Array(SEATS);
  for (const w of G.units)
    if (
      !w.dead &&
      w.type === 'wagon' &&
      w.cargo &&
      w.cargo.food >= 0.5 &&
      w.owner >= 0 &&
      w.owner < SEATS
    )
      wagons[w.owner].push(w);
  for (const u of G.units) {
    if (u.dead) continue;
    const p = G.players[u.owner];
    let s = false;
    if (p.res.food > 0.01) {
      if (!fed[u.owner]) {
        fed[u.owner] = 1;
        const reach = hasPerk(p, 'reach') ? 3 : 0;
        for (const b of supplyDeps(u.owner, deps)) {
          if (!b.linked || b.dead) continue;
          const R = (b.type === 'hq' ? HQ_RADIUS : claimRadius(b)) + 2 + reach;
          feeds[u.owner].push({ b, R });
        }
      }
      for (const { b, R } of feeds[u.owner])
        if (
          Math.abs(b.x - u.x) <= R &&
          Math.abs(b.y - u.y) <= R &&
          dist(b.x, b.y, u.x, u.y) <= R
        ) {
          s = true;
          break;
        }
    }
    u.supBy = 0;
    if (!s)
      for (const w of wagons[u.owner]) {
        if (Math.abs(w.x - u.x) > WAGON_R || Math.abs(w.y - u.y) > WAGON_R)
          continue;
        if (dist(w.x, w.y, u.x, u.y) <= WAGON_R) {
          s = true;
          u.supBy = w.id;
          break;
        }
      }
    u.supplied = s;
  }
  updateBridges();
  updateRoads();
}
