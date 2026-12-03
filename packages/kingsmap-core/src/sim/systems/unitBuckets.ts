/**
 * The live units filed by 4-tile buckets for a pass that moves none of them (KAN-184): the network
 * update looks at the units along every road and round every post, and walking all of G.units for
 * each was roads × units. A query gives indices into G.units in ascending order, so a loop over it
 * meets the same units in the same order as a loop over G.units that skips the far ones.
 */
import type { Unit } from '../world/types';
import { MAP_H, MAP_W } from '../config/map';
import { G } from '../state';
import { makeIndex, spatialKind, type PointIndex } from '../world/spatial';

const CELL = 4;
const GW = Math.ceil(MAP_W / CELL);
const GH = Math.ceil(MAP_H / CELL);

const cellX = (x: number) => {
  const c = Math.floor(x / CELL);
  return c < 0 ? 0 : c >= GW ? GW - 1 : c;
};
const cellY = (y: number) => {
  const c = Math.floor(y / CELL);
  return c < 0 ? 0 : c >= GH ? GH - 1 : c;
};

// (one index for every UnitBuckets: the network update makes one per pass and drops it)
let index: PointIndex | null = null;
let hits = new Int32Array(64);
/** which UnitBuckets the shared index was last filed for (each has its number) */
let filedBy = 0;
let made = 0;

export class UnitBuckets {
  private readonly out: number[] = [];
  /** the live units' indices, and where each stood when they were filed */
  private readonly pointOf: Int32Array;
  private readonly px: Float64Array;
  private readonly py: Float64Array;
  private readonly no = ++made;
  readonly units: Unit[];

  constructor(units: Unit[] = G.units) {
    this.units = units;
    // (KAN-209: a point index, sim/world/spatial.ts)
    let n = 0;
    for (const u of units) if (!u.dead) n++;
    this.pointOf = new Int32Array(n);
    this.px = new Float64Array(n);
    this.py = new Float64Array(n);
    n = 0;
    for (let i = 0; i < units.length; i++) {
      const u = units[i];
      if (u.dead) continue;
      this.pointOf[n] = i;
      this.px[n] = u.x;
      this.py[n++] = u.y;
    }
    this.file();
  }

  private file() {
    if (!index || index.kind !== spatialKind)
      index = makeIndex(CELL, MAP_W, MAP_H);
    const n = this.pointOf.length;
    if (hits.length < n) hits = new Int32Array(Math.max(n, hits.length * 2));
    index.build(this.px, this.py, n);
    filedBy = this.no;
  }

  /**
   * indices (ascending) of the live units whose position may lie in the box x0..x1, y0..y1 (and
   * some just outside it: the caller checks); the array is reused by the next query
   */
  inBox(x0: number, y0: number, x1: number, y1: number): number[] {
    if (filedBy !== this.no) this.file();
    const out = this.out;
    const cx0 = cellX(x0);
    const cx1 = cellX(x1);
    const cy0 = cellY(y0);
    const cy1 = cellY(y1);
    // every live unit in those buckets (an edge bucket reaches beyond the map)
    const m = index!.box(
      cx0 === 0 ? -Infinity : cx0 * CELL,
      cy0 === 0 ? -Infinity : cy0 * CELL,
      cx1 === GW - 1 ? Infinity : (cx1 + 1) * CELL,
      cy1 === GH - 1 ? Infinity : (cy1 + 1) * CELL,
      hits,
    );
    const pointOf = this.pointOf;
    for (let j = 0; j < m; j++) out[j] = pointOf[hits[j]];
    out.length = m;
    return out;
  }

  /** the live units within `r` of the segment a–b's box (the caller checks the distance) */
  along(ax: number, ay: number, bx: number, by: number, r: number) {
    return this.inBox(
      Math.min(ax, bx) - r,
      Math.min(ay, by) - r,
      Math.max(ax, bx) + r,
      Math.max(ay, by) + r,
    );
  }
}
