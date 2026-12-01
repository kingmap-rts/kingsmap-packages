// Two armies of squads charge into each other on an empty plain (the sandbox scenes
// health-bars-army, 40 v 40, and audit-1000, 100 v 100), with numbers on how the fight goes:
// how soon each squad reaches a foe, how many stand idle while the fight goes on, and whether
// squads already fighting get shoved about (KAN-144).
import { Terrain } from '@kingmap-rts/kingsmap-types';
import { createGame, type Game } from '../../src/index';
import type { Unit } from '../../src/sim/world/types';
import { addUnit } from '../../src/sim/world/entities';
import { UNITS } from '../../src/sim/config/units';
import { touch } from '../../src/sim/systems/combat';
import { roadMap, roadSum } from '../../src/sim/state';

export function field(seed = 3) {
  const game = createGame({
    seed,
    headless: true,
    humans: { 0: 'a', 1: 'b' },
  });
  const G = game.world;
  game.map.terrain.fill(Terrain.Plain);
  G.units = [];
  G.convoys = [];
  G.buildings = [];
  G.links = [];
  G.byId.clear();
  G.bAt.fill(-1);
  roadMap.fill(0);
  roadSum.fill(0);
  for (const p of G.players) {
    p.alive = p.id < 2;
    p.res = { wood: 9e5, ore: 0, steel: 9e5, food: 9e5, crystal: 0 };
  }
  return game;
}

export function squad(owner: number, x: number, y: number, n = 5) {
  const u = addUnit('inf', owner, x + 0.5, y + 0.5);
  u.n = n;
  u.maxhp = u.hp = n * u.mhp;
  u.solo = true;
  u.hx = owner === 0 ? 1 : -1;
  u.hy = 0;
  return u;
}

/** one tick with everyone supplied (no network on an empty field) */
export function step(game: Game) {
  game.world.netT = 1e9;
  for (const u of game.world.units) {
    u.supplied = true;
    u.ammo = 99;
  }
  game.step();
}

export type Clash = { game: Game; a: Unit[]; b: Unit[] };

/** health-bars-army: 4 x 10 squads on each side, 2 tiles apart */
export function army40(seed = 3): Clash {
  const game = field(seed);
  const a: Unit[] = [];
  const b: Unit[] = [];
  for (let r = 0; r < 10; r++)
    for (let c = 0; c < 4; c++) {
      a.push(squad(0, 50 + c * 2, 30 + r * 2));
      b.push(squad(1, 64 + c * 2, 30 + r * 2));
    }
  charge(game, a, 66, 40);
  charge(game, b, 54, 40);
  return { game, a, b };
}

/** audit-1000: 5 x 20 squads on each side, 1.4 tiles apart */
export function army100(seed = 3): Clash {
  const game = field(seed);
  const a: Unit[] = [];
  const b: Unit[] = [];
  for (let r = 0; r < 20; r++)
    for (let c = 0; c < 5; c++) {
      a.push(squad(0, 48 + c * 1.4, 26 + r * 1.4));
      b.push(squad(1, 72 - c * 1.4, 26 + r * 1.4));
    }
  charge(game, a, 70, 40);
  charge(game, b, 50, 40);
  return { game, a, b };
}

function charge(game: Game, us: Unit[], x: number, y: number) {
  game.apply(us[0].owner, {
    t: 'move',
    ids: us.map(u => u.id),
    x,
    y,
    mode: 'amove',
  });
}

/** u stands shoulder to shoulder with its unit foe (meleeStep moves it no more) */
export function standing(game: Game, u: Unit) {
  if (u.dead || !u.tgt) return false;
  const t = game.world.byId.get(u.tgt);
  if (!t || t.dead || t.kind !== 'u') return false;
  return Math.hypot(t.x - u.x, t.y - u.y) <= touch(u, t) + 0.25;
}

/**
 * u stands within striking reach of a live unit foe it targets, or (soldier-level melee, core 0.32)
 * one of its soldiers is swinging at a foe soldier
 */
export function engaged(game: Game, u: Unit) {
  if (u.dead) return false;
  if (u.sol?.some(s => s.sw >= 0)) return true;
  if (!u.tgt) return false;
  const t = game.world.byId.get(u.tgt);
  if (!t || t.dead || t.kind !== 'u') return false;
  return Math.hypot(t.x - u.x, t.y - u.y) <= UNITS[u.type].range;
}

export type ClashStats = {
  /** seconds until the first squad of each side strikes */
  first: number;
  /** seconds from the first contact until half / 90 % / all squads have struck once */
  half: number;
  p90: number;
  all: number;
  /** mean over the fight (first 30 s after contact) of the share of live squads not striking */
  idle: number;
  /** squads that never struck before the fight ended (or 60 s) */
  never: number;
  /** ticks a squad standing in melee (same foe within reach both ticks, not walking to a side)
   * was moved more than 0.02 tiles while its foe stood still, and the largest such move, tiles */
  shoves: number;
  shoveMax: number;
  /** the largest move of any unit in one tick, tiles (a squad walks 0.135 a tick) */
  jumpMax: number;
  /** mean over ticks of the summed depth by which bodies of one side overlap a standing fighter of
   * that side, tiles (a squad walking through a fighting one) */
  overlap: number;
  /** mean over ticks of the pairs of squads standing in melee deep (0.25+) in each other's body */
  deep: number;
  /** seconds simulated, heads left on each side */
  t: number;
  left: [number, number];
};

