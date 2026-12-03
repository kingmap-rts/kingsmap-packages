// KAN-53: a bridge is narrower than a squad, so troops on it walk its middle line in single file and
// nobody ends up over the water beside the planks: squads of every size, mates passing each other,
// and a fight in the middle of a bridge.
import { describe, expect, it } from 'vitest';
import { createGame, rules, type Game } from '../src/index';
import type { Unit, UnitType } from '../src/sim/world/types';
import { Terrain } from '../src/sim/config/map';
import { addUnit } from '../src/sim/world/entities';
import { recomputeNetwork } from '../src/sim/systems/network';
import { bridgeLanes } from '../src/sim/systems/roads';
import { matchState, terrainMap } from '../src/sim/state';
import { STRIP } from '../src/sim/systems/bridges';
import { terrainChanged, walkable } from '../src/sim/world/terrain';
import { addPost } from './support/post';
import { offGround } from './support/ground';

const { MAP_W } = rules;

/** the half width of the planks the map draws, tiles */
const PLANKS = 0.4;

/**
 * Open plain with a river 3 tiles wide down x = 30..32 (y = 10..69); castles of seats 0 (20,40)
 * and 1 (70,40); seat 0's posts at `a` and `b` on both banks, so their road crosses on a bridge.
 */
/** the random stream the bank's fight starts from */
const DRAWS = 2;

function river(a: [number, number], b: [number, number], draws?: number) {
  const game = createGame({
    seed: 11,
    headless: true,
    humans: { 0: 'me', 1: 'foe' },
  });
  const G = game.world;
  for (const bd of G.buildings)
    if (bd.type !== 'hq' || bd.owner > 1) bd.dead = true;
  for (const u of G.units) u.dead = true;
  for (const p of G.players) if (p.id > 1) p.alive = false;
  for (let k = 0; k < terrainMap.length; k++) terrainMap[k] = Terrain.Plain;
  for (let y = 10; y < 70; y++)
    for (let x = 30; x <= 32; x++) terrainMap[y * MAP_W + x] = Terrain.Water;
  terrainChanged();
  if (draws !== undefined) matchState.rng = draws;
  G.players[0].hq.x = 20.5;
  G.players[0].hq.y = 40.5;
  G.players[1].hq.x = 70.5;
  G.players[1].hq.y = 40.5;
  addPost('depot', 0, a[0], a[1]);
  addPost('depot', 0, b[0], b[1]);
  recomputeNetwork();
  const lanes = bridgeLanes(
    terrainMap,
    a[0] + 0.5,
    a[1] + 0.5,
    b[0] + 0.5,
    b[1] + 0.5,
  );
  expect(lanes.length).toBe(4);
  return { game, lane: [...lanes] as [number, number, number, number] };
}

const squad = (
  owner: number,
  x: number,
  y: number,
  n: number,
  type: UnitType = 'inf',
) => {
  const u = addUnit(type, owner, x + 0.5, y + 0.5);
  u.n = n;
  u.hp = u.maxhp = u.mhp * n;
  u.supplied = true;
  return u;
};

/** distance from (x, y) to the segment of the lane, tiles */
function offLane([x0, y0, x1, y1]: number[], x: number, y: number) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const t = Math.max(
    0,
    Math.min(1, ((x - x0) * dx + (y - y0) * dy) / (dx * dx + dy * dy)),
  );
  return Math.hypot(x - x0 - dx * t, y - y0 - dy * t);
}

/** off the land itself: over the water (on a bridge's planks, or in the water) */
const overWater = (u: Unit) => offGround(u.x, u.y);

/**
 * Steps the match `secs` seconds; every tick, every live unit over the water must stand on a bridge
 * within `room` of its middle line. Returns the farthest any unit over the water got from it.
 */
