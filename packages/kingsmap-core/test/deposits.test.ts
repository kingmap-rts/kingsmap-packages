// The deposits as smooth patches (KAN-169): round edges, about the ground their tiles had, the
// yields measured by them.
import { describe, expect, it } from 'vitest';
import { createGame, rules } from '../src/index';
import { Deposit, MapKind } from '@kingmap-rts/kingsmap-types';
import { sampleField } from '../src/sim/world/field';

const KINDS = [MapKind.Continent, MapKind.Archipelago, MapKind.Ridge];

describe('deposit patches (KAN-169)', () => {
  it('cover about the ground their tiles had, on every kind of map', () => {
    for (const map of KINDS)
      for (const seed of [2000, 2001]) {
        const g = createGame({ seed, headless: true, humans: {}, map });
        const d = g.map.deposits;
        const fs = rules.depositFields(d);
        rules.DEPOSIT_KINDS.forEach((kind, i) => {
          let tiles = 0;
          for (const v of d) if (v === kind) tiles++;
          let cells = 0;
          for (let y = 0; y < rules.MAP_H * 4; y++)
            for (let x = 0; x < rules.MAP_W * 4; x++)
              if (
                sampleField(fs[i], (x + 0.5) / 4, (y + 0.5) / 4) >=
                rules.DEPOSIT_EDGE
              )
                cells++;
          const share = cells / 16 / tiles;
          expect(share, `${map} ${seed} kind ${kind}`).toBeGreaterThan(0.93);
          expect(share, `${map} ${seed} kind ${kind}`).toBeLessThan(1.07);
        });
      }
  });

  it('have round edges: a lone tile is a disc, not a square', () => {
    const d = new Uint8Array(rules.MAP_W * rules.MAP_H);
    d[40 * rules.MAP_W + 60] = Deposit.Ore;
    // the middle and the middles of its sides are ore, its corners are not; a lone tile keeps a patch
    expect(rules.depositAt(d, 60.5, 40.5)).toBe(Deposit.Ore);
    expect(rules.depositAt(d, 60.5, 40.15)).toBe(Deposit.Ore);
    expect(rules.depositAt(d, 60.02, 40.02)).toBe(0);
    expect(rules.depositAt(d, 61.02, 41.02)).toBe(0);
    expect(rules.depositAt(d, 62.5, 40.5)).toBe(0);
  });

  it('a post claiming a patch gets its yield from the patch', () => {
    const g = createGame({ seed: 2000, headless: true, humans: {} });
    for (let i = 0; i < 60; i++) g.step();
    // every castle sits by ore and grain: its yields of both come in
    for (const p of g.world.players) {
      expect(p.hq.yld.ore, `seat ${p.id}`).toBeGreaterThan(0);
      expect(p.hq.yld.food, `seat ${p.id}`).toBeGreaterThan(0);
    }
  });
});
