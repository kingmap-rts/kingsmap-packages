/**
 * Map generation: terrain, start positions, deposits, mana fields and production sites. The map
 * kind (KAN-120) shapes the land: one continent (the original map, unchanged to the last random
 * draw), islands, two mountain walls crossing round a valley of crystals, a ring round an inland
 * sea, or a mountain wall with passes. Every kind gives each castle the same start, and keeps the realms connected by land or
 * by water narrow enough for a road's bridge.
 */
import { MapKind } from '@kingmap-rts/kingsmap-types';
import type { SiteType, Tile } from './types';
import {
  CENTRE_OVAL,
  Deposit,
  MAP_H,
  MAP_W,
  SEATS,
  TILES,
  Terrain,
} from '../config/map';
import {
  matchState,
  crystalFields,
  depositMap,
  siteAt,
  sites,
  terrainMap,
} from '../state';
import {
  detAtan2,
  detCos,
  detSin,
  dist,
  inBounds,
  tileIndex,
  vecLen,
} from '../util/geometry';
import { fbm } from '../util/noise';
import { randomInt, rand } from '../util/rng';
import { dry } from './terrain';

/** 0 in the middle of the map, 1 at the middle of an edge: an oval that follows the map's shape */
export const centreDist = (x: number, y: number) =>
  vecLen((x - MAP_W / 2) / (MAP_W / 2), (y - MAP_H / 2) / (MAP_H / 2));

/**
 * The tiles (dx, dy) from a grain tile where a mountain's drawn peak would cover its wheat: a peak
 * stands over the tile above it and spills onto the tiles beside it (and a tall one, two rows
 * down, reaches up into this row). Grain keeps clear of every mountain there.
 */
export const PEAK_REACH: readonly Tile[] = [-1, 0, 1].flatMap(dx =>
  [-1, 0, 1, 2].map((dy): Tile => [dx, dy]),
);

/** no mountain within a peak's drawn reach of (x, y) */
const clearOfPeaks = (x: number, y: number) =>
  PEAK_REACH.every(
    ([dx, dy]) =>
      !inBounds(x + dx, y + dy) ||
      terrainMap[tileIndex(x + dx, y + dy)] !== Terrain.Mountain,
  );

/** level every mountain within a peak's drawn reach of (x, y) to plain */
const levelPeaks = (x: number, y: number) => {
  for (const [dx, dy] of PEAK_REACH)
    if (
      inBounds(x + dx, y + dy) &&
      terrainMap[tileIndex(x + dx, y + dy)] === Terrain.Mountain
    )
      terrainMap[tileIndex(x + dx, y + dy)] = Terrain.Plain;
};

/** half the width of a mountain wall (ridge, cross), tiles */
export const WALL_HALF = 3;
/** cross: the open valley where the walls meet, centre oval units (its crystals are the mana) */
export const VALLEY_R = 0.24;
/** the inland sea: water inside this share of the centre oval */
export const SEA_R = 0.42;
/** the band of the inland map's mana fields (between the sea and the castles), centre oval units */
const INLAND_FIELDS: readonly [number, number] = [0.5, 0.66];
/** islands: a stepping stone every this many tiles along the ways between castles */
const STONE_STEP = 6;

/** where the big crystal fields and the mana springs lie on this kind of map */
export function inManaZone(kind: MapKind, x: number, y: number): boolean {
  const r = centreDist(x, y);
  if (kind === MapKind.Inland)
    return r >= INLAND_FIELDS[0] && r <= INLAND_FIELDS[1];
  if (kind === MapKind.Cross) return r <= VALLEY_R - 0.03;
  return r <= CENTRE_OVAL;
}

/** the ground before shaping: plain, water, mountain or forest from two noise layers */
function baseTerrain(kind: MapKind, x: number, y: number, s: number): Terrain {
  const f = fbm(x / 6 + 50, y / 6 + 50, s + 7);
  if (kind === MapKind.Archipelago) {
    // smaller, sparser land: islands rise where the noise is high
    const h = fbm(x / 7, y / 7, s);
    if (h < 0.56) return Terrain.Water;
    if (h > 0.74) return Terrain.Mountain;
    return f > 0.58 ? Terrain.Forest : Terrain.Plain;
  }
  const h = fbm(x / 10, y / 10, s);
  // the other kinds keep fewer lakes and peaks of their own: their shape is the obstacle
  const wet = kind === MapKind.Continent ? 0.37 : 0.3;
  const high = kind === MapKind.Continent ? 0.66 : 0.72;
  if (h < wet) return Terrain.Water;
  if (h > high) return Terrain.Mountain;
  if (f > 0.56) return Terrain.Forest;
  return Terrain.Plain;
}

