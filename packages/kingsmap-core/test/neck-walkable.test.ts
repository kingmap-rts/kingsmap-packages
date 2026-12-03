// KAN-211: a neck of land that looks walkable is walkable. The generator's last pass over its water
// (tidy-water.ts) sank land under LAND_MIN wide with an opening, which keeps a neck where two discs
// touch, one on each side: on archipelago seed 1 a strip about half a tile wide (clearance 0.2,
// a body needs over NAV_R 0.3) joined two islands at (92.3, 30.6). It was drawn as land (the front
// laid a whole tile of grass over it), the cursor said "no way there" and no path crossed. Such a
// neck is now widened to about a tile.
import { describe, expect, it } from 'vitest';
import { MapKind } from '@kingmap-rts/kingsmap-types';
import { createGame } from '../src/index';
import {
  FIELD_H,
  FIELD_W,
  newField,
  sampleField,
} from '../src/sim/world/field';
import { ramp } from '../src/sim/world/field-map';
import { NAV_R, navOf, sampleClear } from '../src/sim/world/navmesh';
import { findPath } from '../src/sim/systems/pathfinding';
import { tidyWater } from '../src/sim/world/tidy-water';

/**
 * A field of water with land on rows y < 30 and y > 34 and a straight neck of land `w` tiles wide
 * across the strait between them, along x = 60; or, `diagonal`, two land squares, one from each
 * side, that meet in the strait only where their corners overlap, a square `w` tiles a side round
 * (60, 32): the way between them is w * 1.41 tiles wide, from one water corner to the other.
 */
function strait(w: number, diagonal = false) {
  const W = newField();
  const M = newField();
  const n = FIELD_W + 1;
  for (let Y = 0; Y <= FIELD_H; Y++)
    for (let X = 0; X <= FIELD_W; X++) {
      const x = X / 4;
      const y = Y / 4;
      // signed distance into the land (over 0 inside), the largest of the shapes'
      let d = Math.max(30 - y, y - 34);
      if (diagonal) {
        // squares [56, 60 + w/2] x [26, 32 + w/2] and [60 - w/2, 64] x [32 - w/2, 38]
        const a = Math.min(x - 56, 60 + w / 2 - x, y - 26, 32 + w / 2 - y);
        const b = Math.min(x - (60 - w / 2), 64 - x, y - (32 - w / 2), 38 - y);
        d = Math.max(d, a, b);
      } else d = Math.max(d, Math.min(x - (60 - w / 2), 60 + w / 2 - x));
      W[Y * n + X] = ramp(-d);
    }
  return { W, M };
}

/** the land at (x, y): under the half of the water field */
const land = (W: ReturnType<typeof newField>, x: number, y: number) =>
  sampleField(W, x, y) < 0.5;

describe('necks of land troops could not pass (KAN-211)', () => {
  it('a neck 1.2 tiles wide stays land', () => {
    const { W, M } = strait(1.2);
    tidyWater(W, M, true);
    for (let y = 30; y <= 34; y += 0.25) expect(land(W, 60, y)).toBe(true);
  });

  it('a neck 0.5 tiles wide still goes under water: too thin to draw as land', () => {
    const { W, M } = strait(0.5);
    tidyWater(W, M, true);
    expect(land(W, 60, 32)).toBe(false);
  });

  it('two squares overlapping 0.6 tiles at their corners stay as they are (0.85 across)', () => {
    const { W, M } = strait(0.6, true);
    tidyWater(W, M, true);
    expect(land(W, 60, 32)).toBe(true);
  });

  it('the necks found on generated maps are walkable: troops stand on them, a path crosses', () => {
    for (const [kind, seed, x, y, from, to] of [
      [MapKind.Archipelago, 1, 92.3, 30.6, [89.5, 32.5], [94.5, 29.5]],
      [MapKind.Archipelago, 15, 92.1, 30.9, null, null],
      [MapKind.Cross, 25, 84.4, 6.0, null, null],
    ] as const) {
      const g = createGame({ seed, headless: true, humans: {}, map: kind });
      const nav = navOf(g.map.terrain);
      expect(g.canStand(x, y), `${kind} ${seed}`).toBe(true);
      expect(splits(nav, x, y), `${kind} ${seed}`).toBe(0);
      if (from && to) {
        // the screenshot's case: from the island on one side to the other, straight across
        g.hash();
        const p = findPath(from[0], from[1], to[0], to[1])!;
        expect(p[p.length - 1]).toEqual(to);
        let l = 0;
        let [px, py]: number[] = [...from];
        for (const [qx, qy] of p) {
          l += Math.sqrt((qx - px) * (qx - px) + (qy - py) * (qy - py));
          [px, py] = [qx, qy];
        }
        expect(l).toBeLessThan(7);
      }
    }
  });
});

/**
 * In the box 3 tiles round (x, y), sampled 8 times a tile: the pieces of drawn land (the water
 * field under its half, off the mountains) holding more than one piece of the ground troops stand
 * on (Game.canStand: clear of the coast by NAV_R, less a hair) of a quarter of a tile² or more.
 */
function splits(nav: ReturnType<typeof navOf>, x: number, y: number) {
  const S = 8;
  const n = 6 * S;
  const at = (i: number) => [
    x - 3 + ((i % n) + 0.5) / S,
    y - 3 + (Math.floor(i / n) + 0.5) / S,
  ];
  const drawn = new Uint8Array(n * n);
  const walk = new Uint8Array(n * n);
  for (let i = 0; i < n * n; i++) {
    const [px, py] = at(i);
    drawn[i] =
      sampleField(nav.water, px, py) < 0.5 &&
      sampleField(nav.mountain, px, py) < 0.5
        ? 1
        : 0;
    walk[i] = drawn[i] && sampleClear(nav, px, py) >= NAV_R - 0.05 ? 1 : 0;
  }
  const label = (m: Uint8Array) => {
    const lab = new Int32Array(n * n).fill(-1);
    const size: number[] = [];
    for (let i = 0; i < n * n; i++) {
      if (!m[i] || lab[i] >= 0) continue;
      const id = size.length;
      const q = [i];
      lab[i] = id;
      for (let h = 0; h < q.length; h++) {
        const k = q[h];
        const cx = k % n;
        const cy = Math.floor(k / n);
        for (const [dx, dy] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ]) {
          const X = cx + dx;
          const Y = cy + dy;
          if (X < 0 || Y < 0 || X >= n || Y >= n) continue;
          const j = Y * n + X;
          if (m[j] && lab[j] < 0) {
            lab[j] = id;
            q.push(j);
          }
        }
      }
      size.push(q.length);
    }
    return { lab, size };
  };
  const L = label(drawn);
  const Wk = label(walk);
  const per = new Map<number, Set<number>>();
  for (let i = 0; i < n * n; i++)
    if (walk[i] && Wk.size[Wk.lab[i]] >= (S * S) / 4) {
      const set = per.get(L.lab[i]) ?? new Set<number>();
      set.add(Wk.lab[i]);
      per.set(L.lab[i], set);
    }
  let out = 0;
  for (const set of per.values()) if (set.size > 1) out++;
  return out;
}
