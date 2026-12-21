# Repository Layout

`@sibylline-labs/pragma` separates pure domain logic from I/O adapters and CLI wiring across four planes.

## Directory Map

```text
bin/
  pragma.ts               Executable entrypoint (--no-env-file --config=/dev/null)
  pragma-v1.ts            Executable entrypoint for pragma 1.0.0-alpha1 CLI (`pragma-v1`)
src/
  contracts/              Pure Zod schemas, SRN grammar, error slugs, and frozen `v1/` (1.0.0-alpha1) schema contract (`srn:wire:`, boolean trust-anchor algebra, pin cache; zero I/O)
  core/
    pragma/               AST pragma lifters (calls/seam, key, uses, emits, queue, consumes, acts, entry)
    events/               Event catalogues, event-flow descriptors, flow sites, event gates, static lexer/reader (`/static` export)
    entrypoints/          External doors: door fields, defineEntrypoint reader, wrangler-exposure resolution, G-Auth gates, graph projection
    graph/                Graph assembler, wrangler facts and exposure, static `cloudflare.config.ts` reader (cf-config/), target delta apply/diff/gate, Mermaid & HTML renderers
    linear-extension/     Pure linear:extension v1 riskScore encoder and check/diff risk mappers
    lint/                 Estate-level lint checks over lifted pragmas, manifests, and wrangler bindings
    policy/               Declarative boundary engine, entrypoint posture (G-Posture), relative forbidden-import checker, formatters
    v1/                   Pure `1.0.0-alpha1` TS & Python AST parsers (`parse/`), two-edge graph assembler (`graph/`), six gates (`verify/`), and JSON/Mermaid/HTML/diff renderers (`render/`) (`/v1` export, zero I/O)
  io/                     Bounded adapters (ast-grep runner, manifests, wrangler and cloudflare.config.ts files, --wrangler-json, event/door descriptor scan, base-ref graph, static TS/YAML policy loader, git, HTTP push); `v1/` holds v1 workspace, infra, git base-graph, observation, and pin-cache adapters (`/v1/io` export)
  cli/                    Argument parser, structured output, and verb handlers (lint, graph, check, diff, push); `v1/` holds `pragma-v1` / `pragma v1` CLI commands
patterns/                 Shipped ast-grep rule packs for TypeScript, TSX, and Python
rules/                    Repository self-lint ast-grep rules (severity: error)
rule-tests/               Unit tests for rules/
scripts/                  GitHub Action runners (action-run.ts, action-run-v1.ts) and public hygiene gate (scrub-check.ts)
docs/                     User and developer documentation
tests/                    Unit, integration, parity, Action dry-run, and layout hygiene tests
```

## Plane Rules

1. `src/contracts/` depends only on `zod` and sibling files in `src/contracts/`.
2. `src/core/` depends only on `src/contracts/`, pure standard modules (`node:crypto`, `node:path`), and sibling files in `src/core/`. `rules/no-core-io-imports.yml` enforces this at `severity: error`.
3. `src/io/` performs all filesystem, subprocess, git, and network operations with explicit bounds and containment checks.
4. `src/cli/` connects parsed CLI options to `src/io/` and `src/core/`.
5. Every file in `src/` stays at or below 300 lines (`tests/hygiene/repo-layout.test.ts`).
