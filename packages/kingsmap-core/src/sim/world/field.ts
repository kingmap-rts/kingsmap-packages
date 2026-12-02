/**
 * The terrain field (KAN-169): the one smooth shape of the water that the simulation walks on and the
 * front end paints. A field holds integer values on the nodes of a fine lattice, FIELD_SUB nodes a
 * tile, FIELD_ONE meaning "fully in"; its level FIELD_HALF is the coast. Integers keep every step
 * (the blurs, the thin land and water put back, the level) exact on every engine, so the client,
 * the server and the painted map see the same coast to the last bit.
 *
 * Coordinates of queries are tiles (a point (x, y) of the world); node (X, Y) lies at
 * (X / FIELD_SUB, Y / FIELD_SUB).
 */
import { MAP_H, MAP_W, Terrain } from '../config/map';

/** nodes per tile along each side */
export const FIELD_SUB = 4;
/** cells across the map (nodes: one more) */
export const FIELD_W = MAP_W * FIELD_SUB;
/** cells down the map (nodes: one more) */
export const FIELD_H = MAP_H * FIELD_SUB;
/** nodes in a row */
const N = FIELD_W + 1;
/** a node fully inside (water, mountain...) */
export const FIELD_ONE = 4096;
/** the level of the edge: at or over it is inside */
export const FIELD_HALF = FIELD_ONE / 2;

/** a field: (FIELD_W + 1) × (FIELD_H + 1) node values, row by row */
export type Field = Int32Array;

/** a field of zeros */
export const newField = (): Field => new Int32Array(N * (FIELD_H + 1));

/** integer division rounded half up (both exact in doubles for these sizes) */
const div = (s: number, n: number) => Math.floor((2 * s + n) / (2 * n));

/**
 * running-sum box blur along one row or column of n + 1 nodes (the first at `start`, each next
 * `stride` on), radius r nodes
 */
function blur1d(
  src: Field,
  dst: Field,
  n: number,
  r: number,
  start: number,
  stride: number,
) {
  let s = 0;
  let cnt = 0;
  for (let i = -r; i <= n + r; i++) {
    const add = i + r;
    const rem = i - r - 1;
    if (add >= 0 && add <= n) {
      s += src[start + add * stride];
      cnt++;
    }
    if (rem >= 0 && rem <= n) {
      s -= src[start + rem * stride];
      cnt--;
    }
    if (i >= 0 && i <= n) dst[start + i * stride] = div(s, cnt);
  }
}

/** one box blur over a field, `rad` tiles (separable running sums) */
export function softenField(f: Field, rad: number): Field {
  const r = Math.ceil(rad * FIELD_SUB);
  const tmp = newField();
  const out = newField();
  for (let Y = 0; Y <= FIELD_H; Y++) blur1d(f, tmp, FIELD_W, r, Y * N, 1);
  for (let X = 0; X <= FIELD_W; X++) blur1d(tmp, out, FIELD_H, r, X, N);
  return out;
}

/**
 * a tile function (0 or 1 a tile, or a share between) on the lattice, box-blurred over `rad`
 * tiles; a node on a tile's edge takes the tile right of / below it (the last row and column
 * take the map's last tiles)
 */
export function tileField(
  fn: (x: number, y: number) => number,
  rad: number,
): Field {
  const tile = new Int32Array(MAP_W * MAP_H);
  for (let y = 0; y < MAP_H; y++)
    for (let x = 0; x < MAP_W; x++)
      tile[y * MAP_W + x] = Math.round(fn(x, y) * FIELD_ONE);
  const base = newField();
  for (let Y = 0; Y <= FIELD_H; Y++) {
    const row = Math.min(MAP_H - 1, Math.floor(Y / FIELD_SUB)) * MAP_W;
    for (let X = 0; X <= FIELD_W; X++)
      base[Y * N + X] =
        tile[row + Math.min(MAP_W - 1, Math.floor(X / FIELD_SUB))];
  }
  return softenField(base, rad);
}

export interface KeepLevels {
  /** cap of a node only land touches, a share of FIELD_ONE */
  top?: number;
  /** cap of a node on a thin tile's edge that faces the water */
  edge?: number;
}

/**
 * keep the thin land dry on a blurred field, in place. The blur alone washes spits one tile wide
 * and lone tiles of land away into the water, while the map still has them as land, with wheat,
 * sites and buildings standing on them. Such a tile (water on two opposite sides, or its middle
 * already under the water) gets its nodes back: below `top` where only land tiles touch them, and
 * just under the coast's level on its edges that face the water (its corners stay rounded). The
 * rest of the coast keeps the shape the blur gave it.
 */
