// KAN-36: a road across water is a bridge, and troops walk it. KAN-169: a bridge is a line over the
// smooth water, its planks a strip along it; no tiles.
import { describe, expect, it } from 'vitest';
import { createGame, rules, type Game } from '../src/index';
import type { Building, Tile, Unit } from '../src/sim/world/types';
import { Terrain } from '../src/sim/config/map';
import { addUnit } from '../src/sim/world/entities';
import { recomputeNetwork } from '../src/sim/systems/network';
import { laneEnds, overWater, STRIP } from '../src/sim/systems/bridges';
import { bridgeLanes, roadRoute } from '../src/sim/systems/roads';
import { terrainMap } from '../src/sim/state';
import { inField } from '../src/sim/world/field';
import { waterOf } from '../src/sim/world/navmesh';
import {
  clearAt,
  dry,
  terrainChanged,
  walkable,
} from '../src/sim/world/terrain';
import { addPost } from './support/post';
import { relookTime } from './support/relook';

const { MAP_W, MAP_H } = rules;

/**
 * Open plain with a river 3 tiles wide down x = 30..32 from y = 10 to y = 69 (it can be walked
 * round at either end); castles of seats 0 (20,40) and 1 (70,40), nothing else. Optionally seat 0's
 * posts on both banks, (26,40) and (35,40): their road crosses the river on a bridge.
 */
function river(withRoad: boolean) {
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
  for (let y = 10; y < 70; y++)
    for (let x = 30; x <= 32; x++) terrainMap[y * MAP_W + x] = Terrain.Water;
  terrainChanged();
  const h0 = G.players[0].hq;
  const h1 = G.players[1].hq;
  h0.x = 20;
  h0.y = 40;
  h1.x = 70;
  h1.y = 40;
  const a = withRoad ? addPost('depot', 0, 26, 40) : null;
  const b = withRoad ? addPost('depot', 0, 35, 40) : null;
  recomputeNetwork();
  return { game, a, b };
}

const linkOf = (game: Game, a: Building, b: Building) =>
  game.world.links.find(
    l => (l.a === a && l.b === b) || (l.a === b && l.b === a),
  )!;

const soldier = (owner: number, x: number, y: number) => {
  const u = addUnit('inf', owner, x + 0.5, y + 0.5);
  u.supplied = true;
  return u;
};

/** a move order to the middle of the tile (x, y) */
const move = (game: Game, seat: number, u: Unit, x: number, y: number) =>
  game.apply(seat, {
    t: 'move',
    ids: [u.id],
    x: x + 0.5,
    y: y + 0.5,
    mode: 'move',
  });

/** steps until every unit stops walking (or `max` seconds pass); keeps them fed and whole */
function walk(game: Game, us: Unit[], max = 60, each?: () => void) {
  for (let i = 0; i < max * 10; i++) {
    for (const u of us) {
      u.hp = u.maxhp;
      u.supplied = true;
    }
    game.step();
    each?.();
    if (us.every(u => !u.path || !u.path.length)) return i / 10;
  }
  return max;
}

/** how long a unit's way left is, tiles (1e9 with none) */
function pathLen(u: Unit) {
  if (!u.path) return 1e9;
  let l = 0;
  let [x, y] = [u.x, u.y];
  for (const [px, py] of u.path) {
    l += Math.hypot(px - x, py - y);
    [x, y] = [px, py];
  }
  return l;
}

/** does a unit's way run over the river on the bridge at y = 40.5 */
function crosses(u: Unit) {
  let [x, y] = [u.x, u.y];
  for (const [px, py] of (u.path ?? []) as Tile[]) {
    const n = Math.max(1, Math.ceil(Math.hypot(px - x, py - y) / 0.1));
    for (let i = 0; i <= n; i++) {
      const qx = x + ((px - x) * i) / n;
      const qy = y + ((py - y) * i) / n;
      if (qx > 30.2 && qx < 32.8 && Math.abs(qy - 40.5) < 0.4) return true;
    }
    [x, y] = [px, py];
  }
  return false;
}

