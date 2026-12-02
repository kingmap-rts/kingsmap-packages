// KAN-37: troops walk faster on roads, and take a road when it goes their way.
import { describe, expect, it } from 'vitest';
import { createGame, rules, type Game } from '../src/index';
import type { Building, Unit } from '../src/sim/world/types';
import { Terrain } from '../src/sim/config/map';
import { addUnit } from '../src/sim/world/entities';
import { recomputeNetwork } from '../src/sim/systems/network';
import { roadRoute } from '../src/sim/systems/roads';
import { terrainMap } from '../src/sim/state';
import { onRoad as isRoad } from '../src/sim/systems/ways';
import { sampleField } from '../src/sim/world/field';
import { navOf } from '../src/sim/world/navmesh';
import { terrainChanged, walkable } from '../src/sim/world/terrain';
import { addPost } from './support/post';
import { relookTime } from './support/relook';

const { MAP_W, ROAD_PACE } = rules;

/**
 * Open plain; castles of seats 0 (10,20) and 1 (100,70), nothing else. Seat 0's posts along y = 40
 * from x = 20 to x = 60, 8 tiles apart: one straight road. `water` puts a river 3 tiles wide across
 * it at x = 40..42 (the road bridges it), `mountain` a ridge on it at x = 31..33, y = 37..43 (the
 * road bends round it).
 */
function field(
  o: { water?: boolean; mountain?: boolean; owner?: number } = {},
) {
  const game = createGame({
    seed: 11,
    headless: true,
    humans: { 0: 'me', 1: 'foe' },
  });
  const G = game.world;
  for (const b of G.buildings)
    if (b.type !== 'hq' || b.owner > 1) b.dead = true;
  for (const u of G.units) u.dead = true;
  for (const p of G.players) if (p.id > 1) p.alive = false;
  for (let k = 0; k < terrainMap.length; k++) terrainMap[k] = Terrain.Plain;
  if (o.water)
    for (let y = 10; y < 70; y++)
      for (let x = 40; x <= 42; x++) terrainMap[y * MAP_W + x] = Terrain.Water;
  if (o.mountain)
    for (let y = 37; y <= 43; y++)
      for (let x = 31; x <= 33; x++)
        terrainMap[y * MAP_W + x] = Terrain.Mountain;
  terrainChanged();
  const own = o.owner ?? 0;
  G.players[0].hq.x = 10.5;
  G.players[0].hq.y = 20.5;
  G.players[1].hq.x = 100.5;
  G.players[1].hq.y = 70.5;
  const hq = G.players[own].hq;
  hq.x = 20.5;
  hq.y = 40.5;
  const posts: Building[] = [hq];
  for (let x = 28; x <= 60; x += 8) posts.push(addPost('depot', own, x, 40));
  recomputeNetwork();
  return { game, posts };
}

const soldier = (owner: number, x: number, y: number, n = 1) => {
  const u = addUnit('inf', owner, x + 0.5, y + 0.5);
  u.supplied = true;
  if (n > 1) {
    u.n = n;
    u.hp = u.maxhp = u.maxhp * n;
  }
  return u;
};

/** steps until every unit stops walking (or `max` seconds pass): the time each one took */
function walk(game: Game, us: Unit[], max = 120) {
  const done = new Map<Unit, number>();
  for (let i = 1; i <= max * 10; i++) {
    for (const u of us) {
      u.hp = u.maxhp;
      u.supplied = true;
    }
    game.step();
    for (const u of us)
      if (!done.has(u) && (!u.path || !u.path.length)) done.set(u, i / 10);
    if (done.size === us.length) break;
  }
  return us.map(u => done.get(u) ?? max);
}

/** the middle of the tile (x, y) is on a standing road */
const onRoad = (x: number, y: number) => isRoad(x + 0.5, y + 0.5);

/** how much of the rest of a unit's way runs along roads, tiles (the way sampled finely) */
function roadLen(u: Unit) {
  let l = 0;
  let [x, y] = [u.x, u.y];
  for (const [nx, ny] of u.path ?? []) {
    const d = Math.hypot(nx - x, ny - y);
    const n = Math.max(1, Math.ceil(d / 0.1));
    for (let i = 0; i < n; i++)
      if (
        isRoad(x + ((nx - x) * (i + 0.5)) / n, y + ((ny - y) * (i + 0.5)) / n)
      )
        l += d / n;
    [x, y] = [nx, ny];
  }
  return l;
}

