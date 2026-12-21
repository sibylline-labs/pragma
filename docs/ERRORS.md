# Error Reference

Every diagnostic and refusal emitted by `@sibylline-labs/pragma` carries a stable slug listed below.

## Seam / Call Pragmas (`@pragma:calls`, `@pragma:seam`, `eris:seam`)

### seam-marker-unlifted
A call/seam pragma marker was found in source, but not in a liftable position (a Python function docstring or a TypeScript `/** */` JSDoc block immediately preceding a declaration).

### seam-line-comment
A call/seam pragma was authored in a `//` line comment. Move it into a `/** */` JSDoc block immediately above the function or method.

### seam-duplicate-marker
More than one call/seam pragma marker appears inside the same docstring or JSDoc block. Keep one call/seam pragma per block.

### seam-duplicate-key
A YAML key appears more than once at the top level of a call/seam pragma block. Remove the duplicate key.

### seam-srn-invalid
A `calls`, `gated_by`, `contract`, or `carries` value in a call/seam pragma does not match the SRN grammar.

### seam-block-malformed
A call/seam pragma block failed YAML parsing, was missing required `calls:`, contained an unknown key, or had a value with the wrong type.

### seam-declared-twice
The same service call edge is declared both in a code pragma and in the service manifest's `seams.calls`. Keep the declaration at the code site.

## Config Key Pragmas (`@pragma:key`, `eris:key`)

### key-marker-unlifted
A key pragma marker was found outside a liftable position (a `#` comment run directly above a Python settings field with `Field(alias=...)` / `Field(validation_alias=...)`, or a `/** */` JSDoc block directly above a TypeScript type/interface member).

### key-line-comment
A key pragma was authored in a `//` line comment in TypeScript. Use a `/** */` JSDoc block directly above the property signature.

### key-duplicate-marker
More than one key pragma marker appears in the same comment block.

### key-duplicate-key
A YAML key appears more than once at the top level of a key pragma block.

### key-block-malformed
A key pragma block failed YAML parsing, omitted required `type:` or `owner:`, used an unknown key, or contained a value with the wrong type.

### key-srn-invalid
An `srn:` or `consumed_by:` value in a key pragma does not match the SRN grammar.

### key-enum-invalid
A `type`, `category`, `trust_boundary`, or `created_at` value is outside the closed schema vocabulary or date format (`YYYY-MM-DD`).

### key-alias-computed
A Python settings field uses a computed expression or f-string for `alias=` / `validation_alias=`. Use a plain quoted string literal so static scanning can attribute the key.

### key-declared-twice
Two pragma declaration sites under the same owning service declare the same environment key. Consolidate to a single declaration site.

### key-unattributed
A key pragma sits in a file not covered by any manifest's `discover.paths`. Add the directory to the owning service manifest.

### key-consumed-by-on-plain
A `plain` or `tf` key sets `consumed_by:`. Plain keys derive consumers automatically from inheritance and read scopes; `consumed_by:` applies only to `secret` keys.

### key-ungoverned
A key pragma exists in code without a corresponding entry in the owning manifest when strict manifest governance is enabled.

### key-governed-elsewhere
A key declared in a leaf service's code is still registered on the root manifest's `keys:` map. Move or retire the root entry so one owner holds the key.

### key-site-drift
A code key pragma disagrees with a manifest `keys:` entry on an incompatible resource field (for example `type` or `srn`).

### key-grant-unread
A `secret` key's `consumed_by:` names a service that neither owns nor reads the declaring file via `discover.reads`.

### key-undeclared
A TypeScript `*Env` scalar member or Python `BaseSettings` `Field(alias=...)` / `Field(validation_alias=...)` binding has no `@pragma:key`, no manifest `keys:` entry, and no `ungoverned:` exemption.

## Consumption Pragmas (`@pragma:uses`, `eris:uses`)

### uses-marker-unlifted
A uses pragma marker was found outside a Python function docstring or TypeScript `/** */` JSDoc block preceding a declaration.

### uses-line-comment
A uses pragma was authored in a `//` line comment. Move it into a `/** */` JSDoc block.

### uses-duplicate-marker
More than one uses pragma marker appears in the same comment block.

