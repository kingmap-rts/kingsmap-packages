/**
 * The walkable ground as convex pieces (KAN-169): no tiles. Built once a map from its terrain field
 * (field.ts): the water and the mountains are the obstacles, the map's edge too, and a unit's centre
 * keeps NAV_R from all of them (so its feet and its ring never reach the painted water).
 *
 *  - `clear`: every lattice node's distance to the nearest obstacle edge, tiles, signed (below 0
 *    inside an obstacle), clamped to ±CLEAR_MAX. Bilinear between the nodes, it answers "how far is
 *    the shore" at any point.
 *  - the walkable region is where `clear` > NAV_R. Each lattice cell (a quarter of a tile) is fully
 *    in it, fully out, or cut by that level's line (marching squares): a cut cell gives one or two
 *    convex pieces, the line itself their edge. Whole cells merge into aligned squares of up to
 *    MAX_BLOCK cells. Squares and pieces are the mesh's polygons, every one convex; two touching
 *    along a cell side share a portal (the stretch of that side both are open on).
 *
 * The lattice is only how the region is cut into convex pieces: their edges along the shore are the
 * shore's own smooth line, and the way between them (pathfinding.ts) is pulled taut across the
 * portals, so nothing walks or stands by tiles. Everything here is a pure function of the terrain,
 * kept per terrain array (snapshots share it), never saved and never hashed.
 */
import { MAP_H, MAP_W, Terrain } from '../config/map';
import { contourSegments } from '../util/contour';
import {
  FIELD_H,
  FIELD_HALF,
  FIELD_SUB,
  FIELD_W,
  keepLand,
  keepWater,
  newField,
  softenField,
  tileField,
  waterField,
  type Field,
} from './field';

/** a unit's centre keeps this far from the water, the mountains and the map's edge, tiles */
export const NAV_R = 0.3;
/** distances to the shore are kept up to this far, tiles (farther counts as this far) */
export const CLEAR_MAX = 1;
/** the longest side of a rectangle of whole cells merged into one polygon, cells (8 tiles) */
const MAX_BLOCK = 32;

const NX = FIELD_W + 1;
/** a cell's side, tiles */
const Q = 1 / FIELD_SUB;

export interface NavMesh {
  /** the water (field.ts) */
  water: Field;
  /** the mountains */
  mountain: Field;
  /** each node's signed distance to the nearest obstacle edge, tiles (see the module comment) */
  clear: Float64Array;
  /** polygons: count */
  n: number;
  /** each polygon's vertices x0, y0, x1, y1, ... (tiles, counter-clockwise on screen: y down) */
  poly: Float64Array[];
  /** each polygon's centre (its vertices' mean) */
  cx: Float64Array;
  cy: Float64Array;
  /** neighbours: polygon i's are adjN[adjAt[i] .. adjAt[i + 1]) */
  adjAt: Int32Array;
  adjN: Int32Array;
  /** the portal to each neighbour: x0, y0, x1, y1 (tiles), 4 numbers per entry of adjN */
  adjP: Float64Array;
  /** per cell: the polygon of a whole cell (>= 0), -1 when the cell is shut, or -2 - k for a cut
   * cell whose pieces are cutPieces[k] */
  cell: Int32Array;
  cutPieces: number[][];
}

/** the field of a terrain kind with its tiles' corners rounded, never over another kind's tile
 * nor off its own (as the water's: field.ts) */
function kindField(terrain: ArrayLike<number>, kind: number): Field {
  const on = (x: number, y: number) => terrain[y * MAP_W + x] === kind;
  return keepWater(
    keepLand(
      softenField(
        tileField((x, y) => (on(x, y) ? 1 : 0), 0.55),
        0.55,
      ),
      (x, y) => !on(x, y),
    ),
    on,
  );
}

/** the squared distance from (px, py) to the segment (ax, ay)-(bx, by) */
function segDist2(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
) {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = ax + dx * t - px;
  const ey = ay + dy * t - py;
  return ex * ex + ey * ey;
}

/**
 * every node's signed distance to the obstacles' edge: the contour of `block` at its half level and
 * the map's four sides, found among the edges filed in the tiles around it (CLEAR_MAX at most)
 */
