// KAN-166: bridges in every case. A bridge is walked on and off at its two ends only (KAN-154), and
// that must hold on a bridge of any slope and length, with a post (or a mountain, a forest, another
// bridge, a narrow spit) at its end, for squads, lone soldiers, catapults and golems, alone, in a
// group or meeting head on, on a march, sent onto the planks or after a foe beyond them, in a fight
// and when the bridge burns. Every case is watched tick by tick: nobody stands in the water, nobody
// over the planks off their middle line, nobody climbs on from the side, nobody jumps or jitters,
// and everybody gets where he was sent.
import { MapKind, type UnitType } from '@kingmap-rts/kingsmap-types';
import { describe, expect, it } from 'vitest';
import { createGame, rules, type Game } from '../src/index';
import type { Building, Link, Unit } from '../src/sim/world/types';
import { Terrain } from '../src/sim/config/map';
import { addBuilding, addConvoy, addUnit } from '../src/sim/world/entities';
import { BODY, FOOTPRINT } from '../src/sim/config/buildings';
import { recomputeNetwork } from '../src/sim/systems/network';
import { findPath } from '../src/sim/systems/pathfinding';
import { bridgeLanes } from '../src/sim/systems/roads';
import { G, terrainMap } from '../src/sim/state';
import { STRIP } from '../src/sim/systems/bridges';
import { clearAt, terrainChanged, walkable } from '../src/sim/world/terrain';
import { addPost } from './support/post';
import { offGround } from './support/ground';
import { NAV_R, waterOf } from '../src/sim/world/navmesh';
import { sampleField } from '../src/sim/world/field';
import { buildingAt } from '../src/sim/world/footprints';

const { MAP_W, MAP_H } = rules;

/** a lane of a bridge as the test reads it: its ends and where the water under it begins and ends */
interface Lane {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  len: number;
  ux: number;
  uy: number;
  w0: number;
  w1: number;
  /** every point along it where the water begins or ends (a lane over a thin spit has more than
   * two: KAN-169's generator draws such spits) */
  edges: number[];
}

/** off the land itself: on a bridge's planks, or in the water (the ground's own edge: a post's
 * footprint is land) */
const wet = (x: number, y: number) => offGround(x, y);

function lanesOf(l: { a: Building; b: Building }): Lane[] {
  const ls = bridgeLanes(terrainMap, l.a.x, l.a.y, l.b.x, l.b.y);
  const out: Lane[] = [];
  for (let i = 0; i < ls.length; i += 4) {
    const [x0, y0, x1, y1] = [ls[i], ls[i + 1], ls[i + 2], ls[i + 3]];
    const len = Math.hypot(x1 - x0, y1 - y0);
    const ux = (x1 - x0) / len;
    const uy = (y1 - y0) / len;
    let w0 = len;
    let w1 = 0;
    const edges: number[] = [];
    let was: boolean | null = null;
    for (let t = 0; t <= len; t += 0.02) {
      const w = wet(x0 + ux * t, y0 + uy * t);
      if (w) {
        w0 = Math.min(w0, t);
        w1 = Math.max(w1, t);
      }
      if (was !== null && w !== was) edges.push(t);
      was = w;
    }
    out.push({ x0, y0, x1, y1, len, ux, uy, w0, w1, edges });
  }
  return out;
}

/** where (x, y) lies against a lane: along it (t) and off its segment (d) */
function against(L: Lane, x: number, y: number) {
  const t = (x - L.x0) * L.ux + (y - L.y0) * L.uy;
  const c = Math.max(0, Math.min(L.len, t));
  return { t, d: Math.hypot(x - L.x0 - L.ux * c, y - L.y0 - L.uy * c) };
}

/**
 * An open plain and a river crossing it, the bridge of seat 0's road over it. The river is a band
 * `width` tiles wide across the way (dx, dy) from the posts' midpoint (cx, cy), 40 tiles long, so
 * walking round it takes a long while; seat 0's posts stand on its banks right at the water, so
 * the bridge's ends touch the post's tile. `extra` shapes the ground more before the roads are laid.
 */
