# Error Reference

Every diagnostic and refusal emitted by `@sibylline-labs/pragma` carries a stable slug listed below.

## Gates (G-Boundary through G-Coherence)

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

### anchor-probe-invalid
An external `srn:res:...` trust anchor declares a non-empty `probe` that matches none of the four allowed forms, so it can never execute.
Fix: use `deploy:<substrate>/<resource>`, `infra:<check>`, `https://<url>` (loopback `http://127.0.0.1`, `localhost` or `[::1]` for dev and test), or `eth_call:<chain>:<addr>:<calldata>[:<expectedPrefix>]`.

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
Fix: verify the widened external exposure is intentional; does not block `pragma check`.

### obj-state-orphaned
A non-terminal `minted` object state has zero downstream consumers across all doors, `calls` edges, and subsequent transitions.
Fix: consume the minted state at a downstream boundary or mark it `terminal: true` in `defineObject` / `@pragma:obj`.

### derived-param-missing
A service participating in a `derived_from` deterministic object does not declare a `reads` edge (`@pragma:key`) for one or more governed parameter SRNs.
Fix: declare `@pragma:key <param-srn>` on the participating service's `Env` so it reads the shared governed parameter.

### env-anchor-mismatch
A transition or `calls` edge mixes trust anchors from different deployment environments or carries an anchor observed in one environment (such as `dev`) into a service/transition in another (such as `prod`).
Fix: bind trust anchors observed in the matching deployment environment only.

## Runtime Errors

### wrangler-invalid
A service's `wrangler.{json,jsonc,toml}` could not be parsed, or its `cloudflare.config.ts` could not be read without running it. For a `cloudflare.config.ts`, the message names the field and mode pragma could not read statically.
Fix: write that value as a static literal.

### verbose-fetch-set
`BUN_CONFIG_VERBOSE_FETCH` is set in the environment, which causes Bun to print HTTP headers (including bearer tokens) to stderr. Unset it before running `pragma`.
