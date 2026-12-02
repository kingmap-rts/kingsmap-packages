// KAN-169: an order that was already carried out (the group stands where it put them, the goal
// across water out of reach) is not given again by the bots: each such order searched a whole
// island for every unit, over and over.
import { describe, expect, it } from 'vitest';
import { createGame } from '../src/index';
import { blankMap } from './support/blank';
import { addUnit } from '../src/sim/world/entities';
import { marchedTo } from '../src/sim/systems/movement';
import type { Unit } from '../src/sim/world/types';

function setUp(paint?: (x: number, y: number) => boolean) {
  const game = createGame({ seed: 1, headless: true, humans: { 0: 'a' } });
  blankMap(game, paint);
  // nobody else on the map: no bots hiring and sending troops at the group
  game.world.buildings = game.world.buildings.filter(b => b.owner === 0);
  for (const p of game.world.players) p.bot = false;
  const us: Unit[] = [];
  for (let i = 0; i < 6; i++) {
    const u = addUnit('inf', 0, 20.5 + (i % 3), 40.5 + ((i / 3) | 0));
    u.supplied = true;
    us.push(u);
  }
  return { game, us };
}
const order = (
  game: ReturnType<typeof setUp>['game'],
  us: Unit[],
  x: number,
  y: number,
) => game.apply(0, { t: 'move', ids: us.map(u => u.id), x, y, mode: 'move' });
const run = (game: ReturnType<typeof setUp>['game'], s: number) => {
  for (let i = 0; i < s * 10; i++) game.step();
};

describe('orders already carried out (KAN-169)', () => {
  it('marchedTo: true once the group stands where an order to a goal out of reach put it', () => {
    // the goal on an island in a wide lake
    const { game, us } = setUp(
      (x, y) =>
        x >= 30 &&
        x <= 70 &&
        y >= 20 &&
        y <= 60 &&
        !(x >= 48 && x <= 52 && y >= 38 && y <= 42),
    );
    order(game, us, 50.5, 40.5);
    expect(us.some(u => marchedTo(u, 50.5, 40.5))).toBe(false);
    run(game, 60);
    for (const u of us) {
      expect(u.dead, `unit ${u.id} hp ${u.hp} at ${u.x},${u.y}`).toBeFalsy();
      expect(marchedTo(u, 50.5, 40.5)).toBe(true);
    }
    // a new goal: not marched to
    expect(marchedTo(us[0], 10.5, 10.5)).toBe(false);
  });
});
