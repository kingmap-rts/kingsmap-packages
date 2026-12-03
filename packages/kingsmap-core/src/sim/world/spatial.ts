/**
 * Indices of points for "who is near" (KAN-209): a set of points filed once (a point's id is its
 * place in the filing, 0, 1, 2, ...) and asked for the ids inside a box.
 *
 * Every query answers in ascending id order, whatever the index does inside, so a loop over it meets
 * the points in the same order as a loop over all of them that skips the ones outside the box: the
 * simulation stays bit-for-bit the same whichever index runs.
 *
 * Three kinds, for the spike's A/B: a flat grid filed by counting sort (cellStart / cellEntries, no
 * library, no allocation, no sort: Teschner et al. 2003, Ten Minute Physics "Spatial hashing"),
 * KDBush and Flatbush (Mapbox).
 */
import KDBush from 'kdbush';
import Flatbush from 'flatbush';

export type SpatialKind = 'grid' | 'kdbush' | 'flatbush';

/** the index every new filing uses (benches switch it before a match starts) */
export let spatialKind: SpatialKind = 'grid';

export function setSpatialKind(k: SpatialKind) {
  spatialKind = k;
}

export interface PointIndex {
  readonly kind: SpatialKind;
  /** files the points (xs[i], ys[i]) for i < n: point i gets id i */
  build(xs: Float64Array, ys: Float64Array, n: number): void;
  /**
   * ids (ascending) of the filed points with x0 <= x < x1 and y0 <= y < y1 (bounds may be
   * infinite), written to out from 0; the count
   */
  box(x0: number, y0: number, x1: number, y1: number, out: Int32Array): number;
}

/**
 * The flat grid: square cells of `cell` tiles over gw × gh cells (a point beyond the edge counts in
 * the edge cell). Filing is a counting sort: points per cell, prefix sums, then the ids into one
 * flat array, ascending within each cell (cellStart[c] .. cellEnd[c]). Only the cells that hold
 * points are counted and summed (a mark per filing tells them apart), so filing costs as many steps
 * as there are points, not cells: a duel on a map of 10 000 tiles files its 10 soldiers in 10.
 */
export class CountingGrid implements PointIndex {
  readonly kind = 'grid' as const;
  /** where each cell's ids begin and end in cellEntries (only for cells marked with this filing) */
  readonly cellStart: Int32Array;
  readonly cellEnd: Int32Array;
  readonly cellMark: Int32Array;
  mark = 0;
  cellEntries = new Int32Array(64);
  private cellOf = new Int32Array(64);
  /** the cells that hold points, in the order first met */
  private touched = new Int32Array(64);
  private xs: Float64Array = new Float64Array(0);
  private ys: Float64Array = new Float64Array(0);
  /** heads and ends of the runs a query merges */
  private heads = new Int32Array(64);
  private ends = new Int32Array(64);

  /**
   * @param off cells before the origin (a grid of tiles with room for points a little off the map)
   */
  constructor(
    readonly cell: number,
    readonly gw: number,
    readonly gh: number,
    readonly off = 0,
  ) {
    this.cellStart = new Int32Array(gw * gh);
    this.cellEnd = new Int32Array(gw * gh);
    this.cellMark = new Int32Array(gw * gh);
  }

  cx(x: number) {
    const c = Math.floor(x / this.cell) + this.off;
    return c < 0 ? 0 : c >= this.gw ? this.gw - 1 : c;
  }

  cy(y: number) {
    const c = Math.floor(y / this.cell) + this.off;
    return c < 0 ? 0 : c >= this.gh ? this.gh - 1 : c;
  }

