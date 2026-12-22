# Security Policy

## Reporting a Vulnerability

Please report security issues privately to `security@sibylline.group` rather than opening a public issue.

Include a clear description of the vulnerability, reproduction steps, and affected versions.

## Security Design Principles

- **Offline**: `pragma lint`, `pragma graph`, `pragma check`, and `pragma diff` never open network connections or read cloud tokens. Only the GitHub Action runner calls the GitHub API, to post the PR comment.
- **No code execution**: TypeScript, Python, and `cloudflare.config.ts` sources are read as text by bounded AST scanning; no user code is imported or run.
- **Fail closed**: unreadable infra configs (`wrangler-invalid`), unresolvable base refs, and invalid graph, observation or pin-cache files exit non-zero rather than silently skipping checks.
- **No header leaks**: `pragma` refuses to run while `BUN_CONFIG_VERBOSE_FETCH` is set (`verbose-fetch-set`).
- **Supply-chain hardening**: `.npmrc` pins `ignore-scripts=true`, `minimum-release-age=10080`, and `audit-level=moderate`.
