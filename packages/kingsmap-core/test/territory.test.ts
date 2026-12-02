import { describe, expect, it } from 'vitest';
import { createGame, rules } from '../src/index';
import { computeTerritory } from '../src/sim/systems/network';
import { addBuilding } from '../src/sim/world/entities';

const { MAP_W } = rules;

describe('territory', () => {
  it('a new post never takes land that already belongs to another kingdom', () => {
    const game = createGame({ seed: 5, headless: true, humans: { 0: 'me' } });
    const G = game.world;
    const h1 = G.players[1].hq;
    // the land sampled at every tile's middle (KAN-169: the land itself is circles)
    const ownBy = (o: number) => {
      const s = new Set<number>();
      for (let k = 0; k < rules.TILES; k++)
        if (
          rules.ownerAt(G, (k % MAP_W) + 0.5, Math.floor(k / MAP_W) + 0.5) === o
        )
          s.add(k);
      return s;
    };
    const before = ownBy(1);
    // an enemy post right next to kingdom 1's castle, already in the network
    const b = addBuilding('depot', 0, h1.x + 9, h1.y);
    b.linked = true;
    computeTerritory();
    const after = ownBy(1);
    for (const k of before)
      expect(
        after.has(k),
        `tile ${k % MAP_W},${Math.floor(k / MAP_W)} stayed with its owner`,
      ).toBe(true);
    // the new post still gets the free land around it
    expect(
      [...ownBy(0)].some(
        k =>
          Math.abs((k % MAP_W) - (h1.x + 12)) < 2 &&
          Math.abs(Math.floor(k / MAP_W) - h1.y) < 2,
      ),
    ).toBe(true);
  });

  it('the older post keeps its land when the newer one is the neighbour', () => {
    const game = createGame({ seed: 8, headless: true, humans: { 0: 'me' } });
    const G = game.world;
    const h = G.players[2].hq;
    const a = addBuilding('depot', 3, h.x + 20, h.y);
    a.linked = true;
    computeTerritory();
    const mid = h.x + 16;
    const o1 = rules.ownerAt(G, mid + 0.5, h.y + 0.5);
    const b = addBuilding('depot', 4, h.x + 14, h.y);
    b.linked = true;
    computeTerritory();
    expect(rules.ownerAt(G, mid + 0.5, h.y + 0.5)).toBe(o1);
  });

  it("a realm's border is its circles: a post's land is a true disc round its centre", () => {
    const game = createGame({ seed: 8, headless: true, humans: { 0: 'me' } });
    const G = game.world;
    const h = G.players[0].hq;
    computeTerritory();
    // the castle's claim: radius sqrt(8² + 0.5) round the middle of its tile
    const r = Math.sqrt(64 + 0.5);
    const cx = h.x + 0.5;
    const cy = h.y + 0.5;
    for (let a = 0; a < 64; a++) {
      const ux = Math.cos((a / 64) * Math.PI * 2);
      const uy = Math.sin((a / 64) * Math.PI * 2);
      const inside = rules.ownerAt(
        G,
        cx + ux * (r - 0.02),
        cy + uy * (r - 0.02),
      );
      const outside = rules.ownerAt(
        G,
        cx + ux * (r + 0.02),
        cy + uy * (r + 0.02),
      );
      // (another realm's older land may cut it; nobody else's land lies round a castle at the start)
      expect(inside).toBe(0);
      expect(outside).not.toBe(0);
      // and the depth the map draws the border by crosses zero right there
      expect(
        Math.abs(rules.claimDepth(G.claims, 0, cx + ux * r, cy + uy * r)),
      ).toBeLessThan(1e-9);
    }
  });
});
