# kingsmap-packages

Monorepo of private packages of the King's Map game, shared by `kingsmap-front` and
`kingsmap-backend`, managed with [Yarn workspaces](https://yarnpkg.com/features/workspaces) +
[lerna](https://lerna.js.org/) and published to the private
[GitHub Packages](https://npm.pkg.github.com) registry.

## Packages

| Package                                                                    | What it is                                                                | Used by                            |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------- |
| [`@kingmap-rts/kingsmap-types`](./packages/kingsmap-types/README.md)       | every shared type + constant enums (protocol, world, HTTP API)            | everyone                           |
| [`@kingmap-rts/kingsmap-protocol`](./packages/kingsmap-protocol/README.md) | validators for what players send (`cleanIntent`, `cleanMatchStats`)       | backend                            |
| [`@kingmap-rts/kingsmap-core`](./packages/kingsmap-core/README.md)         | deterministic simulation (lockstep), rule tables for the renderers        | front (+ backend for match checks) |
| `@kingmap-rts/kingsmap-tools` (private, not published)                     | balance and QA tools: headless bot matches, match statistics export, soak | developers                         |

Types live only in `kingsmap-types`; `kingsmap-protocol` and `kingsmap-core` depend on it.
Import types from `@kingmap-rts/kingsmap-types`, validators from the protocol, the simulation from the core.

## Quick start

Node.js `>= 22`, Yarn 4 via Corepack, and a GitHub PAT with `read:packages` (`write:packages` to
publish by hand):

```bash
corepack enable
cp .env.example .env   # paste your token
export GITHUB_TOKEN=ghp_xxxxxxxxxxxxxxxx
yarn install
yarn build
yarn test
```

The token is never committed.

## Documentation

Everything else is in [`docs/`](docs/README.md) (table of contents there):

- setup, commands and consuming the packages in the front end and the backend —
  [docs/operations/setup.md](docs/operations/setup.md);
- versions and publishing (GitHub Actions on `main`) — [docs/operations/publishing.md](docs/operations/publishing.md);
- balance and QA tools (`kingsmap-tools`) — [docs/how-to/run-tools.md](docs/how-to/run-tools.md);
- adding a package — [docs/how-to/add-package.md](docs/how-to/add-package.md);
- how the core, the types and the protocol are built — [docs/architecture/](docs/architecture/overview.md);
- combat and other systems — [docs/systems/](docs/systems/combat.md);
- decisions (ADR) — [docs/decisions/](docs/decisions/README.md).
