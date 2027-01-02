# Directory Rules (`pragma.ts`)

A `pragma.ts` file states the architecture of the directory it sits in: what a service may own, call, hold and expose. The file is ordinary TypeScript, so an editor completes and type-checks it. The linter reads it as text and never runs it.

## Cascade

```text
pragma.ts                            estate, shared archetypes, tenants and objects
apps/orders/pragma.ts                defineService: archetype, tenant, owns, doors, clients
apps/orders/src/adapters/pragma.ts   defineZone: extra limits for this subtree
```

- A source file belongs to the service in the nearest directory above it, and to every zone above it. A nested zone adds limits and cannot remove any.
- A symbol means the declaration in the nearest directory above, and failing that the only declaration of that name in the repository.
- Archetype names, object ids, service names and door SRNs are unique across the repository.
- Test files, dot directories, `node_modules` and build output are skipped.

## Example

```ts
// pragma.ts
import { defineArchetype, defineEstate, defineObject, defineTenant } from "@sibylline-labs/pragma";

export const OrgTenant = defineTenant("OrgTenant", { keyPattern: "org:<ulid>", jurisdiction: "us", wrapper: "usNamespace" });

export const DomainWorker = defineArchetype("DomainWorker", {
  summary: "One domain and its tenant-scoped storage.",
  graph: { owns: { maxDomains: 1, tenant: "required" }, vendors: "none" },
  overrides: { mode: "warn-and-log" },
});

export const Article = defineObject({
  id: "srn:obj:cms/article",
  domain: "cms",
  states: { draft: "entry", published: "minted" },
  privateFields: ["reviewer"],
});

export default defineEstate({ name: "acme" });
```

```ts
// apps/cms/pragma.ts
import { defineDoor, defineService } from "@sibylline-labs/pragma";
import { Article, DomainWorker, OrgTenant } from "../../pragma";

export default defineService("acme-cms", {
  archetype: DomainWorker,
  tenant: OrgTenant,
  owns: { objects: [Article] },
  doors: {
    list: defineDoor({
      door: "srn:door:acme-cms/list",
      entrypoint: "CmsEntrypoint",
      accepts: ["srn:obj:acme/org#ctx"],
      queryObject: Article,
      filterableFields: ["title"],
    }),
  },
});
```

## Descriptors

| Call | Declares |
|---|---|
| `defineEstate` | The repository, with its property packs |
| `defineArchetype` | A kind of service and its rules (below) |
| `defineZoneArchetype`, `defineZone` | Limits on a subtree: `mayEmit`, `forbidMinting`, `forbidClients`, `forbidImports` |
| `defineTenant` | A tenant key pattern, jurisdiction and wrapper function |
| `defineObject` | A domain object: `domain`, `states`, `custody`, `privateFields` |
| `defineService` | One deployable service |
| `defineDoor` | An inbound boundary: `exposure`, `via`, `from`, `accepts`, `returns`, `envelope`, `open`, `impactFloor`, `entrypoint`, `methods`, `allowedCallers`, `guards`, `admin`, `deprecated`, `queryObject`, `money`, `mandateScope`, `anchor` |
| `defineClient` | An outbound call: `to`, `via`, `from`, `in`, `out`, `envelope`, `guards`, `open`, `pin`, `dynamicHost`, `serviceIdentity`, `paymentRail`, `maxRetries`, `amountFrom`, `anchor` |
| `defineKey`, `defineDurableObject` | A held key and an owned Durable Object. The returned type keeps the `binding` name as a literal, and `defineService` keeps it in `owns` |
| `defineHalHydrator` | Links offered to a client and the guards each needs. Also read from ordinary source files. The returned type keeps each `rel` and guard name as a literal |
| `definePropertyPack` | A named set of archetypes, zone archetypes and tenants |

Write every value as a literal, or as the name of a declared symbol. Doors, clients, keys and Durable Objects are written inline or bound to a name in the same file. A spread, a computed key, a variable or an unknown field is `pragma-ts-unreadable`.

### Archetype rules

