# Pragma Syntax Reference

Pragma lifts structured architecture declarations from TypeScript (`.ts`, `.tsx`) JSDoc comments (`/** ... */`) and Python (`.py`) function docstrings / `#` comment runs. Every authored marker is reconciled against lifted facts so misplaced pragmas fail loudly instead of silently disappearing.

Both canonical `@pragma:*` / `pragma:*` and backwards-compatible `eris:*` / `@eris:*` markers are supported.

## `@pragma:calls` (aliases: `@pragma:seam`, `eris:seam`)

Declares a runtime call from the enclosing function/method to another service or resource.

```ts
/**
 * @pragma:calls
 *   calls: srn:service:billing
 *   via: https
 *   gated_by: srn:flag:gateway/checkout_v2
 *   contract: srn:contract:billing/charge
 */
export function routeCheckout() {}
```

Fields: `calls` (required SRN), `via`, `gated_by` (SRN or list; absent != `[]`), `contract` (SRN), `carries` (`<object>@<form>` list), `events` (message kinds this hop relays; the `calls` edge carries them as event SRNs).

## `@pragma:key` (alias: `eris:key`)

Declares an environment variable or secret directly on a TypeScript `*Env` property signature or Python `BaseSettings` `Field(alias=...)` / `Field(validation_alias=...)` field.

```python
class BillingSettings(BaseSettings):
    # @pragma:key
    #   type: secret
    #   owner: finance
    #   srn: srn:resource:stripe/service/stripe
    stripe_secret: str = Field(alias="STRIPE_SECRET_KEY")
```

Fields: `type` (`secret | plain | tf`, required), `owner` (required), `required` (boolean), `srn` (target resource SRN), `category`, `trust_boundary`, `consumed_by` (SRN or list), `created_at` (`YYYY-MM-DD`).

## `@pragma:uses` (alias: `eris:uses`)

Declares consumption of a governed surface (flag, dynamic config, contract, resource).

```ts
/**
 * @pragma:uses
 *   uses:
 *     - srn:flag:gateway/checkout_v2
 */
export function evaluateCheckout() {}
```

## `@pragma:emits` (alias: `eris:emits`)

Declares either CDC domain events (`{domain}.{entity}.{action}` or event contract SRNs) or queue sends (`queue:` + versioned message kinds `{a}.{b}[.{c}][@<major>]`).

```ts
/**
 * @pragma:emits
 *   queue: billing-jobs
 *   emits:
 *     - billing.charge_requested@1
 */
export function enqueueCharge() {}
```

## `@pragma:queue`

Declares a queue consumer or producer handler and optional dead-letter queue for wrangler cross-checking.

```python
def process_charge():
    """
    @pragma:queue
      queue: billing-jobs
      role: consumer
      dead_letter_queue: billing-dlq
      messages: [charge.requested@1]
    """
```

`messages:` names the kinds the handler moves. A consumer with `messages:` draws exactly the
event edges `@pragma:consumes` draws; a producer with `messages:` draws the `emits` edges a
queue `@pragma:emits` draws. On a queue an event catalogue governs, `messages:` is required
(`queue-messages-missing`).

## `@pragma:consumes` (alias: `eris:consumes`)

Declares a handler that consumes typed events, from a queue (`queue:`) or from a service such as
a bus (`from:`).

```ts
/**
 * @pragma:consumes
 *   from: srn:service:bus
 *   consumes: [gh.pull_request, ask]
 *   subjects: ["gh:pr"]
 *   role: handle
 */
export function onBusEvent() {}
```

Fields: exactly one of `queue` (queue name or SRN) or `from` (service name or SRN); `consumes`
(message kinds, required); `subjects`; `dead_letter_queue`; `role` (`handle`, `archive` or
`relay`). It draws `service -consumes-> queue|bus` carrying the events, and
`service -consumes-> event` per kind.

## Event catalogues (`discover.kinds`)

A catalogue states which message kinds a transport carries. The kinds stay in code; the manifest
names where:

```yaml
discover:
  paths: [apps, packages]
  kinds:
    - queue: events
      catalogue: packages/contracts/src/events.ts#EVENT_CATALOGUE
      envelope: estate-envelope@1
    - bus: bus
      catalogue: packages/contracts/src/bus.ts#BUS_TYPES
      subjects: packages/contracts/src/bus.ts#BUS_SUBJECTS
```

