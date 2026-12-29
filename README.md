# Pragma (`@sibylline-labs/pragma`)

**Typed state-machine architecture graphs and six static enforcement gates for TypeScript and Python monorepos.**

Zero accounts. Zero network calls. No `tsc`, `mypy` or user-code execution. MIT licensed.

## Why Pragma?

Architecture diagrams rot the week after they are drawn, and trust boundaries erode one raw `fetch`, one unverified payload or one dropped guard at a time.

Pragma reads the boundaries your code already declares — typed objects and their states, wire envelopes, config keys, inbound doors, outbound clients and verifier transitions — with bounded pure-AST scanning. It assembles a deterministic `1.0.0-alpha1` graph (`srn:` nodes joined by `calls` and `reads` edges), runs six gates over it (`G-Boundary`, `G-Mint`, `G-Trust`, `G-Contract`, `G-Posture`, `G-Coherence`), and posts a Mermaid architecture diff on pull requests.

## Try It

```bash
bunx @sibylline-labs/pragma-lab
```

The [Compromise Lab](packages/lab/README.md) models nine bugs from security disclosures that six teams published in late 2026. It runs each one through Pragma's checks before and after the fix, and says plainly where static analysis stops helping. It needs no account and makes no network calls.

## Install

Requires [Bun](https://bun.sh/) (`>= 1.2`).

```bash
bun add -d @sibylline-labs/pragma
```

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
pragma lint .                                    # G-Boundary, G-Mint, G-Trust, G-Contract, G-Coherence
pragma lint . --json --strict                    # JSON output; fail closed on degraded cross-repo pins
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
      - uses: sibylline-labs/pragma@v1
        with:
          base-ref: ${{ github.event.pull_request.base.sha }}
```

Inputs: `working-directory`, `base-ref`, `observations`, `pin-cache`, `strict` (default `true`), `run-lint`, `run-check`, `comment`, `dry-run`, `token`. Outputs: `lint-errors`, `boundary-findings`, `comment-body-file`. See [`action.yml`](action.yml).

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
