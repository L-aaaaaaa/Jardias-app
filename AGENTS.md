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

In Jardias, the durable unit is a **character** and the unit of work is a
**turn**. The model context has one entry point: the **experience document**.
Do not introduce DSH's `session` as a product object, API field, or document
term. If DSH event logs or recovery are reused, keep them behind the character-turn
log boundary and expose characters and turns outward.

## Character data boundary

- `character_data/<character>/` is the portable character body: `config.json`,
  `history.json`, `experience.md`, `summaries/`, `topics/` and `tasks.json`.
- Host state, usage, caches, call records, debugging snapshots and history
  backups live under `runtime/<character root name>/<character>/`. They are not
  part of the character and must not be written back into the character directory.
- Use `src/character/character-paths.ts` (`CHARACTER_DATA_FILES`, `CHARACTER_RUNTIME_FILES`,
  `characterRuntime*`) instead of spelling relative paths again.
- Legacy host files found inside character directories are moved by
  `migrateCharacterRuntimeData` on startup; the migration never moves character
  semantics.
