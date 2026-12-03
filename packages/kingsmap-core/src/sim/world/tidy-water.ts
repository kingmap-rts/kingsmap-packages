/**
 * The last pass of the map generator over its water (KAN-169): what looks walkable is walkable and
 * what is shut looks shut. On the field's lattice (FIELD_SUB nodes a tile):
 *
 * - a strip of water thinner than WATER_MIN is filled with land: the painted coast drew it as a
 *   hairline (or not at all, under a quarter of a tile), yet it shut the land on both sides apart;
 * - land thinner than LAND_MIN between the water and the mountains is put under water: a neck or a
 *   spit troops cannot stand on (they keep NAV_R clear of every edge) was drawn as open ground;
 * - a neck that looks open but that no body passes, where two such widths only touch, is widened
 *   to about a tile (necks, widen; KAN-211), and land meeting only across a corner of a cell is
 *   joined there first (pinches): what looks like a way across is one;
 * - a piece of land smaller than ISLET_MIN goes under water and a pond smaller than POND_MIN is
 *   filled: specks nobody can stand on or use, drawn as a pale blob in its own foam.
 *
 * Only the nodes near a change are laid again (a ramp RAMP wide across the new edge); the rest of
 * the field keeps its own smooth values. Integers and squares only: the same map on every engine.
 */
import {
  FIELD_H,
  FIELD_HALF,
  FIELD_SUB,
  FIELD_W,
  newField,
  type Field,
} from './field';
import { clearance, NAV_R } from './navmesh';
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
/** how far round the meeting of two pieces of room a neck is widened, nodes (KAN-211) */
const WIDEN = 2;
/** rounds of widening at most: a long neck is opened a stretch a round */
const WIDEN_ROUNDS = 8;
/** how far round a change the field is laid again, nodes */
const RELAY = 3;

/** the four sides of a node: dx, dy */
const SIDE = [1, 0, -1, 0, 0, 1, 0, -1];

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

/**
 * The land nodes where the land only looks joined (KAN-211), to widen there: the opening keeps
 * every node some disc fits round, yet two discs touching across a neck, one on each side, kept a
 * strip about half a tile wide that no body passes (it keeps NAV_R clear of every shore), drawn as
 * open ground; and the nodes alone do not show where the smooth coast runs between them.
 *
 * So the room is measured as the walkable ground measures it: `clear`, each node's distance to the
 * coast (navmesh: clearance, the map's edge shut). The nodes with more than NAV_R are the room; its
 * pieces (side by side) are the places a body can walk about in. The rest of the `land` goes to the
 * piece nearest along the land (a fill from every piece at once, in node order), and the nodes
 * where two pieces meet side by side are the neck's narrowest place.
 */
