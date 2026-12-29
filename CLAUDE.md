# CLAUDE.md

Guidance for coding agents working in `sibylline-labs/pragma`.

## Overview

`@sibylline-labs/pragma` is a standalone MIT-licensed CLI and composite GitHub Action that derives a typed state-machine architecture graph (`graph-schema 1.0.0-alpha1`) from TypeScript and Python source by bounded pure-AST scanning, and enforces six static gates (`G-Boundary`, `G-Mint`, `G-Trust`, `G-Contract`, `G-Posture`, `G-Coherence`) over it. A second kernel checks the architecture rules declared in directory-level `pragma.ts` files (`docs/PRAGMA-TS.md`).

## Architecture & Layout

See `docs/dev/LAYOUT.md` for the full module map. Keep planes strictly separated:

- `src/contracts/` — pure Zod schemas (`GraphV1`), flat SRN grammar, closed vocabularies, trust-anchor algebra, pin cache schema, and error slugs. Zero I/O.
- `src/core/` — pure TS/Python AST parsers (`parse/`), graph assembler (`graph/`), six gate verifiers (`verify/`), and JSON/Mermaid/HTML/diff renderers (`render/`). Zero I/O (enforced by `rules/no-core-io-imports.yml`).
- `src/contracts/v2/`, `src/core/v2/` — the `pragma.ts` kernel. A descriptor field the reader does not know is an error, so add each new field to the type, the reader's field list and a gate together.
- `src/io/` — workspace walker, infra config readers, git base-graph worktree, graph/observation/pin-cache file readers, and `readEnv`.
- `src/cli/` + `bin/pragma.ts` — thin command router (`lint`, `graph`, `check`, `diff`) and output formatters. `scripts/action-run.ts` runs the GitHub Action.

Package exports: `.` (pure kernel), `./contracts`, `./io`, `./browser` (no Node or Bun API); `./v1`, `./v1/contracts`, `./v1/io` are aliases. Bin `pragma` (alias `pragma-v1`).

## Non-Negotiable Invariants

- Every source file under `src/` stays at or below 300 lines.
- Every error slug in `src/contracts/errors.ts` has a 1:1 `### <slug>` entry in `docs/ERRORS.md`.
- Public repository hygiene: `bun scripts/scrub-check.ts --history` must exit 0.
- Supply-chain hardening in `.npmrc` (`ignore-scripts=true`, `minimum-release-age=10080`, `audit-level=moderate`) must never be weakened.
- Dynamic environment reads use `readEnv(env, key)` in `src/io/env.ts` (`rules/env-read-own-property.yml`).

## Verification Commands

```bash
bun run typecheck   # bunx tsc --noEmit
bun run lint:rules  # ast-grep scan && ast-grep test --skip-snapshot-tests (repository self-lint rules under rules/)
bun run test        # bun test ./tests
bun run scrub       # bun scripts/scrub-check.ts
bun run ci          # runs all checks above
```
