# CLAUDE.md

Guidance for coding agents working in `sibylline-labs/pragma`.

## Overview

`@sibylline-labs/pragma` is a standalone MIT-licensed CLI and composite GitHub Action for code-derived architecture graphs, AST pragma linting (`@pragma:*` and backwards-compatible `eris:*`), and declarative boundary policy checks across TypeScript and Python monorepos.

## Architecture & Layout

See `docs/dev/LAYOUT.md` for the full module map. Keep planes strictly separated:

- `src/contracts/` — pure Zod schemas, SRN grammar, and error slugs. Zero I/O.
- `src/core/` — pure pragma lifters, graph assembler, target delta engine, renderers, and boundary policy engine. Zero I/O (enforced by `rules/no-core-io-imports.yml`).
- `src/io/` — bounded subprocess, filesystem, git, policy loader, and optional HTTP push adapters.
- `src/cli/` + `bin/pragma.ts` — thin CLI command router and output formatters.
- `patterns/` — shipped `ast-grep` rule packs for TypeScript, TSX, and Python (rule-level `ignores:` on every file).

## Non-Negotiable Invariants

- Every source file under `src/` stays at or below 300 lines.
- Every error slug in `src/contracts/errors.ts` has a 1:1 `### <slug>` entry in `docs/ERRORS.md`.
- Public repository hygiene: `bun scripts/scrub-check.ts --history` must exit 0.
- Supply-chain hardening in `.npmrc` (`ignore-scripts=true`, `minimum-release-age=10080`, `audit-level=moderate`) must never be weakened.
- Dynamic environment reads use `readEnv(env, key)` in `src/io/env.ts` (`rules/env-read-own-property.yml`).

## Verification Commands

```bash
bun run typecheck   # bunx tsc --noEmit
bun run lint:rules  # ast-grep scan && ast-grep test --skip-snapshot-tests
bun run test        # bun test ./tests
bun run scrub       # bun scripts/scrub-check.ts
bun run ci          # runs all checks above
```
