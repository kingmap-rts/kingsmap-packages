/**
 * Soldier-level melee. A squad is still one unit for orders, marches and targets, but each of its
 * soldiers stands, moves, swings and dies on his own:
 *
 * - out of a fight he keeps his place in the squad's ranks (FORM, turned the way it faces);
 * - in a fight he picks a foe soldier near his place, steps up to him (never farther than LEASH from
 *   his place) and, once the foe's body is within his blade's reach, starts a swing;
 * - the swing comes down WIND later and lands only if the foe's body is still within reach then (a
 *   foe stepping off or already dead is missed); a blade that lands takes the foe soldier's own
 *   health (the front end shows him reel from it);
 * - bodies are circles (SOLDIER_R) that foes cannot pass through;
 * - a soldier whose health runs out falls: the squad's head count drops by him alone.
 *
 * The squad's n and hp are the count and the sum of its soldiers (kept in step here); everything
 * else in the simulation reads them as before. Ranged blows (towers, catapults) and hunger wound
 * the soldiers through woundUnit.
 */
import type { Soldier, Unit } from '../world/types';
import {
  BODY_GAP,
  ENGAGE,
  FILE_STEP,
  FOE_LOOK,
  FORM,
  LEASH,
  MATE_GAP,
  REACH,
  SNAP,
  SOLDIER_PACE,
  SOLDIER_R,
  STAND,
  PUSH_MAX,
  PUSH_SOFT,
  WIND,
} from '../config/soldiers';
import { HEAVY_UNITS, UNITS } from '../config/units';
import { G } from '../state';
import { dist, vecLen } from '../util/geometry';
import { rand } from '../util/rng';
import {
  alongEdge,
  onLand,
  openLine,
  stepOk,
  walkable,
} from '../world/terrain';
import { shutAt } from '../world/footprints';
import { BODY } from '../config/buildings';
import { unitsNear } from '../world/unitGrid';
import {
  makeIndex,
  spatialKind,
  TileIndex,
  type PointIndex,
} from '../world/spatial';
import { MAP_H, MAP_W } from '../config/map';
import { blowBonus, kill, melee, MELEE_PACE } from './combat';
import { laneDir, laneSpot, onLanding, overWater, wayOnto } from './bridges';
import { hostile } from './diplomacy';

/** a soldier this near where he is going stands still, tiles */
const SETTLE = 0.04;
/** in a fight: near enough to the spot facing his foe, and to his place in the ranks */
const FIGHT_SETTLE = 0.12;
const FIGHT_SLACK = 0.2;
/** how much a soldier facing a foe gives way to a mate pressing on him (1: as much as anyone) */
const MATE_HOLD = 0.25;

const newSoldier = (k: number, x: number, y: number, hp: number): Soldier => ({
  k,
  x,
  y,
  hp,
  cd: 0,
  sw: -1,
  fu: 0,
  fk: 0,
  m: 1,
  hit: -9,
  w: 0,
});

const nextKey = (sol: readonly Soldier[]) => {
  let k = 0;
  for (const s of sol) if (s.k >= k) k = s.k + 1;
  return k;
};

/** some soldier of u is swinging at a foe soldier this moment */
export const crossing = (u: Unit) => !!u.sol && u.sol.some(s => s.sw >= 0);

/** the squad's head count and health from its soldiers */
export function syncUnit(u: Unit) {
  const sol = u.sol!;
  let hp = 0;
  for (const s of sol) hp += s.hp;
  const n = Math.max(1, sol.length);
  // (a squad that lost or gained soldiers is measured against its new strength)
  if (n !== u.n) u.maxhp = n * u.mhp;
  u.n = n;
  u.hp = hp;
}

/**
 * Where the soldiers of squad u stand in its ranks (n of them), tiles: its formation turned the way
 * it faces, or single file along it on a bridge (narrower than a squad).
 */
export function slotsOf(u: Unit, n: number): [number, number][] {
  const l = vecLen(u.hx, u.hy) || 1;
  const hx = u.hx / l;
  const hy = u.hy / l;
  const out: [number, number][] = [];
  if (n <= 1) {
    out.push([u.x, u.y]);
    return out;
  }
  // on its way onto a bridge, the squad falls into single file on the land before the planks
  // (KAN-154): its soldiers walk on one behind the other, nobody climbs on beside the file (one
  // standing at a bridge's end, holding it, keeps its front)
  const landing = u.path && u.path.length ? onLanding(u.x, u.y, hx, hy) : null;
  if (landing || overWater(u.x, u.y)) {
    // on a bridge the file runs along its planks, the way the squad faces (KAN-154): in a fight
    // too, so nobody stands over the water beside them
    let fx = hx;
    let fy = hy;
    const lane = landing || laneDir(u.x, u.y);
    if (lane) {
      const k = lane[0] * hx + lane[1] * hy < 0 ? -1 : 1;
      fx = lane[0] * k;
      fy = lane[1] * k;
    }
    for (let i = 0; i < n; i++) {
      const a = ((n - 1) / 2 - i) * FILE_STEP;
      out.push([u.x + fx * a, u.y + fy * a]);
    }
    return out;
  }
  const form = FORM[HEAVY_UNITS.has(u.type) ? 'heavy' : 'light'];
  const row = form[Math.min(n, form.length - 1)];
  for (let i = 0; i < n; i++) {
    // more soldiers than the table knows: the rest stand in the middle
    const [c, a] = row[i] ?? [0, 0];
    out.push(ashore(u.x - hy * c + hx * a, u.y + hx * c + hy * a, u.x, u.y));
  }
  return out;
}

