/**
 * The last pass of the map generator over its water (KAN-169): what looks walkable is walkable and
 * what is shut looks shut. On the field's lattice (FIELD_SUB nodes a tile):
 *
 * - a strip of water thinner than WATER_MIN is filled with land: the painted coast drew it as a
 *   hairline (or not at all, under a quarter of a tile), yet it shut the land on both sides apart;
 * - land thinner than LAND_MIN between the water and the mountains is put under water: a neck or a
 *   spit troops cannot stand on (they keep NAV_R clear of every edge) was drawn as open ground;
 * - a piece of land smaller than ISLET_MIN goes under water and a pond smaller than POND_MIN is
 *   filled: specks nobody can stand on or use, drawn as a pale blob in its own foam.
 *
 * Only the nodes near a change are laid again (a ramp RAMP wide across the new edge); the rest of
 * the field keeps its own smooth values. Integers and squares only: the same map on every engine.
 */
import { FIELD_H, FIELD_HALF, FIELD_SUB, FIELD_W, type Field } from './field';
import { ramp } from './field-map';

/** nodes in a row, rows */
const N = FIELD_W + 1;
const R = FIELD_H + 1;

/** water narrower than this is filled with land, tiles */
const WATER_MIN = 0.5;
/** land narrower than this is put under water (twice a body's clearance, NAV_R, and a margin) */
const LAND_MIN = 0.8;
/** a piece of land (off the map's edge) smaller than this goes under water, tiles² */
const ISLET_MIN = 2;
/** a pond smaller than this is filled, tiles² */
const POND_MIN = 1.5;
/** how far round a change the field is laid again, nodes */
const RELAY = 3;

/** the offsets (dx, dy) of the nodes within r nodes of a node */
function disc(r: number): number[] {
  const out: number[] = [];
  const c = Math.ceil(r);
  for (let dy = -c; dy <= c; dy++)
    for (let dx = -c; dx <= c; dx++)
      if (dx * dx + dy * dy <= r * r) out.push(dx, dy);
  return out;
}

/**
 * the opening of a set of nodes by a disc of r nodes: the nodes left once everything narrower
 * than the disc is worn away. `out` counts as in the set past the map's edge when `edgeIn`.
 */
function opening(set: Uint8Array, r: number, edgeIn: boolean): Uint8Array {
  const d = disc(r);
  const core = new Uint8Array(N * R);
  for (let y = 0; y < R; y++)
    for (let x = 0; x < N; x++) {
      const k = y * N + x;
      if (!set[k]) continue;
      let all = 1;
      for (let i = 0; i < d.length; i += 2) {
        const X = x + d[i];
        const Y = y + d[i + 1];
        if (X < 0 || Y < 0 || X >= N || Y >= R) {
          if (!edgeIn) {
            all = 0;
            break;
          }
          continue;
        }
        if (!set[Y * N + X]) {
          all = 0;
          break;
        }
      }
      core[k] = all;
    }
  const open = new Uint8Array(N * R);
  for (let y = 0; y < R; y++)
    for (let x = 0; x < N; x++) {
      if (!core[y * N + x]) continue;
      for (let i = 0; i < d.length; i += 2) {
        const X = x + d[i];
        const Y = y + d[i + 1];
        if (X >= 0 && Y >= 0 && X < N && Y < R && set[Y * N + X])
          open[Y * N + X] = 1;
      }
    }
  return open;
}

/** flips every piece of `set` (4-connected) off the map's edge smaller than `min` nodes */
function dropSmall(set: Uint8Array, min: number, flip: (k: number) => void) {
  const seen = new Uint8Array(N * R);
  const piece: number[] = [];
  for (let k = 0; k < N * R; k++) {
    if (!set[k] || seen[k]) continue;
    piece.length = 0;
    let edge = false;
    seen[k] = 1;
    piece.push(k);
    for (let i = 0; i < piece.length; i++) {
      const q = piece[i];
      const x = q % N;
      const y = (q - x) / N;
      if (x === 0 || y === 0 || x === N - 1 || y === R - 1) edge = true;
      if (x > 0 && set[q - 1] && !seen[q - 1]) {
        seen[q - 1] = 1;
        piece.push(q - 1);
      }
      if (x < N - 1 && set[q + 1] && !seen[q + 1]) {
        seen[q + 1] = 1;
        piece.push(q + 1);
      }
      if (y > 0 && set[q - N] && !seen[q - N]) {
        seen[q - N] = 1;
        piece.push(q - N);
      }
      if (y < R - 1 && set[q + N] && !seen[q + N]) {
        seen[q + N] = 1;
        piece.push(q + N);
      }
    }
    if (!edge && piece.length < min) for (const q of piece) flip(q);
  }
}

/**
 * Tidies the water field `W` (the mountains `M` count as shut ground for the land's width). Returns
 * the number of nodes that changed side.
 */
export function tidyWater(W: Field, M: Field): number {
  const wet = new Uint8Array(N * R);
  for (let k = 0; k < N * R; k++) wet[k] = W[k] >= FIELD_HALF ? 1 : 0;
  const was = wet.slice();
  // hairlines of water: filled
  const deep = opening(wet, (WATER_MIN * FIELD_SUB) / 2, true);
  for (let k = 0; k < N * R; k++) if (wet[k] && !deep[k]) wet[k] = 0;
  // necks and spits of land nobody stands on: under water (past the map's edge counts as land, so
  // the ground along the edge stays)
  const land = new Uint8Array(N * R);
  for (let k = 0; k < N * R; k++)
    land[k] = !wet[k] && M[k] < FIELD_HALF ? 1 : 0;
  const wide = opening(land, (LAND_MIN * FIELD_SUB) / 2, true);
  for (let k = 0; k < N * R; k++) if (land[k] && !wide[k]) wet[k] = 1;
  // islets and ponds
  const area = FIELD_SUB * FIELD_SUB;
  const dryNow = new Uint8Array(N * R);
  for (let k = 0; k < N * R; k++) dryNow[k] = wet[k] ? 0 : 1;
  dropSmall(dryNow, ISLET_MIN * area, k => (wet[k] = 1));
  dropSmall(wet.slice(), POND_MIN * area, k => (wet[k] = 0));
  // the field laid again round every node that changed side
  const near = new Uint8Array(N * R);
  let changed = 0;
  for (let y = 0; y < R; y++)
    for (let x = 0; x < N; x++) {
      const k = y * N + x;
      if (wet[k] === was[k]) continue;
      changed++;
      for (let dy = -RELAY; dy <= RELAY; dy++)
        for (let dx = -RELAY; dx <= RELAY; dx++) {
          const X = x + dx;
          const Y = y + dy;
          if (X >= 0 && Y >= 0 && X < N && Y < R) near[Y * N + X] = 1;
        }
    }
  if (!changed) return 0;
  const look = RELAY + 1;
  for (let y = 0; y < R; y++)
    for (let x = 0; x < N; x++) {
      const k = y * N + x;
      if (!near[k]) continue;
      // the nearest node on the other side, nodes squared
      let best = look * look + 1;
      for (let dy = -look; dy <= look; dy++)
        for (let dx = -look; dx <= look; dx++) {
          const X = x + dx;
          const Y = y + dy;
          if (X < 0 || Y < 0 || X >= N || Y >= R) continue;
          if (wet[Y * N + X] === wet[k]) continue;
          const d2 = dx * dx + dy * dy;
          if (d2 < best) best = d2;
        }
      // the edge lies halfway to that node
      const d = (Math.sqrt(best) - 0.5) / FIELD_SUB;
      W[k] = ramp(wet[k] ? d : -d);
    }
  return changed;
}
