import { describe, expect, it } from 'vitest';
import {
  army100,
  army40,
  field,
  measure,
  squad,
  standing,
  step,
} from './support/army-clash';

/**
 * KAN-144: squads behind the front walk round their own troops to a free foe or a free side of one,
 * and squads already fighting are never shoved by those passing by. The numbers before the change
 * (core 0.30.0, the same scenes) are in the comments.
 */
describe('back squads reach the fight (KAN-144)', () => {
  it('40 v 40: nine in ten squads strike within 9 s of the first clash, fighters hold their ground', () => {
    const s = measure(army40(3), 40);
    // before: 10.1 s, and 365 shoves of squads standing in a fight (soldier-level melee, core 0.32:
    // wounds spread over the soldiers, the front squads live longer and the last ones wait about
    // 1.5 s more for a free foe than with 0.31's 7 s)
    expect(s.p90).toBeLessThan(9);
    expect(s.never).toBe(0);
    expect(s.shoves).toBeLessThan(20);
    // nobody dashes: a squad walks 0.135 tiles a tick
    expect(s.jumpMax).toBeLessThan(0.19);
  });

  it('100 v 100: nine in ten squads strike within 10 s, every squad strikes, fighters hold their ground', () => {
    const s = measure(army100(3), 40);
    // before: 15.4 s, one squad never reached a foe, 730 shoves, a 0.43-tile jump (soldier-level
    // melee, core 0.32: the front holds longer, nine in ten in about 9 s)
    expect(s.p90).toBeLessThan(10);
    expect(s.never).toBe(0);
    expect(s.shoves).toBeLessThan(60);
    expect(s.jumpMax).toBeLessThan(0.19);
  });
});

describe('a squad fighting holds its ground (KAN-144)', () => {
  it('a column of its own troops marching through it walks round it, it does not move', () => {
    const game = field();
    const fighter = squad(0, 40, 40);
    const foe = squad(1, 40, 39);
    // unbreakable: the fight lasts the whole test
    fighter.maxhp = fighter.hp = foe.maxhp = foe.hp = 1e6;
    for (let i = 0; i < 20; i++) step(game);
    expect(standing(game, fighter)).toBe(true);
    // three squads of ours march straight through the fighter, across the line of its fight
    const column = [squad(0, 36, 40), squad(0, 35, 40.6), squad(0, 34, 39.4)];
    game.apply(0, {
      t: 'move',
      ids: column.map(u => u.id),
      x: 46,
      y: 40,
      mode: 'move',
    });
    const x0 = fighter.x;
    const y0 = fighter.y;
    let moved = 0;
    for (let i = 0; i < 150; i++) {
      const [px, py] = [fighter.x, fighter.y];
      for (const u of [fighter, foe]) u.hp = u.maxhp;
      step(game);
      moved += Math.hypot(fighter.x - px, fighter.y - py);
    }
    expect(moved).toBeLessThan(0.05);
    expect(Math.hypot(fighter.x - x0, fighter.y - y0)).toBeLessThan(0.05);
    // and the column got past it
    for (const u of column)
      expect(Math.hypot(u.x - 46.5, u.y - 40.5)).toBeLessThan(2.5);
  });
});
