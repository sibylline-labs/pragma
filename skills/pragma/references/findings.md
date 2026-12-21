# Pragma Findings & Error Catalog

Every diagnostic slug emitted by `@sibylline-labs/pragma` (`pragma lint`, `pragma check`, `pragma diff`, `pragma graph`, `pragma push`).

**Exit behavior:**
- `pragma lint`: exits `1` on any `error`; exits `0` when only `warning` findings are present.
- `pragma check`: exits `1` on any boundary finding or policy error.
- `pragma diff` / `pragma graph` / `pragma push`: exits `1` on CLI/runtime/target-gate errors.

---

## Call / Seam Pragmas (`@pragma:calls`)

| Slug | Severity | Cause & Fix |
|---|---|---|
| `seam-marker-unlifted` | error | Marker outside a Python function docstring or TS `/** */` JSDoc block above a declaration. Move into a liftable site or remove stray marker text. |
| `seam-line-comment` | error | Marker inside a `//` line comment. Convert to a `/** ... */` JSDoc block directly above the declaration. |
| `seam-duplicate-marker` | error | Multiple call/seam markers in one comment block. Keep one `@pragma:calls` per block. |
| `seam-duplicate-key` | error | Duplicate top-level YAML key in the block. Remove the duplicate key. |
| `seam-srn-invalid` | error | `calls`, `gated_by`, `contract`, or `carries` object does not match SRN grammar. Fix the SRN prefix/segments. |
| `seam-block-malformed` | error | Invalid YAML, missing `calls:`, unknown key, empty `carries: []` or `events: []`, invalid message kind, or wrong value type. Allowed keys: `calls`, `via`, `gated_by`, `contract`, `carries`, `events`. |
| `seam-declared-twice` | error | Same `calls` edge exists in both `@pragma:calls` and `pragma.yaml` `seams.calls`. Keep the code pragma and delete the manifest entry. |

## Config Key Pragmas (`@pragma:key`)

| Slug | Severity | Cause & Fix |
|---|---|---|
| `key-marker-unlifted` | error | Marker outside a `#` comment run directly above Python `Field(alias=...)` / `Field(validation_alias=...)` or TS `/** */` JSDoc above a `type`/`interface` property. |
| `key-line-comment` | error | Key pragma in a TS `//` line comment. Convert to a `/** ... */` JSDoc block above the property signature. |
| `key-duplicate-marker` | error | Multiple key markers in one comment block. Keep one `@pragma:key` per block. |
| `key-duplicate-key` | error | Duplicate top-level YAML key in the block. Remove the duplicate key. |
| `key-block-malformed` | error | Invalid YAML, missing `type:` or `owner:`, unknown key (e.g. `description`), or wrong value type. |
| `key-srn-invalid` | error | `srn:` or `consumed_by:` entry is not a valid SRN. |
| `key-enum-invalid` | error | Invalid `type` (`secret \| plain \| tf`), `category`, `trust_boundary`, or `created_at` (`YYYY-MM-DD`). |
| `key-alias-computed` | error | Python `alias=` / `validation_alias=` is computed (e.g. f-string/variable), or TS property name is computed. Use a plain string literal or identifier. |
| `key-declared-twice` | error | Two `@pragma:key` sites under the same owning service declare the same key name. Consolidate to one declaration site. |
| `key-unattributed` | error | Key pragma file is not covered by any manifest's `discover.paths`. Add the directory to the owning service's `pragma.yaml` `discover.paths`. |
| `key-consumed-by-on-plain` | warning | `consumed_by:` set on a `plain` or `tf` key; consumers are derived automatically. Remove `consumed_by:` (or change `type: secret` if it is a secret). |
| `key-ungoverned` | error | Key pragma exists without a manifest entry when strict manifest governance is enforced. Register the key in the owning manifest or remove strict mode. |
| `key-governed-elsewhere` | error | Key declared in a leaf service's code is still listed in the root manifest's `keys:`. Remove the stale key from the root manifest. |
| `key-site-drift` | error | Code `@pragma:key` disagrees with the owning manifest's `keys:` entry on `type` or `srn`. Align or delete the redundant manifest field. |
| `key-grant-unread` | error | `secret` key's `consumed_by:` names a leaf service that neither owns nor reads the declaring file via `discover.reads`. Add the file tree to the consumer's `discover.reads` or remove the grant. |
| `key-undeclared` | error | TS `*Env` uppercase scalar property or Python `BaseSettings` `Field(alias=...)` lacks `@pragma:key`, manifest `keys:`, or `ungoverned:` exemption. Annotate or exempt it. |

