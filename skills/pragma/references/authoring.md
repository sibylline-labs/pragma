# Pragma Authoring Reference

Exact syntax and validation rules for `@sibylline-labs/pragma` inline pragmas and `pragma.yaml` manifests.

## Placement Rules

Every pragma marker is reconciled against AST-lifted declarations. An unattached or misplaced marker fails lint with `*-marker-unlifted` or `*-line-comment`.

- **TypeScript / TSX (`.ts`, `.tsx`):**
  - `@pragma:calls`, `@pragma:uses`, `@pragma:emits`, `@pragma:queue`, `@pragma:acts`: place inside a `/** ... */` JSDoc block immediately above a `function`, `export` declaration, `const` variable declarator, class method, or decorated method. Never use `//` line comments.
  - `@pragma:key`: place inside a `/** ... */` JSDoc block immediately above a property signature in a `type` or `interface`.
- **Python (`.py`):**
  - `@pragma:calls`, `@pragma:uses`, `@pragma:emits`, `@pragma:queue`, `@pragma:acts`: place inside the first statement docstring (`""" ... """`) of a function or method.
  - `@pragma:key`: place inside a contiguous `#` comment run directly above a `Field(alias="...")` or `Field(validation_alias="...")` assignment inside a class inheriting `SubConfig`, `SecretSubConfig`, `BaseSettings`, or `Settings`. The alias must be a plain quoted string literal (`key-alias-computed` rejects f-strings or variables).
- **Indentation:** Indent all YAML fields strictly deeper than the `@pragma:<family>` marker line. One marker per comment block (`*-duplicate-marker`). No duplicate top-level YAML keys (`*-duplicate-key`).
- **Absent vs `[]`:** Omitting `gated_by` or `consumed_by` leaves it unspecified; `[]` explicitly asserts none. `uses:`, `emits:`, and `carries:` cannot be `[]` (`*-block-malformed`).

## Surface Resource Name (SRN) Grammar

| Kind | Pattern | Example |
|---|---|---|
| Service | `srn:service:<name>` | `srn:service:billing` |
| External/Cloud Resource | `srn:resource:<vendor>/<segment>...` | `srn:resource:stripe/service/stripe` |
| Cloudflare Queue | `srn:resource:cloudflare/queue/<name>` | `srn:resource:cloudflare/queue/billing-jobs` |
| Contract | `srn:contract:<owner>/<segment>...` | `srn:contract:billing/charge` |
| Object Contract | `srn:contract:<owner>/object/<Object>` | `srn:contract:orders/object/Order` |
| Invariant Contract | `srn:contract:<owner>/invariant/<Object>/<Name>` | `srn:contract:orders/invariant/Order/ValidTotal` |
| Event Contract | `srn:contract:<owner>/event/<domain>.<entity>.<action>` | `srn:contract:orders/event/orders.order.paid` |
| Feature Flag | `srn:flag:<id>` | `srn:flag:gateway/checkout_v2` |
| Dynamic Config | `srn:dynamic_config:<id>` | `srn:dynamic_config:billing/limits` |
| Config Key | `srn:config:<service>/<KEY>` | `srn:config:billing/STRIPE_SECRET_KEY` |

---

## 1. `@pragma:calls` (aliases: `pragma:calls`, `@pragma:seam`, `eris:seam`)

Declares a runtime call from the enclosing function/method to another service or external resource.

**Allowed keys:**
- `calls` (**required**): target SRN (`srn:service:...` or `srn:resource:...`).
- `via` (optional): non-empty transport string (`https`, `rpc`, `grpc`, `sdk`, etc.).
- `gated_by` (optional): SRN or list of SRNs (feature flags, contracts).
- `contract` (optional): contract SRN.
- `carries` (optional): `<object>@<form>` string or non-empty list (e.g. `Order@wire` or `srn:contract:orders/object/Order@wire`).

