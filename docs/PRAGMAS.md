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

Fields: `calls` (required SRN), `via`, `gated_by` (SRN or list; absent != `[]`), `contract` (SRN), `carries` (`<object>@<form>` list).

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
    """
```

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