## Consumption Pragmas (`@pragma:uses`)

| Slug | Severity | Cause & Fix |
|---|---|---|
| `uses-marker-unlifted` | error | Marker outside a Python function docstring or TS `/** */` JSDoc block above a declaration. |
| `uses-line-comment` | error | Marker inside a `//` line comment. Convert to `/** ... */`. |
| `uses-duplicate-marker` | error | Multiple uses markers in one comment block. Keep one `@pragma:uses` per block. |
| `uses-duplicate-key` | error | Duplicate top-level key in the block. |
| `uses-srn-invalid` | error | A `uses:` entry does not match SRN grammar. |
| `uses-block-malformed` | error | Invalid YAML, missing `uses:`, empty `uses: []`, unknown key, or non-string entry. |
| `uses-declared-twice` | error | Same consumption edge declared in both `@pragma:uses` and `pragma.yaml` `seams.consumes`. Keep the code pragma and delete the manifest entry. |

## Emission Pragmas (`@pragma:emits`)

| Slug | Severity | Cause & Fix |
|---|---|---|
| `emits-marker-unlifted` | error | Marker outside a Python function docstring or TS `/** */` JSDoc block above a declaration. |
| `emits-line-comment` | error | Marker inside a `//` line comment. Convert to `/** ... */`. |
| `emits-duplicate-marker` | error | Multiple emits markers in one comment block. |
| `emits-duplicate-key` | error | Duplicate top-level key in the block. |
| `emits-block-malformed` | error | Invalid YAML, missing `emits:`, empty `emits: []`, wrong type, or unknown key such as `via:` (transport is inferred from `queue:`). |
| `emits-event-invalid` | error | CDC entry is not `{domain}.{entity}.{action}` / `srn:contract:<owner>/event/...`, or queue message kind is not `{a}.{b}[.{c}][@<major>]`. |
| `emits-duplicate-event` | error | Same event or message kind appears twice in one `@pragma:emits` block. |
| `emits-owner-unresolved` | error | Bare CDC event name used without a unique manifest declaring `discover.events`. Use `srn:contract:<owner>/event/<name>` or set `discover.events` on one manifest. |
| `emits-queue-invalid` | error | `queue:` is neither a valid queue name nor `srn:resource:cloudflare/queue/<name>`. |
| `emits-unknown-event` | error | CDC `@pragma:emits` names an event absent from the estate's declared event vocabulary. Register or fix the event name. |
| `emits-queue-unbound` | error | `@pragma:emits` sends to a queue that the service's `wrangler` config does not bind as a producer. Add the producer binding or fix the queue name. |
| `emits-queue-declared-twice` | error | Two `@pragma:emits` sites on the same symbol declare conflicting sends to the same queue. Consolidate into one block. |

## Queue Pragmas (`@pragma:queue`)

| Slug | Severity | Cause & Fix |
|---|---|---|
| `queue-marker-unlifted` | error | Marker outside a Python function docstring or TS `/** */` JSDoc block above a declaration. |
| `queue-line-comment` | error | Marker inside a `//` line comment. Convert to `/** ... */`. |
| `queue-duplicate-marker` | error | Multiple queue markers in one comment block. |
| `queue-duplicate-key` | error | Duplicate top-level key in the block. |
| `queue-block-malformed` | error | Invalid YAML, missing `queue:`, invalid `role:` (`consumer \| producer`), empty `messages: []`, or unknown key. |
| `queue-name-invalid` | error | `queue:` or `dead_letter_queue:` is neither a valid queue name nor `srn:resource:cloudflare/queue/<name>`. |
| `queue-producer-undeclared` | error | Service `wrangler` config binds a queue producer without a matching `@pragma:emits` (`queue:`) or `@pragma:queue` (`role: producer`). |
| `queue-consumer-undeclared` | error | Service `wrangler` config binds a queue consumer without a matching `@pragma:queue` handler (`role: consumer`). |
| `queue-dlq-undeclared` | error | Service `wrangler` consumer configures `dead_letter_queue` without an `@pragma:queue` declaring `dead_letter_queue:`. |
| `queue-consumer-unbound` | error | `@pragma:queue` consumer names a queue not bound as a consumer in that service's `wrangler` config. |

