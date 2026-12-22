# AGENTS.md

Repository guidance for autonomous coding agents.

Read `CLAUDE.md` and `docs/dev/LAYOUT.md` before modifying code.

## Commands

- Install: `bun install`
- Typecheck: `bun run typecheck`
- Self-lint rules & rule tests: `bun run lint:rules`
- Test suite: `bun run test`
- Public hygiene scrub: `bun run scrub`
- Full local CI: `bun run ci`

## Rules

1. Never import `node:fs`, `node:child_process`, `src/io/`, or `src/cli/` from `src/contracts/` or `src/core/`.
2. Keep every file under `src/` at or below 300 lines.
3. Add a `### <slug>` section to `docs/ERRORS.md` whenever adding a slug to `src/contracts/errors.ts` or `V1_FINDING_SLUGS` in `src/contracts/vocab.ts`.
4. Put rule-level `ignores:` on every YAML file in `rules/`.
5. Keep all tests deterministic and offline; never hit external networks.
