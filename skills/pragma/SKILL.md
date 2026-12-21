---
name: pragma
description: >-
  Use when authoring, modifying, or verifying `@sibylline-labs/pragma`
  `1.0.0-alpha1` typed state-machine primitives (`defineObject`/`@pragma:obj`,
  `defineEnvelope`/`@pragma:wire`, `@pragma:key`, `defineDoor`, `defineClient`,
  `verifier`/`defineTransition`) or `0.8.0` inline pragmas, resolving the six
  enforcement gates (`G-Boundary`, `G-Mint`, `G-Trust`, `G-Contract`,
  `G-Posture`, `G-Coherence`), checking cross-repo pins (`--strict`), or
  rendering architecture graphs and diffs with `pragma-v1` / `pragma`.
---

# Pragma (`1.0.0-alpha1`)

`@sibylline-labs/pragma` derives a typed state-machine architecture graph directly from TypeScript and Python source code using bounded pure-AST scanning (zero `tsc`, zero `mypy`, zero user-code evaluation, zero accounts or network calls).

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
| `G-Boundary` | No raw `.fetch`/`.send` bypasses; explicit `@pragma:obj`/`@pragma:wire` boundary types; infra alignment | `boundary-raw-transport`, `boundary-type-missing`, `obj-type-unresolvable`, `via-config-mismatch` |
| `G-Mint` | Only owning service mints `minted` states; non-null anchor; external `srn:res:` anchors declare `probe` | `mint-owner-violation`, `mint-unanchored`, `anchor-unprobed` |
| `G-Trust` | No unanchored external path to non-open target/`public-web`; no `observed: false` anchor; no self-forgeable `anyOf` on `independent` states | `trust-unanchored-path`, `trust-anchor-unobserved`, `trust-self-forgeable` |
| `G-Contract` | Callee-asserted `in`/`out`/`@ver`/`envelope` match (sync & queue) + cross-repo pin verification | `contract-target-missing`, `contract-in-mismatch`, `contract-out-mismatch`, `contract-version-mismatch`, `contract-envelope-mismatch`, `contract-pin-unmeasured` (`--strict`) |
| `G-Posture` | Base -> head regression guard: no lost anchors, no same- or cross-object `minted -> entry` or partial-order state widening, no removed guards, no new unanchored paths, no unjustified `open` declarations | `posture-trust-lost`, `posture-state-widened`, `posture-guard-removed`, `posture-new-unanchored-path`, `posture-open-unjustified` (`posture-exposure-widened` is advisory warn) |
| `G-Coherence` | No orphaned non-terminal minted states; all `derived_from` params read via `@pragma:key`; env-monotonicity on anchors | `obj-state-orphaned`, `derived-param-missing`, `env-anchor-mismatch` |

## Verify Before Opening a PR

Run `pragma-v1` (or `pragma v1`) locally with zero `tsc` or `ast-grep` required:

```bash
pragma-v1 lint .                              # text findings (add --json / --format json, --strict for CI pins)
pragma-v1 check --base origin/main --cwd .    # G-Posture diff against base ref (or <base.json> <dir>)
pragma-v1 graph . --format json               # or --format mermaid | --format html --out architecture.html
pragma-v1 diff --base origin/main --cwd . --format md   # or --format text | json | mermaid | html
```

In GitHub Actions, set `schema-version: 1.0.0-alpha1` on `sibylline-labs/pragma@v1`. Existing `0.8.0` CLI commands (`pragma lint`, `pragma graph`, `pragma check`, `pragma diff`, `pragma push`) remain available until the `1.0.0` cutover.

## Reference Index

| Need | File |
|---|---|
| `1.0.0-alpha1` primitives (`srn:wire:`, anchors, probes) & `0.8.0` inline pragma grammar | [`references/authoring.md`](references/authoring.md) |
| Six gates, `G-Posture`, cross-repo pins (`--strict`), Action & `0.8.0` boundary policy reference | [`references/boundaries.md`](references/boundaries.md) |
| Complete `1.0.0-alpha1` and `0.8.0` error/finding slug catalog, tiers, and exact fixes | [`references/findings.md`](references/findings.md) |
