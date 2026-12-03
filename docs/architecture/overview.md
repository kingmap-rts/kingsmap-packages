# The packages and how they fit together

Monorepo of private packages of the King's Map game, shared by `kingsmap-front` and
`kingsmap-backend`, managed with [Yarn workspaces](https://yarnpkg.com/features/workspaces) +
[lerna](https://lerna.js.org/) and published to the private
[GitHub Packages](https://npm.pkg.github.com) registry (modelled on `land-packages`).

| Package                                                                        | What it is                                                                | Used by                            |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------- | ---------------------------------- |
| [`@kingmap-rts/kingsmap-types`](../../packages/kingsmap-types/README.md)       | every shared type + constant enums (protocol, world, HTTP API)            | everyone                           |
| [`@kingmap-rts/kingsmap-protocol`](../../packages/kingsmap-protocol/README.md) | validators for what players send (`cleanIntent`, `cleanMatchStats`)       | backend                            |
| [`@kingmap-rts/kingsmap-core`](../../packages/kingsmap-core/README.md)         | deterministic simulation (lockstep), rule tables for the renderers        | front (+ backend for match checks) |
| `@kingmap-rts/kingsmap-tools` (private, not published)                         | balance and QA tools: headless bot matches, match statistics export, soak | developers                         |

Types live only in `kingsmap-types`; `kingsmap-protocol` and `kingsmap-core` depend on it.
Import types from `@kingmap-rts/kingsmap-types`, validators from the protocol, the simulation from
the core. Each package has its own `CLAUDE.md` with conventions.

More:

- [types.md](types.md) — what goes into kingsmap-types and how it is laid out;
- [core.md](core.md) — inside the simulation;
- [protocol.md](protocol.md) — the validators of what players send.

## Scope

GitHub Packages requires the package scope to match the owner of the repository: the repos
live in the `kingmap-rts` organization, so the scope is `@kingmap-rts`. Moving them to another
owner means renaming the scope (package names, `.npmrc`, `.yarnrc.yml`, imports) and republishing.
