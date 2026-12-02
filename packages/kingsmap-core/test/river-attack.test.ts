// Squads ordered at a foe across a river walked straight at it, pressed into the water and stood
// there swinging over it (bots did it all the time). A melee attack now takes a real way, over a
// bridge, or is not made at all; no blade reaches across water that no bridge spans.
import { describe, expect, it } from 'vitest';
import { createGame, rules, type Game } from '../src/index';
import type { Unit } from '../src/sim/world/types';
import { Terrain } from '../src/sim/config/map';
import { addUnit } from '../src/sim/world/entities';
import { recomputeNetwork } from '../src/sim/systems/network';
import { orderAttack } from '../src/sim/systems/movement';
import { wayTo } from '../src/sim/systems/combat';
import { terrainMap } from '../src/sim/state';
import { onStrip, overWater } from '../src/sim/systems/bridges';
import { terrainChanged, walkable } from '../src/sim/world/terrain';
import { addPost } from './support/post';

const { MAP_W, MAP_H } = rules;

/** the river: one tile of water down x = 55, across the whole map (no way round its end) */
const RIVER = 55;

/**
 * two seats, open plain cut by the river (from the top edge down to row `end`); seat 0's posts at
 * `posts` (a bridge between two of them)
 */
function river(posts: [number, number][] = [], end = MAP_H): Game {
  const game = createGame({
    seed: 11,
    headless: true,
    humans: { 0: 'me', 1: 'foe' },
  });
  const G = game.world;
  for (const bd of G.buildings)
    if (bd.type !== 'hq' || bd.owner > 1) bd.dead = true;
  for (const u of G.units) u.dead = true;
  for (const p of G.players) if (p.id > 1) p.alive = false;
  for (let k = 0; k < terrainMap.length; k++) terrainMap[k] = Terrain.Plain;
  for (let y = 0; y < end; y++) terrainMap[y * MAP_W + RIVER] = Terrain.Water;
  G.players[0].hq.x = 20.5;
  G.players[0].hq.y = 40.5;
  G.players[1].hq.x = 90.5;
  G.players[1].hq.y = 40.5;
  terrainChanged();
  for (const [x, y] of posts) addPost('depot', 0, x, y);
  recomputeNetwork();
  return game;
}

const squad = (owner: number, x: number, y: number) => {
  const u = addUnit('militia', owner, x, y);
  u.n = 5;
  u.hp = u.maxhp = u.mhp * 5;
  u.supplied = true;
  return u;
};

/** (x, y) is no ground troops stand on: the water (or its rim) with no bridge over it */
const bareWater = (x: number, y: number) => !walkable(x, y);