export function clearance(block: Field): Float64Array {
  const seg = contourSegments(block, FIELD_HALF - 0.5);
  // the map's edge is an obstacle's edge too
  seg.push(0, 0, MAP_W, 0, MAP_W, 0, MAP_W, MAP_H);
  seg.push(MAP_W, MAP_H, 0, MAP_H, 0, MAP_H, 0, 0);
  // the segments filed under every tile they pass near
  const bucket: number[][] = Array.from({ length: MAP_W * MAP_H }, () => []);
  for (let s = 0; s < seg.length; s += 4) {
    const x0 = Math.floor(Math.min(seg[s], seg[s + 2]) - CLEAR_MAX);
    const x1 = Math.floor(Math.max(seg[s], seg[s + 2]) + CLEAR_MAX);
    const y0 = Math.floor(Math.min(seg[s + 1], seg[s + 3]) - CLEAR_MAX);
    const y1 = Math.floor(Math.max(seg[s + 1], seg[s + 3]) + CLEAR_MAX);
    for (let y = Math.max(0, y0); y <= Math.min(MAP_H - 1, y1); y++)
      for (let x = Math.max(0, x0); x <= Math.min(MAP_W - 1, x1); x++)
        bucket[y * MAP_W + x].push(s);
  }
  const out = new Float64Array(NX * (FIELD_H + 1));
  const cap2 = CLEAR_MAX * CLEAR_MAX;
  for (let Y = 0; Y <= FIELD_H; Y++)
    for (let X = 0; X <= FIELD_W; X++) {
      const px = X * Q;
      const py = Y * Q;
      const b =
        bucket[
          Math.min(MAP_H - 1, Math.floor(py)) * MAP_W +
            Math.min(MAP_W - 1, Math.floor(px))
        ];
      let best = cap2;
      for (const s of b) {
        const d = segDist2(px, py, seg[s], seg[s + 1], seg[s + 2], seg[s + 3]);
        if (d < best) best = d;
      }
      const d = Math.sqrt(best);
      const k = Y * NX + X;
      out[k] = block[k] >= FIELD_HALF ? -d : d;
    }
  return out;
}

/** a cut cell's convex piece: its vertices and, per side (top, right, bottom, left), the stretch
 * of that side it is open on [lo, hi] (along x for top / bottom, along y for left / right), or none */
interface Piece {
  pts: number[];
  side: ([number, number] | null)[];
}

/**
 * The convex pieces of the cell (X, Y) where `clear` > `lvl`: its corners walked round (top left,
 * top right, bottom right, bottom left), keeping the corners inside and the points where the level
 * crosses a side. Where two opposite corners are in and two out, the cell's middle decides: in, one
 * piece (the square without the two outer corners); out, two (the inner corners cut off).
 */
function cutCell(
  clear: Float64Array,
  lvl: number,
  X: number,
  Y: number,
): Piece[] {
  const k = Y * NX + X;
  const v = [clear[k], clear[k + 1], clear[k + NX + 1], clear[k + NX]];
  const cx = [X * Q, (X + 1) * Q, (X + 1) * Q, X * Q];
  const cy = [Y * Q, Y * Q, (Y + 1) * Q, (Y + 1) * Q];
  const ins = v.map(a => a > lvl);
  // where the level crosses the side from corner i to corner i+1: computed from the lower-indexed
  // node to the other, so two cells sharing that side find the very same point
  const cross = (i: number): [number, number] => {
    const j = (i + 1) & 3;
    const ki = [k, k + 1, k + NX + 1, k + NX][i];
    const kj = [k, k + 1, k + NX + 1, k + NX][j];
    const [a, b, ax, ay, bx, by] =
      ki < kj
        ? [v[i], v[j], cx[i], cy[i], cx[j], cy[j]]
        : [v[j], v[i], cx[j], cy[j], cx[i], cy[i]];
    const t = (lvl - a) / (b - a);
    return [ax + (bx - ax) * t, ay + (by - ay) * t];
  };
  const walk = (keep: (i: number) => boolean): number[] => {
    const pts: number[] = [];
    for (let i = 0; i < 4; i++) {
      if (keep(i)) pts.push(cx[i], cy[i]);
      const j = (i + 1) & 3;
      if (ins[i] !== ins[j] && (keep(i) || keep(j))) {
        const [x, y] = cross(i);
        pts.push(x, y);
      }
    }
    return pts;
  };
  let polys: number[][];
  const saddle = ins[0] === ins[2] && ins[1] === ins[3] && ins[0] !== ins[1];
  if (saddle && (v[0] + v[1] + v[2] + v[3]) / 4 <= lvl) {
    // two pieces, each round one inner corner
    polys = [0, 1, 2, 3]
      .filter(i => ins[i])
      .map(c => {
        const pts: number[] = [];
        const prev = (c + 3) & 3;
        const p = cross(prev);
        const q = cross(c);
        pts.push(p[0], p[1], cx[c], cy[c], q[0], q[1]);
        return pts;
      });
  } else polys = [walk(i => ins[i])];
  const x0 = X * Q;
  const x1 = (X + 1) * Q;
  const y0 = Y * Q;
  const y1 = (Y + 1) * Q;
  return polys
    .filter(pts => pts.length >= 6)
    .map(pts => {
      const side: ([number, number] | null)[] = [null, null, null, null];
      const n = pts.length / 2;
      for (let i = 0; i < n; i++) {
        const ax = pts[i * 2];
        const ay = pts[i * 2 + 1];
        const bx = pts[((i + 1) % n) * 2];
        const by = pts[((i + 1) % n) * 2 + 1];
        const put = (s: number, a: number, b: number) => {
          if (a === b) return;
          side[s] = [Math.min(a, b), Math.max(a, b)];
        };
        if (ay === y0 && by === y0) put(0, ax, bx);
        else if (ax === x1 && bx === x1) put(1, ay, by);
        else if (ay === y1 && by === y1) put(2, ax, bx);
        else if (ax === x0 && bx === x0) put(3, ay, by);
      }
      return { pts, side };
    });
}

