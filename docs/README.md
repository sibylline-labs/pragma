# Pragma Documentation

Install Pragma 2.0 prereleases with `bun add -d @sibylline-labs/pragma@next` (`latest` on npm remains `0.8.0` until 2.0 GA). Pragma layers cascading `pragma.ts` directory rules over the `1.0.0-alpha1` graph schema (`GraphV1`) and accepts runtime anchor probe results via `--observations`.

- [Authoring Reference](PRAGMAS.md) — `defineObject` / `@pragma:obj`, `defineEnvelope` / `@pragma:wire`, `@pragma:key`, `defineDoor`, `defineClient`, `verifier` / `defineTransition`, in TypeScript and Python.
- [Directory Rules](PRAGMA-TS.md) — `pragma.ts` files: services, archetypes, zones, overrides, simulation-test obligations, the browser entry, and moving from YAML.
- [Gates, Posture & Pins](BOUNDARIES.md) — the six gates, `pragma check` / `pragma diff` against a base, observations, and cross-repo pins (`--strict`).
- [Architecture & Graph Schema](ARCHITECTURE.md) — pipeline, `graph-schema 1.0.0-alpha1` nodes and edges, SRN grammar, and renderers.
- [Error Reference](ERRORS.md) — 1:1 reference for every finding and runtime slug.
- [Compromise Lab](../packages/lab/README.md) — runnable models of public security disclosures, and where static checks end.
- [Schema Edge Cases](v1-torture-tests.md) — seven edge-case patterns and their fixtures.
- [Developer Layout](dev/LAYOUT.md) — module planes, invariants, and local CI commands.
