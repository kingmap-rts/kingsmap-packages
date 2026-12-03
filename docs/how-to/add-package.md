# Add a new package

```bash
mkdir -p packages/kingsmap-<name>/src
```

Copy `packages/kingsmap-protocol/{package.json,tsconfig.json}` as a template, rename to
`@kingmap-rts/kingsmap-<name>`, add a `publish:<name>` script to the root `package.json`, then
`yarn install` to wire up the workspace. Cross-package deps use the workspace protocol, e.g.
`"@kingmap-rts/kingsmap-protocol": "workspace:^"`.

A new `@kingmap-rts` package also needs Actions read access for the repos that install it
(kingsmap-front, kingsmap-backend) in the package's settings on GitHub, or their CI gets a 403.
