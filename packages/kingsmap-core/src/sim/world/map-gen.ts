/**
 * Map generation: terrain, start positions, deposits, mana fields and production sites. The map
 * kind (KAN-120) shapes the land: one continent, islands, two mountain walls crossing round a valley
 * of crystals, a ring round an inland sea, or a mountain wall with passes. Every kind gives each
 * castle the same start, and keeps the realms connected by land or by water narrow enough for a
 * road's bridge.
 *
 * No tiles for the land's shape (KAN-169): the water, the mountains and the forests are laid as
 * fields on the lattice (field.ts, field-map.ts) straight from the noise and the shapes (discs,
 * bands, capsules along the carved ways), so coasts and ranges have their own curves, finer than a
 * tile. The tile codes (terrainMap) are read off the fields at each tile's middle, for what is still
 * kept by tile (deposits, sites, the bots' choice of spots); the fields are handed to the navmesh
 * (giveFields), so the simulation and the painted map use the generator's own shapes.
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
import { type Field, newField } from './field';
import {
  addDisc,
  atTile,
  cutCapsule,
  cutDisc,
  eachNode,
  level,
  RAMP,
  ramp,
} from './field-map';
import { giveFields } from './navmesh';
import { tidyWater } from './tidy-water';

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

/** level every mountain within a peak's drawn reach of (x, y) to plain (in the fields too) */
const levelPeaks = (x: number, y: number) => {
  for (const [dx, dy] of PEAK_REACH)
    if (
      inBounds(x + dx, y + dy) &&
      terrainMap[tileIndex(x + dx, y + dy)] === Terrain.Mountain
    )
      clearTile(x + dx, y + dy, ['m']);
};

/** half the width of a mountain wall (ridge, cross), tiles */
export const WALL_HALF = 3;
/** cross: the open valley where the walls meet, centre oval units (its crystals are the mana) */
export const VALLEY_R = 0.24;
/** the inland sea: water inside this share of the centre oval */
export const SEA_R = 0.42;
/** the band of the inland map's mana fields (between the sea and the castles), centre oval units */
const INLAND_FIELDS: readonly [number, number] = [0.5, 0.66];
/** how far the inland sea's shore wanders in and out of its oval, centre oval units */
const SEA_RAGGED = 0.8;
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

/** the fields being laid: water, mountains, forests */
let W: Field = newField();
let M: Field = newField();
let F: Field = newField();

/** field units a unit of the noise is worth across an edge (a coast ramps over about half a tile) */
const NOISE_GAIN = 100000;
/** how much a crease of the noise adds to (or takes off) the height where peaks rise */
const CRAGS = 0.09;
/** the random grain fields lie at least this far from every castle, tiles (a farm's distance,
 * genSites) */
const FARM_OFF = 11;
/** half the width of a carved way (castle to castle, to the middle), tiles */
const WAY_HALF = 1.6;

/** the tile codes of the box (tiles, inclusive) read off the fields at each tile's middle */
function sync(x0: number, y0: number, x1: number, y1: number) {
  for (
    let y = Math.max(0, Math.floor(y0));
    y <= Math.min(MAP_H - 1, Math.ceil(y1));
    y++
  )
    for (
      let x = Math.max(0, Math.floor(x0));
      x <= Math.min(MAP_W - 1, Math.ceil(x1));
      x++
    ) {
      const k = tileIndex(x, y);
      terrainMap[k] =
        atTile(W, x, y) >= FIELD_HALF_V
          ? Terrain.Water
          : atTile(M, x, y) >= FIELD_HALF_V
            ? Terrain.Mountain
            : atTile(F, x, y) >= FIELD_HALF_V
              ? Terrain.Forest
              : Terrain.Plain;
      if (terrainMap[k] === Terrain.Water || terrainMap[k] === Terrain.Mountain)
        depositMap[k] = 0;
    }
}
const FIELD_HALF_V = ramp(0);

const syncAll = () => sync(0, 0, MAP_W - 1, MAP_H - 1);

