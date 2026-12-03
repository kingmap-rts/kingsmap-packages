// KAN-209: the point indices' A/B bench (the scenarios of KAN-175's scale bench), for any core tree.
//   CORE=<tree>/lib SPATIAL=grid|kdbush|flatbush \
//     yarn workspace @kingmap-rts/kingsmap-tools exec tsx --expose-gc <this file> <out.json> [scenario,...]
// Measure a compiled lib (CORE): through tsx every imported `let` of the core is a getter call and
// the numbers are off (KAN-175). SPATIAL picks the index of a tree that has several (KAN-209 spike).
// Scenarios: duel (1 squad v 1), 5v5, battle500/1000/2000/5000 (soldiers, in squads of 5, two
// armies charging on an empty plain), bot:<map> (a 20-minute bot match, seed 2000).
// Per tick: thread CPU time (process.threadCpuUsage) and wall time; GC (count, total, longest
// pause); heap after a full GC at the start and the end, and the peak sampled every 50 ticks;
// snapshot() and hash() timed at the end.
import { writeFileSync } from 'node:fs';
import { PerformanceObserver } from 'node:perf_hooks';
import { MapKind, Terrain } from '@kingmap-rts/kingsmap-types';
import type { Game } from '../src/index';
import type { Unit } from '../src/sim/world/types';

// the core under test: its compiled lib (CORE=<dir with index.js>, as the browser runs it), else the
// sources next to this file
const root = process.env.CORE
  ? process.env.CORE
  : new URL('../src/', import.meta.url).pathname;
const ext = process.env.CORE ? '.js' : '.ts';
const { createGame } = (await import(
  root + '/index' + ext
)) as typeof import('../src/index');
const { addUnit } = (await import(
  root + '/sim/world/entities' + ext
)) as typeof import('../src/sim/world/entities');
// (a tree before KAN-209 has no choice of index)
const spatial = (await import(root + '/sim/world/spatial' + ext).catch(
  () => null,
)) as typeof import('../src/sim/world/spatial') | null;
const kind = (process.env.SPATIAL ?? 'grid') as 'grid';
if (spatial) spatial.setSpatialKind(kind);
const soldiersMod = (await import(root + '/sim/systems/soldiers' + ext)) as {
  setFoeSearch?: (m: string) => void;
};
const foes = process.env.FOE_SEARCH ?? 'list';
soldiersMod.setFoeSearch?.(foes);

declare const gc: (() => void) | undefined;
const fullGc = () => typeof gc === 'function' && gc();

let gcN = 0;
let gcMs = 0;
let gcMax = 0;
new PerformanceObserver(l => {
  for (const e of l.getEntries()) {
    gcN++;
    gcMs += e.duration;
    gcMax = Math.max(gcMax, e.duration);
  }
}).observe({ entryTypes: ['gc'] });

function stats(a: number[]) {
  const s = [...a].sort((x, y) => x - y);
  const mean = a.reduce((x, y) => x + y, 0) / a.length;
  const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return {
    mean: +mean.toFixed(3),
    p50: +q(0.5).toFixed(3),
    p99: +q(0.99).toFixed(3),
    max: +s[s.length - 1].toFixed(2),
  };
}

function timeIt(f: () => unknown, n: number) {
  const t: number[] = [];
  for (let i = 0; i < n; i++) {
    const t0 = performance.now();
    f();
    t.push(performance.now() - t0);
  }
  return stats(t);
}

