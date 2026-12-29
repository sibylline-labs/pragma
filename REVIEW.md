# Code Review Criteria — `@sibylline-labs/pragma`

Authoritative review checklist for pull requests in `sibylline-labs/pragma`. Every item below reflects an invariant enforced by the repository layout, static rules, or public release pipeline.

## Architecture & Plane Separation

- **Pure static AST only (`src/core/`, `./browser`):** Never evaluate user `pragma.ts` modules at runtime (`import()`, `eval`, `new Function`, subprocess execution). Every reader in `src/core/` and `@sibylline-labs/pragma/browser` must remain pure, synchronous, and zero-I/O (no `node:fs`, `node:child_process`, or network imports; enforced by `ast-grep` rule `no-core-io-imports` and browser bundle tests).
- **Strict plane layout:** Respect `src/contracts/` (types & schemas), `src/core/` (pure parsers, verifiers, property packs), `src/io/` (filesystem adapters), and `src/cli/` (CLI entrypoints). See `docs/dev/LAYOUT.md`.
- **Layer-0 dependency posture:** `@sibylline-labs/pragma` is a Layer-0 architecture library consumed by higher-level runtimes. Keep published runtime dependencies minimal and strictly non-circular (`src/` and `./browser` must not import `effect` or downstream runtime SDKs; `scripts/action-run.ts` uses Effect v4 `HttpClient` rather than raw `fetch`).
- **300-LOC source ceiling:** Every file under `src/` must stay at or under 300 lines (enforced by `tests/hygiene/repo-layout.test.ts`).

## Type Safety & Public API Surface

- **Literal type preservation:** Descriptor helpers (`defineService`, `defineDoor`, `defineClient`, `defineDurableObject`, `defineHalHydrator`) must preserve literal field types via `const` type parameters while bare spec types remain assignable from any instance.
- **Strict consumer compatibility:** Package root and subpath exports must typecheck under `exactOptionalPropertyTypes` (`tsconfig.consumer.json` runs in `bun run typecheck`).
- **Clean public exports:** No `@internal` / `@unstable` types, underscore-prefixed helpers, or declarations outside `src/` may leak through `package.json` `exports` (`tests/public-api.test.ts`).

## Verification & Fail-Closed Semantics

- **Fail closed on unreadable or deprecated inputs:** Unknown descriptor fields, spreads, computed keys, dynamic values, and deprecated YAML manifests (`pragma.yaml`, `eris.yaml`, `pragma.boundaries.yaml`) must fail closed with a documented error slug.
- **Error-doc 1:1 parity:** Every slug in `ALL_ERROR_SLUGS` must have a matching heading in `docs/ERRORS.md` (`tests/hygiene/repo-layout.test.ts`).
- **Rule-first enforcement:** Prefer `ast-grep` rules backed by `rule-tests/` fixtures over prose checks; every new unit test explains the failure mode it pins and why no cheaper rung holds it.
- **Zero-regression behavior on security & financial packs:** `@sibylline-labs/pragma/arch` and `@sibylline-labs/pragma/finance` checks (including `ast.mintedArgs`, `ast.mustPrecede`, `ast.purePaths`, `dstEvidence`, and source-vs-declaration reconciliation) must be backed by red-first regression tests.

## Public Repository Hygiene & Releases

- **Clean public history:** Branches, commits, PR titles/bodies, docs, and tests must pass `bun scripts/scrub-check.ts --history` with zero hits (no private org references, internal hosts, tracker keys, or secret-shaped tokens).
- **Supply-chain hardening:** Preserve `.npmrc` directives (`ignore-scripts=true`, `minimum-release-age`, `audit-level`) and keep `package.json` version monotonic with published tags.
