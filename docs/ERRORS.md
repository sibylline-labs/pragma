# Error Reference

Every diagnostic and refusal emitted by `@sibylline-labs/pragma` carries a stable slug listed below.

## Gates (G-Boundary through G-Coherence)

### boundary-raw-transport
A raw transport call was detected outside a governed client boundary — in TypeScript, service-binding `.fetch(...)` or queue `.send(...)` / `.sendBatch(...)` outside `defineClient`, `bffClient`, `rpcBoundary`, or `queueClient`; in Python, `httpx`, `requests`, `aiohttp`, `urllib.request`, `urllib3`, `http.client`, or queue/broker publisher calls outside `@client`, `@define_client`, `define_client`, `@queue_client`, or `queue_client`.
Fix: wrap the call inside `defineClient(...)` / `queueClient(...)` (TypeScript) or `@client(...)` / `define_client(...)` / `@queue_client(...)` (Python).
The code that implements a boundary itself may carry `// @pragma-allow boundary-raw-transport: <reason>` (`#` in Python) on the call's line or in a contiguous stack of `@pragma-allow` lines immediately above it (no blank line or non-allow gap). It downgrades to a warning only when the file's owning service, and every zone around it, allows overrides; a file no `pragma.ts` service owns cannot be waived.

### boundary-type-missing
A boundary method parameter or return type on `defineClient`/`defineDoor` (TypeScript) or `@door`/`@client`/`define_door`/`define_client` (Python) omits an explicit type annotation (including FastAPI routes relying only on `response_model=` without `->`), uses variadic `*args`/`**kwargs`, uses an unparameterized generic `@pragma:wire` envelope, or uses an untyped boundary type (`any`, `unknown`, `Any`, `Response`, `JSONResponse`, `Request`, `Record<...>`, `dict`, `Mapping`, scalar primitive, or inline object literal), or nests its type more than 12 levels deep, past which it is not read.
Fix: annotate the parameter or return type with a registered `@pragma:obj` type (and parameterized `@pragma:wire` envelope, or `-> None` for void/queue doors).

### obj-type-unresolvable
Static bounded AST resolution could not resolve a boundary type to a `@pragma:obj` or `@pragma:wire` declaration (missing import/export or cyclic barrel re-export exceeding depth cap). A warning when a primitive holds something that cannot be read statically, so it was not checked: a door that resolves to no one `defineDoor` constant, a config or spread (including Python `**base`) that is not one constant object, a handler map or handler entry that is a ternary, `??` or factory call, a route factory whose block body does not have one unconditional `return`, a `states`, `order` or `refusals` field that is not a readable constant or literal, an SRN list that is not one constant array (in Python, a list), or a destructured or unpacked name passed as any of these.
Fix: annotate the type with `/** @pragma:obj srn:obj:<owner>/<Name> */` / `/** @pragma:wire srn:wire:<owner>/<Name>@<ver> */` (TypeScript) or `# @pragma:obj ...` / `# @pragma:wire ...` (Python) and export it along a non-cyclic module path.

### via-config-mismatch
A door's `exposure` / queue consumer binding or a client's `via` / queue producer binding contradicts (error) or redundantly restates (warn) `cloudflare.config.ts` or `wrangler.{json,jsonc,toml}`.
Fix: align `cloudflare.config.ts` / `wrangler.*` with the declared transport, or omit redundant `exposure`/`via` fields so infrastructure config remains the single source of truth.

### ingress-backdoor-url
A `cloudflare.config.ts` or `wrangler.{json,jsonc,toml}` scope leaves an account-subdomain (`workers_dev`) or Version URL that reaches the Worker outside its zone's WAF and rate limits. Reported per scope, env or mode, whatever doors the Worker declares:
- a scope with a route or custom domain must state both `workers_dev: false` and `preview_urls: false` (`workersDev` / `previewUrls` in `cloudflare.config.ts`);
- a scope with `workers_dev: false` and no route must state `preview_urls: false`.

Omitting `preview_urls` keeps whatever Version URL setting the deployed Worker already has, and `workers_dev: false` does not change it. An omitted `workers_dev` leaves the dashboard able to turn the URL on between deploys. A Worker with no route that is served from its account subdomain is not reported. Only configs pragma finds and reads are checked: one it cannot read is skipped unless a `pragma.ts` declares the service.
Fix: set `workers_dev: false` and `preview_urls: false` in the named scope.