### uses-duplicate-key
A YAML key appears more than once at the top level of a uses pragma block.

### uses-srn-invalid
A `uses:` entry does not match the SRN grammar.

### uses-block-malformed
A uses pragma block failed YAML parsing, omitted `uses:`, specified an empty list `[]`, contained an unknown key, or had a non-string entry.

### uses-declared-twice
The same consumption edge is declared both in `@pragma:uses` and in the manifest's `seams.consumes`.

## Emission Pragmas (`@pragma:emits`, `eris:emits`)

### emits-marker-unlifted
An emits pragma marker was found outside a Python function docstring or TypeScript `/** */` JSDoc block preceding a declaration.

### emits-line-comment
An emits pragma was authored in a `//` line comment. Move it into a `/** */` JSDoc block.

### emits-duplicate-marker
More than one emits pragma marker appears in the same comment block.

### emits-duplicate-key
A YAML key appears more than once at the top level of an emits pragma block.

### emits-block-malformed
An emits pragma block failed YAML parsing, omitted `emits:`, used `[]`, contained an unknown key (such as `via`), or had a wrong value type.

### emits-event-invalid
A CDC event name is not `{domain}.{entity}.{action}` (or a valid `srn:contract:<owner>/event/<name>`), or a queue message kind is not `{a}.{b}[.{c}][@<major>]`.

### emits-duplicate-event
The same event or message kind appears more than once in one emits block (including after normalization).

### emits-owner-unresolved
A bare CDC event name was authored, but no service manifest declares an event vocabulary owner via `discover.events`. Use a full event contract SRN or configure `discover.events`.

### emits-queue-invalid
A `queue:` value is neither a valid queue name nor `srn:resource:cloudflare/queue/<name>`.

### emits-unknown-event
A CDC `@pragma:emits` names an event not present in the estate's declared event vocabulary.

### emits-queue-unbound
An `@pragma:emits` sends to a queue that the service's wrangler configuration does not bind as a producer.

### emits-queue-declared-twice
Two `@pragma:emits` sites on the same symbol declare conflicting sends to the same queue.

## Queue Pragmas (`@pragma:queue`)

### queue-marker-unlifted
A queue pragma marker was found outside a Python function docstring or TypeScript `/** */` JSDoc block preceding a declaration.

### queue-line-comment
A queue pragma was authored in a `//` line comment. Move it into a `/** */` JSDoc block.

### queue-duplicate-marker
More than one queue pragma marker appears in the same comment block.

### queue-duplicate-key
A YAML key appears more than once at the top level of a queue pragma block.

### queue-block-malformed
A queue pragma block failed YAML parsing, omitted `queue:`, used an unknown key, or had a wrong value type.

### queue-name-invalid
A queue name or `dead_letter_queue:` value is neither a valid queue name nor `srn:resource:cloudflare/queue/<name>`.

### queue-producer-undeclared
A service's wrangler configuration binds a queue producer, but no `@pragma:emits` (with `queue:`) or `@pragma:queue` (with `role: producer`) in that service declares it.

### queue-consumer-undeclared
A service's wrangler configuration binds a queue consumer, but no `@pragma:queue` handler in that service declares consuming it.

### queue-dlq-undeclared
A service's wrangler queue consumer configures a `dead_letter_queue`, but no pragma declares it.

### queue-consumer-unbound
A `@pragma:queue` consumer declaration names a queue that the service's wrangler configuration does not consume.

## Event Consumer Pragmas (`@pragma:consumes`, `eris:consumes`)

### consumes-marker-unlifted
A `@pragma:consumes` marker sits somewhere it cannot be lifted. Fix: move it into a `/** */` JSDoc block (or a Python docstring) directly above the handler's declaration.

### consumes-line-comment
`@pragma:consumes` is authored in a `//` line comment. Fix: use a `/** */` JSDoc block.

### consumes-duplicate-marker
One comment block carries two `@pragma:consumes` markers. Fix: split them into one block per handler.

### consumes-duplicate-key
A key appears twice in one consumes block. Fix: keep one.

