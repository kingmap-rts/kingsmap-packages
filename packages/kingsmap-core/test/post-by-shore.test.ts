// KAN-216: a trading post stands right by a shore or a mountain range, only not on them. The
// check was the whole footprint clear of the water and the peaks (FOOTPRINT.depot, 0.7 tile), which
// shut out a wide band of good land along every coast; now the post's centre keeps POST_CLEAR,
// and stands on a tile coded dry land (KAN-213).
import { describe, expect, it } from 'vitest';
import { MapKind } from '@kingmap-rts/kingsmap-types';
import { createGame } from '../src/index';
import { buildCheck } from '../src/sim/commands/build';
import { FOOTPRINT, POST_CLEAR } from '../src/sim/config/buildings';
import { MAP_H, MAP_W } from '../src/sim/config/map';
import { G } from '../src/sim/state';
import { clearAt, dry } from '../src/sim/world/terrain';

describe('a post by the water and the mountains', () => {
  createGame({
    seed: 3,
    diff: 1,
    humans: {},
    headless: true,
    map: MapKind.Archipelago,
  });
  const p = G.players[0];
  p.res.wood = p.res.steel = p.res.food = 1e6;
  p.pop = 100;
  const why = (x: number, y: number) =>
    buildCheck(p, 'depot', x, y)?.key ?? null;

  it('is refused where its centre is on or right at the edge', () => {
    let seen = 0;
    for (let y = 1; y < MAP_H - 1; y += 0.37)
      for (let x = 1; x < MAP_W - 1; x += 0.37) {
        if (clearAt(x, y) >= POST_CLEAR) continue;
        expect(why(x, y)).toBe('error.notBuildable');
        seen++;
      }
    expect(seen).toBeGreaterThan(1000);
  });

  it('is not refused for the terrain in the band the whole footprint used to shut out', () => {
    let seen = 0;
    for (let y = 1; y < MAP_H - 1; y += 0.37)
      for (let x = 1; x < MAP_W - 1; x += 0.37) {
        const c = clearAt(x, y);
        if (c < POST_CLEAR || c >= FOOTPRINT.depot) continue;
        // (on a tile coded water the smooth coast runs past: refused, see below)
        if (!dry(Math.floor(x), Math.floor(y))) continue;
        expect(why(x, y)).not.toBe('error.notBuildable');
        seen++;
      }
    expect(seen).toBeGreaterThan(200);
  });

  it('is refused where its centre is clear of the smooth coast but on a tile coded water (KAN-213)', () => {
    let seen = 0;
    for (let y = 1; y < MAP_H - 1; y += 0.37)
      for (let x = 1; x < MAP_W - 1; x += 0.37) {
        if (clearAt(x, y) < POST_CLEAR || dry(Math.floor(x), Math.floor(y)))
          continue;
        expect(why(x, y)).toBe('error.notBuildable');
        seen++;
      }
    expect(seen).toBeGreaterThan(0);
  });
});