/** (x, y) is on the land itself, as clear of the water, the mountains and the planks' sides as a
 * unit's centre keeps (KAN-168, KAN-169: the same smooth shore the map paints) */
const firm = (x: number, y: number) => onLand(x, y);

/**
 * A place in the ranks at (x, y) of a squad centred at (cx, cy) on the land, kept off the water's
 * edge (KAN-168): where it is when it and the ground round it are dry land, else the farthest point
 * toward the centre that is (a squad on a narrow neck of land or by the shore draws its flanks in),
 * else the centre. A soldier never stands with his feet over the water beside the land.
 */
function ashore(
  x: number,
  y: number,
  cx: number,
  cy: number,
): [number, number] {
  if (firm(x, y)) return [x, y];
  for (let k = 9; k >= 1; k--) {
    const px = cx + ((x - cx) * k) / 10;
    const py = cy + ((y - cy) * k) / 10;
    if (firm(px, py)) return [px, py];
  }
  return [cx, cy];
}

/**
 * Orders u's soldiers so that soldier i takes place i of its ranks, each going to the nearest free
 * place (the front first): called when the head count changes, so the ranks close up without
 * soldiers running across the squad.
 */
function reslot(u: Unit) {
  const sol = u.sol!;
  if (sol.length < 2) return;
  const spots = slotsOf(u, sol.length);
  const left = sol.slice();
  const out: Soldier[] = [];
  for (const [x, y] of spots) {
    let best = 0;
    let bd = Infinity;
    for (let j = 0; j < left.length; j++) {
      const d = dist(left[j].x, left[j].y, x, y);
      if (d < bd) {
        bd = d;
        best = j;
      }
    }
    out.push(left[best]);
    left.splice(best, 1);
  }
  sol.length = 0;
  for (const s of out) sol.push(s);
}

/** the soldiers of u, made on its first tick (each in his place, at full health shares) */
export function soldiersOf(u: Unit): Soldier[] {
  if (u.sol) return u.sol;
  const n = u.n || 1;
  const spots = slotsOf(u, n);
  const per = u.hp / n;
  // (a place over the water, a squad made by the shore: he starts at its centre, KAN-166)
  u.sol = spots.map(([x, y], i) =>
    walkable(x, y) ? newSoldier(i, x, y, per) : newSoldier(i, u.x, u.y, per),
  );
  return u.sol;
}

/**
 * Brings u's soldiers in step with its n and hp after something outside soldier-level fights
 * changed them (a new unit, healing, a perk): new soldiers join at the squad's centre, lost health
 * comes off the most wounded first, healing goes to them first too.
 */
export function reconcile(u: Unit) {
  const sol = soldiersOf(u);
  const n = u.n || 1;
  let changed = false;
  while (sol.length > n) {
    // the weakest leaves (the simulation took a soldier away without a fight)
    let w = 0;
    for (let i = 1; i < sol.length; i++) if (sol[i].hp < sol[w].hp) w = i;
    sol.splice(w, 1);
    changed = true;
  }
  if (sol.length < n) {
    let have = 0;
    for (const s of sol) have += s.hp;
    const per = Math.max(0, (u.hp - have) / (n - sol.length));
    while (sol.length < n) {
      sol.push(
        newSoldier(
          nextKey(sol),
          u.x,
          u.y,
          Math.min(per, Math.max(u.mhp, u.maxhp / n)),
        ),
      );
      changed = true;
    }
  }
  let sum = 0;
  for (const s of sol) sum += s.hp;
  const diff = u.hp - sum;
  if (Math.abs(diff) > 1e-9) {
    // most wounded first, both ways: healing tops them up, a loss finishes them
    const order = sol.slice().sort((a, b) => a.hp - b.hp || a.k - b.k);
    let left = Math.abs(diff);
    for (const s of order) {
      if (left <= 0) break;
      if (diff > 0) {
        const k = Math.min(left, Math.max(u.mhp, u.maxhp / n) - s.hp);
        if (k > 0) {
          s.hp += k;
          left -= k;
        }
      } else {
        const k = Math.min(left, s.hp);
        s.hp -= k;
        left -= k;
      }
    }
  }
  if (changed) reslot(u);
}

/**
 * The fallen soldiers of u leave its ranks (stats: one lost and, if a foe did it, one killed each).
 * The last one stays with no health when all fell: the caller kills the unit (which counts him).
 */