/**
 * A coast's own wobble at (x, y), 0..1 (KAN-169): how far a stamped shape (an island, a castle's
 * clearing, a carved way) reaches past its own outline there, so its edge is a coast and not a
 * circle - bays and capes a few tiles across, finer notches, and a crease (a sharp point, a straight
 * rocky stretch) here and there. A shape only ever grows by it: what it guarantees stays.
 */
function jag(X: number, Y: number) {
  const s = (matchState.seed % 10000) + 71;
  // (on turned axes, as height)
  const x = X * 0.6 - Y * 0.8;
  const y = X * 0.8 + Y * 0.6;
  const bays = fbm(x / 4.5, y / 4.5, s, 3);
  const notches = fbm(x / 1.6, y / 1.6, s + 5, 2);
  const crease = 1 - Math.abs(2 * fbm(x / 7, y / 7, s + 9, 2) - 1);
  const v = 0.55 * bays + 0.15 * notches + 0.3 * crease * crease;
  return Math.max(0, Math.min(1, (v - 0.33) / 0.3));
}
/** how far an island or a clearing grows past its disc, at most, tiles */
const ISLAND_GROW = 3;
/** and a carved way past its half-width */
const WAY_GROW = 2.4;
const growBy = (most: number) => (x: number, y: number) => jag(x, y) * most;

/**
 * The noise the land's height is read from: fractal noise with its own coordinates bent by a
 * coarser one (domain warping), so the coasts wind into bays, inlets and long capes rather than
 * round blobs, ragged at the map's scale and smooth close up
 */
function height(X: number, Y: number, scale: number, s: number) {
  // (read on axes turned by about 37 degrees: value noise keeps a little of its lattice's grain,
  // and an iso-line along a lattice row came out as a long straight shore)
  const x = X * 0.8 - Y * 0.6;
  const y = X * 0.6 + Y * 0.8;
  const wx = (fbm(x / 17, y / 17, s + 13, 3) - 0.5) * WARP;
  const wy = (fbm(x / 17, y / 17, s + 29, 3) - 0.5) * WARP;
  // (and a fine layer of its own: small lakes notched, not ellipses)
  return (
    fbm(x / scale + wx, y / scale + wy, s, 5) +
    (fbm(x / 2.6, y / 2.6, s + 57, 2) - 0.5) * DETAIL
  );
}
/** how much the fine layer adds to the height either way */
const DETAIL = 0.07;
/** how far the warp bends the height's coordinates (in its own units: tiles / scale) */
const WARP = 2.2;

/**
 * A disc of plain land (an island, a clearing): no water, peak (or forest) in it. Its coast wobbles
 * (jag): out past the disc, so all of it stays land, or, for a stepping stone (`stone`), in and out
 * round it, so it keeps its size and the water between stones stays a bridge's span.
 */
function plainDisc(
  x0: number,
  y0: number,
  r: number,
  forest = false,
  stone = false,
) {
  // (the tiles' disc it stood for: every tile whose middle lies within sqrt(r² + 1))
  const R = Math.sqrt(r * r + 1) + 0.3;
  const most = Math.min(ISLAND_GROW, r * 0.6);
  const g = stone
    ? (x: number, y: number) => (jag(x, y) - 0.5) * most
    : growBy(most);
  cutDisc(W, x0 + 0.5, y0 + 0.5, R, g, most);
  cutDisc(M, x0 + 0.5, y0 + 0.5, R, g, most);
  if (forest) cutDisc(F, x0 + 0.5, y0 + 0.5, R);
  sync(x0 - R - 1, y0 - R - 1, x0 + R + 1, y0 + R + 1);
}

/** tile (x, y) made plain ground in the fields (its middle and round it) */
function clearTile(x: number, y: number, what: ('w' | 'm' | 'f')[]) {
  for (const c of what)
    cutDisc(c === 'w' ? W : c === 'm' ? M : F, x + 0.5, y + 0.5, TILE_R);
  sync(x - 1, y - 1, x + 1, y + 1);
}
/** a tile's disc in the fields: its middle and the middles of its sides held, its corners rounded */
const TILE_R = 0.62;

