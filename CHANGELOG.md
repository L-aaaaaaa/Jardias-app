# Changelog

## Unreleased

- Relicense code and repository documentation under the Apache License 2.0;
  theoretical papers and preprints are licensed under CC BY-NC-SA 4.0. Add NOTICE,
  TRADEMARK.md, AUTHORS.md and the CLA process.
- Separate portable role data from host runtime state: host files now live under
  `runtime/<character root name>/<role>/`, with automatic migration of legacy
  role-local files.
- Centralize role and runtime paths and shared runtime/config data shapes.
- Remove dead code, unused dependencies and scattered role-data literals.

## 0.1.0 — public core preview

- Persistent role directories, experience document and summary pyramid.
- Tool loop, approval queue, supervisor, background jobs and scheduled turns.
- Web UI, model protocol adapters, MCP/skills/subagents and optional integrations.
- DSH-compatible plugin bundle host and example plugins.
- Public repository preparation: MIT license, security policy, contribution
  guide, issue/PR templates, CI, synthetic demo role and third-party notices.
