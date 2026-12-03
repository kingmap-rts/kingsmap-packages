# Validators: `@kingmap-rts/kingsmap-protocol`

The runtime half of the contract between the game server and the browser: validators for
everything a player can send to the server, plus the seat layout. Types and the shared constants
(`Limits`, `Lockstep`) come from `@kingmap-rts/kingsmap-types`.

- `cleanIntent(x)` — strict validator for what a player sends; returns a clean `Intent` or null
  ('leave' is server-only and always rejected);
- `cleanMatchStats(x)` — shape check for match statistics uploaded by clients;
- `spreadSeats(k)` — spreads human seats around the ring of start positions.

Rules (also in the package's `CLAUDE.md`):

- **No types defined here** — add them to kingsmap-types.
- **Every new intent goes in two packages** (recipe: [../how-to/add-intent.md](../how-to/add-intent.md)).
- Validators **reject** anything they do not recognise; numbers are checked with
  `Number.isFinite`, seats with `0 <= seat < Limits.MaxPlayers`, id lists are capped at 250.

Usage example: the package's [README](../../packages/kingsmap-protocol/README.md).