function crossing(o: {
  dx: number;
  dy: number;
  width: number;
  cx?: number;
  cy?: number;
  extra?: (set: (x: number, y: number, t: Terrain) => void) => void;
  foe?: boolean;
}) {
  const game = createGame({
    seed: 21,
    headless: true,
    humans: { 0: 'me', 1: 'foe' },
  });
  const W = game.world;
  for (const b of W.buildings)
    if (b.type !== 'hq' || b.owner > 1) b.dead = true;
  for (const u of W.units) u.dead = true;
  for (const p of W.players) if (p.id > 1) p.alive = false;
  for (let k = 0; k < terrainMap.length; k++) terrainMap[k] = Terrain.Plain;
  const cx = o.cx ?? 60;
  const cy = o.cy ?? 40;
  const l = Math.hypot(o.dx, o.dy);
  const ux = o.dx / l;
  const uy = o.dy / l;
  for (let y = 0; y < MAP_H; y++)
    for (let x = 0; x < MAP_W; x++) {
      const px = x + 0.5 - (cx + 0.5);
      const py = y + 0.5 - (cy + 0.5);
      const along = px * ux + py * uy;
      const across = -px * uy + py * ux;
      if (Math.abs(along) < o.width / 2 && Math.abs(across) < 20)
        terrainMap[y * MAP_W + x] = Terrain.Water;
    }
  const set = (x: number, y: number, t: Terrain) => {
    terrainMap[y * MAP_W + x] = t;
  };
  o.extra?.(set);
  terrainChanged();
  // the posts: on each bank along the way, as near the water as a post may stand (its whole
  // footprint on the land, KAN-169); on ground too narrow for that (a spit), where it is widest
  const post = (s: number): [number, number] => {
    let best: [number, number] | null = null;
    let bc = NAV_R;
    for (let r = o.width / 2; r < o.width / 2 + 3; r += 0.05) {
      const x = cx + 0.5 + ux * r * s;
      const y = cy + 0.5 + uy * r * s;
      const c = clearAt(x, y);
      if (c >= FOOTPRINT.depot) return [x, y];
      if (c > bc) {
        bc = c;
        best = [x, y];
      }
    }
    if (best) return best;
    throw new Error('no bank');
  };
  const [ax, ay] = post(-1);
  const [bx, by] = post(1);
  W.players[0].hq.x = Math.round(ax - ux * 7) + 0.5;
  W.players[0].hq.y = Math.round(ay - uy * 7) + 0.5;
  W.players[1].hq.x = 110.5;
  W.players[1].hq.y = 75.5;
  const a = addBuilding('depot', 0, ax, ay);
  const b = addBuilding('depot', 0, bx, by);
  recomputeNetwork();
  game.step();
  const link = W.links.find(
    k => (k.a === a && k.b === b) || (k.a === b && k.b === a),
  );
  expect(link, 'the road between the posts').toBeTruthy();
  const lanes = lanesOf(link!);
  expect(lanes.length).toBeGreaterThan(0);
  return { game, a, b, link: link!, lanes, ux, uy };
}

const squad = (
  owner: number,
  x: number,
  y: number,
  n: number,
  type: UnitType = 'inf',
) => {
  const u = addUnit(type, owner, x, y);
  u.n = n;
  u.hp = u.maxhp = u.mhp * n;
  u.supplied = true;
  return u;
};

/** the nearest walkable point to (x, y) (a start or a goal that fell in the water) */
function dryNear(x: number, y: number, offBuildings = false): [number, number] {
  for (let r = 0; r < 6; r += 0.25)
    for (let k = 0; k < 16; k++) {
      const px = x + Math.cos((k * Math.PI) / 8) * r;
      const py = y + Math.sin((k * Math.PI) / 8) * r;
      // (and, `offBuildings`, off the buildings' ground: a squad sent into a post's gateway
      // stands its ranks round it, two tiles off)
      if (
        walkable(px, py) &&
        !wet(px, py) &&
        !(offBuildings && buildingAt(px, py, 1))
      )
        return [px, py];
    }
  throw new Error('no dry ground');
}

/**
 * Steps the match up to `secs` seconds (or until `done`), watching every body (each unit and each
 * of its soldiers): never in the water off a bridge, never over the planks farther than ROOM off
 * the middle line, never climbing on or off them from the side (from a point off the line, or
 * beside the planks rather than past their ends), never moving farther than a step in a tick.
 */
