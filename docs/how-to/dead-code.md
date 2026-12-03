# Dead code: `yarn knip`

[Knip](https://knip.dev) finds unused files, exports, types and dependencies across the workspaces.
Config: `knip.json`. It is not part of CI; run it by hand.

## When to run it

- after removing or renaming a module, an export or a rule;
- before a cleanup or a large refactor;
- when adding or removing a dependency in any `package.json`.

## Reading the report

```bash
yarn knip
```

- **Unused files**: no import leads to the module from a package entry, a test or a tools script.
- **Unused dependencies / devDependencies**: imported nowhere and needed by no tool.
- **Unused exports / exported types**: an `export` nothing imports. Often only its own file uses the
  symbol: then drop the `export` keyword. If `yarn typecheck` or `yarn check-quality` then reports
  it unread, delete it.
- **Duplicate exports**: one value under two names (`FORGE_RATE` / `HQ_FORGE` in
  `sim/config/economy.ts`).
- **Configuration hints**: a redundant or empty pattern in `knip.json`.

## Entry points

- each published package (`kingsmap-core`, `kingsmap-protocol`, `kingsmap-types`): `src/index.ts`,
  found through `main` / `exports` (`lib/` maps back to `src/`);
- `kingsmap-tools`: the `tsx src/...` files of its `scripts`;
- core tests (`test/**/*.ts`) and `scripts/publish-new.mjs`.

## The public API: check the consumers first

By default Knip does not report what a package's `index.ts` exports: that is the API for
`kingsmap-front` and `kingsmap-backend`. To list what nothing inside this repo reads:

```bash
yarn knip --include-entry-exports
```

Most of `rules` shows up there, because only the front and backend read it. Before you remove an
export from `src/index.ts`, `src/rules.ts` or the types package:

1. Search both consumers for `rules.NAME`, destructuring (`const { NAME } = rules`) and named
   imports, on **every branch**, not only `staging`. For example:
   `git -C ../kingsmap-front grep -E 'rules\.NAME\b' $(git -C ../kingsmap-front for-each-ref --format='%(refname:short)' refs/heads refs/remotes/origin)`.
2. Keep what `packages/*/README.md` documents as API (for example `rules.PING_KINDS`,
   `rules.SAY_KINDS`) and what a task in progress is about to use.
3. Removing an export changes the API: it takes effect with the next publish of the package, and the
   version bump belongs to that release.

## Other things not to delete without checking

- Code in files that other branches are changing right now (for example `packages/kingsmap-core/src/sim/`
  during core rewrites): note the finding in the task and clean up after the merge.
- Test helpers in `test/support/`: an unused export there is usually used inside its own file.
