# Security Policy

## Reporting a Vulnerability

Please report security issues privately to `security@sibylline.group` rather than opening a public issue.

Include a clear description of the vulnerability, reproduction steps, and affected versions.

## Security Design Principles

- **Offline by default**: `pragma lint`, `pragma graph`, `pragma check`, and `pragma diff` never open network connections or read cloud tokens.
- **No arbitrary code execution on policy files**: TypeScript policy files (`pragma.boundaries.ts`) are parsed statically without executing user code.
- **Fail closed**: missing `ast-grep`, unreadable manifests, ambiguous directories (`pragma.yaml` + `eris.yaml`), or invalid target deltas exit non-zero rather than silently skipping checks.
- **Explicit push target**: `pragma push` refuses to read credentials or make requests unless an explicit target URL is configured.
- **Supply-chain hardening**: `.npmrc` pins `ignore-scripts=true`, `minimum-release-age=10080`, and `audit-level=moderate`.