## Event Consumer Pragmas (`@pragma:consumes`)

| Slug | Severity | Cause & Fix |
|---|---|---|
| `consumes-marker-unlifted` | error | `@pragma:consumes` is not in a JSDoc block or docstring directly above a declaration. |
| `consumes-line-comment` | error | `@pragma:consumes` written in a `//` line comment. |
| `consumes-duplicate-marker` | error | Two `@pragma:consumes` markers in one comment block. |
| `consumes-duplicate-key` | error | A key repeated in one consumes block. |
| `consumes-block-malformed` | error | Not a mapping of the allowed keys, or not exactly one of `queue:` / `from:`. |
| `consumes-transport-invalid` | error | `queue:`, `from:` or `dead_letter_queue:` is not a valid queue or service. |
| `consumes-kind-invalid` | error | A `consumes:` entry is not a message kind. |

## External Doors (`@pragma:entry`, `defineEntrypoint`) — G-Auth

| Slug | Severity | Cause & Fix |
|---|---|---|
| `entry-marker-unlifted` | error | Marker outside a Python function docstring or TS `/** */` JSDoc block above a declaration. |
| `entry-line-comment` | error | Marker inside a `//` line comment. Convert to `/** ... */`. |
| `entry-duplicate-marker` | error | Multiple entry markers in one comment block. One door per block. |
| `entry-duplicate-key` | error | Duplicate top-level key in the block. |
| `entry-block-malformed` | error | Missing `door:`, unknown key (allowed: `door`, `exposure`, `auth`, `principals`, `impact_floor`, `calls`), malformed `auth` list, or invalid YAML. |
| `entry-vocab-unknown` | error | `exposure`, `auth[].kind`, `principals` or `impact_floor` outside the vocabulary. |
| `entry-srn-invalid` | error | `gate` not an SRN, or `verified_by` / `calls` neither a service name nor an SRN. |
| `entry-auth-missing` | error | Door states no `auth` or no `principals`. Absent is never `none`. |
| `entry-auth-none-unjustified` | error | `kind: none` without a non-empty `because:`, or `principals` without `anonymous`. |
| `entry-delegated-unverified` | error | `delegated` without `verified_by`, delegated to its own host, or to a service with no concrete-auth door in the estate. |
| `entry-exposure-missing` | error | No `exposure` stated and the host has no wrangler config to derive one. |
| `entry-host-unresolved` | error | Door file is under no manifest's `discover.paths`. |
| `entry-door-duplicate` | error | Two declarations of the same `srn:entrypoint:<service>/<door>`. |
| `entry-derived-redundant` | error | `@pragma:entry` restates a descriptor's door, or a door restates its wrangler-derived exposure. Delete the restatement. |
| `entry-undeclared` | error | A Worker reachable from the internet (route, custom domain, `workers_dev: true`, `preview_urls: true`, or neither `workers_dev` nor a route) declares no door. |

## Event Flow Gates (`discover.kinds`, descriptors)

| Slug | Severity | Cause & Fix |
|---|---|---|
| `kind-catalogue-unreadable` | error | A `discover.kinds` catalogue or subjects map cannot be read; its transport's catalogue gate is suppressed. |
| `descriptor-unreadable` | error | A `defineEventProducer` / `defineEventConsumer` / `defineEntrypoint` call is not static literals only. |
| `event-uncatalogued` | error | A sent or consumed kind is not in its transport's catalogue. |
| `emits-derived-redundant` | error | A pragma restates a producer descriptor. |
| `consumes-derived-redundant` | error | A pragma restates a consumer descriptor. |
| `queue-messages-missing` | error | A `@pragma:queue` handler on a catalogued queue has no `messages:`. |
| `event-unemitted` | warning | A catalogued event nothing emits. |
| `event-archive-only` | warning | A catalogued event only ever archived. |