function watch(
  game: Game,
  lane: number[],
  secs: number,
  room: number,
  keep?: Unit[],
) {
  let worst = 0;
  for (let i = 0; i < secs * 10; i++) {
    for (const u of keep || []) u.supplied = true;
    game.step();
    for (const u of game.world.units) {
      if (u.dead || !overWater(u)) continue;
      if (!walkable(u.x, u.y)) expect.fail(`unit ${u.id} in the water`);
      const d = offLane(lane, u.x, u.y);
      worst = Math.max(worst, d);
      if (d > room)
        expect.fail(
          `unit ${u.id} (${u.n}) ${d.toFixed(2)} off the bridge's middle at ${u.x.toFixed(2)},${u.y.toFixed(2)}`,
        );
    }
  }
  return worst;
}

/** over the water a unit's centre stays on the planks: within STRIP of the middle line (KAN-169) */
const ROOM = STRIP + 1e-9;

describe('bridge lanes (KAN-53)', () => {
  for (const [name, a, b] of [
    ['straight', [26, 40], [35, 40]],
    ['slanting', [27, 38], [35, 42]],
  ] as [string, [number, number], [number, number]][])
    it(`squads of 1 to 5 and a heavy squad cross a ${name} bridge on its middle line`, () => {
      const { game, lane } = river(a, b);
      const us = [
        squad(0, 23, a[1] - 1, 5),
        squad(0, 22, a[1], 3),
        squad(0, 23, a[1] + 1, 1),
        squad(0, 21, a[1] + 1, 2),
        squad(0, 20, a[1] - 1, 3, 'golem'),
      ];
      game.apply(0, {
        t: 'move',
        ids: us.map(u => u.id),
        x: 40 + 0.5,
        y: b[1] + 0.5,
        mode: 'move',
      });
      watch(game, lane, 50, ROOM, us);
      // everyone is over (the bridge is the way: the river's ends are 30 tiles off)
      for (const u of us) expect(u.x).toBeGreaterThan(36);
      expect(ROOM).toBeLessThan(PLANKS);
    });

  it('mates crossing the other way pass each other on the bridge', () => {
    const { game, lane } = river([26, 40], [35, 40]);
    const east = squad(0, 23, 40, 5);
    const west = squad(0, 38, 40, 5);
    game.apply(0, {
      t: 'move',
      ids: [east.id],
      x: 40 + 0.5,
      y: 40 + 0.5,
      mode: 'move',
    });
    game.apply(0, {
      t: 'move',
      ids: [west.id],
      x: 22 + 0.5,
      y: 40 + 0.5,
      mode: 'move',
    });
    watch(game, lane, 40, ROOM, [east, west]);
    expect(east.x).toBeGreaterThan(37);
    expect(west.x).toBeLessThan(25);
  });

  it('a fight in the middle of a bridge keeps both squads on its middle line', () => {
    const { game, lane } = river([26, 40], [35, 40]);
    const ours = squad(0, 27, 40, 5);
    const foe = squad(1, 35, 40, 5);
    game.apply(0, {
      t: 'move',
      ids: [ours.id],
      x: 40 + 0.5,
      y: 40 + 0.5,
      mode: 'amove',
    });
    game.apply(1, {
      t: 'move',
      ids: [foe.id],
      x: 22 + 0.5,
      y: 40 + 0.5,
      mode: 'amove',
    });
    let met = false;
    for (let s = 0; s < 60 && !(ours.dead || foe.dead); s++) {
      watch(game, lane, 1, ROOM, [ours, foe]);
      if (ours.tgt === foe.id && overWater(ours)) met = true;
    }
    expect(met).toBe(true);
    expect(ours.dead || foe.dead).toBe(true);
  });
});

/**
 * KAN-154: a bridge is stepped on and off at its two ends only. A bridge running along a shore:
 * water x = 30..36, y = 38..45 (the river's south bank from y = 46), a strip of land y = 38,
 * x = 31..35 right beside the planks (mountains north of it, water at its ends), the road of seat 0
 * between posts (29, 39) and (37, 39) on the bridge along y = 39.5 (one tile row of planks).
 */
