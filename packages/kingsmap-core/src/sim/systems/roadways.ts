/**
 * Roads speed troops up: within ROAD_HALF of a standing road's middle line (ways.ts; the line the
 * map draws, round the mountains and across its bridges) a unit walks ROAD_PACE times faster, and
 * the way-finding counts a stretch along it cheaper, so troops take a road when it goes their way.
 * Whose road it is does not matter, as with bridges: a foe marches faster along my roads too, which
 * makes them worth holding and worth burning. A burning road speeds no one (it is ash, its bridge is
 * gone); a road only blocked (by troops on it, or by a hostile kingdom's land) still does, like its
 * bridge: otherwise the troops fighting over it would flip its pace under their own feet every
 * network update.
 */
import { G, matchState, terrainMap } from '../state';
import { sq } from '../util/geometry';
import { bridgeStands } from './bridges';
import { findPath } from './pathfinding';
import { roadRoute } from './roads';

/** a new road this close (tiles) to the way a unit walks makes it look for a quicker one */
const NEAR = 2;

/** a unit with less than this left to walk keeps its way, tiles */
const SHORT = 6;

/** the squared distance from (x, y) to the segment (ax, ay)-(bx, by) */
function segD2(
  x: number,
  y: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
) {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((x - ax) * dx + (y - ay) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return sq(ax + dx * t - x) + sq(ay + dy * t - y);
}

/**
 * Takes in the standing roads (after the bridges, on each network update): a change makes the
 * roads' layer of the way-finding be worked out again. When a road is built next to the way a unit
 * marches, it looks again (the road may be quicker); a road gone takes no one off their way (it is
 * still walkable, only slower; a fallen bridge is updateBridges' care).
 */
export function updateRoads() {
  const now = new Set<string>();
  for (const l of G.links) if (bridgeStands(l)) now.add(l.key);
  const had = new Set(matchState.roadKeys);
  let changed = now.size !== had.size;
  const fresh: number[][] = [];
  for (const l of G.links) {
    if (!now.has(l.key) || had.has(l.key)) continue;
    changed = true;
    const pts = roadRoute(
      terrainMap,
      [l.a.x + 0.5, l.a.y + 0.5],
      [l.b.x + 0.5, l.b.y + 0.5],
    );
    for (let i = 1; i < pts.length; i++)
      fresh.push([pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]]);
  }
  matchState.roadKeys = [...now];
  if (!changed) return;
  matchState.mapRev++;
  if (!fresh.length) return;
  for (const u of G.units) {
    // a chase looks for its foe again every 1.5 s anyway
    if (u.dead || u.tgt || !u.dest || !u.path || !u.path.length) continue;
    // the way left, sampled every tile: short, or nowhere near a new road, it stays
    let left = 0;
    let close = false;
    let [x, y] = [u.x, u.y];
    for (const [px, py] of u.path) {
      const d = Math.sqrt(sq(px - x) + sq(py - y));
      const n = Math.max(1, Math.ceil(d));
      for (let i = 0; i <= n && !close; i++) {
        const qx = x + ((px - x) * i) / n;
        const qy = y + ((py - y) * i) / n;
        close = fresh.some(
          s => segD2(qx, qy, s[0], s[1], s[2], s[3]) <= NEAR * NEAR,
        );
      }
      left += d;
      [x, y] = [px, py];
    }
    if (close && left >= SHORT)
      u.path = findPath(u.x, u.y, u.dest[0], u.dest[1]);
  }
}