### mint-owner-violation
A transition, verifier, or direct Python construction (`Cls(...)`, `.model_validate*`, `.model_construct`, `.parse_*`, `.from_orm`, `TypeAdapter`, `cast`, `.model_copy`, `__new__`, or foreign subclassing) in one service attempted to construct or mint a `minted` object state owned by a different service. Note: indirect nested Pydantic `BaseModel` field deserialization is outside single-pass pure-AST scope; keep minted states at explicit boundary signatures.
Fix: move the minting transition or construction into the state's owning service or obtain the state through `defineClient` / `@client`.

### obj-state-owner-conflict
Two or more `defineObject` / `@pragma:obj` declarations of one object id name different owners for the same state. The graph pins the state to the first owner by code point, and `mint-owner-violation` is judged against every declared owner, so the result never depends on file order.
Fix: declare one owner for the state across every declaration of the object id.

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
An external `srn:res:...` trust anchor has `observed: false` in the supplied anchor observations. On a transition this is an error. On an anchor a client or door declares it is a warning: the call still counts as anchored, and only `onStale: "freeze"` blocks it (`finance-anchor-frozen`).
Fix: execute and verify the registered probe for the external anchor before trusting the transition or call.

### trust-anchor-stale
An external `srn:res:...` trust anchor a client or door declares is marked `stale`, is older than its effective TTL (the tighter value when both declared `ttlSeconds` and observed `ttl_seconds` are set), or is observed with a TTL and no `observed_at`. A warning: the call still counts as anchored, and only `onStale: "freeze"` blocks it (`finance-anchor-frozen`). An anchor observed `false` is `trust-anchor-unobserved` instead.
Fix: execute the registered probe again and supply the fresh observation.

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
Between base and head, the trust anchors on a `calls` edge or transition were removed, became self-forgeable by estate-held secrets, or now accept a set of proofs that base rejected (a mandatory anchor dropped, a quorum lowered, or an `anyOf` alternative added). Formulas too large to compare are reported too, unless they are unchanged. A head transition is compared with the base transitions of the same name and target state; one with no such match is compared with any base mint of that state.
Fix: restore the anchors base required on the boundary path or transition.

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

## Directory Rules (`pragma.ts`)

Findings of the kernel that reads [`pragma.ts`](PRAGMA-TS.md) files. Unless an entry says otherwise, `// @pragma-allow` downgrades it to a warning where the archetype or zone allows overrides.

### yaml-manifest-deprecated
A `pragma.yaml`, `eris.yaml` or `pragma.boundaries.yaml` is in the repository. YAML manifests are no longer read. `lint` and `check` report it as an error; `graph` and `diff` exit `2`. A base ref that still has one is accepted, so the change that removes it can be checked. No override applies.
Fix: delete the YAML manifest and declare the service with defineService in a pragma.ts beside it.

### pragma-ts-unreadable
A `pragma.ts` descriptor holds something the static reader cannot take at face value: a spread, a computed key, a variable where a literal belongs, an unknown field, a missing required field or an unclosed bracket. The rule behind it was not checked, so this always fails. No override applies.
Fix: write the descriptor as a static literal using only documented fields.

### pragma-ts-unresolved
A `pragma.ts` names an archetype, tenant, object, zone archetype or property pack that is not declared, or that has several declarations and none nearer than the others. No override applies.
Fix: declare the symbol in this pragma.ts or an ancestor directory's, or pass its property pack to the linter.

### pragma-ts-duplicate
Two declarations share an archetype name, object id, service name or door SRN. No override applies.
Fix: keep one declaration and delete or rename the other.