function shore() {
  const game = createGame({
    seed: 12,
    headless: true,
    humans: { 0: 'me', 1: 'foe' },
  });
  const G = game.world;
  for (const bd of G.buildings)
    if (bd.type !== 'hq' || bd.owner > 1) bd.dead = true;
  for (const u of G.units) u.dead = true;
  for (const p of G.players) if (p.id > 1) p.alive = false;
  for (let k = 0; k < terrainMap.length; k++) terrainMap[k] = Terrain.Plain;
  for (let y = 38; y <= 45; y++)
    for (let x = 30; x <= 36; x++) terrainMap[y * MAP_W + x] = Terrain.Water;
  for (let x = 31; x <= 35; x++) terrainMap[38 * MAP_W + x] = Terrain.Plain;
  for (let y = 20; y < 38; y++)
    for (let x = 30; x <= 36; x++) terrainMap[y * MAP_W + x] = Terrain.Mountain;
  terrainChanged();
  G.players[0].hq.x = 20.5;
  G.players[0].hq.y = 40.5;
  G.players[1].hq.x = 70.5;
  G.players[1].hq.y = 40.5;
  addPost('depot', 0, 29, 39);
  addPost('depot', 0, 37, 39);
  recomputeNetwork();
  const lanes = bridgeLanes(terrainMap, 29.5, 39.5, 37.5, 39.5);
  expect(lanes.length).toBe(4);
  // the planks along y = 39.5, the strip of land along y = 38.5, and no ground between them
  for (const x of [31.5, 33.5, 35.5]) {
    expect(walkable(x, 39.5)).toBe(true);
    let land = false;
    for (let y = 38; y < 38.9; y += 0.05) land ||= walkable(x, y);
    expect(land).toBe(true);
    expect(walkable(x, 39)).toBe(false);
  }
  return { game, lane: [...lanes] as [number, number, number, number] };
}

/** off the land itself (on the planks or in the water) */
const wet = (x: number, y: number) => offGround(x, y);

/**
 * Steps the match `secs` seconds and watches every unit and soldier: whoever steps from the land
 * onto a bridge's water (or back) does it at an end, from a point on its line beyond the water
 * (x <= 30 or x >= 37 here, within `reach` of y = 39.5); nobody stands in the water off a bridge,
 * and nobody over a bridge's water stands farther than `room` off its middle line.
 */
function watchEnds(
  game: Game,
  lane: number[],
  secs: number,
  room: number,
  keep: Unit[] = [],
  each?: () => void,
) {
  const was = new Map<object, [number, number]>();
  for (let i = 0; i < secs * 10; i++) {
    for (const u of keep) u.supplied = true;
    game.step();
    for (const u of game.world.units) {
      if (u.dead) continue;
      const bodies: { x: number; y: number }[] = [u, ...(u.sol || [])];
      for (const b of bodies) {
        const prev = was.get(b);
        was.set(b, [b.x, b.y]);
        if (!wet(b.x, b.y)) continue;
        if (!walkable(b.x, b.y))
          expect.fail(`a body of unit ${u.id} in the water at ${b.x},${b.y}`);
        const d = offLane(lane, b.x, b.y);
        if (d > room)
          expect.fail(
            `a body of unit ${u.id} ${d.toFixed(2)} off the planks' middle at ${b.x.toFixed(2)},${b.y.toFixed(2)}`,
          );
        if (prev && !wet(prev[0], prev[1])) {
          const [px, py] = prev;
          if ((px > 30 && px < 37) || Math.abs(py - 39.5) > 1)
            expect.fail(
              `a body of unit ${u.id} climbed on the planks from the side, from ${px.toFixed(2)},${py.toFixed(2)}`,
            );
        }
      }
    }
    each?.();
  }
}