```ts
/**
 * @pragma:calls
 *   calls: srn:service:billing
 *   via: https
 *   gated_by: srn:flag:gateway/checkout_v2
 *   contract: srn:contract:billing/charge
 *   carries:
 *     - Order@wire
 */
export function routeCheckout() {}
```

```python
def route_checkout():
    """
    @pragma:calls
      calls: srn:service:billing
      via: https
      contract: srn:contract:billing/charge
    """
```

Keep calls either in code (`@pragma:calls`) or in `pragma.yaml` `seams.calls` — declaring both triggers `seam-declared-twice`.

---

## 2. `@pragma:key` (aliases: `pragma:key`, `eris:key`)

Declares an environment variable, binding, or secret at its TypeScript `*Env` member or Python settings field.

**Allowed keys:**
- `type` (**required**): `secret` | `plain` | `tf`.
- `owner` (**required**): non-empty owning team/domain string.
- `required` (optional): boolean.
- `srn` (optional): target resource SRN this key connects to.
- `category` (optional): `database` | `cache` | `queue` | `storage` | `saas` | `log_store` | `analytics` | `tee_security` | `worker` | `external` | `unknown`.
- `trust_boundary` (optional): `federated_identity` | `workload_identity` | `api_key` | `oauth` | `cf_binding` | `mtls` | `none_public` | `unknown`.
- `consumed_by` (optional, **`secret` keys only**): SRN or list of service SRNs granted read access. Setting `consumed_by` on `plain`/`tf` emits `key-consumed-by-on-plain` warning.
- `created_at` (optional): `YYYY-MM-DD`.

`description` is **not** a valid `@pragma:key` field (`key-block-malformed`); put long descriptions in `pragma.yaml` `keys:` if needed.

```ts
export interface GatewayEnv {
  /**
   * @pragma:key
   *   type: plain
   *   owner: platform
   *   required: true
   */
  PUBLIC_ORIGIN: string;

  /**
   * @pragma:key
   *   type: secret
   *   owner: finance
   *   srn: srn:resource:stripe/service/stripe
   *   category: saas
   *   trust_boundary: api_key
   *   consumed_by:
   *     - srn:service:billing
   */
  STRIPE_SECRET_KEY: string;
}
```

```python
class BillingSettings(BaseSettings):
    # @pragma:key
    #   type: secret
    #   owner: finance
    #   srn: srn:resource:stripe/service/stripe
    #   category: saas
    #   trust_boundary: api_key
    stripe_secret: str = Field(alias="STRIPE_SECRET_KEY")
```

Note on `key-undeclared`: in TypeScript, uppercase scalar members (`^[A-Z][A-Z0-9_]*$`, e.g. `string`, `number`, `boolean`, `SecretsStoreSecret`, or unions with `undefined`/`null`) inside `*Env` types/interfaces require a `@pragma:key`, a manifest `keys:` entry, or listing in `ungoverned:`. Non-scalar bindings (such as `Queue<unknown>`) are excluded from `key-undeclared`.

---

## 3. `@pragma:uses` (aliases: `pragma:uses`, `eris:uses`)

Declares consumption of an external governed surface (flag, dynamic config, contract, resource).

**Allowed keys:**
- `uses` (**required**): SRN or non-empty list of SRNs.

```ts
/**
 * @pragma:uses
 *   uses:
 *     - srn:flag:gateway/checkout_v2
 */
export function evaluateCheckout() {}
```

```python
def evaluate_checkout():
    """
    @pragma:uses
      uses: srn:flag:gateway/checkout_v2
    """
```

Do not duplicate the same target in `pragma.yaml` `seams.consumes` (`uses-declared-twice`).

---

## 4. `@pragma:emits` (aliases: `pragma:emits`, `eris:emits`)

Supports two modes based on whether `queue:` is present. Never include `via:` (`emits-block-malformed`).

**Allowed keys:**
- `emits` (**required**): non-empty string or list of strings.
- `queue` (optional): queue name or `srn:resource:cloudflare/queue/<name>`.

### Queue Producer Mode (`queue:` present)

