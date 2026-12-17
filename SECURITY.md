# Security

Jardias is a local-first agent runtime. It can give a model tools that read and
write files, run commands, install plugins, and call external services. Treat
the runtime, its plugins, and its configuration as trusted code — and treat
model output as untrusted input.

## Reporting a vulnerability

Please do not open a public issue for a vulnerability with a working exploit.
Use GitHub's private vulnerability reporting / Security Advisories for the
repository, or contact the maintainers through the repository profile. Include:

- the affected version or commit;
- the environment and provider/integration involved;
- reproduction steps or a proof of concept;
- the impact you believe it has.

## Threat model and current boundaries

- **Local by default.** The web server binds to `127.0.0.1` unless configured
  otherwise. It does not ship an internet-facing default.
- **Policy sandbox, not process isolation.** The path and permission checks are
  policy checks in the Node process. They are not an OS/container sandbox.
  A bug in the runtime or a malicious plugin is not contained by them.
- **Plugins are code.** A plugin can run with the same OS permissions as the
  Jardias process. Install plugins from sources you trust. Review plugin code
  before installing it.
- **Approvals reduce accidents, not determined attacks.** The approval and
  supervisor flows are designed to make dangerous actions explicit. They are not
  a security boundary against hostile model output.
- **Provider traffic.** Model, image, video, voice, OCR, MCP, and connector
  features send data to the endpoints you configure. Review those providers'
  terms and retention policies.
- **Local data.** Characters, history, experience documents, logs, library
  files, and UI state are stored on disk. Protect the machine and back up the
  data you care about.
- **Authentication is optional.** Set `JARDIAS_AUTH_TOKEN` when the server is
  reachable by anything other than a trusted local user. Never expose the
  unauthenticated server to a network you do not control.
- **Secrets.** API keys are read from environment variables; do not put them in
  `ipu_config.json`, prompts, plugins, or the workspace. `.env` is ignored by
  default.

## Hardening checklist

- Keep the repository and installed plugins under review.
- Set `JARDIAS_AUTH_TOKEN` if you change the bind host.
- Use dedicated API keys and rotate them.
- Keep secrets out of files the character can read or write.
- Review `ipu_config.json` and the provider base URLs before enabling a model.
- Run untrusted tools/plugins under a separate OS account or container if your
  threat model requires real isolation.
