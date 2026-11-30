import { describe, expect, it } from 'vitest';
import { createGame } from '../src/index';
import { Terrain } from '../src/sim/config/map';
import { UNITS } from '../src/sim/config/units';
import {
  bridgeMap,
  roadDist,
  roadMap,
  roadSum,
  terrainMap,
} from '../src/sim/state';
import { orderMove } from '../src/sim/systems/movement';
import { addUnit } from '../src/sim/world/entities';

/** the match's maps as open plain: no water, no roads, no bridges */
function blank() {
  const game = createGame({ seed: 1, headless: true, humans: { 0: 'a' } });
  game.world.units = [];
  terrainMap.fill(Terrain.Plain);
  bridgeMap.fill(0);
  roadMap.fill(0);
  roadSum.fill(0);
  roadDist.fill(1e6);
  return game;
}

describe("a group's pace (KAN-136)", () => {
  for (const front of [10, 20, 40])
    for (const gap of [3, 6, 15, 25])
      it(`two ${front} tiles from the spot, one ${gap} tiles behind them: nobody slows down`, () => {
        blank();
        const a = addUnit('inf', 0, 80.5 - front, 40.5);
        const b = addUnit('inf', 0, 80.5 - front, 42.5);
        const back = addUnit('inf', 0, 80.5 - front - gap, 41.5);
        orderMove([a, b, back], 80, 41, 'move');
        // everyone at full speed (0.28.0 still slowed the two in front to 0.5-0.8 of it, 0.27.0 down
        // to a third, so as to arrive with the one behind)
        expect(a.gsp).toBe(1);
        expect(b.gsp).toBe(1);
        expect(back.gsp).toBe(1);
      });

  it('a group that sets off together still arrives together', () => {
    blank();
    const us = [0, 1, 2, 3, 4, 5].map(i =>
      addUnit('inf', 0, 30.5 + (i % 3) * 1.5, 40.5 + ((i / 3) | 0) * 1.5),
    );
    orderMove(us, 50, 41, 'move');
    // the nearer ones wait a little for the farther ones
    expect(Math.min(...us.map(u => u.gsp))).toBeLessThan(1);
    expect(Math.min(...us.map(u => u.gsp))).toBeGreaterThan(0.8);
  });

  it('with a wagon along, nobody outruns the wagon, even when it is the one behind', () => {
    blank();
    const a = addUnit('inf', 0, 40.5, 40.5);
    const b = addUnit('inf', 0, 40.5, 42.5);
    const w = addUnit('wagon', 0, 10.5, 41.5);
    orderMove([a, b, w], 50, 41, 'move');
    const cap = UNITS.wagon.speed / UNITS.inf.speed;
    expect(cap).toBeLessThan(1);
    expect(a.gsp).toBeLessThanOrEqual(cap);
    expect(b.gsp).toBeLessThanOrEqual(cap);
    expect(w.gsp).toBe(1);
  });
});