## Object-Act Pragmas (`@pragma:acts`)

| Slug | Severity | Cause & Fix |
|---|---|---|
| `acts-marker-unlifted` | error | Marker outside a Python function docstring or TS `/** */` JSDoc block above a declaration. |
| `acts-line-comment` | error | Marker inside a `//` line comment. Convert to `/** ... */`. |
| `acts-duplicate-marker` | error | Multiple acts markers in one comment block. |
| `acts-duplicate-key` | error | Duplicate top-level key in the block. |
| `acts-block-malformed` | error | Invalid YAML, missing `object:`, derived key authored (`act`, `to`, `from`, `admits`, `enforces`, `raises`, `invariant`), `because:` without `fail: open`, or wrong type. |
| `acts-srn-invalid` | error | `object:` or `implements:` does not match object/invariant SRN grammar or belongs to a different owner/object. |
| `acts-owner-unresolved` | error | Bare `object:` name has zero `discover.objects` declarations or multiple owners. Declare `discover.objects` or pass `srn:contract:<owner>/object/<name>`. |
| `acts-object-unresolved` | error | Bare `object:` name does not match any `discover.objects` entry. Fix the name or declare the anchor. |
| `acts-fail-open-unreasoned` | error | `fail: open` authored without a non-empty `because:` string. Add `because: <reason>`. |
| `acts-restates-derived` | error | `fail: closed` authored in `@pragma:acts`, restating the default fail floor. Delete the redundant `fail: closed` (or the block if nothing else remains). |

## Boundary Policy Rules (`pragma check`)

| Slug | Severity | Cause & Fix |
|---|---|---|
| `edge-key` | boundary | Edge/shared service listed in `edgeKeys` holds or consumes an unallowlisted key, or consumes another service's key. |
| `vendor-edge` | boundary | Service reaches an external vendor resource not listed in `services.<svc>.vendors`. |
| `unknown-service` | boundary | Code graph service has no row in `services` (and is not `rootService`). Add its policy row. |
| `stale-allow` | boundary | Policy row (not `planned`), `vendors` entry, or `edgeKeys` entry no longer exists in the live code graph. Delete the stale entry. |
| `planned-present` | boundary | Service marked `planned` now exists in the code graph. Remove `planned` from its policy row. |
| `isolated-call` | boundary | Service reaches a target in its `isolatedFrom` array via `calls` or `consumes` (including owned keys). Decouple via queue or event. |
| `delta-unapplied` | boundary | Changed `target.delta.json` failed parsing, baseline SHA verification, or delta application. |
| `delta-unchecked` | boundary | Explicit `--base` or `BASE_SHA` ref could not be resolved by `git` (or its graph could not be assembled). Fetch full git history or pass a valid ref. |
| `auth-weakened` | boundary | G-Posture: between base and head a door lost its auth or now admits `none`. |
| `principal-widened` | boundary | G-Posture: between base and head a door admits a principal it did not. |
| `delegated-dangling` | boundary | G-Posture: a `delegated` door's verifier stopped providing a concrete-auth door. |
| `exposure-widened` | notice | G-Posture: a new public/webhook door, or a binding door made reachable. Reported by `pragma diff` and the PR comment; never fails `pragma check` (its proof is a first contact after deploy). |
| `event-edge` | boundary | A service emits or consumes an event its row's `events.emits` / `events.consumes` does not list. |
| `forbidden-import` | boundary | Relative JS/TS import in `forbiddenImports[].sourceDir` resolves into a `forbiddenTargets` regex match. |
| `policy-invalid` | cli | Boundary policy failed schema validation or contained non-static TypeScript expressions. |
| `policy-not-found` | cli | No policy file found at `--policy` or `pragma.boundaries.{yaml,yml,json,ts}`. |

## Target Graph Deltas & Diff Gate (`pragma diff` / `pragma check`)

