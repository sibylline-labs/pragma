# Pragma Findings & Error Catalog

Every finding and runtime slug emitted by `@sibylline-labs/pragma` (`pragma lint`, `pragma check`, `pragma diff`, `pragma graph`).

**Exit behavior:**
- `pragma lint`: exits `1` on any `error`-tier finding; `0` when only `warn` findings are present.
- `pragma check`: exits `1` on any `error`-tier base-to-head finding.
- `pragma diff` / `pragma graph`: exit `0` once rendered; exit `2` while a YAML manifest is present.
- Any command exits `2` on a usage or runtime error (including the runtime slugs below).

## Gate Findings

| Slug | Gate | Tier | Cause & Fix |
|---|---|---|---|
| `boundary-raw-transport` | G-Boundary | error | Raw TS `.fetch`/`.send`/`.sendBatch` or Python `httpx`/`requests`/`aiohttp`/`urllib`/`urllib3`/`http.client`/queue call outside a governed client. Wrap inside `defineClient`/`queueClient` or `@client`/`define_client`/`@queue_client`. |
| `boundary-type-missing` | G-Boundary | error | Missing or untyped (`any`, `unknown`, `Any`, `Response`, `JSONResponse`, `dict`, scalar, `*args`/`**kwargs`, unparameterized generic wire, inline literal) boundary annotation, or a type nested more than 12 levels deep. Annotate with a registered `@pragma:obj` / `@pragma:wire` type. |
| `obj-type-unresolvable` | G-Boundary | error | Type cannot resolve to `@pragma:obj` / `@pragma:wire` within bounded AST depth. Add `@pragma:obj` / `@pragma:wire` and break cyclic barrels. It is a warning when a door, config, handler map, handler entry, spread (including Python `**base`), `states`/`order`/`refusals` field or SRN list cannot be read statically (ternary, `??`, factory call, route factory that branches, destructured or unpacked name): write it in place or pass one constant by name. |
| `via-config-mismatch` | G-Boundary | error / warn | Exposure or transport `via` contradicts (error) or redundantly restates (warn) `cloudflare.config.ts` / `wrangler.*`. Align or omit redundant field. |
| `ingress-backdoor-url` | G-Boundary | error | A routed scope without `workers_dev: false` and `preview_urls: false`, or a `workers_dev: false` scope without `preview_urls: false`. State both. |
| `mint-owner-violation` | G-Mint | error | Service mints or directly constructs/deserializes/casts/subclasses a `minted` state owned by another service. Move to the owning service or obtain via a governed client. |
| `mint-unanchored` | G-Mint | error | Transition mints a state with `anchor: null`. Declare a cryptographic secret or probed external resource anchor. |
| `anchor-unprobed` | G-Mint | error | External `srn:res:...` trust anchor lacks a `probe` contract string. Add a non-empty `probe` string. |
| `anchor-probe-invalid` | G-Mint | error | External `srn:res:...` anchor probe matches no allowed prefix. Use `deploy:<substrate>/<resource>`, `infra:<check>`, `https://<url>` or `eth_call:<chain>:<addr>:<calldata>[:<expectedPrefix>]`. |
| `trust-unanchored-path` | G-Trust | error | External door reaches a non-open internal target or `srn:res:public-web/...` with empty `trust_anchors`. Require an anchored minted state or declare `open: { because }`. |
| `trust-anchor-unobserved` | G-Trust | error | External `srn:res:...` anchor has `observed: false`. Run and verify its probe before trusting the transition. A warning on a client or door anchor. |
| `trust-anchor-stale` | G-Trust | warn | A client or door anchor is marked stale or past its TTL. Re-run its probe and supply a fresh observation; `onStale: "freeze"` blocks instead. |
| `trust-self-forgeable` | G-Trust | error | `independent: true` state has an anchor formula satisfiable solely by estate-held secrets (e.g. mixed `anyOf`). Require an external anchor via `allOf`. |
| `contract-target-missing` | G-Contract | error | `defineClient` targets an undeclared `srn:door:...` with no cross-repo `pin`. Declare the door via `defineDoor` or fix the SRN. |
| `contract-in-mismatch` | G-Contract | error | Caller/producer sends an input object state not accepted by the target door. Align `in` with door `accepts`. |
| `contract-out-mismatch` | G-Contract | error | Caller expects a return object state absent from door `returns`. Align client return types with door `returns`. |
| `contract-version-mismatch` | G-Contract | error | Caller and door share a base `srn:obj:` or `srn:wire:` SRN with mismatched `@<ver>`. Align `@<major>` on both sides. |
| `contract-envelope-mismatch` | G-Contract | error | Caller and door (or modular clients sharing an edge) disagree on `srn:wire:...` envelope. Standardize one `@pragma:wire` envelope. |
| `contract-pin-unmeasured` | G-Contract | warn / error (`--strict`) | Degraded cross-repo `@<sha>` pin lacks an object-scoped `unchanged-at-pin` cache proof. Refresh pin cache or rerun without `--strict` locally. |
| `posture-trust-lost` | G-Posture | error | Base -> head edge or transition lost its trust anchors, became self-forgeable, or accepts a set of proofs base rejected (dropped mandatory anchor, lowered quorum, added `anyOf` alternative). Restore the anchors base required. |
| `posture-state-widened` | G-Posture | error | Base -> head door or edge widened accepted state (same- or cross-object `minted -> entry`, dropped `minted` state, or weaker state in `order`). Restore stricter required state. |
| `posture-guard-removed` | G-Posture | error | Base -> head door or edge removed a declared guard. Restore the removed guard. |
| `posture-new-unanchored-path` | G-Posture | error | Base -> head introduced a new unanchored path from an external door to a non-open internal target. Require an anchored minted state. |
| `posture-open-unjustified` | G-Posture | error | Door or client declares `open` without a non-empty static string literal `open.because`. Provide a static `open: { because: "..." }` justification or remove `open`. |
| `posture-exposure-widened` | G-Posture | warn | Advisory: door widened exposure, changed to `open`, or added a new external door. Confirm exposure is intentional. |
| `obj-state-orphaned` | G-Coherence | error | Non-terminal `minted` state has zero downstream consumers. Consume at a boundary or mark `terminal: true`. |
| `derived-param-missing` | G-Coherence | error | Service participating in a `derived_from` object lacks a `reads` edge for a governed parameter SRN. Declare `@pragma:key` on its `Env`. |
| `env-anchor-mismatch` | G-Coherence | error | Transition or edge mixes anchor environments or carries a non-matching env anchor (e.g. `dev` into `prod`). Bind matching env anchors only. |

