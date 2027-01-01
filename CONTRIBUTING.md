# Contributing to Pragma

Contributions are welcome under the MIT License (`LICENSE`).

## Development Setup

Requirements:

- [Bun](https://bun.sh/) matching `.bun-version`
- [ast-grep](https://ast-grep.github.io/) on `PATH` (for this repository's self-lint rules under `rules/`, and for `pragma lint` on an estate whose archetypes attach rule files; the Action does not install it)

```bash
bun install
bun run ci
```

## Guidelines

- Follow the plane layout documented in `docs/dev/LAYOUT.md`.
- Keep every module under `src/` focused and at or below 300 lines.
- Keep `src/contracts/` and `src/core/` free of filesystem, network, and subprocess imports.
- Update `docs/ERRORS.md` whenever adding or changing an error slug in `src/contracts/errors.ts` or `src/contracts/vocab.ts`.
- Run `bun run ci` before opening a pull request.