/** a round patch of plain (an island, a clearing) */
function plainDisc(x0: number, y0: number, r: number) {
  for (let dy = -r; dy <= r; dy++)
    for (let dx = -r; dx <= r; dx++) {
      const x = x0 + dx;
      const y = y0 + dy;
      if (!inBounds(x, y) || dx * dx + dy * dy > r * r + 1) continue;
      const k = tileIndex(x, y);
      if (terrainMap[k] === Terrain.Water || terrainMap[k] === Terrain.Mountain)
        terrainMap[k] = Terrain.Plain;
    }
}

/** the shape laid over the map after the castles' ways are carved */
function shape(kind: MapKind, starts: Tile[]) {
  const cx = MAP_W >> 1;
  const cy = MAP_H >> 1;
  if (kind === MapKind.Cross) {
    // two walls of mountains, one down and one across the map, bending a little; each of the
    // four arms has a pass halfway along it, and where they meet lies an open valley
    const phase = (matchState.seed % 628) / 100;
    const valleyX = Math.round(VALLEY_R * cx);
    const valleyY = Math.round(VALLEY_R * cy);
    // halfway between the valley and the edge, on each side
    const midX = Math.round((cx - valleyX) / 2);
    const midY = Math.round((cy - valleyY) / 2);
    const passX = [midX, MAP_W - 1 - midX];
    const passY = [midY, MAP_H - 1 - midY];
    const rock = (x: number, y: number) => {
      if (!inBounds(x, y) || centreDist(x, y) < VALLEY_R) return;
      terrainMap[tileIndex(x, y)] = Terrain.Mountain;
      depositMap[tileIndex(x, y)] = 0;
    };
    for (let y = 0; y < MAP_H; y++) {
      if (passY.some(p => Math.abs(y - p) <= 1)) continue;
      const bend = Math.round(2 * detSin(y / 8 + phase));
      for (let x = cx - WALL_HALF + bend; x <= cx + WALL_HALF - 1 + bend; x++)
        rock(x, y);
    }
    for (let x = 0; x < MAP_W; x++) {
      if (passX.some(p => Math.abs(x - p) <= 1)) continue;
      const bend = Math.round(2 * detCos(x / 10 + phase));
      for (let y = cy - WALL_HALF + bend; y <= cy + WALL_HALF - 1 + bend; y++)
        rock(x, y);
    }
    // the valley: open ground, no lakes or peaks in it
    for (let y = cy - valleyY - 1; y <= cy + valleyY + 1; y++)
      for (let x = cx - valleyX - 1; x <= cx + valleyX + 1; x++) {
        if (!inBounds(x, y) || centreDist(x, y) >= VALLEY_R) continue;
        const k = tileIndex(x, y);
        if (
          terrainMap[k] === Terrain.Water ||
          terrainMap[k] === Terrain.Mountain
        )
          terrainMap[k] = Terrain.Plain;
      }
  } else if (kind === MapKind.Ridge) {
    // a wall of mountains down the middle, bending a little, with three passes (top, middle,
    // bottom); the passes are clear of mountains for a few tiles each side
    const passes = [Math.round(MAP_H * 0.2), cy, Math.round(MAP_H * 0.8)];
    for (let y = 0; y < MAP_H; y++) {
      const bend = Math.round(
        2.5 * detSin(y / 8 + (matchState.seed % 628) / 100),
      );
      const pass = passes.some(p => Math.abs(y - p) <= 1);
      for (
        let x = cx - WALL_HALF - 4 + bend;
        x <= cx + WALL_HALF + 3 + bend;
        x++
      ) {
        const k = tileIndex(x, y);
        const wall =
          x >= cx - WALL_HALF + bend && x <= cx + WALL_HALF - 1 + bend;
        if (pass) {
          if (terrainMap[k] !== Terrain.Forest) terrainMap[k] = Terrain.Plain;
        } else if (wall) {
          terrainMap[k] = Terrain.Mountain;
          depositMap[k] = 0;
        }
      }
    }
  } else if (kind === MapKind.Inland) {
    // an inland sea in the middle, its shore ragged
    for (let y = 0; y < MAP_H; y++)
      for (let x = 0; x < MAP_W; x++) {
        const r =
          centreDist(x, y) +
          (fbm(x / 5, y / 5, matchState.seed % 613) - 0.5) * 0.12;
        if (r < SEA_R) {
          terrainMap[tileIndex(x, y)] = Terrain.Water;
          depositMap[tileIndex(x, y)] = 0;
        }
      }
  }
  // every castle keeps its clearing whatever the shape did near it
  for (const [sx, sy] of starts) plainDisc(sx, sy, 4);
}