describe('bridges are walked on and off at their ends (KAN-154)', () => {
  it('nobody climbs on the planks from the land beside them', () => {
    const { game, lane } = shore();
    // squads and lone soldiers on the strip right beside the planks, sent across the bridge: there
    // is no way on from the strip, so they stay on it
    const us = [squad(0, 32, 38, 5), squad(0, 34, 38, 1)];
    game.apply(0, {
      t: 'move',
      ids: us.map(u => u.id),
      x: 44 + 0.5,
      y: 39 + 0.5,
      mode: 'move',
    });
    watchEnds(game, lane, 20, ROOM, us);
    for (const u of us) {
      expect(u.y).toBeLessThan(39);
      for (const s of u.sol!) expect(wet(s.x, s.y)).toBe(false);
    }
  });

  it('a squad goes over a bridge along a shore by its ends only', () => {
    const { game, lane } = shore();
    const us = [squad(0, 24, 37, 5), squad(0, 23, 41, 3)];
    game.apply(0, {
      t: 'move',
      ids: us.map(u => u.id),
      x: 44 + 0.5,
      y: 39 + 0.5,
      mode: 'move',
    });
    watchEnds(game, lane, 40, ROOM, us);
    for (const u of us) expect(u.x).toBeGreaterThan(38);
  });

  it('a squad sent to the middle of the planks gets there by an end, not from the strip beside', () => {
    const { game, lane } = shore();
    const u = squad(0, 28, 37, 3);
    game.apply(0, {
      t: 'move',
      ids: [u.id],
      x: 33 + 0.5,
      y: 39 + 0.5,
      mode: 'move',
    });
    watchEnds(game, lane, 25, ROOM, [u]);
    // (a place in the ranks on the planks moves to the land, KAN-59: the strip cannot be got at)
    expect(u.x < 30 || u.x > 37).toBe(true);
  });
});

