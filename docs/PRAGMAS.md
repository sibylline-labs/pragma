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

A framework or codebase can state flows in code that `pragma` reads statically:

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
