/** One simulation tick: every system in a fixed order. */
import { footprint } from './world/footprints';
import { Color } from '@kingmap-rts/kingsmap-types';
import type { Building, Entity, Unit } from './world/types';
import { botTick } from './ai/bot';
import { canAfford, train } from './commands/build';
import {
  CONVOY_SPEED,
  FOOD_PER_PERSON,
  FORGE_RATE,
  HQ_FORGE,
  RESOURCES,
  STOCK_CAP,
  STORE_BASE,
  STORE_PER_DEPOT,
} from './config/economy';
import { ARCHERS_MAX, ARROW_DMG, ARROW_RANGE } from './config/buildings';
import { SEATS } from './config/map';
import { AMMO_COST, UNITS, WAGON_FOOD } from './config/units';
import {
  ammoMax,
  convoySpeed,
  deployTime,
  forgeBonus,
  hasPerk,
  yieldBonus,
} from './modifiers';
import { castleBooks, gain, spend, unfed } from './ledger';
import { G } from './state';
import {
  acquireTarget,
  chaseReach,
  bodiesNear,
  bodyR,
  countTargets,
  fire,
  hit,
  fighter,
  fightMark,
  inBattle,
  indexBodies,
  kill,
  leaveSide,
  markFighter,
  melee,
  sideSpot,
  steerPast,
  takeSide,
  touch,
  bladeLine,
} from './systems/combat';
import { diploTick, hostile } from './systems/diplomacy';
import { banditLoot, sendCaravan, wagonTick } from './systems/logistics';
import { convoyRoute, routeLeft, stepAlong } from './systems/roadTravel';
import { byFile, passOnBridge } from './systems/bridges';
import {
  followPath,
  moveToward,
  nextLeg,
  turn,
  wade,
} from './systems/movement';
import { recomputeNetwork } from './systems/network';
import { findPath, inSight } from './systems/pathfinding';
import { fireRainTick } from './systems/paths';
import { repairTick } from './systems/repair';
import { arsonTick } from './systems/sabotage';
import { joinTick, squadTick } from './systems/squads';
import { crossing, stepSoldiers, woundUnit } from './systems/soldiers';
import { dominationTick } from './systems/victory';
import { detAtan2, dist, vecLen } from './util/geometry';
import { goodsTotal } from './util/resources';
import { rand } from './util/rng';
import { centerX, centerY, isDepot } from './world/entities';
import { msg, notify, snapshot } from './world/events';
import { walkable } from './world/terrain';
import {
  dropUnitGrid,
  fileUnits,
  unitMoved,
  unitsNear,
} from './world/unitGrid';

/** scratch for a turret's volley: its nearest foes in reach and their distances */
const volleyU: (Unit | null)[] = new Array(ARCHERS_MAX).fill(null);
const volleyD: number[] = new Array(ARCHERS_MAX).fill(0);

/** units that ran at a foe this tick (the separation lets them slip past their own troops) */
const chasing = new Set<number>();

/**
 * units standing in a fight this tick: in reach of their foe and not stepping (KAN-144). Nobody
 * shoves them, neither their own troops nor foes passing by: whoever walks past steps round them.
 */
const holding = new Set<number>();

/**
 * u stands in a fight this tick: nobody shoves it, walkers go round it. One that has just come up
 * deep in the body of one already fighting does not count yet: the separation moves it out first
 * (bodies of two fighters never stay one in the other).
 */
function hold(u: Unit, dt: number) {
  if (!fighter(u))
    for (const j of bodiesNear(u.x, u.y)) {
      const o = G.units[j];
      if (o === u || o.dead || !fighter(o)) continue;
      if (bodyR(o) + bodyR(u) - dist(o.x, o.y, u.x, u.y) <= DEEP) continue;
      // (wedged in so that it cannot be moved out: after a while it stands where it is, rather
      // than being nudged to and fro)
      const s = fightMark(u).squeezed;
      if (G.t - s > SQUEEZE + dt * 1.5) {
        fightMark(u).squeezed = G.t;
        return;
      }
      if (G.t - s < SQUEEZE) return;
      break;
    }
  holding.add(u.id);
  markFighter(u);
}