function necks(land: Uint8Array, clear: Float64Array): number[] {
  const piece = new Int32Array(N * R);
  let pieces = 0;
  const room = (k: number) => land[k] && clear[k] > NAV_R;
  const stack: number[] = [];
  for (let k = 0; k < N * R; k++) {
    if (!room(k) || piece[k]) continue;
    piece[k] = ++pieces;
    stack.push(k);
    while (stack.length) {
      const q = stack.pop()!;
      const x = q % N;
      const y = (q - x) / N;
      for (let i = 0; i < 4; i++) {
        const X = x + SIDE[i * 2];
        const Y = y + SIDE[i * 2 + 1];
        if (X < 0 || Y < 0 || X >= N || Y >= R) continue;
        const j = Y * N + X;
        if (room(j) && !piece[j]) {
          piece[j] = pieces;
          stack.push(j);
        }
      }
    }
  }
  if (pieces < 2) return [];
  // the rest of the land to the nearest piece along it: a fill from all the room at once
  const queue: number[] = [];
  for (let k = 0; k < N * R; k++) if (piece[k]) queue.push(k);
  for (let h = 0; h < queue.length; h++) {
    const q = queue[h];
    const x = q % N;
    const y = (q - x) / N;
    for (let i = 0; i < 4; i++) {
      const X = x + SIDE[i * 2];
      const Y = y + SIDE[i * 2 + 1];
      if (X < 0 || Y < 0 || X >= N || Y >= R) continue;
      const j = Y * N + X;
      if (land[j] && !piece[j]) {
        piece[j] = piece[q];
        queue.push(j);
      }
    }
  }
  // where two pieces meet
  const out: number[] = [];
  for (let y = 0; y < R; y++)
    for (let x = 0; x < N; x++) {
      const k = y * N + x;
      const p = piece[k];
      if (!p) continue;
      const other = (j: number) => piece[j] && piece[j] !== p;
      if (
        (x > 0 && other(k - 1)) ||
        (x < N - 1 && other(k + 1)) ||
        (y > 0 && other(k - N)) ||
        (y < R - 1 && other(k + N))
      )
        out.push(k);
    }
  return out;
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
 * Joins the land of every cell whose land is on one diagonal and water on the other (KAN-211):
 * land meeting at a point, drawn as two coasts touching. Its water corners turn to land (not a
 * mountain's). Over again until none is left (water only shrinks, so it ends).
 */
function pinches(wet: Uint8Array, M: Field) {
  const dry = (k: number) => {
    if (M[k] < FIELD_HALF) wet[k] = 0;
  };
  for (let again = true; again;) {
    again = false;
    for (let y = 0; y < R - 1; y++)
      for (let x = 0; x < N - 1; x++) {
        const k = y * N + x;
        const a = wet[k];
        const b = wet[k + 1];
        const c = wet[k + N + 1];
        const d = wet[k + N];
        if (a !== c || b !== d || a === b) continue;
        // (a saddle with a mountain on its water corners stays: the peaks are no water to fill)
        const w = a ? [k, k + N + 1] : [k + 1, k + N];
        if (M[w[0]] >= FIELD_HALF && M[w[1]] >= FIELD_HALF) continue;
        dry(w[0]);
        dry(w[1]);
        if (wet[w[0]] && wet[w[1]]) continue;
        again = true;
      }
  }
}

/**
 * Widens the land round the nodes where two pieces of room meet (`meet`, see necks): every node
 * within WIDEN nodes of one turns to land (not a mountain's), so the neck there is about a tile
 * wide, room for a body (NAV_R clear of each shore) and the margin LAND_MIN keeps.
 */
function widen(wet: Uint8Array, M: Field, meet: number[]) {
  const d = disc(WIDEN);
  for (const k of meet) {
    const x = k % N;
    const y = (k - x) / N;
    for (let i = 0; i < d.length; i += 2) {
      const X = x + d[i];
      const Y = y + d[i + 1];
      if (X < 0 || Y < 0 || X >= N || Y >= R) continue;
      const j = Y * N + X;
      if (M[j] < FIELD_HALF) wet[j] = 0;
    }
  }
}

/**
 * Tidies the water field `W` (the mountains `M` count as shut ground for the land's width); with
 * `necksToo`, also joins the land meeting at a point and widens the necks no body passes (the
 * generator's last pass: measuring them is the slow part). Returns the number of nodes that changed
 * side.
 */
export function tidyWater(W: Field, M: Field, necksToo = false): number {
  const wet = new Uint8Array(N * R);
  for (let k = 0; k < N * R; k++) wet[k] = W[k] >= FIELD_HALF ? 1 : 0;
  const was = wet.slice();
  // hairlines of water: filled
  const deep = opening(wet, (WATER_MIN * FIELD_SUB) / 2, true);
  for (let k = 0; k < N * R; k++) if (wet[k] && !deep[k]) wet[k] = 0;
  const filled = wet.slice();
  // necks and spits of land nobody stands on: under water (past the map's edge counts as land, so
  // the ground along the edge stays)
  const land = new Uint8Array(N * R);
  for (let k = 0; k < N * R; k++)
    land[k] = !wet[k] && M[k] < FIELD_HALF ? 1 : 0;
  const wide = opening(land, (LAND_MIN * FIELD_SUB) / 2, true);
  for (let k = 0; k < N * R; k++) if (land[k] && !wide[k]) wet[k] = 1;
  // land that meets only across a corner of a cell, water on the other two corners (drawn as two
  // coasts touching at a point): joined there, so the necks below see it
  if (necksToo) pinches(wet, M);
  // and a neck that looks open but no body passes (two such widths touching across it): widened
  // until one does, a few rounds at most (measured on the field as it would be laid again now: the
  // nodes that changed side, given the ramp the relay gives them, see laid)
  for (let round = 0; necksToo && round < WIDEN_ROUNDS; round++) {
    const now = laid(W, wet, was, filled);
    const block = newField();
    for (let k = 0; k < N * R; k++) block[k] = now[k] > M[k] ? now[k] : M[k];
    const kept = new Uint8Array(N * R);
    for (let k = 0; k < N * R; k++)
      kept[k] = !wet[k] && M[k] < FIELD_HALF ? 1 : 0;
    const meet = necks(kept, clearance(block));
    if (!meet.length) break;
    widen(wet, M, meet);
  }
  // islets and ponds
  const area = FIELD_SUB * FIELD_SUB;
  const dryNow = new Uint8Array(N * R);
  for (let k = 0; k < N * R; k++) dryNow[k] = wet[k] ? 0 : 1;
  dropSmall(dryNow, ISLET_MIN * area, k => (wet[k] = 1));
  dropSmall(wet.slice(), POND_MIN * area, k => (wet[k] = 0));
  // the field laid again (see laid)
  let changed = 0;
  for (let k = 0; k < N * R; k++) if (wet[k] !== was[k]) changed++;
  W.set(laid(W, wet, was, filled));
  return changed;
}

/**
 * `W` laid again round every node whose side (`wet`) is not what it `was`, or that was `filled`
 * and put back under water (a hairline filled to join two pieces of land, then cut as their neck:
 * left as it was, its water still lay a hair over the half, drawn as two coasts touching; KAN-211):
 * each node near such a one gets the ramp of its distance to the nearest node on the other side,
 * the edge halfway between. The rest keeps its own smooth values. A new field.
 */
function laid(W: Field, wet: Uint8Array, was: Uint8Array, filled: Uint8Array) {
  const out = W.slice();
  const near = new Uint8Array(N * R);
  let any = false;
  for (let y = 0; y < R; y++)
    for (let x = 0; x < N; x++) {
      const k = y * N + x;
      if (wet[k] === was[k] && filled[k] === was[k]) continue;
      any = true;
      for (let dy = -RELAY; dy <= RELAY; dy++)
        for (let dx = -RELAY; dx <= RELAY; dx++) {
          const X = x + dx;
          const Y = y + dy;
          if (X >= 0 && Y >= 0 && X < N && Y < R) near[Y * N + X] = 1;
        }
    }
  if (!any) return out;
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
      out[k] = ramp(wet[k] ? d : -d);
    }
  return out;
}
