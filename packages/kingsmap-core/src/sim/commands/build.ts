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
  POST_SPECS,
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
import { G, siteAt, sites } from '../state';
import { hostile } from '../systems/diplomacy';
import { SPIRAL } from '../systems/movement';
import { dist, tileIndex, inBounds } from '../util/geometry';
import { rand } from '../util/rng';
import { addBuilding, addUnit, canHire, isDepot } from '../world/entities';
import { logEvent, msg } from '../world/events';
import { dry, onLand } from '../world/terrain';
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
  const k = tileIndex(x, y);
  // dry land, and its middle on ground troops stand on: a post at the tip of a spit nobody can
  // walk to could be neither held nor taken (KAN-169)
  if (!dry(x, y) || !onLand(x + 0.5, y + 0.5)) return msg('error.notBuildable');
  if (G.bAt[k] !== -1) return msg('error.tileTaken');
  if (siteAt[k] >= 0)
    return msg('error.siteHere', { site: sites[siteAt[k]].type });
  const own = ownerAt(G, x + 0.5, y + 0.5);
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
    x: b.x + 0.5,
    y: b.y + 0.5,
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
    x: b.x + 0.5,
    y: b.y + 0.5,
    t: 0,
    dur: 0.8,
    r: 1.3,
    color: COLORS[p.id],
  });
  return null;
}

/**
 * where a hired unit appears around its building: first the tiles in front of it (the two rows
 * below it, nearest first), where the building's picture, drawn up from its foot, never covers it;
 * then the rest of the spiral as before. The plain spiral began with the row above, so new troops
 * stood behind the castle, out of sight.
 */
export const HIRE_SPOTS: readonly (readonly [number, number])[] = (() => {
  const front = SPIRAL.slice(1)
    .filter(([dx, dy]) => dy >= 1 && dy <= 2 && Math.abs(dx) <= 2)
    .sort(
      (a, b) => a[1] - b[1] || Math.abs(a[0]) - Math.abs(b[0]) || a[0] - b[0],
    );
  const rest = SPIRAL.slice(1).filter(o => !front.includes(o));
  return [...front, ...rest].map(([dx, dy]) => [dx, dy] as const);
})();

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
  for (const [dx, dy] of HIRE_SPOTS) {
    const x = d.x + dx;
    const y = d.y + dy;
    // a free tile whose middle is ground troops stand on (KAN-169: not the rim by the water)
    if (
      dry(x, y) &&
      G.bAt[tileIndex(x, y)] === -1 &&
      onLand(x + 0.5, y + 0.5)
    ) {
      pay(p, cost, 'hire');
      p.pop -= S.pop || 1;
      p.stats.hired++;
      // somewhere about its middle; on the rim of the ground, at the middle itself
      const ux = x + 0.3 + rand() * 0.4;
      const uy = y + 0.3 + rand() * 0.4;
      return onLand(ux, uy)
        ? addUnit(type, p.id, ux, uy)
        : addUnit(type, p.id, x + 0.5, y + 0.5);
    }
  }
  return msg('error.noRoom');
}