/**
 * the farthest a unit in a fight goes in one tick, its own steps and the separation's shoves
 * together, tiles (a squad walks 0.135 a tick): a crowd walks apart, nobody is flung across it
 */
const SHOVE_MAX = 0.18;

/** a unit this deep in the body of one already fighting is not standing in the fight yet, tiles */
const DEEP = 0.25;

/** how long one wedged deep in a fighter is moved out before it stands where it is, seconds */
const SQUEEZE = 1;

/** where each unit stood when the tick began (index in G.units * 2: x, y) */
let startAt = new Float64Array(0);

/** how far each unit has gone this tick, its steps and shoves (key: index in G.units) */
const shoved = new Map<number, number>();

/** separation between walking units turns by about 16 degrees (cos, sin) */
const SIDESTEP_C = 0.96;
const SIDESTEP_S = 0.28;

export function update(dt: number) {
  G.t += dt;
  G.netT -= dt;
  if (G.netT <= 0) {
    G.netT = 0.4;
    recomputeNetwork();
  }
  for (const p of G.players) {
    if (!p.alive) continue;
    if (p.hq && !p.hq.dead) {
      p.res.wood += 0.25 * dt;
      p.res.food += 0.2 * dt;
      const c = Math.min(p.res.ore, HQ_FORGE * forgeBonus(p) * dt);
      p.res.ore -= c;
      p.res.steel += c;
      castleBooks(p.id, dt, c);
    }
  }
  const sold = new Array(SEATS).fill(0);
  for (const u of G.units) {
    if (u.dead) continue;
    const nn = u.n || 1;
    sold[u.owner] += nn;
    const p = G.players[u.owner];
    p.res.food -= UNITS[u.type].upk * nn * dt;
    spend(u.owner, 'food', 'army', UNITS[u.type].upk * nn * dt);
  }
  for (const p of G.players) {
    if (!p.alive) continue;
    p.soldiers = sold[p.id];
    const tot = p.pop + sold[p.id];
    const ate = p.pop * FOOD_PER_PERSON * dt;
    p.res.food -= ate;
    spend(p.id, 'food', 'people', ate);
    if (p.res.food <= 0) {
      unfed(p.id, -p.res.food, ate);
      p.res.food = 0;
      p.pop = Math.max(0, p.pop - 0.35 * dt);
      p.hungry = true;
    } else p.hungry = false;
    if (tot < p.cap) {
      if (!p.hungry && p.res.food > 0.5)
        p.pop +=
          (0.25 + 0.015 * p.pop) *
          (1 - tot / p.cap) *
          dt *
          (hasPerk(p, 'growth') ? 1.5 : 1);
    } else {
      p.pop = Math.max(0, p.pop - (0.3 + (tot - p.cap) * 0.03) * dt);
    }
    p.eff = Math.min(1, p.pop / p.labor);
    const st = p.stats;
    if (sold[p.id] > st.peakArmy) st.peakArmy = sold[p.id];
    if (p.tiles > st.peakTiles) st.peakTiles = p.tiles;
  }
  for (const p of G.players) {
    if (!p.alive) continue;
    let nd = 0;
    for (const b of G.buildings)
      if (!b.dead && b.owner === p.id && isDepot(b) && b.linked) nd++;
    p.store =
      (STORE_BASE + STORE_PER_DEPOT * nd) * (hasPerk(p, 'granary') ? 1.5 : 1);
    for (const k of RESOURCES)
      if (p.res[k] > p.store) {
        p.stats.wasted += p.res[k] - p.store;
        spend(p.id, k, 'overflow', p.res[k] - p.store);
        p.res[k] = p.store;
      }
  }
  dominationTick(dt);
  if (G.over) return;
  G.snapT -= dt;
  if (G.snapT <= 0) {
    G.snapT = 15;
    snapshot();
    for (const p of G.players) {
      if (!p.alive) continue;
      const nd = G.buildings.filter(b => b.owner === p.id).length;
      if (nd > p.stats.peakDepots) p.stats.peakDepots = nd;
    }
  }
  for (const p of G.players) if (p.res.food < 0) p.res.food = 0;
  // the grid of units for finding foes near a point, kept up to date till the end of the tick
  fileUnits();
  // depots
  for (const b of G.buildings) {
    if (b.dead || !isDepot(b)) continue;
    const p = G.players[b.owner];
    // turrets: each archer of a fort or the castle shoots once a volley, at the nearest foes in
    // reach (one foe each while there are enough of them, the nearest one again when not)
    if (b.spec === 'fort' || b.type === 'hq') {
      b.cd -= dt;
      if (b.cd <= 0) {
        const n = b.arch || 1;
        const cx = b.x;
        const cy = b.y;
        let k = 0;
        for (const j of unitsNear(cx, cy, ARROW_RANGE)) {
          const u = G.units[j];
          if (u.dead || !hostile(b.owner, u.owner)) continue;
          if (
            Math.abs(u.x - cx) > ARROW_RANGE ||
            Math.abs(u.y - cy) > ARROW_RANGE
          )
            continue;
          const d = dist(u.x, u.y, cx, cy);
          if (d >= ARROW_RANGE) continue;
          // insertion into the n nearest so far (ties keep the earlier unit)
          let i = k < n ? k++ : n;
          while (i > 0 && volleyD[i - 1] > d) {
            if (i < n) {
              volleyD[i] = volleyD[i - 1];
              volleyU[i] = volleyU[i - 1];
            }
            i--;
          }
          if (i < n) {
            volleyD[i] = d;
            volleyU[i] = u;
          }
        }
        if (k) {
          const dmg = ARROW_DMG[b.type === 'hq' ? 'hq' : 'fort'];
          for (let a = 0; a < n; a++) {
            const t = volleyU[a < k ? a : 0]!;
            if (!t.dead) hit(t, dmg, b.owner, cx, cy);
          }
          b.cd = 1;
        } else b.cd = 0.3;
      }
    }
    if (!b.linked) continue;
    if (b.type === 'hq') {
      for (const k of RESOURCES) {
        const v = b.yld[k] * p.mult * p.eff * yieldBonus(p, k) * dt;
        p.res[k] += v;
        gain(p.id, k, 'sites', v);
      }
      continue;
    }
    if (goodsTotal(b.stock) < STOCK_CAP)
      for (const k of RESOURCES)
        b.stock[k] += b.yld[k] * p.mult * p.eff * yieldBonus(p, k) * dt;
    if (b.spec === 'forge') {
      const c = Math.min(b.stock.ore, FORGE_RATE * forgeBonus(p) * dt);
      b.stock.ore -= c;
      b.stock.steel += c;
    }
    b.idle += dt;
    b.sendT -= dt;
    if (b.sendT <= 0 && !(b.panicUntil !== undefined && b.panicUntil > G.t)) {
      b.sendT = 0.3;
      sendCaravan(b);
    }
  }
  // convoys
  for (const c of G.convoys) {
    if (c.dead) continue;
    const nb = G.byId.get(c.to) as Building | undefined;
    if (
      !nb ||
      nb.dead ||
      nb.owner !== (c.giftTo != null ? c.giftTo : c.owner)
    ) {
      kill(c);
      continue;
    }
    const tx = nb.x;
    const ty = nb.y;
    // a caravan on a road drives the road as it runs (around the mountains) at a steady pace
    const route = convoyRoute(c, nb);
    const d = route ? routeLeft(route, c.x, c.y) : dist(c.x, c.y, tx, ty);
    const st = CONVOY_SPEED * convoySpeed(c) * dt;
    if (c.doom && d < c.L0! * 0.5) {
      G.fx.push({ x: c.x, y: c.y, t: 0, dur: 0.8, r: 1, color: Color.Blast });
      kill(c, false, c.doom - 1);
      continue;
    }
    if (route) {
      const at = stepAlong(route, c.x, c.y, st);
      if (at) {
        c.x = at[0];
        c.y = at[1];
        continue;
      }
    } else if (d > st) {
      c.x += ((tx - c.x) / d) * st;
      c.y += ((ty - c.y) / d) * st;
      continue;
    }
    if (c.giftTo != null) {
      const q = G.players[c.giftTo];
      for (const k of RESOURCES) q.res[k] += c.cargo[k];
      for (const k of RESOURCES) gain(q.id, k, 'gift', c.cargo[k]);
      q.stats.giftsGot += goodsTotal(c.cargo);
      // a gift carries one resource
      const res = RESOURCES.find(k => c.cargo[k] > 0) ?? 'wood';
      notify(
        q.id,
        msg('notice.giftArrived', {
          player: c.owner,
          amount: Math.round(c.cargo[res]),
          res,
        }),
      );
      notify(c.owner, msg('notice.giftDelivered', { player: q.id }));
    } else if (nb.type === 'hq') {
      const p = G.players[c.owner];
      for (const k of RESOURCES) p.res[k] += c.cargo[k];
      for (const k of RESOURCES) gain(p.id, k, 'sites', c.cargo[k]);
      p.stats.delivered += goodsTotal(c.cargo);
      p.stats.crystals += c.cargo.crystal;
    } else for (const k of RESOURCES) nb.stock[k] += c.cargo[k];
    c.dead = true;
  }
  fireRainTick(dt);
  repairTick(dt);
  diploTick();
  joinTick();
  G.sqT -= dt;
  if (G.sqT <= 0) {
    G.sqT = 0.5;
    squadTick();
  }
  // auto-hire
  for (const p of G.players) {
    if (!p.alive || p.bot || !p.auto) continue;
    p.autoT = (p.autoT || 0) - dt;
    if (p.autoT > 0) continue;
    p.autoT = 1;
    const type = rand() < 0.3 ? 'raid' : 'inf';
    if (
      p.res.food >= UNITS[type].food + 12 &&
      p.res.steel >= UNITS[type].steel + 8 &&
      p.pop - 1 >= p.labor * 0.8 &&
      canAfford(p, UNITS[type])
    ) {
      train(
        p,
        type,
        p.spawn ? (G.byId.get(p.spawn) as Building | undefined) : null,
      );
    }
  }
  // units
  countTargets();
  chasing.clear();
  holding.clear();
  if (startAt.length < G.units.length * 2)
    startAt = new Float64Array(G.units.length * 4);
  for (let i = 0; i < G.units.length; i++) {
    startAt[i * 2] = G.units[i].x;
    startAt[i * 2 + 1] = G.units[i].y;
  }
  const started = G.units.length;
  for (const u of G.units) {
    if (u.dead) continue;
    const S = UNITS[u.type];
    const SPD = S.speed * (u.supplied ? 1 : 0.75);
    u.cd -= dt;
    u.scan -= dt;
    if (u.scan <= 0) {
      u.scan = 0.25 + rand() * 0.1;
      acquireTarget(u);
    }
    // left in the water by a fallen bridge: only wades ashore this tick
    const wet = wade(u, SPD, dt);
    let t = !wet && u.tgt ? G.byId.get(u.tgt) : null;
    if (t && t.dead) {
      t = null;
      u.tgt = 0;
      u.ftgt = 0;
      u.slot = -1;
      u.chg = 0;
      u.chT = 0;
      // the fight held it back: it catches its mates up at full speed (KAN-61)
      u.gsp = 1;
      if (u.dest) u.path = findPath(u.x, u.y, u.dest[0], u.dest[1]);
      // its foe fell: it looks for the next one at once instead of standing by the others till the
      // next scan (KAN-61)
      acquireTarget(u);
      const n = u.tgt ? G.byId.get(u.tgt) : null;
      t = n && !n.dead ? n : null;
    }
    if (t) {
      fightMark(u).fought = G.t;
      const tx = centerX(t);
      const ty = centerY(t);
      const d = dist(u.x, u.y, tx, ty);
      // (a building is struck at its footprint's edge, KAN-169)
      const rr = S.range + (t.kind === 'b' ? footprint(t) + BODY_REACH : 0);
      const ready = u.cd <= 0 && (!S.deploy || u.deployT >= deployTime(u));
      // (a unit on a road task, KAN-60, strikes from its spot and never steps after a foe)
      // (a melee unit strikes a building or a caravan only with no water between: else it walks
      // round by the bridge, like after a unit)
      const across = melee(u) && !bladeLine(u, t);
      if (t.kind === 'u' && melee(u) && !u.task) meleeStep(u, t, d, SPD, dt);
      else if (d <= rr && !across) {
        if (!u.mv) hold(u, dt);
        if (ready) fire(u, t);
        u.ang = detAtan2(ty - u.y, tx - u.x);
        if (d > 1e-3) turn(u, (tx - u.x) / d, (ty - u.y) / d);
      } else if (u.ftgt) {
        if (d > 3 || across) {
          if (pathAfter(u, t, tx, ty, dt)) followPath(u, SPD, dt);
        } else moveToward(u, tx, ty, SPD, dt);
        chasing.add(u.id);
      } else if (d < chaseReach(u, t) && u.type !== 'siege' && !u.task) {
        if (!across) moveToward(u, tx, ty, SPD, dt);
        else if (pathAfter(u, t, tx, ty, dt)) followPath(u, SPD, dt);
        chasing.add(u.id);
      } else {
        u.tgt = 0;
        if (u.dest) u.path = findPath(u.x, u.y, u.dest[0], u.dest[1]);
      }
    } else if (!wet && u.path && u.path.length) {
      // a group march: at the group's pace, so its units arrive together
      if (followPath(u, SPD * (u.order ? u.gsp : 1), dt)) {
        u.gsp = 1;
        if (u.order === 'move') u.order = 'amove';
      }
    } else if (
      !wet &&
      u.task &&
      u.end &&
      dist(u.x, u.y, u.end[0], u.end[1]) > HOLD
    )
      // a unit on a road task, shoved off its spot, steps back onto it
      moveToward(u, u.end[0], u.end[1], SPD, dt);
    else if (!wet && u.wps) nextLeg(u);
    if (u.type === 'raid') banditLoot(u, dt);
    if (u.type === 'wagon') wagonTick(u, dt);
    if (S.deploy) {
      if (u.mv) u.deployT = 0;
      else u.deployT = Math.min(deployTime(u), u.deployT + dt);
    }
    if (u.expire && G.t > u.expire) {
      kill(u, true);
      continue;
    }
    if (u.type === 'arsonist') arsonTick(u, dt);
    const moved = u.mv;
    u.mv = 0;
    // bandits live off the land: no losses without supply (they still neither heal nor refill arrows)
    if (!u.supplied) {
      if (u.type !== 'raid') woundUnit(u, 1.4 * (u.n || 1) * dt, -1);
      if (u.hp <= 1e-9) {
        kill(u);
        continue;
      }
    } else {
      // wounds heal at rest: not while marching or running from a fight
      if (!moved && G.t - u.lastHit > 3 && u.hp < u.maxhp)
        u.hp = Math.min(u.maxhp, u.hp + 0.8 * (u.n || 1) * dt);
      const w = u.supBy ? (G.byId.get(u.supBy) as Unit | undefined) : null;
      if (w && !w.dead && w.cargo)
        w.cargo.food = Math.max(0, w.cargo.food - WAGON_FOOD * dt);
      if (u.ammo < ammoMax(u)) {
        const p = G.players[u.owner];
        const amt = Math.min(
          (u.type === 'siege' ? 0.6 : 3) * dt,
          ammoMax(u) - u.ammo,
        );
        const cost =
          amt *
          (S.ammoCost || AMMO_COST) *
          (hasPerk(p, 'ammo') ? 0.5 : 1) *
          (u.n || 1);
        if (w && !w.dead && w.cargo) {
          if (w.cargo.steel >= cost) {
            w.cargo.steel -= cost;
            u.ammo += amt;
          }
        } else if (p.res.steel >= cost) {
          p.res.steel -= cost;
          spend(u.owner, 'steel', 'ammo', cost);
          u.ammo += amt;
        }
      }
    }
  }
  separate(started);
  stepSoldiers(dt);
  // (the spent ones dropped in place: no new arrays every tick, KAN-181)
  const shots = G.shots;
  let n = 0;
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i];
    s.t -= dt;
    if (s.t > 0) shots[n++] = s;
  }
  shots.length = n;
  const fx = G.fx;
  n = 0;
  for (let i = 0; i < fx.length; i++) {
    const f = fx[i];
    f.t += dt;
    if (f.t < f.dur) fx[n++] = f;
  }
  fx.length = n;
  for (const p of G.players) {
    if (!p.bot || !p.alive) continue;
    p.ai.next -= dt;
    if (p.ai.next <= 0) {
      p.ai.next = 1.1 + rand() * 0.6;
      botTick(p);
    }
  }
  dropUnitGrid();
  if (G.units.some(u => u.dead)) {
    for (const u of G.units) if (u.dead) G.byId.delete(u.id);
    G.units = G.units.filter(u => !u.dead);
  }
  if (G.convoys.some(c => c.dead)) {
    for (const c of G.convoys) if (c.dead) G.byId.delete(c.id);
    G.convoys = G.convoys.filter(c => !c.dead);
  }
  if (G.buildings.some(b => b.dead)) {
    for (const b of G.buildings) if (b.dead) G.byId.delete(b.id);
    G.buildings = G.buildings.filter(b => !b.dead);
  }
}