describe('fights on a bridge (KAN-154)', () => {
  /** swinging soldiers of each seat this tick */
  const swinging = (game: Game, seat: number) => {
    let n = 0;
    for (const u of game.world.units)
      if (!u.dead && u.owner === seat)
        for (const s of u.sol || []) if (s.sw >= 0) n++;
    return n;
  };

  it('two columns meeting in the middle of a bridge fight head to head, nobody over the water', () => {
    const { game, lane } = river([26, 40], [35, 40]);
    const ours = squad(0, 27, 40, 5);
    const foe = squad(1, 35, 40, 5);
    game.apply(0, {
      t: 'move',
      ids: [ours.id],
      x: 40 + 0.5,
      y: 40 + 0.5,
      mode: 'amove',
    });
    game.apply(1, {
      t: 'move',
      ids: [foe.id],
      x: 22 + 0.5,
      y: 40 + 0.5,
      mode: 'amove',
    });
    let most = [0, 0];
    let mid = 0;
    let blows = 0;
    for (let s = 0; s < 80 && !(ours.dead || foe.dead); s++) {
      watch(game, lane, 1, ROOM, [ours, foe]);
      for (const u of [ours, foe])
        for (const sol of u.sol || [])
          if (wet(sol.x, sol.y) && offLane(lane, sol.x, sol.y) > ROOM)
            expect.fail(
              `a soldier ${offLane(lane, sol.x, sol.y)} off the planks`,
            );
      const a = swinging(game, 0);
      const b = swinging(game, 1);
      most = [Math.max(most[0], a), Math.max(most[1], b)];
      if (a + b) blows++;
      if (overWater(ours) && overWater(foe) && ours.tgt === foe.id) mid++;
    }
    expect(mid).toBeGreaterThan(0);
    expect(blows).toBeGreaterThan(0);
    expect(most[0]).toBeLessThanOrEqual(1);
    expect(most[1]).toBeLessThanOrEqual(1);
    expect(ours.dead || foe.dead).toBe(true);
  });

  it('every soldier of the columns stays on the planks every tick of the fight', () => {
    const { game, lane } = river([27, 38], [35, 42]);
    const ours = squad(0, 28, 38, 5);
    const foe = squad(1, 35, 42, 5);
    game.apply(0, {
      t: 'move',
      ids: [ours.id],
      x: 40 + 0.5,
      y: 42 + 0.5,
      mode: 'amove',
    });
    game.apply(1, {
      t: 'move',
      ids: [foe.id],
      x: 22 + 0.5,
      y: 38 + 0.5,
      mode: 'amove',
    });
    let most = 0;
    for (let i = 0; i < 800 && !(ours.dead || foe.dead); i++) {
      game.step();
      for (const u of [ours, foe])
        for (const s of u.sol || []) {
          if (!wet(s.x, s.y)) continue;
          if (!walkable(s.x, s.y)) expect.fail('a soldier in the water');
          most = Math.max(most, offLane(lane, s.x, s.y));
        }
    }
    expect(most).toBeLessThanOrEqual(ROOM);
  });

  it('a squad holding the bank at the end of a bridge meets the column with its whole front', () => {
    // (the fight's draws for the blows set, whatever the map's making drew before: with some the
    // column's head falls before the bank's second blade swings)
    const { game, lane } = river([26, 40], [35, 40], DRAWS);
    // ours stands on the west bank at the bridge's end, facing it; the foe comes over the bridge
    const ours = squad(0, 28, 40, 5);
    ours.hx = 1;
    ours.hy = 0;
    const foe = squad(1, 36, 40, 5);
    game.apply(1, {
      t: 'move',
      ids: [foe.id],
      x: 22 + 0.5,
      y: 40 + 0.5,
      mode: 'amove',
    });
    let most = [0, 0];
    for (let s = 0; s < 80 && !(ours.dead || foe.dead); s++) {
      watch(game, lane, 1, ROOM, [ours, foe]);
      most = [
        Math.max(most[0], swinging(game, 0)),
        Math.max(most[1], swinging(game, 1)),
      ];
    }
    // the bank's front strikes with more than one blade, the column's head with one
    expect(most[0]).toBeGreaterThan(1);
    expect(most[1]).toBeLessThanOrEqual(2);
    // holding the bridge pays: the column falls
    expect(foe.dead).toBe(true);
    expect(ours.dead).toBeFalsy();
  });
});

describe('stepping onto a bridge is a walk, not a jump (KAN-154)', () => {
  for (const [name, a, b, from, to] of [
    ['straight, from along the bank', [26, 40], [35, 40], [29, 30], [38, 42]],
    [
      'straight, from the bank downstream',
      [26, 40],
      [35, 40],
      [29, 50],
      [38, 38],
    ],
    ['slanting, at an angle', [27, 38], [35, 42], [25, 30], [40, 45]],
  ] as [string, number[], number[], number[], number[]][])
    it(`nobody is pulled onto the planks in one tick (${name})`, () => {
      const { game } = river(a as [number, number], b as [number, number]);
      const us = [
        squad(0, from[0], from[1], 5),
        squad(0, from[0] - 1, from[1] - 1, 3),
      ];
      game.apply(0, {
        t: 'move',
        ids: us.map(u => u.id),
        x: to[0] + 0.5,
        y: to[1] + 0.5,
        mode: 'move',
      });
      const was = new Map<object, [number, number]>();
      let most = 0;
      for (let i = 0; i < 300; i++) {
        for (const u of us) u.supplied = true;
        game.step();
        for (const u of us)
          for (const body of [u, ...u.sol!]) {
            const p = was.get(body);
            if (p)
              most = Math.max(most, Math.hypot(body.x - p[0], body.y - p[1]));
            was.set(body, [body.x, body.y]);
          }
      }
      // everyone got over
      for (const u of us) expect(u.x).toBeGreaterThan(34);
      // a tick's step: a soldier's pace (1.6 × the squad's), nothing more
      expect(most).toBeLessThan(0.25);
    });
});
