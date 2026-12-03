// The roads' graph for the way-finding is kept from one change of the roads to the next (KAN-183):
// the walk of every mesh piece to the nearest road grows from the last one, and what does not
// change is not worked out again. It must be the graph a build from nothing gives: the same nodes,
// the same neighbours in the same order, the same costs and walks, number for number.
import { describe, expect, it } from 'vitest';
import { MapKind } from '@kingmap-rts/kingsmap-types';
import { createGame } from '../src/index';
import { freshWays, ways } from '../src/sim/systems/ways';
import { matchState } from '../src/sim/state';

const picture = (w: ReturnType<typeof ways>) =>
  JSON.stringify({
    x: w.x,
    y: w.y,
    poly: w.poly,
    next: w.next,
    cost: w.cost,
    seg: w.seg,
    segFrom: [...w.segFrom],
    segIds: [...w.segIds],
    roadDist: [...w.roadDist],
    laneNodes: w.laneNodes,
    landNodes: w.landNodes,
  });

describe("the roads' graph kept from change to change (KAN-183)", () => {
  for (const map of [MapKind.Continent, MapKind.Archipelago])
    it(`${map}: the same as built from nothing, after every change`, () => {
      const game = createGame({ seed: 777, map, headless: true, humans: {} });
      let rev = matchState.mapRev;
      let checked = 0;
      for (let i = 0; i < 9000; i++) {
        game.step();
        if (matchState.mapRev === rev || i % 7) continue;
        rev = matchState.mapRev;
        const a = JSON.parse(picture(ways()));
        const b = JSON.parse(picture(freshWays()));
        for (const k of Object.keys(a))
          if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) {
            const ia = a[k].findIndex(
              (v: unknown, j: number) =>
                JSON.stringify(v) !== JSON.stringify(b[k][j]),
            );
            throw new Error(
              `${map} tick ${i} field ${k} differs at ${ia}: ${JSON.stringify(a[k][ia])} vs ${JSON.stringify(b[k][ia])} (len ${a[k].length}/${b[k].length})`,
            );
          }
        checked++;
      }
      expect(checked).toBeGreaterThan(20);
    }, 600_000);
});