/** a unit on a road task shoved farther than this from its spot steps back onto it, tiles */
const HOLD = 0.6;

/** a chase without an attack order lapses after this many seconds without a blow */
const GIVE_UP = 2.5;

/** a melee unit this close to its foe (beyond shoulder to shoulder) stands and fights, tiles */
const CLOSE = 0.25;

/** a unit fighting this far off its side of the foe stands on none of them, tiles */
const OFF_SIDE = 0.75;

/** a unit whose foe has every side taken waits this far behind the ones fighting, tiles */
const WAIT = 1;

/**
 * A melee unit and its unit foe: run to a free side of it (front, a flank, the rear), stand there
 * shoulder to shoulder and strike; follow it when it steps away, striking on the run (more slowly);
 * give the chase up when it leads nowhere and nobody ordered it.
 */
function meleeStep(u: Unit, t: Unit, d: number, spd: number, dt: number) {
  const S = UNITS[u.type];
  if (!u.ftgt && d >= chaseReach(u, t)) {
    dropTarget(u);
    return;
  }
  const x0 = u.x;
  const y0 = u.y;
  // water (or a mountain) between them: no blade reaches over it, the way to the foe goes round
  const across = !bladeLine(u, t);
  const close = !across && d <= touch(u, t) + CLOSE;
  // its soldiers cross blades on their own (systems/soldiers.ts); after a foe that walks off, the
  // squad stands while one of them swings, so the foe gains on it
  const swinging = crossing(u) && !!t.path && t.path.length > 0 && !fighter(t);
  if (swinging) {
    // stays where it is
  } else if ((u.ftgt && d > 3) || across) {
    // far off, or across the water: walk round whatever stands in the way (over a bridge)
    if (!pathAfter(u, t, t.x, t.y, dt)) return;
    followPath(u, spd, dt);
  } else if (!close) {
    const k = takeSide(u, t);
    u.slot = k;
    if (k >= 0) walkRound(u, t, ...sideSpot(u, t, k), spd, dt);
    else {
      // every side is taken: wait just behind, ready to step in
      const r = touch(u, t) + WAIT;
      if (d > r + 0.1)
        walkRound(
          u,
          t,
          t.x + ((u.x - t.x) / d) * r,
          t.y + ((u.y - t.y) / d) * r,
          spd,
          dt,
        );
    }
  } else {
    // it fights from where it stands: it holds the side of the foe it stands on, if any, and leaves
    // a side it stands well off free for the next one (KAN-144: no squad waits behind for a side
    // nobody is on)
    if (u.slot >= 0) {
      const [sx, sy] = sideSpot(u, t, u.slot);
      if (dist(u.x, u.y, sx, sy) > OFF_SIDE) leaveSide(u, t);
    }
    if (u.slot < 0) u.slot = takeSide(u, t, OFF_SIDE);
  }
  const run = dist(x0, y0, u.x, u.y);
  if (run > 0) {
    chasing.add(u.id);
    u.chg += run;
  }
  // (in reach only with no water between: across a river it is still on its way)
  const nd = bladeLine(u, t) ? dist(u.x, u.y, t.x, t.y) : Infinity;
  if (nd <= S.range && run === 0) hold(u, dt);
  if (nd <= S.range) {
    if (nd > 1e-3) turn(u, (t.x - u.x) / nd, (t.y - u.y) / nd);
    u.ang = detAtan2(t.y - u.y, t.x - u.x);
    // (its soldiers cross blades on their own: systems/soldiers.ts)
  }
  // running after a foe that walks away and keeps out of reach (one waiting for a side to free, or
  // squeezing past bodies to a foe that stands, is not chasing)
  // (a foe standing in a fight of its own is not walking away, whatever path it still has)
  if (
    nd > S.range &&
    run > 0 &&
    u.slot >= 0 &&
    t.path &&
    t.path.length &&
    !fighter(t)
  )
    u.chT += dt;
  else if (nd <= S.range) u.chT = 0;
  if (!u.ftgt && u.chT > GIVE_UP) {
    const was = u.tgt;
    dropTarget(u);
    // a foe striking it from close by is answered at once; else it does not take the same chase
    // up again at once
    const by = strikerOf(u, was);
    if (by) u.tgt = by.id;
    else u.scan = 2;
  }
}