### pragma-allow-unused
An `@pragma-allow` comment matches no finding on its line or immediately below its contiguous `@pragma-allow` stack: the code it excused is gone, its slug is misspelled, a blank line or non-allow line broke the stack, or a nearer comment already matched the same slug. Left in place it would quiet the next finding of that slug there. It is a warning. `pragma lint` reports it; `check`, `diff` and a [browser run](PRAGMA-TS.md#in-the-browser) without a `graph` do not, since they skip some of the checks that could match it.
Fix: delete the comment, or correct its slug or line.

### srn-kind-invalid
A source primitive names an SRN of a kind its field does not accept (`accepts: ["srn:svc:pay"]`), or a string that is not an SRN. The value is left out of the graph. A bad `anchor` operand voids the whole anchor, and a transition or mint with a bad `from` or `to` is left out.
Fix: name an SRN of the kind the field takes: `srn:obj:` for `accepts`, `returns`, `in`, `out`, `from` and `mints` of a transition, `srn:wire:` for `envelope`, `srn:secret:` or `srn:res:` for `anchor`.

### source-unreadable
A scanned TypeScript or Python file has an unclosed string, comment or bracket, or mismatched brackets, so none of its declarations could be read. `G-Boundary` reports it as an error. `G-Manifest` also reports a source file governed by a zone or by archetype source rules, and any Python file below a directory with a `pragma.ts`: an error inside a zone and under an archetype with `overrides: { mode: "deny" }`, a warning elsewhere.
Fix: fix the unbalanced string, comment or bracket so the file can be read statically.

### arch-vendor-forbidden
A service reaches an external vendor (`vendors`, or a client to a non-Cloudflare `srn:res:`) its archetype does not allow.
Fix: move the integration into a service whose archetype allows that vendor.

### arch-vendor-limit-exceeded
A service reaches more external vendors than its archetype's `vendors: { max }`.
Fix: split the service so each one reaches at most the allowed number of vendors.

### arch-key-forbidden
A service holds a key whose category or name prefix its archetype forbids.
Fix: move the key to a service whose archetype allows it.

### arch-ingest-must-queue
A service whose archetype sets `mustTerminateOn: "queue"` publishes to no queue, or calls another service synchronously outside a queue door.
Fix: publish to a queue client (`via: "queue:push"`) in place of a synchronous call. A call made while consuming a queue stays synchronous when the client names that door in `from` ([`mustTerminateOn`](PRAGMA-TS.md#queue-consumer-doors)).

### arch-declaration-missing
`pragma lint` read the service's source and found a vendor, client or key its `pragma.ts` does not declare. `Hera.rpcClient(env.X)` is a call to the service the Worker config binds to `X`; with no such binding it is matched to a declared client by unique key or target service name, and reported as `env.X` when none matches uniquely. Keys are compared only for a service whose archetype sets `graph.keys`, since source gives a key no category. The finding sits at the source line, and the archetype's vendor, key, `calls` and `isolatedFrom` rules judge the undeclared use too. A service with `planned` set is skipped.
`pragma lint` also reports a Durable Object class that the service's `cloudflare.config.ts` or `wrangler.*` binds to itself or exports and that `owns.durableObjects` does not name. This needs no source graph, and sits at line 1 of the config.
Fix: declare the vendor, client, key or Durable Object in the service's defineService, or remove it from the source or Worker config.

### arch-declaration-stale
A vendor, client or key the service's `pragma.ts` declares has no counterpart left in its source. For a service built with `Hera.createWorker`, a client is in use when a handler reads it from `clients`; its factory alone is not a use. A service with neither `createWorker` nor a client in source is judged by its declared clients, so only a vendor that no client names is stale. A service with `planned` set is skipped.
`G-Entrypoint` reports the same slug for a name in a door's `methods` that the entrypoint class does not have.
A declared Durable Object is stale when no mode of the service's Worker config binds it to itself, exports it or creates it in a migration. A service with no Worker config is skipped, as is one that builds `exports` at run time.
Fix: delete the declaration, or restore the source or Worker config that uses it.

### arch-client-binding-mismatch
A client factory in a `Hera.createWorker` `clients` bag calls `rpcClient` or `httpRpcClient` on a binding whose resolved target does not match the service declared for that key in `defineService({ clients })`. When a Worker config binds the name, the config's target service is compared against the declared client's service (`srn:door:<svc>/<door>` matches `srn:svc:<svc>`); without a Worker config, the binding name must uniquely match the declared client's key or target service name rather than falling back to the factory key. Swapped bindings between two declared clients and unverified binding names both report the factory key alongside the actual and declared targets. A service with `planned` set is skipped.
Fix: wire the client factory to the binding that targets the declared client, or update defineService.

### arch-ingress-forbidden

A Worker config breaks the route or custom-domain presence required by the archetype's `graph.ingress` rule. Under `binding-only` and `custom-domain-only`, the rule is read from the config alone, so a door that omits or declares `exposure` does not change it, and neither does having no doors. Under `custom-domain-if-public`, a service that declares a `public` or `webhook` door enforces `custom-domain-only`, and any other service (cron, queue, binding, omitted exposure, or no doors) enforces `binding-only`. `binding-only` forbids routes and custom domains; `custom-domain-only` requires at least one. A waiver for this slug never waives open or omitted `workers_dev` / `preview_urls` flags (`arch-ingress-backdoor-open`).

**Fix:** remove the routes (`binding-only`) or add a route or custom domain (`custom-domain-only`). In `cloudflare.config.ts` the key is `domains`.

### arch-ingress-backdoor-open

A Worker config scope (top level, each env or mode) leaves `workers_dev` or `preview_urls` as `true` or omitted on a service whose archetype declares `graph.ingress`. No override applies: a route-presence `// @pragma-allow arch-ingress-forbidden` waiver (or an `arch-ingress-backdoor-open` comment) never downgrades this finding.

**Fix:** state `workers_dev: false` and `preview_urls: false` in every scope. In `cloudflare.config.ts` the keys are `workersDev` and `previewUrls`.

### arch-isolated-call
A service has a client to a service it lists in `isolatedFrom`.
Fix: remove the client or the `isolatedFrom` entry.

### arch-call-denied
A client targets a service or archetype outside the archetype's `calls` rules. A target the repository does not declare never satisfies `allowArchetypes`.
Fix: route the call through a service this archetype may call.

### arch-ast-rule-violation
An ast-grep rule listed in the service's archetype `ast.astGrepRules` matched a source file under the service. The finding names the rule id and the line; the archetype's override mode decides whether `// @pragma-allow arch-ast-rule-violation: <reason>` downgrades it.
Fix: rewrite the flagged code the way the rule's message says.

### arch-impure-call
A file under the archetype's `ast.purePaths` calls `Date.now`, `Math.random`, `fetch`, `crypto.randomUUID` or `Effect.run*`, calls a chain the archetype adds in `ast.forbidImpureCalls`, reads `process.env`, or imports `fs` / `node:fs`. The rule is off unless `purePaths` is declared.
Fix: move the impure call out of the pure module, or pass its result in as an argument.

### dst-negative-mutants-missing
An archetype that declares `dstEvidence` lists a `dst` kind with no entry or with an empty `negativeMutants`.
Fix: list at least one negative mutant for the obligation kind in `dstEvidence`.

### dst-projection-missing
A `dstEvidence` entry's `projectionModule` is not a source file under the service directory.
Fix: point `projectionModule` at a source file under the service directory.

### arch-import-forbidden
A source file imports a module or symbol its service's archetype lists in `forbidImports`.
Fix: remove the import.

### arch-ownership-conflict
Two services list the same object in `owns.objects`. No override applies.
Fix: leave the object in one service's `owns.objects`.

### arch-ownership-violation
A service owns something its archetype's `owns` rule excludes, or mints a state of an object another service owns.
Fix: move the object into the service that owns its domain.

### arch-tenant-required
The archetype requires a tenant and the service declares none.
Fix: declare `tenant` on the service.

### arch-wrapper-required
A member of an owned Durable Object binding is called directly, without the wrapper the archetype's `requireWrapper` names. Calls through a renamed variable are not seen.
Fix: wrap the binding with the helper the archetype names.

### arch-do-ownership-violation
A Worker config binds a Durable Object class that belongs to another Worker.
Fix: call a door of the service that owns the Durable Object.

### arch-entrypoint-caller-denied
A Worker binds, or declares a client to, a door whose `allowedCallers` leaves it out. A Worker with no `pragma.ts` is judged by its directory name. No override applies.
Fix: remove the binding, or add the caller to the door's `allowedCallers`.

### arch-entrypoint-undeclared
A Worker binds an entrypoint that no door of the target service declares, while the target restricts callers on another door. No override applies.
Fix: declare a door for the bound entrypoint, or bind a declared one.

### arch-method-undeclared
Workers RPC lets any holder of a binding call every method on an exported `WorkerEntrypoint`, Durable Object or `RpcTarget` class, and no door of the service covers this one, so no door rule was applied to it. Checked where the archetype sets `graph.handlerMethods: "declared"`, and for any class whose door lists `methods`. TypeScript `private` and `protected` do not hide a method, since they are erased at run time. It is a warning when a door stands for a whole class of several methods without listing them. [Which door covers a method](PRAGMA-TS.md#handler-methods).
Fix: declare a door for the method or list it in a door's `methods`, or make it `#private`.

### arch-entrypoint-stale-caller
A door's `allowedCallers` names a service that no `pragma.ts` declares.
Fix: remove the caller from `allowedCallers`.

### arch-order-violated
A call the archetype's `mustPrecede` rule names as `target` is not certain to run after the `before` call. A `before` call counts only for code it must have run ahead of, so it does not cover:
- code after a branch, loop body, short-circuit or ternary operand, optional call, `switch` case or arrow function that holds it;
- the arguments beside it, as in `Promise.all([before(), target()])`, except in `pipe`, `flow`, `andThen`, `flatMap` and `tap`;
- code after a call it is passed into without `await`, other than those and `then`, `all`, `runPromise`, `runSync`, `transact`, `transactSync`, `transaction`, `sync`, `suspend`, `promise` and `tryPromise`;
- later statements, when it is handed to an operator that is not awaited, or its statement recovers from failure (`.catch`, `catchAll`, `orElse`, `ignore` and the like).

The check reads tokens, so it can refuse correct code, and it does not see a promise that is never awaited or an effect that is never yielded. Both names are found as [`finance-amount-unminted`](#finance-amount-unminted) finds its call.
Fix: call `before` in its own awaited or yielded statement ahead of `target`, in the same or an enclosing block.

### custody-scope-violation
A service holds an object, key or Durable Object tagged with custody data its archetype excludes. No override applies.
Fix: move the tagged data into a service whose archetype may hold it.

### custody-sink-violation
A field listed in the archetype's `forbidSinkTags` is passed to one of the listed sinks. `FinancialWorker` and `PciVaultWorker` list the fields in `CUSTODY_FIELDS` and the sinks `Demeter`, `LlmPrompt`, `BusEnvelope` and `LogfireSpan`; both refuse `// @pragma-allow`.
Fix: drop or redact the field before the call.

### finance-money-door-open
A door with `money: true` declares `open`. No override applies.
Fix: remove `open` from the money door.

### finance-mandate-required
A door with `money: true` does not accept a `.../mandate#verified` state or declares no `mandateScope`. No override applies.
Fix: accept a verified mandate state and declare `mandateScope`.

### finance-authority-widened
Between base and head, a door's `mandateScope` lost its family, a predicate, `directRootOnly` or the whole scope. Compared only when `--base` is a git ref. No override applies.
Fix: restore the scope the base declares.

### finance-money-input-open
The method behind a `money: true` door decodes its `Hera.rpcMethod` input with an open `Schema.Struct`, which drops a key it does not declare and reports nothing, so a caller's extra field is ignored without either side knowing. Checked where the archetype sets `graph.moneyDoor.closedInput`. Only the outermost schema is judged, and one that cannot be followed is not reported. No override applies.
Fix: decode the input with `HeraSchema.closedStruct`, which refuses an undeclared key.

### finance-retry-forbidden
A client with `paymentRail: true` does not set `maxRetries: 0`. No override applies.
Fix: set `maxRetries: 0`.

### finance-amount-contract-missing
A client with `paymentRail: true` does not name a `#reserved` object state in `amountFrom`. No override applies.
Fix: set `amountFrom` to a `#reserved` object state.

### finance-amount-unminted
A call an archetype's `mintedArgs` rule names (`executePaymentRail` on `FinancialWorker`) is handed a number or a literal that could state an amount, arithmetic, a spread, a cast, `.apply`, or a value that is not minted in its own scope. A name is minted when its innermost declaration is annotated `Minted<...>`, is a `const` read from a `verifier(...)` call with `yield*` or `await`, or is the callback parameter that receives one (`flatMap`, `map`, `tap`, `andThen`, `then`, or the first function of a `pipe`); or the service's files contain `as Minted<...>` or `<Minted<...>>x`, which claim a mint without performing it. The call is found by what its name refers to: an import or `const` alias, a destructured or bound name, a branch of a conditional, a default, a bracket index, a cast or parenthesised callee and a call inside a template substitution all count, and so does handing the function by name to `flatMap`, `andThen`, `map`, `tap`, `then`, `forEach` or `pipe`. Declaring a function, or a class, interface or object method, of that name is not a call. A field may hold a literal beside a minted value when the literal has no digit and no key around it names an amount, as in `currency: "usd"`. A function stored in an object or field, exported under another name or passed to any other function is not followed. The verifier may be a constant of the same file or a relative import of the file that exports it; a re-export or a package import is not followed. Tuples, helpers that return a mint and operators not known to keep the value count as unminted. No override applies.
Fix: pass the payment call a `Minted<...>` value from the mint, with no cast. Where the value is minted and the check cannot see it, annotate the name `Minted<...>`.

### finance-anchor-frozen
An anchor with `onStale: "freeze"` is unobserved, marked stale or older than its effective TTL (the tighter value when both declared `ttlSeconds` and observed `ttl_seconds` are set). Checked only when observations are supplied. No override applies.
Fix: refresh the anchor observation before relying on it.

### finance-hal-door-missing
A `defineHalHydrator` link targets a door no `pragma.ts` declares. No override applies.
Fix: point the link at a declared door.

### finance-hal-guard-missing
A `defineHalHydrator` link leaves out a guard of its target door. A door with a `mandateScope` also needs `mandate:<family>`. No override applies.
Fix: add the door's guards to the link's `requiredGuards`.

### zone-import-forbidden
A file inside a zone imports a module or symbol the zone archetype forbids.
Fix: remove the import, or move the code out of the zone.

### zone-mint-forbidden
A file inside a zone with `forbidMinting` calls `verifier` or `defineTransition`.
Fix: mint the state outside the zone.

### zone-client-forbidden
A file inside a zone with `forbidClients` declares an outbound client.
Fix: call out from code outside the zone.

### zone-emit-disallowed
A file inside a zone emits a state outside `mayEmit`, or one that is not a string literal.
Fix: emit only the literal states the zone allows.

### zone-declaration-forbidden
A `pragma.ts` at or below a zone's directory declares something other than a zone.
Fix: move the declaration to a pragma.ts outside the zone.

### sec-dynamic-host-credential
A client sets both `dynamicHost: true` and `serviceIdentity: true`, so the service's own credentials would go to a host taken from user input. No override applies.
Fix: drop `serviceIdentity`, or pin the client to a configured host.

### sec-default-admin-inherited
A door with `admin: true` has no guard of the form `<domain>:<permission>`. A bare `admin`, a `default:`, `global:` or `*:` prefix and an SRN do not count.
Fix: add a guard of the form `<domain>:<permission>`.

### sec-deprecated-door-expired
The current date has reached a door's `deprecated.sunsetBefore`.
Fix: delete the door.

### sec-private-field-queryable
A door lists one of its `queryObject`'s `privateFields`, or a path inside one, in `filterableFields` or `sortableFields`. Filtering and sorting reveal a value the response hides.
Fix: remove the private field from the door's filterable and sortable fields.

## GitHub Actions Workflows

Reported by `verifyVirtualWorkflows` in the [browser entry](PRAGMA-TS.md#github-actions-workflows). `pragma lint` does not run these checks.

### ci-unreviewed-tag-deploy
A workflow that runs on tag pushes has a job that deploys, and either a deploying job has no `environment:` or no job runs `git merge-base --is-ancestor`. A tag pushed on an unreviewed commit would reach production. A `push` trigger with no branch filter also runs on tags.
Fix: add a protected `environment:` to each deploy job and check that the tagged commit is on the main branch before deploying.

### ci-unprotected-secret-workflow
A workflow that runs on pull requests, or on pushes to branches other than `main` and `master`, has a job without an `environment:` that reads a secret other than `GITHUB_TOKEN`. Anyone who can push a branch could read it.
Fix: add a protected `environment:` to each job that reads secrets, or trigger it only on pushes to the main branch.

### ci-workflow-unparseable
A workflow file is not valid YAML, is not a mapping, or is over 1,048,576 characters, so none of the workflow checks ran on it.
Fix: fix the YAML so the workflow can be read.

## Runtime Errors

### wrangler-invalid
A service's `wrangler.{json,jsonc,toml}` could not be parsed, or its `cloudflare.config.ts` could not be read without running it. For a `cloudflare.config.ts`, the message names the field and mode pragma could not read statically.
Fix: write that value as a static literal.

### ast-grep-failed
An archetype lists `ast.astGrepRules` and pragma could not run them: `ast-grep` is not on `PATH`, a rule file is missing or points outside the repository, or the scan failed or printed output pragma cannot read. `pragma lint` stops rather than skip a rule it was told to enforce.
Fix: install ast-grep, correct the rule path, or fix the rule file; the message says which.

### verbose-fetch-set
`BUN_CONFIG_VERBOSE_FETCH` is set in the environment, which causes Bun to print HTTP headers (including bearer tokens) to stderr. Unset it before running `pragma`.
