# Pragma (`@sibylline-labs/pragma`)

**Code-derived architecture graphs, inline pragma linting, and declarative boundary policies for TypeScript and Python monorepos.**

Zero accounts. Zero network calls for local analysis. MIT licensed.

## Why Pragma?

Architecture diagrams rot the week after they are drawn, and service boundaries erode one convenience import or stray API key at a time.

Pragma reads architectural intent directly from inline AST pragmas (`@pragma:calls`, `@pragma:key`, `@pragma:uses`, `@pragma:emits`, `@pragma:queue`, `@pragma:acts`) and service manifests (`pragma.yaml`), assembles a deterministic architecture graph, enforces declarative bounded-context policies in CI, and posts Mermaid architecture diffs on pull requests — before code even merges.

## Install

Requires [Bun](https://bun.sh/) (`>= 1.2`) and [ast-grep](https://ast-grep.github.io/) on `PATH`.

```bash
bun add -d @sibylline-labs/pragma
```

## Quick Start

1. Annotate call sites, keys, and queues directly in TypeScript or Python:

```ts
/**
 * @pragma:calls
 *   calls: srn:service:billing
 *   via: https
 *   contract: srn:contract:billing/charge
 */
export function routeCheckout() {}
```

```python
class BillingSettings(BaseSettings):
    # @pragma:key
    #   type: secret
    #   owner: finance
    #   srn: srn:resource:stripe/service/stripe
    stripe_secret: str = Field(alias="STRIPE_SECRET_KEY")
```

2. Run locally with zero accounts or cloud setup:

```bash
# Lint inline pragmas, undeclared env keys, and wrangler queue bindings
pragma lint

# Assemble the code-derived architecture graph (JSON, Mermaid, or interactive HTML)
pragma graph --format json
pragma graph --format mermaid
pragma graph --format html --out architecture.html

# Enforce bounded-context policies over code and changed target.delta.json files
pragma check --base origin/main

# Diff a pre-code target.delta.json or two graph snapshots
pragma diff target.delta.json --format mermaid
```

## GitHub Action

Add `.github/workflows/pragma.yml` to run `pragma lint` + `pragma check` and post a sticky Mermaid architecture diff comment on every pull request:

```yaml
name: architecture
on: [pull_request]

permissions:
  contents: read
  pull-requests: write

jobs:
  pragma:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: oven-sh/setup-bun@v2
      - uses: sibylline-labs/pragma@v1
        with:
          base-ref: ${{ github.event.pull_request.base.sha }}
```

## Optional Cloud Push

`pragma lint`, `pragma graph`, `pragma check`, and `pragma diff` run 100% offline. If you maintain a hosted graph registry, push snapshots explicitly:

```bash
PRAGMA_TOKEN=... pragma push --url https://api.sibylline.group
```

`pragma push` refuses to read credentials or make requests unless an explicit target URL is configured (`--url`, `PRAGMA_URL`, or `registry.url` in `pragma.yaml`).

## Agent Skill (Claude Code / OpenCode / Cursor)

Teach your coding agent how to author `@pragma:*` declarations, configure `pragma.yaml` and `pragma.boundaries.*`, and resolve lint or boundary findings locally with zero external accounts:

```bash
npx skills add sibylline-labs/pragma
```

Or copy the bundled standalone skill directly from an installed `@sibylline-labs/pragma` package:

```bash
cp -R node_modules/@sibylline-labs/pragma/skills/pragma .claude/skills/pragma
```

The standalone skill lives in [`skills/pragma/SKILL.md`](skills/pragma/SKILL.md) with self-contained syntax, boundary, and error references under [`skills/pragma/references/`](skills/pragma/references/).

## Documentation

- [Docs Index](docs/README.md)
- [Pragma Syntax Reference](docs/PRAGMAS.md)
- [Declarative Boundary Policies](docs/BOUNDARIES.md)
- [Architecture & Graph Schema](docs/ARCHITECTURE.md)
- [Error Reference](docs/ERRORS.md)
- [Repository Layout](docs/dev/LAYOUT.md)

## License

MIT — see [LICENSE](LICENSE).