function dropFallen(u: Unit, by: number) {
  const sol = u.sol!;
  let lost = 0;
  for (let i = sol.length - 1; i >= 0; i--) {
    if (sol[i].hp > 1e-9) continue;
    if (sol.length === 1) {
      sol[0].hp = 0;
      break;
    }
    sol.splice(i, 1);
    lost++;
  }
  if (lost) {
    const vs = G.players[u.owner].stats;
    vs.unitsLost += lost;
    if (by >= 0) G.players[by].stats.kills += lost;
    else vs.starved += lost;
    reslot(u);
  }
  syncUnit(u);
}

/**
 * A blow of `dmg` on unit u (a tower's arrow, a stone, hunger): from (x, y) it hits the soldier
 * nearest that point, and what kills him goes on to the next nearest; without a point (hunger) every
 * soldier loses his share. Soldiers it kills fall; the unit's hp is then their sum (0: all fell).
 */
export function woundUnit(
  u: Unit,
  dmg: number,
  by: number,
  x?: number,
  y?: number,
) {
  const sol = soldiersOf(u);
  if (x === undefined || y === undefined) {
    const per = dmg / sol.length;
    for (const s of sol) s.hp -= per;
  } else {
    const order = sol
      .slice()
      .sort((a, b) => dist(a.x, a.y, x, y) - dist(b.x, b.y, x, y) || a.k - b.k);
    let left = dmg;
    for (const s of order) {
      if (left <= 0) break;
      const k = Math.min(left, s.hp);
      s.hp -= k;
      left -= k;
      s.hit = G.t;
    }
  }
  dropFallen(u, by);
}

/**
 * A blast at (x, y) (a catapult's stone, KAN-142): every soldier of a unit hostile to seat `by`
 * within `r` takes `dmg` falling off linearly to `edge` of it at r; the fallen fall, a unit whose
 * last soldier fell is killed. Units hit are marked struck now (lastHit).
 */
export function blast(
  x: number,
  y: number,
  r: number,
  dmg: number,
  edge: number,
  by: number,
) {
  const hitUnits: Unit[] = [];
  for (const i of unitsNear(x, y, r + 1)) {
    const u = G.units[i];
    if (u.dead || u.kind !== 'u' || !hostile(by, u.owner)) continue;
    let any = false;
    for (const s of soldiersOf(u)) {
      const d = dist(s.x, s.y, x, y);
      if (d > r) continue;
      s.hp -= dmg * (1 - (1 - edge) * (d / r));
      s.hit = G.t;
      any = true;
    }
    if (any) hitUnits.push(u);
  }
  for (const u of hitUnits) {
    u.lastHit = G.t;
    dropFallen(u, by);
    if (u.hp <= 1e-9) kill(u, false, by);
  }
  return hitUnits.length;
}

/**
 * Hands k soldiers of a over to b (a squad joining another, KAN-39): the ones nearest b go, as they
 * stand, and walk to their new places.
 */
export function takeSoldiers(a: Unit, b: Unit, k: number) {
  const from = soldiersOf(a);
  const to = soldiersOf(b);
  // (stronger soldiers, of a perk, keep their strength in their new squad)
  if (a.mhp > b.mhp) {
    b.mhp = a.mhp;
    b.maxhp = b.n * b.mhp;
  }
  for (let i = 0; i < k && from.length; i++) {
    let best = 0;
    let bd = Infinity;
    for (let j = 0; j < from.length; j++) {
      const d = dist(from[j].x, from[j].y, b.x, b.y);
      if (d < bd) {
        bd = d;
        best = j;
      }
    }
    const s = from.splice(best, 1)[0];
    s.k = nextKey(to);
    s.sw = -1;
    s.fu = 0;
    s.fk = 0;
    to.push(s);
  }
  if (from.length) {
    reslot(a);
    syncUnit(a);
  }
  reslot(b);
  syncUnit(b);
}

/** the soldiers of u past the first, split off as lone units (unsquad): each keeps his own body */
export function splitSoldiers(u: Unit): Soldier[] {
  const sol = soldiersOf(u);
  const out = sol.splice(1);
  syncUnit(u);
  return out;
}

/** a lone unit made of soldier s: it stands where he stands */
export function adoptSoldier(u: Unit, s: Soldier) {
  s.k = 0;
  s.sw = -1;
  s.fu = 0;
  s.fk = 0;
  u.x = s.x;
  u.y = s.y;
  u.sol = [s];
  syncUnit(u);
}

/** s steps toward (x, y) by at most `step` tiles, staying on ground troops can stand on */
function stepTo(
  s: Soldier,
  x: number,
  y: number,
  step: number,
  settle = SETTLE,
): boolean {
  const dx = x - s.x;
  const dy = y - s.y;
  const d = vecLen(dx, dy);
  // near enough: he stands, instead of shuffling to and fro over a hair; but one already on his
  // way walks on until he is really there (no walk, stop, walk, stop after a slowly moving place)
  if (d < (s.w ? SETTLE : settle)) {
    s.w = 0;
    return true;
  }
  s.w = 1;
  const k = d <= step ? 1 : step / d;
  const nx = s.x + dx * k;
  const ny = s.y + dy * k;
  if (stepOk(s.x, s.y, nx, ny)) {
    s.x = nx;
    s.y = ny;
    return true;
  }
  // a wall (a mountain, the water, a bridge's side, a building) in the way: he slides along it
  // (round a building at his full step, the way he leans: a post stands between him and his place)
  const e = alongEdge(s.x, s.y);
  if (!e) return false;
  let a = (dx * e[0] + dy * e[1]) * k;
  if (shutAt(nx, ny, BODY)) a = a < 0 ? -d * k : d * k;
  const sx = s.x + e[0] * a;
  const sy = s.y + e[1] * a;
  if (Math.abs(a) < 1e-6 || !stepOk(s.x, s.y, sx, sy)) return false;
  s.x = sx;
  s.y = sy;
  return true;
}