/**
 * Land that meets only across a tile corner, with water on the other two tiles of the corner
 * (KAN-136): A* never cuts a corner, so troops cannot step across it, yet the painted coast (a
 * blurred field) mostly draws it as one piece of land - an isthmus between a lake and a river that
 * the army walks round. Each such corner gets one of its water tiles turned to plain, so the land
 * there is two tiles wide where it looks joined; the water's own link across that corner was a
 * corner-only one too, so no sea or river is cut that was joined before. Of two water tiles the one
 * with fewer water tiles beside it (the thinner end) goes, the first of them on a tie. Corners of
 * mountains only stay closed (a wall of peaks is drawn as one). Repeats until no such corner is left
 * (each pass only removes water, so it ends). Returns the tiles turned to land.
 */
export function openDiagonals(): number {
  const ground = (x: number, y: number) => {
    const t = terrainMap[tileIndex(x, y)];
    return t === Terrain.Plain || t === Terrain.Forest;
  };
  const water = (x: number, y: number) =>
    terrainMap[tileIndex(x, y)] === Terrain.Water;
  const wet = (x: number, y: number) => {
    let n = 0;
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ])
      if (inBounds(x + dx, y + dy) && water(x + dx, y + dy)) n++;
    return n;
  };
  let opened = 0;
  for (let changed = true; changed;) {
    changed = false;
    for (let y = 0; y < MAP_H - 1; y++)
      for (let x = 0; x < MAP_W - 1; x++) {
        // the corner's four tiles: a b / c d
        const a = ground(x, y);
        const b = ground(x + 1, y);
        const c = ground(x, y + 1);
        const d = ground(x + 1, y + 1);
        let shut: Tile[];
        if (a && d && !b && !c)
          shut = [
            [x + 1, y],
            [x, y + 1],
          ];
        else if (b && c && !a && !d)
          shut = [
            [x, y],
            [x + 1, y + 1],
          ];
        else continue;
        const open = shut.filter(([sx, sy]) => water(sx, sy));
        if (!open.length) continue;
        let [ox, oy] = open[0];
        if (open.length > 1 && wet(open[1][0], open[1][1]) < wet(ox, oy))
          [ox, oy] = open[1];
        terrainMap[tileIndex(ox, oy)] = Terrain.Plain;
        depositMap[tileIndex(ox, oy)] = 0;
        opened++;
        changed = true;
      }
  }
  return opened;
}

