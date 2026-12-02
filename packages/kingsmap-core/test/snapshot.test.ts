import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createGame, type Game, type GameSnapshot } from '../src/index';

/**
 * Game.snapshot / Game.restore (KAN-106): a restored game goes on exactly as the saved one did.
 * Checked on the recorded golden matches (bots, human orders, group marches) against their
 * recorded hashes, and on a full walk of the world (every field the simulation keeps, not only
 * what the hash covers).
 */
const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/golden.json', import.meta.url), 'utf8'),
);

/** visual-only fields the simulation never reads */
const VISUAL = new Set(['fx', 'shots', 'terrV', 'ang']);

/** FNV-1a over every value reachable from the world, shared objects and cycles by first visit */
function deepHash(root: unknown): string {
  let h = 0x811c9dc5;
  const f = new Float64Array(1);
  const fb = new Uint8Array(f.buffer);
  const byte = (b: number) => {
    h ^= b;
    h = Math.imul(h, 0x01000193);
  };
  const num = (v: number) => {
    f[0] = v;
    for (let i = 0; i < 8; i++) byte(fb[i]);
  };
  const str = (s: string) => {
    num(s.length);
    for (let i = 0; i < s.length; i++) num(s.charCodeAt(i));
  };
  const seen = new Map<object, number>();
  const walk = (v: unknown): void => {
    if (v === null) return byte(1);
    switch (typeof v) {
      case 'undefined':
        return byte(2);
      case 'boolean':
        return byte(v ? 3 : 4);
      case 'number':
        byte(5);
        return num(v);
      case 'string':
        byte(6);
        return str(v);
      case 'object':
        break;
      default:
        throw new Error(`unexpected ${typeof v}`);
    }
    const o = v as object;
    const at = seen.get(o);
    if (at !== undefined) {
      byte(7);
      return num(at);
    }
    seen.set(o, seen.size);
    if (ArrayBuffer.isView(o)) {
      byte(8);
      const a = o as unknown as ArrayLike<number>;
      num(a.length);
      for (let i = 0; i < a.length; i++) num(a[i]);
    } else if (Array.isArray(o)) {
      byte(9);
      num(o.length);
      for (const x of o) walk(x);
    } else if (o instanceof Map) {
      byte(10);
      num(o.size);
      for (const [k, x] of o) {
        walk(k);
        walk(x);
      }
    } else if (o instanceof Set) {
      byte(11);
      num(o.size);
      for (const x of o) walk(x);
    } else {
      byte(12);
      for (const k of Object.keys(o).sort()) {
        if (VISUAL.has(k)) continue;
        str(k);
        walk((o as Record<string, unknown>)[k]);
      }
    }
  };
  walk(root);
  return (h >>> 0).toString(16).padStart(8, '0');
}

interface Scenario {
  name: string;
  seed: number;
  diff: 0 | 1 | 2;
  humans: Record<number, string>;
  headless?: boolean;
  botParams?: Record<number, unknown>;
  ticks: number;
  intents: [number, number, any][];
  events: [number, string, any][];
  hashes: string[];
}

function driver(sc: Scenario) {
  const game = createGame({
    seed: sc.seed,
    diff: sc.diff,
    humans: sc.humans,
    headless: sc.headless,
    botParams: sc.botParams as never,
  });
  const humans = Object.keys(sc.humans).map(Number);
  const intents = new Map<number, [number, any][]>();
  for (const [n, seat, it] of sc.intents)
    intents.set(n, [...(intents.get(n) ?? []), [seat, it]]);
  const crystal = new Map<number, number>();
  for (const [n, kind, v] of sc.events)
    if (kind === 'crystal') crystal.set(n, (crystal.get(n) ?? 0) + v);
  /** plays ticks [from, to), failing on the first recorded hash it misses */
  const play = (from: number, to: number, label: string) => {
    for (let n = from; n < to; n++) {
      const c = crystal.get(n);
      if (c) for (const s of humans) game.world.players[s].res.crystal += c;
      // (moves were recorded to tiles; since KAN-169 a move goes to a point: the tile's middle, as
      // in the golden driver)
      for (const [seat, it] of intents.get(n) ?? [])
        game.apply(
          seat,
          it.t === 'move' || it.t === 'build' || it.t === 'sabotage'
            ? { ...it, x: it.x + 0.5, y: it.y + 0.5 }
            : it,
        );
      game.step();
      if ((n + 1) % fixture.every === 0) {
        const h = game.hash();
        if (h !== sc.hashes[(n + 1) / fixture.every - 1])
          expect.fail(`${sc.name} (${label}): state differs at tick ${n + 1}`);
      }
    }
  };
  return { game, play };
}

