/** Building posts, specialising them and hiring troops. */
import { ownerAt } from '../world/territory';
import type {
  Building,
  BuildingType,
  Cost,
  GameMessage,
  LedgerSink,
  Player,
  SpecType,
  Unit,
  UnitType,
} from '../world/types';
import {
  ARCHERS_MAX,
  ARCHER_COST,
  ARCHER_HP,
  BUILD_GAP,
  FOOTPRINT,
  POST_CLEAR,
  POST_SPECS,
  SITE_ROOM,
} from '../config/buildings';
import { COLORS } from '../config/map';
import { UNITS } from '../config/units';
import {
  buildCost,
  hasPerk,
  roadLength,
  unitCost,
  unitUnlocked,
} from '../modifiers';
import { G, sites } from '../state';
import { hostile } from '../systems/diplomacy';
import { dist, inBounds } from '../util/geometry';
import { rand } from '../util/rng';
import { addBuilding, addUnit, canHire, isDepot } from '../world/entities';
import { logEvent, msg } from '../world/events';
import { clearAt, dry, onLand } from '../world/terrain';
import {
  buildingAt,
  buildingsChanged,
  clearRound,
  footprint,
} from '../world/footprints';
import { spend } from '../ledger';

export function canAfford(p: Player, c: Cost) {
  return (
    p.res.wood >= (c.wood || 0) &&
    p.res.steel >= (c.steel || 0) &&
    p.res.food >= (c.food || 0)
  );
}

export function pay(p: Player, c: Cost, on: LedgerSink = 'build') {
  p.res.wood -= c.wood || 0;
  p.res.steel -= c.steel || 0;
  p.res.food -= c.food || 0;
  spend(p.id, 'wood', on, c.wood || 0);
  spend(p.id, 'steel', on, c.steel || 0);
  spend(p.id, 'food', on, c.food || 0);
}

export function buildCheck(
  p: Player,
  type: BuildingType,
  x: number,
  y: number,
): GameMessage | null {
  if (!inBounds(x, y)) return msg('error.offMap');
  // on the land, by a shore or a range but not on them (KAN-169: no tiles; KAN-216: the centre
  // POST_CLEAR from the edge, not the whole footprint, which kept posts far off the coast), and a
  // post's centre on a dry tile too: the smooth coast may run past a tile coded water, and a post
  // there would stand in the water the map paints from the tiles (KAN-213)
  const fp = type === 'hq' ? FOOTPRINT.hq : FOOTPRINT.depot;
  if (clearAt(x, y) < (type === 'hq' ? fp : POST_CLEAR))
    return msg('error.notBuildable');
  if (type !== 'hq' && !dry(Math.floor(x), Math.floor(y)))
    return msg('error.notBuildable');
  // clear of the other buildings' footprints, with room to pass between
  if (buildingAt(x, y, fp + BUILD_GAP)) return msg('error.tileTaken');
  for (const st of sites)
    if (dist(st.x + 0.5, st.y + 0.5, x, y) < fp + SITE_ROOM)
      return msg('error.siteHere', { site: st.type });
  const own = ownerAt(G, x, y);
  if (own !== -1 && own !== p.id)
    return hostile(p.id, own) ? msg('error.enemyLand') : msg('error.allyLand');
  let ok = false;
  let tooClose = false;
  for (const b of G.buildings) {
    if (b.dead || b.owner !== p.id || !isDepot(b)) continue;
    const d = dist(b.x, b.y, x, y);
    if (d < 3) tooClose = true;
    if (b.linked && d <= roadLength(p)) ok = true;
  }
  if (tooClose) return msg('error.tooClose');
  if (!ok) return msg('error.tooFar', { max: roadLength(p) });
  if (!canAfford(p, buildCost(p, type))) return msg('error.noResources');
  if (p.pop < 3) return msg('error.noSettlers');
  return null;
}

export function build(
  p: Player,
  type: BuildingType,
  x: number,
  y: number,
): GameMessage | null {
  const e = buildCheck(p, type, x, y);
  if (e) return e;
  pay(p, buildCost(p, type));
  p.pop -= 3;
  p.stats.built++;
  logEvent('build', p.id, { x, y });
  const b = addBuilding(type, p.id, x, y);
  // the trees round it are cut (KAN-169)
  clearRound(b);
  G.netT = 0;
  b.linked = true;
  return null;
}

