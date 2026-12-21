# Pragma Authoring Reference

Exact syntax and validation rules for `@sibylline-labs/pragma` `1.0.0-alpha1` typed state-machine primitives and legacy `0.8.0` inline pragmas.

## Pragma 1.0.0-alpha1 Primitives (TypeScript)

### 1. Objects & Wire Envelopes (`defineObject`, `@pragma:obj`, `defineEnvelope`, `@pragma:wire`)

Anchor payloads and wire wrappers once at their type definitions. Never nest generic brackets inside SRN strings — wire envelopes use `srn:wire:<owner>/<name>[@<ver>]` and ride in the edge `envelope` field.

```ts
export const SessionObj = defineObject({
  id: "srn:obj:acme-accounts/Session",
  states: {
    raw: "entry",
    verified: { kind: "minted", owner: "acme-accounts" },
    revoked: { kind: "minted", owner: "acme-accounts", terminal: true },
  },
  order: ["raw", "verified", "revoked"],
  alias: "User Session",
});

/** @pragma:obj srn:obj:acme-accounts/Session#raw@1 (entry) */
export type RawSession = string;

/** @pragma:obj srn:obj:acme-accounts/Session#verified@1 (minted: acme-accounts) */
export interface VerifiedSession { readonly userId: string }

/** @pragma:wire srn:wire:acme-gateway/ApiResult@1 */
export type ApiResult<T> = { readonly ok: true; readonly data: T } | { readonly ok: false; readonly code: string };

export const ApiResultEnvelope = defineEnvelope({
  id: "srn:wire:acme-gateway/ApiResult@1",
  refusals: [
    { code: "unauthorized", retryable: false },
    { code: "rate_limited", retryable: true },
  ],
});
```

- Mark sink-only minted states `terminal: true` so `G-Coherence` does not flag `obj-state-orphaned`.
- Mark user/external-authority states `independent: true` so `G-Trust` rejects any `anyOf` formula satisfiable solely by estate-held secrets (`trust-self-forgeable`).
- Declare `derived_from: ["srn:config:<owner>/<KEY>"]` on deterministic objects so every participating service must declare `@pragma:key` for each governed parameter (`derived-param-missing`).

### 2. Custody Reads (`@pragma:key`)

```ts
export interface AccountsEnv {
  /** @pragma:key srn:secret:acme-accounts/SESSION_HMAC_KEY */
  SESSION_HMAC_KEY: string;
}
```

### 3. Inbound Doors (`defineDoor`, `doorRouter`, `queueDoor`) & Minting (`verifier`, `defineTransition`)

```ts
export const verifySession = verifier({
  name: "verify-session",
  from: ["srn:obj:acme-accounts/Session#raw@1"],
  to: "srn:obj:acme-accounts/Session#verified@1",
  anchor: { allOf: [{ srn: "srn:secret:acme-accounts/SESSION_HMAC_KEY" }, { srn: "srn:res:idp/jwks", probe: "http:jwks-fetch" }] },
});

export const bffDoor = defineDoor({
  door: "srn:door:acme-gateway/bff",
  accepts: ["srn:obj:acme-accounts/Session#raw@1"],
  returns: ["srn:obj:acme-accounts/Session#verified@1"],
  envelope: "srn:wire:acme-gateway/ApiResult@1",
  guards: ["srn:flag:acme-gateway/BFF_ENABLED"],
});

export const eventsConsumer = queueDoor({
  door: "srn:door:acme-events/ingest",
  from: "srn:res:cloudflare/queue/events",
  accepts: ["srn:obj:acme-ingest/WebhookEvent#verified@1"],
  envelope: "srn:wire:acme-events/QueueEnvelope@1",
});
```

- Omit `exposure` when `cloudflare.config.ts` / `wrangler.*` derives it unambiguously (`via-config-mismatch` warning on redundant restatement).
- Intentionally unauthenticated doors must declare `guards: []` and `open: { because: "<reason>" }`.
- WebSockets split upgrade handshake (`via: "https"`, minting a verified lease) from frame traffic (`via: "ws"`).
- Cron and Durable Object alarms use `exposure: "cron"`, `via: "cron"`, and `from: "srn:res:cloudflare/cron/<name>"` (or `/alarm/<name>`).
- Body-opaque proxies use the reserved entry object `srn:obj:http/raw@1` paired with a downstream anchored verifier door.

### 4. Outbound Clients (`defineClient`, `bffClient`, `rpcBoundary`, `queueClient`)

```ts
export const accountsClient = defineClient({
  to: "srn:door:acme-accounts/verify",
  calls: {
    verify: (raw: RawSession): Promise<ApiResult<VerifiedSession>> => callBackend(raw),
  },
});
```