/** the ground before shaping: water, mountains and forests laid from two noise layers */
function baseFields(kind: MapKind, s: number) {
  eachNode(0, 0, MAP_W, MAP_H, (k, x, y) => {
    // (the noise is read where the tile codes used to read it, at a tile's corner: the same scale)
    const f = height(x + 300, y + 300, 6, s + 7);
    let wet: number;
    let high: number;
    let h: number;
    let woods: number;
    if (kind === MapKind.Archipelago) {
      // smaller, sparser land: islands rise where the noise is high
      h = height(x, y, 7, s);
      wet = 0.588;
      high = 0.755;
      woods = 0.54;
    } else {
      h = height(x, y, 10, s);
      // the other kinds keep fewer lakes and peaks of their own: their shape is the obstacle
      wet = kind === MapKind.Continent ? 0.39 : 0.31;
      high = kind === MapKind.Continent ? 0.668 : 0.728;
      woods = 0.553;
    }
    W[k] = level(wet - h, NOISE_GAIN);
    // (the peaks' outline creased: rocky ridges and spurs, not soft blobs)
    const crest = 1 - Math.abs(2 * fbm(x / 5, y / 5, s + 41, 3) - 1);
    M[k] = level(h - high + (crest - 0.5) * CRAGS, NOISE_GAIN);
    // forest only on the land
    F[k] = Math.min(
      level(f - woods, NOISE_GAIN),
      level(h - wet, NOISE_GAIN),
      level(high - h, NOISE_GAIN),
    );
  });
}

/** how far a mountain wall's flank at (x, y) stands out past (or a little in from) WALL_HALF,
 * tiles: a ragged, rocky edge (jag), each flank its own (`side`: which side of the middle line) */
const wallRag = (x: number, y: number, side: number) =>
  jag(x + (side < 0 ? 0 : 500), y) * (WALL_OUT + WALL_IN) - WALL_IN;
/** the most a wall's flank stands out, and in: it stays 2 * (WALL_HALF - WALL_IN) tiles thick */
const WALL_OUT = 1.6;
const WALL_IN = 0.25;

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
    const passX = [midX + 0.5, MAP_W - 0.5 - midX];
    const passY = [midY + 0.5, MAP_H - 0.5 - midY];
    eachNode(0, 0, MAP_W, MAP_H, (k, x, y) => {
      // the valley's oval (in its own units, as centreDist), as a distance in tiles
      const inValley = (VALLEY_R - centreDist(x, y)) * cx;
      // down the map: a band WALL_HALF each side of its bending middle line
      const bx = cx + 2 * detSin(y / 8 + phase);
      const by = cy + 2 * detCos(x / 10 + phase);
      let wall = Math.max(
        WALL_HALF + wallRag(x, y, x - bx) - Math.abs(x - bx),
        WALL_HALF + wallRag(x, y, y - by) - Math.abs(y - by),
      );
      // the passes: no wall within 1.5 tiles of a pass's line, and no peak of the noise's own in
      // its way across the wall's band either (open ground through)
      let pass = -1e9;
      for (const p of passY)
        if (Math.abs(x - bx) <= WALL_HALF + 2)
          pass = Math.max(pass, 1.5 - Math.abs(y - p));
      for (const p of passX)
        if (Math.abs(y - by) <= WALL_HALF + 2)
          pass = Math.max(pass, 1.5 - Math.abs(x - p));
      wall = Math.min(wall, -pass, -inValley);
      const v = ramp(wall);
      if (v > M[k]) M[k] = v;
      if (v >= FIELD_HALF_V) W[k] = Math.min(W[k], ramp(-wall));
      if (pass > -RAMP) {
        const c = ramp(-pass);
        if (c < M[k]) M[k] = c;
        if (c < W[k]) W[k] = c;
      }
      // the valley: open ground, no lakes or peaks in it
      if (inValley > -1) {
        const c = ramp(-inValley - 1);
        if (c < W[k]) W[k] = c;
        if (c < M[k]) M[k] = c;
      }
    });
  } else if (kind === MapKind.Ridge) {
    // a wall of mountains down the middle, bending a little, with three passes (top, middle,
    // bottom); the passes are clear of mountains and water for a few tiles each side
    const passes = [Math.round(MAP_H * 0.2), cy, Math.round(MAP_H * 0.8)].map(
      p => p + 0.5,
    );
    const phase = (matchState.seed % 628) / 100;
    eachNode(0, 0, MAP_W, MAP_H, (k, x, y) => {
      const bx = cx + 2.5 * detSin(y / 8 + phase);
      let wall = WALL_HALF + wallRag(x, y, x - bx) - Math.abs(x - bx);
      let pass = -1e9;
      for (const p of passes) pass = Math.max(pass, 1.5 - Math.abs(y - p));
      if (pass > 0 && Math.abs(x - bx) <= WALL_HALF + 4.5) {
        const c = ramp(-pass);
        if (c < W[k]) W[k] = c;
        if (c < M[k]) M[k] = c;
        return;
      }
      wall = Math.min(wall, -pass);
      const v = ramp(wall);
      if (v > M[k]) M[k] = v;
      if (v >= FIELD_HALF_V) {
        W[k] = Math.min(W[k], ramp(-wall));
        F[k] = Math.min(F[k], ramp(-wall));
      }
    });
  } else if (kind === MapKind.Inland) {
    // an inland sea in the middle, its shore ragged
    eachNode(0, 0, MAP_W, MAP_H, (k, x, y) => {
      // (bays and capes at a few scales, its outline bent like the coasts')
      const r =
        centreDist(x, y) +
        (height(x, y, 16, matchState.seed % 613) - 0.5) * SEA_RAGGED +
        (height(x, y, 6, (matchState.seed % 613) + 3) - 0.5) *
          SEA_RAGGED *
          0.35;
      const v = ramp((SEA_R - r) * cx);
      if (v > W[k]) W[k] = v;
    });
  }
  syncAll();
  // every castle keeps its clearing whatever the shape did near it
  for (const [sx, sy] of starts) plainDisc(sx, sy, 4);
}

