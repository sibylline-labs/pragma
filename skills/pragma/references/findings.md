# Pragma Findings & Error Catalog

Every finding and runtime slug emitted by `@sibylline-labs/pragma` (`pragma lint`, `pragma check`, `pragma diff`, `pragma graph`).

**Exit behavior:**
- `pragma lint`: exits `1` on any `error`-tier finding; `0` when only `warn` findings are present.
- `pragma check`: exits `1` on any `error`-tier base-to-head finding.
- `pragma diff` / `pragma graph`: exit `0` once rendered.
- Any command exits `2` on a usage or runtime error (including the runtime slugs below).

## Gate Findings

| Slug | Gate | Tier | Cause & Fix |
|---|---|---|---|
| `boundary-raw-transport` | G-Boundary | error | Raw TS `.fetch`/`.send`/`.sendBatch` or Python `httpx`/`requests`/`aiohttp`/`urllib`/`urllib3`/`http.client`/queue call outside a governed client. Wrap inside `defineClient`/`queueClient` or `@client`/`define_client`/`@queue_client`. |
| `boundary-type-missing` | G-Boundary | error | Missing or untyped (`any`, `unknown`, `Any`, `Response`, `JSONResponse`, `dict`, scalar, `*args`/`**kwargs`, unparameterized generic wire, inline literal) boundary annotation. Annotate with a registered `@pragma:obj` / `@pragma:wire` type. |
| `obj-type-unresolvable` | G-Boundary | error | Type cannot resolve to `@pragma:obj` / `@pragma:wire` within bounded AST depth. Add `@pragma:obj` / `@pragma:wire` and break cyclic barrels. |
| `via-config-mismatch` | G-Boundary | error / warn | Exposure or transport `via` contradicts (error) or redundantly restates (warn) `cloudflare.config.ts` / `wrangler.*`. Align or omit redundant field. |
| `mint-owner-violation` | G-Mint | error | Service mints or directly constructs/deserializes/casts/subclasses a `minted` state owned by another service. Move to the owning service or obtain via a governed client. |
| `mint-unanchored` | G-Mint | error | Transition mints a state with `anchor: null`. Declare a cryptographic secret or probed external resource anchor. |
| `anchor-unprobed` | G-Mint | error | External `srn:res:...` trust anchor lacks a `probe` contract string. Add a non-empty `probe` string. |
| `anchor-probe-invalid` | G-Mint | error | External `srn:res:...` anchor probe matches no allowed prefix. Use `deploy:<substrate>/<resource>`, `infra:<check>`, `https://<url>` or `eth_call:<chain>:<addr>:<calldata>[:<expectedPrefix>]`. |
| `trust-unanchored-path` | G-Trust | error | External door reaches a non-open internal target or `srn:res:public-web/...` with empty `trust_anchors`. Require an anchored minted state or declare `open: { because }`. |
| `trust-anchor-unobserved` | G-Trust | error | External `srn:res:...` anchor has `observed: false`. Run and verify its probe before trusting the transition. |
| `trust-self-forgeable` | G-Trust | error | `independent: true` state has an anchor formula satisfiable solely by estate-held secrets (e.g. mixed `anyOf`). Require an external anchor via `allOf`. |
| `contract-target-missing` | G-Contract | error | `defineClient` targets an undeclared `srn:door:...` with no cross-repo `pin`. Declare the door via `defineDoor` or fix the SRN. |
| `contract-in-mismatch` | G-Contract | error | Caller/producer sends an input object state not accepted by the target door. Align `in` with door `accepts`. |
| `contract-out-mismatch` | G-Contract | error | Caller expects a return object state absent from door `returns`. Align client return types with door `returns`. |
| `contract-version-mismatch` | G-Contract | error | Caller and door share a base `srn:obj:` or `srn:wire:` SRN with mismatched `@<ver>`. Align `@<major>` on both sides. |
| `contract-envelope-mismatch` | G-Contract | error | Caller and door (or modular clients sharing an edge) disagree on `srn:wire:...` envelope. Standardize one `@pragma:wire` envelope. |
| `contract-pin-unmeasured` | G-Contract | warn / error (`--strict`) | Degraded cross-repo `@<sha>` pin lacks an object-scoped `unchanged-at-pin` cache proof. Refresh pin cache or rerun without `--strict` locally. |
| `posture-trust-lost` | G-Posture | error | Base -> head edge or transition lost a mandatory trust anchor or became self-forgeable. Restore mandatory trust anchors. |
| `posture-state-widened` | G-Posture | error | Base -> head door or edge widened accepted state (same- or cross-object `minted -> entry`, dropped `minted` state, or weaker state in `order`). Restore stricter required state. |
| `posture-guard-removed` | G-Posture | error | Base -> head door or edge removed a declared guard. Restore the removed guard. |
| `posture-new-unanchored-path` | G-Posture | error | Base -> head introduced a new unanchored path from an external door to a non-open internal target. Require an anchored minted state. |
| `posture-open-unjustified` | G-Posture | error | Door or client declares `open` without a non-empty static string literal `open.because`. Provide a static `open: { because: "..." }` justification or remove `open`. |
| `posture-exposure-widened` | G-Posture | warn | Advisory: door widened exposure, changed to `open`, or added a new external door. Confirm exposure is intentional. |
| `obj-state-orphaned` | G-Coherence | error | Non-terminal `minted` state has zero downstream consumers. Consume at a boundary or mark `terminal: true`. |
| `derived-param-missing` | G-Coherence | error | Service participating in a `derived_from` object lacks a `reads` edge for a governed parameter SRN. Declare `@pragma:key` on its `Env`. |
| `env-anchor-mismatch` | G-Coherence | error | Transition or edge mixes anchor environments or carries a non-matching env anchor (e.g. `dev` into `prod`). Bind matching env anchors only. |

## Runtime Errors

| Slug | Cause & Fix |
|---|---|
| `wrangler-invalid` | A `wrangler.{json,jsonc,toml}` failed to parse, or a `cloudflare.config.ts` field the facts need could not be read statically (the message names field and mode). Write that value as a static literal. |
| `verbose-fetch-set` | `BUN_CONFIG_VERBOSE_FETCH` is set, which makes Bun print HTTP headers (including bearer tokens). Unset it before running `pragma`. |
