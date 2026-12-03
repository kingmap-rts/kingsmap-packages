# @kingmap-rts/kingsmap-core

The deterministic simulation of King's Map. The browser runs it to play; the server can run it
to re-simulate a match from its match statistics file. Same seed + same intents in the same order = the same
world everywhere.

```ts
import { createGame, rules } from '@kingmap-rts/kingsmap-core';

const game = createGame({ seed: 42, diff: 1, humans: { 0: 'Anna' } });

game.apply(0, { t: 'train', type: 'inf' }); // null, or a GameMessage: { key: 'error.noResources' }
game.step(); // one tick (TICK = 0.1 s = one server turn)
game.hash(); // compare with other clients every HASH_EVERY turns

game.world.units; // read-only view for the renderer
game.map.terrain[y * rules.MAP_W + x] === rules.Terrain.Forest;
game.buildError(0, x, y); // why a post cannot go there (a GameMessage), or null
game.drainNotices(); // [seat, GameMessage][] for the HUD

const snap = game.snapshot(); // a deep copy of the whole state (replays: jump back, KAN-106)
game.restore(snap); // back to it: the same hash() and the same next ticks; game.world is a new object
```

## No text in the core

The core contains no human-language text. Everything it tells a player — the refusal returned by
`apply()` / `buildError()` and the notices of `drainNotices()` — is a `GameMessage`
(`{ key, params? }`), and the client translates it with i18n. Keys and params:
[docs/systems/messages.md](../../docs/systems/messages.md).

Several games can live in one process (a server checking matches, tests): every `Game` keeps
its own world, map and random stream.

## What is exported

| Export                       | For                                                                                             |
| ---------------------------- | ----------------------------------------------------------------------------------------------- |
| `createGame`, `Game`, `TICK` | running a match                                                                                 |
| `rules`                      | rule tables (`UNITS`, `BUILDINGS`, `PATHS`, `PERKS`, …), map constants, pure helpers for the UI |
| `World`, `Player`, `Unit`, … | types of the world the renderer reads                                                           |

## Inside

The source tree, where each kind of code goes, and how the systems work: the repo's
[docs/](../../docs/README.md) — [architecture/core.md](../../docs/architecture/core.md),
[architecture/gridless-core.md](../../docs/architecture/gridless-core.md),
[systems/combat.md](../../docs/systems/combat.md).
