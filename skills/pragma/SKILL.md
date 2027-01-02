---
name: pragma
kind: workflow
description: >-
  Use when authoring, modifying, or verifying Pragma 2.0 (`@sibylline-labs/pragma`)
  typed state-machine primitives (`defineObject`/`@pragma:obj`,
  `defineEnvelope`/`@pragma:wire`, `@pragma:key`, `defineDoor`, `defineClient`,
  `verifier`/`defineTransition`, Python `@door`/`@client`/`@verifier`),
  directory-level `pragma.ts` files (`defineEstate`, `defineService`,
  `defineArchetype`, `defineZone`, packs from `@sibylline-labs/pragma/arch` and
  `/finance`, `// @pragma-allow`), the agent verbs `pragma inspect|add|scaffold`, the browser entry
  `@sibylline-labs/pragma/browser`, resolving the six enforcement gates
  (`G-Boundary`, `G-Mint`, `G-Trust`, `G-Contract`, `G-Posture`, `G-Coherence`),
  checking cross-repo pins (`--strict`), or rendering architecture graphs and
  diffs with `pragma`.
---

# Pragma 2.0 (`@sibylline-labs/pragma`, `graph-schema 1.0.0-alpha1`)

`@sibylline-labs/pragma` (install prereleases via `bun add -d @sibylline-labs/pragma@next`) layers cascading directory-level `pragma.ts` rules over a `1.0.0-alpha1` typed state-machine architecture graph derived directly from TypeScript and Python source code using bounded pure-AST scanning (zero `tsc`, zero `mypy`, zero user-code evaluation, zero accounts or network calls).

## Flat 8-Scheme SRN Grammar

Every identifier is flat (no nested generic brackets, no environment segments):

| Scheme | Format | Role |
|---|---|---|
| `svc` | `srn:svc:<service>` | Deployable process or Worker |
| `door` | `srn:door:<service>/<door>` | Inbound boundary (`public`, `webhook`, `binding`, `queue`, `cron`) |
| `res` | `srn:res:<provider>/<type>[/<id>]` | Infra/external resource (queue, cron, alarm, verifier, `public-web`) |
| `obj` | `srn:obj:<owner>/<name>[#<state>][@<ver>]` | Typed payload, lifecycle object, or principal state |
| `wire` | `srn:wire:<owner>/<name>[@<ver>]` | Wire envelope (`defineEnvelope` / `@pragma:wire`, optional `refusals[]`) |
| `secret` | `srn:secret:<owner>/<name>` | Cryptographic root of trust / credential |
| `flag` | `srn:flag:<owner>/<name>` | Runtime feature gate / rollout dial |
| `config` | `srn:config:<owner>/<name>` | Plain / Terraform runtime configuration |

Two forward edge types only: `calls` (`{ via, in[], out[], envelope?, guards[], open?, pin?, trust_anchors }`) and `reads` (`place -> secret | flag | config`).

## Four Authoring Primitives

| Primitive | What it declares | Key rules |
|---|---|---|
| `defineObject` / `define_object` / `@pragma:obj` + `defineEnvelope` / `define_envelope` / `@pragma:wire` | Anchors object states (`entry` vs `minted`, `owner`, `independent`, `terminal`, `order`, `alias`, `derived_from`) and wire envelopes (`refusals[]`) once at type definitions (`NewType`, `BaseModel`, `Generic[T]` in Python) | Use `srn:wire:` (`@pragma:wire`) for envelopes; never nest generics inside SRNs |
| `@pragma:key` | Env custody `reads` edges on TS `*Env` types and Python `BaseSettings` `Field(alias=...)` fields | `reads` edges determine estate-held vs external custody automatically |
| `defineDoor` / `@door` (`doorRouter`, `queueDoor`, `define_door`, `queue_door`) | Every inbound boundary (`public`, `webhook`, `binding`, `queue`, `cron`; `via`: `https`, `binding`, `queue:pull`, `ws`, `cron`) | Omit `exposure` when `cloudflare.config.ts` / `wrangler.*` derives it; Python unwraps FastAPI `Annotated[T, Depends(...)]` and enforces explicit `->` returns |
| `defineClient` / `@client` (`bffClient`, `rpcBoundary`, `queueClient`, `define_client`, `queue_client`) | Every outbound `calls` boundary (sync RPC/HTTP and async queue sends) | Omit `via` when infra config derives `binding`/`queue:push`; uniform return types derive `envelope`; modular clients sharing `(from, to)` merge onto one edge |

Use `verifier` / `defineTransition` (or `defineDoor.mints`) with boolean `allOf` / `anyOf` trust anchor formulas to mint `minted` states. Every external `srn:res:...` anchor must declare a non-empty `probe` string.

## Six Static Enforcement Gates