function watch(
  game: Game,
  lanes: Lane[],
  secs: number,
  keep: Unit[] = [],
  done?: () => boolean,
  only?: Unit[],
) {
  const was = new Map<object, [number, number]>();
  let jump = 0;
  for (let i = 0; i < secs * 10; i++) {
    for (const u of keep) u.supplied = true;
    game.step();
    for (const u of only ?? G.units) {
      if (u.dead) continue;
      for (const b of [u as { x: number; y: number }, ...(u.sol || [])]) {
        const p = was.get(b);
        was.set(b, [b.x, b.y]);
        if (p) jump = Math.max(jump, Math.hypot(b.x - p[0], b.y - p[1]));
        if (!wet(b.x, b.y)) continue;
        if (!walkable(b.x, b.y))
          expect.fail(
            `a body of unit ${u.id} in the water at ${b.x.toFixed(2)},${b.y.toFixed(2)}`,
          );
        const near = lanes
          .map(L => against(L, b.x, b.y))
          .sort((m, n) => m.d - n.d)[0];
        // (over the water itself: a body on the shore's rim, a bridge's landing, is on the land)
        if (near.d > ROOM && sampleField(waterOf(terrainMap), b.x, b.y) >= 0.5)
          expect.fail(
            `a ${b === u ? 'unit' : 'soldier'} of unit ${u.id} ${near.d.toFixed(2)} off the planks' middle at ${b.x.toFixed(2)},${b.y.toFixed(2)} (the unit at ${u.x.toFixed(2)},${u.y.toFixed(2)}, path ${JSON.stringify(u.path?.slice(0, 3))})`,
          );
        if (p && !wet(p[0], p[1])) {
          // it stepped on from the land: from the line, past the water's end (or from a dry
          // spit by the planks' line, KAN-169: the smooth coast may leave ground under a bridge a
          // little way past where its water begins, and the ranks step off it onto the planks)
          const ok = lanes.some(L => {
            const q = against(L, p[0], p[1]);
            return (
              (q.d <= SIDE &&
                (q.t <= L.w0 + END ||
                  q.t >= L.w1 - END ||
                  L.edges.some(e => Math.abs(q.t - e) <= END))) ||
              (q.d <= SIDE && q.t >= L.w0 && q.t <= L.w1)
            );
          });
          if (!ok)
            expect.fail(
              `a body of unit ${u.id} climbed on the planks from the side, from ${p[0].toFixed(2)},${p[1].toFixed(2)}`,
            );
        }
      }
    }
    if (done?.()) return { jump, t: i / 10 };
  }
  return { jump, t: secs };
}

/** a body over the water stands on the planks: within STRIP of their middle line (KAN-169) */
const ROOM = STRIP + 1e-9;
/** a body steps onto the planks from the land this close to their line… */
const SIDE = 0.45;
/** …and this near (along it) to where the water under them begins or ends, tiles */
const END = 0.6;
/** the most a body moves in a tick: a soldier's step (1.6 × his squad's pace), tiles */
const STEP = 0.25;

const arrived =
  (us: Unit[], x: number, y: number, r = 2) =>
  () =>
    us.every(
      u => u.dead || (Math.hypot(u.x - x, u.y - y) < r && !u.path?.length),
    );

/** the way (and its back) across a bridge for a case: start before the near end, goal past the far */
function ends(c: ReturnType<typeof crossing>, back = 3, on = 3) {
  const { a, b, ux, uy } = c;
  const from = dryNear(a.x - ux * back, a.y - uy * back);
  const to = dryNear(b.x + ux * on, b.y + uy * on);
  return { from, to };
}

const ORIENTATIONS: [string, number, number][] = [
  ['east-west', 1, 0],
  ['north-south', 0, 1],
  ['diagonal ↘ (north-west to south-east)', 1, 1],
  ['diagonal ↗ (south-west to north-east)', 1, -1],
  ['slanting 2:1', 2, 1],
  ['steep 1:2', 1, -2],
];

describe('a squad crosses a bridge of any slope and length by its ends (KAN-166)', () => {
  for (const [name, dx, dy] of ORIENTATIONS)
    for (const [size, width] of [
      ['short', 2],
      ['long', 5],
    ] as [string, number][])
      it(`${size}, ${name}, a post right at each end, there and back`, () => {
        const c = crossing({ dx, dy, width });
        const { from, to } = ends(c);
        const u = squad(0, from[0], from[1], 3);
        const v = squad(0, to[0], to[1], 5);
        c.game.apply(0, {
          t: 'move',
          ids: [u.id],
          x: to[0],
          y: to[1],
          mode: 'move',
        });
        c.game.apply(0, {
          t: 'move',
          ids: [v.id],
          x: from[0],
          y: from[1],
          mode: 'move',
        });
        const r = watch(
          c.game,
          c.lanes,
          40,
          [u, v],
          () =>
            arrived([u], to[0], to[1])() && arrived([v], from[0], from[1])(),
        );
        expect(r.t, 'both got over').toBeLessThan(40);
        expect(r.jump).toBeLessThan(STEP);
      });
});

describe('the user case: a diagonal bridge with a post on the shore at its end (KAN-166)', () => {
  it('squads come at it from every side of the post and walk on at the end, no jitter', () => {
    for (const [sx, sy] of [
      [-3, 0],
      [0, -3],
      [-3, -3],
      [-2, 1],
      [1, -2],
    ]) {
      const c = crossing({ dx: 1, dy: 1, width: 4 });
      const { to } = ends(c);
      const from = dryNear(c.a.x + sx, c.a.y + sy);
      const u = squad(0, from[0], from[1], 3);
      c.game.apply(0, {
        t: 'move',
        ids: [u.id],
        x: to[0],
        y: to[1],
        mode: 'move',
      });
      let travel = 0;
      let last = [u.x, u.y];
      const r = watch(c.game, c.lanes, 30, [u], () => {
        travel += Math.hypot(u.x - last[0], u.y - last[1]);
        last = [u.x, u.y];
        return arrived([u], to[0], to[1])();
      });
      expect(r.t, `from ${sx},${sy}`).toBeLessThan(30);
      // no jitter: the walk is not much longer than the way
      const way = findPath(from[0], from[1], to[0], to[1])!;
      expect(travel).toBeLessThan(way.length * 1.5 + 4);
      expect(r.jump).toBeLessThan(STEP);
    }
  });
});

