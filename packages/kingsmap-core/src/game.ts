import { buildingsMovedByHand } from './sim/world/footprints';
import {
  Lockstep,
  type GameMap,
  type GameOptions,
  type GameResult,
  type Difficulty,
  type GameMessage,
  type Intent,
  type ResourceLedger,
  type RoadPreview,
} from '@kingmap-rts/kingsmap-types';
import { DEFAULT_BOT_PARAMS } from './sim/config/ai';
import { MAP_H, MAP_W } from './sim/config/map';
import { buildCheck } from './sim/commands/build';
import { applyCommand } from './sim/commands/apply';
import { stateHash } from './sim/hash';
import { readLedger, reconcile, startLedger } from './sim/ledger';
import { terrainChanged, walkable } from './sim/world/terrain';
import { forestOf, navOf } from './sim/world/navmesh';
import { claimGain } from './sim/systems/network';
import { activate, matchState } from './sim/state';
import { allied, allyIds, hostile, pactOf } from './sim/systems/diplomacy';
import { roadPreview } from './sim/systems/network';
import { loadMatch, saveMatch, type SavedMatch } from './sim/save';
import { update } from './sim/update';
import { nearestLinkedDepot } from './sim/world/entities';
import { newGame } from './sim/world/new-game';
import type { Building, Match, Pact, World } from './sim/world/types';

/**
 * One match. Same seed + same intents in the same order = the same world on every machine.
 * Several games can live in one process: every call switches the simulation to this match first.
 */
export class Game {
  readonly seed: number;
  readonly diff: Difficulty;
  private match: Match;

  constructor(o: GameOptions) {
    this.seed = o.seed;
    this.diff = o.diff ?? 1;
    newGame(this.diff, {
      seed: o.seed,
      humans: o.humans ?? { 0: '' },
      map: o.map,
    });
    this.match = matchState;
    const G = this.match.world;
    if (o.headless) G.sim = true;
    for (const [seat, P] of Object.entries(o.botParams ?? {})) {
      const p = G.players[+seat];
      if (!p) continue;
      p.ai.P = { ...DEFAULT_BOT_PARAMS, ...P };
      p.ai.wave = p.ai.P.wave0;
      if (p.ai.P.waveAt0 != null) p.ai.waveAt = p.ai.P.waveAt0;
    }
    if (!G.sim) startLedger();
  }

  /** The world, for renderers and UI. Treat it as read only: change it only through apply(). */
  get world(): World {
    return this.match.world;
  }

  get map(): GameMap {
    const m = this.match;
    return {
      width: MAP_W,
      height: MAP_H,
      terrain: m.terrain,
      deposits: m.deposits,
      sites: m.sites,
      siteAt: m.siteAt,
      landTiles: m.landTiles,
    };
  }

  /** world time, seconds */
  get time(): number {
    return this.match.world.t;
  }

  /** Advance one TICK (nothing happens once the match is over). */
  step(): void {
    this.use();
    if (!this.match.world.over) {
      update(Lockstep.TickSeconds);
      reconcile();
    }
  }

  /**
   * A copy of the whole simulated state as it is now (KAN-106: a replay jumps back to it instead
   * of re-simulating from the start). The game goes on unchanged; the snapshot never changes.
   * Costs a deep copy of the world (a few MB on a long match): keep a bounded number of them.
   */
  snapshot(): GameSnapshot {
    this.use();
    return new GameSnapshot(
      this.seed,
      this.match.world.t,
      saveMatch(this.match),
    );
  }

  /**
   * Put this game back to a snapshot of it (or of a game with the same seed and options): from
   * here every step() and hash() is what it was after the snapshot was taken. The same snapshot
   * can be restored any number of times. `world` is a new object afterwards: read it again.
   */
  restore(s: GameSnapshot): void {
    if (s.seed !== this.seed)
      throw new Error(`snapshot of seed ${s.seed}, game of seed ${this.seed}`);
    this.match = loadMatch(s.data);
    this.use();
  }