  build(xs: Float64Array, ys: Float64Array, n: number) {
    this.xs = xs;
    this.ys = ys;
    if (this.cellEntries.length < n) {
      const cap = Math.max(n, this.cellEntries.length * 2);
      this.cellEntries = new Int32Array(cap);
      this.cellOf = new Int32Array(cap);
      this.touched = new Int32Array(cap);
    }
    // (a new mark empties every cell at once: no pass over all of them, a small filing stays cheap)
    if (++this.mark > 0x3fffffff) {
      this.cellMark.fill(0);
      this.mark = 1;
    }
    const mark = this.mark;
    const cellMark = this.cellMark;
    const start = this.cellStart;
    const end = this.cellEnd;
    const of = this.cellOf;
    const touched = this.touched;
    const entries = this.cellEntries;
    // counts per cell
    let t = 0;
    for (let i = 0; i < n; i++) {
      const c = this.cy(ys[i]) * this.gw + this.cx(xs[i]);
      of[i] = c;
      if (cellMark[c] !== mark) {
        cellMark[c] = mark;
        end[c] = 0;
        touched[t++] = c;
      }
      end[c]++;
    }
    // prefix sums over the cells that hold points: end[c] = where cell c ends
    let sum = 0;
    for (let k = 0; k < t; k++) {
      const c = touched[k];
      sum += end[c];
      end[c] = sum;
      start[c] = sum;
    }
    // from the last id down, each into the end of its cell: ascending within a cell, and start[c]
    // ends up where cell c begins
    for (let i = n - 1; i >= 0; i--) entries[--start[of[i]]] = i;
  }

  box(x0: number, y0: number, x1: number, y1: number, out: Int32Array) {
    const cell = this.cell;
    const gw = this.gw;
    const gh = this.gh;
    const cx0 = this.cx(x0);
    const cy0 = this.cy(y0);
    let cx1 = this.cx(x1);
    let cy1 = this.cy(y1);
    // (the box is half-open: a far edge on a cell's border leaves that cell out)
    const off = this.off;
    if (cx1 > cx0 && x1 === (cx1 - off) * cell) cx1--;
    if (cy1 > cy0 && y1 === (cy1 - off) * cell) cy1--;
    // the box covers its cells whole (and what an edge cell holds beyond the edge): no point needs
    // its own check
    const whole =
      (x0 === -Infinity || (cx0 > 0 && x0 === (cx0 - off) * cell)) &&
      (y0 === -Infinity || (cy0 > 0 && y0 === (cy0 - off) * cell)) &&
      (x1 === Infinity || (cx1 < gw - 1 && x1 === (cx1 + 1 - off) * cell)) &&
      (y1 === Infinity || (cy1 < gh - 1 && y1 === (cy1 + 1 - off) * cell));
    const start = this.cellStart;
    const end = this.cellEnd;
    const cellMark = this.cellMark;
    const mark = this.mark;
    const entries = this.cellEntries;
    const xs = this.xs;
    const ys = this.ys;
    let k = 0;
    for (let cy = cy0; cy <= cy1; cy++)
      for (let cx = cx0; cx <= cx1; cx++) {
        const c = cy * gw + cx;
        if (cellMark[c] !== mark) continue;
        const a = start[c];
        const b = end[c];
        if (k === this.heads.length) this.grow();
        this.heads[k] = a;
        this.ends[k] = b;
        k++;
      }
    const H = this.heads;
    const E = this.ends;
    let m = 0;
    if (k === 1) {
      for (let j = H[0]; j < E[0]; j++) {
        const i = entries[j];
        if (whole) out[m++] = i;
        else {
          const x = xs[i];
          const y = ys[i];
          if (x >= x0 && x < x1 && y >= y0 && y < y1) out[m++] = i;
        }
      }
      return m;
    }
    // merge the cells' runs (each ascending) by their heads
    for (;;) {
      let best = -1;
      let bi = 0x7fffffff;
      for (let r = 0; r < k; r++) {
        const h = H[r];
        if (h < E[r] && entries[h] < bi) {
          bi = entries[h];
          best = r;
        }
      }
      if (best < 0) break;
      H[best]++;
      if (whole) out[m++] = bi;
      else {
        const x = xs[bi];
        const y = ys[bi];
        if (x >= x0 && x < x1 && y >= y0 && y < y1) out[m++] = bi;
      }
    }
    return m;
  }