/** an empty plain with two seats (test/support/army-clash.ts) */
function field(): Game {
  const game = createGame({
    seed: 3,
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
  for (const p of G.players) {
    p.alive = p.id < 2;
    p.res = { wood: 9e5, ore: 0, steel: 9e5, food: 9e5, crystal: 0 };
  }
  return game;
}

function squad(owner: number, x: number, y: number, n = 5): Unit {
  const u = addUnit('inf', owner, x, y);
  u.n = n;
  u.maxhp = u.hp = n * u.mhp;
  u.solo = true;
  u.hx = owner === 0 ? 1 : -1;
  u.hy = 0;
  return u;
}

/** two armies of `per` squads of 5 each, in blocks facing each other across the middle */
function battle(per: number): Game {
  const game = field();
  const rows = Math.max(1, Math.round(Math.sqrt(per * 1.4)));
  const cols = Math.ceil(per / rows);
  const gap = per > 400 ? 1.15 : 1.4;
  const y0 = 40 - ((rows - 1) * gap) / 2;
  const a: Unit[] = [];
  const b: Unit[] = [];
  for (let k = 0; k < per; k++) {
    const r = k % rows;
    const c = Math.floor(k / rows);
    a.push(squad(0, 52 - c * gap, y0 + r * gap));
    b.push(squad(1, 68 + c * gap, y0 + r * gap));
  }
  game.apply(0, {
    t: 'move',
    ids: a.map(u => u.id),
    x: 72,
    y: 40,
    mode: 'amove',
  });
  game.apply(1, {
    t: 'move',
    ids: b.map(u => u.id),
    x: 48,
    y: 40,
    mode: 'amove',
  });
  void cols;
  return game;
}

function feed(game: Game) {
  game.world.netT = 1e9;
  for (const u of game.world.units) {
    u.supplied = true;
    u.ammo = 99;
  }
}

function botMatch(map: MapKind): Game {
  const game = createGame({ seed: 2000, headless: true, humans: {}, map });
  for (const p of game.world.players) {
    p.mult = 1;
    p.ai.cap = 1;
  }
  return game;
}

const heap = () => +(process.memoryUsage().heapUsed / 1048576).toFixed(1);

async function run(name: string) {
  let game: Game;
  let ticks: number;
  let fed = false;
  if (name === 'duel') [game, ticks, fed] = [battle(1), 600, true];
  else if (name === '5v5') [game, ticks, fed] = [battle(5), 600, true];
  else if (name.startsWith('battle')) {
    const n = Number(name.slice(6));
    [game, ticks, fed] = [battle(n / 10), 600, true];
  } else if (name.startsWith('bot:'))
    [game, ticks] = [botMatch(name.slice(4) as MapKind), 12000];
  else throw new Error(name);
  const G = game.world;
  const soldiers = () =>
    G.units.reduce((s, u) => s + (u.dead ? 0 : u.n || 1), 0);
  const at0 = { units: G.units.length, soldiers: soldiers() };
  fullGc();
  await new Promise(r => setTimeout(r, 20));
  const heap0 = heap();
  gcN = gcMs = gcMax = 0;
  const cpu: number[] = [];
  const wall: number[] = [];
  /** ticks while at least half the soldiers it started with still stand (the thick of a battle) */
  const heavy: number[] = [];
  let peak = heap0;
  for (let i = 0; i < ticks && !G.over; i++) {
    if (fed) feed(game);
    const c0 = process.threadCpuUsage();
    const w0 = performance.now();
    game.step();
    const w = performance.now() - w0;
    const c = process.threadCpuUsage(c0);
    cpu.push((c.user + c.system) / 1000);
    if (fed && soldiers() * 2 >= at0.soldiers)
      heavy.push((c.user + c.system) / 1000);
    wall.push(w);
    if (i % 50 === 0) peak = Math.max(peak, heap());
  }
  await new Promise(r => setTimeout(r, 50));
  const g = { n: gcN, ms: +gcMs.toFixed(1), max: +gcMax.toFixed(2) };
  const end = { units: G.units.length, soldiers: soldiers() };
  const hash = game.hash();
  const r = {
    name,
    spatial: spatial ? kind : 'base',
    foes,
    ticks: cpu.length,
    start: at0,
    end,
    cpu: stats(cpu),
    // the first tick lays caches (navmesh and the like): the rest without it
    cpuAfterFirst: stats(cpu.slice(1)),
    wall: stats(wall),
    cpuHeavy: heavy.length ? { ticks: heavy.length, ...stats(heavy) } : null,
    gc: g,
    heap: { start: heap0, peak },
    hash,
    hashMs: timeIt(() => game.hash(), 30),
    snapshotMs: timeIt(() => game.snapshot(), 5),
  };
  fullGc();
  await new Promise(r => setTimeout(r, 20));
  (r.heap as Record<string, number>).end = heap();
  return r;
}

const file = process.argv[2] ?? 'scale.json';
const names = (
  process.argv[3] ??
  'duel,5v5,battle500,battle1000,battle2000,battle5000,bot:continent,bot:archipelago,bot:cross,bot:inland,bot:ridge'
).split(',');
const out: unknown[] = [];
for (const n of names) {
  const r = await run(n);
  out.push(r);
  console.log(JSON.stringify(r));
  writeFileSync(file, JSON.stringify(out, null, 2));
}
