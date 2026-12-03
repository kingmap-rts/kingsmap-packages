import { describe, it, expect } from 'vitest';
import { MapKind } from '@kingmap-rts/kingsmap-types';
import { createGame } from '../src/index';
import { G } from '../src/sim/state';
import type { Building } from '../src/sim/world/types';
import { buildingAcross, footprint } from '../src/sim/world/footprints';
import { sq } from '../src/sim/util/geometry';
import { MAP_H, MAP_W } from '../src/sim/config/map';

/** how often two buildings were cut at the same t (the first in G.buildings wins) */
let tied = 0;

/** buildingAcross as it was before the bucket look (KAN-180): every building in turn */
function acrossAll(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  pad: number,
  skip?: ReadonlySet<Building>,
): { b: Building; t: number } | null {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let best: { b: Building; t: number } | null = null;
  for (const b of G.buildings) {
    if (b.dead || skip?.has(b)) continue;
    const r = footprint(b) + pad;
    if (sq(ax - b.x) + sq(ay - b.y) < r * r) continue;
    let t = l2 ? ((b.x - ax) * dx + (b.y - ay) * dy) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    if (sq(ax + dx * t - b.x) + sq(ay + dy * t - b.y) >= r * r) continue;
    if (best && t === best.t) tied++;
    if (!best || t < best.t) best = { b, t };
  }
  return best;
}

function lcg(seed: number) {
  let s = seed;
  return () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
}

describe('buildingAcross by buckets (KAN-180)', () => {
  it('finds what a walk over every building finds, on every map kind', () => {
    let hits = 0;
    for (const kind of Object.values(MapKind)) {
      const game = createGame({
        seed: 4100,
        headless: true,
        humans: {},
        map: kind,
      });
      game.prepare();
      // let the bots build for a few minutes (and fight: some buildings fall)
      for (let i = 0; i < 4 * 600; i++) game.step();
      game.hash(); // activates the match again
      const bs = G.buildings.filter(b => !b.dead);
      expect(bs.length).toBeGreaterThan(10);
      const r = lcg(kind.length * 7919);
      for (let k = 0; k < 3000; k++) {
        let ax = r() * MAP_W;
        let ay = r() * MAP_H;
        let bx = r() * MAP_W;
        let by = r() * MAP_H;
        const mode = k % 4;
        // mode 0: anywhere to anywhere
        if (mode !== 0) {
          // short bits round a building, as a walker or a blade sees it
          const b = bs[Math.floor(r() * bs.length)];
          const s = mode === 1 ? 3 : mode === 2 ? 8 : 20;
          ax = b.x + (r() - 0.5) * s;
          ay = b.y + (r() - 0.5) * s;
          bx = mode === 3 ? b.x * 2 - ax : b.x + (r() - 0.5) * s;
          by = mode === 3 ? b.y * 2 - ay : b.y + (r() - 0.5) * s;
        }
        if (k % 97 === 0) [bx, by] = [ax, ay]; // a point
        const pad = [0, 0.25, 0.4, 1, 2, 3][k % 6];
        const skip =
          k % 5 === 0 ? new Set(bs.filter(() => r() < 0.3)) : undefined;
        const want = acrossAll(ax, ay, bx, by, pad, skip);
        const got = buildingAcross(ax, ay, bx, by, pad, skip);
        expect(got?.b.id, `${kind} #${k}`).toBe(want?.b.id);
        expect(got?.t).toBe(want?.t);
        if (want) hits++;
      }
      // and ties on purpose: a bit from afar ending between two buildings near each other, both
      // padded footprints holding its end (t = 1 for both; the first in G.buildings wins)
      for (const b of bs) {
        const c = bs.find(o => o !== b && sq(o.x - b.x) + sq(o.y - b.y) < 16);
        if (!c) continue;
        const mx = (b.x + c.x) / 2;
        const my = (b.y + c.y) / 2;
        const l = Math.sqrt(sq(c.x - b.x) + sq(c.y - b.y));
        // from 12 tiles off, square to the line between them
        const ax = mx - ((c.y - b.y) / l) * 12;
        const ay = my + ((c.x - b.x) / l) * 12;
        if (ax < 0 || ay < 0 || ax >= MAP_W || ay >= MAP_H) continue;
        const want = acrossAll(ax, ay, mx, my, 3);
        const got = buildingAcross(ax, ay, mx, my, 3);
        expect(got?.b.id, `${kind} tie by #${b.id}`).toBe(want?.b.id);
        expect(got?.t).toBe(want?.t);
      }
    }
    expect(hits).toBeGreaterThan(1000);
    // ties do happen (a bit ending inside two padded footprints: t = 1 for both)
    expect(tied).toBeGreaterThan(0);
  });
});
