import { describe, expect, it } from 'vitest';
import { createGame, type Game } from '../src/index';
import { Terrain } from '../src/sim/config/map';
import {
  REACH,
  SOLDIER_R,
  SPLASH_EDGE,
  SPLASH_R,
  WIND,
} from '../src/sim/config/soldiers';
import { addUnit } from '../src/sim/world/entities';
import {
  blast,
  reconcile,
  slotsOf,
  soldiersOf,
  stepSoldiers,
  woundUnit,
} from '../src/sim/systems/soldiers';
import { formSquads, unsquad } from '../src/sim/systems/squads';
import { terrainMap } from '../src/sim/state';
import { MAP_W } from '../src/sim/config/map';
import type { Unit } from '../src/sim/world/types';

/** an empty plain with two seats, nothing else */
function field(): Game {
  const game = createGame({
    seed: 3,
    headless: true,
    humans: { 0: 'a', 1: 'b' },
  });
  const G = game.world;
  game.map.terrain.fill(Terrain.Plain);
  G.units = [];
  G.convoys = [];
  G.buildings = [];
  G.links = [];
  G.byId.clear();
  for (const p of G.players) {
    (p as { hq: unknown }).hq = null;
    if (p.id > 1) p.alive = false;
  }
  return game;
}

function squad(owner: number, x: number, y: number, n = 5): Unit {
  const u = addUnit('inf', owner, x, y);
  u.n = n;
  u.hp = u.maxhp = u.mhp * n;
  return u;
}

function step(game: Game, n = 1) {
  for (let i = 0; i < n; i++) {
    game.world.netT = 1e9;
    for (const u of game.world.units) {
      u.supplied = true;
      u.ammo = 99;
    }
    game.step();
  }
}