/** pushes s by (dx, dy) if he stays on ground troops can stand on */
function shove(s: Soldier, dx: number, dy: number) {
  // on a bridge only along its planks: nobody is pushed off it (KAN-154)
  const lane = laneDir(s.x, s.y);
  if (lane) {
    const k = dx * lane[0] + dy * lane[1];
    dx = lane[0] * k;
    dy = lane[1] * k;
  }
  const nx = s.x + dx;
  const ny = s.y + dy;
  if (walkable(nx, ny)) {
    s.x = nx;
    s.y = ny;
  }
}

/** how many soldiers of a squad in single file on a bridge cross blades at once (KAN-154) */
const HEADS = 1;

/**
 * The soldiers of u (in single file on a bridge) who may fight, as bits of their places: the HEADS
 * whose places stand nearest the nearest foe squad (the head of the file facing it)
 */
function headsOf(u: Unit, list: Unit[], spots: [number, number][]) {
  let fx = 0;
  let fy = 0;
  let fd = Infinity;
  for (const e of list) {
    if (e.dead) continue;
    const d = dist(u.x, u.y, e.x, e.y);
    if (d < fd) {
      fd = d;
      fx = e.x;
      fy = e.y;
    }
  }
  let bits = 0;
  for (let h = 0; h < HEADS; h++) {
    let best = -1;
    let bd = Infinity;
    for (let i = 0; i < spots.length; i++) {
      if (bits & (1 << i)) continue;
      const d = dist(spots[i][0], spots[i][1], fx, fy);
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    if (best >= 0) bits |= 1 << best;
  }
  return bits;
}

/** can u's soldiers cross blades at all (a melee squad that deals blows, not on a road task) */
const fights = (u: Unit) => melee(u) && !u.task && !!UNITS[u.type].dmg;

/** u's own foe squad when it stands close enough to cross blades, if any */
function engagedFoe(u: Unit): Unit | null {
  if (!u.tgt) return null;
  const t = G.byId.get(u.tgt);
  if (!t || t.dead || t.kind !== 'u' || !hostile(u.owner, t.owner)) return null;
  if (dist(u.x, u.y, t.x, t.y) > UNITS[u.type].range + ENGAGE) return null;
  // (no blades cross the water: a foe across a river is not in the fight)
  if (!openLine(u.x, u.y, t.x, t.y)) return null;
  return t;
}

/** how hard one blade of u lands on a soldier of t, before the swing's own bonus */
function bladeDamage(u: Unit, t: Unit) {
  const S = UNITS[u.type];
  let dmg = (S.dmg || 0) * (u.supplied ? 1 : 0.6);
  if (t.type === 'wagon') dmg *= Math.max(1, S.vsC);
  else {
    dmg *= MELEE_PACE;
    if (S.vsU) dmg *= S.vsU;
  }
  if (!S.noAmmo && u.ammo < 1) dmg *= 0.25;
  return dmg;
}

/** a soldier of unit u found by his number */
const soldierOf = (u: Unit, k: number) => {
  for (const s of u.sol!) if (s.k === k) return s;
  return null;
};

// scratch, reused every tick
const fighters: Unit[] = [];
const foesOf = new Map<Unit, Unit[]>();
const struck = new Map<Unit, number>();
const aimedAt = new Map<number, number>();
const SEATS_KEY = 64;
/** how much nearer the foe a soldier already faces looks to him, tiles (he sees a duel through) */
const STICK = 0.7;
/** how much farther a foe looks for every soldier of ours already facing him, tiles */
const SPREAD = 0.1;

/** the steps decided this tick: soldier, then goal x, y, the most he steps and how near is near enough */
const movers: Soldier[] = [];
const goals: number[] = [];
const plan = (
  u: Unit,
  s: Soldier,
  x: number,
  y: number,
  step: number,
  settle = SETTLE,
) => {
  movers.push(s);
  moverUnits.push(u);
  goals.push(x, y, step, settle);
};
const moverUnits: Unit[] = [];
/** every live soldier this tick, where each stood after his own step, and who was put back by fiat */
const starts: Soldier[] = [];
const stepped: number[] = [];
const snapped = new Set<Soldier>();

/** every live soldier in a fight this tick, with his unit: bodies push each other apart */
const bodies: Soldier[] = [];
const bodyUnit: Unit[] = [];
/** where each body stood when it was filed, and the index of them by tile (KAN-209) */
let bodyX = new Float64Array(64);
let bodyY = new Float64Array(64);
let bodyIndex: TileIndex | null = null;
const around: number[] = [];

/**
 * How a soldier finds the foe soldier he crosses blades with (KAN-209 spike): 'list' walks every
 * soldier of the foe squads close by, 'index' asks a point index of those soldiers for the ones
 * within FOE_LOOK of his place (the same foe, ties included), 'cache' keeps his foe for a few ticks
 * and looks again on his own tick only (not the same simulation: an experiment).
 */
export type FoeSearch = 'list' | 'index' | 'cache';
export let foeSearch: FoeSearch = 'list';
export function setFoeSearch(m: FoeSearch) {
  foeSearch = m;
}
/** with 'cache', a soldier looks for a foe again every this many ticks (spread by who he is) */
export const FOE_KEEP = 4;

/** the foe squads' soldiers filed for the search (by squad: a squad's soldiers one after another) */
let foeIndex: PointIndex | null = null;
let foeX = new Float64Array(64);
let foeY = new Float64Array(64);
let foeFid = new Int32Array(64);
let foeAt = new Int32Array(64);
let foeSnapped = new Uint8Array(64);
let foeHits = new Int32Array(64);
const foeSol: Soldier[] = [];
const foeUnits: Unit[] = [];
let fidStart = new Int32Array(64);
let listPos = new Int32Array(64);
let listTag = new Int32Array(64);
let listSerial = 0;
const fidOf = new Map<Unit, number>();
/** the fighter whose list is marked, and the tick's number (for 'cache') */
let listMarkedFor: Unit | null = null;
let tickNo = 0;
const snappedPts: number[] = [];

/** files the soldiers of every squad some fighter may cross blades with */
function fileFoes() {
  fidOf.clear();
  foeUnits.length = 0;
  foeSol.length = 0;
  snappedPts.length = 0;
  let n = 0;
  for (const u of fighters)
    for (const e of foesOf.get(u)!) {
      if (fidOf.has(e)) continue;
      const fid = foeUnits.length;
      fidOf.set(e, fid);
      foeUnits.push(e);
      if (fidStart.length <= fid + 1) {
        const a = new Int32Array(fidStart.length * 2);
        a.set(fidStart);
        fidStart = a;
        listPos = new Int32Array(a.length);
        listTag = new Int32Array(a.length);
        listSerial = 0;
      }
      fidStart[fid] = n;
      const sol = e.sol!;
      if (foeX.length < n + sol.length) {
        const cap = Math.max(n + sol.length, foeX.length * 2);
        const grow = <T extends Float64Array | Int32Array | Uint8Array>(
          a: T,
          b: T,
        ) => {
          b.set(a);
          return b;
        };
        foeX = grow(foeX, new Float64Array(cap));
        foeY = grow(foeY, new Float64Array(cap));
        foeFid = grow(foeFid, new Int32Array(cap));
        foeAt = grow(foeAt, new Int32Array(cap));
        foeSnapped = new Uint8Array(cap);
        foeHits = new Int32Array(cap);
      }
      for (let i = 0; i < sol.length; i++) {
        foeX[n] = sol[i].x;
        foeY[n] = sol[i].y;
        foeFid[n] = fid;
        foeAt[n] = i;
        foeSnapped[n] = 0;
        foeSol.push(sol[i]);
        n++;
      }
    }
  if (!foeIndex || foeIndex.kind !== spatialKind)
    foeIndex = makeIndex(2, MAP_W, MAP_H);
  foeIndex.build(foeX, foeY, n);
}

/** soldier i of u was put on his place by fiat: the search finds him there, not where he was filed */
function foeSnap(u: Unit, i: number) {
  const fid = fidOf.get(u);
  if (fid === undefined) return;
  const p = fidStart[fid] + i;
  if (foeSnapped[p]) return;
  foeSnapped[p] = 1;
  snappedPts.push(p);
}

/** marks the squads of list as this soldier's foes: listPos is where each stands in it */
function markList(list: Unit[]) {
  if (++listSerial > 0x3fffffff) {
    listTag.fill(0);
    listSerial = 1;
  }
  for (let j = 0; j < list.length; j++) {
    const fid = fidOf.get(list[j])!;
    listPos[fid] = j;
    listTag[fid] = listSerial;
  }
}

/** how a candidate ranks among equal scores: the order the list walk meets them in */
const order = (p: number) => listPos[foeFid[p]] * 4096 + foeAt[p];

/** the points to look at: the index's within [x0, x1) × [y0, y1), then those put back by fiat */
function foeCandidates(x0: number, y0: number, x1: number, y1: number) {
  let m = foeIndex!.box(x0, y0, x1, y1, foeHits);
  let k = 0;
  for (let j = 0; j < m; j++) {
    const p = foeHits[j];
    if (!foeSnapped[p] && listTag[foeFid[p]] === listSerial) foeHits[k++] = p;
  }
  m = k;
  for (const p of snappedPts)
    if (listTag[foeFid[p]] === listSerial) foeHits[m++] = p;
  return m;
}

/**
 * One tick of soldiers: keep them in step with their units, walk them to their places or to their
 * foes, start and land swings, push bodies apart, and let the fallen fall. Runs after the squads
 * moved (update.ts).
 */
export function stepSoldiers(dt: number) {
  const us = G.units;
  listMarkedFor = null;
  tickNo = Math.round(G.t / dt);
  fighters.length = 0;
  foesOf.clear();
  struck.clear();
  aimedAt.clear();
  for (const u of us) {
    if (u.dead) continue;
    reconcile(u);
    for (const s of u.sol!) if (s.cd > 0) s.cd -= dt;
    if (!fights(u)) continue;
    // the foes its soldiers may cross blades with: its target first, then any foe squad close by
    // (one beside it while it heads elsewhere, or with no foe of its own: its soldiers do not stand
    // idle next to the enemy)
    const t = engagedFoe(u);
    const list: Unit[] = t ? [t] : [];
    for (const i of unitsNear(u.x, u.y, 2)) {
      const e = us[i];
      if (e === t || e.dead || e.kind !== 'u' || !hostile(u.owner, e.owner))
        continue;
      if (dist(u.x, u.y, e.x, e.y) > UNITS[u.type].range + ENGAGE) continue;
      if (!openLine(u.x, u.y, e.x, e.y)) continue;
      soldiersOf(e);
      list.push(e);
    }
    if (!list.length) continue;
    fighters.push(u);
    foesOf.set(u, list);
  }
  if (foeSearch !== 'list') fileFoes();
  // every live soldier this tick (blows and the crowd may move each only so far, see below)
  starts.length = 0;
  for (const u of us) {
    if (u.dead) continue;
    for (const s of u.sol!) starts.push(s);
  }
  // every soldier acts on where everyone stood when the tick began (nobody gains by going first):
  // the swings due come down, then each decides where to step and whether to swing, then all step
  for (const u of us) {
    if (u.dead || !foesOf.has(u)) continue;
    for (const s of u.sol!)
      if (s.sw >= 0 && G.t + 1e-9 >= s.sw + WIND) land(u, s);
  }
  movers.length = 0;
  moverUnits.length = 0;
  goals.length = 0;
  for (const u of us) {
    if (u.dead) continue;
    const sol = u.sol!;
    const spots = slotsOf(u, sol.length);
    const step =
      UNITS[u.type].speed * (u.supplied ? 1 : 0.75) * SOLDIER_PACE * dt;
    const list = foesOf.get(u);
    // a squad in single file on a bridge fights with its head alone: the rest wait behind it and
    // step up as the one in front falls (KAN-154)
    const heads =
      list && sol.length > HEADS && laneDir(u.x, u.y)
        ? headsOf(u, list, spots)
        : -1;
    for (let i = 0; i < sol.length; i++) {
      const s = sol[i];
      const [px, py] = spots[i];
      if (dist(s.x, s.y, px, py) > SNAP) {
        s.x = px;
        s.y = py;
        snapped.add(s);
        if (foeSearch !== 'list') foeSnap(u, i);
      }
      if (!list) {
        s.sw = -1;
        s.fu = 0;
        plan(u, s, px, py, step);
        continue;
      }
      if (heads >= 0 && !(heads & (1 << i))) {
        // (a swing already wound up still comes down)
        if (s.sw < 0) {
          s.fu = 0;
          plan(u, s, px, py, step, FIGHT_SLACK);
        }
        continue;
      }
      // winding up: he stands
      if (s.sw >= 0) continue;
      // the foe soldier he crosses blades with: the nearest to his place; he sees a duel through,
      // prefers his squad's target and spares a foe others already face a little
      let foe: Soldier | null = null;
      let fu: Unit | null = null;
      let best = Infinity;
      if (foeSearch === 'list') {
        for (let j = 0; j < list.length; j++) {
          const e = list[j];
          if (e.dead) continue;
          for (const f of e.sol!) {
            if (f.hp <= 0) continue;
            const d = dist(px, py, f.x, f.y);
            if (d > FOE_LOOK) continue;
            const score =
              d +
              (e.id === s.fu && f.k === s.fk ? -STICK : 0) +
              (e.id === u.tgt ? 0 : 0.3) +
              SPREAD * (aimedAt.get(e.id * SEATS_KEY + f.k) ?? 0);
            if (score < best) {
              best = score;
              foe = f;
              fu = e;
            }
          }
        }
      } else {
        if (listMarkedFor !== u) {
          markList(list);
          listMarkedFor = u;
        }
        // (with 'cache': the foe he faced, while he still may, until his own tick to look again)
        if (
          foeSearch === 'cache' &&
          s.fu &&
          (u.id * 7 + s.k + tickNo) % FOE_KEEP !== 0
        ) {
          const fid = fidOf.get(G.byId.get(s.fu) as Unit);
          if (fid !== undefined && listTag[fid] === listSerial) {
            const e = foeUnits[fid];
            const f = e.dead ? null : soldierOf(e, s.fk);
            if (f && f.hp > 0 && dist(px, py, f.x, f.y) <= FOE_LOOK) {
              foe = f;
              fu = e;
            }
          }
        }
        if (!foe) {
          let bo = 0x7fffffff;
          const m = foeCandidates(
            px - FOE_LOOK - 1e-9,
            py - FOE_LOOK - 1e-9,
            px + FOE_LOOK + 1e-9,
            py + FOE_LOOK + 1e-9,
          );
          for (let j = 0; j < m; j++) {
            const p = foeHits[j];
            const e = foeUnits[foeFid[p]];
            if (e.dead) continue;
            const f = foeSol[p];
            if (f.hp <= 0) continue;
            const d = dist(px, py, f.x, f.y);
            if (d > FOE_LOOK) continue;
            const score =
              d +
              (e.id === s.fu && f.k === s.fk ? -STICK : 0) +
              (e.id === u.tgt ? 0 : 0.3) +
              SPREAD * (aimedAt.get(e.id * SEATS_KEY + f.k) ?? 0);
            const o = order(p);
            if (score < best || (score === best && o < bo)) {
              best = score;
              bo = o;
              foe = f;
              fu = e;
            }
          }
        }
      }
      if (!foe || !fu) {
        s.fu = 0;
        // in a fight he keeps near his place, not on the hair of it: the squad sways a little as
        // it fights, its soldiers do not shuffle after every sway
        plan(u, s, px, py, step, FIGHT_SLACK);
        continue;
      }
      const key = fu.id * SEATS_KEY + foe.k;
      aimedAt.set(key, (aimedAt.get(key) ?? 0) + 1);
      s.fu = fu.id;
      s.fk = foe.k;
      let d = dist(s.x, s.y, foe.x, foe.y);
      // his foe is not in reach yet but another is: he strikes that one now
      if (d > REACH + SOLDIER_R - 0.02 && s.cd <= 0) {
        if (foeSearch === 'list') {
          for (const e of list)
            if (!e.dead)
              for (const f of e.sol!) {
                if (f.hp <= 0) continue;
                const df = dist(s.x, s.y, f.x, f.y);
                if (df < d && openLine(s.x, s.y, f.x, f.y)) {
                  d = df;
                  foe = f;
                  fu = e;
                }
              }
        } else {
          // (the nearest with a clear line, the first in the list walk's order among the nearest)
          let bo = -1;
          const m = foeCandidates(
            s.x - d,
            s.y - d,
            s.x + d + 1e-9,
            s.y + d + 1e-9,
          );
          for (let j = 0; j < m; j++) {
            const p = foeHits[j];
            const e = foeUnits[foeFid[p]];
            if (e.dead) continue;
            const f = foeSol[p];
            if (f.hp <= 0) continue;
            const df = dist(s.x, s.y, f.x, f.y);
            const o = order(p);
            if (
              (df < d || (df === d && bo >= 0 && o < bo)) &&
              openLine(s.x, s.y, f.x, f.y)
            ) {
              d = df;
              bo = o;
              foe = f;
              fu = e;
            }
          }
        }
        s.fu = fu!.id;
        s.fk = foe!.k;
      }
      if (
        d <= REACH + SOLDIER_R - 0.02 &&
        s.cd <= 0 &&
        openLine(s.x, s.y, foe.x, foe.y)
      ) {
        // in reach (and not across the water): the swing starts
        s.sw = G.t;
        s.m = blowBonus(u, fu);
        s.cd = UNITS[u.type].cd * (0.9 + rand() * 0.2);
        continue;
      }
      // he steps up to stand a blade's length from his foe, never far from his place
      let gx = foe.x;
      let gy = foe.y;
      if (d > 1e-6) {
        gx = foe.x + ((s.x - foe.x) / d) * STAND;
        gy = foe.y + ((s.y - foe.y) / d) * STAND;
      }
      const off = dist(gx, gy, px, py);
      if (off > LEASH) {
        gx = px + ((gx - px) / off) * LEASH;
        gy = py + ((gy - py) / off) * LEASH;
      }
      plan(u, s, gx, gy, step, FIGHT_SETTLE);
    }
  }
  for (let i = 0; i < movers.length; i++) {
    const s = movers[i];
    let gx = goals[i * 4];
    let gy = goals[i * 4 + 1];
    // over a bridge's water he heads for the planks' middle line (he climbs on or off them at an
    // end: beside them there is no ground, KAN-154)
    const on = laneSpot(gx, gy);
    if (on) {
      gx = on.x;
      gy = on.y;
    }
    // walled off from where he is going (his squad went round a mountain or along the shore): he
    // makes for his squad's centre, the way it came; walled off from that too, he is put there
    if (!openLine(s.x, s.y, gx, gy)) {
      const u = moverUnits[i];
      // his squad on a bridge he cannot see over the water from where he stands: to the bridge's
      // end on his side first, the way the squad went on
      const end = openLine(s.x, s.y, u.x, u.y)
        ? null
        : wayOnto(u.x, u.y, s.x, s.y);
      if (end && openLine(s.x, s.y, end[0], end[1])) {
        stepTo(s, end[0], end[1], goals[i * 4 + 2], goals[i * 4 + 3]);
        continue;
      }
      if (!openLine(s.x, s.y, u.x, u.y)) {
        s.x = u.x;
        s.y = u.y;
        continue;
      }
      gx = u.x;
      gy = u.y;
    }
    stepTo(s, gx, gy, goals[i * 4 + 2], goals[i * 4 + 3]);
  }
  // where each stands after his own step: blows and the crowd move him at most PUSH_MAX from there
  stepped.length = 0;
  for (const s of starts) stepped.push(s.x, s.y);
  pushBodies();
  for (let i = 0; i < starts.length; i++) {
    const s = starts[i];
    if (snapped.has(s)) continue;
    // the crowd eases him aside, it never throws him
    const mx = stepped[i * 2];
    const my = stepped[i * 2 + 1];
    const pd = dist(mx, my, s.x, s.y);
    if (pd > PUSH_MAX) {
      const nx = mx + ((s.x - mx) / pd) * PUSH_MAX;
      const ny = my + ((s.y - my) / pd) * PUSH_MAX;
      if (walkable(nx, ny)) {
        s.x = nx;
        s.y = ny;
      } else {
        s.x = mx;
        s.y = my;
      }
    }
  }
  snapped.clear();
  // the fallen fall
  for (const [t, by] of struck) {
    if (t.dead) continue;
    dropFallen(t, by);
    if (t.hp <= 1e-9) kill(t, false, by);
  }
}

/** the swing of soldier s of u comes down: it lands if his foe's body is still within reach */
function land(u: Unit, s: Soldier) {
  s.sw = -1;
  const t = s.fu ? G.byId.get(s.fu) : undefined;
  if (!t || t.dead || t.kind !== 'u' || !t.sol) return;
  const f = soldierOf(t, s.fk);
  if (!f || f.hp <= 0) return;
  const d = dist(s.x, s.y, f.x, f.y);
  if (d > REACH + SOLDIER_R) return;
  f.hp -= bladeDamage(u, t) * s.m;
  f.hit = G.t;
  t.lastHit = G.t;
  if (!UNITS[u.type].noAmmo) u.ammo = Math.max(0, u.ammo - 1 / (u.n || 1));
  // the charge is spent by its first blow
  u.chg = 0;
  // (he does not move: the front end shows him reel from the blow, the simulation keeps him where
  // he stands, so nobody shakes under a rain of blows)
  struck.set(t, u.owner);
}

/** soldiers in fights do not stand inside each other: foes keep BODY_GAP, mates MATE_GAP */
function pushBodies() {
  bodies.length = 0;
  bodyUnit.length = 0;
  const seen = new Set<Unit>();
  const add = (u: Unit) => {
    if (seen.has(u) || u.dead) return;
    seen.add(u);
    for (const s of u.sol!) {
      bodies.push(s);
      bodyUnit.push(u);
    }
  };
  for (const u of fighters) {
    add(u);
    for (const e of foesOf.get(u)!) add(e);
  }
  const n = bodies.length;
  if (bodyX.length < n) {
    bodyX = new Float64Array(Math.max(n, bodyX.length * 2));
    bodyY = new Float64Array(bodyX.length);
  }
  for (let i = 0; i < n; i++) {
    bodyX[i] = bodies[i].x;
    bodyY[i] = bodies[i].y;
  }
  if (!bodyIndex || bodyIndex.kind !== spatialKind)
    bodyIndex = new TileIndex(MAP_W, MAP_H, 2);
  bodyIndex.build(bodyX, bodyY, n);
  for (let i = 0; i < n; i++) {
    const a = bodies[i];
    const ua = bodyUnit[i];
    // (the bodies on the 3 × 3 tiles round where he stands now, by where they stood when filed)
    for (const j of bodyIndex.around(
      Math.floor(a.x),
      Math.floor(a.y),
      0,
      around,
      null,
    )) {
      if (j <= i) continue;
      const b = bodies[j];
      const ub = bodyUnit[j];
      const foes = hostile(ua.owner, ub.owner);
      const gap = foes ? BODY_GAP : MATE_GAP;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      if (Math.abs(dx) >= gap || Math.abs(dy) >= gap) continue;
      const d = vecLen(dx, dy);
      if (d >= gap) continue;
      // two soldiers on one spot: they part along a fixed way
      const ux = d > 1e-6 ? dx / d : 1;
      const uy = d > 1e-6 ? dy / d : 0;
      // between foes, one winding up a swing holds his ground and the other gives way (both
      // give way when both swing); between mates, one facing a foe gives way only a little
      // (bodies never stand in each other, but nobody shakes under his mates' elbows)
      let ga = foes ? (a.sw >= 0 ? 0 : 1) : a.fu ? MATE_HOLD : 1;
      let gb = foes ? (b.sw >= 0 ? 0 : 1) : b.fu ? MATE_HOLD : 1;
      if (!ga && !gb) ga = gb = 1;
      const push = ((gap - d) / (ga + gb)) * PUSH_SOFT;
      if (ga) shove(a, -ux * push * ga, -uy * push * ga);
      if (gb) shove(b, ux * push * gb, uy * push * gb);
    }
  }
}
