# Setup, tokens and consuming the packages

## Prerequisites

- Node.js `>= 22`
- Yarn `4.x` (via Corepack: `corepack enable`)
- A GitHub Personal Access Token with `read:packages` (to install) and `write:packages`
  (to publish), with access to the `kingmap-rts/kingsmap-packages` repo.

## Setup (this repo)

```bash
cp .env.example .env   # paste your token
export GITHUB_TOKEN=ghp_xxxxxxxxxxxxxxxx
yarn install
yarn build
yarn test
```

The token is read from the `GITHUB_TOKEN` env var by both `.npmrc` and `.yarnrc.yml` —
**it is never committed**.

| Command                                   | What it does                                        |
| ----------------------------------------- | --------------------------------------------------- |
| `yarn build`                              | builds every package into its `lib/` (tsc)          |
| `yarn dev`                                | tsc --watch in every package                        |
| `yarn test`                               | tests (core: golden matches, rules, determinism, …) |
| `yarn typecheck`                          | strict type check of sources and tests              |
| `yarn check-quality` / `yarn fix-quality` | ESLint                                              |
| `yarn check-formatting` / `yarn format`   | Prettier                                            |

## Consuming the packages

In `kingsmap-front` / `kingsmap-backend`, add an `.npmrc` at the repo root:

```
@kingmap-rts:registry=https://npm.pkg.github.com
always-auth=true
//npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}
```

Then export the token and install:

```bash
export GITHUB_TOKEN=ghp_xxxxxxxxxxxxxxxx
yarn add @kingmap-rts/kingsmap-types         # everyone: types and shared constants
yarn add @kingmap-rts/kingsmap-core          # front (and backend for match checks)
yarn add @kingmap-rts/kingsmap-protocol      # backend: validators
```

For CI and Docker builds, pass `GITHUB_TOKEN` as a secret rather than committing it.