## Directory Rule Findings (`pragma.ts`)

| Slug | Gate | Tier | Cause & Fix |
|---|---|---|---|
| `yaml-manifest-deprecated` | G-Manifest | error | A `pragma.yaml`, `eris.yaml` or `pragma.boundaries.yaml` is in the repository. YAML manifests are no longer read. `lint` and `check` report it as an error; `graph` and `diff` exit `2`. A base ref that still has one is accepted, so the change that removes it can be checked. No override applies. Delete the YAML manifest and declare the service with defineService in a pragma.ts beside it. |
| `pragma-ts-unreadable` | G-Manifest | error | A `pragma.ts` descriptor holds something the static reader cannot take at face value: a spread, a computed key, a variable where a literal belongs, an unknown field, a missing required field or an unclosed bracket. The rule behind it was not checked, so this always fails. No override applies. Write the descriptor as a static literal using only documented fields. |
| `pragma-ts-unresolved` | G-Manifest | error | A `pragma.ts` names an archetype, tenant, object, zone archetype or property pack that is not declared, or that has several declarations and none nearer than the others. No override applies. Declare the symbol in this pragma.ts or an ancestor directory's, or pass its property pack to the linter. |
| `pragma-ts-duplicate` | G-Manifest | error | Two declarations share an archetype name, object id, service name or door SRN. No override applies. Keep one declaration and delete or rename the other. |
| `pragma-allow-unused` | G-Manifest | warn | An `@pragma-allow` comment matches no finding on its line or immediately below its contiguous stack. Delete the comment, or correct its slug or line. |
| `srn-kind-invalid` | G-Boundary | error | A source primitive names an SRN of a kind its field does not accept, so the value is left out of the graph. |
| `source-unreadable` | G-Boundary, G-Manifest | error / warn | A scanned file has an unclosed string, comment or bracket. G-Boundary reports every such file as an error. G-Manifest also reports a file governed by a zone or by archetype source rules, and any Python file below a `pragma.ts`: an error inside a zone and under an archetype that denies overrides, a warning elsewhere. Fix the unbalanced string, comment or bracket so the file can be read statically. |
| `arch-vendor-forbidden` | G-Archetype | error | A service reaches an external vendor (`vendors`, or a client to a non-Cloudflare `srn:res:`) its archetype does not allow. Move the integration into a service whose archetype allows that vendor. |
| `arch-vendor-limit-exceeded` | G-Archetype | error | A service reaches more external vendors than its archetype's `vendors: { max }`. Split the service so each one reaches at most the allowed number of vendors. |
| `arch-key-forbidden` | G-Archetype | error | A service holds a key whose category or name prefix its archetype forbids. Move the key to a service whose archetype allows it. |
| `arch-ingest-must-queue` | G-Archetype | error | A service whose archetype sets `mustTerminateOn: "queue"` publishes to no queue, or calls another service synchronously outside a queue door. Publish to a queue client (`via: "queue:push"`) in place of a synchronous call, or, for a call made while consuming a queue, set the client's `from` to that `exposure: "queue"` door. |
| `arch-declaration-missing` | G-Archetype | error | Source reaches a vendor, client or archetype-limited key that `pragma.ts` does not declare. `Hera.rpcClient(env.X)` resolves through the Worker config, or by unique key/service name without one. Also a Durable Object the Worker config binds to itself or exports and `owns.durableObjects` omits. Declare the vendor, client, key or Durable Object in the service's defineService, or remove it from the source or Worker config. |
| `arch-declaration-stale` | G-Archetype | error | A declared vendor, client or key has no counterpart left in source (`createWorker` clients count as used when read from `clients`, not when wired). Also a declared Durable Object no mode of the Worker config binds, exports or migrates. Delete the declaration, or restore the source or Worker config that uses it. |
| `arch-client-binding-mismatch` | G-Archetype | error | A `Hera.createWorker` client factory binds a target that disagrees with `service.clients.<key>.to`, or uses a binding name that cannot be verified without a Worker config. Wire the client factory to the binding that targets the declared client, or update defineService. |
| `arch-ingress-forbidden` | G-Archetype | error | A Worker config breaks the route or custom-domain presence required by the archetype's `graph.ingress` rule: a route under `binding-only`, or no route or custom domain under `custom-domain-only`. `custom-domain-if-public` enforces `custom-domain-only` when a `public` or `webhook` door is declared and `binding-only` otherwise. Never waives open or omitted `workers_dev`/`preview_urls` flags. Fix the config. |
| `arch-ingress-backdoor-open` | G-Archetype | error | A Worker config scope leaves `workers_dev` or `preview_urls` as `true` or omitted on a service whose archetype declares `graph.ingress`. No override applies. State `workers_dev: false` and `preview_urls: false` (`workersDev` and `previewUrls` in `cloudflare.config.ts`) in every scope. |
| `arch-isolated-call` | G-Archetype | error | A service has a client to a service it lists in `isolatedFrom`. Remove the client or the `isolatedFrom` entry. |
| `arch-call-denied` | G-Archetype | error | A client targets a service or archetype outside the archetype's `calls` rules. A target the repository does not declare never satisfies `allowArchetypes`. Route the call through a service this archetype may call. |
| `arch-import-forbidden` | G-Archetype | error | A source file imports a module or symbol its service's archetype lists in `forbidImports`. Remove the import. |
| `arch-ownership-conflict` | G-Ownership | error | Two services list the same object in `owns.objects`. No override applies. Leave the object in one service's `owns.objects`. |
| `arch-ownership-violation` | G-Ownership | error | A service owns something its archetype's `owns` rule excludes, or mints a state of an object another service owns. Move the object into the service that owns its domain. |
| `arch-tenant-required` | G-Ownership | error | The archetype requires a tenant and the service declares none. Declare `tenant` on the service. |
| `arch-wrapper-required` | G-Ownership | error | A member of an owned Durable Object binding is called directly, without the wrapper the archetype's `requireWrapper` names. Calls through a renamed variable are not seen. Wrap the binding with the helper the archetype names. |
| `arch-do-ownership-violation` | G-Ownership | error | A Worker config binds a Durable Object class that belongs to another Worker. Call a door of the service that owns the Durable Object. |
| `arch-entrypoint-caller-denied` | G-Entrypoint | error | A Worker binds, or declares a client to, a door whose `allowedCallers` leaves it out. A Worker with no `pragma.ts` is judged by its directory name. No override applies. Remove the binding, or add the caller to the door's `allowedCallers`. |
| `arch-entrypoint-undeclared` | G-Entrypoint | error | A Worker binds an entrypoint that no door of the target service declares, while the target restricts callers on another door. No override applies. Declare a door for the bound entrypoint, or bind a declared one. |
| `arch-method-undeclared` | G-Entrypoint | error / warn | A binding holder can call a method of an exported `WorkerEntrypoint`, Durable Object or `RpcTarget` class that no door covers. A warning when one door stands for a whole class without listing its `methods`. Declare a door for the method or list it in a door's `methods`, or make it `#private`. |
| `arch-entrypoint-stale-caller` | G-Entrypoint | error | A door's `allowedCallers` names a service that no `pragma.ts` declares. Remove the caller from `allowedCallers`. |
| `arch-order-violated` | G-Value | error | A call the archetype's `mustPrecede` rule names as `target` has no earlier `before` call in the same or an enclosing block. A `before` call inside a branch does not cover code after the branch. Aliased, indexed, templated and handed-on calls count; method declarations do not. Make the required call earlier in the same or an enclosing block. |
| `custody-scope-violation` | G-Custody | error | A service holds an object, key or Durable Object tagged with custody data its archetype excludes. No override applies. Move the tagged data into a service whose archetype may hold it. |
| `custody-sink-violation` | G-Custody | error | A field listed in the archetype's `forbidSinkTags` is passed to one of the listed sinks. Drop or redact the field before the call. |
| `finance-money-door-open` | G-Authority | error | A door with `money: true` declares `open`. No override applies. Remove `open` from the money door. |
| `finance-mandate-required` | G-Authority | error | A door with `money: true` does not accept a `.../mandate#verified` state or declares no `mandateScope`. No override applies. Accept a verified mandate state and declare `mandateScope`. |
| `finance-authority-widened` | G-Authority | error | Between base and head, a door's `mandateScope` lost its family, a predicate, `directRootOnly` or the whole scope. Compared only when `--base` is a git ref. No override applies. Restore the scope the base declares. |
| `finance-money-input-open` | G-Authority | error | The method behind a money door decodes its input with an open `Schema.Struct`, which drops an undeclared key. No override applies. Decode the input with `HeraSchema.closedStruct`. |
| `finance-retry-forbidden` | G-Value | error | A client with `paymentRail: true` does not set `maxRetries: 0`. No override applies. Set `maxRetries: 0`. |
| `finance-amount-contract-missing` | G-Value | error | A client with `paymentRail: true` does not name a `#reserved` object state in `amountFrom`. No override applies. Set `amountFrom` to a `#reserved` object state. |
| `finance-amount-unminted` | G-Value | error | A call an archetype's `mintedArgs` rule names (`executePaymentRail` on `FinancialWorker`) is handed a number or a literal that could state an amount, arithmetic, a spread, a cast, `.apply`, or a value that is not minted in its own scope. A name is minted when its innermost declaration is annotated `Minted<...>`, is a `const` read from a `verifier(...)` call with `yield*` or `await`, or is the callback parameter that receives one (`flatMap`, `map`, `tap`, `andThen`, `then`, or the first function of a `pipe`), or a file contains `as Minted<...>` or `<Minted<...>>x`. The call is found by what its name refers to: an import or `const` alias, a destructured or bound name, a branch of a conditional, a default, a bracket index, a cast or parenthesised callee and a call inside a template substitution all count, and so does handing the function by name to `flatMap`, `andThen`, `map`, `tap`, `then`, `forEach` or `pipe`. Declaring a function, or a class, interface or object method, of that name is not a call. A field may hold a literal beside a minted value when the literal has no digit and no key around it names an amount, as in `currency: "usd"`. A function stored in an object or field, exported under another name or passed to any other function is not followed. No override applies. Pass the payment call a `Minted<...>` value from the mint, with no cast. |
| `finance-anchor-frozen` | G-Freshness | error | An anchor with `onStale: "freeze"` is unobserved, marked stale or older than its TTL. Checked only when observations are supplied. No override applies. Refresh the anchor observation before relying on it. |
| `finance-hal-door-missing` | G-Hal | error | A `defineHalHydrator` link targets a door no `pragma.ts` declares. No override applies. Point the link at a declared door. |
| `finance-hal-guard-missing` | G-Hal | error | A `defineHalHydrator` link leaves out a guard of its target door. A door with a `mandateScope` also needs `mandate:<family>`. No override applies. Add the door's guards to the link's `requiredGuards`. |
| `zone-import-forbidden` | G-Zone | error | A file inside a zone imports a module or symbol the zone archetype forbids. Remove the import, or move the code out of the zone. |
| `zone-mint-forbidden` | G-Zone | error | A file inside a zone with `forbidMinting` calls `verifier` or `defineTransition`. Mint the state outside the zone. |
| `zone-client-forbidden` | G-Zone | error | A file inside a zone with `forbidClients` declares an outbound client. Call out from code outside the zone. |
| `zone-emit-disallowed` | G-Zone | error | A file inside a zone emits a state outside `mayEmit`, or one that is not a string literal. Emit only the literal states the zone allows. |
| `zone-declaration-forbidden` | G-Zone | error | A `pragma.ts` at or below a zone's directory declares something other than a zone. Move the declaration to a pragma.ts outside the zone. |
| `sec-dynamic-host-credential` | G-Custody | error | A client sets both `dynamicHost: true` and `serviceIdentity: true`, so the service's own credentials would go to a host taken from user input. No override applies. Drop `serviceIdentity`, or pin the client to a configured host. |
| `sec-default-admin-inherited` | G-Authority | error | A door with `admin: true` has no guard of the form `<domain>:<permission>`. A bare `admin`, a `default:`, `global:` or `*:` prefix and an SRN do not count. Add a guard of the form `<domain>:<permission>`. |
| `sec-deprecated-door-expired` | G-Archetype | error | The current date has reached a door's `deprecated.sunsetBefore`. Delete the door. |
| `sec-private-field-queryable` | G-Custody | error | A door lists one of its `queryObject`'s `privateFields`, or a path inside one, in `filterableFields` or `sortableFields`. Filtering and sorting reveal a value the response hides. Remove the private field from the door's filterable and sortable fields. |

