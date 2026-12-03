# Versions and publishing

## Versions are the packages' own

Each `@kingmap-rts/*` package has its own semver version (independent per package, `lerna.json`),
bumped when it is published. They are not the game version: game releases (`vX.Y.Z` tags, the
`version` of `kingsmap-front/package.json`, see `docs/operations/releases.md` in kingsmap-front) tag
only kingsmap-front and kingsmap-backend, never this repo.

## Publishing

Publishing runs in **GitHub Actions** (`.github/workflows/release.yml`) with the repository's own
token — nobody needs a personal token to release:

1. bump the version in the package's `package.json` (`yarn workspace @kingmap-rts/kingsmap-core version minor`);
2. merge to `main`.

The same workflow runs the checks on every pull request and every push to `main` (build,
typecheck, `check-quality`, `check-formatting`, test); on `main` its `publish` job starts only
after they pass and publishes every package whose version is not in the registry yet
(`scripts/publish-new.mjs`, protocol before core; no version bump = nothing to publish). It can
also be started by hand from the Actions tab. Local fallback with a PAT (`write:packages`) in `.env`:
`yarn publish:protocol` / `yarn publish:core`.

## Core versions and online play

Any change to what the simulation computes changes the state hashes: clients on different core
versions desync and old match statistics stop verifying. Such changes get a **minor** bump, and
the front and the backend move to it together. When a change is meant to alter the simulation,
the golden fixture (`test/fixtures/golden.json`) is regenerated in the same PR (the core's
`CLAUDE.md`, "The golden test").

Changing a type that crosses the wire or an enum value of kingsmap-types is a **minor** bump too
(also renaming or removing a palette colour, while 0.x); adding a palette member is minor.