describe('attacks across a river (melee over water)', () => {
  it('two lines on opposite banks with no bridge never trade blows nor press into the water', () => {
    const game = river();
    const west = [36.5, 38, 39.5, 41, 42.5].map(y => squad(0, 53.6, y));
    const east = [37, 38.5, 40, 41.5, 43].map(y => squad(1, 57.4, y));
    const all = [...west, ...east];
    const start = all.map(u => [u.x, u.y]);
    // bots and players order each one at the foe straight across
    west.forEach((u, i) => orderAttack([u], east[i]));
    east.forEach((u, i) => orderAttack([u], west[i]));
    // no way within a sensible detour: the orders are not taken
    for (const u of all) expect(u.ftgt).toBe(0);
    let closest = Infinity;
    for (let i = 0; i < 300; i++) {
      for (const u of all) u.supplied = true;
      game.step();
      for (const u of all) {
        expect(u.dead).toBeFalsy();
        for (const s of u.sol!) {
          expect(bareWater(s.x, s.y)).toBe(false);
          // how near the water's edge (x 55 .. 56) any soldier came
          closest = Math.min(
            closest,
            s.x < RIVER ? RIVER - s.x : s.x - (RIVER + 1),
          );
          expect(s.sw).toBe(-1);
        }
      }
    }
    // nobody lost a hair, nobody walked up to the bank
    for (const u of all) expect(u.hp).toBeCloseTo(u.maxhp, 6);
    all.forEach((u, i) => {
      expect(Math.abs(u.x - start[i][0])).toBeLessThan(0.3);
      expect(u.tgt).toBe(0);
    });
    expect(closest).toBeGreaterThan(0.5);
  });

  it('with a bridge a little upstream the attacker crosses on it and fights on the far bank', () => {
    // seat 0's posts on both banks at y 33: their road bridges the river there
    const game = river([
      [52, 33],
      [58, 33],
    ]);
    // the river under the road between them is planks now
    expect(onStrip(RIVER + 0.5, 33.5)).toBe(true);
    const a = squad(0, 53.6, 40);
    const foe = squad(1, 57.4, 40);
    orderAttack([a], foe);
    expect(a.ftgt).toBe(foe.id);
    let onBridge = false;
    for (let i = 0; i < 600 && !foe.dead; i++) {
      a.supplied = foe.supplied = true;
      game.step();
      if (overWater(a.x, a.y)) onBridge = true;
      for (const u of [a, foe])
        if (!u.dead)
          for (const s of u.sol!) {
            expect(bareWater(s.x, s.y)).toBe(false);
          }
    }
    expect(onBridge).toBe(true);
    // it reached the foe and fought it on the east bank
    expect(foe.dead || foe.hp < foe.maxhp - 1).toBe(true);
    expect(a.x).toBeGreaterThan(RIVER + 1);
  });

  it('a melee unit has a way to a foe across the water only by a bridge within a sensible detour', () => {
    const game = river([
      [52, 33],
      [58, 33],
    ]);
    void game;
    // right by the bridge at y 33 (a walk of about 8 for a gap of 4): picked by itself and ordered at
    const a = squad(0, 53.6, 35);
    const near = squad(1, 57.4, 35);
    expect(wayTo(a, near, false)).toBe(true);
    expect(wayTo(a, near, true)).toBe(true);
    // 15 tiles down the river from it (a walk of about 34): not picked by itself, but worth an order
    const b = squad(0, 53.6, 48);
    const mid = squad(1, 57.4, 48);
    expect(wayTo(b, mid, false)).toBe(false);
    expect(wayTo(b, mid, true)).toBe(true);
    // 30 tiles down (a walk of about 64 for a gap of 4): no sensible way at all
    const c = squad(0, 53.6, 63);
    const far = squad(1, 57.4, 63);
    expect(wayTo(c, far, false)).toBe(false);
    expect(wayTo(c, far, true)).toBe(false);
    // the same bank: always
    expect(wayTo(a, b, false)).toBe(true);
  });

  it('a river that ends close by is walked round', () => {
    // the river stops at row 44: a foe across it at row 40 is reached round its end
    const game = river([], 44);
    const a = squad(0, 53.6, 40);
    const foe = squad(1, 57.4, 40);
    orderAttack([a], foe);
    expect(a.ftgt).toBe(foe.id);
    let lowest = 0;
    for (let i = 0; i < 400 && !foe.dead; i++) {
      a.supplied = foe.supplied = true;
      game.step();
      lowest = Math.max(lowest, a.y);
      for (const u of [a, foe])
        if (!u.dead)
          for (const s of u.sol!) expect(bareWater(s.x, s.y)).toBe(false);
    }
    expect(lowest).toBeGreaterThan(44);
    expect(foe.dead || foe.hp < foe.maxhp - 1).toBe(true);
  });

  it('with no bridge at all there is no way, ordered or not', () => {
    river();
    const a = squad(0, 53.6, 40);
    const foe = squad(1, 57.4, 40);
    expect(wayTo(a, foe, false)).toBe(false);
    expect(wayTo(a, foe, true)).toBe(false);
  });
});

void ({} as Unit);