- Omit `via` when `cloudflare.config.ts` / `wrangler.*` derives `binding` or `queue:push`; uniform method return types derive `envelope` automatically.
- Multiple modular clients sharing `(from, to)` merge onto one graph edge with all declaration sites and unioned guards preserved.
- Cross-repo calls attach `pin: "<ref-or-sha>"` and verify against an object-scoped pin cache (`unchanged-at-pin` locally, fail-closed under `--strict`).

## Pragma 1.0.0-alpha1 Primitives (Python — FastAPI / Pydantic, Zero `mypy`)

Python repositories use the exact same `srn:obj:` / `srn:wire:` grammar and six gates via bounded pure-AST scanning (zero `mypy` execution, zero runtime imports):

```python
# @pragma:obj srn:obj:acme-auth/Session#raw@1 (entry)
RawSessionToken = NewType("RawSessionToken", str)

# @pragma:obj srn:obj:acme-auth/Session#verified@1 (minted: acme-auth)
class VerifiedSession(BaseModel):
    user_id: str

# @pragma:wire srn:wire:acme-billing/ApiEnvelope@1
class ApiEnvelope(BaseModel, Generic[T]):
    ok: bool
    data: T | None = None

class AuthSettings(BaseSettings):
    # @pragma:key srn:secret:acme-auth/SESSION_HMAC_KEY
    session_hmac_key: str = Field(alias="SESSION_HMAC_KEY")

@verifier(
    name="verify-session-hmac",
    from_="srn:obj:acme-auth/Session#raw@1",
    to="srn:obj:acme-auth/Session#verified@1",
    anchor={"srn": "srn:secret:acme-auth/SESSION_HMAC_KEY"},
)
def verify_session(token: RawSessionToken) -> VerifiedSession:
    return VerifiedSession(user_id="user_one")

@router.post("/invoices")
@door(door="srn:door:acme-billing/create-invoice", exposure="public", via="https")
async def create_invoice(
    session: Annotated[VerifiedSession, Depends(require_session)],
) -> ApiEnvelope[IssuedInvoice]:
    ...

class BillingClient(Protocol):
    @client(to="srn:door:acme-billing/create-invoice", via="https")
    async def create_invoice(self, session: VerifiedSession) -> ApiEnvelope[IssuedInvoice]: ...
```

- Use keyword arguments `from_=` and `in_=` (or a dict literal) because `from` and `in` are Python keywords; `define_object`, `define_envelope`, `define_transition`, `define_door`, `queue_door`, `define_client`, and `queue_client` work as both call expressions and decorators.
- Raw `httpx`, `requests`, `aiohttp`, `urllib.request`, `urllib3`, `http.client`, and queue/broker calls outside `@client`/`define_client`/`@queue_client` fail `G-Boundary` (`boundary-raw-transport`).
- Direct foreign `minted` construction (`Cls(...)`, `.model_validate*`, `.model_construct`, `TypeAdapter`, `cast`, `.model_copy`, `__new__`, subclassing) outside the owning service fails `G-Mint` (`mint-owner-violation`).

---

## Legacy 0.8.0 Inline Pragmas & Placement Rules

Every pragma marker is reconciled against AST-lifted declarations. An unattached or misplaced marker fails lint with `*-marker-unlifted` or `*-line-comment`.

- **TypeScript / TSX (`.ts`, `.tsx`):**
  - `@pragma:calls`, `@pragma:uses`, `@pragma:emits`, `@pragma:queue`, `@pragma:consumes`, `@pragma:entry`, `@pragma:acts`: place inside a `/** ... */` JSDoc block immediately above a `function`, `export` declaration, `const` variable declarator, class method, or decorated method. Never use `//` line comments.
  - `@pragma:key`: place inside a `/** ... */` JSDoc block immediately above a property signature in a `type` or `interface`.
- **Python (`.py`):**
  - `@pragma:calls`, `@pragma:uses`, `@pragma:emits`, `@pragma:queue`, `@pragma:consumes`, `@pragma:entry`, `@pragma:acts`: place inside the first statement docstring (`""" ... """`) of a function or method.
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
| Event Node (0.8.0) | `srn:event:<owner>/<name>[@<major>]` | `srn:event:billing/billing.charge_requested@1` |
| Entrypoint Node (0.8.0) | `srn:entrypoint:<service>/<door>` | `srn:entrypoint:gateway/webhook-github` |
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
- `events` (optional): non-empty message kind or list this hop relays (e.g. a call that forwards onto a bus); the `calls` edge carries them as event SRNs. Absent is not `[]`.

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
  In a manifest `keys:` entry, `consumed_by` may also name a service bare (`web`), read as `srn:service:web`.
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

## 6. `@pragma:consumes` (aliases: `pragma:consumes`, `eris:consumes`)

Declares a handler that consumes typed events from a queue (`queue:`) or from a service such as a bus (`from:`).

**Allowed keys:**
- exactly one of `queue` (queue name or SRN) or `from` (service name or `srn:service:<name>`).
- `consumes` (**required**): message kind or list (`{a}[.{b}[.{c}]][@<major>]`).
- `subjects` (optional): non-empty list of subject strings the consumer is narrowed to.
- `dead_letter_queue` (optional): queue name or SRN.
- `role` (optional): `handle` | `archive` | `relay`.

