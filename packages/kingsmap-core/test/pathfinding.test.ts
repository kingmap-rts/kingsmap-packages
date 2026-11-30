import { describe, expect, it } from 'vitest';
import { createGame } from '../src/index';
import { MAP_H, MAP_W, Terrain } from '../src/sim/config/map';
import { ROAD_PACE } from '../src/sim/config/network';
import {
  bridgeMap,
  roadDist,
  roadMap,
  roadSum,
  terrainMap,
} from '../src/sim/state';
import { orderMove } from '../src/sim/systems/movement';
import {
  findPath,
  guideField,
  searchStats,
} from '../src/sim/systems/pathfinding';
import { addUnit } from '../src/sim/world/entities';
import type { Tile, Unit } from '../src/sim/world/types';
import { walkable } from '../src/sim/world/terrain';

/** what a path costs A*: each step its length times the cost of the tile it enters */
function cost(sx: number, sy: number, p: Tile[]) {
  let c = 0;
  let [x, y] = [sx, sy];
  for (const [nx, ny] of p) {
    const k = ny * MAP_W + nx;
    const step = nx !== x && ny !== y ? 1.414 : 1;
    c +=
      step *
      (roadMap[k] === 1
        ? 1 / ROAD_PACE
        : terrainMap[k] === Terrain.Forest
          ? 1.3
          : 1);
    [x, y] = [nx, ny];
  }
  return c;
}

/** the match's maps as open plain: no water, no roads, no bridges */
function blank() {
  const game = createGame({ seed: 1, headless: true, humans: { 0: 'a' } });
  game.world.units = [];
  terrainMap.fill(Terrain.Plain);
  bridgeMap.fill(0);
  roadMap.fill(0);
  roadSum.fill(0);
  roadDist.fill(1e6);
  return game;
}

describe('path finding (KAN-136)', () => {
  it("a group's field guides A* to a path that costs what the plain one does, searching less", () => {
    createGame({ seed: 7, headless: true, humans: { 0: 'a' } });
    // from the land east of the big lake to places round its south-west end
    const starts: Tile[] = [];
    for (let y = 60; y <= 68 && starts.length < 12; y++)
      for (let x = 35; x <= 40 && starts.length < 12; x++)
        if (walkable(x, y)) starts.push([x, y]);
    const goal: Tile = [5, 71];
    const field = guideField(
      goal[0],
      goal[1],
      starts.map(([x, y]) => y * MAP_W + x),
      12,
      20,
    );
    let plain = 0;
    let guided = 0;
    for (const [sx, sy] of starts)
      for (const [ox, oy] of [
        [0, 0],
        [1, 0],
        [0, -1],
      ]) {
        const [gx, gy] = [goal[0] + ox, goal[1] + oy];
        if (!walkable(gx, gy)) continue;
        searchStats.expanded = 0;
        const a = findPath(sx, sy, gx, gy)!;
        plain += searchStats.expanded;
        searchStats.expanded = 0;
        const b = findPath(sx, sy, gx, gy, field)!;
        guided += searchStats.expanded;
        expect(b[b.length - 1]).toEqual([gx, gy]);
        // the same cost (up to the tie-break's share of a thousandth)
        expect(Math.abs(cost(sx, sy, a) - cost(sx, sy, b))).toBeLessThan(0.01);
      }
    expect(plain).toBeGreaterThan(0);
    expect(guided).toBeLessThan(plain / 3);
  });

  it('a group sent to the bank of a river takes its places on that bank, not across the water', () => {
    blank();
    // a river one tile wide down the map at x = 60, crossed only by a ford at its southern end
    for (let y = 0; y < MAP_H - 4; y++)
      terrainMap[y * MAP_W + 60] = Terrain.Water;
    // marching south down the west bank: the ranks spread across the way, east-west, over the river
    const us: Unit[] = [];
    for (let i = 0; i < 24; i++)
      us.push(addUnit('inf', 0, 54.5 + (i % 6), 12.5 + ((i / 6) | 0)));
    orderMove(us, 59, 40, 'move');
    for (const u of us) {
      expect(u.dest![0], `unit ${u.id} sent to ${u.dest}`).toBeLessThan(60);
      // nobody walks down to the ford and back up the far bank
      expect(u.path!.length).toBeLessThan(40);
    }
  });

  it('a unit walks a slanting way straight, not from tile centre to tile centre', () => {
    const game = blank();
    const u = addUnit('inf', 0, 20.5, 20.5);
    u.supplied = true;
    orderMove([u], 32, 26, 'move');
    let walked = 0;
    for (let i = 0; i < 400 && u.path && u.path.length; i++) {
      const [x, y] = [u.x, u.y];
      u.hp = u.maxhp;
      game.step();
      walked += Math.hypot(u.x - x, u.y - y);
    }
    const straight = Math.hypot(12, 6);
    // tile centre to tile centre (6 diagonal steps and 6 straight ones) would be 8% longer
    expect(walked).toBeLessThan(straight * 1.03);
    expect(Math.hypot(u.x - 32.5, u.y - 26.5)).toBeLessThan(0.3);
  });

  it('cutting bends never takes a unit onto water: round the corner of a lake', () => {
    const game = blank();
    // a square lake; the way from its north-west to its south-east goes round its corner
    for (let y = 30; y < 45; y++)
      for (let x = 50; x < 65; x++) terrainMap[y * MAP_W + x] = Terrain.Water;
    const us = [addUnit('inf', 0, 45.5, 28.5), addUnit('inf', 0, 44.5, 27.5)];
    orderMove(us, 70, 50, 'move');
    for (let i = 0; i < 900 && us.some(u => u.path && u.path.length); i++) {
      for (const u of us) u.hp = u.maxhp;
      game.step();
      for (const u of us)
        expect(walkable(u.x | 0, u.y | 0), `${u.x},${u.y}`).toBe(true);
    }
    for (const u of us) expect(u.path && u.path.length).toBeFalsy();
  });

  it('single soldiers stop in close ranks, squads keep their room (the user found soldiers too far apart)', () => {
    blank();
    const gap = (us: Unit[]) => {
      // the nearest neighbour of each place in the ranks, the smallest and the largest of them
      const d = us.map(u =>
        Math.min(
          ...us
            .filter(v => v !== u)
            .map(v => Math.hypot(v.end![0] - u.end![0], v.end![1] - u.end![1])),
        ),
      );
      return [Math.min(...d), Math.max(...d)];
    };
    const soldiers: Unit[] = [];
    for (let i = 0; i < 12; i++)
      soldiers.push(addUnit('inf', 0, 20.5 + (i % 4), 20.5 + ((i / 4) | 0)));
    orderMove(soldiers, 40, 22, 'move');
    const [s0, s1] = gap(soldiers);
    expect(s0).toBeGreaterThan(0.85);
    expect(s1).toBeLessThan(1.0);
    const squads: Unit[] = [];
    for (let i = 0; i < 6; i++) {
      const u = addUnit(
        'inf',
        0,
        20.5 + (i % 3) * 1.5,
        40.5 + ((i / 3) | 0) * 1.5,
      );
      u.n = 5;
      squads.push(u);
    }
    orderMove(squads, 40, 42, 'move');
    const [q0] = gap(squads);
    expect(q0).toBeGreaterThan(1.35);
  });
});
