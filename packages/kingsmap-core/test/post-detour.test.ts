// KAN-213: troops pass a post by the open ground, never into its yard and back out again: a road
// ending in a post is no way through it (no gate out at its back unless a bridge starts right by
// it), and a road node in the yard joins no piece (nobody leaves or takes the road there).
import { describe, expect, it } from 'vitest';
import { createGame, type Game } from '../src/index';
import { MAP_W, Terrain } from '../src/sim/config/map';
import { terrainMap } from '../src/sim/state';
import { orderMove } from '../src/sim/systems/movement';
import { recomputeNetwork } from '../src/sim/systems/network';
import { findPath } from '../src/sim/systems/pathfinding';
import { addUnit } from '../src/sim/world/entities';
import { buildingAt } from '../src/sim/world/footprints';
import { clearAt, terrainChanged } from '../src/sim/world/terrain';
import { POST_CLEAR } from '../src/sim/config/buildings';
import type { Building, Tile } from '../src/sim/world/types';
import { addPost } from './support/post';

/** open plain (water where `wet` says), no units, the castles far off */
function field(wet: (x: number, y: number) => boolean = () => false) {
  const game = createGame({ seed: 11, headless: true, humans: { 0: 'me' } });
  const G = game.world;
  for (const b of G.buildings)
    if (b.type !== 'hq' || b.owner > 1) b.dead = true;
  for (const u of G.units) u.dead = true;
  for (let k = 0; k < terrainMap.length; k++)
    terrainMap[k] = wet(k % MAP_W, (k / MAP_W) | 0)
      ? Terrain.Water
      : Terrain.Plain;
  G.players[0].hq.x = 20;
  G.players[0].hq.y = 40;
  G.players[1].hq.x = 100;
  G.players[1].hq.y = 10;
  terrainChanged();
  return game;
}

/** the point on the row y, between x0 and x1, as near the water as a post may stand (KAN-216) */
function byTheWater(x0: number, x1: number, y: number): number {
  let best = x0;
  let bd = Infinity;
  for (let x = x0; x <= x1; x += 0.01) {
    const c = clearAt(x, y);
    if (c >= POST_CLEAR + 0.03 && c < bd) {
      bd = c;
      best = x;
    }
  }
  return best;
}

/** open plain, the castles far off, a post at (30, 40) and a trading post at (36, 40), one road
 * between them: the road ends in the trading post (no bridge anywhere) */
function deadEnd(): { game: Game; post: Building; far: Building } {
  const game = field();
  const G = game.world;
  const far = addPost('depot', 0, 30, 40);
  const post = addPost('depot', 0, 36, 40);
  recomputeNetwork();
  expect(G.links.length, 'the one road').toBe(1);
  return { game, post, far };
}

/** does the way walked from (sx, sy) along p step into building b's footprint */
function through(b: Building, sx: number, sy: number, p: Tile[]) {
  let [x, y] = [sx, sy];
  for (const [nx, ny] of p) {
    for (let i = 0; i <= 40; i++)
      if (buildingAt(x + ((nx - x) * i) / 40, y + ((ny - y) * i) / 40) === b)
        return true;
    [x, y] = [nx, ny];
  }
  return false;
}

