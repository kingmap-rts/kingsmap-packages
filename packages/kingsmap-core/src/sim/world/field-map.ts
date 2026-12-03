/**
 * Drawing shapes into terrain fields (KAN-169): the map generator lays its water, mountains and
 * forests straight onto the lattice of field.ts, as continuous shapes (noise levels, discs, bands,
 * capsules along the ways it carves), not tile by tile. A shape's edge is a ramp RAMP tiles wide
 * round the field's level, so cutting or adding a shape moves the edge to the shape's own outline.
 * Integers on the nodes, as every field: the same map on every engine.
 */
import {
  FIELD_H,
  FIELD_HALF,
  FIELD_ONE,
  FIELD_SUB,
  FIELD_W,
  type Field,
} from './field';

/** nodes in a row */
const N = FIELD_W + 1;

/** a shape's edge: the field goes from 0 to FIELD_ONE across this many tiles */
export const RAMP = 0.5;

/** the field's value at a signed distance d from a shape's outline (tiles, over 0 inside) */
export const ramp = (d: number) =>
  Math.max(
    0,
    Math.min(FIELD_ONE, Math.round(FIELD_HALF + (d * FIELD_ONE) / RAMP)),
  );

/** the field's value for a level `v` of a noise (0 on the edge, over 0 inside), `gain` per unit */
export const level = (v: number, gain: number) =>
  Math.max(0, Math.min(FIELD_ONE, Math.round(FIELD_HALF + v * gain)));

/** every node within the box (tiles), with its index and position (tiles) */
export function eachNode(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  fn: (k: number, x: number, y: number) => void,
) {
  const X0 = Math.max(0, Math.floor(x0 * FIELD_SUB));
  const X1 = Math.min(FIELD_W, Math.ceil(x1 * FIELD_SUB));
  const Y0 = Math.max(0, Math.floor(y0 * FIELD_SUB));
  const Y1 = Math.min(FIELD_H, Math.ceil(y1 * FIELD_SUB));
  for (let Y = Y0; Y <= Y1; Y++)
    for (let X = X0; X <= X1; X++) fn(Y * N + X, X / FIELD_SUB, Y / FIELD_SUB);
}

/** how far a shape's edge reaches past its radius at (x, y), tiles (a coast's own wobble) */
export type Grow = (x: number, y: number) => number;
const none: Grow = () => 0;

/**
 * clears a disc (centre and radius in tiles) out of the field: nothing of it inside. `grow` (up to
 * `most` tiles) pushes its edge out, so it is a coast round the disc, never inside it.
 */
export function cutDisc(
  f: Field,
  cx: number,
  cy: number,
  r: number,
  grow: Grow = none,
  most = 0,
) {
  const e = r + most + RAMP;
  eachNode(cx - e, cy - e, cx + e, cy + e, (k, x, y) => {
    const d = Math.sqrt((x - cx) * (x - cx) + (y - cy) * (y - cy));
    if (d > e) return;
    const v = ramp(d - r - grow(x, y));
    if (v < f[k]) f[k] = v;
  });
}

/** fills a disc into the field */
export function addDisc(f: Field, cx: number, cy: number, r: number) {
  const e = r + RAMP;
  eachNode(cx - e, cy - e, cx + e, cy + e, (k, x, y) => {
    const d = Math.sqrt((x - cx) * (x - cx) + (y - cy) * (y - cy));
    const v = ramp(r - d);
    if (v > f[k]) f[k] = v;
  });
}

/** distance from (x, y) to the segment (ax, ay)-(bx, by), tiles */
export function segDist(
  x: number,
  y: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
) {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((x - ax) * dx + (y - ay) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const qx = ax + dx * t - x;
  const qy = ay + dy * t - y;
  return Math.sqrt(qx * qx + qy * qy);
}

/** clears a capsule (a segment grown by r tiles, and by `grow` up to `most` more) out of the field */
export function cutCapsule(
  f: Field,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  r: number,
  grow: Grow = none,
  most = 0,
) {
  const e = r + most + RAMP;
  eachNode(
    Math.min(ax, bx) - e,
    Math.min(ay, by) - e,
    Math.max(ax, bx) + e,
    Math.max(ay, by) + e,
    (k, x, y) => {
      const d = segDist(x, y, ax, ay, bx, by);
      if (d > e) return;
      const v = ramp(d - r - grow(x, y));
      if (v < f[k]) f[k] = v;
    },
  );
}

/** the field's value at the middle of tile (x, y) (a node: FIELD_SUB is even) */
export const atTile = (f: Field, x: number, y: number) =>
  f[(y * FIELD_SUB + FIELD_SUB / 2) * N + x * FIELD_SUB + FIELD_SUB / 2];
