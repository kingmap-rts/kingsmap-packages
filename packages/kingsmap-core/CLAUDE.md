# kingsmap-core — conventions

A **lockstep** simulation: every browser runs it and must end up bit-for-bit identical.
Anything that changes what `step()` computes is a breaking change for online play.
How the core is built and how its systems work: the repo's [`docs/`](../../docs/README.md)
(`architecture/core.md`, `architecture/gridless-core.md`, `architecture/match-state.md`,
`systems/combat.md`, `systems/spatial.md`, `systems/messages.md`).
A change to a mechanic updates its page there in the same commit.

## Determinism rules

- All randomness through `rand()` / `randomInt()` (`sim/util/rng.ts`, seeded per match).
  Never `Math.random`, `Date`, `performance`, or iteration over unordered data.
- Trigonometry uses `detSin` / `detCos` / `detAtan2`; distances use `dist` / `vecLen`
  (`Math.sqrt` is exact everywhere), squares `sq(x)` (all in `sim/util/geometry.ts`). The spec
  leaves `Math.sin/cos/tan/atan2/hypot/exp/log/pow/…` and `**` engine-dependent, so ESLint
  forbids them, `Math.random`, `Date` and `performance` anywhere in `src/` (`eslint.config.js`,
  the kingsmap-core block). Exact everywhere and allowed: `+ - * /`, `sqrt`, `floor/ceil/round/trunc`,
  `abs/sign/min/max`, `imul`, `fround`.
- Do not reorder systems in `sim/update.ts` or calls inside a system, and do not change the
  order of `rand()` calls: that changes every match from that point on.
- Visual-only data (`world.fx`, `world.shots`, `terrV`, `ang`) must never be read by the sim.
- Match state never lives in module variables: several matches share a process. What lasts from
  tick to tick goes in the `Match` / `World`, or in a table keyed by the match's objects that
  `sim/save.ts` saves. A module variable is only a pure cache keyed by the objects it came from (not
  by a revision number alone) or scratch filled and read within one call. Details and the audit:
  `docs/architecture/match-state.md`; check: `test/two-games.test.ts`.

## No text

The core holds no human-language text (no Cyrillic in `src`, no English UI strings either).
Refusals and notices are `GameMessage`s built with `msg(key, params)` (`sim/world/events.ts`):
`error.<camelCase>` for refused commands, `notice.<camelCase>` for notices, the same key for the
same text everywhere. Rule tables carry numbers and icons only; the simulation never reads
`Player.name`. A new message needs its uk and en text in the front end's locales. Param names and
the rest: `docs/systems/messages.md`.

## The golden test

`test/golden.test.ts` re-plays 4 recorded matches (`test/fixtures/golden.json`) and compares the
state hash every 100 ticks. It must stay green for refactors. When a change is **meant** to
alter the simulation (balance, new mechanic): regenerate the fixture in the same PR, say so in
the PR, and bump the **minor** version.

## Layout

Where things go (`sim/config`, `sim/systems`, `sim/commands/apply.ts`, `sim/ai`, `game.ts`,
`color.ts`, `rules.ts`) and the source tree: `docs/architecture/core.md`. The rules from there:

- `sim/commands/apply.ts` is the only entry for player intents; validate inputs there.
- World and entity field names are read by renderers and hashed by `sim/hash.ts`: renaming a
  field means updating `hash.ts` without changing what is hashed.
- Combat: `docs/systems/combat.md` — keep it in step when combat changes.
- Movement, the map and the network: `docs/architecture/gridless-core.md` — keep it in step.
- "Who is near" (`sim/world/spatial.ts`): `docs/systems/spatial.md` — its answers keep their
  order (ascending ids, tile by tile); keep that and the page in step.