### consumes-block-malformed
The consumes block is not a YAML mapping of the allowed keys (`queue` or `from`, `consumes`, `subjects`, `dead_letter_queue`, `role`), names both or neither of `queue:` and `from:`, or carries an invalid `role`. Fix: name exactly one source and at least one kind.

### consumes-transport-invalid
`queue:`, `from:` or `dead_letter_queue:` is not a valid queue name, queue SRN, service name or service SRN. Fix: correct the name.

### consumes-kind-invalid
A `consumes:` entry is not a message kind (`{a}[.{b}[.{c}]][@<major>]`). Fix: use lowercase snake_case segments and an optional `@<major>`.

## External Door Pragmas & Gates (`@pragma:entry`, `eris:entry`, `defineEntrypoint`)

A door is `srn:entrypoint:<host-service>/<door>`: one external way into a service (an API, a webhook, an OAuth callback, a web app). Every door states `auth` and `principals`; its `exposure` is derived from the host's wrangler config (`routes` / `route` / `workers_dev` / `preview_urls`) or stated for a host no config describes. Absent auth is never `none`.

### entry-marker-unlifted
An `@pragma:entry` marker was found but could not be lifted. Fix: put it in a `/** */` JSDoc block directly above a declaration (TypeScript) or a function docstring (Python).

### entry-line-comment
`@pragma:entry` sits in a `//` line comment. Fix: move it into a `/** */` JSDoc block.

### entry-duplicate-marker
One comment block holds more than one `@pragma:entry` marker. Fix: one door per block.

### entry-duplicate-key
An entry block repeats a YAML key. Fix: state each key once.

### entry-block-malformed
An entry block or descriptor has no `door`, an unknown key (allowed: `door`, `exposure`, `auth`, `principals`, `impact_floor`, `calls`), an `auth` that is not a non-empty list of `{ kind, gate?, verified_by?, because? }`, or invalid YAML. Fix: follow the shape in `docs/PRAGMAS.md#pragmaentry`.

### entry-vocab-unknown
An `exposure`, `auth[].kind`, `principals` or `impact_floor` value is outside the vocabulary (`public|webhook|binding`; `bearer|session-cookie|webhook-hmac|oauth-callback|delegated|none`; `anonymous|user|admin|service|vendor|operator`; `U0`–`U3`). Fix: use a listed value.

### entry-srn-invalid
A `gate` is not an SRN, or a `verified_by` or `calls` entry is neither a service name nor an SRN. Fix: use `srn:<kind>:…` or a bare service name.

### entry-auth-missing
A door states no `auth` or no `principals`. Absent auth is never `none`. Fix: state how the door checks its caller and who may call it.

### entry-auth-none-unjustified
A door has `auth` kind `none` without a non-empty `because:`, or its `principals` omit `anonymous`. Fix: say why the door is open, and admit `anonymous`.

### entry-delegated-unverified
A `delegated` door names no `verified_by`, names its own host, or names a service that declares no door with concrete auth (not `delegated`, not `none`) in the estate. Delegation must end at a real check. Fix: name the verifying service and declare its door.

### entry-exposure-missing
A door states no `exposure` and its host has no wrangler config to derive one. Fix: add `exposure: public|webhook|binding`.

### entry-host-unresolved
A door sits in a file no manifest's `discover.paths` owns. Fix: move it under its service's scan root, or add the path.

### entry-door-duplicate
Two declarations name the same door. Fix: split doors only when exposure, auth, principals or target differ, under distinct names.

### entry-derived-redundant
An `@pragma:entry` restates a door a `defineEntrypoint` descriptor already declares, or a door restates the exposure its host's wrangler config derives. Fix: delete the restatement.

### entry-undeclared
A Worker its wrangler config makes reachable from the internet (a route or custom domain, `workers_dev: true`, `preview_urls: true`, or no `workers_dev` and no route) declares no door. Fix: add a `defineEntrypoint` descriptor or an `@pragma:entry` with its auth and principals, or set `workers_dev: false` if it should be internal.

## Event Flow Gates (`discover.kinds`, descriptors)

