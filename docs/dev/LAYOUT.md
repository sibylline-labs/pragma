# Repository Layout

`@sibylline-labs/pragma` separates pure domain logic from I/O adapters and CLI wiring across four planes.

## Directory Map

```text
bin/
  pragma.ts               Executable entrypoint (`pragma`, alias `pragma-v1`); refuses BUN_CONFIG_VERBOSE_FETCH
src/
  index.ts                Package root export: re-exports the pure kernel (src/core/index.ts)
  contracts/              Pure Zod `GraphV1` schema, flat SRN grammar, vocabularies, trust-anchor algebra,
                          coherence validation, the state-anchor solver, pin cache schema, and error slugs (`./contracts` export; zero I/O)
    v2/                   `pragma.ts` descriptor types and define* constructors, findings, obligation schema
  core/                   Pure kernel (`.` export; zero I/O)
    parse/                TS and Python lexers, type index, primitive extraction, static cloudflare.config.ts
                          evaluator (cf-config/), wrangler facts
    graph/                Two-edge graph assembler and trust-anchor propagation
    verify/               Six gates: boundary, mint, trust, contract, posture, coherence
    render/               JSON, Mermaid, HTML, and diff renderers
    v2/                   `pragma.ts` kernel: descriptor reader, directory cascade, graph projection, name scopes, named-call, minted-value, client and handler-class scans, verify/ gates, inspect slice, entry insertion
    packs/                Shipped property packs as plain data (`./arch` export); resolved without host input
    browser.ts            In-memory entry (`./browser` export; no Node or Bun API)
    workflows.ts          GitHub Actions workflow checks, exported from `./browser` only
  io/                     ast-grep rule runner, workspace walker, infra config readers, git base-graph worktree, graph / observation /
                          pin-cache file readers, verified `pragma.ts` authoring edits (add door/client, scaffold service), readEnv (`./io` export)
  cli/                    Command router (lint, graph, check, diff, inspect, add, scaffold) and output formatters
rules/                    Repository self-lint ast-grep rules (severity: error)
rule-tests/               Unit tests for rules/
scripts/                  GitHub Action runner (action-run.ts), public hygiene gate (scrub-check.ts) and lab bundler (build-lab.ts)
packages/lab/             `@sibylline-labs/pragma-lab`: a CLI that runs models of public security disclosures through
                          `src/core/browser.ts`. Bundled to one file; never part of the `@sibylline-labs/pragma` package
skills/pragma/            Bundled agent skill
docs/                     User and developer documentation
tests/                    Unit, integration, Python parity, torture-test, and layout hygiene tests
  support/                In-memory estate shared by the `pragma.ts` tests
  fixtures/               Golden estate, Python estate, and torture-test fixtures
```

`./v1`, `./v1/contracts` and `./v1/io` are aliases of `.`, `./contracts` and `./io`.

## Plane Rules

1. `src/contracts/` depends only on `zod` and sibling files in `src/contracts/`.
2. `src/core/` depends only on `src/contracts/`, pure standard modules, `yaml` (in `workflows.ts` only), and sibling files in `src/core/`. `rules/no-core-io-imports.yml` enforces this at `severity: error`.
3. `src/io/` performs all filesystem, subprocess, and git operations with explicit bounds.
4. `src/cli/` connects parsed CLI options to `src/io/` and `src/core/`.
5. Every file in `src/` stays at or below 300 lines (`tests/hygiene/repo-layout.test.ts`).
6. Dependency direction: `@sibylline-labs/hera` depends on `@sibylline-labs/pragma`, so pragma is a Layer-0 package and never depends on hera, at runtime or in `devDependencies`. The published runtime dependencies are `zod`, `effect` and `yaml`. `effect` is used only by `scripts/action-run.ts` (the Action's HTTP client); `src/` and `./browser` stay free of I/O and of `effect`.
