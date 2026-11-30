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
  it('a unit far behind does not hold the ones in front to a crawl', () => {
    blank();
    // two soldiers near the spot, one far back
    const a = addUnit('inf', 0, 40.5, 40.5);
    const b = addUnit('inf', 0, 40.5, 42.5);
    const far = addUnit('inf', 0, 10.5, 41.5);
    orderMove([a, b, far], 50, 41, 'move');
    // everyone at full speed (they used to walk at a third of it, so as to arrive with the one behind)
    expect(a.gsp).toBe(1);
    expect(b.gsp).toBe(1);
    expect(far.gsp).toBe(1);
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
