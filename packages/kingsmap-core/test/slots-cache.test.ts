import { describe, it, expect } from 'vitest';
import { MapKind } from '@kingmap-rts/kingsmap-types';
import { createGame } from '../src/index';
import { G } from '../src/sim/state';
import { slotsFlat, slotsOf } from '../src/sim/systems/soldiers';

describe('the places in the ranks, kept per squad (KAN-185)', () => {
  it('are what working them out afresh gives, tick after tick', () => {
    let kept = 0;
    for (const kind of [MapKind.Continent, MapKind.Archipelago]) {
      const game = createGame({
        seed: 4200,
        headless: true,
        humans: {},
        map: kind,
      });
      game.prepare();
      for (let i = 0; i < 3 * 600; i++) {
        game.step();
        if (i % 37) continue;
        game.hash(); // activates the match again
        for (const u of G.units) {
          if (u.dead || !u.sol) continue;
          const n = u.sol.length;
          const a = slotsFlat(u, n);
          const b = slotsFlat(u, n);
          if (a === b) kept++;
          // a copy of the squad is a squad never seen: its places are worked out afresh
          const fresh = slotsFlat({ ...u }, n);
          expect(Array.from(a)).toEqual(Array.from(fresh));
          expect(slotsOf(u, n)).toEqual(
            Array.from({ length: Math.max(1, n) }, (_, k) => [
              fresh[k * 2],
              fresh[k * 2 + 1],
            ]),
          );
        }
      }
    }
    expect(kept).toBeGreaterThan(100);
  });
});