export function specialize(
  p: Player,
  b: Building | undefined,
  s: SpecType,
): GameMessage | null {
  if (!b || b.dead || b.owner !== p.id || b.type !== 'depot' || b.spec)
    return msg('error.notAllowed');
  if (!b.linked) return msg('error.postCut');
  if (!canAfford(p, POST_SPECS[s])) return msg('error.noResources');
  pay(p, POST_SPECS[s]);
  b.spec = s;
  // its footprint grows with what it becomes: refiled, and the ground round it cleared wider
  buildingsChanged();
  clearRound(b);
  p.stats.specs++;
  p.stats[s]++;
  logEvent('spec', p.id, { s });
  if (s === 'fort') {
    const m = hasPerk(p, 'walls') ? 1.3 : 1;
    b.maxhp = 700 * m;
    b.hp += 700 * m - 320;
    b.arch = 1;
  }
  G.fx.push({
    x: b.x,
    y: b.y,
    t: 0,
    dur: 0.8,
    r: 1.3,
    color: COLORS[p.id],
  });
  G.netT = 0;
  return null;
}

/** which archer table a building uses: a fort's, the castle's, or none (it holds no archers) */
export const archerKind = (b: Building): 'fort' | 'hq' | null =>
  b.type === 'hq' ? 'hq' : b.spec === 'fort' ? 'fort' : null;

/** what the next archer of this fort or castle costs, or null when it holds no more */
export function archerCost(
  b: Building,
): { wood: number; steel: number } | null {
  const k = archerKind(b);
  const n = b.arch || 1;
  return k && n < ARCHERS_MAX ? ARCHER_COST[k][n - 1] : null;
}

/** add an archer to our fort or castle (KAN-30): one more arrow a volley, and stronger walls */
export function arm(p: Player, b: Building | undefined): GameMessage | null {
  if (!b || b.dead || b.owner !== p.id || b.kind !== 'b')
    return msg('error.notAllowed');
  const k = archerKind(b);
  const cost = archerCost(b);
  if (!k || !cost) return msg('error.notAllowed');
  if (!b.linked) return msg('error.postCut');
  if (!canAfford(p, cost)) return msg('error.noResources');
  pay(p, cost);
  b.arch = (b.arch || 1) + 1;
  const hp = ARCHER_HP[k] * (k === 'fort' && hasPerk(p, 'walls') ? 1.3 : 1);
  b.maxhp += hp;
  b.hp += hp;
  logEvent('arm', p.id, { n: b.arch });
  G.fx.push({
    x: b.x,
    y: b.y,
    t: 0,
    dur: 0.8,
    r: 1.3,
    color: COLORS[p.id],
  });
  return null;
}

/**
 * where a hired unit appears around its building (KAN-169: points, not tiles): on rings outside its
 * footprint, first in front of it (below it on the map, where its picture, drawn up from its foot,
 * never covers it), then round to its sides and back. Unit vectors, front first.
 */
export const HIRE_DIRS: readonly (readonly [number, number])[] = (() => {
  const out: [number, number][] = [[0, 1]];
  // alternately right and left of the front, a twelfth of a turn at a time (no trigonometry: the
  // sines and cosines of 30° steps, exact enough and the same everywhere)
  const c = [1, 0.8660254037844386, 0.5, 0, -0.5, -0.8660254037844386, -1];
  const s = [0, 0.5, 0.8660254037844386, 1, 0.8660254037844386, 0.5, 0];
  for (let k = 1; k < 7; k++) {
    out.push([s[k], c[k]]);
    if (k < 6) out.push([-s[k], c[k]]);
  }
  return out;
})();

/** the rings hired units appear on: this far beyond the building's footprint, tiles */
const HIRE_RINGS = [0.7, 1.4, 2.1, 2.8];

export function train(
  p: Player,
  type: UnitType,
  at: Building | null | undefined,
): Unit | GameMessage {
  const S = UNITS[type];
  if (!unitUnlocked(p, type)) return msg('error.otherPath');
  const cost = unitCost(p, type);
  if (!canAfford(p, cost)) return msg('error.noResources');
  if (p.pop < (S.pop || 1)) return msg('error.noPeople');
  const d =
    at && !at.dead && at.linked && at.owner === p.id && canHire(at) ? at : p.hq;
  if (!d || d.dead) return msg('error.noCastle');
  const fp = footprint(d);
  for (const ring of HIRE_RINGS)
    for (const [ux, uy] of HIRE_DIRS) {
      const x = d.x + ux * (fp + ring);
      const y = d.y + uy * (fp + ring);
      // ground troops stand on, off every footprint
      if (!onLand(x, y, 0.1) || buildingAt(x, y, 0.3)) continue;
      pay(p, cost, 'hire');
      p.pop -= S.pop || 1;
      p.stats.hired++;
      // about that point; at the point itself where the jitter would leave the ground
      const jx = x + (rand() - 0.5) * 0.4;
      const jy = y + (rand() - 0.5) * 0.4;
      return onLand(jx, jy) && !buildingAt(jx, jy, 0.3)
        ? addUnit(type, p.id, jx, jy)
        : addUnit(type, p.id, x, y);
    }
  return msg('error.noRoom');
}