/** runs a clash for up to `secs` seconds and measures it */
export function measure(c: Clash, secs = 60): ClashStats {
  const { game } = c;
  const G = game.world;
  const all = [...c.a, ...c.b];
  const struck = new Map<number, number>();
  let first = -1;
  let idleSum = 0;
  let idleN = 0;
  let shoves = 0;
  let shoveMax = 0;
  let jumpMax = 0;
  let overlap = 0;
  let deep = 0;
  /** ticks each unit has stood in melee without a break */
  const stood = new Map<number, number>();
  const e2 = (u: Unit) => standing(game, u);
  let ticksRun = 0;
  const prev = new Map<
    number,
    { x: number; y: number; tgt: number; e: boolean; tx: number; ty: number }
  >();
  const ticks = Math.round(secs / 0.1);
  for (let i = 0; i < ticks; i++) {
    for (const u of all)
      if (!u.dead) {
        const t = u.tgt ? G.byId.get(u.tgt) : null;
        prev.set(u.id, {
          x: u.x,
          y: u.y,
          tgt: u.tgt,
          e: standing(game, u),
          tx: t ? t.x : 0,
          ty: t ? t.y : 0,
        });
      }
    step(game);
    let live = 0;
    let idle = 0;
    for (const u of all) {
      if (u.dead) continue;
      live++;
      const e = engaged(game, u);
      if (e && !struck.has(u.id)) struck.set(u.id, G.t);
      if (e && first < 0) first = G.t;
      if (!e) idle++;
      const p = prev.get(u.id);
      if (!p) continue;
      stood.set(u.id, p.e && e2(u) ? (stood.get(u.id) ?? 0) + 1 : 0);
      const m = Math.hypot(u.x - p.x, u.y - p.y);
      if (m > jumpMax) jumpMax = m;
      // standing in melee: fought the same foe from within reach last tick and this one, and the
      // foe itself stood still: any move of it is a shove
      const t = G.byId.get(u.tgt);
      // (one that has stood its ground a second at least: not one just come up into the fight)
      if (
        p.e &&
        (stood.get(u.id) ?? 0) >= 10 &&
        p.tgt === u.tgt &&
        t &&
        Math.hypot(t.x - p.tx, t.y - p.ty) < 0.005 &&
        m > 0.02
      ) {
        shoves++;
        if (m > shoveMax) shoveMax = m;
      }
    }
    ticksRun++;
    const st = all.filter(u => standing(game, u));
    for (let x = 0; x < st.length; x++)
      for (let y = x + 1; y < st.length; y++)
        if (Math.hypot(st[x].x - st[y].x, st[x].y - st[y].y) < 0.75) deep++;
    for (const u of all) {
      if (!standing(game, u)) continue;
      for (const o of all) {
        if (o === u || o.dead || o.owner !== u.owner) continue;
        if (Math.abs(o.x - u.x) > 1 || Math.abs(o.y - u.y) > 1) continue;
        const dd = 1 - Math.hypot(o.x - u.x, o.y - u.y);
        if (dd > 0.1) overlap += dd;
      }
    }
    if (first >= 0 && G.t - first <= 30) {
      idleSum += idle / Math.max(1, live);
      idleN++;
    }
    if (!c.a.some(u => !u.dead) || !c.b.some(u => !u.dead)) break;
  }
  const times = all
    .map(u => struck.get(u.id) ?? Infinity)
    .sort((p, q) => p - q);
  const at = (q: number) => {
    const v =
      times[Math.min(times.length - 1, Math.ceil(q * times.length) - 1)];
    return v === Infinity ? Infinity : +(v - first).toFixed(1);
  };
  const heads = (us: Unit[]) =>
    us.filter(u => !u.dead).reduce((s, u) => s + u.n, 0);
  return {
    first: +first.toFixed(1),
    half: at(0.5),
    p90: at(0.9),
    all: at(1),
    idle: +(idleSum / Math.max(1, idleN)).toFixed(3),
    never: times.filter(v => v === Infinity).length,
    shoves,
    shoveMax: +shoveMax.toFixed(3),
    jumpMax: +jumpMax.toFixed(3),
    overlap: +(overlap / Math.max(1, ticksRun)).toFixed(3),
    deep: +(deep / Math.max(1, ticksRun)).toFixed(3),
    t: +G.t.toFixed(1),
    left: [heads(c.a), heads(c.b)],
  };
}
