import { describe, expect, it } from 'vitest';
import { createGame } from '../src/index';
import { MAP_H, MAP_W, Terrain } from '../src/sim/config/map';
import { terrainMap } from '../src/sim/state';
import { orderMove } from '../src/sim/systems/movement';
import {
  findPath,
  guideField,
  searchStats,
} from '../src/sim/systems/pathfinding';
import { addUnit } from '../src/sim/world/entities';
import type { Tile, Unit } from '../src/sim/world/types';
import { terrainChanged, walkable } from '../src/sim/world/terrain';

/** how long a path walked from (sx, sy) is, tiles (points pulled taut, KAN-169) */
function length(sx: number, sy: number, p: Tile[]) {
  let l = 0;
  let [x, y] = [sx, sy];
  for (const [nx, ny] of p) {
    l += Math.hypot(nx - x, ny - y);
    [x, y] = [nx, ny];
  }
  return l;
}

/** the match's maps as open plain: no water, no roads, no bridges */
function blank() {
  const game = createGame({ seed: 1, headless: true, humans: { 0: 'a' } });
  game.world.units = [];
  game.world.links = [];
  terrainMap.fill(Terrain.Plain);
  terrainChanged();
  return game;
}

/** starts (up to 12, a few tiles round one place) and a goal the way to which goes far round */
function roundAbout(): { starts: Tile[]; goal: Tile } {
  for (const seed of [7, 8, 9, 10, 11, 12, 13, 14]) {
    createGame({ seed, headless: true, humans: { 0: 'a' } });
    for (let gy = 6; gy < 76; gy += 7)
      for (let gx = 6; gx < 116; gx += 7) {
        if (!walkable(gx + 0.5, gy + 0.5)) continue;
        for (let sy = 6; sy < 76; sy += 9)
          for (let sx = 6; sx < 116; sx += 9) {
            const d = Math.hypot(sx - gx, sy - gy);
            if (d < 25 || d > 45 || !walkable(sx + 0.5, sy + 0.5)) continue;
            const p = findPath(sx + 0.5, sy + 0.5, gx + 0.5, gy + 0.5);
            const end = p && p[p.length - 1];
            if (!end || end[0] !== gx + 0.5 || end[1] !== gy + 0.5) continue;
            if (length(sx + 0.5, sy + 0.5, p) < d * 1.5) continue;
            const starts: Tile[] = [];
            for (let y = sy - 2; y <= sy + 2 && starts.length < 12; y++)
              for (let x = sx - 2; x <= sx + 2 && starts.length < 12; x++)
                if (walkable(x + 0.5, y + 0.5)) starts.push([x + 0.5, y + 0.5]);
            return { starts, goal: [gx + 0.5, gy + 0.5] };
          }
      }
  }
  throw new Error('no march round an obstacle on these maps');
}

describe('path finding (KAN-136)', () => {
  it("a group's field guides A* to a path that costs what the plain one does, searching less", () => {
    // a march round an obstacle: a goal whose way from a place 25-45 tiles off is at least half as
    // long again as the straight line (round a lake or a range), found on a generated map
    const { starts, goal } = roundAbout();
    const field = guideField(goal[0], goal[1], starts, 12, 20);
    let plain = 0;
    let guided = 0;
    let lenPlain = 0;
    let lenGuided = 0;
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
        lenPlain += length(sx, sy, a);
        lenGuided += length(sx, sy, b);
      }
    expect(plain).toBeGreaterThan(0);
    // about as short ways, all told: the field is a guide, measured through the middles of the
    // mesh's portals, and round a winding shore it may send one start along another way round
    expect(lenGuided).toBeLessThan(lenPlain * 1.1);
    console.log(`round the lake: ${plain} nodes plain, ${guided} guided`);
    expect(guided).toBeLessThan(plain);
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
    terrainChanged();
    orderMove(us, 59.5, 40.5, 'move');
    for (const u of us) {
      expect(u.dest![0], `unit ${u.id} sent to ${u.dest}`).toBeLessThan(60);
      // nobody walks down to the ford and back up the far bank
      expect(length(u.x, u.y, u.path!)).toBeLessThan(40);
    }
  });

  it('a unit walks a slanting way straight', () => {
    const game = blank();
    const u = addUnit('inf', 0, 20.5, 20.5);
    u.supplied = true;
    orderMove([u], 32.5, 26.5, 'move');
    let walked = 0;
    for (let i = 0; i < 400 && u.path && u.path.length; i++) {
      const [x, y] = [u.x, u.y];
      u.hp = u.maxhp;
      game.step();
      walked += Math.hypot(u.x - x, u.y - y);
    }
    const straight = Math.hypot(12, 6);
    expect(walked).toBeLessThan(straight * 1.03);
    expect(Math.hypot(u.x - 32.5, u.y - 26.5)).toBeLessThan(0.3);
  });

  it('cutting bends never takes a unit onto water: round the corner of a lake', () => {
    const game = blank();
    // a square lake; the way from its north-west to its south-east goes round its corner
    for (let y = 30; y < 45; y++)
      for (let x = 50; x < 65; x++) terrainMap[y * MAP_W + x] = Terrain.Water;
    terrainChanged();
    const us = [addUnit('inf', 0, 45.5, 28.5), addUnit('inf', 0, 44.5, 27.5)];
    orderMove(us, 70.5, 50.5, 'move');
    for (let i = 0; i < 900 && us.some(u => u.path && u.path.length); i++) {
      for (const u of us) u.hp = u.maxhp;
      game.step();
      for (const u of us)
        expect(walkable(u.x, u.y), `${u.x},${u.y}`).toBe(true);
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
    orderMove(soldiers, 40.5, 22.5, 'move');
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
    orderMove(squads, 40.5, 42.5, 'move');
    const [q0] = gap(squads);
    expect(q0).toBeGreaterThan(1.35);
  });
});
