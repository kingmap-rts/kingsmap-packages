// The network update looks at the units along each road and round each post through units filed
// by buckets once an update (KAN-184): the same units, in the same order, as walking all of them.
import { describe, expect, it } from 'vitest';
import { createGame } from '../src/index';
import { G } from '../src/sim/state';
import { UnitBuckets } from '../src/sim/systems/unitBuckets';
import { linkBlocked } from '../src/sim/systems/network';

describe('units by buckets (KAN-184)', () => {
  it('give every unit of a box, in G.units order, and the same road cuts', () => {
    const game = createGame({ seed: 1234, headless: true, humans: {} });
    let boxes = 0;
    let links = 0;
    for (let round = 0; round < 6; round++) {
      for (let i = 0; i < 2000; i++) game.step();
      const ub = new UnitBuckets();
      // boxes round every road and post: what a walk over all units keeps, the buckets give
      for (const l of G.links) {
        const x0 = Math.min(l.a.x, l.b.x) - 1.2;
        const x1 = Math.max(l.a.x, l.b.x) + 1.2;
        const y0 = Math.min(l.a.y, l.b.y) - 1.2;
        const y1 = Math.max(l.a.y, l.b.y) + 1.2;
        const all: number[] = [];
        G.units.forEach((u, i) => {
          if (!u.dead && u.x >= x0 && u.x <= x1 && u.y >= y0 && u.y <= y1)
            all.push(i);
        });
        const near = ub.along(l.a.x, l.a.y, l.b.x, l.b.y, 1.2).filter(i => {
          const u = G.units[i];
          return u.x >= x0 && u.x <= x1 && u.y >= y0 && u.y <= y1;
        });
        expect(near).toEqual(all);
        boxes++;
        const whole = { ...linkBlocked(l.a, l.b, l.owner) };
        expect({ ...linkBlocked(l.a, l.b, l.owner, ub) }).toEqual(whole);
        links++;
      }
    }
    expect(boxes).toBeGreaterThan(100);
    expect(links).toBeGreaterThan(100);
  }, 300_000);
});