describe('soldier-level melee (core 0.32)', () => {
  it('a squad gets one soldier per head, each in his place, sharing its health', () => {
    field();
    const u = squad(0, 40.5, 40.5);
    const sol = soldiersOf(u);
    expect(sol).toHaveLength(5);
    expect(new Set(sol.map(s => s.k)).size).toBe(5);
    const spots = slotsOf(u, 5);
    sol.forEach((s, i) => {
      expect(s.x).toBeCloseTo(spots[i][0]);
      expect(s.y).toBeCloseTo(spots[i][1]);
      expect(s.hp).toBeCloseTo(u.mhp);
    });
  });

  it('a blow from afar hits the nearest soldier; the one it kills falls alone', () => {
    field();
    const u = squad(1, 40.5, 40.5);
    const sol = soldiersOf(u);
    const near = sol.reduce((a, b) => (b.x < a.x ? b : a));
    // from the west: the westmost soldier takes it all
    woundUnit(u, u.mhp * 0.6, 0, 30, near.y);
    expect(near.hp).toBeCloseTo(u.mhp * 0.4);
    expect(u.n).toBe(5);
    woundUnit(u, u.mhp * 0.5, 0, 30, near.y);
    // he fell, the rest of the blow went to the next nearest
    expect(u.n).toBe(4);
    expect(u.sol!.includes(near)).toBe(false);
    expect(u.hp).toBeCloseTo(u.mhp * 3.9);
  });

  it('healing tops up the most wounded soldier first, never past his full health', () => {
    field();
    const u = squad(0, 40.5, 40.5);
    const sol = soldiersOf(u);
    sol[2].hp = 10;
    sol[3].hp = 50;
    u.hp = sol.reduce((a, s) => a + s.hp, 0) + 45;
    reconcile(u);
    expect(sol[2].hp).toBeCloseTo(55);
    expect(sol[3].hp).toBeCloseTo(50);
  });

  it('a swing lands only if the foe is still within reach when the blade comes down', () => {
    const game = field();
    const a = squad(0, 40.5, 40.5, 1);
    const b = squad(1, 41.1, 40.5, 1);
    a.tgt = b.id;
    const sa = soldiersOf(a)[0];
    const sb = soldiersOf(b)[0];
    // the swing starts with the foe in reach
    stepSoldiers(0.1);
    expect(sa.sw).toBeGreaterThanOrEqual(0);
    // he steps back out of reach before it comes down
    sb.x = sa.x + REACH + SOLDIER_R + 0.2;
    const hp = sb.hp;
    for (let t = 0; t < WIND + 0.15; t += 0.1) {
      game.world.t += 0.1;
      // (he keeps out of reach)
      sb.x = sa.x + REACH + SOLDIER_R + 0.2;
      stepSoldiers(0.1);
    }
    expect(sb.hp).toBe(hp);
    expect(sb.hit).toBe(-9);
  });

  it('two squads of five fight it out soldier by soldier: wounds, misses, and the loser falls', () => {
    const game = field();
    const a = squad(0, 57.5, 40.5);
    const b = squad(1, 63.5, 40.5);
    game.apply(0, { t: 'attack', ids: [a.id], target: b.id });
    game.apply(1, { t: 'attack', ids: [b.id], target: a.id });
    let swings = 0;
    let hits = 0;
    const seen = new Map<string, number>();
    for (let i = 0; i < 400 && !a.dead && !b.dead; i++) {
      step(game);
      for (const u of [a, b])
        for (const s of u.sol ?? []) {
          const key = u.id + ':' + s.k;
          if (s.sw >= 0 && seen.get(key) !== s.sw) {
            seen.set(key, s.sw);
            swings++;
          }
          if (s.hit === game.world.t) hits++;
        }
      // the head count and health are the soldiers'
      for (const u of [a, b])
        if (!u.dead) {
          expect(u.n).toBe(u.sol!.length);
          expect(u.hp).toBeCloseTo(u.sol!.reduce((t, s) => t + s.hp, 0));
        }
    }
    expect(a.dead || b.dead).toBe(true);
    expect(swings).toBeGreaterThan(40);
    // most blows land, some miss
    expect(hits).toBeGreaterThan(swings * 0.6);
    expect(hits).toBeLessThan(swings);
  });

  it('soldiers who join a squad walk over as they stand; unsquad leaves each with his own health', () => {
    const game = field();
    const p = game.world.players[0];
    const a = squad(0, 40.5, 40.5, 2);
    const b = squad(0, 41.5, 40.5, 2);
    step(game);
    const wounded = soldiersOf(a)[0];
    wounded.hp = 30;
    a.hp = soldiersOf(a).reduce((t, s) => t + s.hp, 0);
    formSquads(p, [a.id, b.id]);
    for (let i = 0; i < 50; i++) step(game);
    const big = [a, b].find(u => !u.dead)!;
    expect(big.n).toBe(4);
    // (wounds heal a little at rest meanwhile: still far from full)
    expect(big.sol!.some(s => s.hp < 60)).toBe(true);
    unsquad(p, [big.id]);
    const lone = game.world.units.filter(u => !u.dead && u.owner === 0);
    expect(lone).toHaveLength(4);
    expect(lone.some(u => u.hp < 60)).toBe(true);
    for (const u of lone) expect(u.sol).toHaveLength(1);
  });

  it('a soldier walled off by a mountain his squad went round rejoins it, he never stays behind', () => {
    const game = field();
    const G = game.world;
    for (let y = 30; y <= 44; y++)
      for (let x = 40; x <= 41; x++)
        terrainMap[y * MAP_W + x] = Terrain.Mountain;
    const u = squad(0, 37.5, 37.5);
    game.apply(0, { t: 'move', ids: [u.id], x: 44, y: 37, mode: 'move' });
    let worst = 0;
    for (let i = 0; i < 200; i++) {
      step(game);
      const spots = slotsOf(u, u.sol!.length);
      u.sol!.forEach((s, j) => {
        worst = Math.max(
          worst,
          Math.hypot(s.x - spots[j][0], s.y - spots[j][1]),
        );
      });
    }
    // (before: one soldier stood 6 tiles behind the mountain until he was put back by fiat)
    expect(worst).toBeLessThan(1.5);
    void G;
  });

  it('a catapult stone hurts every foe soldier near where it lands, not allies (KAN-142)', () => {
    field();
    const target = squad(1, 44.5, 40.5);
    const near = squad(1, 44.5, 41.4);
    const far = squad(1, 48.5, 40.5);
    const mate = squad(0, 45.4, 40.5);
    for (const u of [target, near, far, mate]) soldiersOf(u);
    const hp = [target.hp, near.hp, far.hp, mate.hp];
    // a stone of seat 0 landing on the target's centre
    blast(target.x, target.y, SPLASH_R, 20, SPLASH_EDGE, 0);
    expect(target.hp).toBeLessThan(hp[0]);
    // its neighbour within the blast is hurt too, less; the one far off and our own are not
    expect(near.hp).toBeLessThan(hp[1]);
    expect(hp[1] - near.hp).toBeLessThan(hp[0] - target.hp);
    expect(far.hp).toBe(hp[2]);
    expect(mate.hp).toBe(hp[3]);
    // the one right under the stone takes the whole blow, one at the edge half of it
    const under = target.sol!.reduce((a, b) =>
      Math.hypot(a.x - target.x, a.y - target.y) <
      Math.hypot(b.x - target.x, b.y - target.y)
        ? a
        : b,
    );
    expect(target.mhp - under.hp).toBeGreaterThan(20 * SPLASH_EDGE);
  });

  it('a catapult on a squad blasts it (its stones no longer pick one target soldier)', () => {
    const game = field();
    const cat = addUnit('siege', 0, 40.5, 40.5);
    cat.n = 3;
    cat.hp = cat.maxhp = cat.mhp * 3;
    const target = squad(1, 44.5, 40.5);
    game.apply(0, { t: 'attack', ids: [cat.id], target: target.id });
    const hp = target.hp;
    for (let i = 0; i < 60; i++) {
      game.world.netT = 1e9;
      for (const u of game.world.units) u.supplied = true;
      target.tgt = 0;
      target.path = null;
      game.step();
    }
    expect(target.hp).toBeLessThan(hp);
    // more than one of its soldiers took the stones
    expect(target.sol!.filter(s => s.hp < target.mhp).length).toBeGreaterThan(
      1,
    );
  });
});
