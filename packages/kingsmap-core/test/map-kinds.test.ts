// Map kinds (KAN-120): every kind gives each castle a fair start and keeps the realms reachable —
// by land, or over water no wider than a road's bridge (posts link up to ROAD_LEN apart).
import { describe, expect, it } from 'vitest';
import { Deposit, MapKind, Terrain } from '@kingmap-rts/kingsmap-types';
import { createGame, rules } from '../src/index';

const { MAP_W, MAP_H } = rules;
const KINDS = Object.values(MapKind);
const SEEDS = [11, 4242, 90001, 123457, 777777];
/** a post links to another this far away (a road and its bridge), less a margin */
const SPAN = rules.ROAD_LEN - 1;

const dryAt = (t: Uint8Array, x: number, y: number) =>
  x >= 0 &&
  y >= 0 &&
  x < MAP_W &&
  y < MAP_H &&
  (t[y * MAP_W + x] === Terrain.Plain || t[y * MAP_W + x] === Terrain.Forest);

/** the dry tiles reachable from (x, y): walking (8 ways), or also over water `span` tiles wide */
function reach(
  t: Uint8Array,
  x0: number,
  y0: number,
  span: number,
): Uint8Array {
  const seen = new Uint8Array(MAP_W * MAP_H);
  const q = [y0 * MAP_W + x0];
  seen[q[0]] = 1;
  while (q.length) {
    const k = q.pop()!;
    const x = k % MAP_W;
    const y = (k / MAP_W) | 0;
    const r = span || 1;
    for (let dy = -r; dy <= r; dy++)
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > r * r + (span ? 0 : 1)) continue;
        const X = x + dx;
        const Y = y + dy;
        if (!dryAt(t, X, Y)) continue;
        const n = Y * MAP_W + X;
        if (seen[n]) continue;
        // a bridge spans water, never a mountain
        if (
          span &&
          (Math.abs(dx) > 1 || Math.abs(dy) > 1) &&
          overMountain(t, x, y, X, Y)
        )
          continue;
        seen[n] = 1;
        q.push(n);
      }
  }
  return seen;
}

function overMountain(
  t: Uint8Array,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
) {
  const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
  for (let i = 1; i < n; i++) {
    const x = Math.round(x0 + ((x1 - x0) * i) / n);
    const y = Math.round(y0 + ((y1 - y0) * i) / n);
    if (t[y * MAP_W + x] === Terrain.Mountain) return true;
  }
  return false;
}

function near(dep: Uint8Array, x: number, y: number, r: number, d: Deposit) {
  for (let dy = -r; dy <= r; dy++)
    for (let dx = -r; dx <= r; dx++) {
      const X = x + dx;
      const Y = y + dy;
      if (X < 0 || Y < 0 || X >= MAP_W || Y >= MAP_H) continue;
      if (dep[Y * MAP_W + X] === d) return true;
    }
  return false;
}