- `graph.vendors`: `"none"`, `{ max }` or `{ allow }`.
- `graph.owns`: `"none"`, or `maxDomains`, `allowDomains`, `tenant`, `durableObjects`.
- `graph.keys`: `allowCategories`, `forbidPrefixes`.
- `graph.calls`: `allowArchetypes`, `forbidArchetypes`, `allowServices`.
- `graph.custody`: `forbidTags`, `allowTags`.
- `graph.mustTerminateOn: "queue"`: publish to a queue and call no service synchronously. A client whose `from` is the `door` of an `exposure: "queue"` door of the same service may, unless a `createWorker` handler of another door reads it or cannot be read.
- `graph.moneyDoor`: `requireMandate`, `forbidOpen`, `closedInput`.
- `graph.ingress: "binding-only" | "custom-domain-only" | "custom-domain-if-public"`: how each of the service's Workers may be reached, read from its configs (`wrangler.{json,jsonc,toml}` or `cloudflare.config.ts`). All three require `workers_dev: false` and `preview_urls: false` in the top level and every env or mode; an open or omitted flag is `arch-ingress-backdoor-open` (never overridable). `binding-only` also forbids routes and custom domains; `custom-domain-only` requires at least one; both ignore what doors declare. `custom-domain-if-public` enforces `custom-domain-only` when the service declares a `public` or `webhook` door, and `binding-only` otherwise (pull, cron, queue, binding or omitted exposure). A service with no config is not judged. A route or custom-domain break is `arch-ingress-forbidden`.
- `graph.handlerMethods: "declared"`: every public method of a handler class needs a door ([Handler methods](#handler-methods)).
- `ast.forbidImports`, `ast.requireWrapper`, `ast.mustPrecede`, `ast.forbidSinkTags`, `ast.mintedArgs`: checks on the service's TypeScript and JavaScript files. They look at one file at a time. Only `ast.mintedArgs` follows a value, from a `verifier(...)` call to the names that hold it in the same scope ([`finance-amount-unminted`](findings.md)). It and `ast.mustPrecede` find a call by what its name refers to, so an alias, a bracket index or a template substitution does not hide one. Python files are not checked, but one that cannot be read is `source-unreadable`.
- `ast.astGrepRules`: ast-grep rule files run over the service's directory by `pragma lint` (needs `ast-grep` on `PATH`; a missing tool or rule file is `ast-grep-failed`, never a skip). Each match is an `arch-ast-rule-violation` at the match line, so `// @pragma-allow` follows the archetype's override mode. A path starting `@sibylline-labs/pragma/` names a rule shipped with the package; any other is relative to the repository root. The [browser entry](#in-the-browser) runs `sec-empty-secret-compare`, `sec-raw-sql-interpolation`, `sec-no-wildcard-cors`, `sec-no-unvalidated-origin-reflect` and `finance-no-custody-cast` itself and no others.
- `dst`: simulation-test obligations each service of this kind owes.

### Property packs

`packs: [Name]` in `defineEstate` refers to a `definePropertyPack` in the repository, or to a pack the host passes to `parseV2Workspace(files, { packs: { Name } })`. The linter does not load packs from `node_modules`; a pack it was not given is `pragma-ts-unresolved`.

`ArchPropertyPack` ships with the package and resolves everywhere (CLI, Action, browser) without being passed; an estate still has to list it:

```ts
export default defineEstate({ name: "olympus", packs: [ArchPropertyPack] });
```

It provides `EdgeGateway`, `OrgPlane`, `DomainWorker`, `IngestWorker` and `Bff` archetypes, the `LiquidZone` zone archetype and the `OrgTenant` tenant. `OrgPlane` and `DomainWorker` attach two ast-grep rules: `sec-empty-secret-compare` (no `==`/`===` on secrets; use a constant-time helper that fails closed) and `sec-raw-sql-interpolation` (no `${}` inside SQL template strings). The second reads upper-case `SELECT`, `ORDER BY` and `GROUP BY`, so lower-case SQL of those forms is not caught. Import the data from `@sibylline-labs/pragma/arch`.

The packs set `graph.ingress`: `custom-domain-only` on `EdgeGateway` and `Bff`; `custom-domain-if-public` on `IngestWorker` (pull, cron, queue and binding-only ingests enforce `binding-only`, while HTTP/webhook ingests enforce `custom-domain-only`); `binding-only` on `OrgPlane`, `DomainWorker`, `FinancialWorker` and `PciVaultWorker`.

`EdgeGateway` attaches two more, over the service's `src/**/*.ts` and `.tsx` files: `sec-no-wildcard-cors` (no `*` in `Access-Control-Allow-Origin`, and no `cors()` or `middlewareCors()` without a named origin list) and `sec-no-unvalidated-origin-reflect` (the header is written only by `headers.set` with a parameter typed `RegisteredOrigin`; deleting, reading or comparing its name is fine; every call named `cors` or `middlewareCors`, even with named origins, and every cast to `RegisteredOrigin` is reported, so a ready-made CORS middleware needs a `@pragma-allow`). `RegisteredOrigin` is a type your gateway defines and mints after looking the origin up; Pragma matches the name. Mint it with a schema brand or a type guard, since a cast is reported. Other ways of writing the header, such as `setHeader`, need a `@pragma-allow` even with a typed value. The TSX halves report under the ids with a `-tsx` suffix. Because of these rules, `pragma lint` on an estate with an `EdgeGateway` needs `ast-grep` on `PATH`, in the GitHub Action too, which does not install it. They do not follow values: a header name built by concatenation, a `RegisteredOrigin` parameter that is reassigned or shadowed, or a CORS middleware imported under another name, is not reported. Nor is a write through a variable that holds the header name after comparing it, as in `if (name === "access-control-allow-origin") headers.set(name, value)`. `Bff` does not run them.

`FinancePropertyPack` (`@sibylline-labs/pragma/finance`) ships and resolves the same way; list it beside the architecture pack:

```ts
export default defineEstate({ name: "fluid", packs: [ArchPropertyPack, FinancePropertyPack] });
```

It provides two archetypes and one zone archetype, all with `overrides: { mode: "deny" }`, so `// @pragma-allow` is refused on every finding they produce:

- `FinancialWorker` and `PciVaultWorker`: every door with `money: true` must accept a `#verified` mandate and declare `mandateScope`, and may not declare `open` (`finance-mandate-required`, `finance-money-door-open`). The entrypoint method behind it may not decode its `Hera.rpcMethod` input with an open `Schema.Struct` (`finance-money-input-open`), and every public method of the service needs a door ([Handler methods](#handler-methods)). On a change, a money door may not lose a predicate, relax `directRootOnly` or drop its scope (`finance-authority-widened`, checked against `--base`). Each owns at most one domain, requires a tenant and Durable Objects it owns, and owes a `value-conservation` obligation per owned object.
- Custody: a `FinancialWorker` may hold no `pci`, `secret` or `cookie` object, key or Durable Object; a `PciVaultWorker` may hold `pci` and `secret` but never `cookie` (`custody-scope-violation`). In both, a call on `Demeter`, `LlmPrompt`, `BusEnvelope` or `LogfireSpan` may not mention a field in `CUSTODY_FIELDS` (`pan`, `cardNumber`, `cvv`, `cvc`, `expiry`, `secret`, `clientSecret`, `cookie`, `setCookie`), however many lines the call spans (`custody-sink-violation`).
- Cast ban: a `FinancialWorker` also runs the `finance-no-custody-cast` ast-grep rule, which reports `as any`, `as CustodyTagged` and the `<any>x` forms as `arch-ast-rule-violation`. A `PciVaultWorker` does not run it, so the vault is the one place a custody-tagged value may be cast. `pragma lint` needs `ast-grep` on `PATH` for it; the browser entry matches it itself.
- `LiquidAdapter` zone: code under a `defineZone({ archetype: LiquidAdapter })` directory may emit only `srn:obj:errands/offer#raw` and `srn:obj:errands/checkout-step#proposed`, may not mint (`verifier`, `defineTransition`) or call out (`defineClient`, `bffClient`, `rpcBoundary`, `queueClient`, `rpcClient`, `httpRpcClient`), and may not import any of these, `HeraV1`, anything from `@sibylline-labs/hera/v1`, or `@olympus/core/do` (`zone-*`). `LiquidZone` has the same limits on minting, calls and imports.

## Entrypoint callers

`allowedCallers` on a door is checked against each Worker's `cloudflare.config.ts` or `wrangler.{json,jsonc,toml}`, and against declared clients. A service binding selects the door whose `entrypoint` equals its `exportName` (`entrypoint` in wrangler). A binding without one reaches the door that declares no `entrypoint`.

## Handler methods

A binding holder can call every public method of an exported `WorkerEntrypoint`, Durable Object or `RpcTarget` class. Where the archetype sets `graph.handlerMethods: "declared"`, as both finance archetypes do, each of those methods needs a door (`arch-method-undeclared`):

| Door | Covers |
|---|---|
| `entrypoint: "Till", methods: ["charge", "refund"]` | those methods of the class exported as `Till` |
| `entrypoint: "Till"` | every method of `Till`. Over several methods this is a warning, because a new one would pass |
| no `entrypoint` | the names in `methods`, or the one method its key or the end of its SRN names (`write-key` is `writeKey`). If two entrypoints share the name, set `entrypoint` |

Only doors whose `exposure` is absent or `binding` count. A door that lists `methods` is held to its list under any archetype, and a listed name the class lacks is `arch-declaration-stale`.

- TypeScript `private`, getters and accessors count, since RPC serves them. `#private`, static and arrow-function members, an `override`, and the handlers the runtime reserves (`fetch`, `alarm`, `webSocketMessage`, ...) do not.
- A Durable Object in `owns.durableObjects` is internal to its service, because `arch-do-ownership-violation` refuses a binding from another service that has a `pragma.ts`.
- Not seen: methods that a mixin's own class, a base outside the repository or an assignment to `prototype` adds, and functions on a plain `export default` object.

## Overrides

```ts
// @pragma-allow arch-wrapper-required: one-off backfill, reads every tenant
const all = env.CmsTenant.get(id);
```

The comment applies to its own line and to any line immediately below a contiguous stack of `@pragma-allow` comments (no blank line or non-allow gap), and needs a reason. Where the archetype or zone sets `overrides: { mode: "warn-and-log" }`, the finding becomes a warning. Under `"deny"` it stays an error. Archetypes default to `warn-and-log` and zones to `deny`; some findings never accept an override ([findings.md](findings.md) says which). Every matched comment appears in `overrides[]` of `pragma lint --json`, with `honoured` true or false. For the same slug, the nearest matching comment wins and any higher duplicate warns as unused. One that matches nothing is a `pragma-allow-unused` warning. A marker inside a string is not a comment.

## Simulation-test obligations

`pragma lint --json` and `pragma check --json` list `obligations[]` when the repository has a `pragma.ts`:

```json
{
  "schema": "pragma-dst-obligation@1",
  "obligationId": "6358453239b6903a50b83ce6cf7ba23348fbe49a21e9a25a5238528301eb72b4",
  "kind": "value-conservation",
  "service": "acme-orders",
  "subject": "Order",
  "minSeedsCi": 250,
  "minSeedsNightly": 10000
}
```

- `obligationId` is the lowercase hex SHA-256 of the UTF-8 string `kind + "\n" + service + "\n" + subject`. Moving a file does not change it.
- Kinds: `value-conservation`, `private-field-non-interference`, `mandate-concurrency-no-overspend`, `envoy-actor-turn-fencing`, `errand-idempotent-crash-recovery`, `custody-taint-and-injection-containment`.
- An archetype's `dst` kinds yield one obligation per owned object (`subject` is the object's symbol), or one with the service name when it owns none. A zone archetype's yield one per zone.
- A door whose `queryObject` has `privateFields` yields `private-field-non-interference` with subject `<Object>.privateFields`.

Pragma emits obligations and does not run the tests.

## In the browser

```ts
import { verifyVirtualRepo } from "@sibylline-labs/pragma/browser";

const { errors, overrides, obligations } = verifyVirtualRepo({
  "pragma.ts": "...",
  "apps/cms/pragma.ts": "...",
});
```

The entry takes `path -> source` and uses no Node, Bun or network API. `{ base }` adds the base-to-head check, `{ packs }` supplies property packs, and `{ parseToml }` is needed only to read `wrangler.toml`.

Archetypes that list `sec-empty-secret-compare`, `sec-raw-sql-interpolation`, `sec-no-wildcard-cors`, `sec-no-unvalidated-origin-reflect` or `finance-no-custody-cast` in `ast.astGrepRules` have them checked here too, over the same files as `pragma lint`. The built-in matchers read tokens rather than a syntax tree; they agree with ast-grep on every case in `rule-tests/`, and unusual code outside those cases can differ. Three differences:

- Any other rule file is not run. Compare `astGrepPlan(parseV2Workspace(files))` with `IN_MEMORY_AST_GREP_RULES` to list the rules that were left out.
- `// ast-grep-ignore` comments have no effect. Use `// @pragma-allow arch-ast-rule-violation: <reason>`.
- `{ astGrepHits }` replaces the built-in matching with hits from a host that ran ast-grep.

### GitHub Actions workflows

```ts
import { verifyVirtualWorkflows } from "@sibylline-labs/pragma/browser";

const findings = verifyVirtualWorkflows({ ".github/workflows/release.yml": "..." });
```

Each finding has a `slug`, `file`, `line`, `message` and `fix`:

- `ci-unreviewed-tag-deploy`: a tag push deploys without a protected `environment:` on every deploy job and a `git merge-base --is-ancestor` check.
- `ci-unprotected-secret-workflow`: a job without a protected `environment:` can read secrets from any branch or pull request.
- `ci-workflow-unparseable`: the file could not be read, so nothing in it was checked.

`pragma lint` does not run these checks. To enforce them on a repository, use the `security-surface@1` pack of `sibylline-labs/gates-action`, which applies the same rules. See [findings.md](findings.md).

## Doors and clients in the graph

`pragma graph`, `lint`, `check` and `diff` add the doors and clients of each `defineService` to `GraphV1`, with `provenance: "declared"`. A service can state its boundaries in `pragma.ts` alone, with no [source declaration](authoring.md) beside it, and callers of its doors are checked as usual.

| Field | In the graph |
|---|---|
| door `exposure`, `via` | As written. Left out, they come from the Worker config, as for a source door |
| door `from` | The queue a `queue` door consumes, or the schedule of a `cron` door. A `cron` door without one runs from `srn:res:cloudflare/cron/<service>` |
| door `accepts`, `returns`, `envelope`, `open`, `impactFloor` | The same fields of the door node |
| client `to`, `via` | The call's target and transport: a door, service, queue or `srn:res:` vendor |
| client `from` | The door the call is made from. Left out, the call starts at the service |
| client `in`, `out`, `envelope`, `open`, `pin` | The same fields of the call. A client of a door or queue needs `in`, and `envelope` when the door has one, or `G-Contract` reports the gap |
| `guards` | Guards that are SRNs. Permission names such as `billing:write` are judged by the directory rules only |

- An object or wire SRN without `@<version>` takes the version the repository declares for it. When several are declared it stays unversioned, and a versioned caller is a `contract-version-mismatch`.
- A door or call that source also declares appears once, as source states it. A client to `srn:svc:x` and a source call to one of `x`'s doors are the same call.
- A service with `planned` set adds nothing.
- `defineObject`, `defineTransition`, `verifier` and a door's `mints` are not read from `pragma.ts`; keep those in source.

## Moving from a YAML manifest

1. For each `pragma.yaml` or `eris.yaml` that names a `service:`, add a `pragma.ts` in the same directory with `defineService("<the same name>", { archetype })`.
2. Declare the archetypes in the root `pragma.ts`.
3. Delete every YAML manifest, `pragma.boundaries.yaml` included.

`pragma graph` output does not change when the service names stay the same. When `--base` is a commit that still has YAML manifests, base service names come from `package.json` or the directory, so a renamed service can show up in `pragma diff` for that one change.

## Source reconciliation

`pragma lint` also compares what each service's source reaches with its `pragma.ts` declarations (`arch-declaration-missing`, `arch-declaration-stale`). For `Hera.createWorker` services, a client counts as used when a handler reads `clients.<key>`, and each client factory key is checked against its own declared `service.clients.<key>.to` target (`arch-client-binding-mismatch` catches swapped declared bindings as well as binding names that cannot be verified without a Worker config). A service with `planned` set is skipped.

Durable Objects are compared with the Worker config by class name, with no source graph: a class the config binds to itself or exports must be in `owns.durableObjects`, and a declared class it no longer binds, exports or migrates is stale. With `exports` built at run time, nothing is called stale.