  private grow() {
    const h = new Int32Array(this.heads.length * 2);
    h.set(this.heads);
    this.heads = h;
    const e = new Int32Array(this.ends.length * 2);
    e.set(this.ends);
    this.ends = e;
  }
}

/** KDBush over the points; a query is its range() made half-open, sorted by id */
export class KdIndex implements PointIndex {
  readonly kind = 'kdbush' as const;
  private kd: KDBush | null = null;
  private xs: Float64Array = new Float64Array(0);
  private ys: Float64Array = new Float64Array(0);

  constructor(readonly nodeSize = 16) {}

  build(xs: Float64Array, ys: Float64Array, n: number) {
    this.xs = xs;
    this.ys = ys;
    if (!n) {
      this.kd = null;
      return;
    }
    const kd = new KDBush(n, this.nodeSize);
    for (let i = 0; i < n; i++) kd.add(xs[i], ys[i]);
    this.kd = kd.finish();
  }

  box(x0: number, y0: number, x1: number, y1: number, out: Int32Array) {
    if (!this.kd) return 0;
    const ids = this.kd.range(x0, y0, x1, y1);
    ids.sort(byNumber);
    const xs = this.xs;
    const ys = this.ys;
    let m = 0;
    for (const i of ids) if (xs[i] < x1 && ys[i] < y1) out[m++] = i;
    return m;
  }
}

/** Flatbush over the points (boxes of zero size); a query is its search() made half-open, sorted */
export class FlatIndex implements PointIndex {
  readonly kind = 'flatbush' as const;
  private fb: Flatbush | null = null;
  private xs: Float64Array = new Float64Array(0);
  private ys: Float64Array = new Float64Array(0);

  constructor(readonly nodeSize = 16) {}

  build(xs: Float64Array, ys: Float64Array, n: number) {
    this.xs = xs;
    this.ys = ys;
    if (!n) {
      this.fb = null;
      return;
    }
    const fb = new Flatbush(n, this.nodeSize);
    for (let i = 0; i < n; i++) fb.add(xs[i], ys[i]);
    fb.finish();
    this.fb = fb;
  }

  box(x0: number, y0: number, x1: number, y1: number, out: Int32Array) {
    if (!this.fb) return 0;
    const ids = this.fb.search(x0, y0, x1, y1);
    ids.sort(byNumber);
    const xs = this.xs;
    const ys = this.ys;
    let m = 0;
    for (const i of ids) if (xs[i] < x1 && ys[i] < y1) out[m++] = i;
    return m;
  }
}

const byNumber = (a: number, b: number) => a - b;

/** a new index of the kind in use; a grid gets square cells of `cell` tiles over the w × h tiles */
export function makeIndex(cell: number, w: number, h: number): PointIndex {
  if (spatialKind === 'kdbush') return new KdIndex();
  if (spatialKind === 'flatbush') return new FlatIndex();
  return new CountingGrid(cell, Math.ceil(w / cell), Math.ceil(h / cell));
}

/**
 * Points filed by the tile they stand on (floor of x and y), asked for the 3 × 3 tiles round a tile:
 * the answer goes tile by tile (rows top down, each left to right), ascending within a tile, as a
 * Map of tile -> ids filed in id order would give it.
 *
 * With `wrapW` the tiles are the keys y * wrapW + x of such a Map: the tile right of the map's last
 * column is the first of the next row (and the one left of the first column the last of the row
 * before), as that Map finds them.
 */
export class TileIndex {
  readonly kind: SpatialKind;
  private readonly index: PointIndex;
  private grid: CountingGrid | null = null;
  private xs: Float64Array = new Float64Array(0);
  private ys: Float64Array = new Float64Array(0);
  private hits = new Int32Array(64);
  private slots = new Int32Array(10);

  /** over w × h tiles, with `off` tiles of room round them (beyond that a point counts at the edge) */
  constructor(
    readonly w: number,
    readonly h: number,
    readonly off: number,
  ) {
    this.kind = spatialKind;
    if (spatialKind === 'grid') {
      this.grid = new CountingGrid(1, w + 2 * off, h + 2 * off, off);
      this.index = this.grid;
    } else
      this.index = spatialKind === 'kdbush' ? new KdIndex() : new FlatIndex();
  }