  /** Apply one intent of a seat. Returns why it was refused (a message key for the client to translate), else null. */
  apply(seat: number, intent: Intent): GameMessage | null {
    this.use();
    return applyCommand(seat, intent);
  }

  /**
   * Works out now what the first ticks would otherwise build (the walkable ground's mesh, the
   * forests; KAN-169, about 0.1 s): call it while the match loads, so its first ticks run at the
   * pace of the rest. Changes nothing the simulation computes.
   */
  prepare(): void {
    this.use();
    navOf(this.match.terrain);
    forestOf(this.match.terrain);
  }

  /**
   * What a new post of `seat` with its centre at (x, y) would bring: the free land its disc would
   * claim (tiles of area) and its radius, the yields of that land a minute, the free production
   * sites in it (KAN-162, KAN-169). Read only.
   */
  postGain(seat: number, x: number, y: number) {
    this.use();
    return claimGain(seat, x, y);
  }

  /**
   * Can troops stand at the point (x, y), tiles (KAN-169): on the walkable ground (clear of the
   * painted water, the mountains and the map's edge) or a standing bridge's planks. Read only.
   */
  canStand(x: number, y: number): boolean {
    this.use();
    return walkable(x, y);
  }

  /** State hash for desync checks and for verifying match statistics. */
  hash(): string {
    this.use();
    return stateHash();
  }

  result(): GameResult {
    const G = this.match.world;
    return {
      over: G.over,
      winner: G.winner ?? null,
      reason: G.reason ?? null,
      t: G.t,
    };
  }

  /** Take the notices waiting for the players: [seat, message] (the client translates the message). */
  drainNotices(): [number, GameMessage][] {
    const G = this.match.world;
    const n = G.notices;
    G.notices = [];
    return n;
  }

  // ---- questions the UI asks (never change the world) ----

  /** Where this seat's resources came from and went to over the last minute (display only). */
  ledger(seat: number): ResourceLedger {
    return readLedger(this.match.world, seat);
  }

  /** Why this seat cannot put a trading post on this tile, or null when it can. */
  buildError(seat: number, x: number, y: number): GameMessage | null {
    this.use();
    return buildCheck(this.match.world.players[seat], 'depot', x, y);
  }

  /**
   * The roads a new trading post of this seat on this tile would get and the ones it would take
   * away (KAN-56), by the same rule the network is built by; null when the post may not stand
   * there (see buildError). Changes nothing.
   */
  roadPreview(seat: number, x: number, y: number): RoadPreview | null {
    this.use();
    const p = this.match.world.players[seat];
    if (buildCheck(p, 'depot', x, y)) return null;
    return roadPreview(p, x, y);
  }

  allied(a: number, b: number): boolean {
    this.use();
    return allied(a, b);
  }

  hostile(a: number, b: number): boolean {
    this.use();
    return hostile(a, b);
  }

  /** seats allied with this one */
  allies(seat: number): number[] {
    this.use();
    return allyIds(seat);
  }

  pact(a: number, b: number): Pact | undefined {
    this.use();
    return pactOf(a, b);
  }

  /** the connected post of this seat nearest to a point */
  nearestPost(seat: number, x: number, y: number): Building | null {
    this.use();
    return nearestLinkedDepot(seat, x, y);
  }

  private use(): void {
    activate(this.match);
    // (a map painted over after the match began: see terrainChanged; buildings moved by hand, as
    // a test or the sandbox does: their footprints are filed again, the revision kept if unchanged.
    // Only then: the simulation tells of its own changes itself, KAN-181)
    terrainChanged();
    buildingsMovedByHand();
  }
}

/** The saved state of a game at one moment (see Game.snapshot); opaque. */
export class GameSnapshot {
  /** @internal */
  constructor(
    /** the seed of the game it was taken from */
    readonly seed: number,
    /** world time it was taken at, seconds */
    readonly t: number,
    /** @internal */
    readonly data: SavedMatch,
  ) {}
}

export function createGame(o: GameOptions): Game {
  return new Game(o);
}
