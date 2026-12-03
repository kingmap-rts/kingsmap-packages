# The colour palette

Every colour of King's Map (front end UI, PixiJS map, and the packages) lives in the `Color` enum
in `packages/kingsmap-types/src/style/color.ts`, named by purpose (`Color.PlayerRed`,
`Color.Blast`), values `'#rrggbb'`. The rules (no literals, palette first, versions) are in the
root `CLAUDE.md`, "Colours: the palette only".

- Formats: `Color.X` is already a CSS string; `toPixi(Color.X)` gives the PixiJS number and
  `toCss(Color.X, alpha)` an `rgba()` string (both in kingsmap-core, `src/color.ts`; format helpers
  are logic, so they live in the core, not in kingsmap-types). The front end turns the palette into
  CSS custom properties `--color-<kebab-name>` for its CSS modules.
- `0x…` hash and RNG constants in `sim/hash.ts` / `sim/util/rng.ts` are numbers, not colours.
- Colours in the simulation (`COLORS`, `RESOURCE_COLORS`, `fx` colours) end up in the world: keep
  their values stable or regenerate the golden fixture.