  build(xs: Float64Array, ys: Float64Array, n: number) {
    this.xs = xs;
    this.ys = ys;
    if (this.hits.length < n)
      this.hits = new Int32Array(Math.max(n, this.hits.length * 2));
    this.index.build(xs, ys, n);
  }

  /**
   * the ids on the 3 × 3 tiles round tile (tx, ty), in tile order, into out (its length set),
   * each through `ids` when given (ids[point] = what the caller files it as)
   */
  around(
    tx: number,
    ty: number,
    wrapW: number,
    out: number[],
    ids: Int32Array | null,
  ) {
    let m = 0;
    const g = this.grid;
    const plain = !wrapW || (tx >= 1 && tx + 1 < wrapW);
    if (g && plain) {
      // the flat grid: the cells' runs one after another
      const start = g.cellStart;
      const end = g.cellEnd;
      const cellMark = g.cellMark;
      const mark = g.mark;
      const entries = g.cellEntries;
      const off = this.off;
      for (let oy = -1; oy <= 1; oy++) {
        const cy = ty + oy + off;
        if (cy < 0 || cy >= g.gh) continue;
        for (let ox = -1; ox <= 1; ox++) {
          const cx = tx + ox + off;
          if (cx < 0 || cx >= g.gw) continue;
          const c = cy * g.gw + cx;
          if (cellMark[c] !== mark) continue;
          for (let j = start[c]; j < end[c]; j++)
            out[m++] = ids ? ids[entries[j]] : entries[j];
        }
      }
      out.length = m;
      return out;
    }
    if (plain) {
      // a tree: the 3 × 3 tiles as one box, then tile by tile (a stable pass keeps ids ascending)
      const hits = this.hits;
      const n = this.index.box(tx - 1, ty - 1, tx + 2, ty + 2, hits);
      const slots = this.slots;
      slots.fill(0);
      const xs = this.xs;
      const ys = this.ys;
      for (let j = 0; j < n; j++) {
        const i = hits[j];
        slots[(Math.floor(ys[i]) - ty + 1) * 3 + Math.floor(xs[i]) - tx + 2]++;
      }
      for (let s = 1; s < 10; s++) slots[s] += slots[s - 1];
      for (let j = 0; j < n; j++) {
        const i = hits[j];
        const s = (Math.floor(ys[i]) - ty + 1) * 3 + Math.floor(xs[i]) - tx + 1;
        out[slots[s]++] = ids ? ids[i] : i;
      }
      out.length = n;
      return out;
    }
    // by the map's side, where keys run on into the next row: tile by tile
    for (let oy = -1; oy <= 1; oy++)
      for (let ox = -1; ox <= 1; ox++) {
        const k = (ty + oy) * wrapW + tx + ox;
        const b = Math.floor(k / wrapW);
        const a = k - b * wrapW;
        m = this.tile(a, b, out, m, ids);
      }
    out.length = m;
    return out;
  }

  private tile(
    a: number,
    b: number,
    out: number[],
    m: number,
    ids: Int32Array | null,
  ) {
    const g = this.grid;
    if (g) {
      const cx = a + this.off;
      const cy = b + this.off;
      if (cx < 0 || cy < 0 || cx >= g.gw || cy >= g.gh) return m;
      const c = cy * g.gw + cx;
      if (g.cellMark[c] !== g.mark) return m;
      for (let j = g.cellStart[c]; j < g.cellEnd[c]; j++)
        out[m++] = ids ? ids[g.cellEntries[j]] : g.cellEntries[j];
      return m;
    }
    const n = this.index.box(a, b, a + 1, b + 1, this.hits);
    for (let j = 0; j < n; j++)
      out[m++] = ids ? ids[this.hits[j]] : this.hits[j];
    return m;
  }
}