A scalar `kinds: path.ts#Symbol` governs every queue. The symbol is a module-level `const`
array (string literals, or calls whose first argument is one), a `const` object (quoted or bare
keys; a string-literal array value becomes the kind's `actions`), or a string-literal union
`type`. A kind is one to three lowercase segments with an optional `@<major>`. Each entry mints
`srn:event:<service>/<kind>` nodes, owned by the declaring manifest's service. The reader never
executes the file; a shape it cannot read is `kind-catalogue-unreadable` and suppresses that
transport's catalogue gate instead of calling every kind unknown.

## Declarative descriptors (no pragma)

A framework or codebase can state flows in code that `pragma` reads statically (doors use
`defineEntrypoint`, under `@pragma:entry` below):

```ts
import { defineEventConsumer, defineEventProducer } from "@sibylline-labs/pragma";

export const jobs = defineEventProducer({ queue: "jobs", emits: ["job.queued@1"] });
export const worker = defineEventConsumer({ queue: "jobs", consumes: ["job.queued@1"], role: "handle", dead_letter_queue: "jobs-dlq" });
export const onAsk = defineEventConsumer({ from: "bus", consumes: ["ask"] });
```

Any function with these names is read the same way (qualified calls and type arguments
included), so a framework can export its own. The single argument must be an object literal of
string literals and string-literal arrays; anything computed is `descriptor-unreadable`. A
descriptor draws the same edges as the pragma it replaces, with `provenance: derived`, and a
pragma restating it is `emits-derived-redundant` / `consumes-derived-redundant`.

## Event gates

`pragma lint` checks every emitted and consumed kind against its transport's catalogue
(`event-uncatalogued`), requires typed handlers on catalogued queues, rejects redundant pragmas,
and warns on catalogued events nothing emits (`event-unemitted`) or that are only archived
(`event-archive-only`).

## `@pragma:entry` (alias: `eris:entry`)

Declares an external door: one way into a service from outside it (an API, a webhook, an OAuth
callback, a web app). It mints `srn:entrypoint:<host-service>/<door>`, where the host is the
service whose `discover.paths` owns the file, with `host -provides-> door` and
`door -calls-> target` edges. Use it for hosts no descriptor or wrangler config describes; a
door a `defineEntrypoint` descriptor already declares is `entry-derived-redundant`.

```ts
/**
 * Authenticated dashboard shell covering every signed-in route.
 *
 * @pragma:entry
 *   door: app
 *   exposure: public
 *   auth:
 *     - kind: session-cookie
 *       gate: srn:contract:accounts/object/session
 *   principals: [user, admin]
 *   impact_floor: U1
 */
export const Route = createFileRoute("/_app")({ component: AppShell });
```

| Key | Required | Values |
|---|---|---|
| `door` | yes | `/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/`; split doors only when exposure, auth, principals or target differ |
| `exposure` | when not derived | `public`, `webhook`, `binding`. A Worker's exposure is derived from its wrangler config; restating the derived value is `entry-derived-redundant` |
| `auth` | yes | list of `{ kind, gate?, verified_by?, because? }`; `kind` is `bearer`, `session-cookie`, `webhook-hmac`, `oauth-callback`, `delegated` or `none` |
| `principals` | yes | `anonymous`, `user`, `admin`, `service`, `vendor`, `operator` |
| `impact_floor` | no | `U0`–`U3` |
| `calls` | no | services (bare names or SRNs) the door hands requests to |

Absent `auth` is never `none`. `kind: none` needs a non-empty `because:` and `principals`
including `anonymous`. `kind: delegated` names `verified_by:`, a service that itself declares a
door with concrete auth (the edge sheds load and strips credentials; the verifier checks the
caller), and draws `door -calls-> verifier`.

### Exposure derivation (Worker config)

A Worker is `public` when any scope of its `wrangler.{json,jsonc,toml}` has a `route` or
`routes` entry (custom domains included), `workers_dev: true`, `preview_urls: true`, or neither
`workers_dev` nor a route (wrangler then deploys it to its account subdomain). An `env.<name>`
scope inherits the top-level keys it does not set. Otherwise it is `binding`: reachable only
through other Workers' service bindings. A door with no stated exposure takes its host's.

A `cloudflare.config.ts` is read the same way, with `domains` and fetch triggers as routes and
`workersDev` / `previewUrls` as the booleans. Each mode (`case "prod":`, `mode === "prod"`) is a
scope that inherits nothing, since `cf` deploys each mode's config whole.

A Worker's bindings and exposure come from its `cloudflare.config.ts` when it has one, else its `wrangler.{json,jsonc,toml}`. The config is read as text and never run: constants, functions, `switch (ctx.mode)` and `if`, ternaries, template strings and spreads are evaluated, and each mode is a scope of its own. A value pragma cannot know without running code (an import, `process.env`, a method call) is fine where the facts do not need it, such as a text binding. Where they do (a service binding's `worker`, a queue's `name`, `domains`, `triggers`, `workersDev`), the read fails with `wrangler-invalid` naming the field and mode. Then pass the evaluated configs with `--wrangler-json <file>` (`{ "<service>": { <wrangler config> } }`, on `lint`, `graph` and `check`, or the Action's `wrangler-json` input), which replaces those services' files.

### Door descriptors (`defineEntrypoint`)

```ts
import { defineEntrypoint } from "@sibylline-labs/pragma/static";

export const webhookGithub = defineEntrypoint({
  door: "webhook-github",
  exposure: "webhook",
  auth: [{ kind: "delegated", verified_by: "ingest-github" }],
  principals: ["vendor"],
});

export const api = router(routes, {
  door: defineEntrypoint({ door: "api", auth: [{ kind: "bearer" }], principals: ["user"], calls: ["billing"] }),
});
```

Any function named `defineEntrypoint` is read the same way (qualified calls such as
`sdk.defineEntrypoint(…)` and type arguments included), wherever an expression may sit, so a
framework can export its own and attach it to its router. Its single argument must be an object
literal of string literals, arrays and nested object literals; a spread, a shorthand member or a
computed value is `descriptor-unreadable`. When routes are built inside a per-request closure,
put the descriptor on a module-level `const`. The descriptor's doors are drawn with
`provenance: derived`.

### Door gates (G-Auth) and posture (G-Posture)

`pragma lint` fails a Worker reachable from the internet that declares no door
(`entry-undeclared`), a door without auth or principals (`entry-auth-missing`), an unjustified
`none` (`entry-auth-none-unjustified`), and delegation that does not end at a concrete check
(`entry-delegated-unverified`). `pragma check` compares the base ref's graph (and each target
delta's baseline) with head and fails `auth-weakened`, `principal-widened` and
`delegated-dangling`; `pragma diff` and the PR comment also report `exposure-widened`.
`docs/ERRORS.md` lists every slug.

## `@pragma:acts` (alias: `eris:acts`)

Declares governed-object exceptions (`fail: open` with `because:`, `implements:`, `form:`).

```ts
/**
 * @pragma:acts
 *   object: Order
 *   fail: open
 *   because: legacy fallback during rollout
 */
export function approveOrder() {}
```
