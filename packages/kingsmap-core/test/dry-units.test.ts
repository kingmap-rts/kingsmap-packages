// KAN-168: troops by the water. A squad and a supply wagon pass each other on a neck of land one tile
// wide (they pass through each other: neither shoves nor bars the other), soldiers keep off the water's
// edge in their ranks, a squad sent onto a tile by the shore stands a tile inland where it can, and
// a fight by a lake keeps every soldier on the land.
import { describe, expect, it } from 'vitest';
import type { UnitType } from '@kingmap-rts/kingsmap-types';
import { createGame, rules, type Game } from '../src/index';
import type { Unit } from '../src/sim/world/types';
import { Terrain } from '../src/sim/config/map';
import { addUnit } from '../src/sim/world/entities';
import { recomputeNetwork } from '../src/sim/systems/network';
import { G, terrainMap } from '../src/sim/state';
import { clearAt } from '../src/sim/world/terrain';
import { addPost } from './support/post';

const { MAP_W } = rules;

/** an open plain; `water` marks tiles to flood; seat 0's castle at (44, 40) and posts */
function plain(
  water: (x: number, y: number) => boolean,
  posts: [number, number][] = [],
) {
  const game = createGame({
    seed: 11,
    headless: true,
    humans: { 0: 'me', 1: 'foe' },
  });
  for (const b of G.buildings)
    if (b.type !== 'hq' || b.owner > 1) b.dead = true;
  for (const u of G.units) u.dead = true;
  for (const p of G.players) if (p.id > 1) p.alive = false;
  for (let y = 0; y < rules.MAP_H; y++)
    for (let x = 0; x < MAP_W; x++)
      terrainMap[y * MAP_W + x] = water(x, y) ? Terrain.Water : Terrain.Plain;
  G.players[0].hq.x = 44.5;
  G.players[0].hq.y = 40.5;
  G.players[1].hq.x = 100.5;
  G.players[1].hq.y = 70.5;
  for (const [x, y] of posts) addPost('depot', 0, x, y);
  recomputeNetwork();
  game.step();
  return game;
}

const unit = (
  owner: number,
  type: UnitType,
  x: number,
  y: number,
  n: number,
) => {
  const u = addUnit(type, owner, x + 0.5, y + 0.5);
  u.n = n;
  u.hp = u.maxhp = u.mhp * n;
  u.supplied = true;
  return u;
};

const wet = (x: number, y: number) =>
  terrainMap[(y | 0) * MAP_W + (x | 0)] === Terrain.Water;

/** steps `secs` seconds; no body of `us` (each unit and soldier) ever stands on a water tile */
function watch(game: Game, us: Unit[], secs: number, done?: () => boolean) {
  for (let i = 0; i < secs * 10; i++) {
    for (const u of us) u.supplied = true;
    game.step();
    for (const u of us)
      if (!u.dead)
        for (const b of [u as { x: number; y: number }, ...(u.sol || [])])
          if (wet(b.x, b.y))
            expect.fail(
              `a body of ${u.type} ${u.id} in the water at ${b.x.toFixed(2)},${b.y.toFixed(2)}`,
            );
    if (done?.()) return i / 10;
  }
  return secs;
}

/** two lakes, x = 52..58, leaving a neck one tile wide along y = 40; posts at both its ends */
const neck = () =>
  plain(
    (x, y) => x >= 52 && x <= 58 && y >= 30 && y <= 50 && y !== 40,
    [
      [50, 40],
      [59, 40],
    ],
  );