/** build the mesh of a map from its terrain codes */
export function buildNav(terrain: ArrayLike<number> & object): NavMesh {
  const water = waterOf(terrain);
  const mountain = mountainOf(terrain);
  const block = newField();
  for (let k = 0; k < block.length; k++)
    block[k] = water[k] > mountain[k] ? water[k] : mountain[k];
  const clear = clearance(block);
  const lvl = NAV_R;
  const CW = FIELD_W;
  const CH = FIELD_H;
  // whole cells (all four corners in) and the pieces of cut ones
  const whole = new Uint8Array(CW * CH);
  const pieces: Piece[][] = [];
  const cell = new Int32Array(CW * CH).fill(-1);
  for (let Y = 0; Y < CH; Y++)
    for (let X = 0; X < CW; X++) {
      const k = Y * NX + X;
      const a = clear[k] > lvl;
      const b = clear[k + 1] > lvl;
      const c = clear[k + NX + 1] > lvl;
      const d = clear[k + NX] > lvl;
      if (a && b && c && d) whole[Y * CW + X] = 1;
      else if (a || b || c || d) {
        const p = cutCell(clear, lvl, X, Y);
        if (p.length) {
          cell[Y * CW + X] = -2 - pieces.length;
          pieces.push(p);
        }
      }
    }
  // rectangles of whole cells, row by row: from each free whole cell as far right as the row goes
  // (MAX_BLOCK at most), then down while the whole span below is free and whole
  const poly: Float64Array[] = [];
  const kindOf: ({ rect: true } | Piece)[] = [];
  const free = (x: number, y: number) =>
    whole[y * CW + x] === 1 && cell[y * CW + x] === -1;
  for (let Y0 = 0; Y0 < CH; Y0++)
    for (let X0 = 0; X0 < CW; X0++) {
      if (!free(X0, Y0)) continue;
      let w = 1;
      while (w < MAX_BLOCK && X0 + w < CW && free(X0 + w, Y0)) w++;
      let h = 1;
      grow: while (h < MAX_BLOCK && Y0 + h < CH) {
        for (let x = X0; x < X0 + w; x++) if (!free(x, Y0 + h)) break grow;
        h++;
      }
      const id = poly.length;
      for (let y = Y0; y < Y0 + h; y++)
        for (let x = X0; x < X0 + w; x++) cell[y * CW + x] = id;
      const x0 = X0 * Q;
      const y0 = Y0 * Q;
      const x1 = (X0 + w) * Q;
      const y1 = (Y0 + h) * Q;
      poly.push(Float64Array.from([x0, y0, x1, y0, x1, y1, x0, y1]));
      kindOf.push({ rect: true });
    }
  // the pieces of cut cells become polygons of their own
  const cutPieces: number[][] = pieces.map(ps =>
    ps.map(p => {
      const id = poly.length;
      poly.push(Float64Array.from(p.pts));
      kindOf.push(p);
      return id;
    }),
  );
  const n = poly.length;
  const cxs = new Float64Array(n);
  const cys = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const p = poly[i];
    let sx = 0;
    let sy = 0;
    for (let j = 0; j < p.length; j += 2) {
      sx += p[j];
      sy += p[j + 1];
    }
    cxs[i] = sx / (p.length / 2);
    cys[i] = sy / (p.length / 2);
  }
  // the stretch of side s (0 top, 1 right, 2 bottom, 3 left) of the cell (X, Y) that polygon id is
  // open on
  const openOn = (
    id: number,
    X: number,
    Y: number,
    s: number,
  ): [number, number] | null => {
    const kd = kindOf[id];
    if ('rect' in kd)
      return s === 0 || s === 2 ? [X * Q, (X + 1) * Q] : [Y * Q, (Y + 1) * Q];
    return kd.side[s];
  };
  // the polygons of a cell (none, one whole, or its pieces)
  const ofCell = (X: number, Y: number): number[] => {
    if (X < 0 || Y < 0 || X >= CW || Y >= CH) return [];
    const c = cell[Y * CW + X];
    return c >= 0 ? [c] : c === -1 ? [] : cutPieces[-2 - c];
  };
  // portals: across every cell side between two cells (right and bottom sides), merged per pair
  const links = new Map<
    number,
    Map<number, [number, number, number, number]>
  >();
  const link = (a: number, b: number, p: [number, number, number, number]) => {
    for (const [u, w] of [
      [a, b],
      [b, a],
    ]) {
      let m = links.get(u);
      if (!m) links.set(u, (m = new Map()));
      const o = m.get(w);
      if (!o) m.set(w, [p[0], p[1], p[2], p[3]]);
      else {
        // the same two polygons along more cells of one straight side: one portal
        o[0] = Math.min(o[0], p[0]);
        o[1] = Math.min(o[1], p[1]);
        o[2] = Math.max(o[2], p[2]);
        o[3] = Math.max(o[3], p[3]);
      }
    }
  };
  for (let Y = 0; Y < CH; Y++)
    for (let X = 0; X < CW; X++) {
      const here = ofCell(X, Y);
      if (!here.length) continue;
      // right side: shared with (X + 1, Y)'s left
      for (const a of here)
        for (const b of ofCell(X + 1, Y)) {
          if (a === b) continue;
          const ia = openOn(a, X, Y, 1);
          const ib = openOn(b, X + 1, Y, 3);
          if (!ia || !ib) continue;
          const lo = Math.max(ia[0], ib[0]);
          const hi = Math.min(ia[1], ib[1]);
          if (hi - lo > 1e-9) link(a, b, [(X + 1) * Q, lo, (X + 1) * Q, hi]);
        }
      // bottom side: shared with (X, Y + 1)'s top
      for (const a of here)
        for (const b of ofCell(X, Y + 1)) {
          if (a === b) continue;
          const ia = openOn(a, X, Y, 2);
          const ib = openOn(b, X, Y + 1, 0);
          if (!ia || !ib) continue;
          const lo = Math.max(ia[0], ib[0]);
          const hi = Math.min(ia[1], ib[1]);
          if (hi - lo > 1e-9) link(a, b, [lo, (Y + 1) * Q, hi, (Y + 1) * Q]);
        }
    }
  const adjAt = new Int32Array(n + 1);
  const adjN: number[] = [];
  const adjP: number[] = [];
  for (let i = 0; i < n; i++) {
    adjAt[i] = adjN.length;
    const m = links.get(i);
    if (m)
      for (const [w, p] of [...m.entries()].sort((a, b) => a[0] - b[0])) {
        adjN.push(w);
        adjP.push(p[0], p[1], p[2], p[3]);
      }
  }
  adjAt[n] = adjN.length;
  return {
    water,
    mountain,
    clear,
    n,
    poly,
    cx: cxs,
    cy: cys,
    adjAt,
    adjN: Int32Array.from(adjN),
    adjP: Float64Array.from(adjP),
    cell,
    cutPieces,
  };
}