/**
 * the foe u turns on when it gives a chase up: one that fights it from close by, else the nearest
 * foe unit within its reach (never `not`, the one it gave up)
 */
function strikerOf(u: Unit, not: number): Unit | null {
  const reach = UNITS[u.type].range + 0.5;
  let best: Unit | null = null;
  let bd = Infinity;
  for (const i of unitsNear(u.x, u.y, 2.5)) {
    const e = G.units[i];
    if (e === u || e.dead || e.id === not || !hostile(e.owner, u.owner))
      continue;
    const d = dist(e.x, e.y, u.x, u.y);
    if (e.tgt === u.id && d <= 2.5) return e;
    if (d <= reach && d < bd) {
      bd = d;
      best = e;
    }
  }
  return best;
}

/** a unit stands this far outside a building's footprint and still strikes it, tiles */
const BODY_REACH = 0.4;

/** a way that ends this far from its foe does not reach it (the foe stands across the water) */
const SHORT = 1.5;
/** a chaser looks for its way to the foe again this often, s */
const REPATH = 1.5;
/** ... plus up to this many ticks, by its id */
const REPATH_SPREAD = 8;

/**
 * u's path after its foe t at (tx, ty), found again now and then as the foe moves. A foe the path
 * no longer reaches (a bridge fell, it crossed where u cannot follow) is given up: false, and u
 * neither presses into the water after it nor keeps the order.
 */