describe('a squad and a wagon on a narrow neck of land (KAN-168)', () => {
  it('a squad marches past a wagon standing on the neck: it neither shoves the wagon nor sticks', () => {
    const game = neck();
    const wagon = unit(0, 'wagon', 55, 40, 1);
    const squad = unit(0, 'inf', 61, 40, 5);
    game.apply(0, { t: 'move', ids: [squad.id], x: 47, y: 40, mode: 'move' });
    const t = watch(
      game,
      [squad, wagon],
      30,
      () => !squad.path?.length && squad.x < 49,
    );
    expect(t, 'the squad got past').toBeLessThan(30);
    // the wagon stood where it was
    expect(Math.abs(wagon.x - 55.5)).toBeLessThan(0.3);
  });

  it('a wagon and a squad going opposite ways pass each other', () => {
    const game = neck();
    const wagon = unit(0, 'wagon', 49, 40, 1);
    const squad = unit(0, 'inf', 61, 40, 3);
    game.apply(0, { t: 'move', ids: [squad.id], x: 47, y: 40, mode: 'move' });
    game.apply(0, { t: 'move', ids: [wagon.id], x: 62, y: 40, mode: 'move' });
    const t = watch(
      game,
      [squad, wagon],
      30,
      () =>
        !squad.path?.length &&
        !wagon.path?.length &&
        squad.x < 49 &&
        wagon.x > 61,
    );
    expect(t).toBeLessThan(30);
  });

  it('two squads meeting head on on the neck still part as before (only wagons pass through)', () => {
    const game = neck();
    const a = unit(0, 'inf', 61, 40, 3);
    const b = unit(0, 'inf', 49, 40, 3);
    game.apply(0, { t: 'move', ids: [a.id], x: 47, y: 40, mode: 'move' });
    game.apply(0, { t: 'move', ids: [b.id], x: 62, y: 40, mode: 'move' });
    watch(game, [a, b], 40);
    // the core lets them squeeze by over the land: whatever they do, nobody stood in the water
    expect(a.dead || b.dead).toBeFalsy();
  });
});

describe('soldiers keep off the water by the shore (KAN-168)', () => {
  it('a squad standing on the last tile of a point of land draws its ranks in off the water', () => {
    // a point of land one tile wide reaching east into a lake
    const game = plain(
      (x, y) =>
        x >= 50 && x <= 62 && y >= 34 && y <= 46 && !(y === 40 && x <= 56),
    );
    const u = unit(0, 'inf', 56, 40, 5);
    watch(game, [u], 3);
    for (const s of u.sol!)
      for (const [dx, dy] of [
        [0.25, 0],
        [-0.25, 0],
        [0, 0.25],
        [0, -0.25],
      ])
        expect(
          wet(s.x + dx, s.y + dy),
          `a soldier's feet by ${s.x.toFixed(2)},${s.y.toFixed(2)}`,
        ).toBe(false);
  });

  it('a squad sent beside the shore stands clear of it, a lone soldier where he was sent', () => {
    // the lake's shore runs down x = 50 (KAN-169: the smooth coast, a point half a tile off it)
    const game = plain((x, y) => x >= 50 && x <= 60 && y >= 30 && y <= 50);
    const squad = unit(0, 'inf', 44, 36, 3);
    const lone = unit(0, 'inf', 44, 44, 1);
    game.apply(0, {
      t: 'move',
      ids: [squad.id],
      x: 49.5,
      y: 36.5,
      mode: 'move',
    });
    game.apply(0, {
      t: 'move',
      ids: [lone.id],
      x: 49.5,
      y: 44.5,
      mode: 'move',
    });
    watch(
      game,
      [squad, lone],
      20,
      () => !squad.path?.length && !lone.path?.length,
    );
    // the squad: moved back from the water so its ranks and ring keep off it, beside its point
    expect(clearAt(squad.x, squad.y)).toBeGreaterThan(0.8);
    expect(Math.hypot(squad.x - 49.5, squad.y - 36.5)).toBeLessThan(1.5);
    // the lone soldier stands on the very point (he is narrower than the room there)
    expect(Math.hypot(lone.x - 49.5, lone.y - 44.5)).toBeLessThan(0.1);
  });

  it('a fight on the sand by a lake keeps every soldier on the land', () => {
    const game = plain((x, y) => (x - 56) ** 2 + (y - 34) ** 2 < 36);
    const ours = unit(0, 'inf', 52, 41, 5);
    const foe = unit(1, 'inf', 59, 41, 5);
    game.apply(0, { t: 'attack', ids: [ours.id], target: foe.id });
    game.apply(1, { t: 'attack', ids: [foe.id], target: ours.id });
    const t = watch(game, [ours, foe], 80, () => !!ours.dead || !!foe.dead);
    expect(t).toBeLessThan(80);
  });

  it('a catapult and lone soldiers walking along the water stay on the land', () => {
    const game = plain((x, y) => y >= 30 && y <= 39 && x >= 40 && x <= 70);
    const cat = unit(0, 'siege', 42, 41, 1);
    const lone = [unit(0, 'inf', 42, 40, 1), unit(0, 'inf', 41, 40, 1)];
    game.apply(0, {
      t: 'move',
      ids: [cat.id, ...lone.map(u => u.id)],
      x: 68,
      y: 40,
      mode: 'move',
    });
    const t = watch(game, [cat, ...lone], 60, () =>
      [cat, ...lone].every(u => !u.path?.length),
    );
    expect(t).toBeLessThan(60);
  });
});