## GitHub Actions Workflow Findings

Reported by `verifyVirtualWorkflows` in the browser entry only; `pragma lint` does not run these checks.

| Slug | Cause & Fix |
|---|---|
| `ci-unreviewed-tag-deploy` | A workflow that runs on tag pushes has a job that deploys, and either a deploying job has no `environment:` or no job runs `git merge-base --is-ancestor`. A tag pushed on an unreviewed commit would reach production. A `push` trigger with no branch filter also runs on tags. Add a protected `environment:` to each deploy job and check that the tagged commit is on the main branch before deploying. |
| `ci-unprotected-secret-workflow` | A workflow that runs on pull requests, or on pushes to branches other than `main` and `master`, has a job without an `environment:` that reads a secret other than `GITHUB_TOKEN`. Anyone who can push a branch could read it. Add a protected `environment:` to each job that reads secrets, or trigger it only on pushes to the main branch. |
| `ci-workflow-unparseable` | A workflow file is not valid YAML, is not a mapping, or is over 1,048,576 characters, so none of the workflow checks ran on it. Fix the YAML so the workflow can be read. |

## Runtime Errors

| Slug | Cause & Fix |
|---|---|
| `wrangler-invalid` | A `wrangler.{json,jsonc,toml}` failed to parse, or a `cloudflare.config.ts` field the facts need could not be read statically (the message names field and mode). Write that value as a static literal. |
| `verbose-fetch-set` | `BUN_CONFIG_VERBOSE_FETCH` is set, which makes Bun print HTTP headers (including bearer tokens). Unset it before running `pragma`. |
