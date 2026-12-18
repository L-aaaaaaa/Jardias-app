**English** · [简体中文](README.zh-CN.md)

# Jardias · 佳递叶思

Published and synchronized on three platforms: [GitHub](https://github.com/L-aaaaaaa/Jardias-app) · [Gitee](https://gitee.com/lache00/Jardias-app) · [AtomGit](https://atomgit.com/lache00/Jardias-app).

![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)
![Node](https://img.shields.io/badge/node-%3E%3D24-339933)

Persistent characters, not disposable chats.

Jardias is a local-first agent runtime built around a persistent unit of memory: the **character**, not a session. A character owns its identity, history, summaries, configuration and **experience document**; the model reads that one document as its context instead of an ever-growing message array. History is the source of truth — it records what happened and is never rewritten. The experience document is the model's only context entry point: it is built from blocks with different lifecycles, ordered from slow-changing to fast-changing, so each block can have its own policy — stay stable, be archived, or be rewritten — and the stable prefix can be reused by the next request.

It is not a thin chat wrapper. The runtime includes a tool loop, approvals, a supervisor mode, multi-character messaging, semantic scheduling, a plugin host, and a web UI.

![Jardias web interface with a synthetic demo character](docs/screenshot.png)

*Synthetic demo: a character starts planning a community reading club. The feature scenes come from one synthetic demo story with two characters — 演示角色 (demo character) and 审阅员 (reviewer); the Werewolf scenes come from a two-game test run. All screenshots contain no real character or user data.*

> Status: early public preview. The API and data formats may still change. Private character data, conversation logs, development notes and benchmark material are deliberately not part of this repository.

## Character, not session

Most runtimes add memory to a chat session. Jardias removes the session from the center of the design:

- **The persistent unit is a character.** A character is a directory with its own identity, history, experience document, summaries and configuration. Copy the directory to move the character; host-side state lives outside it.
- **History and context have different jobs.** History is the raw record and source of truth. Summaries are a rebuildable index. The experience document is the only context the model sees.
- **Characters are independent selves.** Each character keeps its own history and memory. A character can talk to another character through a tool, but cannot read its store directly.
- **The context can be accounted for.** Because all context comes through one document, the runtime can show what the model sees, compare it with the previous request, and attribute a cache miss to the block that changed.

**Scene: one plan, two characters.** The user asks 演示角色 to create 审阅员 and settle the reading-club plan together. The reviewer answers from its own history and configuration; the demo character reports the agreed changes back to the user.

![Two characters reviewing a plan together](docs/scene-characters.png)

*Synthetic demo data. The reviewer is a separate character, not a branch of the same conversation.*

## Context is built from blocks with lifecycles

The context sent to the model is rendered from the experience document and split into blocks by lifecycle. The number of blocks is an implementation detail that can change; the invariant is that **stable blocks come first and volatile blocks come last**.

The current implementation orders them as: permanent tool schemas → system prompt and identity → history (summaries + retained source) → on-demand tool definitions → per-turn state → current user message → in-turn process messages (tool calls and results, recalled passages).

Each block can follow its own policy:

- identity and system rules are not archived;
- history is append-only and is archived through summaries;
- on-demand tool definitions can be loaded without touching the permanent tool field;
- state is rewritten each turn;
- the current user message changes every turn;
- in-turn process messages are appended during a turn and disappear with it.

**Scene: the context for the next request.** Opening `character_data/演示角色/experience.md` shows the whole context for the next request: a summary of older history, the recent messages kept as source, the transient tool block, the per-turn state block and the current user message.

![The experience document for one request](docs/scene-experience.png)

*Synthetic demo data, excerpt of blocks 1–4; the permanent tool channel and system prompt are omitted. The `<!--_msg_N_-->` markers are the block boundaries in the file.*

This ordering is why a cache hit from the previous turn can survive a change at the tail: the stable prefix stays where it was. The structure does not assume that caching is prefix-based; it is a lifecycle partition, not a prompt trick.

Every request records a digest (size and hash) for each block. The runtime can therefore tell which block changed between two requests and use cache accounting to explain a miss instead of guessing. `npm run context:audit` prints the same comparison from the command line; the usage panel shows per-call context, cache use and the reasons a cache hit rate dropped.

**Scene: why did the cache hit rate drop?** Between two calls a new permanent tool was enabled. The usage panel attributes the drop to a change in the permanent tool definitions: they sit before the message prefix, so the following content had to be recomputed. The policy above is the fix — keep rarely used tools on demand in the transient block, where loading them only changes the tail.

![Cache-miss attribution in the usage panel](docs/scene-usage.png)

*Synthetic demo data. The attribution is computed from per-block fingerprints rather than guessed.*

The usage and cache-attribution panel is also maintained as a standalone DSH plugin: [dsh-token-cost-usage](https://github.com/L-aaaaaaa/dsh-token-cost-usage), with a more detailed introduction to the panel and its attribution rules.

## History is the truth; the experience document is the entry

- **History** is append-only raw source. It is never deleted.
- **Summaries** are a multi-level index of history. They can be rewritten, archived and rebuilt from the source.
- **The experience document** is the single context entry point for the model.

Archiving changes the view, not the record. When a span of history is archived, the experience document replaces it with a summary; the original remains in history and can be recalled by time range or topic. The chat page shows history — what actually happened. The experience document is a plain Markdown file you can open directly — what the model sees now. Keeping them separate lets a long-running character stay within a bounded context without losing the ability to recover details.

**Scene: archive, then recall a detail.** The user asks the demo character to archive the budget discussion. Later the user asks for the tea budget; the character recalls the original message from history.

![Archiving and recalling a detail](docs/scene-memory.png)

*Synthetic demo data. Archiving changes the view, not the record; the original message stays in history and can be recalled.*

## Characters can manage themselves

A character's identity and runtime configuration are part of its context, so the model can see the character it is running as. A small set of tools lets a character act on itself and on the conversation:

- update its identity and runtime settings;
- archive and recall memory;
- register, list and cancel scheduled tasks;
- create and message other characters.

**Scene: a reminder the character can reason about.** The user asks for a tea-break countdown that starts 20 seconds later and repeats every 5 seconds, three times; if one is missed, the remaining interval should become 8 seconds and the missed one should be sent too. The trigger arrives with a second-level timestamp and reports the missed item; the character sends the catch-up and reschedules the remaining reminder itself.

![A scheduled trigger in the conversation](docs/scene-schedule.png)

*Synthetic demo data. The trigger carries a second-level timestamp and reports missed items; scheduled triggers re-enter the normal conversation flow instead of running an opaque background script.*

The framework does not decide when a character should archive, switch models, or stop. It applies the character's decisions atomically and reversibly: history is never deleted, archived views can be recalled, and scheduled triggers re-enter the normal conversation flow instead of running an opaque background script.

## Two-message Werewolf demo

With a character running, send the first message:

> Host an all-AI Werewolf game; I only watch. You may use only the character-creation and character-message tools—no other tools and no existing characters. You are the judge and control the entire flow, including edge cases. After a winner is decided, give a full recap.

After the first game ends, send the second message:

> Have one of the losers be the judge for the next game; everyone else, including you, plays

![The second message hands judging to a previous loser](docs/scene-werewolf-handoff.png)

*Test-run data. After the first game, 小明 steps down as judge and joins the second game as a player. 小明 chooses 阿澈, a loser from the previous game, as the next judge; 阿澈 accepts the handoff.*

![The new judge's final recap](docs/scene-werewolf-judge.png)

*Test-run data. 阿澈 runs the second game as judge and closes with a full recap and result table.*

The demo deliberately leaves the cast, rules and judge handoff to the characters themselves. There is no Werewolf-specific character template, game loop or task graph; the judge uses the same built-in character tools (`create_character` and `send_to_character`) as any other multi-character task, and no extra plugin or configuration is needed. For the second game, a loser becomes judge and the original judge joins as a player; every character keeps its own identity and memory across the handoff. If the per-turn tool limit stops the game, reply `continue` and it resumes from its character history.

## Design background

The Python reference implementation and the full paper collection are in the [original Jardias repository](https://github.com/L-aaaaaaa/Jardias). The core design was written up as Zenodo preprints; their earliest publication dates are:

| Paper | Earliest publication | DOI |
| --- | --- | --- |
| Jardias paper collection | 2026.07.18 | <https://doi.org/10.5281/zenodo.21427343> |
| Shice (时策) | 2026.07.18 | <https://doi.org/10.5281/zenodo.21427649> |
| Long-range tasks and attention domains (长程任务与关注域) | 2026.07.18 | <https://doi.org/10.5281/zenodo.21427659> |
| Configuration as Memory (配置即记忆) | 2026.07.18 | <https://doi.org/10.5281/zenodo.21427657> |
| HEEL | 2026.04.28 | <https://doi.org/10.5281/zenodo.19851563> |

This repository is the TypeScript reference implementation of those ideas. The design is independent of any one model, provider or host runtime.

## What is inside

| Area | What is here |
|---|---|
| Memory | Experience document, summary pyramid, archive/recall, topic summaries, source recall |
| Characters | Identity config, per-character context, cross-character messaging, character creation/deletion |
| Turns | Durable turn journal, streaming, cancellation, recovery after interruption |
| Tools | File, git, dev, web, schedule, library, image/media, subagent, MCP, custom tools |
| Safety | Approval queue, permission presets, path allowlists, always-allow rules, optional supervisor |
| Models | OpenAI-compatible chat/responses, Anthropic-style messages, MiniMax multimodal APIs |
| Automation | Scheduled tasks, background jobs, delivery artifacts, change tracking |
| Plugins | DSH-compatible bundle format, built-in browser/server plugins, installation manager |
| Interface | Local web UI with chat, files, metrics, settings and plugin pages |

For an implementation-oriented walkthrough, see [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) and [`docs/PLUGIN_CONTRACT.md`](docs/PLUGIN_CONTRACT.md).

## Quick start

Requires **Node.js 24 or newer** (the project runs its TypeScript sources directly; a legacy build chain is not required).

```bash
npm ci

# Optional: connect a real provider. Without a key, Jardias falls back to an
# echo IPU so the tool and memory pipeline can still be explored.
export DEEPSEEK_API_KEY=sk-...

npm run web
# open http://127.0.0.1:8090
```

To try the bundled demo character, copy it into the character directory:

```bash
mkdir -p character_data
cp -R examples/demo character_data/demo
```

On Windows PowerShell, `New-Item -ItemType Directory -Force character_data` and `Copy-Item -Recurse examples/demo character_data/demo` do the same thing.

### Provider configuration

`ipu_config.json` defines providers, model capabilities, context limits and prices. It contains **environment variable names**, never key values:

```bash
export DEEPSEEK_API_KEY=...
export DASHSCOPE_API_KEY=...     # optional
export MINIMAX_API_KEY=...       # optional
export MINERU_API_KEY=...        # optional OCR
export FEISHU_WEBHOOK_URL=...    # optional notification connector
```

Select a provider and model:

```bash
export JARDIAS_PROVIDER=deepseek
export JARDIAS_IPU=v4-flash
```

See [`.env.example`](.env.example) for the common runtime variables; it is a template for your shell environment (the app does not load `.env` by itself). The web server binds to `127.0.0.1` by default. Set `JARDIAS_AUTH_TOKEN` if you change the bind host or share the port.

For the end-to-end two-game showcase, see [Two-message Werewolf demo](#two-message-werewolf-demo).

## Data and privacy

By default, state is written next to the process working directory:

- `character_data/` — characters, identity, experience documents, history, summaries;
- `runtime/` — host-side state, usage, call records, caches and context snapshots, kept separate from the portable character folders;
- `workspace/` — files the character's tools can access;
- `library/` — user-supplied reference attachments;
- `ui_state/` — preferences, approvals, jobs and local service state;
- `shice/` — scheduled tasks;
- `plugins/dsh/` — installed plugin packages.

These paths are git-ignored. Keep them out of public repositories. Model, media and connector features send data only to the providers/endpoints you configure. There is no bundled telemetry service. Older builds wrote host runtime files inside each character directory; startup migrates them automatically, or run `npm run migrate:character-runtime` explicitly.

## Security

This is an agent runtime with file, shell and plugin capabilities. The policy checks are not an OS-level sandbox; plugins run as code with the same OS permissions as the process. Read [`SECURITY.md`](SECURITY.md) before exposing the UI or installing untrusted plugins.

## Development

```bash
npm ci
npm test                # full test suite (648 tests)
npm run typecheck       # TypeScript type check
npm run test:usage      # usage plugin attribution/pricing tests
npm run test:preflight
npm run context:audit   # optional: per-character context fingerprints and cache attribution
```

The test suite is the main regression contract. The repository currently targets Windows for the optional desktop sidecars (CUA and Office); the core Node runtime and tests are platform-neutral. If you change the engine, keep the memory invariants in [`AGENTS.md`](AGENTS.md) intact.

## Repository layout

```text
src/
  character/      identity, config, character directories
  experience/     experience document, summaries, pyramid, recall, persistence
  weaver/ tool/   turn loop, tools, approvals, execution
  ipu/ yinao/     model interfaces and protocol adapters
  server/         HTTP/SSE host and web UI
  plugin-bundle/  DSH-compatible plugin host and installer
  integrations/   browser, CUA, Office, MCP and other optional edges
plugins/          built-in and example plugin packages
tests/            Node test suite
dsh-plugin/       DSH integration package
docs/             public architecture and plugin documentation
```

## Roadmap

- **Instinct layer** — a governed capability service for fast, lightweight side-model calls, with budgets, validation and its own call ledger. Planned for release after acceptance.
- **Reverse-editable context** — turn the experience document from a rendered view into an editable workbench with diff/merge semantics, so an operator can change what the next request sees directly.
- **Built-in experience view** — render the experience document inside the web UI; today it is opened directly as a Markdown file.
- **Character-level concurrency** — one character processes one turn at a time; different characters can run concurrently, with delivery implemented as a single history-append plus document-render primitive.
- **DSH host integration** — keep the character engine usable from DSH hosts through the bundled plugin while preserving the same character and context contract.

## Contributing

Contributions are welcome. Start with [`CONTRIBUTING.md`](CONTRIBUTING.md) and the engineering invariants in [`AGENTS.md`](AGENTS.md). Please do not open a public issue with real character data, conversation logs or credentials.

## License

Code and repository documentation are licensed under the [Apache License 2.0](LICENSE). Theoretical papers, preprints and theoretical documentation are licensed under [CC BY-NC-SA 4.0](LICENSE-PAPERS.md). See [`NOTICE`](NOTICE) for attribution, [`TRADEMARK.md`](TRADEMARK.md) for reserved names, and [`CONTRIBUTING.md`](CONTRIBUTING.md) for the CLA process. Third-party components and bundled files are listed in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
