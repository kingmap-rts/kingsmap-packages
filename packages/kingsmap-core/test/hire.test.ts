import { describe, expect, it } from 'vitest';
import { createGame, type Game } from '../src/index';
import { HIRE_DIRS } from '../src/sim/commands/build';

const start = () =>
  createGame({ seed: 21, headless: true, humans: { 0: 'a' } });
function hire(game: Game, n: number) {
  const G = game.world;
  const p = G.players[0];
  p.res.wood = p.res.steel = p.res.food = 5000;
  p.pop = 300;
  p.labor = 0;
  const before = new Set(G.units.map(u => u.id));
  for (let i = 0; i < n; i++)
    expect(game.apply(0, { t: 'train', type: 'inf' })).toBeNull();
  return G.units.filter(u => u.owner === 0 && !before.has(u.id));
}

describe('hiring (KAN-17: new troops stand in front of the building)', () => {
  it('a hired unit appears below the castle on screen, not behind it', () => {
    const game = start();
    const hq = game.world.players[0].hq;
    const [u] = hire(game, 1);
    // (KAN-169: the castle's x, y is its centre; troops appear outside its footprint, in front)
    expect(u.y).toBeGreaterThan(hq.y + 1);
    expect(Math.abs(u.x - hq.x)).toBeLessThan(1);
  });

  it('the first ten hires all stand in the two rows in front of it', () => {
    const game = start();
    const hq = game.world.players[0].hq;
    for (const u of hire(game, 10)) {
      expect(u.y).toBeGreaterThan(hq.y + 1);
      expect(u.y).toBeLessThan(hq.y + 3.5);
    }
  });

  it('every way round the building is still tried, the front ones first', () => {
    expect(HIRE_DIRS[0]).toEqual([0, 1]);
    // to the right and the left of the front in turn, all of them unit vectors
    for (const [x, y] of HIRE_DIRS) expect(Math.hypot(x, y)).toBeCloseTo(1, 9);
    expect(HIRE_DIRS.slice(0, 5).every(([, dy]) => dy > 0)).toBe(true);
    expect(HIRE_DIRS[1][0]).toBeCloseTo(-HIRE_DIRS[2][0], 9);
    expect(HIRE_DIRS[HIRE_DIRS.length - 1]).toEqual([0, -1]);
  });
});