const meshes = new WeakMap<object, NavMesh>();
const waters = new WeakMap<object, Field>();
const forests = new WeakMap<object, Field>();
const mountains = new WeakMap<object, Field>();
/** the terrain's checksum the cached fields and mesh were worked out from */
const sums = new WeakMap<object, number>();

/**
 * The fields the map generator laid (KAN-169: map-gen.ts draws the water, the mountains and the
 * forests on the lattice, not by tile), by the checksum of the tile codes it read off them. A map
 * with those codes takes these fields; one painted over afterwards (a test, the scene sandbox) has
 * other codes and gets its fields from its tiles. Keyed by the codes, not the array, so a restored
 * or copied map finds them too. The last few maps only.
 */
const given = new Map<
  number,
  { water: Field; mountain: Field; forest: Field }
>();
const GIVEN_MAX = 8;

/** the generator's fields for this map's tile codes (see given) */
export function giveFields(
  terrain: ArrayLike<number> & object,
  f: { water: Field; mountain: Field; forest: Field },
) {
  const sum = checksum(terrain);
  given.delete(sum);
  given.set(sum, f);
  while (given.size > GIVEN_MAX) given.delete(given.keys().next().value!);
  // anything worked out from this array before is worked out again from the fields
  meshes.delete(terrain);
  waters.delete(terrain);
  forests.delete(terrain);
  mountains.delete(terrain);
  sums.delete(terrain);
}

