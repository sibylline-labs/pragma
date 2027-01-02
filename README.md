# Pragma (`@sibylline-labs/pragma`)

**Typed state-machine architecture graphs and six static enforcement gates for TypeScript and Python monorepos.**

Zero accounts. Zero network calls. No `tsc`, `mypy` or user-code execution. MIT licensed.

## Why Pragma?

Architecture diagrams rot the week after they are drawn, and trust boundaries erode one raw `fetch`, one unverified payload or one dropped guard at a time.

Pragma reads the boundaries your code already declares — typed objects and their states, wire envelopes, config keys, inbound doors, outbound clients, verifier transitions and directory-level `pragma.ts` rules — with bounded pure-AST scanning. It assembles a deterministic `1.0.0-alpha1` graph (`srn:` nodes joined by `calls` and `reads` edges), runs six static gates (`G-Boundary`, `G-Mint`, `G-Trust`, `G-Contract`, `G-Posture`, `G-Coherence`) alongside service archetype rules, accepts external runtime-evidence observations via `--observations` so unobserved or stale anchors fail closed without making network calls, and posts a Mermaid architecture diff on pull requests.

## Try It

```bash
bunx @sibylline-labs/pragma-lab
```

The [Compromise Lab](packages/lab/README.md) models nine bugs from security disclosures that six teams published in late 2026. It runs each one through Pragma's checks before and after the fix, and says plainly where static analysis stops helping. It needs no account and makes no network calls.

## Install