describe('bridges (KAN-36)', () => {
  it('the water under a road becomes planks troops can stand on, only along the road', () => {
    const { game, a, b } = river(true);
    const l = linkOf(game, a!, b!);
    expect(l.blocked).toBe(false);
    for (const x of [30.5, 31, 31.5, 32, 32.5]) {
      expect(walkable(x, 40.5)).toBe(true);
      expect(overWater(x, 40.5)).toBe(true);
      // still water: nothing is built on a bridge
      expect(dry(x | 0, 40)).toBe(false);
      // beside the planks there is no ground
      expect(walkable(x, 40.5 + STRIP + 0.1)).toBe(false);
      expect(walkable(x, 40.5 - STRIP - 0.1)).toBe(false);
    }
  });

  it('a squad crosses the river on the bridge; without the road it walks round', () => {
    const go = (withRoad: boolean) => {
      const { game } = river(withRoad);
      const u = soldier(0, 25, 44);
      move(game, 0, u, 38, 44);
      const crossed = crosses(u);
      const len = pathLen(u);
      const time = walk(game, [u], 120);
      expect(Math.hypot(u.x - 38.5, u.y - 44.5)).toBeLessThan(0.7);
      return { crossed, len, time };
    };
    const over = go(true);
    const round = go(false);
    expect(over.crossed).toBe(true);
    expect(round.crossed).toBe(false);
    expect(over.len).toBeLessThan(20);
    expect(round.len).toBeGreaterThan(50);
    expect(over.time * 3).toBeLessThan(round.time);
  });

  it('a whole squad (one unit of 5) crosses as a column and arrives', () => {
    const { game } = river(true);
    const u = soldier(0, 24, 40);
    u.n = 5;
    u.hp = u.maxhp = u.maxhp * 5;
    move(game, 0, u, 40, 41);
    walk(game, [u], 60);
    expect(u.x).toBeGreaterThan(38);
  });

  it('a burnt road takes its bridge: the way is closed and walkers go round', () => {
    const { game, a, b } = river(true);
    const G = game.world;
    const u = soldier(0, 25, 44);
    move(game, 0, u, 38, 44);
    expect(crosses(u)).toBe(true);
    G.sab.set(linkOf(game, a!, b!).key, G.t + 1000);
    recomputeNetwork();
    for (const x of [30.5, 31.5, 32.5]) expect(walkable(x, 40.5)).toBe(false);
    // within a second it looks for another way, round the river (the walkers whose way crossed
    // the bridge look one after another, spread over the ticks)
    relookTime(game);
    expect(crosses(u)).toBe(false);
    expect(pathLen(u)).toBeGreaterThan(50);
    walk(game, [u], 120);
    expect(Math.hypot(u.x - 38.5, u.y - 44.5)).toBeLessThan(0.7);
  });

  it('troops on a bridge that burns wade to the nearest shore and walk on', () => {
    const { game, a, b } = river(true);
    const G = game.world;
    const u = soldier(0, 26, 40);
    const idle = soldier(0, 32, 40);
    move(game, 0, u, 38, 40);
    // walk onto the bridge
    for (let i = 0; i < 80 && !(overWater(u.x, u.y) && u.x > 30.4); i++)
      game.step();
    expect(overWater(u.x, u.y)).toBe(true);
    G.sab.set(linkOf(game, a!, b!).key, G.t + 1000);
    recomputeNetwork();
    let wet = 0;
    walk(game, [u, idle], 120, () => {
      if (!walkable(u.x, u.y)) wet += 0.1;
    });
    expect(wet).toBeLessThan(3);
    // the one on the far end stepped onto the far bank, the one going on went round
    expect(clearAt(idle.x, idle.y)).toBeGreaterThan(0.2);
    expect(idle.x).toBeGreaterThan(32.9);
    expect(Math.hypot(u.x - 38.5, u.y - 40.5)).toBeLessThan(0.7);
  });

  it('a road blocked by troops keeps its bridge, and a foe can cross mine', () => {
    const { game, a, b } = river(true);
    const foe = soldier(1, 37, 40);
    move(game, 1, foe, 24, 40);
    expect(crosses(foe)).toBe(true);
    let cut = false;
    walk(game, [foe], 30, () => {
      cut ||= linkOf(game, a!, b!).blocked;
      expect(walkable(31.5, 40.5)).toBe(true);
    });
    // standing on my road it cut it, yet walked the bridge to the other bank
    expect(cut).toBe(true);
    expect(foe.x).toBeLessThan(25.5);
  });

  it('a bridge built while troops walk round puts them on it', () => {
    const { game } = river(false);
    const u = soldier(0, 25, 44);
    move(game, 0, u, 38, 44);
    expect(pathLen(u)).toBeGreaterThan(50);
    game.step();
    addPost('depot', 0, 26, 40);
    addPost('depot', 0, 35, 40);
    recomputeNetwork();
    relookTime(game);
    expect(crosses(u)).toBe(true);
  });

  it('on real maps every bit of a road over the water is planks: the road can be walked end to end', () => {
    let checked = 0;
    for (const seed of [1001, 1002, 1003, 42, 7]) {
      const game = createGame({ seed, headless: true, humans: {} });
      const terrain = game.map.terrain;
      const water = waterOf(terrain);
      const ok = (x: number, y: number) => dry(x, y);
      let s = seed;
      const r = (n: number) => (s = (s * 1103515245 + 12345) & 0x7fffffff) % n;
      for (let i = 0; i < 4000 && checked < 60 * (seed === 7 ? 5 : 1); i++) {
        const ax = r(MAP_W);
        const ay = r(MAP_H);
        const bx = ax + r(19) - 9;
        const by = ay + r(19) - 9;
        if (bx < 0 || by < 0 || bx >= MAP_W || by >= MAP_H) continue;
        if (!ok(ax, ay) || !ok(bx, by)) continue;
        const pts = roadRoute(
          terrain,
          [ax + 0.5, ay + 0.5],
          [bx + 0.5, by + 0.5],
        );
        const lanes = bridgeLanes(
          terrain,
          ax + 0.5,
          ay + 0.5,
          bx + 0.5,
          by + 0.5,
        );
        // every point along the road: on the walkable land, or on the planks of one of its bridges
        const onPlanks = (x: number, y: number) => {
          for (let k = 0; k < lanes.length; k += 4) {
            const [x0, y0, x1, y1] = [
              lanes[k],
              lanes[k + 1],
              lanes[k + 2],
              lanes[k + 3],
            ];
            const dx = x1 - x0;
            const dy = y1 - y0;
            const t = ((x - x0) * dx + (y - y0) * dy) / (dx * dx + dy * dy);
            if (t < 0 || t > 1) continue;
            if (Math.hypot(x0 + dx * t - x, y0 + dy * t - y) <= STRIP)
              return true;
          }
          return false;
        };
        let wet = false;
        for (let k = 1; k < pts.length; k++) {
          const [px, py] = pts[k - 1];
          const [qx, qy] = pts[k];
          const n = Math.max(1, Math.ceil(Math.hypot(qx - px, qy - py) / 0.1));
          for (let j = 0; j <= n; j++) {
            const x = px + ((qx - px) * j) / n;
            const y = py + ((qy - py) * j) / n;
            if (inField(water, x, y)) wet = true;
            const fine = clearAt(x, y) >= 0.25 || onPlanks(x, y);
            // (a road over a mountain's foot or the map's rim is a road question, not a bridge one)
            if (inField(water, x, y))
              expect(fine, `${seed} ${x},${y}`).toBe(true);
          }
        }
        if (!wet) continue;
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(100);
  });

  it('bot matches lay bridges and send troops over them', () => {
    const game = createGame({ seed: 1001, headless: true, humans: {} });
    let crossings = 0;
    let most = 0;
    for (let i = 0; i < 6000; i++) {
      game.step();
      if (i % 10) continue;
      most = Math.max(most, laneEnds().length / 4);
      for (const u of game.world.units) if (overWater(u.x, u.y)) crossings++;
    }
    expect(most).toBeGreaterThan(0);
    expect(crossings).toBeGreaterThan(0);
  });
});
