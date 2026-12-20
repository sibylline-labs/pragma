# Pragma (`@sibylline-labs/pragma`)

**Code-derived architecture graphs, inline pragma linting, and declarative boundary policies for TypeScript and Python monorepos.**

Zero accounts. Zero network calls for local analysis. MIT licensed.

## Why Pragma?

Architecture diagrams rot the week after they are drawn, and service boundaries erode one convenience import or stray API key at a time.

Pragma reads architectural intent directly from inline AST pragmas (`@pragma:calls`, `@pragma:key`, `@pragma:uses`, `@pragma:emits`, `@pragma:queue`, `@pragma:consumes`, `@pragma:acts`, `@pragma:entry`), declarative descriptors (`defineEventProducer`, `defineEventConsumer`, `defineEntrypoint`), event catalogues (`discover.kinds`), wrangler configs and service manifests (`pragma.yaml`). It assembles a deterministic `GraphIngest 0.8.0` architecture graph, enforces declarative bounded-context policies in CI, blocks unauthenticated or weakened external doors, and posts Mermaid architecture diffs on pull requests — before code even merges.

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

Declare an external door (an API, a webhook, an OAuth callback, a web app) where it is routed. A Cloudflare Worker's exposure is derived from its `cloudflare.config.ts` (`domains`, fetch triggers, `workersDev`, `previewUrls`) or wrangler `routes` / `workers_dev` / `preview_urls`:

```ts
import { defineEntrypoint } from "@sibylline-labs/pragma/static";

export const webhookGithub = defineEntrypoint({
  door: "webhook-github",
  exposure: "webhook",
  auth: [{ kind: "delegated", verified_by: "ingest-github" }],
  principals: ["vendor"],
});
```

Hosts no descriptor or Worker config covers (a web app layout, a FastAPI or Express route) use `@pragma:entry` (alias `eris:entry`). Producers and consumers state event flows the same way with `defineEventProducer` / `defineEventConsumer` or `@pragma:emits` / `@pragma:consumes`, checked against `discover.kinds` catalogues.

2. Run locally with zero accounts or cloud setup:

```bash
# Lint inline pragmas, undeclared env keys, wrangler queue bindings, event catalogues,
# and external doors (G-Auth: no public Worker without a door, no door without auth)
pragma lint

# Assemble the code-derived architecture graph (JSON, Mermaid, or interactive HTML)
pragma graph --format json
pragma graph --format mermaid
pragma graph --format html --out architecture.html
pragma graph --graph graph.json --format mermaid   # render an existing GraphIngest file

# Enforce bounded-context policies (incl. event-edge) over code and changed target.delta.json
# files, and G-Posture against the base: auth-weakened, principal-widened, delegated-dangling
pragma check --base origin/main

# Diff a pre-code target.delta.json or two graph snapshots
pragma diff target.delta.json --format mermaid
pragma diff target.delta.json --format html --out diff.html
```

In the Mermaid diff an added `emits` edge is drawn thick (`==>`) and an added `consumes` edge dotted, each labelled with the events it moves (`+ emits · 2 events`); a removed edge is always dashed red. Event nodes keep their flag shape, marked `+` or `-`.

## GitHub Action

Add `.github/workflows/pragma.yml` to run `pragma lint` + `pragma check` (boundary policy and entrypoint posture against the PR base) and post a sticky Mermaid architecture diff comment on every pull request, with an external-doors row and any `auth-weakened` / `principal-widened` / `exposure-widened` findings:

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