```ts
/**
 * @pragma:consumes
 *   queue: jobs
 *   consumes: [job.queued@1]
 *   role: handle
 *   dead_letter_queue: jobs-dlq
 */
export async function onJob() {}
```

### Event catalogues (`discover.kinds`)

A manifest names where a transport's kinds are listed; the kinds stay in code. A scalar `kinds: path.ts#Symbol` governs every queue; a list governs each entry's own `queue:` or `bus:`:

```yaml
discover:
  paths: [src]
  kinds:
    - queue: events
      catalogue: src/events.ts#EVENT_CATALOGUE
    - bus: bus
      catalogue: src/bus.ts#BUS_TYPES
      subjects: src/bus.ts#BUS_SUBJECTS
```

Every emitted or consumed kind on a catalogued transport must be listed (`event-uncatalogued`), and a typed `@pragma:queue` handler on a catalogued queue must state `messages:` (`queue-messages-missing`).

### Event descriptors (no pragma)

```ts
import { defineEventConsumer, defineEventProducer } from "@sibylline-labs/pragma/static";

export const jobs = defineEventProducer({ queue: "jobs", emits: ["job.queued@1"] });
export const worker = defineEventConsumer({ queue: "jobs", consumes: ["job.queued@1"], role: "handle" });
```

Any function with these names is read statically (qualified calls and type arguments included); values must be literals (`descriptor-unreadable` otherwise). A pragma restating a descriptor is `emits-derived-redundant` / `consumes-derived-redundant`.

---

## 7. `@pragma:entry` (aliases: `pragma:entry`, `eris:entry`)

Declares an external door: `srn:entrypoint:<host-service>/<door>`, hosted by the service whose `discover.paths` owns the file, drawing `host -provides-> door` and `door -calls-> target`.

**Allowed keys:**
- `door` (**required**): `/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/`. Split doors only when exposure, auth, principals or target differ — never one per route.
- `exposure` (when not derived): `public` | `webhook` | `binding`. A Worker's exposure is derived from its `cloudflare.config.ts` (read statically, per mode) or wrangler config (`routes`/`route`, `workers_dev`, `preview_urls`); restating it is `entry-derived-redundant`.
- `auth` (**required**): list of `{ kind, gate?, verified_by?, because? }`, `kind` ∈ `bearer`, `session-cookie`, `webhook-hmac`, `oauth-callback`, `delegated`, `none`. `none` needs `because:` and `principals` including `anonymous`; `delegated` needs `verified_by:` naming a service that declares a concrete-auth door.
- `principals` (**required**): `anonymous`, `user`, `admin`, `service`, `vendor`, `operator`.
- `impact_floor` (optional): `U0`–`U3`.
- `calls` (optional): services or SRNs the door hands requests to.

```ts
/**
 * @pragma:entry
 *   door: app
 *   exposure: public
 *   auth:
 *     - kind: session-cookie
 *   principals: [user, admin]
 */
export const Route = createFileRoute("/_app")({ component: AppShell });
```

```python
def github_callback():
    """
    @pragma:entry
      door: oauth-github
      exposure: public
      auth:
        - kind: oauth-callback
      principals: [user]
    """
```

### Door descriptors (`defineEntrypoint`)

Where a router or module states its doors in code, use a descriptor instead (a framework can export its own `defineEntrypoint`, e.g. on its router options):

```ts
import { defineEntrypoint } from "@sibylline-labs/pragma/static";

export const webhookGithub = defineEntrypoint({
  door: "webhook-github",
  exposure: "webhook",
  auth: [{ kind: "delegated", verified_by: "ingest-github" }],
  principals: ["vendor"],
});
```

The argument is literals only (strings, arrays, nested object literals). Put it on a module-level `const` when routes are built inside a per-request closure. A public Worker with no door is `entry-undeclared`; `pragma check --base` fails `auth-weakened`, `principal-widened` and `delegated-dangling` against the base.

---

## 8. `@pragma:acts` (aliases: `pragma:acts`, `eris:acts`)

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
  - { key: VENDOR_URL, reason: set by the vendor's installer }   # a reason, for tools that require one
envs:
  staging:
    target: cloudflare-worker
    wrangler_config: wrangler.jsonc
discover:
  paths: [src]
  reads: [../../packages/shared]
  events: billing
  kinds: src/events.ts#EVENT_CATALOGUE   # or a list of { queue|bus, catalogue, subjects?, envelope? }
  objects:
    - name: Invoice
```

Notes:
- Keep only `pragma.yaml` OR `eris.yaml` per directory (`manifest-ambiguous`).
- Avoid putting the same key in both a leaf service and the root manifest (`key-governed-elsewhere`), or disagreeing on `type`/`srn` between code and manifest (`key-site-drift`).
