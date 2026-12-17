# Architecture

Jardias treats the model context as a persistent object instead of a value
assembled from scratch for every request. The central object is the
**experience document**; a character and its turns give the document a stable owner
and a time axis.

## Core objects

- **Character** — a directory under `character_data/`. A character owns an
  identity, an experience document, history, summaries, usage and runtime
  settings.
- **Turn** — one unit of work on a character. A turn may contain several model calls
  and tool rounds. Turns are journaled so an interrupted run can be recovered.
- **Experience document** — the single context entry point passed to the model.
  It is intentionally small: permanent tools plus the message blocks for the
  current request. Blocks are defined by lifecycle and ordered from
  slow-changing to fast-changing; the list below is the current implementation.
- **Summary pyramid** — hierarchical summaries of older history. L1 summaries
  are distilled from source messages; higher levels summarize lower levels.
  Entries can be expanded, recalled, rolled back or archived through tools.

The experience document is not a transcript. History is folded, summarized and
annotated while the model sees one bounded document:

1. block 0 — system prompt and identity;
2. block 1 — historical context (summaries plus retained source);
3. block 2 — transient tools;
4. block 3 — framework-maintained state;
5. block 4 — the current user message and transient turn context.

Permanent tools are rendered before the blocks. The exact formatter lives in
`src/experience/`; when tool output, history, or summaries change, the document
is rebuilt rather than appended ad hoc.

The number of blocks and their layout can evolve. The invariant is their
lifecycle order: stable blocks first, volatile blocks last, so each block can
have its own policy and the stable prefix can be reused.

## Runtime

The application boundary is `src/app.ts`. A turn flows through:

1. the character's loop (`src/weaver/` and `src/tool/`);
2. provider adapters in `src/ipu/`;
3. tool execution with approval and path checks;
4. experience document updates (`src/experience/`);
5. persistence under the character directory.

The runtime is intentionally local-first. HTTP uses `node:http`; the web shell
is served from `src/server/static`. There is no required build step in a
production install: Node 24 executes the TypeScript sources directly.

## Approvals and tools

Potentially destructive actions are represented as approval items. Tools are
registered with permission levels; the approval layer checks presets, path
allowlists, always-allow rules and the supervisor when configured. The
workspace is a filesystem boundary, not a process sandbox. See
[`SECURITY.md`](../SECURITY.md).

## Plugins

Built-in UI features are plugins. The server and browser halves follow the DSH
plugin contract so a compatible package can be loaded by Jardias or by a DSH
host. See [`PLUGIN_CONTRACT.md`](PLUGIN_CONTRACT.md).

## Data layout

The default state lives next to the process working directory:

| path | contents |
|---|---|
| `character_data/<character>/` | identity, experience document, history, summaries |
| `runtime/<character-root>/<character>/` | host-side state, usage, call records, caches and context snapshots |
| `workspace/` | files the character's tools may read or write |
| `library/` | user-supplied reference attachments, content-addressed |
| `ui_state/` | preferences, approvals, jobs, credentials/connection state, local tokens |
| `shice/` | scheduled tasks |
| `log/` | local run logs |
| `plugins/dsh/` | installed DSH-compatible plugin packages |

These directories are ignored by default. Back them up separately if you care
about the data; do not commit them to a public repository.