Requires [Bun](https://bun.sh/) (`>= 1.2`).

```bash
bun add -d @sibylline-labs/pragma@next
```

Pragma 2.0 prereleases (currently `2.0.0-alpha12`, which adds cascading `pragma.ts` directory rules, property packs and authoring verbs) publish under the npm `@next` dist-tag while `latest` remains on `0.8.0` until 2.0 GA.

## Quick Start

1. Declare objects, envelopes, keys, doors and clients where they live:

```ts
/** @pragma:obj srn:obj:acme-accounts/Session#raw@1 (entry) */
export type RawSession = string;

/** @pragma:obj srn:obj:acme-accounts/Session#verified@1 (minted: acme-accounts) */
export interface VerifiedSession { readonly userId: string }

export interface AccountsEnv {
  /** @pragma:key srn:secret:acme-accounts/SESSION_HMAC_KEY */
  SESSION_HMAC_KEY: string;
}

export const verifySession = verifier({
  name: "verify-session",
  from: ["srn:obj:acme-accounts/Session#raw@1"],
  to: "srn:obj:acme-accounts/Session#verified@1",
  anchor: { srn: "srn:secret:acme-accounts/SESSION_HMAC_KEY" },
});

export const verifyDoor = defineDoor({
  door: "srn:door:acme-accounts/verify",
  accepts: ["srn:obj:acme-accounts/Session#raw@1"],
  returns: ["srn:obj:acme-accounts/Session#verified@1"],
});
```

```python
# @pragma:obj srn:obj:acme-auth/Session#raw@1 (entry)
RawSessionToken = NewType("RawSessionToken", str)

class AuthSettings(BaseSettings):
    # @pragma:key srn:secret:acme-auth/SESSION_HMAC_KEY
    session_hmac_key: str = Field(alias="SESSION_HMAC_KEY")
```

The full grammar is in [`docs/PRAGMAS.md`](docs/PRAGMAS.md).

2. Run locally:

```bash
pragma lint .                                    # G-Boundary, G-Mint, G-Trust, G-Contract, G-Coherence + pragma.ts
pragma lint . --json --strict                    # JSON output; fail closed on degraded cross-repo pins
pragma lint . --observations pragma.observations.json # feed runtime probe evidence into static gates
pragma lint . --graph target.json                # judge a saved GraphV1 against the pragma.ts declarations
pragma graph . --format json --out graph.json    # or --format mermaid | html
pragma graph --graph graph.json --format mermaid # render a saved graph
pragma check --base origin/main                  # G-Posture: base ref (or saved graph) -> head
pragma diff --base origin/main --format md       # or text | json | mermaid | html
pragma inspect <service|door|object>             # <= 10-line slice of one declaration
pragma add door <service> --key rpc --accepts srn:obj:acme/org#ctx        # edit kept only if verification passes
pragma add client <service> --key q --to srn:res:cloudflare/queue/events --via queue:push
pragma scaffold service <name> --archetype DomainWorker|IngestWorker      # 0-error bounded-context Worker
```

`add` and `scaffold` verify the `pragma.ts` gates before keeping an edit. A refusal restores the file byte for byte, prints one line naming the architectural move that resolves it (for example, a vendor client on an `OrgPlane` service points to an `IngestWorker`), and exits 1. A pass prints only the inserted snippet. The same primitives are exported from `@sibylline-labs/pragma/io` (`addDoor`, `addClient`, `scaffoldService`).

3. State rules for whole services in `pragma.ts` files:

```ts
// apps/cms/pragma.ts
export default defineService("acme-cms", {
  archetype: DomainWorker,
  tenant: OrgTenant,
  owns: { objects: [Article] },
  doors: { list: defineDoor({ door: "srn:door:acme-cms/list", accepts: ["srn:obj:acme/org#ctx"], allowedCallers: ["acme-gateway"] }) },
});
```

`pragma lint` checks each service against its archetype: vendors, owned data, keys, callers, credentials and more. See [`docs/PRAGMA-TS.md`](docs/PRAGMA-TS.md). YAML manifests (`pragma.yaml`, `eris.yaml`, `pragma.boundaries.yaml`) are refused.

`pragma-v1` is an alias for `pragma`, and a leading `v1` argument (`pragma v1 lint`) is accepted.

## Runtime Evidence (`--observations`)

Pragma never makes network calls itself, but external trust anchors (`srn:res:...` — JWKS endpoints, webhook verifiers, on-chain probes) can still be held to live runtime evidence. Pass `--observations <file>` (or place `pragma.observations.json` in the scanned directory) to `pragma lint`, `graph`, `check` or `diff`, or set the `observations:` input in the GitHub Action:

```json
{
  "anchors": [{ "srn": "srn:res:idp/jwks", "observed": true, "env": "prod", "probe": "https://idp.example.com/.well-known/jwks.json" }],
  "service_envs": { "acme-accounts": "prod" }
}
```

With observations supplied, a transition anchor observed `false` blocks with `trust-anchor-unobserved` (`G-Trust`; a declared client or door anchor only warns), a stale declared client or door anchor warns with `trust-anchor-stale`, an anchor from another environment blocks with `env-anchor-mismatch` (`G-Coherence`), and an anchor with `onStale: "freeze"` that is unobserved, stale or past its TTL blocks with `finance-anchor-frozen` (`G-Freshness`). See [`docs/BOUNDARIES.md#observations`](docs/BOUNDARIES.md#observations).

## How the `1.0.0-alpha1` Graph IR and Pragma 2.0 `pragma.ts` Layer Fit Together

The `1.0.0-alpha1` graph IR and Pragma 2.0 `pragma.ts` files are **one layered architecture**, not competing API generations:

- **Graph IR (`1.0.0-alpha1`, `GraphV1`):** the frozen intermediate representation (`srn:` nodes, `calls` and `reads` edges, and verifier transitions) plus the six mechanical gates (`G-Boundary`, `G-Mint`, `G-Trust`, `G-Contract`, `G-Posture`, `G-Coherence`) extracted from TypeScript and Python source. Export aliases (`./v1`, `./v1/contracts`, `./v1/io`) and the `pragma-v1` CLI alias keep existing graph tooling compatible.
- **Directory layer (Pragma 2.0 `pragma.ts`):** cascading TypeScript files (`defineEstate`, `defineService`, `defineArchetype`, `defineZone`) and pluggable property packs (`./arch`, `./finance`) that replace YAML manifests and enforce whole-service boundaries, ownership, zones and simulation-test obligations. Doors and clients declared in `defineService` project directly into `GraphV1`, so a single `pragma lint` or `pragma check` run verifies both layers together.

## Compatibility

| Component | Supported version | Notes |
|---|---|---|
| `@sibylline-labs/pragma` | `2.0.0-alpha12` (`@next`) | Install via `bun add -d @sibylline-labs/pragma@next`; npm `latest` stays on `0.8.0` until 2.0 GA |
| `@sibylline-labs/hera` | `>= 0.4.1` (optional) | Runtime companion: `Hera.createWorker` consumes `defineService(...)` structurally; Pragma is Layer 0 and does not depend on Hera |
| `Effect` | `v4` (`^4.0.0` LTS) | Used only by the GitHub Action runner (`scripts/action-run.ts`); `.`, `./contracts`, `./arch`, `./finance` and `./browser` remain Effect-free and zero-I/O |
| `Bun` | `>= 1.2` | Required CLI/test runtime (CI tested on `1.4.4`) |
| `TypeScript` | `>= 5.8` (including `6.x`) | Public exports typecheck under `exactOptionalPropertyTypes: true` |
| `Python` | Static `.py` AST scan | No Python runtime or `mypy` required |

## GitHub Action

Add `.github/workflows/pragma.yml` to run the gates on HEAD, run the `G-Posture` check against the PR base, and post a sticky Mermaid architecture diff comment:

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
      - uses: sibylline-labs/pragma@v2.0.0-alpha12
        with:
          base-ref: ${{ github.event.pull_request.base.sha }}
          # observations: pragma.observations.json
```

Pin an explicit `v2.0.0-alpha*` tag while Pragma 2.0 is in prerelease. Inputs: `working-directory`, `base-ref`, `observations`, `pin-cache`, `strict` (default `true`), `run-lint`, `run-check`, `comment`, `dry-run`, `token`. Outputs: `lint-errors`, `boundary-findings`, `comment-body-file`. See [`action.yml`](action.yml).

## Programmatic Use

```ts
import { assembleV1Graph, verifyV1, renderV1Mermaid } from "@sibylline-labs/pragma"; // pure kernel, zero I/O
import { GraphV1Schema } from "@sibylline-labs/pragma/contracts";                    // zod schemas, SRN grammar, slugs
import { loadV1Workspace } from "@sibylline-labs/pragma/io";                          // filesystem and git adapters
import { verifyVirtualRepo, verifyVirtualWorkflows } from "@sibylline-labs/pragma/browser"; // pragma.ts rules and GitHub Actions checks, in memory
import { ArchPropertyPack } from "@sibylline-labs/pragma/arch";                      // standard architecture archetypes (data only)
import { FinancePropertyPack } from "@sibylline-labs/pragma/finance";                // money-door, PCI custody and LiquidAdapter archetypes (data only)
```

`./v1`, `./v1/contracts` and `./v1/io` are aliases of the same three entrypoints.

## Agent Skill (Claude Code / OpenCode / Cursor)

Teach your coding agent to author pragma primitives and resolve gate findings locally:

```bash
npx skills add sibylline-labs/pragma
```

Or copy the bundled skill from an installed package:

```bash
cp -R node_modules/@sibylline-labs/pragma/skills/pragma .claude/skills/pragma
```

The skill lives in [`skills/pragma/SKILL.md`](skills/pragma/SKILL.md) with references under [`skills/pragma/references/`](skills/pragma/references/).

## Documentation

- [Docs Index](docs/README.md)
- [Authoring Reference](docs/PRAGMAS.md)
- [Directory Rules](docs/PRAGMA-TS.md)
- [Gates, Posture & Pins](docs/BOUNDARIES.md)
- [Architecture & Graph Schema](docs/ARCHITECTURE.md)
- [Error Reference](docs/ERRORS.md)
- [Schema Edge Cases](docs/v1-torture-tests.md)
- [Repository Layout](docs/dev/LAYOUT.md)

## License

MIT — see [LICENSE](LICENSE).