export function genMap(kind: MapKind = MapKind.Continent) {
  const s = matchState.seed % 10000;
  for (let y = 0; y < MAP_H; y++)
    for (let x = 0; x < MAP_W; x++) {
      terrainMap[tileIndex(x, y)] = baseTerrain(kind, x, y, s);
      depositMap[tileIndex(x, y)] = 0;
    }
  const cx = MAP_W >> 1;
  const cy = MAP_H >> 1;
  // ridge: no castle on the middle line (the wall runs there)
  const a0 =
    kind === MapKind.Ridge ? (rand() - 0.5) * 0.1 : rand() * Math.PI * 2;
  /** cross: the castles sit inside the four quarters, 3 + 2 + 3 + 2, clear of the walls */
  const crossAt = (i: number) => {
    const q = [0, 0, 0, 1, 1, 2, 2, 2, 3, 3][i];
    const k = [0, 1, 2, 0, 1, 0, 1, 2, 0, 1][i];
    const three = q % 2 === 0;
    const f = three ? [0.24, 0.5, 0.76][k] : [0.34, 0.66][k];
    return ((q + f) * Math.PI) / 2;
  };
  const starts: Tile[] = [];
  for (let i = 0; i < SEATS; i++) {
    const jitter = (rand() - 0.5) * 0.12;
    const a =
      kind === MapKind.Cross
        ? crossAt(i) + jitter * 0.5
        : a0 + (i * Math.PI * 2) / SEATS + jitter;
    starts.push([
      Math.round(cx + detCos(a) * (cx - 9)),
      Math.round(cy + detSin(a) * (cy - 8)),
    ]);
  }
  const carve = (x0: number, y0: number, x1: number, y1: number) => {
    const n = Math.ceil(dist(x0, y0, x1, y1));
    for (let i = 0; i <= n; i++) {
      const x = Math.round(x0 + ((x1 - x0) * i) / n);
      const y = Math.round(y0 + ((y1 - y0) * i) / n);
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const X = x + dx;
          const Y = y + dy;
          if (
            inBounds(X, Y) &&
            (terrainMap[tileIndex(X, Y)] === Terrain.Water ||
              terrainMap[tileIndex(X, Y)] === Terrain.Mountain)
          )
            terrainMap[tileIndex(X, Y)] = Terrain.Plain;
        }
    }
  };
  /** islands: stepping stones along the way instead of a land road (each gap a bridge's span) */
  const stones = (x0: number, y0: number, x1: number, y1: number) => {
    const n = Math.max(1, Math.round(dist(x0, y0, x1, y1) / STONE_STEP));
    for (let i = 0; i <= n; i++)
      plainDisc(
        Math.round(x0 + ((x1 - x0) * i) / n),
        Math.round(y0 + ((y1 - y0) * i) / n),
        2,
      );
  };
  const way = kind === MapKind.Archipelago ? stones : carve;
  for (const [sx, sy] of starts) {
    if (kind === MapKind.Inland) {
      // to the sea's shore, not across it
      const k = 1 - (SEA_R + 0.08) / centreDist(sx, sy);
      way(
        sx,
        sy,
        Math.round(sx + (cx - sx) * k),
        Math.round(sy + (cy - sy) * k),
      );
    } else way(sx, sy, cx, cy);
  }
  for (let i = 0; i < SEATS; i++) {
    const a = starts[i];
    const b = starts[(i + 1) % SEATS];
    way(a[0], a[1], b[0], b[1]);
  }
  if (kind === MapKind.Archipelago) {
    // the middle is an island of its own (the mana fields lie there), and so is every castle's
    plainDisc(cx, cy, 5);
    for (const [sx, sy] of starts) plainDisc(sx, sy, 6);
  }
  if (kind !== MapKind.Continent) shape(kind, starts);
  // a grain patch never lies under a peak's picture: a castle's own field levels the mountains
  // there (as the start's clearing does), the other fields skip those tiles (and water and mountain)
  const patch = (
    x: number,
    y: number,
    kind: string,
    n: number,
    level = false,
  ) => {
    for (let i = 0; i < n; i++) {
      if (inBounds(x, y)) {
        const k = tileIndex(x, y);
        if (kind === 'forest') {
          terrainMap[k] = Terrain.Forest;
          depositMap[k] = 0;
        } else if (
          kind !== 'grain' ||
          level ||
          (terrainMap[k] !== Terrain.Water &&
            terrainMap[k] !== Terrain.Mountain &&
            clearOfPeaks(x, y))
        ) {
          if (level) levelPeaks(x, y);
          terrainMap[k] = Terrain.Plain;
          depositMap[k] =
            kind === 'ore'
              ? Deposit.Ore
              : kind === 'crystal'
                ? Deposit.Crystal
                : Deposit.Grain;
        }
      }
      x = Math.max(1, Math.min(MAP_W - 2, x + randomInt(-1, 1)));
      y = Math.max(1, Math.min(MAP_H - 2, y + randomInt(-1, 1)));
    }
  };
  for (const [sx, sy] of starts) {
    for (let dy = -4; dy <= 4; dy++)
      for (let dx = -4; dx <= 4; dx++) {
        if (inBounds(sx + dx, sy + dy) && dx * dx + dy * dy <= 17) {
          terrainMap[tileIndex(sx + dx, sy + dy)] = Terrain.Plain;
          depositMap[tileIndex(sx + dx, sy + dy)] = 0;
        }
      }
    const dx = Math.sign(cx - sx);
    const dy = Math.sign(cy - sy);
    patch(sx + dx * 4, sy - dy, 'ore', 5);
    patch(sx - dx, sy + dy * 4, 'grain', 6, true);
    patch(sx - dx * 3, sy - dy * 3, 'forest', 4);
    patch(sx + dx * 3, sy + dy * 3, 'forest', 5);
    terrainMap[tileIndex(sx, sy)] = Terrain.Plain;
    depositMap[tileIndex(sx, sy)] = 0;
  }
  const farFromStarts = (x: number, y: number) =>
    starts.every(([a, b]) => dist(a, b, x, y) > 7);
  let k = 0;
  for (let t = 0; t < 1500 && k < 48; t++) {
    const x = randomInt(2, MAP_W - 3);
    const y = randomInt(2, MAP_H - 3);
    if (dry(x, y) && farFromStarts(x, y)) {
      patch(x, y, 'ore', randomInt(5, 8));
      k++;
    }
  }
  k = 0;
  for (let t = 0; t < 1500 && k < 42; t++) {
    const x = randomInt(2, MAP_W - 3);
    const y = randomInt(2, MAP_H - 3);
    if (terrainMap[tileIndex(x, y)] === Terrain.Plain && farFromStarts(x, y)) {
      patch(x, y, 'grain', randomInt(4, 6));
      k++;
    }
  }
  // mana crystals: a small vein near every castle (just past its first land, on the side facing the centre)
  // so everyone can slowly grow a doctrine; the rich fields and every mana spring lie in the middle of the map,
  // so going faster means stretching your supply lines there
  for (const [sx, sy] of starts) {
    const base = detAtan2(cy - sy, cx - sx);
    for (let t = 0; t < 60; t++) {
      const a = base + (rand() - 0.5) * 1.2;
      const r = randomInt(9, 11);
      const x = Math.round(sx + detCos(a) * r);
      const y = Math.round(sy + detSin(a) * r);
      if (!inBounds(x, y) || !dry(x, y) || depositMap[tileIndex(x, y)])
        continue;
      patch(x, y, 'crystal', 3);
      break;
    }
  }
  // the big fields: compact blobs inside an oval in the middle (the oval follows the map's shape)
  const fields = crystalFields;
  fields.length = 0;
  k = 0;
  for (let t = 0; t < 8000 && k < 7; t++) {
    const x = randomInt(3, MAP_W - 4);
    const y = randomInt(3, MAP_H - 4);
    if (!inManaZone(kind, x, y)) continue;
    if (
      !dry(x, y) ||
      depositMap[tileIndex(x, y)] ||
      !starts.every(([a, b]) => dist(a, b, x, y) > 12) ||
      !fields.every(([a, b]) => dist(a, b, x, y) >= 7)
    )
      continue;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx;
        const Y = y + dy;
        if (!dry(X, Y)) continue;
        if (dx && dy && rand() < 0.4) continue;
        const kk = tileIndex(X, Y);
        terrainMap[kk] = Terrain.Plain;
        depositMap[kk] = Deposit.Crystal;
      }
    fields.push([x, y]);
    k++;
  }
  // the walls go up again over the patches and fields that wandered into them (ridge, cross)
  if (kind === MapKind.Ridge || kind === MapKind.Cross) shape(kind, starts);
  // no land joined only across a corner of water: it looks joined but troops cannot pass (KAN-136)
  openDiagonals();
  genSites(starts, kind);
  matchState.landTiles = 0;
  for (let k = 0; k < TILES; k++)
    if (terrainMap[k] === Terrain.Plain || terrainMap[k] === Terrain.Forest)
      matchState.landTiles++;
  return starts;
}

