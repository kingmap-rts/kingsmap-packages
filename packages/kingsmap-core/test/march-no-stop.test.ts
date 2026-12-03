// A unit on a long march never stands still before it gets there (KAN-198): no search for its way,
// no "stuck" rule and no unit it meets holds it up for a second. Two units walking at each other
// step round each other, foes too (raiders on their way to a road, an army sent past the enemy's
// on a move order): pushed straight apart, each undid the other's step until one of them looked for
// its way again two seconds later.
import { describe, expect, it } from 'vitest';
import { MapKind } from '@kingmap-rts/kingsmap-types';
import { createGame } from '../src/index';
import { MAP_H, MAP_W } from '../src/sim/config/map';
import { UNITS } from '../src/sim/config/units';
import { blankMap } from './support/blank';
import { addUnit } from '../src/sim/world/entities';
import type { Unit } from '../src/sim/world/types';

function plain() {
  const game = createGame({
    seed: 1,
    headless: true,
    humans: { 0: 'a', 1: 'b' },
  });
  blankMap(game);
  game.world.buildings = game.world.buildings.filter(
    b => b.type === 'hq' && b.owner < 2,
  );
  game.world.units = [];
  for (const p of game.world.players) p.bot = false;
  return game;
}

/** the longest run of ticks the unit stood still while still on its way */
function longestStand(
  game: ReturnType<typeof plain>,
  us: Unit[],
  seconds: number,
) {
  const at = us.map(u => [u.x, u.y]);
  const run = us.map(() => 0);
  let most = 0;
  for (let i = 0; i < seconds * 10; i++) {
    for (const u of us) {
      u.hp = u.maxhp;
      u.supplied = true;
    }
    game.step();
    us.forEach((u, k) => {
      const going = !!(u.path && u.path.length);
      const moved = Math.hypot(u.x - at[k][0], u.y - at[k][1]);
      at[k] = [u.x, u.y];
      run[k] = going && moved < 1e-3 ? run[k] + 1 : 0;
      most = Math.max(most, run[k]);
    });
    if (us.every(u => !(u.path && u.path.length))) break;
  }
  return most;
}

describe('a long march never stands still (KAN-198)', () => {
  for (const kind of ['raid', 'inf'] as const)
    it(`a ${kind} meeting a foe walking the other way steps round it`, () => {
      const game = plain();
      const ours = addUnit(kind, 0, 30.5, 40.5);
      const theirs = addUnit(kind, 1, 70.5, 40.5);
      game.apply(0, {
        t: 'move',
        ids: [ours.id],
        x: 80.5,
        y: 40.5,
        mode: 'move',
      });
      game.apply(1, {
        t: 'move',
        ids: [theirs.id],
        x: 20.5,
        y: 40.5,
        mode: 'move',
      });
      expect(longestStand(game, [ours, theirs], 90)).toBeLessThan(3);
      expect(ours.x).toBeGreaterThan(78);
      expect(theirs.x).toBeLessThan(23);
    });

  it('two of ours walking at each other step round each other', () => {
    const game = plain();
    const a = addUnit('inf', 0, 30.5, 40.5);
    const b = addUnit('inf', 0, 70.5, 40.5);
    a.solo = b.solo = true;
    game.apply(0, { t: 'move', ids: [a.id], x: 80.5, y: 40.5, mode: 'move' });
    game.apply(0, { t: 'move', ids: [b.id], x: 20.5, y: 40.5, mode: 'move' });
    expect(longestStand(game, [a, b], 90)).toBeLessThan(3);
  });

  it('after a long order on a generated map, the start army keeps its pace (and so do its soldiers)', () => {
    let slow = 0;
    for (const [map, seed, dir] of [
      [MapKind.Continent, 1, 0],
      [MapKind.Continent, 2, 3],
      [MapKind.Archipelago, 3, 5],
      [MapKind.Ridge, 4, 6],
    ] as const) {
      const game = createGame({
        seed,
        map,
        headless: true,
        humans: { 0: 'me' },
      });
      const G = game.world;
      for (let i = 0; i < 30; i++) game.step();
      const us = G.units.filter(
        u =>
          u.owner === 0 &&
          !u.dead &&
          u.type !== 'wagon' &&
          u.type !== 'builder',
      );
      const hq = G.players[0].hq;
      const gx = Math.max(
        3,
        Math.min(MAP_W - 3, hq.x + [35, 0, -35, 0, 25, -25, 25, -25][dir]),
      );
      const gy = Math.max(
        3,
        Math.min(MAP_H - 3, hq.y + [0, 35, 0, -35, 25, 25, -25, -25][dir]),
      );
      game.apply(0, {
        t: 'move',
        ids: us.map(u => u.id),
        x: gx,
        y: gy,
        mode: 'move',
      });
      const at = new Map(
        us.map(u => [
          u.id,
          [u.x, u.y, ...(u.sol ?? []).flatMap(s => [s.x, s.y])],
        ]),
      );
      // the first 4 s after the order, when the stop was seen
      for (let i = 0; i < 40; i++) {
        game.step();
        for (const u of us) {
          const was = at.get(u.id)!;
          const now = [u.x, u.y, ...(u.sol ?? []).flatMap(s => [s.x, s.y])];
          at.set(u.id, now);
          const pace = UNITS[u.type].speed * u.gsp * 0.1;
          const on =
            !!u.end && Math.hypot(u.x - u.end[0], u.y - u.end[1]) > 1.5;
          if (!on || u.tgt || now.length !== was.length) continue;
          for (let k = 0; k < now.length; k += 2)
            if (
              Math.hypot(now[k] - was[k], now[k + 1] - was[k + 1]) <
              pace * 0.3
            )
              slow++;
        }
      }
    }
    expect(slow).toBe(0);
  });
});