`emits` lists versioned message kinds matching `{a}.{b}[.{c}][@<major>]`:

```ts
/**
 * @pragma:emits
 *   queue: billing-jobs
 *   emits:
 *     - billing.charge_requested@1
 */
export function enqueueCharge() {}
```

### CDC Event Mode (`queue:` omitted)

`emits` lists `{domain}.{entity}.{action}` names (requires exactly one manifest in the workspace with `discover.events`) or full `srn:contract:<owner>/event/<domain>.<entity>.<action>` SRNs:

```python
def mark_invoice_paid():
    """
    @pragma:emits
      emits:
        - srn:contract:billing/event/billing.invoice.paid
    """
```

---

## 5. `@pragma:queue`

Declares a queue consumer or producer handler and optional dead-letter queue so `pragma lint` can cross-check `wrangler.{json,jsonc,toml}` bindings.

**Allowed keys:**
- `queue` (**required**): queue name or `srn:resource:cloudflare/queue/<name>`.
- `role` (optional): `consumer` (default) | `producer`.
- `dead_letter_queue` (optional): queue name or `srn:resource:cloudflare/queue/<name>`.
- `messages` (optional): non-empty message kind (`{a}.{b}[.{c}][@<major>]`) or list.

```ts
/**
 * @pragma:queue
 *   queue: billing-jobs
 *   role: consumer
 *   dead_letter_queue: billing-dlq
 *   messages:
 *     - billing.charge_requested@1
 */
export async function handleBillingQueue() {}
```

```python
def process_charge():
    """
    @pragma:queue
      queue: billing-jobs
      role: consumer
      dead_letter_queue: billing-dlq
    """
```

For Wrangler environment-suffixed queue names (e.g. `billing-jobs-staging` under `env.staging`), `pragma` strips the `-<env>` suffix automatically when `<env>` is declared on that `wrangler` config.

---

## 6. `@pragma:acts` (aliases: `pragma:acts`, `eris:acts`)

Declares exceptions or foreign predicates for governed objects declared in `discover.objects`.

**Allowed keys:**
- `object` (**required**): bare object name (must resolve uniquely across `discover.objects`) or `srn:contract:<owner>/object/<name>`.
- `fail` (optional): `open` (requires `because:`). Setting `fail: closed` emits `acts-restates-derived`.
- `because` (optional): non-empty string; valid **only** alongside `fail: open`.
- `implements` (optional): invariant name or `srn:contract:<owner>/invariant/<object>/<name>`.
- `form` (optional): form identifier (`OBJECT_NAME_RE`).

Derived keys (`act`, `to`, `from`, `admits`, `enforces`, `raises`, `invariant`) are forbidden (`acts-block-malformed`).

```ts
/**
 * @pragma:acts
 *   object: Order
 *   fail: open
 *   because: legacy fallback during rollout
 */
export function approveOrder() {}
```

---

## Manifest Reference (`pragma.yaml`)

Root manifest (`pragma.yaml` at repo root or `kind: root`):

```yaml
service: acme
kind: root
repo:
  github: example/acme-monorepo
keys:
  LOG_LEVEL:
    type: plain
    owner: platform
    description: Structured log level
```

Service manifest (`services/billing/pragma.yaml`):

```yaml
service: billing
governance:
  owner: finance
  tier: governed          # optional: governed | indexed
exclude_keys:
  - LOG_LEVEL
ungoverned:
  - LOCAL_DEBUG_FLAG
envs:
  staging:
    target: cloudflare-worker
    wrangler_config: wrangler.jsonc
discover:
  paths: [src]
  reads: [../../packages/shared]
  events: billing
  objects:
    - name: Invoice
```

Notes:
- Keep only `pragma.yaml` OR `eris.yaml` per directory (`manifest-ambiguous`).
- Avoid putting the same key in both a leaf service and the root manifest (`key-governed-elsewhere`), or disagreeing on `type`/`srn` between code and manifest (`key-site-drift`).