describe('the case from staging: continent seed 5, a diagonal bridge to a post on the shore (KAN-166)', () => {
  it('a squad below the post walks onto the bridge and over it, no jitter at its end', () => {
    // the road (85, 21)–(81, 28) crosses a lake north-west to south-east; the post (81, 28)
    // stands where the bridge touches the shore, and the planks run over a corner of the land
    // (the posts are laid as the match laid them, on the same map, not by replaying its bots)
    const game = createGame({ seed: 5, headless: true, humans: { 0: 'me' } });
    for (const b of G.buildings)
      if (b.type !== 'hq' || b.owner > 0) b.dead = true;
    for (const u of G.units) u.dead = true;
    for (const p of G.players) if (p.id > 0) p.alive = false;
    G.players[0].hq.x = 78.5;
    G.players[0].hq.y = 34.5;
    const pa = addPost('depot', 0, 81, 28);
    const pb = addPost('depot', 0, 85, 21);
    recomputeNetwork();
    game.step();
    const l = G.links.find(
      k => (k.a === pa && k.b === pb) || (k.a === pb && k.b === pa),
    );
    expect(l, 'the road of the case').toBeTruthy();
    // (KAN-169: on the smooth shore the road keeps to the land round the lake's corner, which the
    // tiles had as water: there may be no bridge left at all; the walk must be smooth either way)
    G.players[l!.owner].bot = false;
    for (const [sx, sy] of [
      [80.5, 30.2],
      [82.5, 30.0],
      [78.5, 30.5],
    ]) {
      const snap = game.snapshot();
      const u = squad(l!.owner, sx, sy, 3);
      game.apply(l!.owner, {
        t: 'move',
        ids: [u.id],
        x: 84 + 0.5,
        y: 22 + 0.5,
        mode: 'move',
      });
      let travel = 0;
      let last = [u.x, u.y];
      const r = watch(
        game,
        lanesOf(l!),
        30,
        [u],
        () => {
          travel += Math.hypot(u.x - last[0], u.y - last[1]);
          last = [u.x, u.y];
          return arrived([u], 84.5, 22.5)();
        },
        [u],
      );
      expect(r.t, `from ${sx},${sy}`).toBeLessThan(30);
      expect(travel).toBeLessThan(16);
      game.restore(snap);
    }
  });
});

describe("what stands at a bridge's end does not bar it (KAN-166)", () => {
  const cases: [
    string,
    (
      set: (x: number, y: number, t: Terrain) => void,
      cx: number,
      cy: number,
    ) => void,
  ][] = [
    [
      'a mountain beside the end',
      (set, cx, cy) => {
        for (let k = 0; k < 4; k++)
          set(cx - 4 + k, cy - 6 + k, Terrain.Mountain);
      },
    ],
    [
      'a forest round the end',
      (set, cx, cy) => {
        for (let y = cy - 6; y <= cy - 1; y++)
          for (let x = cx - 6; x <= cx - 1; x++)
            if (terrainMap[y * MAP_W + x] === Terrain.Plain)
              set(x, y, Terrain.Forest);
      },
    ],
    [
      'the end on a narrow spit',
      (set, cx, cy) => {
        // water all round the near bank but a spit out to it (a staircase two tiles wide: a chain
        // of tiles touching only at their corners is no way for anyone)
        for (let y = cy - 9; y <= cy - 1; y++)
          for (let x = cx - 9; x <= cx - 1; x++)
            if (x - cx - (y - cy) < 0 || x - cx - (y - cy) > 1)
              set(x, y, Terrain.Water);
      },
    ],
  ];
  for (const [name, shape] of cases)
    it(`${name}: a squad and a lone soldier get over, a diagonal bridge`, () => {
      const c = crossing({
        dx: 1,
        dy: 1,
        width: 3,
        extra: set => shape(set, 60, 40),
      });
      const { to } = ends(c, 2);
      const from = dryNear(c.a.x - c.ux * 2, c.a.y - c.uy * 2);
      const us = [squad(0, from[0], from[1], 5), squad(0, from[0], from[1], 1)];
      for (const u of us)
        c.game.apply(0, {
          t: 'move',
          ids: [u.id],
          x: to[0],
          y: to[1],
          mode: 'move',
        });
      const r = watch(c.game, c.lanes, 40, us, arrived(us, to[0], to[1], 2.5));
      c.game.step();
      expect(r.t).toBeLessThan(40);
    });

  it('another bridge from the same post: troops take the one they were sent over', () => {
    const c = crossing({
      dx: 1,
      dy: 0,
      width: 3,
      extra: set => {
        // a second river north of the first one's near post, crossed by a second road from it
        for (let y = 34; y <= 36; y++)
          for (let x = 50; x <= 58; x++) set(x, y, Terrain.Water);
      },
    });
    const d = addPost('depot', 0, c.a.x, 32);
    recomputeNetwork();
    c.game.step();
    const second = G.links.find(
      k => (k.a === c.a && k.b === d) || (k.a === d && k.b === c.a),
    );
    expect(second).toBeTruthy();
    const lanes = [...c.lanes, ...lanesOf(second!)];
    const { to } = ends(c);
    const u = squad(0, d.x, d.y + 1, 3);
    c.game.apply(0, {
      t: 'move',
      ids: [u.id],
      x: to[0],
      y: to[1],
      mode: 'move',
    });
    const r = watch(c.game, lanes, 50, [u], arrived([u], to[0], to[1]));
    expect(r.t).toBeLessThan(50);
  });
});