/** the generator's fields of these tile codes, if it laid them */
const givenOf = (terrain: ArrayLike<number> & object) =>
  given.get(sums.get(terrain) ?? checksum(terrain));

/** notes the terrain's checksum the first time anything is worked out from it */
function noteSum(terrain: ArrayLike<number> & object) {
  if (!sums.has(terrain)) sums.set(terrain, checksum(terrain));
}

/** the water of a map (the generator's, else field.ts: waterField), kept per terrain array */
export function waterOf(terrain: ArrayLike<number> & object): Field {
  let w = waters.get(terrain);
  if (!w) {
    noteSum(terrain);
    waters.set(terrain, (w = givenOf(terrain)?.water ?? waterField(terrain)));
  }
  return w;
}

/** the mountains of a map, kept per terrain array */
export function mountainOf(terrain: ArrayLike<number> & object): Field {
  let f = mountains.get(terrain);
  if (!f) {
    noteSum(terrain);
    mountains.set(
      terrain,
      (f = givenOf(terrain)?.mountain ?? kindField(terrain, Terrain.Mountain)),
    );
  }
  return f;
}

/** the forests of a map (slower going, not an obstacle), kept per terrain array */
export function forestOf(terrain: ArrayLike<number> & object): Field {
  let f = forests.get(terrain);
  if (!f) {
    noteSum(terrain);
    forests.set(
      terrain,
      (f = givenOf(terrain)?.forest ?? kindField(terrain, Terrain.Forest)),
    );
  }
  return f;
}

/** the mesh of a map (built on the first ask, kept per terrain array) */
export function navOf(terrain: ArrayLike<number> & object): NavMesh {
  let m = meshes.get(terrain);
  if (!m) {
    noteSum(terrain);
    meshes.set(terrain, (m = buildNav(terrain)));
  }
  return m;
}

