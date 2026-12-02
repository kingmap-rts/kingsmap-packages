// The terrain field (KAN-169): the coast keeps every tile of land and of water the map has (a lone
// tile or a thin spit, a channel one tile wide), and its lines bound the right areas.
import { MapKind, Terrain } from '@kingmap-rts/kingsmap-types';
import { describe, expect, it } from 'vitest';
import { createGame } from '../src/game';
import { MAP_H, MAP_W } from '../src/sim/config/map';
import {
  closedField,
  FIELD_ONE,
  keepLand,
  keepWater,
  sampleField,
  softenField,
  tileField,
  waterField,
  type Field,
} from '../src/sim/world/field';
import { contourLines, landPieces, regions } from '../src/sim/util/contour';

/** water everywhere but the given tiles */
const sea = (land: [number, number][]) => {
  const set = new Set(land.map(([x, y]) => y * MAP_W + x));
  return (x: number, y: number) => !set.has(y * MAP_W + x);
};
/** land everywhere but the given tiles */
const lake = (water: [number, number][]) => {
  const set = new Set(water.map(([x, y]) => y * MAP_W + x));
  return (x: number, y: number) => set.has(y * MAP_W + x);
};
const coast = (isWater: (x: number, y: number) => boolean) =>
  softenField(
    tileField((x, y) => (isWater(x, y) ? 1 : 0), 0.55),
    0.55,
  );
const shore = (w: (x: number, y: number) => boolean) =>
  keepWater(
    keepLand(coast(w), (x, y) => !w(x, y)),
    w,
  );
/** the field in the middle of a tile */
const mid = (f: Field, x: number, y: number) =>
  sampleField(f, x + 0.5, y + 0.5);

const cx = MAP_W >> 1;
const cy = MAP_H >> 1;

describe('keepLand', () => {
  it('the blur alone covers a lone tile of land', () => {
    expect(mid(coast(sea([[cx, cy]])), cx, cy)).toBeGreaterThan(0.5);
  });

  it('keeps a lone tile of land dry out to its edges', () => {
    const w = sea([[cx, cy]]);
    const f = keepLand(coast(w), (x, y) => !w(x, y));
    for (const [a, b] of [
      [0.5, 0.5],
      [0.1, 0.5],
      [0.9, 0.5],
      [0.5, 0.1],
      [0.5, 0.9],
      [0.3, 0.3],
      [0.7, 0.7],
    ])
      expect(sampleField(f, cx + a, cy + b)).toBeLessThan(0.5);
  });

  it('keeps a one-tile-wide spit whole, joints too', () => {
    const w = sea([0, 1, 2, 3].map(i => [cx + i, cy]));
    const f = keepLand(coast(w), (x, y) => !w(x, y));
    for (let x = cx + 0.25; x <= cx + 3.75; x += 0.05)
      expect(sampleField(f, x, cy + 0.5)).toBeLessThan(0.5);
  });

  it('leaves a wide coast and a lake as the blur drew them', () => {
    for (const w of [
      (x: number) => x < cx,
      (x: number, y: number) => x >= cx && x < cx + 8 && y >= cy && y < cy + 6,
    ] as ((x: number, y: number) => boolean)[]) {
      const before = coast(w);
      expect(keepLand(coast(w), (x, y) => !w(x, y))).toEqual(before);
    }
  });
});

describe('keepWater', () => {
  it('keeps a channel one tile wide wet all along, joints too', () => {
    const f = shore(lake([0, 1, 2, 3, 4].map(i => [cx + i, cy])));
    for (let x = cx + 0.25; x <= cx + 4.75; x += 0.05)
      expect(sampleField(f, x, cy + 0.5)).toBeGreaterThan(0.5);
  });

  it('keeps a lone tile of water wet', () => {
    expect(mid(shore(lake([[cx, cy]])), cx, cy)).toBeGreaterThan(0.5);
  });

  it('keeps a corner where two tiles of water meet wet', () => {
    const f = shore(
      lake([
        [cx, cy],
        [cx + 1, cy + 1],
      ]),
    );
    expect(sampleField(f, cx + 1, cy + 1)).toBeGreaterThan(0.5);
  });

  it('leaves a straight coast as before', () => {
    const w = (x: number, _y: number) => x < cx;
    expect(shore(w)).toEqual(keepLand(coast(w), (x, y) => !w(x, y)));
  });
});

describe('waterField', () => {
  it('is integer and in range', () => {
    const { map } = createGame({ seed: 3, humans: { 0: 'A' } });
    const f = waterField(map.terrain);
    for (const v of f) {
      expect(Number.isInteger(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(FIELD_ONE);
    }
  });

  it.each(Object.values(MapKind))(
    'on %s maps every tile of water has its middle in the water, every tile of land on the land',
    kind => {
      for (const seed of [1, 7, 42]) {
        const { map } = createGame({ seed, map: kind, humans: { 0: 'A' } });
        const f = waterField(map.terrain);
        for (let y = 0; y < MAP_H; y++)
          for (let x = 0; x < MAP_W; x++)
            if (map.terrain[y * MAP_W + x] === Terrain.Water)
              expect(mid(f, x, y), `${seed} ${x},${y}`).toBeGreaterThan(0.5);
            else expect(mid(f, x, y), `${seed} ${x},${y}`).toBeLessThan(0.5);
      }
    },
  );

  it('is the same on every build of it', () => {
    const { map } = createGame({ seed: 11, humans: { 0: 'A' } });
    expect(waterField(map.terrain)).toEqual(waterField(map.terrain));
  });
});

describe('contours', () => {
  it('a pond on an island is a hole of the island, not of the map', () => {
    const w = (x: number, y: number) => {
      const d = (x - 40) * (x - 40) + (y - 40) * (y - 40);
      return (d <= 144 && d > 36) || d <= 4;
    };
    const waters = regions(
      contourLines(closedField(shore(w)), 0).filter(l => l.length >= 6),
    );
    expect(waters.length).toBe(2);
    const pieces = landPieces(waters, MAP_W, MAP_H);
    expect(pieces.map(p => p.holes.length)).toEqual([1, 1]);
  });

  it('every line of a closed field is a loop', () => {
    const { map } = createGame({ seed: 5, map: MapKind.Archipelago });
    for (const l of contourLines(closedField(waterField(map.terrain)), 0)) {
      expect(Math.abs(l[0] - l[l.length - 2])).toBeLessThan(1e-9);
      expect(Math.abs(l[1] - l[l.length - 1])).toBeLessThan(1e-9);
    }
  });
});
