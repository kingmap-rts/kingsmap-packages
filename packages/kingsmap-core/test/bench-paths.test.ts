import { describe, expect, it } from 'vitest';
import { createGame, type Game } from '../src/index';
import type { Unit } from '../src/sim/world/types';
import { addUnit } from '../src/sim/world/entities';
import { walkable } from '../src/sim/world/terrain';
import { orderMove } from '../src/sim/systems/movement';
import { searchStats } from '../src/sim/systems/pathfinding';

/**
 * Not a check of the rules: times group orders and counts the tiles A* expands for them, so a
 * change to path finding can be measured (KAN-136). Seed 7: a big lake in the south-west.
 */
function army(game: Game, n: number, x0: number, y0: number): Unit[] {
  const us: Unit[] = [];
  for (let k = 0; us.length < n && k < 2000; k++) {
    const x = x0 + (k % 9) - 4;
    const y = y0 + (((k / 9) | 0) % 9) - 4;
    if (walkable(x, y)) us.push(addUnit('inf', 0, x + 0.5, y + 0.5));
  }
  return us;
}

/** name, the army's middle (x, y), the target (x, y) */
const ORDERS: [string, number, number, number, number][] = [
  // from the land east of the lake to the land south-west of it
  ['round the lake', 37, 64, 5, 71],
  // from the land north of the lake across the neck at (7,62)-(8,63) to the land south of it
  ['across the neck', 6, 55, 9, 69],
  // over open ground in the middle of the map
  ['open ground', 60, 40, 80, 30],
];

describe('path benchmark', () => {
  for (const [name, x0, y0, tx, ty] of ORDERS)
    it(`${name}: 40 units, tiles expanded and ms per order`, () => {
      const n = 40;
      const game = createGame({ seed: 7, headless: true, humans: { 0: 'a' } });
      const us = army(game, n, x0, y0);
      expect(us.length).toBe(n);
      orderMove(us, tx, ty, 'move'); // warm-up
      const runs = 10;
      searchStats.expanded = 0;
      searchStats.settled = 0;
      const t0 = performance.now();
      for (let i = 0; i < runs; i++) orderMove(us, tx, ty, 'move');
      const ms = (performance.now() - t0) / runs;
      const exp = searchStats.expanded / runs;
      const set = searchStats.settled / runs;
      const len = us.reduce((a, u) => a + (u.path ? u.path.length : 0), 0) / n;
      console.log(
        `${name}: ${exp.toFixed(0)} tiles expanded, ${set.toFixed(0)} settled by the field, ${ms.toFixed(2)} ms, mean path ${len.toFixed(1)}`,
      );
      expect(us.every(u => u.path && u.path.length)).toBe(true);
    });
});