function pathAfter(u: Unit, t: Entity, tx: number, ty: number, dt: number) {
  u.repath -= dt;
  if (!u.path || !u.path.length || u.repath <= 0) {
    // (spread over the ticks by the unit's id: a squad that took up its foes together does not
    // look again all in one tick)
    u.repath = REPATH + (u.id % REPATH_SPREAD) * dt;
    u.path = findPath(u.x, u.y, tx, ty);
    const end = u.path && u.path.length ? u.path[u.path.length - 1] : null;
    const gone = end
      ? dist(end[0], end[1], tx, ty) > SHORT
      : !inSight(u.x, u.y, tx, ty);
    if (gone) {
      u.path = null;
      if (u.ftgt === t.id) u.ftgt = 0;
      dropTarget(u);
      return false;
    }
  }
  return true;
}

/**
 * u walks to (x, y) by its foe t, round the bodies standing in a fight on the way (KAN-144, see
 * steerPast)
 */
function walkRound(
  u: Unit,
  t: Unit,
  x: number,
  y: number,
  spd: number,
  dt: number,
) {
  moveToward(u, ...steerPast(u, t, x, y), spd, dt);
}

function dropTarget(u: Unit) {
  u.tgt = 0;
  u.slot = -1;
  u.chg = 0;
  u.chT = 0;
  u.gsp = 1;
  if (u.dest) u.path = findPath(u.x, u.y, u.dest[0], u.dest[1]);
}

