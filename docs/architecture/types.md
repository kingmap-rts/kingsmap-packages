# Shared types: `@kingmap-rts/kingsmap-types`

The one place for types shared by the projects of King's Map. Every other package and app
imports its types from here.

## What goes here

All types shared between projects live in `@kingmap-rts/kingsmap-types` — nowhere else:

- every backend endpoint: request bodies, query/params, responses, WebSocket messages
  (`api/`, `net/` in the package);
- the front end's types that describe data from the server or the game (`game/`, `net/`);
- shared constants as enums.

Packages, the backend and the front import them from there; a project keeps a type locally only
when nothing outside it uses it. A new endpoint or message = its types in kingsmap-types first,
then a version bump (minor if it changes what crosses the wire), then the code in the projects
(recipe: [../how-to/add-shared-type.md](../how-to/add-shared-type.md)).

## Layout

- **Types and constant enums only, no logic.** A function belongs in kingsmap-protocol
  (validators) or kingsmap-core (simulation).
- **Constants are enums** (`Lockstep`, `Limits`, `Terrain`, `Deposit`): plain `enum`, never
  `const enum` (consumers use isolatedModules / Vite). Balance numbers are not shared contract —
  they stay in core's `rules`.
- **The colour palette** is the `Color` enum in `style/color.ts` (see
  [../systems/palette.md](../systems/palette.md)).
- One file per area under `game/`, `net/`, `api/`, `style/`; `index.ts` re-exports with `export type *`
  for type-only files and `export *` for files with enums.
- Changing a type that crosses the wire (`ClientMsg`, `ServerMsg`, `Intent`, `MatchStats`, HTTP
  bodies) or an enum value breaks the other side: bump the **minor** version and release the
  front end and the backend together. `World` field names are hashed by the core's stateHash.

The areas (`game/vocabulary`, `game/intent`, `net/messages`, `api/auth`, …) are listed in the
package's [README](../../packages/kingsmap-types/README.md).
