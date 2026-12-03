# Match state never lives in module variables

Several matches can live in one process: the server re-simulating finished matches, a replay
beside a live game, the front end's worker and the page's mirror of it, the tests. They take turns
(`Game` calls `activate()` before every public method), so whatever one match leaves in a module
variable is seen by the next. A match must give the same hashes whether it runs alone or in turn
with others, and after `Game.restore` (KAN-106) it must go on exactly as the saved one did.

## The rule

What the simulation keeps from one tick to the next belongs to the match:

- in the `Match` / `World` (`sim/state.ts`, `sim/world/types.ts`): saved by `Game.snapshot`, hashed
  where it matters (`sim/hash.ts`);
- or in a table keyed by an object of the match (`WeakMap<Unit, …>`, `WeakMap<Match, …>`) that
  `sim/save.ts` saves and puts back with the snapshot (march memory, fight marks, bridge lanes,
  the ledger).

A module variable (`let` at the top of a file, or a `Map` / `Set` / array there) may hold only:

1. **the active match's bindings** in `sim/state.ts` (`matchState`, `G`, `terrainMap`, …), set by
   `activate()`;
2. **a pure cache**: worked out again from the match's own state whenever it is not valid for it,
   and the answer is the same whichever way it was come to. It is keyed by the objects it was
   worked out from (`WeakMap` by the terrain array, the navmesh, the `Match`, the world; or a check
   `cachedFor === G.buildings`), never only by a number such as a revision counter that another
   match can have too;
3. **scratch**: a buffer filled and read within one call or one tick (`update()` clears it first),
   never read before it is filled.

Anything else (a counter, a "last seen", a memory of what a unit did) goes into the match.

## When adding a cache

- Key it by the match's objects; a revision number (`Match.mapRev`, `footprintsRev()`) may narrow
  the check, never replace it. `footprintsRev()` is one counter for the process: two matches with
  the same footprints share its value.
- A cache that is brought up to date step by step (the portals' answers in `pathfinding.ts`, the
  measured land in `network.ts`, the roads' graph in `ways.ts`) must come out exactly as one built
  from nothing. Two matches in turn, or a restore, make it start over, and a different answer would
  change the hashes.
- A single slot (one cache for "the" match) is correct if it is keyed as above, but two matches in
  turn evict each other on every call: fine for the rare case, slow for a server that interleaves.

## How it is checked

- `test/two-games.test.ts`: two matches stepped in turn (different seeds and maps, human orders),
  the same match twice a tick apart, a mirror of a match restored to its snapshots and asked the
  UI's questions, a snapshot restored while another game steps, and the four golden matches stepped
  in turn against their recorded hashes (the first 1500 ticks; `TWO_GAMES_TICKS=9000` for all of
  them).
- `test/snapshot.test.ts`: a restored game goes on as the saved one, every field.
- `test/determinism.test.ts`: two games in one process do not disturb each other.

## The module variables of `src/sim` (KAN-207 audit, core 0.38.3)

| Where                                                                 | What                                                | Kind                                                 |
| --------------------------------------------------------------------- | --------------------------------------------------- | ---------------------------------------------------- |
| `state.ts`                                                            | `matchState`, `G`, map layers                       | active match                                         |
| `world/footprints.ts` `filed*`, `clear*`, `gates`                     | buildings and clearings by bucket                   | cache by `G.buildings` / clearings identity          |
| `world/footprints.ts` `rev`, `filedSig`                               | footprints' revision                                | process-wide counter, narrows checks only            |
| `world/unitGrid.ts`                                                   | units by bucket                                     | scratch of one tick (`filedFor === G.units`)         |
| `world/navmesh.ts`, `world/deposits.ts`, `systems/roads.ts`           | mesh, fields, routes                                | cache by terrain array                               |
| `world/navmesh.ts` `given`                                            | the generator's fields, last 8 maps                 | cache by terrain codes (taken while the match loads) |
| `world/territory.ts`                                                  | claims by bucket                                    | cache by claims array                                |
| `world/map-gen.ts` `W`, `M`, `F`                                      | fields being laid                                   | scratch of `genMap`                                  |
| `systems/pathfinding.ts` `shut*`, `comp*`, `field*`, search buffers   | portals, components, flow fields, A\*               | cache by navmesh / roads' graph, scratch             |
| `systems/pathfinding.ts` `lastSearch`, `reached`                      | the last search's result                            | scratch, read right after the search                 |
| `systems/network.ts` `cellsFor`, `measure`, `laidFor`, `cutsFor`      | land cells, measured land, road cuts                | cache by terrain / world                             |
| `systems/ways.ts`, `systems/bridges.ts`                               | roads' graph, bridge lanes                          | `WeakMap<Match>` (lanes saved with a snapshot)       |
| `systems/roadTravel.ts`                                               | links by key, reversed routes                       | cache by `G.links` / route identity                  |
| `systems/movement.ts`, `systems/combat.ts` `marks`                    | last goals, progress, look-again times, fight marks | `WeakMap<Unit>`, saved with a snapshot               |
| `systems/soldiers.ts`, `systems/combat.ts`, `update.ts` sets and maps | fighters, cells, shoves, chasing, holding           | scratch of one tick                                  |
| `ledger.ts`                                                           | resource ledger (display only)                      | `WeakMap<World>`, saved with a snapshot              |
| `pathfinding.ts` `searchStats`, `network.ts` `territoryStats`         | counters for benches                                | not simulated state                                  |
| `config/economy.ts` `TUNE`                                            | crystal yield multiplier                            | config: the same for every match in a process        |

The audit found no module variable that carries one match's state into another. The divergence
that started KAN-207 (two `LocalSession`s in one test, KAN-199) came from the front end: a
`LocalSession` stepped in the page called `this.onIntentResult?.(me, g.apply(me, it), it)`, and with
no handler set `?.()` does not evaluate its arguments, so the order was never applied.
