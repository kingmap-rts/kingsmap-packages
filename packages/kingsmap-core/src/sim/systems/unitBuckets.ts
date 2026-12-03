/**
 * The live units filed by 4-tile buckets for a pass that moves none of them (KAN-184): the network
 * update looks at the units along every road and round every post, and walking all of G.units for
 * each was roads × units. A query gives indices into G.units in ascending order, so a loop over it
 * meets the same units in the same order as a loop over G.units that skips the far ones.
 */
import type { Unit } from '../world/types';
import { MAP_H, MAP_W } from '../config/map';
import { G } from '../state';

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

export class UnitBuckets {
  private readonly at: number[][] = Array.from({ length: GW * GH }, () => []);
  private readonly out: number[] = [];
  readonly units: Unit[];

  constructor(units: Unit[] = G.units) {
    this.units = units;
    for (let i = 0; i < units.length; i++) {
      const u = units[i];
      if (u.dead) continue;
      this.at[cellY(u.y) * GW + cellX(u.x)].push(i);
    }
  }

  /**
   * indices (ascending) of the live units whose position may lie in the box x0..x1, y0..y1 (and
   * some just outside it: the caller checks); the array is reused by the next query
   */
  inBox(x0: number, y0: number, x1: number, y1: number): number[] {
    const out = this.out;
    out.length = 0;
    const cx0 = cellX(x0);
    const cx1 = cellX(x1);
    const cy0 = cellY(y0);
    const cy1 = cellY(y1);
    let many = 0;
    for (let cy = cy0; cy <= cy1; cy++)
      for (let cx = cx0; cx <= cx1; cx++) {
        const b = this.at[cy * GW + cx];
        if (!b.length) continue;
        many++;
        for (const i of b) out.push(i);
      }
    if (many > 1) out.sort((a, b) => a - b);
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