describe('who and how many cross (KAN-166)', () => {
  it('several squads in a row, one group order', () => {
    const c = crossing({ dx: 1, dy: 1, width: 4 });
    const { from, to } = ends(c, 4, 4);
    const us = [0, 1, 2, 3].map(k =>
      squad(0, from[0] - c.ux * k, from[1] - c.uy * k, 3 + (k % 3)),
    );
    c.game.apply(0, {
      t: 'move',
      ids: us.map(u => u.id),
      x: to[0],
      y: to[1],
      mode: 'move',
    });
    const r = watch(c.game, c.lanes, 60, us, arrived(us, to[0], to[1], 4));
    expect(r.t).toBeLessThan(60);
  });

  it('squads meeting head on pass each other', () => {
    for (const [dx, dy] of [
      [1, 1],
      [1, -2],
    ]) {
      const c = crossing({ dx, dy, width: 4 });
      const { from, to } = ends(c);
      const east = [
        squad(0, from[0], from[1], 5),
        squad(0, from[0], from[1], 3),
      ];
      const west = [squad(0, to[0], to[1], 5), squad(0, to[0], to[1], 2)];
      c.game.apply(0, {
        t: 'move',
        ids: east.map(u => u.id),
        x: to[0],
        y: to[1],
        mode: 'move',
      });
      c.game.apply(0, {
        t: 'move',
        ids: west.map(u => u.id),
        x: from[0],
        y: from[1],
        mode: 'move',
      });
      const r = watch(
        c.game,
        c.lanes,
        60,
        [...east, ...west],
        () =>
          arrived(east, to[0], to[1], 3)() &&
          arrived(west, from[0], from[1], 3)(),
      );
      expect(r.t, `${dx},${dy}`).toBeLessThan(60);
    }
  });

  for (const [what, type, n] of [
    ['lone soldiers', 'inf', 1],
    ['a catapult', 'siege', 1],
    ['golems', 'golem', 3],
    ['raiders', 'raid', 1],
  ] as [string, UnitType, number][])
    it(`${what} cross a diagonal bridge`, () => {
      const c = crossing({ dx: 1, dy: -1, width: 4 });
      const { from, to } = ends(c);
      const us = [squad(0, from[0], from[1], n, type)];
      if (n === 1) us.push(squad(0, from[0] - c.ux, from[1] - c.uy, 1, type));
      c.game.apply(0, {
        t: 'move',
        ids: us.map(u => u.id),
        x: to[0],
        y: to[1],
        mode: 'move',
      });
      const r = watch(c.game, c.lanes, 60, us, arrived(us, to[0], to[1], 3));
      expect(r.t).toBeLessThan(60);
    });

  it("caravans still drive the road over a diagonal bridge (they keep to the road's route)", () => {
    const c = crossing({ dx: 1, dy: 1, width: 4 });
    // a caravan sent from the far post to the near one
    let over = 0;
    for (let i = 0; i < 300; i++) {
      if (i % 50 === 0) {
        addConvoy(c.b, c.a, {
          food: 5,
          wood: 0,
          stone: 0,
          steel: 0,
          crystal: 0,
        } as never);
      }
      c.game.step();
      for (const k of G.convoys) {
        if (k.dead || !wet(k.x, k.y)) continue;
        over++;
        // never off the road into the open water
        expect(walkable(k.x, k.y)).toBe(true);
      }
    }
    expect(over, 'caravans drove over the bridge').toBeGreaterThan(0);
  });
});

