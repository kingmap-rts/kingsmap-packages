import { readFileSync } from 'node:fs';
import {
  MapKind,
  type GameOptions,
  type Intent,
} from '@kingmap-rts/kingsmap-types';
import { describe, expect, it } from 'vitest';
import { createGame, type Game } from '../src/index';
import { startGolden } from './support/golden-driver';

/**
 * KAN-207: several matches in one process (the backend re-simulating, a replay beside a live
 * game, a page and its worker's mirror) must not see each other. Each game stepped in turn with
 * another must give exactly the hashes it gives alone: no state of a match may live in module
 * variables that the other match would read or overwrite.
 */

interface Script {
  o: GameOptions;
  ticks: number;
  /** orders by tick */
  orders: Map<number, [number, Intent][]>;
}

const script = (
  o: GameOptions,
  ticks: number,
  orders: [number, number, Intent][] = [],
): Script => {
  const m = new Map<number, [number, Intent][]>();
  for (const [n, seat, it] of orders)
    m.set(n, [...(m.get(n) ?? []), [seat, it]]);
  return { o, ticks, orders: m };
};

/** one tick of a script: its orders, then a step; the hash every 10 ticks */
function tick(g: Game, s: Script, n: number, out: string[]): void {
  for (const [seat, it] of s.orders.get(n) ?? []) g.apply(seat, it);
  g.step();
  if (n % 10 === 9) out.push(g.hash());
}

function solo(s: Script): string[] {
  const g = createGame(s.o);
  const out: string[] = [];
  for (let n = 0; n < s.ticks; n++) tick(g, s, n, out);
  return out;
}

function together(ss: Script[]): string[][] {
  const gs = ss.map(s => createGame(s.o));
  const outs = ss.map(() => [] as string[]);
  const most = Math.max(...ss.map(s => s.ticks));
  for (let n = 0; n < most; n++)
    for (let i = 0; i < ss.length; i++)
      if (n < ss[i].ticks) tick(gs[i], ss[i], n, outs[i]);
  return outs;
}

const firstDiff = (a: string[], b: string[]) => {
  const i = a.findIndex((h, k) => h !== b[k]);
  return i < 0 ? null : (i + 1) * 10;
};

/** the case of KAN-199: a human seat 2 trains on Inland, a bot match beside it */
const inland = script(
  { seed: 4321, map: MapKind.Inland, headless: true, humans: { 2: '' } },
  700,
  [
    [301, 2, { t: 'train', type: 'inf' }],
    [420, 2, { t: 'train', type: 'inf' }],
  ],
);
const other = script({ seed: 77, map: MapKind.Continent, headless: true }, 700);

/** golden ticks stepped in turn (the whole of each: TWO_GAMES_TICKS=9000; usually the first 1500) */
const TICKS = Number(process.env.TWO_GAMES_TICKS) || 1500;

describe('two games in one process (KAN-207)', () => {
  it('a human match on Inland and a bot match, stepped in turn, each hash as alone', () => {
    const alone = [solo(inland), solo(other)];
    const both = together([inland, other]);
    expect(firstDiff(both[0], alone[0])).toBeNull();
    expect(firstDiff(both[1], alone[1])).toBeNull();
  }, 120000);

  it('the same match twice, one tick apart, each hash as alone', () => {
    const alone = solo(inland);
    const gs = [createGame(inland.o), createGame(inland.o)];
    const outs: string[][] = [[], []];
    for (let n = 0; n <= inland.ticks; n++) {
      if (n < inland.ticks) tick(gs[0], inland, n, outs[0]);
      if (n > 0) tick(gs[1], inland, n - 1, outs[1]);
    }
    expect(firstDiff(outs[0], alone)).toBeNull();
    expect(firstDiff(outs[1], alone)).toBeNull();
  }, 120000);

  it('a mirror of the same match, put to its snapshots and asked the UI questions, changes nothing', () => {
    // (the front end's worker keeps the match, the page a mirror Game restored to each batch)
    const alone = solo(inland);
    const g = createGame(inland.o);
    g.prepare();
    const mirror = createGame(inland.o);
    mirror.prepare();
    const out: string[] = [];
    for (let n = 0; n < inland.ticks; n++) {
      tick(g, inland, n, out);
      if (n % 7 !== 3) continue;
      mirror.restore(g.snapshot());
      const hq = mirror.world.players[2].hq;
      for (const [x, y] of [
        [hq.x + 4, hq.y],
        [hq.x - 6, hq.y + 3],
      ]) {
        mirror.canStand(x, y);
        mirror.buildError(2, x, y);
        mirror.roadPreview(2, x, y);
        mirror.postGain(2, x, y);
      }
      mirror.ledger(2);
      mirror.hash();
    }
    expect(firstDiff(out, alone)).toBeNull();
    expect(mirror.hash()).not.toBe('');
  }, 120000);

  it('a restored snapshot goes on as alone while another game steps', () => {
    const alone = solo(inland);
    const g = createGame(inland.o);
    const b = createGame(other.o);
    const out: string[] = [];
    const sink: string[] = [];
    for (let n = 0; n < 300; n++) tick(g, inland, n, out);
    const snap = g.snapshot();
    // the game runs on, another game steps, then the first jumps back and runs again
    for (let n = 300; n < 500; n++) {
      tick(g, inland, n, []);
      tick(b, other, n - 300, sink);
    }
    g.restore(snap);
    for (let n = 300; n < inland.ticks; n++) {
      tick(g, inland, n, out);
      tick(b, other, n - 100, sink);
    }
    expect(firstDiff(out, alone)).toBeNull();
  }, 120000);

  it(
    'the recorded golden matches, stepped in turn, keep their recorded hashes',
    async () => {
      const fixture = JSON.parse(
        readFileSync(
          new URL('./fixtures/golden.json', import.meta.url),
          'utf8',
        ),
      );
      const runs = fixture.scenarios.map((sc: any) => {
        const intents = new Map<number, [number, any][]>();
        for (const [n, seat, it] of sc.intents)
          intents.set(n, [...(intents.get(n) ?? []), [seat, it]]);
        const crystal = new Map<number, number>();
        for (const [n, kind, v] of sc.events)
          if (kind === 'crystal') crystal.set(n, v);
        const humans = Object.keys(sc.humans).map(Number);
        return { sc, d: startGolden(sc), intents, crystal, humans };
      });
      for (let n = 0; n < TICKS; n++) {
        if (n % 250 === 249) await new Promise(r => setImmediate(r));
        for (const r of runs) {
          if (n >= r.sc.ticks) continue;
          const c = r.crystal.get(n);
          if (c != null) for (const s of r.humans) r.d.addCrystal(s, c);
          for (const [seat, it] of r.intents.get(n) ?? []) r.d.apply(seat, it);
          r.d.step();
          if ((n + 1) % fixture.every === 0) {
            const i = (n + 1) / fixture.every - 1;
            if (r.d.hash() !== r.sc.hashes[i])
              expect.fail(`${r.sc.name}: state differs first at tick ${n + 1}`);
          }
        }
      }
    },
    TICKS * 400,
  );
});
