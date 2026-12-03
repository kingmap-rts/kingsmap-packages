# Add a player intent

Every new intent goes in two packages:

1. **kingsmap-types**: add it to the `Intent` union (`game/intent`).
2. **kingsmap-protocol**: add it to `PLAYER_INTENTS` and a `case` in `cleanIntent()` that builds a
   clean copy (never return the input object itself). Reject anything unrecognised: numbers through
   `Number.isFinite`, seats `0 <= seat < Limits.MaxPlayers`, id lists capped at 250.
3. **kingsmap-core**: handle it in `sim/commands/apply.ts` (the only entry for player intents;
   validate inputs there). Refusals are `GameMessage`s (`error.<camelCase>`, see
   [../systems/messages.md](../systems/messages.md)).
4. Bump the versions (minor: it crosses the wire) and regenerate the golden fixture if recorded
   matches change ([../operations/publishing.md](../operations/publishing.md)).