describe('orders across a bridge (KAN-166)', () => {
  it('sent to the middle of the planks: the squad walks on at the end and stands by the bridge', () => {
    const c = crossing({ dx: 1, dy: 1, width: 5 });
    const { from } = ends(c);
    const L = c.lanes[0];
    const mid = [
      L.x0 + L.ux * ((L.w0 + L.w1) / 2),
      L.y0 + L.uy * ((L.w0 + L.w1) / 2),
    ];
    const u = squad(0, from[0], from[1], 3);
    c.game.apply(0, {
      t: 'move',
      ids: [u.id],
      x: mid[0],
      y: mid[1],
      mode: 'move',
    });
    const r = watch(c.game, c.lanes, 30, [u], () => !u.path?.length);
    expect(r.t).toBeLessThan(30);
  });

  it('ordered at a foe beyond the bridge: the squad crosses at the end and fights it', () => {
    const c = crossing({ dx: 1, dy: -1, width: 4 });
    const { from, to } = ends(c);
    const u = squad(0, from[0], from[1], 5);
    const foe = squad(1, to[0], to[1], 2);
    c.game.apply(0, { t: 'attack', ids: [u.id], target: foe.id });
    const r = watch(c.game, c.lanes, 60, [u, foe], () => !!foe.dead);
    expect(r.t).toBeLessThan(60);
    expect(u.dead).toBeFalsy();
  });
});

describe('fights on a slanting bridge (KAN-166)', () => {
  /** swinging soldiers of a seat */
  const swinging = (seat: number) => {
    let n = 0;
    for (const u of G.units)
      if (!u.dead && u.owner === seat)
        for (const s of u.sol || []) if (s.sw >= 0) n++;
    return n;
  };

  it('two columns meet on a diagonal bridge: heads only, nobody over the water', () => {
    const c = crossing({ dx: 1, dy: 1, width: 5 });
    const { from, to } = ends(c, 1.5, 1.5);
    const ours = squad(0, from[0], from[1], 5);
    const foe = squad(1, to[0], to[1], 5);
    c.game.apply(0, { t: 'attack', ids: [ours.id], target: foe.id });
    c.game.apply(1, { t: 'attack', ids: [foe.id], target: ours.id });
    let most = 0;
    for (let s = 0; s < 80 && !(ours.dead || foe.dead); s++) {
      watch(c.game, c.lanes, 1, [ours, foe]);
      most = Math.max(most, swinging(0), swinging(1));
    }
    expect(ours.dead || foe.dead).toBe(true);
    expect(most).toBeLessThanOrEqual(1);
  });

  for (const side of ['near', 'far'])
    it(`a squad holds the ${side} bank of a steep bridge: the column comes off it one by one`, () => {
      const c = crossing({ dx: 1, dy: -2, width: 4 });
      const near = side === 'near';
      const hold = near ? c.a : c.b;
      const come = near ? c.b : c.a;
      const dir = near ? 1 : -1;
      const at = dryNear(hold.x - c.ux * dir, hold.y - c.uy * dir);
      const ours = squad(0, at[0], at[1], 5);
      ours.hx = c.ux * dir;
      ours.hy = c.uy * dir;
      const st = dryNear(come.x + c.ux * dir, come.y + c.uy * dir);
      const foe = squad(1, st[0], st[1], 5);
      c.game.apply(1, { t: 'attack', ids: [foe.id], target: ours.id });
      const r = watch(
        c.game,
        c.lanes,
        80,
        [ours, foe],
        () => !!foe.dead || !!ours.dead,
      );
      expect(r.t).toBeLessThan(80);
      expect(foe.dead).toBe(true);
    });
});

describe('a bridge that burns (KAN-166)', () => {
  const burn = (l: Link) => G.sab.set(l.key, G.t + 1000);

  it('under a squad on a diagonal bridge: it wades ashore and goes round', () => {
    const c = crossing({ dx: 1, dy: 1, width: 4 });
    const { from, to } = ends(c);
    const u = squad(0, from[0], from[1], 3);
    c.game.apply(0, {
      t: 'move',
      ids: [u.id],
      x: to[0],
      y: to[1],
      mode: 'move',
    });
    // until it stands over the water
    for (let i = 0; i < 300 && !wet(u.x, u.y); i++) c.game.step();
    expect(wet(u.x, u.y)).toBe(true);
    burn(c.link);
    for (let i = 0; i < 60; i++) c.game.step();
    // ashore again, not stuck in the river
    expect(wet(u.x, u.y)).toBe(false);
    for (const s of u.sol!) expect(wet(s.x, s.y)).toBe(false);
  });

  it('before a squad on its way to it: the squad finds another way, nobody steps on the water', () => {
    const c = crossing({ dx: 1, dy: 1, width: 4 });
    const { from, to } = ends(c, 6);
    const u = squad(0, from[0], from[1], 3);
    c.game.apply(0, {
      t: 'move',
      ids: [u.id],
      x: to[0],
      y: to[1],
      mode: 'move',
    });
    for (let i = 0; i < 10; i++) c.game.step();
    burn(c.link);
    for (let i = 0; i < 300; i++) {
      c.game.step();
      for (const b of [u, ...u.sol!])
        if (!walkable(b.x, b.y))
          expect.fail('in the water after its bridge burnt');
    }
  });
});

