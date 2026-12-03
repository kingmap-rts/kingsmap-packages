import { describe, expect, it } from 'vitest';
import { MapKind } from '@kingmap-rts/kingsmap-types';
import { createGame } from '../src/index';
import { MAP_H, MAP_W, Terrain } from '../src/sim/config/map';
import { terrainMap } from '../src/sim/state';
import type { Tile } from '../src/sim/world/types';
import { blankMap } from './support/blank';
import { findPath } from '../src/sim/systems/pathfinding';
import { openDiagonals } from '../src/sim/world/map-gen';
import { terrainChanged, walkable } from '../src/sim/world/terrain';
import { sampleField } from '../src/sim/world/field';
import { navOf } from '../src/sim/world/navmesh';

/**
 * KAN-136: an army sent across a narrow neck of land between two waters walked all the way round
 * them. Synthetic maps: open plain cut by a band of water across the whole map (rows 38..41), with a
 * neck of land through it.
 */

/** the match's maps as open plain: no water, no roads, no bridges */
function blank() {
  blankMap(createGame({ seed: 1, headless: true, humans: { 0: 'a' } }));
}
/** how long a path from (sx, sy) is, tiles */
function length(sx: number, sy: number, p: Tile[]) {
  let l = 0;
  let [x, y] = [sx, sy];
  for (const [nx, ny] of p) {
    l += Math.hypot(nx - x, ny - y);
    [x, y] = [nx, ny];
  }
  return l;
}
/** where a path from (sx, sy) crosses the row y = c (the x of the first crossing), or null */
function crossesAt(sx: number, sy: number, p: Tile[], c: number) {
  let [x, y] = [sx, sy];
  for (const [nx, ny] of p) {
    if ((y - c) * (ny - c) <= 0 && ny !== y)
      return x + ((nx - x) * (c - y)) / (ny - y);
    [x, y] = [nx, ny];
  }
  return null;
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
  terrainChanged();
}

/** the same wall, crossed only by land that meets across a tile's corner */
function cornerNeck() {
  blank();
  for (let y = 38; y <= 41; y++) for (let x = 0; x < MAP_W; x++) water(x, y);
  // land steps down the wall diagonally: (60,38) (61,39) (62,40) (63,41), each meeting the next only
  // at a corner, water on the other two tiles of every corner
  for (let k = 0; k < 4; k++)
    terrainMap[(38 + k) * MAP_W + 60 + k] = Terrain.Plain;
  terrainChanged();
}

describe('a neck of land between two waters (KAN-136)', () => {
  it('a path crosses a 2-tile neck instead of walking round the water', () => {
    neck(2);
    const p = findPath(60.5, 30.5, 61.5, 50.5)!;
    expect(p).not.toBeNull();
    expect(p[p.length - 1]).toEqual([61.5, 50.5]);
    // straight through, nowhere near the way round the map's edge
    expect(length(60.5, 30.5, p)).toBeLessThanOrEqual(21);
    const x = crossesAt(60.5, 30.5, p, 40)!;
    expect(x).toBeGreaterThan(60);
    expect(x).toBeLessThan(62);
  });

  it('a 1-tile neck is crossed too', () => {
    neck(1);
    const p = findPath(55.5, 30.5, 66.5, 50.5)!;
    expect(p[p.length - 1]).toEqual([66.5, 50.5]);
    expect(length(55.5, 30.5, p)).toBeLessThan(30);
  });

  it('land meeting only across corners is not crossed: the water at each corner is open', () => {
    // the painted water keeps a corner where two water tiles meet wet (field.ts: keepWater), so the
    // land there does not join, and troops (who keep off the water's edge) cannot squeeze through
    cornerNeck();
    const p = findPath(60.5, 30.5, 63.5, 50.5);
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
    terrainChanged();
    // every corner of the neck now has a second land tile beside it
    for (let k = 0; k < 3; k++) {
      const x = 60 + k;
      const y = 38 + k;
      expect(
        tile(x + 1, y) === Terrain.Plain || tile(x, y + 1) === Terrain.Plain,
      ).toBe(true);
    }
    // the wall's top and bottom rows are reached through the neck now
    const p = findPath(60.5, 30.5, 63.5, 50.5)!;
    expect(p[p.length - 1]).toEqual([63.5, 50.5]);
    expect(length(60.5, 30.5, p)).toBeLessThanOrEqual(22);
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
    // (since KAN-169 the tile codes are read off the smooth coast at each tile's middle, and since
    // KAN-211 the generator's last pass widens necks no body could pass: two land tiles may meet at
    // a corner in the codes where the coast itself has land a body stands on there, a way across,
    // or water, the land drawn apart and the mesh apart. Either is what the map shows)
    const kinds = Object.values(MapKind);
    for (const map of kinds)
      for (let seed = 1; seed <= 12; seed++) {
        const g = createGame({ seed, headless: true, humans: { 0: 'a' }, map });
        const water = navOf(g.map.terrain).water;
        const shown = (x: number, y: number) =>
          sampleField(water, x + 1, y + 1) >= 0.5 || g.canStand(x + 1, y + 1);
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
            if (shown(x, y)) continue;
            if (a && d && !b && !c && (isW(x + 1, y) || isW(x, y + 1)))
              bad.push(`${x},${y}`);
            if (b && c && !a && !d && (isW(x, y) || isW(x + 1, y + 1)))
              bad.push(`${x},${y}`);
          }
        expect(bad, `${map} seed ${seed}`).toEqual([]);
      }
  });
});