export function genSites(starts: Tile[], kind: MapKind = MapKind.Continent) {
  sites.length = 0;
  siteAt.fill(-1);
  const far = (x: number, y: number) =>
    starts.every(([a, b]) => dist(a, b, x, y) >= 11) &&
    sites.every(s => dist(s.x, s.y, x, y) >= 6);
  const want: Record<SiteType, number> = {
    mine: 16,
    farm: 14,
    mill: 14,
    vein: 3,
  };
  // the three mana springs sit in the middle of big crystal fields
  for (const [x, y] of crystalFields) {
    if (sites.filter(s => s.type === 'vein').length >= want.vein) break;
    if (!far(x, y)) continue;
    siteAt[tileIndex(x, y)] = sites.length;
    sites.push({ type: 'vein', x, y, owner: -1, dep: 0 });
  }
  for (const type of ['mine', 'farm', 'mill', 'vein'] as const) {
    let k = sites.filter(s => s.type === type).length;
    for (let t = 0; t < 6000 && k < want[type]; t++) {
      const x = randomInt(2, MAP_W - 3);
      const y = randomInt(2, MAP_H - 3);
      const i = tileIndex(x, y);
      const ok =
        type === 'mine'
          ? depositMap[i] === Deposit.Ore
          : type === 'farm'
            ? depositMap[i] === Deposit.Grain
            : type === 'vein'
              ? depositMap[i] === Deposit.Crystal &&
                (kind === MapKind.Continent
                  ? centreDist(x, y) < CENTRE_OVAL
                  : inManaZone(kind, x, y))
              : terrainMap[i] === Terrain.Forest;
      if (!ok || !far(x, y)) continue;
      siteAt[i] = sites.length;
      sites.push({ type, x, y, owner: -1, dep: 0 });
      k++;
    }
  }
}