describe('bridges of generated maps can be walked from both ends (KAN-166)', () => {
  for (const map of [MapKind.Continent, MapKind.Archipelago, MapKind.Inland])
    for (const seed of [3, 8])
      it(`${map}, seed ${seed}: a squad crosses every bridge both ways`, () => {
        const game = createGame({ seed, headless: true, humans: {}, map });
        const bridged = () =>
          G.links.filter(l =>
            bridgeLanes(terrainMap, l.a.x, l.a.y, l.b.x, l.b.y).some(
              () => true,
            ),
          );
        // (the bots play until a few roads have bridges: on a map whose castles have land enough
        // round them that comes later)
        for (let i = 0; i < 4000 && (i < 1500 || bridged().length < 2); i++)
          game.step();
        let bridges = 0;
        const links = bridged();
        const allLanes = links.flatMap(lanesOf);
        for (const l of links.slice(0, 6))
          for (const L of lanesOf(l)) {
            for (const dir of [1, -1]) {
              const [ex, ey] = dir > 0 ? [L.x0, L.y0] : [L.x1, L.y1];
              const [fx, fy] = dir > 0 ? [L.x1, L.y1] : [L.x0, L.y0];
              let from: [number, number];
              let to: [number, number];
              try {
                from = dryNear(ex - dir * L.ux * 2, ey - dir * L.uy * 2, true);
                to = dryNear(
                  fx + dir * L.ux * 2.5,
                  fy + dir * L.uy * 2.5,
                  true,
                );
              } catch {
                continue;
              }
              // (a goal past a building that fills the way from the planks' end, a post a bot put in
              // a pass between the water and the peaks: its gateway is along its roads only, there
              // is no way round it to test; KAN-211 found one on archipelago seed 3)
              let blocked = false;
              for (let t = 0; t <= 1; t += 0.05) {
                const px = fx + (to[0] - fx) * t;
                const py = fy + (to[1] - fy) * t;
                if (!walkable(px, py) && buildingAt(px, py, 1)) blocked = true;
              }
              if (blocked) continue;
              // (a start on another islet, cut off from the bridge: no way to test)
              const way = findPath(from[0], from[1], to[0], to[1]);
              const end = way && way[way.length - 1];
              if (!end || end[0] !== to[0] || end[1] !== to[1]) continue;
              const snap = game.snapshot();
              G.players[l.owner].bot = false;
              const u = squad(l.owner, from[0], from[1], 3);
              game.apply(l.owner, {
                t: 'move',
                ids: [u.id],
                x: to[0],
                y: to[1],
                mode: 'move',
              });
              const r = watch(
                game,
                // (every bridge's lanes: by a post where two meet, the file goes on from one
                // bridge's planks onto the other's)
                allLanes,
                40,
                [u],
                arrived([u], to[0], to[1], 2),
                [u],
              );
              expect(
                r.t,
                `seed ${seed} ${map}: over the bridge ${l.a.x},${l.a.y}–${l.b.x},${l.b.y} from ${from[0].toFixed(1)},${from[1].toFixed(1)}`,
              ).toBeLessThan(40);
              bridges++;
              game.restore(snap);
            }
          }
        // (an inland sea may need no bridge at all)
        if (map !== MapKind.Inland) expect(bridges).toBeGreaterThan(0);
      });
});

