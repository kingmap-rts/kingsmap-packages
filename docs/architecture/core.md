# Inside the core: `@kingmap-rts/kingsmap-core`

The deterministic simulation of King's Map. The browser runs it to play; the server can run it
to re-simulate a match from its match statistics file. Same seed + same intents in the same order
= the same world everywhere. It is a **lockstep** simulation: every browser runs it and must end up
bit-for-bit identical, so anything that changes what `step()` computes is a breaking change for
online play (rules: the core's `CLAUDE.md`, "Determinism rules").

How to call it (`createGame`, `apply`, `step`, `hash`, `snapshot` / `restore`) and what is
exported: the package's [README](../../packages/kingsmap-core/README.md).

Several games can live in one process (a server checking matches, tests): every `Game` keeps
its own world, map and random stream.

## Source tree

```
src/
  index.ts, game.ts, rules.ts     public API
  color.ts                        toPixi / toCss / toRgbChannels for the Color palette
  sim/
    state.ts        the active match (the only mutable module state)
    update.ts       one tick: every system in a fixed order
    hash.ts         stateHash()
    config/         rule tables: map, units, buildings, economy, network, diplomacy, paths, ai
    world/          types, map generation, new game, entity factories, events
    systems/        one mechanic per file: network, logistics, combat, movement, squads,
                    sabotage, capture, diplomacy, market, paths, victory, pathfinding
    commands/       player intents → systems
    ai/             bots: bot (main loop), campaign, diplomacy, market, paths
    modifiers.ts    numbers changed by paths and perks
    util/           seeded rng, noise, geometry, resource bags
test/
  golden.test.ts  4 recorded matches (31 000 ticks, every intent type) must re-simulate to the
                  same hashes — the guard against accidental simulation changes
```

## Where things go

- `sim/config/*` — pure data, typed (`UnitSpec`, `PathSpec`, …). Balance changes go here.
- `sim/systems/*` — one mechanic per file; functions work on the active match (`G` from
  `sim/state.ts`). New per-tick work is called from `sim/update.ts`.
- `sim/commands/apply.ts` — the only entry for player intents; validate inputs there.
- `sim/ai/*` — bots. They use the same systems and commands as players.
- `game.ts` — the `Game` object: every public method calls `activate()` first.
- `color.ts` — `toPixi` / `toCss` / `toRgbChannels` for the `Color` palette of kingsmap-types. The
  sim never writes a colour literal: fx and realm colours are `Color.X`.
- `rules.ts` — the explicit read-only facade for UIs. Export from here only what a renderer
  needs; it is part of the public API.
- World and entity field names are read by renderers and hashed by `sim/hash.ts`: renaming a
  field means updating `hash.ts` without changing what is hashed.

## More

- [gridless-core.md](gridless-core.md) — terrain without the square grid: field, navmesh, bridges
  (KAN-169);
- [../systems/combat.md](../systems/combat.md) — how combat works end to end;
- [../systems/messages.md](../systems/messages.md) — what the core tells a player (no text).