| Gate | Enforces | Blocking slugs |
|---|---|---|
| `G-Boundary` | No raw `.fetch`/`.send` bypasses; explicit `@pragma:obj`/`@pragma:wire` boundary types; infra alignment; no account-subdomain / Version URL backdoor | `boundary-raw-transport`, `boundary-type-missing`, `obj-type-unresolvable`, `via-config-mismatch`, `ingress-backdoor-url` |
| `G-Mint` | Only owning service mints `minted` states; non-null anchor; external `srn:res:` anchors declare `probe` | `mint-owner-violation`, `mint-unanchored`, `anchor-unprobed`, `anchor-probe-invalid` |
| `G-Trust` | No unanchored external path to non-open target/`public-web`; no `observed: false` anchor (a warning on a client or door anchor, as is a stale one); no self-forgeable `anyOf` on `independent` states | `trust-unanchored-path`, `trust-anchor-unobserved`, `trust-anchor-stale`, `trust-self-forgeable` |
| `G-Contract` | Callee-asserted `in`/`out`/`@ver`/`envelope` match (sync & queue) + cross-repo pin verification | `contract-target-missing`, `contract-in-mismatch`, `contract-out-mismatch`, `contract-version-mismatch`, `contract-envelope-mismatch`, `contract-pin-unmeasured` (`--strict`) |
| `G-Posture` | Base -> head regression guard: no lost anchors, no same- or cross-object `minted -> entry` or partial-order state widening, no removed guards, no new unanchored paths, no unjustified `open` declarations | `posture-trust-lost`, `posture-state-widened`, `posture-guard-removed`, `posture-new-unanchored-path`, `posture-open-unjustified` (`posture-exposure-widened` is advisory warn) |
| `G-Coherence` | No orphaned non-terminal minted states; all `derived_from` params read via `@pragma:key`; env-monotonicity on anchors | `obj-state-orphaned`, `derived-param-missing`, `env-anchor-mismatch` |

## Directory Rules (`pragma.ts`)

A `pragma.ts` declares a service (`defineService`), the archetype it must obey (`defineArchetype`) or limits on a subtree (`defineZone`). Rules cascade from the root to the service to every enclosing zone.

- Write literals and declared symbols only. A spread, variable or unknown field fails as `pragma-ts-unreadable`.
- Fix a finding by moving the code to the service that may do it. Use `// @pragma-allow <slug>: <reason>` (`# @pragma-allow …` in `.py` files) on the line or in a contiguous stack of `@pragma-allow` lines immediately above it (no blank line or non-allow gap) only for a real exception, and only where the archetype allows overrides; for duplicate slugs, the nearest matching comment wins and any higher duplicate warns as `pragma-allow-unused`.
- `ArchPropertyPack` (`@sibylline-labs/pragma/arch`) and `FinancePropertyPack` (`/finance`) are listed in `defineEstate({ packs })`; those two ship with the package, and the linter loads no other pack from `node_modules` ([`references/pragma-ts.md`](references/pragma-ts.md)). `verifyVirtualRepo` (`@sibylline-labs/pragma/browser`) runs the same check on a `path -> source` map with no Node API.
- Never add a `pragma.yaml`, `eris.yaml` or `pragma.boundaries.yaml`; they fail as `yaml-manifest-deprecated`.

## Verify Before Opening a PR

Run `pragma` locally (no `tsc` or `mypy` required; `ast-grep` on `PATH` only when an archetype attaches rule files, as `EdgeGateway`, `OrgPlane` and `DomainWorker` do; `pragma-v1` and `pragma v1 <cmd>` are aliases):

```bash
pragma lint .                                # text findings (add --json, --strict for CI pins)
pragma lint . --observations pragma.observations.json # feed runtime anchor probes into static gates
pragma check --base origin/main              # G-Posture against a base ref (or <base.json> <dir>)
pragma graph . --format json                 # or --format mermaid | --format html --out architecture.html
pragma diff --base origin/main --format md   # or --format text | json | mermaid | html
pragma inspect <service|door|object>         # <= 10 lines; use it in place of rg/Read loops
pragma add door|client <service> --key <k> ...   # verified before kept; a refusal rolls back and prints a 1-line redirect
pragma scaffold service <name> --archetype DomainWorker|IngestWorker
```

Prefer `add` and `scaffold` over hand-editing when changing a service's doors or clients: they refuse bad placement before it reaches disk. Hand-editing `pragma.ts` stays valid.

In GitHub Actions use `sibylline-labs/pragma@v2.0.0-alpha12` (pin an explicit `v2.0.0-alpha*` tag during prerelease) with `base-ref` and `fetch-depth: 0` on checkout.

## Reference Index

| Need | File |
|---|---|
| Primitives (`srn:wire:`, anchors, probes), Python equivalents, service mapping | [`references/authoring.md`](references/authoring.md) |
| `pragma.ts` descriptors, cascade, overrides, obligations, browser entry, moving from YAML | [`references/pragma-ts.md`](references/pragma-ts.md) |
| Six gates, CLI, `G-Posture`, observations, cross-repo pins (`--strict`), Action | [`references/boundaries.md`](references/boundaries.md) |
| Every finding and runtime slug, its gate, tier, and fix | [`references/findings.md`](references/findings.md) |