### kind-catalogue-unreadable
A `discover.kinds` catalogue (or its `subjects:` map) could not be read: a malformed `path.ts#Symbol`, a missing file, a missing or duplicated symbol, an unsupported shape, an element that is neither a string literal nor a call whose first argument is one, an invalid kind, or an empty catalogue. The catalogue gate for that transport is suppressed until it reads. Fix: point the anchor at a module-level `const` array or object, or a string-literal union `type`, that lists the kinds.

### descriptor-unreadable
A `defineEventProducer(…)`, `defineEventConsumer(…)` or `defineEntrypoint(…)` call could not be read statically: its argument is not one object literal, a value is not a literal (a string, an array, or for doors a nested object literal), a key is unknown, a member is spread, computed or shorthand, or the source does not lex. Fix: pass literals only; for events, exactly one of `queue` or `to` (producer) or `queue` or `from` (consumer).

### event-uncatalogued
A producer or consumer moves a kind its transport's catalogue does not list. Fix: correct the kind to one the catalogue lists (the message names the nearest), or add it to the catalogue.

### emits-derived-redundant
A `@pragma:emits` or `@pragma:queue` producer restates a kind a producer descriptor already derives for the same service and transport. Fix: delete the pragma.

### consumes-derived-redundant
A `@pragma:consumes` or `@pragma:queue` consumer restates a kind a consumer descriptor already derives for the same service and transport. Fix: delete the pragma.

### queue-messages-missing
A `@pragma:queue` handler on a queue an event catalogue governs does not say which kinds it moves. Fix: add `messages:`, or replace the pragma with a descriptor.

### event-unemitted
Warning: a catalogued event has no producer, descriptor or relay anywhere in the estate. Fix: emit it, or remove it from the catalogue.

### event-archive-only
Warning: every consumer of a catalogued event only archives it (`role: archive`), so nothing handles or relays it. Fix: add the handler, or drop the event.

## Object-Act Pragmas (`@pragma:acts`, `eris:acts`)

### acts-marker-unlifted
An acts pragma marker was found outside a Python function docstring or TypeScript `/** */` JSDoc block preceding a declaration.

### acts-line-comment
An acts pragma was authored in a `//` line comment. Move it into a `/** */` JSDoc block.

### acts-duplicate-marker
More than one acts pragma marker appears in the same comment block.

### acts-duplicate-key
A YAML key appears more than once at the top level of an acts pragma block.

### acts-block-malformed
An acts pragma block failed YAML parsing, omitted `object:`, used a derived or unknown key, or gave a wrong value type.

### acts-srn-invalid
An `object` or `implements` value does not match the object or invariant contract SRN grammar.

### acts-owner-unresolved
A bare object name was authored with either an empty object registry or multiple services owning the same object name. Qualify it with `srn:contract:<owner>/object/<name>`.

### acts-object-unresolved
A bare object name does not match any `discover.objects` entry in the repository's manifests.

### acts-fail-open-unreasoned
An `@pragma:acts` block sets `fail: open` without a non-empty `because:` explanation.

### acts-restates-derived
An `@pragma:acts` block restates `fail: closed`, which is already the default fail floor on the object anchor.

## Target Graph Deltas & Diff Gate

### graph-target-invalid
A target delta JSON document or baseline/rendered graph failed schema validation, attempted to mutate an immutable field (`id`, `kind`, `type`, `from`, `to`), unset a defaulted field, retired a node via `status`, or overlapped `change` and `remove`.

### graph-target-conflict
A delta attempted to `add` a node or edge whose `id` already exists in the baseline or is duplicated in the same delta.

### graph-target-unknown-id
A delta attempted to `remove` or `change` a node or edge `id` that does not exist in the baseline.

### graph-target-orphan-edge
Removing a node in a delta left one or more baseline edges pointing to or from that node without listing them in `edges.remove`.

### graph-target-dangling-endpoint
An edge in the applied target graph points to or from a node `id` that is not present in the resulting graph.

### graph-target-baseline-drift
The baseline file's SHA-256 digest does not match `baseline.sha256` stated in the target delta.

### graph-gate-render-conflict
Two rendered graph inputs disagree on the normalized fields of the same node or edge `id`.

## Boundary Policy Rules (`pragma check`)

