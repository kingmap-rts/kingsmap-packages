import { describe, expect, it } from 'vitest';
import { createGame } from '../src/index';
import { MAP_W, Terrain } from '../src/sim/config/map';
import {
  bridgeMap,
  matchState,
  roadDist,
  roadMap,
  roadSum,
  terrainMap,
} from '../src/sim/state';
import { followPath, lookStats, orderMove } from '../src/sim/systems/movement';
import { addUnit } from '../src/sim/world/entities';
import type { Unit } from '../src/sim/world/types';

/**
 * KAN-136: a march's look-ahead keeps its answer while the unit stands on one tile with the same
 * path and the map's bridges and roads unchanged, and asks again when any of them changes.
 */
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

/** a unit sent on a long slanting march over open ground */
function marcher() {
  const u = addUnit('inf', 0, 20.5, 20.5);
  u.supplied = true;
  orderMove([u], 50, 32, 'move');
  return u;
}

/** looks that had to be worked out (not kept) over one followPath step of 0.01 s */
function asks(u: Unit) {
  const before = lookStats.looks;
  followPath(u, 1, 0.01);
  return lookStats.looks - before;
}

describe('march look-ahead cache (KAN-136)', () => {
  it('keeps its answer while the unit walks within one tile', () => {
    blank();
    const u = marcher();
    expect(asks(u)).toBe(1);
    // a hundredth of a tile a step: still on the same tile
    for (let i = 0; i < 5; i++) expect(asks(u)).toBe(0);
  });

  it('asks again on a new order (a new path)', () => {
    blank();
    const u = marcher();
    asks(u);
    orderMove([u], 50, 10, 'move');
    expect(asks(u)).toBe(1);
  });

  it('asks again when the path changes (a tile passed, the path cut short)', () => {
    blank();
    const u = marcher();
    asks(u);
    u.path!.pop();
    expect(asks(u)).toBe(1);
    u.path!.splice(0, 1);
    expect(asks(u)).toBe(1);
  });

  it('asks again on another tile', () => {
    blank();
    const u = marcher();
    asks(u);
    u.x += 1;
    expect(asks(u)).toBe(1);
  });

  it('asks again when a bridge or a road changes (the map revision)', () => {
    blank();
    const u = marcher();
    asks(u);
    matchState.mapRev++;
    expect(asks(u)).toBe(1);
  });

  it('a bridge built or fallen and a road laid or cut move the map revision', async () => {
    // the river and posts of the bridge tests: seat 0's posts on both banks get a road over it
    const { recomputeNetwork } = await import('../src/sim/systems/network');
    const { addBuilding } = await import('../src/sim/world/entities');
    const game = blank();
    for (let y = 10; y < 70; y++)
      for (let x = 30; x <= 32; x++) terrainMap[y * MAP_W + x] = Terrain.Water;
    const hq = game.world.players[0].hq;
    hq.x = 20;
    hq.y = 40;
    const rev = matchState.mapRev;
    addBuilding('depot', 0, 26, 40);
    addBuilding('depot', 0, 35, 40);
    recomputeNetwork();
    for (let i = 0; i < 30; i++) game.step();
    expect(bridgeMap.some(v => v === 1)).toBe(true);
    expect(matchState.mapRev).toBeGreaterThan(rev);
  });

  it('a blocked straight way sends the unit along its tiles until it stands on another one', () => {
    blank();
    const u = marcher();
    expect(asks(u)).toBe(1);
    // a wall of rock right in front of it, on the straight way but not on its path's first tile
    const [nx, ny] = u.path![0];
    for (let y = ny - 3; y <= ny + 3; y++)
      for (let x = nx + 1; x <= nx + 3; x++)
        if (!u.path!.slice(0, 2).some(([a, b]) => a === x && b === y))
          terrainMap[y * MAP_W + x] = Terrain.Mountain;
    matchState.mapRev++;
    // whatever it finds now, it never stands on the rock
    for (let i = 0; i < 300 && u.path && u.path.length; i++) {
      followPath(u, 1, 0.1);
      expect(terrainMap[(u.y | 0) * MAP_W + (u.x | 0)]).not.toBe(
        Terrain.Mountain,
      );
    }
  });

  it('a stale straight way blocked by rock: the unit stays off it and finds a new path', () => {
    blank();
    const u = addUnit('inf', 0, 20.95, 20.5);
    u.supplied = true;
    orderMove([u], 40, 20, 'move');
    expect(asks(u)).toBe(1);
    const old = u.path!;
    // rock on the next tile, put down behind the cache's back (no map revision): the kept answer
    // still points through it
    terrainMap[20 * MAP_W + 21] = Terrain.Mountain;
    for (let i = 0; i < 5; i++) {
      followPath(u, 1, 0.1);
      expect([u.x | 0, u.y | 0]).not.toEqual([21, 20]);
    }
    expect(u.path).not.toBe(old);
    expect(u.path!.some(([x, y]) => x === 21 && y === 20)).toBe(false);
  });
});
