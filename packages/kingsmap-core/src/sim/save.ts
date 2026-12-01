/**
 * Saving and restoring the whole simulated state of a match (Game.snapshot / Game.restore, KAN-106):
 * a replay jumps back to a saved moment instead of re-simulating from the start.
 *
 * Everything the simulation keeps between ticks is in the Match (see state.ts), except a few
 * tables keyed by objects of the match, which are saved with it: each unit's last group goal and
 * look-ahead answer (movement.ts: both decide what the unit does next), its fight marks (combat.ts:
 * whether it stands in a fight, KAN-144), the bridge lanes
 * (bridges.ts) and the resource ledger (display only). Every other table outside the Match is a
 * pure cache or a scratch buffer that is worked out again from the same state, so the restored
 * match goes on tick for tick as the saved one did (test/snapshot.test.ts). Terrain and deposits never change after the map is made: snapshots share them.
 */
import type { Ledger } from './ledger';
import { ledgerOf, putLedger } from './ledger';
import { lanesState, putLanes, type Lanes } from './systems/bridges';
import { fightMemory, putFightMemory, type FightMark } from './systems/combat';
import {
  marchMemory,
  putMarchMemory,
  type MarchMemory,
} from './systems/movement';
import type { Match, Unit } from './world/types';

// both Node (17+) and browsers have it; the core's lib is plain ES2022
declare function structuredClone<T>(value: T): T;

type Copied = Omit<Match, 'terrain' | 'deposits'>;

interface Saved {
  match: Copied;
  march: MarchMemory;
  fight: Map<Unit, FightMark>;
  lanes: Lanes | undefined;
  ledger: Ledger | undefined;
}

/** a deep copy of the match and what belongs to it; the live match is not touched */
export interface SavedMatch {
  readonly saved: Saved;
  readonly terrain: Uint8Array;
  readonly deposits: Uint8Array;
}

export function saveMatch(m: Match): SavedMatch {
  const { terrain, deposits, ...rest } = m;
  const saved = structuredClone<Saved>({
    match: rest,
    march: marchMemory(m.world.units),
    fight: fightMemory(m.world.units),
    lanes: lanesState(m),
    ledger: ledgerOf(m.world),
  });
  return { saved, terrain, deposits };
}

/** a new live match from a save (the save stays as it is and can be loaded again) */
export function loadMatch(s: SavedMatch): Match {
  const { match, march, fight, lanes, ledger } = structuredClone(s.saved);
  const m: Match = { ...match, terrain: s.terrain, deposits: s.deposits };
  putMarchMemory(march);
  putFightMemory(fight);
  if (lanes) putLanes(m, lanes);
  if (ledger) putLedger(m.world, ledger);
  return m;
}
