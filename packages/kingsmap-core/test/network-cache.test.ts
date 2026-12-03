// The road network and the land are worked out again every 0.4 s (KAN-90): when nothing that
// shapes them changed, the land is not measured again and the roads' cuts through foreign land are
// remembered. What the world holds afterwards must be what working it all out afresh gives.
import { describe, expect, it } from 'vitest';
import { MapKind } from '@kingmap-rts/kingsmap-types';
import { createGame, type Game } from '../src/index';
import { computeTerritory, recomputeNetwork } from '../src/sim/systems/network';
import { sites } from '../src/sim/state';

/** what the network and the land put into the world */
function picture(game: Game) {
  const w = game.world;
  return JSON.stringify({
    claims: w.claims,
    links: w.links.map(l => [l.key, l.owner, l.blocked]),
    posts: w.buildings
      .filter(b => !b.dead)
      .map(b => [b.id, b.linked, b.hop, b.yld]),
    sites: sites.map(s => [s.owner, s.dep]),
    players: w.players.map(p => [p.tiles, p.land, p.cap, p.labor]),
    supplied: w.units.map(u => [u.id, u.supplied, u.supBy]),
  });
}

describe('the network worked out again with nothing changed (KAN-90)', () => {
  for (const map of [MapKind.Continent, MapKind.Archipelago])
    it(`${map}: the same as worked out afresh`, () => {
      const game = createGame({ seed: 1234, map, headless: true, humans: {} });
      for (let i = 0; i < 3000; i++) game.step();
      // twice in a row: the second time from what the first remembered
      recomputeNetwork();
      const once = picture(game);
      const m1 = JSON.stringify(computeTerritory());
      recomputeNetwork();
      expect(picture(game)).toBe(once);
      expect(JSON.stringify(computeTerritory())).toBe(m1);
      // a restored copy is a new world: worked out in full, it comes to the very same
      const snap = game.snapshot();
      game.restore(snap);
      recomputeNetwork();
      expect(picture(game)).toBe(once);
      expect(JSON.stringify(computeTerritory())).toBe(m1);
    }, 120_000);
});