export function keepLand(
  f: Field,
  land: (x: number, y: number) => boolean,
  { top = 0.35, edge = 0.48 }: KeepLevels = {},
): Field {
  const half = FIELD_SUB >> 1;
  const TOP = Math.round(top * FIELD_ONE);
  const EDGE = Math.round(edge * FIELD_ONE);
  const isLand = new Uint8Array(MAP_W * MAP_H);
  for (let y = 0; y < MAP_H; y++)
    for (let x = 0; x < MAP_W; x++) if (land(x, y)) isLand[y * MAP_W + x] = 1;
  // off the map counts as land: the frame closes every sea there
  const L = (x: number, y: number) =>
    x < 0 || y < 0 || x >= MAP_W || y >= MAP_H || isLand[y * MAP_W + x] === 1;
  const isThin = new Uint8Array(MAP_W * MAP_H);
  for (let y = 0; y < MAP_H; y++)
    for (let x = 0; x < MAP_W; x++)
      if (
        L(x, y) &&
        ((!L(x - 1, y) && !L(x + 1, y)) ||
          (!L(x, y - 1) && !L(x, y + 1)) ||
          f[(y * FIELD_SUB + half) * N + x * FIELD_SUB + half] >= FIELD_HALF)
      )
        isThin[y * MAP_W + x] = 1;
  // only the nodes of thin tiles change: each such node, from the tiles it touches
  for (let ty = 0; ty < MAP_H; ty++)
    for (let tx = 0; tx < MAP_W; tx++) {
      if (!isThin[ty * MAP_W + tx]) continue;
      for (let Y = ty * FIELD_SUB; Y <= (ty + 1) * FIELD_SUB; Y++)
        for (let X = tx * FIELD_SUB; X <= (tx + 1) * FIELD_SUB; X++) {
          // the tiles this node touches: one inside a tile, two on an edge, four at a corner
          const onX = X % FIELD_SUB === 0;
          const onY = Y % FIELD_SUB === 0;
          const x0 = Math.min(MAP_W - 1, Math.floor(X / FIELD_SUB));
          const y0 = Math.min(MAP_H - 1, Math.floor(Y / FIELD_SUB));
          let all = true;
          for (let a = onX ? x0 - 1 : x0; a <= x0; a++)
            for (let b = onY ? y0 - 1 : y0; b <= y0; b++) {
              if (a < 0 || b < 0 || a >= MAP_W || b >= MAP_H) continue;
              if (!isLand[b * MAP_W + a]) all = false;
            }
          const cap = all ? TOP : onX !== onY ? EDGE : FIELD_ONE;
          const k = Y * N + X;
          if (f[k] > cap) f[k] = cap;
        }
    }
  return f;
}

/**
 * keep the thin water wet on a blurred field, in place: the other side of keepLand. The blur
 * washes a lone tile of water, the end of an inlet and a channel one tile wide away into the land,
 * while the map still has them as water that troops cannot cross (KAN-136). Such a tile gets its
 * nodes back over the coast's level, as keepLand does for land; and where two tiles of water meet
 * only across a corner, with land on the other two, the corner stays wet (the land there must not
 * look joined).
 */
export function keepWater(
  f: Field,
  water: (x: number, y: number) => boolean,
  { top = 0.35, edge = 0.48 }: KeepLevels = {},
): Field {
  // keepLand on the field turned over (water as land), written back only where it lowered a node
  const dry = newField();
  for (let k = 0; k < f.length; k++) dry[k] = FIELD_ONE - f[k];
  const before = dry.slice();
  keepLand(dry, water, { top, edge });
  for (let k = 0; k < f.length; k++)
    if (dry[k] !== before[k]) f[k] = FIELD_ONE - dry[k];
  const W = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < MAP_W && y < MAP_H && water(x, y);
  const wet = FIELD_ONE - Math.round(edge * FIELD_ONE);
  for (let y = 1; y < MAP_H; y++)
    for (let x = 1; x < MAP_W; x++) {
      // the corner between the tiles (x-1, y-1) (x, y-1) / (x-1, y) (x, y)
      const a = W(x - 1, y - 1);
      const b = W(x, y - 1);
      const c = W(x - 1, y);
      const d = W(x, y);
      if (a === d && b === c && a !== b) {
        const k = y * FIELD_SUB * N + x * FIELD_SUB;
        if (f[k] < wet) f[k] = wet;
      }
    }
  return f;
}

/** the field's value at (x, y) tiles, bilinear between the nodes, as a share of FIELD_ONE */
export function sampleField(f: Field, x: number, y: number): number {
  const X = Math.max(0, Math.min(FIELD_W - 1e-3, x * FIELD_SUB));
  const Y = Math.max(0, Math.min(FIELD_H - 1e-3, y * FIELD_SUB));
  const i = Math.floor(X);
  const j = Math.floor(Y);
  const u = X - i;
  const v = Y - j;
  const k = j * N + i;
  return (
    ((f[k] * (1 - u) + f[k + 1] * u) * (1 - v) +
      (f[k + N] * (1 - u) + f[k + N + 1] * u) * v) /
    FIELD_ONE
  );
}

/** the blur that rounds the tiles' corners (two in a row), tiles */
const COAST_BLUR = 0.55;

/**
 * the water of a map from its terrain codes: the tiles' shore with its corners well rounded (two
 * short blurs), but never over a tile of land (thin spits and lone tiles stay land) nor over a tile
 * of water (a lone pond tile or a channel one tile wide stays water, KAN-136)
 */
export function waterField(terrain: ArrayLike<number>): Field {
  const WATER = Terrain.Water;
  const isW = (x: number, y: number) => terrain[y * MAP_W + x] === WATER;
  return keepWater(
    keepLand(
      softenField(
        tileField((x, y) => (isW(x, y) ? 1 : 0), COAST_BLUR),
        COAST_BLUR,
      ),
      (x, y) => !isW(x, y),
    ),
    isW,
  );
}

/** is (x, y) tiles in the field (at or over its edge) */
export const inField = (f: Field, x: number, y: number) =>
  sampleField(f, x, y) >= 0.5;

/**
 * the field closed at the map's edge and shifted by its level `d` (a share of FIELD_ONE): over 0
 * inside, below 0 on every node of the map's border, so every contour of it is a closed loop
 */
export function closedField(f: Field, d = 0.5): Field {
  const o = newField();
  const D = Math.round(d * FIELD_ONE);
  for (let Y = 0; Y <= FIELD_H; Y++)
    for (let X = 0; X <= FIELD_W; X++) {
      const k = Y * N + X;
      o[k] = !X || !Y || X === FIELD_W || Y === FIELD_H ? -FIELD_ONE : f[k] - D;
    }
  return o;
}