| Slug | Severity | Cause & Fix |
|---|---|---|
| `graph-target-invalid` | cli | Target delta or graph failed schema validation, mutated an immutable field (`id`, `kind`, `type`, `from`, `to`), unset a defaulted field, retired via `status`, or overlapped `change`/`remove`. |
| `graph-target-conflict` | cli | Delta `add` collides with an existing baseline ID or duplicate add ID. |
| `graph-target-unknown-id` | cli | Delta `change` or `remove` references an ID absent from the baseline. |
| `graph-target-orphan-edge` | cli | Node removed without also listing incident baseline edges in `edges.remove`. |
| `graph-target-dangling-endpoint` | cli | Applied graph contains an edge whose `from` or `to` node ID does not exist. |
| `graph-target-baseline-drift` | cli | `baseline.file` SHA-256 digest does not match `baseline.sha256`. Regenerate the delta against the current baseline. |
| `graph-gate-render-conflict` | cli | Multiple rendered graph inputs disagree on the normalized fields of the same node or edge ID. |

## Runtime, Manifest & Transport Errors

| Slug | Severity | Cause & Fix |
|---|---|---|
| `manifest-invalid` | cli | `pragma.yaml` or `eris.yaml` failed YAML parsing or schema validation. |
| `manifest-ambiguous` | cli | Directory contains both `pragma.yaml` and `eris.yaml`. Keep one manifest per directory. |
| `manifest-not-found` | cli | No `pragma.yaml` or `eris.yaml` found under `--cwd`. Add at least a root `pragma.yaml`. |
| `wrangler-invalid` | cli | A `wrangler.{json,jsonc,toml}` failed to parse, a `cloudflare.config.ts` field the facts need is not static (the message names field and mode: make it a literal or pass `--wrangler-json`), or a `--wrangler-json` file names an unknown service. |
| `scanner-missing` | cli | `ast-grep` binary not on `PATH`. Install `ast-grep` and ensure it is executable on `PATH`. |
| `scanner-failed` | cli | `ast-grep` exited non-zero, timed out, or emitted invalid JSON stream output. |
| `push-url-missing` | cli | `pragma push` invoked without `--url`, `PRAGMA_URL`, or manifest `registry.url`. |
| `push-failed` | cli | `pragma push` received a non-2xx HTTP status or network error from the registry URL. |
| `verbose-fetch-set` | cli | `BUN_CONFIG_VERBOSE_FETCH` is set, which can leak Authorization headers. Unset it before running `pragma`. |
| `cli-usage` | cli | Unknown command, invalid flag, or wrong positional arguments. Run `pragma --help`. |

---

## Pragma 1.0.0-alpha1 Gates (`pragma-v1` / `pragma v1`)

| Slug | Gate | Tier | Cause & Fix |
|---|---|---|---|
| `boundary-raw-transport` | G-Boundary | error | Raw TS `.fetch`/`.send`/`.sendBatch` or Python `httpx`/`requests`/`aiohttp`/`urllib`/`urllib3`/`http.client`/queue call outside a governed client. Wrap inside `defineClient`/`queueClient` or `@client`/`define_client`/`@queue_client`. |
| `boundary-type-missing` | G-Boundary | error | Missing or untyped (`any`, `unknown`, `Any`, `Response`, `JSONResponse`, `dict`, scalar, `*args`/`**kwargs`, unparameterized generic wire, inline literal) boundary annotation. Annotate with a registered `@pragma:obj` / `@pragma:wire` type. |
| `obj-type-unresolvable` | G-Boundary | error | Type cannot resolve to `@pragma:obj` / `@pragma:wire` within bounded AST depth. Add `@pragma:obj` / `@pragma:wire` and break cyclic barrels. |
| `via-config-mismatch` | G-Boundary | error / warn | Exposure or transport `via` contradicts (error) or redundantly restates (warn) `cloudflare.config.ts` / `wrangler.*`. Align or omit redundant field. |
| `mint-owner-violation` | G-Mint | error | Service mints or directly constructs/deserializes/casts/subclasses a `minted` state owned by another service. Move to the owning service or obtain via a governed client. |
| `mint-unanchored` | G-Mint | error | Transition mints a state with `anchor: null`. Declare a cryptographic secret or probed external resource anchor. |
| `anchor-unprobed` | G-Mint | error | External `srn:res:...` trust anchor lacks a `probe` contract string. Add a non-empty `probe` string. |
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