describe('troops do not walk into a post and out again without a bridge (KAN-213)', () => {
  it('no way between two points round a post goes through its yard', () => {
    const { post, far } = deadEnd();
    let ways = 0;
    const bad: string[] = [];
    for (let sx = 31.5; sx <= 42.5; sx++)
      for (let sy = 36.5; sy <= 44.5; sy++)
        for (let tx = 31.5; tx <= 42.5; tx += 2)
          for (let ty = 36.5; ty <= 44.5; ty += 2) {
            const off = (b: Building, x: number, y: number) =>
              Math.hypot(x - b.x, y - b.y) > 1.2;
            if (!off(post, sx, sy) || !off(post, tx, ty)) continue;
            if (!off(far, sx, sy) || !off(far, tx, ty)) continue;
            const p = findPath(sx, sy, tx, ty);
            if (!p) continue;
            ways++;
            if (through(post, sx, sy, p))
              bad.push(`(${sx}, ${sy}) → (${tx}, ${ty}): ${JSON.stringify(p)}`);
          }
    expect(ways).toBeGreaterThan(1000);
    expect(bad.slice(0, 3), `${bad.length} ways through the post`).toEqual([]);
  });

  it('a way along the road to just past the post goes round it, not in and out at its back', () => {
    const { post } = deadEnd();
    // on the road toward the post, to a point straight past it
    const p = findPath(31.5, 40.5, 41.5, 40.5)!;
    expect(p[p.length - 1]).toEqual([41.5, 40.5]);
    expect(through(post, 31.5, 40.5, p)).toBe(false);
    // beside the road to a point by it behind the far post: no turn back through the post's yard
    const q = findPath(32.5, 39.5, 31.5, 41.8)!;
    expect(q.every(([x]) => x < 36)).toBe(true);
  });

  it('troops walked past the post by the simulation never stand in its yard', () => {
    const { game, post } = deadEnd();
    const orders: [number, number, number, number][] = [
      [31.5, 40.5, 41.5, 40.5],
      [33.5, 39.5, 40.5, 41.5],
      [41.5, 39.5, 33.5, 41.5],
      [36.5, 37.5, 36.5, 43.5],
      [34.5, 42.5, 39.5, 38.5],
    ];
    const us = orders.map(([sx, sy]) => {
      const u = addUnit('inf', 0, sx, sy);
      u.supplied = true;
      return u;
    });
    orders.forEach(([, , tx, ty], i) => orderMove([us[i]], tx, ty, 'move'));
    for (let t = 0; t < 400; t++) {
      for (const u of us) {
        u.hp = u.maxhp;
        expect(buildingAt(u.x, u.y), `unit ${u.id} at ${u.x}, ${u.y}`).not.toBe(
          post,
        );
      }
      game.step();
    }
    orders.forEach(([, , tx, ty], i) =>
      expect(Math.hypot(us[i].x - tx, us[i].y - ty)).toBeLessThan(1.5),
    );
  });

  it("a post right by the shore (KAN-216) at a road's end: troops along the shore pass it on the land side", () => {
    // the sea east of x = 60; the post as near it as it may stand, the road from the west
    const game = field(x => x >= 60);
    const G = game.world;
    const far = addPost('depot', 0, 52, 40);
    const post = addPost('depot', 0, byTheWater(58, 60, 40.5), 40.5);
    recomputeNetwork();
    expect(G.links.length, 'the one road').toBe(1);
    expect(clearAt(post.x, post.y)).toBeLessThan(0.7);
    let ways = 0;
    const bad: string[] = [];
    for (const [sx, sy] of [
      [57.5, 37.5],
      [55.5, 40.5],
      [58.5, 38.5],
      [56.5, 43.5],
    ])
      for (const [tx, ty] of [
        [58.5, 43.5],
        [57.5, 44.5],
        [58.5, 37.5],
        [55.5, 36.5],
      ]) {
        const p = findPath(sx, sy, tx, ty);
        if (!p) continue;
        ways++;
        if (through(post, sx, sy, p))
          bad.push(`(${sx}, ${sy}) → (${tx}, ${ty}): ${JSON.stringify(p)}`);
      }
    expect(ways).toBeGreaterThan(10);
    expect(bad, 'ways through the post').toEqual([]);
    void far;
    // and walked by the simulation: north to south past it, never in its yard
    const u = addUnit('inf', 0, 58.5, 36.5);
    u.supplied = true;
    orderMove([u], 58.5, 44.5, 'move');
    for (let t = 0; t < 300; t++) {
      u.hp = u.maxhp;
      expect(buildingAt(u.x, u.y), `at ${u.x}, ${u.y}`).not.toBe(post);
      game.step();
    }
    expect(Math.hypot(u.x - 58.5, u.y - 44.5)).toBeLessThan(1);
  });

  it('a post right by a river (KAN-216) whose bridge starts by it: troops from behind it cross as before', () => {
    // a river x = 60..62; a post as near each bank as it may stand, a bridge between them
    const game = field(x => x >= 60 && x <= 62);
    const G = game.world;
    const west = addPost('depot', 0, byTheWater(57, 60, 40.5), 40.5);
    addPost('depot', 0, byTheWater(63, 66, 40.5), 40.5);
    recomputeNetwork();
    expect(G.links.length, 'the road over the river').toBe(1);
    expect(clearAt(west.x, west.y)).toBeLessThan(0.7);
    const us = [
      [54.5, 40.5],
      [56.5, 37.5],
      [56.5, 43.5],
    ].map(([x, y]) => {
      const u = addUnit('inf', 0, x, y);
      u.supplied = true;
      return u;
    });
    orderMove(us, 67.5, 40.5, 'move');
    for (let t = 0; t < 600 && us.some(u => u.x < 63); t++) {
      for (const u of us) u.hp = u.maxhp;
      game.step();
    }
    for (const u of us)
      expect(u.x, `unit ${u.id} over the river`).toBeGreaterThan(63);
  });
});
