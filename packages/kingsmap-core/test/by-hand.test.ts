import { describe, it, expect } from 'vitest';
import { createGame } from '../src/index';
import { G } from '../src/sim/state';
import { buildingAt, footprintsRev } from '../src/sim/world/footprints';
import { linkRoute } from '../src/sim/systems/roadTravel';
import { roadRoute } from '../src/sim/systems/roads';
import { terrainMap } from '../src/sim/state';

describe('what Game no longer works out again on every entry (KAN-181)', () => {
  it('a building moved, felled or swapped by hand is filed again on the next call', () => {
    const game = createGame({ seed: 77, headless: true, humans: {} });
    game.prepare();
    for (let i = 0; i < 300; i++) game.step();
    game.hash();
    const b = G.buildings.find(x => !x.dead && x.type !== 'hq')!;
    const [x0, y0] = [b.x, b.y];
    expect(buildingAt(x0, y0)).toBe(b);
    const rev = footprintsRev();
    // a call that changes nothing keeps the revision
    game.hash();
    expect(footprintsRev()).toBe(rev);
    // moved by hand, as the sandbox does
    b.x += 1;
    game.hash();
    expect(footprintsRev()).not.toBe(rev);
    b.x = x0 + 30;
    game.hash();
    expect(buildingAt(x0, y0)).not.toBe(b);
    expect(buildingAt(b.x, b.y)).toBe(b);
    // felled by hand
    b.dead = true;
    game.hash();
    expect(buildingAt(b.x, b.y)).toBe(null);
    // swapped for a copy in place
    b.dead = false;
    b.x = x0;
    const copy = { ...b };
    G.buildings[G.buildings.indexOf(b)] = copy;
    game.hash();
    expect(buildingAt(x0, y0)).toBe(copy);
  });

  it("a link's route is the one roadRoute gives, kept until the routes are forgotten", () => {
    const game = createGame({ seed: 78, headless: true, humans: {} });
    game.prepare();
    for (let i = 0; i < 1800; i++) game.step();
    game.hash();
    expect(G.links.length).toBeGreaterThan(0);
    for (const l of G.links) {
      const r = linkRoute(l);
      expect(linkRoute(l)).toBe(r);
      expect(r).toBe(roadRoute(terrainMap, [l.a.x, l.a.y], [l.b.x, l.b.y]));
    }
  });
});