describe('snapshot / restore', () => {
  for (const sc of fixture.scenarios as Scenario[]) {
    it(`${sc.name}: restored game re-plays the recorded hashes and the very same world`, () => {
      const { game, play } = driver(sc);
      const a = Math.floor(sc.ticks / 3);
      const b = Math.floor((sc.ticks * 2) / 3);
      play(0, a, 'straight');
      const snap = game.snapshot();
      play(a, b, 'straight');
      const atB = deepHash(game.world);
      const snapB = game.snapshot();
      play(b, sc.ticks, 'straight');
      const atEnd = deepHash(game.world);

      // back to a third: every recorded hash again, and the same world at b and at the end
      game.restore(snap);
      expect(game.time).toBe(snap.t);
      play(a, b, 'restored');
      expect(deepHash(game.world)).toBe(atB);
      play(b, sc.ticks, 'restored');
      expect(deepHash(game.world)).toBe(atEnd);

      // the same snapshot again (a few hundred ticks), and a later one
      game.restore(snap);
      play(a, a + 300, 'restored twice');
      game.restore(snapB);
      expect(deepHash(game.world)).toBe(atB);
    }, 240000);
  }

  it('a snapshot is a copy: the live game and the snapshot do not share state', () => {
    const game = createGame({ seed: 5, humans: { 0: 'a' } });
    for (let i = 0; i < 300; i++) game.step();
    const snap = game.snapshot();
    const before = deepHash(game.world);
    const w = game.world;
    for (let i = 0; i < 300; i++) game.step();
    expect(game.world).toBe(w);
    game.restore(snap);
    expect(game.world).not.toBe(w);
    expect(deepHash(game.world)).toBe(before);
    // stepping the restored game does not change the snapshot
    for (let i = 0; i < 300; i++) game.step();
    game.restore(snap);
    expect(deepHash(game.world)).toBe(before);
  });

  it('keeps the resource ledger of a game that shows it', () => {
    const game = createGame({ seed: 7, humans: { 0: 'a' } });
    for (let i = 0; i < 600; i++) game.step();
    const snap = game.snapshot();
    const ledger = JSON.stringify(game.ledger(0));
    for (let i = 0; i < 300; i++) game.step();
    game.restore(snap);
    expect(JSON.stringify(game.ledger(0))).toBe(ledger);
  });

  it('two games in one process: restoring one leaves the other alone', () => {
    const solo = createGame({ seed: 9, headless: true });
    for (let i = 0; i < 900; i++) solo.step();
    const a = createGame({ seed: 9, headless: true });
    const b = createGame({ seed: 10, headless: true });
    let snap: GameSnapshot | null = null;
    for (let i = 0; i < 900; i++) {
      if (i === 300) snap = a.snapshot();
      if (i === 600) a.restore(snap!);
      a.step();
      b.step();
    }
    for (let i = 0; i < 300; i++) a.step();
    expect(a.hash()).toBe(solo.hash());
  });

  it('refuses a snapshot of another seed', () => {
    const a: Game = createGame({ seed: 1, headless: true });
    const b: Game = createGame({ seed: 2, headless: true });
    expect(() => b.restore(a.snapshot())).toThrow();
  });
});