/** FNV-1a over the terrain codes */
function checksum(terrain: ArrayLike<number>) {
  let h = 0x811c9dc5;
  let i = 0;
  // (a byte array four codes at a time: every call into Game checks the map, and a renderer makes
  // many; only ever compared with itself, so how the words are read does not matter)
  const words = wordsOf(terrain);
  if (words) {
    for (let k = 0; k < words.length; k++) {
      h ^= words[k];
      h = Math.imul(h, 0x01000193);
    }
    i = words.length * 4;
  }
  for (; i < terrain.length; i++) {
    h ^= terrain[i];
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** a byte array's whole 32-bit words, as a view (kept per array), or null */
const wordViews = new WeakMap<object, Uint32Array>();
function wordsOf(terrain: ArrayLike<number>): Uint32Array | null {
  if (!(terrain instanceof Uint8Array) || terrain.byteOffset % 4) return null;
  let w = wordViews.get(terrain);
  if (!w) {
    w = new Uint32Array(
      terrain.buffer,
      terrain.byteOffset,
      terrain.length >> 2,
    );
    wordViews.set(terrain, w);
  }
  return w;
}

/**
 * Drops the mesh of a terrain whose codes changed since it was built (a test or the scene sandbox
 * paints the map after the match began; a real match never does). Cheap: one pass over the codes.
 * True when it was dropped.
 */
export function checkNav(terrain: ArrayLike<number> & object): boolean {
  if (!sums.has(terrain) || sums.get(terrain) === checksum(terrain))
    return false;
  meshes.delete(terrain);
  waters.delete(terrain);
  forests.delete(terrain);
  mountains.delete(terrain);
  sums.delete(terrain);
  return true;
}

/** is (x, y) inside the convex polygon p (its edges included) */
function inPoly(p: Float64Array, x: number, y: number): boolean {
  const n = p.length;
  let sign = 0;
  for (let i = 0; i < n; i += 2) {
    const ax = p[i];
    const ay = p[i + 1];
    const bx = p[(i + 2) % n];
    const by = p[(i + 3) % n];
    const c = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    if (c === 0) continue;
    const s = c > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

/** the polygon (x, y) stands in, or -1 off the walkable ground */
export function polyAt(m: NavMesh, x: number, y: number): number {
  const X = Math.floor(x * FIELD_SUB);
  const Y = Math.floor(y * FIELD_SUB);
  if (X < 0 || Y < 0 || X >= FIELD_W || Y >= FIELD_H) return -1;
  const c = m.cell[Y * FIELD_W + X];
  if (c >= 0) return c;
  if (c === -1) return -1;
  for (const id of m.cutPieces[-2 - c]) if (inPoly(m.poly[id], x, y)) return id;
  return -1;
}

/** the point of polygon p nearest to (x, y) (itself when inside) */
export function nearestIn(
  p: Float64Array,
  x: number,
  y: number,
): [number, number] {
  if (inPoly(p, x, y)) return [x, y];
  let bx = p[0];
  let by = p[1];
  let bd = Infinity;
  const n = p.length;
  for (let i = 0; i < n; i += 2) {
    const ax = p[i];
    const ay = p[i + 1];
    const cx = p[(i + 2) % n];
    const cy = p[(i + 3) % n];
    const dx = cx - ax;
    const dy = cy - ay;
    const l2 = dx * dx + dy * dy;
    let t = l2 > 0 ? ((x - ax) * dx + (y - ay) * dy) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = ax + dx * t;
    const py = ay + dy * t;
    const d = (px - x) * (px - x) + (py - y) * (py - y);
    if (d < bd) {
      bd = d;
      bx = px;
      by = py;
    }
  }
  return [bx, by];
}

/**
 * the walkable point nearest to (x, y) within `r` tiles and its polygon, or null: itself when it
 * stands on the ground, else the nearest point of the pieces round it (cell rings outward)
 */
export function nearestPoly(
  m: NavMesh,
  x: number,
  y: number,
  r = 6,
): { id: number; x: number; y: number } | null {
  const id = polyAt(m, x, y);
  if (id >= 0) return { id, x, y };
  const X = Math.floor(x * FIELD_SUB);
  const Y = Math.floor(y * FIELD_SUB);
  const R = Math.ceil(r * FIELD_SUB);
  let best: { id: number; x: number; y: number } | null = null;
  let bd = Infinity;
  const seen = new Set<number>();
  for (let ring = 0; ring <= R; ring++) {
    // a ring farther than the best found so far cannot hold a nearer point
    if (best && (ring - 1) * Q > Math.sqrt(bd)) break;
    for (let dy = -ring; dy <= ring; dy++)
      for (let dx = -ring; dx <= ring; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
        const cx = X + dx;
        const cy = Y + dy;
        if (cx < 0 || cy < 0 || cx >= FIELD_W || cy >= FIELD_H) continue;
        const c = m.cell[cy * FIELD_W + cx];
        const ids = c >= 0 ? [c] : c === -1 ? [] : m.cutPieces[-2 - c];
        for (const i of ids) {
          if (seen.has(i)) continue;
          seen.add(i);
          const [px, py] = nearestIn(m.poly[i], x, y);
          const d = (px - x) * (px - x) + (py - y) * (py - y);
          if (d < bd || (d === bd && best && i < best.id)) {
            bd = d;
            best = { id: i, x: px, y: py };
          }
        }
      }
  }
  return best && bd <= r * r ? best : null;
}

/** the field's value at (x, y) for a Float64 node array (bilinear), tiles */
export function sampleClear(m: NavMesh, x: number, y: number): number {
  const X = Math.max(0, Math.min(FIELD_W - 1e-3, x * FIELD_SUB));
  const Y = Math.max(0, Math.min(FIELD_H - 1e-3, y * FIELD_SUB));
  const i = Math.floor(X);
  const j = Math.floor(Y);
  const u = X - i;
  const v = Y - j;
  const k = j * NX + i;
  const f = m.clear;
  return (
    (f[k] * (1 - u) + f[k + 1] * u) * (1 - v) +
    (f[k + NX] * (1 - u) + f[k + NX + 1] * u) * v
  );
}