/** how readily a unit gives way when two of a side bump: one standing about steps aside for one on
 * its way, and one fighting does not give way at all (KAN-144) */
function give(u: Unit) {
  if (holding.has(u.id)) return 0;
  if (u.tgt && !u.mv && !(u.path && u.path.length)) return 0.3;
  if ((u.path && u.path.length) || chasing.has(u.id)) return 0.6;
  return 1;
}

/**
 * Bodies keep apart. Friends slip past each other (two walking head-on step round, an attacker
 * slips past its own troops to the foe); foes do not pass through each other, they meet. A unit's
 * neighbours come from the tiles around it, so this stays cheap with hundreds of units.
 */
function separate(started: number) {
  const us = G.units;
  indexBodies();
  shoved.clear();
  for (let i = 0; i < started; i++) {
    const u = us[i];
    if (!u.dead)
      shoved.set(i, dist(u.x, u.y, startAt[i * 2], startAt[i * 2 + 1]));
  }
  const near: number[] = [];
  for (let i = 0; i < us.length; i++) {
    const a = us[i];
    if (a.dead) continue;
    near.length = 0;
    for (const j of bodiesNear(a.x, a.y)) if (j > i) near.push(j);
    near.sort((p, q) => p - q);
    for (const j of near) {
      const b = us[j];
      if (b.dead || passOnBridge(a, b)) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const rr = bodyR(a) + bodyR(b);
      if (Math.abs(dx) > rr || Math.abs(dy) > rr) continue;
      const d = vecLen(dx, dy) || 0.01;
      if (d >= rr) continue;
      const foes = hostile(a.owner, b.owner);
      // (one standing in a fight gives way to nobody, foes passing by included)
      const ga = foes ? (holding.has(a.id) ? 0 : 1) : give(a);
      const gb = foes ? (holding.has(b.id) ? 0 : 1) : give(b);
      // both fighting: neither gives way
      if (!ga && !gb) continue;
      const push = (rr - d) / d / (ga + gb);
      let px = dx * push;
      let py = dy * push;
      const walking =
        !!(a.path && a.path.length && b.path && b.path.length) &&
        !holding.has(a.id) &&
        !holding.has(b.id);
      if (walking || (!foes && (chasing.has(a.id) || chasing.has(b.id)))) {
        // both are walking, or one runs at a foe: push a little sideways too, so two units
        // meeting head-on step around each other, and an attacker stuck behind its own troops
        // slips past them to the enemy instead of shoving them from behind. Foes walking past
        // each other too, neither in a fight (raiders on their way to a road, an army sent past
        // the enemy's): pushed straight apart, each undid the other's step till one found its
        // way again, two seconds on (KAN-198)
        const rx = px * SIDESTEP_C - py * SIDESTEP_S;
        py = py * SIDESTEP_C + px * SIDESTEP_S;
        px = rx;
      }
      // in a fight (and a little after) nobody is thrown more than SHOVE_MAX in a tick, however
      // many bump it: a crowd walks apart (troops on the march or at rest keep the full push that
      // settles their ranks)
      // (and by a bridge: mates who passed through each other in its file part gently as they
      // step off it, KAN-166)
      const capped =
        inBattle(a) || inBattle(b) || byFile(a.x, a.y) || byFile(b.x, b.y);
      const m = vecLen(px, py);
      const ka = ga && (capped ? ga * budget(i, m * ga) : ga);
      const kb = gb && (capped ? gb * budget(j, m * gb) : gb);
      if (ka && walkable(a.x - px * ka, a.y - py * ka)) {
        a.x -= px * ka;
        a.y -= py * ka;
        unitMoved(a);
      }
      if (kb && walkable(b.x + px * kb, b.y + py * kb)) {
        b.x += px * kb;
        b.y += py * kb;
        unitMoved(b);
      }
    }
  }
}

/** the share (times its give) of a shove of length m that unit i still takes this tick */
function budget(i: number, m: number) {
  if (m <= 0) return 0;
  const used = shoved.get(i) ?? 0;
  const k = Math.min(m, Math.max(0, SHOVE_MAX - used));
  shoved.set(i, used + k);
  return k / m;
}
