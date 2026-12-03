// The point indices of KAN-209 answer like walking every point: the same ids, ascending, for any
// box; by tile, the order a Map of tile -> ids gives (the map's side included).
import { afterEach, describe, expect, it } from 'vitest';
import {
  CountingGrid,
  FlatIndex,
  KdIndex,
  setSpatialKind,
  spatialKind,
  TileIndex,
  type PointIndex,
  type SpatialKind,
} from '../src/sim/world/spatial';

function lcg(seed: number) {
  let s = seed;
  return () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
}

const W = 120;
const H = 80;

function points(n: number, rnd: () => number) {
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    // some on cell borders, some beyond the map, some piled on one spot
    const k = rnd();
    xs[i] =
      k < 0.1
        ? Math.floor(rnd() * 30) * 4
        : k < 0.15
          ? -2 + rnd() * 2
          : rnd() * W;
    ys[i] =
      k < 0.2 ? Math.floor(rnd() * 20) * 4 : k > 0.97 ? H + rnd() : rnd() * H;
    if (k > 0.9 && i > 0) {
      xs[i] = xs[i - 1];
      ys[i] = ys[i - 1];
    }
  }
  return { xs, ys };
}

const kinds: [string, () => PointIndex][] = [
  ['grid (cell 4)', () => new CountingGrid(4, 30, 20)],
  ['grid (cell 1)', () => new CountingGrid(1, W, H)],
  ['grid (cell 2, room 2)', () => new CountingGrid(2, 64, 44, 2)],
  ['kdbush', () => new KdIndex()],
  ['flatbush', () => new FlatIndex()],
];

describe('point indices (KAN-209)', () => {
  const was = spatialKind;
  afterEach(() => setSpatialKind(was));

  for (const [name, make] of kinds)
    it(`${name}: every box gives the points a walk over all keeps, ascending`, () => {
      const rnd = lcg(7);
      const idx = make();
      for (const n of [0, 1, 7, 300, 2000]) {
        const { xs, ys } = points(n, rnd);
        idx.build(xs, ys, n);
        const out = new Int32Array(Math.max(1, n));
        for (let q = 0; q < 300; q++) {
          const pick = rnd();
          let x0 = rnd() * W - 5;
          let y0 = rnd() * H - 5;
          let x1 = x0 + rnd() * 12;
          let y1 = y0 + rnd() * 12;
          if (pick < 0.3) {
            // whole cells, an edge reaching to infinity
            x0 = Math.floor(x0 / 4) * 4;
            x1 = Math.ceil(x1 / 4) * 4;
            y0 = Math.floor(y0 / 4) * 4;
            y1 = Math.ceil(y1 / 4) * 4;
            if (pick < 0.1) x0 = -Infinity;
            else if (pick < 0.2) y1 = Infinity;
          }
          const want: number[] = [];
          for (let i = 0; i < n; i++)
            if (xs[i] >= x0 && xs[i] < x1 && ys[i] >= y0 && ys[i] < y1)
              want.push(i);
          const m = idx.box(x0, y0, x1, y1, out);
          expect(Array.from(out.subarray(0, m))).toEqual(want);
        }
      }
    });

  for (const kind of ['grid', 'kdbush', 'flatbush'] as SpatialKind[])
    it(`${kind}: the 3 × 3 tiles in the order a Map of tiles gives`, () => {
      setSpatialKind(kind);
      const rnd = lcg(11);
      const n = 1500;
      const xs = new Float64Array(n);
      const ys = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        xs[i] = rnd() * W;
        ys[i] = rnd() * H;
        // crowds by the sides of the map, where tile keys run into the next row
        if (i % 5 === 0) xs[i] = rnd() < 0.5 ? rnd() * 1.5 : W - rnd() * 1.5;
      }
      for (const wrap of [W, 0]) {
        const t = new TileIndex(W, H, 2);
        t.build(xs, ys, n);
        // the reference: a Map of tile key -> ids (y * W + x, or a key with no wrap)
        const stride = wrap || 4096;
        const cells = new Map<number, number[]>();
        for (let i = 0; i < n; i++) {
          const k = (Math.floor(ys[i]) + 1) * stride + Math.floor(xs[i]) + 1;
          const c = cells.get(k);
          if (c) c.push(i);
          else cells.set(k, [i]);
        }
        const ids = new Int32Array(n);
        for (let i = 0; i < n; i++) ids[i] = n - i;
        const out: number[] = [];
        for (let q = 0; q < 2000; q++) {
          const tx = q < 200 ? (q % 2 ? 0 : W - 1) : Math.floor(rnd() * W);
          const ty = Math.floor(rnd() * H);
          const want: number[] = [];
          for (let oy = -1; oy <= 1; oy++)
            for (let ox = -1; ox <= 1; ox++) {
              const c = cells.get((ty + 1 + oy) * stride + tx + 1 + ox);
              if (c) for (const i of c) want.push(ids[i]);
            }
          expect(t.around(tx, ty, wrap, out, ids)).toEqual(want);
        }
      }
    });
});