export function genMap(kind: MapKind = MapKind.Continent) {
  const s = matchState.seed % 10000;
  W = newField();
  M = newField();
  F = newField();
  baseFields(kind, s);
  depositMap.fill(0);
  syncAll();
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
  /** a way of open ground between two tiles' middles: no water or peaks along it */
  const carve = (x0: number, y0: number, x1: number, y1: number) => {
    // (its banks wobble out past its half-width: an isthmus, not a canal's straight sides)
    const g = growBy(WAY_GROW);
    cutCapsule(
      W,
      x0 + 0.5,
      y0 + 0.5,
      x1 + 0.5,
      y1 + 0.5,
      WAY_HALF,
      g,
      WAY_GROW,
    );
    cutCapsule(
      M,
      x0 + 0.5,
      y0 + 0.5,
      x1 + 0.5,
      y1 + 0.5,
      WAY_HALF,
      g,
      WAY_GROW,
    );
    sync(
      Math.min(x0, x1) - 3,
      Math.min(y0, y1) - 3,
      Math.max(x0, x1) + 3,
      Math.max(y0, y1) + 3,
    );
  };
  /** islands: stepping stones along the way instead of a land road (each gap a bridge's span) */
  const stones = (x0: number, y0: number, x1: number, y1: number) => {
    const n = Math.max(1, Math.round(dist(x0, y0, x1, y1) / STONE_STEP));
    for (let i = 0; i <= n; i++)
      plainDisc(
        Math.round(x0 + ((x1 - x0) * i) / n),
        Math.round(y0 + ((y1 - y0) * i) / n),
        2,
        false,
        true,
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
  // (a castle's own grain field is never laid over by a later patch wandering near: every castle
  // keeps its field, KAN-169)
  const kept = new Set<number>();
  const patch = (
    x: number,
    y: number,
    kind: string,
    n: number,
    level = false,
  ) => {
    for (let i = 0; i < n; i++) {
      if (inBounds(x, y) && !kept.has(tileIndex(x, y))) {
        const k = tileIndex(x, y);
        if (kind === 'forest') {
          addDisc(F, x + 0.5, y + 0.5, TILE_R);
          clearTile(x, y, ['w', 'm']);
          depositMap[k] = 0;
        } else if (
          kind !== 'grain' ||
          level ||
          (terrainMap[k] !== Terrain.Water &&
            terrainMap[k] !== Terrain.Mountain &&
            clearOfPeaks(x, y))
        ) {
          if (level) {
            levelPeaks(x, y);
            kept.add(k);
          }
          clearTile(x, y, ['w', 'm', 'f']);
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
    // the start's clearing: open ground, nothing on it
    const R = Math.sqrt(17) + 0.4;
    // (its shore wobbles out past the disc: a castle by the water stands on a coast, not in a
    // round bay of land; the forest is cut to the disc)
    const g = growBy(ISLAND_GROW);
    cutDisc(W, sx + 0.5, sy + 0.5, R, g, ISLAND_GROW);
    cutDisc(M, sx + 0.5, sy + 0.5, R, g, ISLAND_GROW);
    cutDisc(F, sx + 0.5, sy + 0.5, R);
    sync(sx - 6, sy - 6, sx + 6, sy + 6);
    for (let dy = -4; dy <= 4; dy++)
      for (let dx = -4; dx <= 4; dx++)
        if (inBounds(sx + dx, sy + dy) && dx * dx + dy * dy <= 17)
          depositMap[tileIndex(sx + dx, sy + dy)] = 0;
    const dx = Math.sign(cx - sx);
    const dy = Math.sign(cy - sy);
    patch(sx + dx * 4, sy - dy, 'ore', 5);
    patch(sx - dx, sy + dy * 4, 'grain', 6, true);
    patch(sx - dx * 3, sy - dy * 3, 'forest', 4);
    patch(sx + dx * 3, sy + dy * 3, 'forest', 5);
    clearTile(sx, sy, ['w', 'm', 'f']);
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
    // (as far out as a farm may stand: a field nearer a castle is its own land's, no site's)
    if (
      terrainMap[tileIndex(x, y)] === Terrain.Plain &&
      starts.every(([a, b]) => dist(a, b, x, y) >= FARM_OFF)
    ) {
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
        clearTile(X, Y, ['f']);
        depositMap[tileIndex(X, Y)] = Deposit.Crystal;
      }
    fields.push([x, y]);
    k++;
  }
  // the walls go up again over the patches and fields that wandered into them (ridge, cross)
  if (kind === MapKind.Ridge || kind === MapKind.Cross) shape(kind, starts);
  // what looks walkable is walkable: no hairline water, no neck or spit troops cannot stand on, no
  // islet or pond too small to use (tidy-water.ts)
  tidyWater(W, M);
  syncAll();
  // no land joined only across a corner of water in the tile codes (KAN-136): the water there is
  // opened in the field too
  // (and tidied once more: opening a corner may leave a sliver of its own, and the tidying may
  // join two pieces of land across a corner again; a few rounds settle it, the corners last)
  for (let round = 0; ; round++) {
    const opened = openDiagonals((x, y) => {
      cutDisc(W, x + 0.5, y + 0.5, TILE_R);
      cutDisc(M, x + 0.5, y + 0.5, TILE_R);
    });
    if (!opened) break;
    // (the last round's openings are tidied too)
    tidyWater(W, M);
    syncAll();
    if (round === 3) break;
  }
  // and last, the necks that look open but no body passes are widened until one does (KAN-211)
  tidyWater(W, M, true);
  syncAll();
  // the simulation and the painted map take the generator's own shapes for these codes
  giveFields(terrainMap, { water: W, mountain: M, forest: F });
  genSites(starts, kind);
  matchState.landTiles = 0;
  for (let k = 0; k < TILES; k++)
    if (terrainMap[k] === Terrain.Plain || terrainMap[k] === Terrain.Forest)
      matchState.landTiles++;
  return starts;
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
export function openDiagonals(
  opened1?: (x: number, y: number) => void,
): number {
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
        opened1?.(ox, oy);
        opened++;
        changed = true;
      }
  }
  return opened;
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