/** how much of the rest of a unit's way runs off the roads, tiles */
function offRoad(u: Unit) {
  let l = 0;
  let [x, y] = [u.x, u.y];
  for (const [nx, ny] of u.path ?? []) {
    l += Math.hypot(nx - x, ny - y);
    [x, y] = [nx, ny];
  }
  return l - roadLen(u);
}

/** a move order to the middle of the tile (x, y) */
const move = (game: Game, seat: number, u: Unit[], x: number, y: number) =>
  game.apply(seat, {
    t: 'move',
    ids: u.map(v => v.id),
    x: x + 0.5,
    y: y + 0.5,
    mode: 'move',
  });

const linkOf = (game: Game, a: Building, b: Building) =>
  game.world.links.find(
    l => (l.a === a && l.b === b) || (l.a === b && l.b === a),
  )!;

describe('roads speed troops up (KAN-37)', () => {
  it('the line of a standing road is road, and only it', () => {
    field();
    for (let x = 20; x <= 60; x++) expect(onRoad(x, 40)).toBe(true);
    for (let x = 20; x <= 60; x++) expect(onRoad(x, 42)).toBe(false);
  });

  it('a squad on the road arrives sooner than its neighbour on the grass', () => {
    const { game } = field();
    const road = soldier(0, 22, 40, 5);
    const grass = soldier(0, 22, 46, 5);
    move(game, 0, [road], 58, 40);
    move(game, 0, [grass], 58, 46);
    const [tr, tg] = walk(game, [road, grass]);
    expect(Math.hypot(road.x - 58.5, road.y - 40.5)).toBeLessThan(0.7);
    expect(Math.hypot(grass.x - 58.5, grass.y - 46.5)).toBeLessThan(0.7);
    // 36 tiles: the road's pace, give or take the first and last steps
    expect(tg / tr).toBeGreaterThan(ROAD_PACE * 0.93);
    expect(tg / tr).toBeLessThan(ROAD_PACE * 1.02);
  });

  it('a unit takes a road a few tiles off its straight way when it is quicker', () => {
    const { game } = field();
    const u = soldier(0, 22, 43);
    const v = soldier(0, 22, 50);
    move(game, 0, [u], 58, 43);
    move(game, 0, [v], 58, 50);
    expect(roadLen(u)).toBeGreaterThan(20);
    // far from the road the way stays straight
    expect(roadLen(v)).toBe(0);
    const [tu, tv] = walk(game, [u, v]);
    expect(tu).toBeLessThan(tv * 0.9);
  });

  it('a road bent round a mountain speeds along the bend, the way the map draws it', () => {
    const { game, posts } = field({ mountain: true });
    const l = linkOf(game, posts[1], posts[2]);
    const pts = roadRoute(terrainMap, [l.a.x, l.a.y], [l.b.x, l.b.y]);
    // it does not run straight through the ridge, and all of it speeds troops up
    const mountain = navOf(terrainMap).mountain;
    for (let i = 1; i < pts.length; i++)
      for (let k = 0; k <= 10; k++) {
        const x = pts[i - 1][0] + ((pts[i][0] - pts[i - 1][0]) * k) / 10;
        const y = pts[i - 1][1] + ((pts[i][1] - pts[i - 1][1]) * k) / 10;
        expect(sampleField(mountain, x, y)).toBeLessThan(0.5);
        expect(isRoad(x, y)).toBe(true);
      }
    expect(pts.some(([, y]) => Math.abs(y - 40.5) > 0.5)).toBe(true);
    // (to the road short of the next post: an order onto a post stands beside it, KAN-169)
    const u = soldier(0, 22, 40);
    move(game, 0, [u], 42, 40);
    expect(offRoad(u)).toBeLessThan(3);
    walk(game, [u]);
    expect(Math.hypot(u.x - 42.5, u.y - 40.5)).toBeLessThan(0.7);
  });

  it('a bridge is road too; a burnt road speeds no one', () => {
    const { game, posts } = field({ water: true });
    const l = linkOf(game, posts[2], posts[3]);
    // the river under the road: planks troops stand on, and road
    expect(walkable(41.5, 40.5)).toBe(true);
    expect(onRoad(41, 40)).toBe(true);
    const G = game.world;
    G.sab.set(l.key, G.t + 1000);
    recomputeNetwork();
    // (the posts at its ends stand on their other roads too)
    for (let x = l.a.x + 2; x < l.b.x - 1; x++)
      expect(onRoad(x, 40)).toBe(false);
    // the planks are gone
    expect(walkable(41.5, 40.5)).toBe(false);
    // the other roads still stand
    expect(onRoad(22, 40)).toBe(true);
  });

  it("anyone's road: a foe marches faster on mine, and a road it blocks still speeds it", () => {
    const { game, posts } = field();
    const foe = soldier(1, 58, 40, 5);
    const grass = soldier(1, 58, 46, 5);
    move(game, 1, [foe], 22, 40);
    move(game, 1, [grass], 22, 46);
    let cut = false;
    const each = () => {
      for (let i = 1; i < posts.length; i++)
        cut ||= linkOf(game, posts[i - 1], posts[i]).blocked;
    };
    const t = { foe: 0, grass: 0 };
    for (let i = 1; i <= 1200 && !(t.foe && t.grass); i++) {
      for (const u of [foe, grass]) u.hp = u.maxhp;
      game.step();
      each();
      if (!t.foe && !foe.path?.length) t.foe = i / 10;
      if (!t.grass && !grass.path?.length) t.grass = i / 10;
    }
    expect(cut).toBe(true);
    expect(t.grass / t.foe).toBeGreaterThan(ROAD_PACE * 0.9);
  });

  it('a group march takes the road as a column and keeps together', () => {
    const { game } = field();
    const us = [
      soldier(0, 22, 40, 5),
      soldier(0, 22, 42, 5),
      soldier(0, 22, 44, 5),
    ];
    move(game, 0, us, 56, 42);
    // all three file onto the road (it is quicker even for the one 4 tiles off)
    for (const u of us) expect(roadLen(u)).toBeGreaterThan(25);
    let spread = 0;
    const times = new Map<Unit, number>();
    for (let i = 1; i <= 1200 && times.size < us.length; i++) {
      game.step();
      const xs = us.map(u => u.x);
      if (i > 20) spread = Math.max(spread, Math.max(...xs) - Math.min(...xs));
      for (const u of us)
        if (!times.has(u) && !u.path?.length) times.set(u, i / 10);
    }
    const ts = [...times.values()];
    expect(ts.length).toBe(3);
    // the column's head and tail come in a column's length apart, a few seconds at most (KAN-169:
    // in single file along the road's line the last squad comes a squad's walk later)
    expect(Math.max(...ts) - Math.min(...ts)).toBeLessThan(5);
    // and nobody runs off ahead on the way: the column stays a squad's length per squad
    expect(spread).toBeLessThan(3.5);
    // quicker than over the grass: 34 tiles at the squad's pace would take 34 / speed
    expect(Math.max(...ts)).toBeLessThan(34 / rules.UNITS.inf.speed);
  });

  it('a road built beside a march puts the marchers on it', () => {
    const { game } = field();
    const u = soldier(0, 22, 63);
    move(game, 0, [u], 60, 63);
    expect(roadLen(u)).toBe(0);
    game.step();
    const hq = game.world.players[0].hq;
    hq.y = 62.5;
    hq.x = 20.5;
    for (let x = 28; x <= 60; x += 8) addPost('depot', 0, x, 62);
    recomputeNetwork();
    expect(onRoad(40, 62)).toBe(true);
    // (the marchers look again within a second, one after another)
    relookTime(game);
    expect(roadLen(u)).toBeGreaterThan(20);
  });

  it('in bot matches troops walk the roads', () => {
    const game = createGame({ seed: 1001, headless: true, humans: {} });
    let on = 0;
    let all = 0;
    const was = new Map<number, number>();
    for (let i = 0; i < 6000; i++) {
      game.step();
      if (i % 10) continue;
      for (const u of game.world.units) {
        const k = (u.y | 0) * MAP_W + (u.x | 0);
        // a unit on the move (in another tile than a second ago)
        if (
          !u.dead &&
          u.type !== 'wagon' &&
          was.has(u.id) &&
          was.get(u.id) !== k
        ) {
          all++;
          if (isRoad(u.x, u.y)) on++;
        }
        was.set(u.id, k);
      }
    }
    expect(all).toBeGreaterThan(1000);
    expect(on / all).toBeGreaterThan(0.1);
  });
});
