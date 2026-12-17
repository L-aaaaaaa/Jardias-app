# Contributing

Thanks for helping make Jardias better. This repository is the public core of
the project; please keep private conversation data, character data, provider
credentials and personal notes out of commits, issues and screenshots.

## Contributor License Agreement (CLA)

Before your first merged pull request, you need to sign a Contributor License Agreement:

- **Individual contributors**: Apache Individual CLA (ICLA) — [guide](CLA/INDIVIDUAL.md), [PDF](CLA/icla.pdf)
- **Corporate contributors**: Apache Corporate CLA (CCLA) — [guide](CLA/CORPORATE.md), [PDF](CLA/ccla.pdf)

Download the appropriate PDF, complete and sign it, then email it to the project author (contact in [AUTHORS.md](AUTHORS.md)). After confirmation you can submit PRs. Pull requests without a signed CLA cannot be merged. The CLA lets the project distribute your contribution under the Apache-2.0 license and keeps the project's licensing consistent for all users.

Repository code and documentation are licensed under the [Apache License 2.0](LICENSE). Theoretical papers and preprints are licensed under [CC BY-NC-SA 4.0](LICENSE-PAPERS.md). See also [NOTICE](NOTICE) and [TRADEMARK.md](TRADEMARK.md).

## Setup

```bash
npm ci
npm test
npm run typecheck
```

Node 24 or newer is required. The project runs TypeScript sources directly;
there is no mandatory build step.

## Before you send a change

- Add or update a test for behavior you change.
- Run `npm test` and `npm run typecheck`.
- If you touch the usage plugin, also run `npm run test:usage`.
- If you touch the preflight plugin, also run `npm run test:preflight`.
- Do not weaken or delete assertions to make a test pass. First decide whether
  the implementation or the measurement is wrong; only change a measurement
  with read-only evidence.
- Keep changes focused. Do not include unrelated formatting churn.

## Memory invariants

The short version is in [`AGENTS.md`](AGENTS.md). In particular:

- the experience document is the single context entry point;
- the durable unit is a role, and the unit of work is a turn;
- history is folded and summarized, not silently discarded;
- risky actions go through approvals by default;
- persistence uses atomic writes.

If your change conflicts with one of these invariants, explain why in the pull
request before changing it.

## Plugins

See [`docs/PLUGIN_CONTRACT.md`](docs/PLUGIN_CONTRACT.md). Plugins are code and
run with the same OS permissions as the host. Do not install or test
untrusted plugin packages outside a disposable environment.

## Privacy and data

- Never commit `character_data/`, `workspace/`, `library/`, `ui_state/`,
  `shice/`, logs, `.env` files, tokens or real provider keys.
- Do not use real conversations in tests, issues or screenshots. Prefer
  synthetic fixtures with no personal content.
- Review screenshots before posting them: names, paths, message content and
  tokens may be visible in the frame.

## Code style

- Follow the style of the surrounding file; the codebase uses two-space
  indentation, explicit types where they clarify intent, and no custom class
  inheritance.
- Prefer adapting an existing implementation over adding a second wheel. If a
  general capability is already available in DSH or a dependency, reuse it.
- Markdown parsing/rendering belongs to micromark/mdast + KaTeX; do not grow
  the historical hand-written parser.

## Reporting security issues

Do not open a public issue for a working exploit. Follow
[`SECURITY.md`](SECURITY.md).
