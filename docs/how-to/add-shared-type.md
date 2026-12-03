# Add a shared type (endpoint, message, constant)

A type used by more than one project goes into `@kingmap-rts/kingsmap-types` first (see
[../architecture/types.md](../architecture/types.md)).

1. Add or change it in the package's area file (`game/`, `net/`, `api/`, `style/`); re-export it from
   `index.ts` (`export type *` for type-only files, `export *` for files with enums).
2. Bump the kingsmap-types version: **minor** if it changes what crosses the wire (`ClientMsg`,
   `ServerMsg`, `Intent`, `MatchStats`, HTTP bodies) or an enum value; then publish it
   ([../operations/publishing.md](../operations/publishing.md)).
3. Update the dependency in the projects and write the code there. When the change crosses the
   wire, the front end and the backend are released together.
