import { describe, expect, it } from 'vitest';
import { createGame, type Game } from '../src/index';
import { Terrain } from '../src/sim/config/map';
import {
  bridgeMap,
  roadDist,
  roadMap,
  roadSum,
  terrainMap,
} from '../src/sim/state';
import { addUnit } from '../src/sim/world/entities';
import type { Unit } from '../src/sim/world/types';

/**
 * KAN-136: a click near troops standing in their ranks was taken for "the spot they stand on" (any
 * place within the ranks' reach, about 4 tiles for one soldier) and did nothing. Only an order to
 * the very tile of their last one leaves them be (KAN-57).
 */
function standing(n: number): { game: Game; us: Unit[] } {
  const game = createGame({ seed: 1, headless: true, humans: { 0: 'a' } });
  game.world.units = [];
  terrainMap.fill(Terrain.Plain);
  bridgeMap.fill(0);
  roadMap.fill(0);
  roadSum.fill(0);
  roadDist.fill(1e6);
  const us = Array.from({ length: n }, (_, i) => {
    const u = addUnit('inf', 0, 40.5 + (i % 3), 40.5 + ((i / 3) | 0));
    u.supplied = true;
    return u;
  });
  move(game, us, 50, 40);
  run(game, us, 20);
  return { game, us };
}
const move = (game: Game, us: Unit[], x: number, y: number) =>
  game.apply(0, { t: 'move', ids: us.map(u => u.id), x, y, mode: 'move' });
function run(game: Game, us: Unit[], seconds: number) {
  for (let i = 0; i < seconds * 10; i++) {
    for (const u of us) u.hp = u.maxhp;
    game.step();
  }
}

describe('orders near standing troops (KAN-136)', () => {
  for (const n of [1, 3, 8])
    for (const d of [1, 2, 4])
      it(`${n} standing, sent ${d} tiles off: they go`, () => {
        const { game, us } = standing(n);
        expect(us.every(u => !(u.path && u.path.length))).toBe(true);
        const ends = us.map(u => u.end!.join());
        const near = () =>
          Math.min(...us.map(u => Math.hypot(u.x - 50.5, u.y - 40.5 - d)));
        move(game, us, 50, 40 + d);
        // the order is taken: every unit gets a new place (it was ignored)
        expect(us.every((u, i) => u.end!.join() !== ends[i])).toBe(true);
        run(game, us, 10);
        // and the ranks stand round the new spot, the front rank on it
        expect(near()).toBeLessThan(0.6);
      });

  it('sent to the same tile again, nobody moves', () => {
    const { game, us } = standing(8);
    const at = us.map(u => [u.x, u.y]);
    move(game, us, 50, 40);
    run(game, us, 5);
    for (const [i, u] of us.entries())
      expect(Math.hypot(u.x - at[i][0], u.y - at[i][1])).toBeLessThan(0.1);
  });
});
