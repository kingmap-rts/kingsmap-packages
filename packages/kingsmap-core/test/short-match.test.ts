// A short match (0.5): the share of the land to hold and the seconds to hold it are smaller; the
// victory check uses the match's own numbers.
import { describe, expect, it } from 'vitest';
import { createGame, rules } from '../src/index';
import { dominationTick } from '../src/sim/systems/victory';

describe('short match', () => {
  it('a full match keeps the rules’ numbers, a short one its own', () => {
    const full = createGame({ seed: 7, headless: true, humans: {} });
    expect(full.world.winShare).toBeUndefined();
    const short = createGame({
      seed: 7,
      headless: true,
      humans: {},
      short: true,
    });
    expect(short.world.winShare).toBe(rules.SHORT_SHARE);
    expect(short.world.winHold).toBe(rules.SHORT_HOLD);
    expect(rules.SHORT_SHARE).toBeLessThan(rules.DOMINATION_SHARE);
  });

  it('holding the short share for the short time wins', () => {
    const g = createGame({ seed: 7, headless: true, humans: {}, short: true });
    const p = g.world.players[3];
    g.step(); // makes this match the active one
    // seat 3 just over the short line, the others far below (the victory check alone)
    for (const q of g.world.players)
      q.land = q === p ? rules.SHORT_SHARE + 0.01 : 0.05;
    for (let i = 0; i < (rules.SHORT_HOLD - 1) / 0.5; i++) dominationTick(0.5);
    expect(g.world.over).toBe(false);
    for (let i = 0; i < 4 && !g.world.over; i++) dominationTick(0.5);
    expect(g.world.over).toBe(true);
    expect(g.world.winner).toBe(3);
  });
});
