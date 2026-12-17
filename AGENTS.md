# Engineering rules

## Reuse before adding a wheel

Before implementing a general capability, check:

1. the installed DSH source, if available;
2. the project's `package.json` and dependencies;
3. whether a mature library already covers it.

Prefer adapting the existing implementation over writing a second one. If a
capability has to be built here, say why in the change.

## Markdown

Markdown parsing/rendering is handled by `micromark` + `mdast` + GFM + KaTeX.
Do not extend the historical hand-written parser in
`src/server/static/markdown.js`; keep the `window.JardiasMarkdown.render(text)`
interface and update the renderer through the mature libraries.

## Tests

- Decide whether a failing test is an implementation error or a measurement
  error before changing anything.
- Do not weaken assertions or delete assertions merely to get a green run.
- Only change a test's measurement after read-only evidence proves the
  measurement itself is wrong.

## Product terminology

In Jardias, the durable unit is a **role/character** and the unit of work is a
**turn**. The model context has one entry point: the **experience document**.
Do not introduce DSH's `session` as a product object, API field, or document
term. If DSH event logs or recovery are reused, keep them behind the role-turn
log boundary and expose roles and turns outward.

## Role data boundary

- `character_data/<role>/` is the portable role body: `config.json`,
  `history.json`, `experience.md`, `summaries/`, `topics/` and `tasks.json`.
- Host state, usage, caches, call records, debugging snapshots and history
  backups live under `runtime/<character root name>/<role>/`. They are not
  part of the role and must not be written back into the role directory.
- Use `src/character/role-paths.ts` (`ROLE_DATA_FILES`, `ROLE_RUNTIME_FILES`,
  `roleRuntime*`) instead of spelling relative paths again.
- Legacy host files found inside role directories are moved by
  `migrateRoleRuntimeData` on startup; the migration never moves role
  semantics.
