import { describe, expect, it } from 'vitest';
import { MapKind } from '@kingmap-rts/kingsmap-types';
import { createGame } from '../src/index';
import { MAP_H, MAP_W, Terrain } from '../src/sim/config/map';
import {
  bridgeMap,
  roadDist,
  roadMap,
  roadSum,
  terrainMap,
} from '../src/sim/state';
import { findPath } from '../src/sim/systems/pathfinding';
import { openDiagonals } from '../src/sim/world/map-gen';
import { walkable } from '../src/sim/world/terrain';

/**
 * KAN-136: an army sent across a narrow neck of land between two waters walked all the way round
 * them. Synthetic maps: open plain cut by a band of water across the whole map (rows 38..41), with a
 * neck of land through it.
 */

/** the match's maps as open plain: no water, no roads, no bridges */
function blank() {
  createGame({ seed: 1, headless: true, humans: { 0: 'a' } });
  terrainMap.fill(Terrain.Plain);
  bridgeMap.fill(0);
  roadMap.fill(0);
  roadSum.fill(0);
  roadDist.fill(1e6);
}
const water = (x: number, y: number) => {
  terrainMap[y * MAP_W + x] = Terrain.Water;
};
const tile = (x: number, y: number) => terrainMap[y * MAP_W + x];

/** the band of water, open only at x 60 .. 60 + width - 1 */
function neck(width: number) {
  blank();
  for (let y = 38; y <= 41; y++)
    for (let x = 0; x < MAP_W; x++) if (x < 60 || x >= 60 + width) water(x, y);
}

/** the same wall, crossed only by land that meets across a tile's corner */
function cornerNeck() {
  blank();
  for (let y = 38; y <= 41; y++) for (let x = 0; x < MAP_W; x++) water(x, y);
  // land steps down the wall diagonally: (60,38) (61,39) (62,40) (63,41), each meeting the next only
  // at a corner, water on the other two tiles of every corner
  for (let k = 0; k < 4; k++)
    terrainMap[(38 + k) * MAP_W + 60 + k] = Terrain.Plain;
}

describe('a neck of land between two waters (KAN-136)', () => {
  it('a path crosses a 2-tile neck instead of walking round the water', () => {
    neck(2);
    const p = findPath(60, 30, 61, 50)!;
    expect(p).not.toBeNull();
    expect(p[p.length - 1]).toEqual([61, 50]);
    // straight through: 20 steps (the far side's end), nowhere near the way round the map's edge
    expect(p.length).toBeLessThanOrEqual(21);
    expect(p.some(([x, y]) => y === 40 && (x === 60 || x === 61))).toBe(true);
  });

  it('a 1-tile neck is crossed too', () => {
    neck(1);
    const p = findPath(55, 30, 66, 50)!;
    expect(p[p.length - 1]).toEqual([66, 50]);
    expect(p.length).toBeLessThan(30);
  });

  it('land meeting only across corners is not crossed: A* never cuts a corner of water', () => {
    // documented behaviour: a diagonal step needs both tiles beside it walkable (a unit is not a
    // point, it would wade through the water at the corner), so such a neck is closed to troops
    cornerNeck();
    const p = findPath(60, 30, 63, 50);
    // the wall spans the whole map: no way across at all, the path ends on the near shore
    expect(p).not.toBeNull();
    const [ex, ey] = p![p!.length - 1];
    expect(ey).toBeLessThan(40);
    expect(walkable(ex, ey)).toBe(true);
  });

  it('the map generator opens such corners, so the neck it draws is one troops can pass', () => {
    cornerNeck();
    const opened = openDiagonals();
    expect(opened).toBe(3);
    // every corner of the neck now has a second land tile beside it
    for (let k = 0; k < 3; k++) {
      const x = 60 + k;
      const y = 38 + k;
      expect(
        tile(x + 1, y) === Terrain.Plain || tile(x, y + 1) === Terrain.Plain,
      ).toBe(true);
    }
    // the wall's top and bottom rows are reached through the neck now
    const p = findPath(60, 30, 63, 50)!;
    expect(p[p.length - 1]).toEqual([63, 50]);
    expect(p.length).toBeLessThanOrEqual(22);
  });

  it('seed 7: the army north of the lake crosses the neck south instead of walking round it', () => {
    // the generated map of the sandbox's isthmus scene: the land north of a lake met the land south
    // of it only across the corner (7,62)-(8,63); the way round the lake took 66 steps
    createGame({ seed: 7, headless: true, humans: { 0: 'a' } });
    expect(walkable(7, 62) && walkable(8, 63)).toBe(true);
    expect(walkable(8, 62) || walkable(7, 63)).toBe(true);
    const p = findPath(5, 56, 9, 68)!;
    expect(p[p.length - 1]).toEqual([9, 68]);
    expect(p.length).toBeLessThanOrEqual(16);
  });

  it('mountains meeting across a corner stay closed (a wall of peaks is drawn as one)', () => {
    blank();
    terrainMap[10 * MAP_W + 11] = Terrain.Mountain;
    terrainMap[11 * MAP_W + 10] = Terrain.Mountain;
    expect(openDiagonals()).toBe(0);
    expect(tile(11, 10)).toBe(Terrain.Mountain);
    expect(tile(10, 11)).toBe(Terrain.Mountain);
  });

  it('no generated map keeps land joined only across a corner of water', () => {
    const kinds = Object.values(MapKind);
    for (const map of kinds)
      for (let seed = 1; seed <= 12; seed++) {
        createGame({ seed, headless: true, humans: { 0: 'a' }, map });
        const bad: string[] = [];
        const isW = (x: number, y: number) =>
          terrainMap[y * MAP_W + x] === Terrain.Water;
        const dry = (x: number, y: number) =>
          terrainMap[y * MAP_W + x] === Terrain.Plain ||
          terrainMap[y * MAP_W + x] === Terrain.Forest;
        for (let y = 0; y < MAP_H - 1; y++)
          for (let x = 0; x < MAP_W - 1; x++) {
            const a = dry(x, y);
            const b = dry(x + 1, y);
            const c = dry(x, y + 1);
            const d = dry(x + 1, y + 1);
            if (a && d && !b && !c && (isW(x + 1, y) || isW(x, y + 1)))
              bad.push(`${x},${y}`);
            if (b && c && !a && !d && (isW(x, y) || isW(x + 1, y + 1)))
              bad.push(`${x},${y}`);
          }
        expect(bad, `${map} seed ${seed}`).toEqual([]);
      }
  });
});
