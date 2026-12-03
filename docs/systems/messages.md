# Messages: no text in the core

The core contains no human-language text (no Cyrillic in `src`, no English UI strings either).
Everything it tells a player — the refusal returned by `apply()` / `buildError()` and the notices
of `drainNotices()` — is a `GameMessage` (`{ key, params? }`, type in `kingsmap-types`), built with
`msg(key, params)` (`sim/world/events.ts`), and the client translates it with i18n.

- keys: `error.<camelCase>` for refused commands and build checks, `notice.<camelCase>` for
  notices; the same text always has the same key
- seat params (the client shows the player's name): `player`, `ally`, `by`, `owner`, `target`
- rule-id params (the client shows the translated name): `building` (`'hq' | 'depot' | SpecType`,
  i.e. `b.spec ?? b.type`), `site`, `path`, `perk`, `unit`, `res` / `give` / `get`, `signal`
  (`PingKind`), `say` (`SayKind`)
- every other param is a plain number (`seconds`, `amount`, `percent`, `count`, `cost`, `max`, …)

The rule tables keep only numbers and icons: the client names units, specs, sites, paths,
perks, realms (bots have `name: ''`; a human seat keeps its nick), pings (`rules.PING_KINDS`)
and messages (`rules.SAY_KINDS`) by their ids. `Player.name` is the nick of a human seat ('' for
bots) and the simulation never reads it.

A new message needs its uk and en text in the front end's locales.