describe('map kinds', () => {
  it('a match made without a kind is the continent', () => {
    const a = createGame({ seed: 99, headless: true, humans: {} }).map.terrain;
    const b = createGame({
      seed: 99,
      headless: true,
      humans: {},
      map: MapKind.Continent,
    }).map.terrain;
    expect(Array.from(a)).toEqual(Array.from(b));
  });

  it('the kinds are different maps, and each the same for the same seed', () => {
    const maps = KINDS.map(map =>
      Array.from(
        createGame({ seed: 5, headless: true, humans: {}, map }).map.terrain,
      ).join(''),
    );
    expect(new Set(maps).size).toBe(KINDS.length);
    const again = Array.from(
      createGame({
        seed: 5,
        headless: true,
        humans: {},
        map: MapKind.Archipelago,
      }).map.terrain,
    ).join('');
    expect(again).toBe(maps[KINDS.indexOf(MapKind.Archipelago)]);
  });

  for (const map of KINDS)
    it(`${map}: every castle has its start and the realms reach each other`, () => {
      for (const seed of SEEDS) {
        const g = createGame({ seed, headless: true, humans: {}, map });
        const { terrain: t, deposits: dep, sites } = g.map;
        // the castles' tiles (a castle stands at its tile's middle, KAN-169)
        const hqs = g.world.players.map(p => ({
          x: Math.floor(p.hq.x),
          y: Math.floor(p.hq.y),
        }));
        expect(hqs).toHaveLength(10);
        for (const h of hqs) {
          expect(dryAt(t, h.x, h.y)).toBe(true);
          expect(near(dep, h.x, h.y, 6, Deposit.Ore)).toBe(true);
          expect(near(dep, h.x, h.y, 6, Deposit.Grain)).toBe(true);
          expect(near(dep, h.x, h.y, 13, Deposit.Crystal)).toBe(true);
        }
        // islands and the strait are crossed by bridges; the others by land (the ridge's passes)
        const span = map === MapKind.Archipelago ? SPAN : 0;
        const r = reach(t, hqs[0].x, hqs[0].y, span);
        for (const h of hqs)
          expect(
            r[h.y * MAP_W + h.x],
            `${map} ${seed} seat ${hqs.indexOf(h)}`,
          ).toBe(1);
        // mana springs to fight over, and every kind of site
        expect(
          sites.filter(s => s.type === 'vein').length,
        ).toBeGreaterThanOrEqual(2);
        for (const type of ['mine', 'farm', 'mill'] as const)
          expect(sites.filter(s => s.type === type).length).toBeGreaterThan(5);
      }
    });

  it('cross: castles in the four quarters (3 + 2 + 3 + 2), walls with one pass per arm, crystals in the valley', () => {
    const { MAP_H } = rules;
    const cx = MAP_W >> 1;
    const cy = MAP_H >> 1;
    for (const seed of SEEDS) {
      const g = createGame({
        seed,
        headless: true,
        humans: {},
        map: MapKind.Cross,
      });
      const t = g.map.terrain;
      const quarter = g.world.players.map(
        p => (p.hq.x < cx ? 0 : 1) + (p.hq.y < cy ? 0 : 2),
      );
      expect(
        [0, 1, 2, 3].map(q => quarter.filter(x => x === q).length).sort(),
      ).toEqual([2, 2, 3, 3]);
      /** the line is crossed by a run of at least 5 mountains near the middle */
      const walled = (get: (i: number) => number, mid: number) => {
        let run = 0;
        for (let i = mid - 7; i <= mid + 6; i++) {
          run = get(i) === Terrain.Mountain ? run + 1 : 0;
          if (run >= 5) return true;
        }
        return false;
      };
      /** stretches of open rows (columns) along an arm, the valley left out */
      const gaps = (
        n: number,
        open: (i: number) => boolean,
        from: number,
        to: number,
      ) => {
        let count = 0;
        let prev = false;
        for (let i = from; i <= to; i++) {
          const o = open(i);
          if (o && !prev) count++;
          prev = o;
        }
        return count;
      };
      const row = (y: number) => !walled(x => t[y * MAP_W + x], cx);
      const col = (x: number) => !walled(y => t[y * MAP_W + x], cy);
      const vy = Math.round(0.24 * cy) + 2;
      const vx = Math.round(0.24 * cx) + 2;
      for (const [from, to, open] of [
        [0, cy - vy, row],
        [cy + vy, MAP_H - 1, row],
        [0, cx - vx, col],
        [cx + vx, MAP_W - 1, col],
      ] as const)
        expect(gaps(0, open, from, to), `seed ${seed}`).toBe(1);
      // the valley is open ground with crystals
      expect(dryAt(t, cx, cy)).toBe(true);
      expect(near(g.map.deposits, cx, cy, 6, Deposit.Crystal)).toBe(true);
    }
  });

  for (const map of KINDS)
    it(`${map}: bots play it (they spread with posts)`, () => {
      const g = createGame({ seed: 31337, headless: true, humans: {}, map });
      for (let i = 0; i < 3000; i++) g.step();
      const posts = g.world.players.map(
        p =>
          g.world.buildings.filter(
            b => !b.dead && b.owner === p.id && b.type === 'depot',
          ).length,
      );
      // the continent gives 30–50 posts in this time; islands fewer (the castle's island is big)
      expect(
        posts.reduce((a, b) => a + b, 0),
        posts.join(','),
      ).toBeGreaterThanOrEqual(15);
      // most realms get past their first post; on islands a few stay on one longer (seeds 1-5 give
      // 5-9 realms with two or more, this one 4 since KAN-136 opened the corner-only necks of land)
      expect(
        posts.filter(n => n >= 2).length,
        posts.join(','),
      ).toBeGreaterThanOrEqual(map === MapKind.Archipelago ? 4 : 5);
    });
});