### edge-key
An edge or shared service holds or consumes a config key not allowlisted in `edgeKeys` (or consumes another service's config key).

### vendor-edge
A service reaches an external vendor resource (directly via `calls`/`consumes` or indirectly through one of its config keys) that is not listed in its policy row's `vendors`.

### unknown-service
A service present in the code graph has no row in the boundary policy (and is not `rootService`). Add its row naming its bounded context and allowed vendors.

### stale-allow
A boundary policy row, vendor entry, or `edgeKeys` entry no longer exists in the live code graph (and is not marked `planned`). Delete the stale allowlist entry so boundaries tighten over time.

### planned-present
A service row marked `planned` now exists in the live code graph. Remove the `planned` field from its policy row.

### isolated-call
A service reaches a service listed in its `isolatedFrom` array (or a config key owned by that service) via a `calls` or `consumes` edge.

### event-edge
A service emits or consumes an event its policy row's `events.emits` / `events.consumes` allowlist does not name. Rows without `events` are not checked. Fix: add the kind (or its bare name, for any version) to the row, or remove the flow.

### auth-weakened
Between the base and head (a `--base` ref, or a target delta's baseline), a door that stated auth now states none, or now admits `none`. Fix: restore the door's auth, or take the change through review as an intentional opening.

### principal-widened
Between the base and head, a door admits a principal it did not (e.g. `[admin]` → `[admin, user]`). Fix: restore the narrower list, or take the change through review.

### delegated-dangling
Between the base and head, a `delegated` door's `verified_by` service stopped providing a door with concrete auth. Fix: restore the verifier's door, or point `verified_by` at the service that now checks the caller.

### exposure-widened
A door is newly reachable from the internet: a new `public` or `webhook` door, or a `binding` door made `public` or `webhook`. Reported by `pragma diff` and the PR comment, not failed by `pragma check`: the proof it owes is a first real contact after deploy, which no static check can see.

### delta-unapplied
A changed `target.delta.json` file in the diff could not be parsed or applied cleanly against its baseline.

### delta-unchecked
An explicit `--base` ref (or `BASE_SHA`) could not be resolved by `git`, so changed `target.delta.json` files could not be enumerated, or its graph could not be assembled, so entrypoint posture is unchecked.

### forbidden-import
A relative import inside a configured `forbiddenImports` source directory resolves into a forbidden target directory or module.

### policy-invalid
A boundary policy file (`.yaml`, `.yml`, `.json`, or `.ts`) failed schema validation or contained non-static TypeScript expressions that cannot be evaluated safely without executing user code.

### policy-not-found
No boundary policy file was found at the requested path or default locations (`pragma.boundaries.{yaml,yml,json,ts}`).

## Runtime, Manifest & Transport Errors

### manifest-invalid
A `pragma.yaml` or `eris.yaml` manifest failed YAML parsing or schema validation.

### manifest-ambiguous
A directory contains both `pragma.yaml` and `eris.yaml`. Keep one manifest per service directory.

### manifest-not-found
No `pragma.yaml` or `eris.yaml` manifest was found under the target repository root.

### wrangler-invalid
A service's `wrangler.{json,jsonc,toml}` could not be parsed, its `cloudflare.config.ts` could not be read without running it, or a `--wrangler-json` file is not a JSON object keyed by this estate's service names. For a `cloudflare.config.ts`, the message names the field and mode pragma could not read statically: write that value as a literal, or pass the evaluated config with `--wrangler-json`.

### scanner-missing
The `ast-grep` binary was not found on `PATH`. Install `ast-grep` so pragma scanning does not silently drop code-declared facts.

### scanner-failed
`ast-grep` exited non-zero, timed out, or returned malformed JSON stream output.

### push-url-missing
`pragma push` was invoked without an explicit target URL (`--url`, `PRAGMA_URL`, or manifest `registry.url`). Credentials are never sent without an explicit destination.

### push-failed
`pragma push` received a non-2xx HTTP response or network failure from the configured ingest endpoint.

### verbose-fetch-set
`BUN_CONFIG_VERBOSE_FETCH` is set in the environment, which causes Bun to print HTTP headers (including bearer tokens) to stderr. Unset it before running `pragma`.

### cli-usage
Invalid CLI command, unknown flag, or missing positional argument.

## Pragma 1.0.0-alpha1 Gates (G-Boundary through G-Coherence)

### boundary-raw-transport
A raw transport call was detected outside a governed client boundary — in TypeScript, service-binding `.fetch(...)` or queue `.send(...)` / `.sendBatch(...)` outside `defineClient`, `bffClient`, `rpcBoundary`, or `queueClient`; in Python, `httpx`, `requests`, `aiohttp`, `urllib.request`, `urllib3`, `http.client`, or queue/broker publisher calls outside `@client`, `@define_client`, `define_client`, `@queue_client`, or `queue_client`.
Fix: wrap the call inside `defineClient(...)` / `queueClient(...)` (TypeScript) or `@client(...)` / `define_client(...)` / `@queue_client(...)` (Python).

### boundary-type-missing
A boundary method parameter or return type on `defineClient`/`defineDoor` (TypeScript) or `@door`/`@client`/`define_door`/`define_client` (Python) omits an explicit type annotation (including FastAPI routes relying only on `response_model=` without `->`), uses variadic `*args`/`**kwargs`, uses an unparameterized generic `@pragma:wire` envelope, or uses an untyped boundary type (`any`, `unknown`, `Any`, `Response`, `JSONResponse`, `Request`, `Record<...>`, `dict`, `Mapping`, scalar primitive, or inline object literal).
Fix: annotate the parameter or return type with a registered `@pragma:obj` type (and parameterized `@pragma:wire` envelope, or `-> None` for void/queue doors).

### obj-type-unresolvable
Static bounded AST resolution could not resolve a boundary type to a `@pragma:obj` or `@pragma:wire` declaration (missing import/export or cyclic barrel re-export exceeding depth cap).
Fix: annotate the type with `/** @pragma:obj srn:obj:<owner>/<Name> */` / `/** @pragma:wire srn:wire:<owner>/<Name>@<ver> */` (TypeScript) or `# @pragma:obj ...` / `# @pragma:wire ...` (Python) and export it along a non-cyclic module path.

### via-config-mismatch
A door's `exposure` / queue consumer binding or a client's `via` / queue producer binding contradicts (error) or redundantly restates (warn) `cloudflare.config.ts` or `wrangler.{json,jsonc,toml}`.
Fix: align `cloudflare.config.ts` / `wrangler.*` with the declared transport, or omit redundant `exposure`/`via` fields so infrastructure config remains the single source of truth.

### mint-owner-violation
A transition, verifier, or direct Python construction (`Cls(...)`, `.model_validate*`, `.model_construct`, `.parse_*`, `.from_orm`, `TypeAdapter`, `cast`, `.model_copy`, `__new__`, or foreign subclassing) in one service attempted to construct or mint a `minted` object state owned by a different service. Note: indirect nested Pydantic `BaseModel` field deserialization is outside single-pass pure-AST scope; keep minted states at explicit boundary signatures.
Fix: move the minting transition or construction into the state's owning service or obtain the state through `defineClient` / `@client`.

### mint-unanchored
A transition or verifier minted a state with a `null` or missing trust anchor.
Fix: declare a cryptographic `srn:secret:...` or probed external `srn:res:...` trust anchor formula (`allOf` / `anyOf`) on the transition.

### anchor-unprobed
An external `srn:res:...` trust anchor leaf (not held via estate `reads`) declares no non-empty `probe` contract string.
Fix: attach a non-empty `probe` contract string to the external `srn:res:...` anchor leaf or resource node.

### trust-unanchored-path
An external (`public` or `webhook`) door reaches a non-open internal door, service, or `srn:res:public-web/...` target with empty derived `trust_anchors`.
Fix: require a minted object state from an anchored verifier/transition before this hop, or explicitly declare `open: { because }` if intentionally unauthenticated.

### trust-anchor-unobserved
An external `srn:res:...` trust anchor has `observed: false` in the supplied anchor observations.
Fix: execute and verify the registered probe for the external anchor before trusting the transition.

### trust-self-forgeable
A state marked `independent: true` is backed by a boolean `trust_anchors` formula that can be satisfied using only estate-held secrets (for example an `anyOf` branch containing a service-read secret).
Fix: require an external non-estate-held anchor via `allOf` so estate-held secrets cannot satisfy the formula alone.

### contract-target-missing
A `defineClient` edge targets a `srn:door:...` that is not declared by any `defineDoor` in the workspace (and carries no cross-repo `pin`).
Fix: declare the target door with `defineDoor(...)` in the owning service or correct the target door SRN.

### contract-in-mismatch
A caller or queue producer sends an input `srn:obj:...` state that the target `defineDoor` does not list in `accepts`, or sends no input objects when the non-open door requires them.
Fix: send an object state accepted by the target door or update the door's `accepts` contract.

### contract-out-mismatch
A caller expects a return `srn:obj:...` state that is not listed in the target `defineDoor`'s `returns` contract.
Fix: align the client method return type with the target door's `returns` contract.

### contract-version-mismatch
A caller/producer and target `defineDoor` share the same object or wire-envelope base SRN (`srn:obj:...` or `srn:wire:...`) but disagree on `@<ver>`.
Fix: align the `@<major>` version across both sides of the boundary.

### contract-envelope-mismatch
A caller/producer and target `defineDoor` (or modular clients merging onto the same `(from, to)` edge) disagree on their `srn:wire:...` envelope.
Fix: standardize on one matching `@pragma:wire` envelope across both sides of the seam.

### contract-pin-unmeasured
A cross-repo pinned (`pin`) call could not verify the remote door contract and lacked an object-scoped `unchanged-at-pin` cache match (warning locally, error under `--strict`).
Fix: refresh the cross-repo pin cache so the pinned door contract or object digests are verified, or rerun locally without `--strict`.

### posture-trust-lost
Between base and head, a `calls` edge or transition dropped a mandatory trust anchor or became self-forgeable by estate-held secrets.
Fix: restore the mandatory trust anchors on the boundary path or transition.

### posture-state-widened
Between base and head, a door or `calls` edge widened its accepted object state to a strictly weaker state (along the object's declared `order` partial order, from `minted` to `entry` on the same or distinct `srn:obj:` bases, or by dropping a `minted` requirement without a `minted` replacement).
Fix: restore the stricter required object state on the door or edge.

### posture-guard-removed
Between base and head, a door or `calls` edge removed a previously declared guard SRN.
Fix: restore the removed guard on the door or edge.

### posture-new-unanchored-path
Between base and head, a newly introduced path from an external door reaches a non-open internal target or `srn:res:public-web/...` with empty `trust_anchors`.
Fix: require a minted object state from an anchored verifier before reaching the internal target.

### posture-open-unjustified
A door or client primitive (`defineDoor`, `doorRouter`, `queueDoor`, `defineClient`, `bffClient`, `rpcBoundary`, `queueClient`, or Python `@door`/`define_door`/`@client`/`define_client` equivalents) declares `open` without a non-empty static string literal `open.because` justification.
Fix: provide a non-empty static string literal `open: { because: "<justification>" }` (at most 512 characters) or remove `open`.

### posture-exposure-widened
Advisory warning: between base and head, a door widened exposure (for example `binding` to `public`), changed from guarded to `open`, or added a new `public`/`webhook` door.
Fix: verify the widened external exposure is intentional; does not block `pragma-v1 check`.

### obj-state-orphaned
A non-terminal `minted` object state has zero downstream consumers across all doors, `calls` edges, and subsequent transitions.
Fix: consume the minted state at a downstream boundary or mark it `terminal: true` in `defineObject` / `@pragma:obj`.

### derived-param-missing
A service participating in a `derived_from` deterministic object does not declare a `reads` edge (`@pragma:key`) for one or more governed parameter SRNs.
Fix: declare `@pragma:key <param-srn>` on the participating service's `Env` so it reads the shared governed parameter.

### env-anchor-mismatch
A transition or `calls` edge mixes trust anchors from different deployment environments or carries an anchor observed in one environment (such as `dev`) into a service/transition in another (such as `prod`).
Fix: bind trust anchors observed in the matching deployment environment only.