describe('every squad of a group sent over a bridge gets onto it (KAN-218)', () => {
  it('from anywhere pressed against the post at its end, a way over it', () => {
    // (a body a hair inside the room a portal by the post needs: the mesh by the shore is cut fine
    // there, and a piece wholly inside that band joined nothing, so no way was found at all)
    const c = crossing({ dx: 1, dy: 1, width: 6 });
    const { to } = ends(c, 5, 5);
    let tried = 0;
    const lost: string[] = [];
    for (const r of [0.01, 0.03, 0.05, 0.08]) {
      const R = FOOTPRINT.depot + BODY + r;
      for (let k = 0; k < 144; k++) {
        const x = c.b.x + Math.cos((k * Math.PI) / 72) * R;
        const y = c.b.y + Math.sin((k * Math.PI) / 72) * R;
        if (!walkable(x, y)) continue;
        tried++;
        const p = findPath(x, y, to[0], to[1]);
        const end = p && p[p.length - 1];
        if (!end || Math.hypot(end[0] - to[0], end[1] - to[1]) > 1e-9)
          lost.push(`${x.toFixed(3)},${y.toFixed(3)}: ${JSON.stringify(p)}`);
      }
    }
    expect(tried).toBeGreaterThan(100);
    expect(lost.slice(0, 3), `${lost.length} starts with no way over`).toEqual(
      [],
    );
  });

  it('a group from the far bank, its flank pushed against the post: all four get over', () => {
    // (the case found: the flank squad was jostled a hair inside the post's portals' room at the
    // planks' end and stood there for good)
    const c = crossing({ dx: 1, dy: 1, width: 6 });
    const ang = (5 * Math.PI) / 6;
    const s = dryNear(
      c.b.x + Math.cos(ang) * 1.6,
      c.b.y + Math.sin(ang) * 1.6,
      true,
    );
    const from = dryNear(c.b.x + c.ux * 5, c.b.y + c.uy * 5);
    const to = dryNear(c.a.x - c.ux * 5, c.a.y - c.uy * 5);
    const [px, py] = [-c.uy, c.ux];
    const us = [
      squad(0, s[0], s[1], 5),
      squad(0, from[0] + px * 2, from[1] + py * 2, 5),
      squad(0, from[0] - px * 2, from[1] - py * 2, 5),
      squad(0, from[0], from[1], 5),
    ];
    c.game.apply(0, {
      t: 'move',
      ids: us.map(u => u.id),
      x: to[0],
      y: to[1],
      mode: 'move',
    });
    const r = watch(c.game, c.lanes, 60, us, arrived(us, to[0], to[1], 4));
    expect(r.t, 'all four got over').toBeLessThan(60);
  });

  it('archipelago, seed 3: a group with a squad right by the planks crosses every bridge', () => {
    // (the case found: a squad by a bridge's land end, the planks' first point straight ahead; on
    // that line the shore's room ends a hair before the planks' strip begins, every step of its pace
    // landed in the gap and was refused, and every search again gave the same way: it never stepped
    // onto the bridge)
    const game = createGame({
      seed: 3,
      headless: true,
      humans: {},
      map: MapKind.Archipelago,
    });
    const bridged = () =>
      G.links.filter(
        l => bridgeLanes(terrainMap, l.a.x, l.a.y, l.b.x, l.b.y).length > 0,
      );
    for (let i = 0; i < 4000 && (i < 1500 || bridged().length < 3); i++)
      game.step();
    let runs = 0;
    const stuck: string[] = [];
    for (const l of bridged().slice(0, 8))
      for (const L of lanesOf(l))
        for (const dir of [1, -1]) {
          const [ex, ey] = dir > 0 ? [L.x0, L.y0] : [L.x1, L.y1];
          const [fx, fy] = dir > 0 ? [L.x1, L.y1] : [L.x0, L.y0];
          const ux = dir * L.ux;
          const uy = dir * L.uy;
          let to: [number, number];
          let back: [number, number];
          try {
            to = dryNear(fx + ux * 4, fy + uy * 4, true);
            back = dryNear(ex - ux * 5, ey - uy * 5, true);
          } catch {
            continue;
          }
          for (const k of [3, 4, 5, 6]) {
            const a = (k * Math.PI) / 4;
            let s: [number, number];
            try {
              s = dryNear(
                ex - ux * 0.8 + Math.cos(a) * 1.6,
                ey - uy * 0.8 + Math.sin(a) * 1.6,
                true,
              );
            } catch {
              continue;
            }
            // (only where there is a way over the bridge from both starts)
            const reach = (x: number, y: number) => {
              const p = findPath(x, y, to[0], to[1]);
              const e = p && p[p.length - 1];
              return !!e && Math.hypot(e[0] - to[0], e[1] - to[1]) < 1e-9;
            };
            if (!reach(back[0], back[1]) || !reach(s[0], s[1])) continue;
            const snap = game.snapshot();
            G.players[l.owner].bot = false;
            const us = [
              squad(l.owner, s[0], s[1], 5),
              squad(l.owner, back[0], back[1], 5),
            ];
            for (const sg of [1, -1])
              try {
                const q = dryNear(
                  back[0] - uy * 1.6 * sg,
                  back[1] + ux * 1.6 * sg,
                  true,
                );
                us.push(squad(l.owner, q[0], q[1], 5));
              } catch {
                // (no room beside: a smaller group)
              }
            game.apply(l.owner, {
              t: 'move',
              ids: us.map(u => u.id),
              x: to[0],
              y: to[1],
              mode: 'move',
            });
            runs++;
            for (let t = 0; t < 700; t++) {
              for (const u of us) u.supplied = true;
              game.step();
              if (
                us.every(
                  u => u.dead || Math.hypot(u.x - to[0], u.y - to[1]) < 5,
                )
              )
                break;
            }
            for (const u of us)
              if (!u.dead && Math.hypot(u.x - to[0], u.y - to[1]) >= 5)
                stuck.push(
                  `over ${l.a.x.toFixed(1)},${l.a.y.toFixed(1)}–${l.b.x.toFixed(1)},${l.b.y.toFixed(1)}: unit ${u.id} at ${u.x.toFixed(2)},${u.y.toFixed(2)}`,
                );
            game.restore(snap);
          }
        }
    expect(runs).toBeGreaterThan(10);
    expect(stuck).toEqual([]);
  }, 120000);
});
