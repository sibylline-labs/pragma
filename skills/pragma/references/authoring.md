# Pragma Authoring Reference

Exact syntax and validation rules for `@sibylline-labs/pragma` `1.0.0-alpha1` typed state-machine primitives.

## Primitives (TypeScript)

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
  anchor: { allOf: [{ srn: "srn:secret:acme-accounts/SESSION_HMAC_KEY" }, { srn: "srn:res:idp/jwks", probe: "https://idp.example.com/.well-known/jwks.json" }] },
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
- `doorRouter(<door constant>, handlers)` adds the types of a handler map, or of one typed handler, to that `defineDoor`, which may be in another file. A route table is not checked.

### 4. Outbound Clients (`defineClient`, `bffClient`, `rpcBoundary`, `queueClient`)

```ts
export const accountsClient = defineClient({
  to: "srn:door:acme-accounts/verify",
  calls: {
    verify: (raw: RawSession): Promise<ApiResult<VerifiedSession>> => callBackend(raw),
  },
});
```

- `bffClient<typeof ApiResultEnvelope>()({ ... })` takes its envelope from the type argument when the spec names none.
- Omit `via` when `cloudflare.config.ts` / `wrangler.*` derives `binding` or `queue:push`; uniform method return types derive `envelope` automatically.
- Multiple modular clients sharing `(from, to)` merge onto one graph edge with all declaration sites and unioned guards preserved.
- Cross-repo calls attach `pin: "<ref-or-sha>"` and verify against an object-scoped pin cache (`unchanged-at-pin` locally, fail-closed under `--strict`).

## Primitives (Python — FastAPI / Pydantic, Zero `mypy`)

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

- Use keyword arguments `from_=` and `in_=` (or a dict literal) because `from` and `in` are Python keywords; `define_object`, `define_envelope`, `verifier`, `define_transition`, `define_door`, `door_router`, `queue_door`, `define_client`, `bff_client`, `rpc_boundary`, and `queue_client` work as both call expressions and decorators (`@door` and `@client` are decorator forms).
- Raw `httpx`, `requests`, `aiohttp`, `urllib.request`, `urllib3`, `http.client`, and queue/broker calls outside `@client`/`define_client`/`@queue_client` fail `G-Boundary` (`boundary-raw-transport`).
- Direct foreign `minted` construction (`Cls(...)`, `.model_validate*`, `.model_construct`, `TypeAdapter`, `cast`, `.model_copy`, `__new__`, subclassing) outside the owning service fails `G-Mint` (`mint-owner-violation`).

---

## SRN Grammar

| Scheme | Format | Example |
|---|---|---|
| `svc` | `srn:svc:<service>` | `srn:svc:acme-billing` |
| `door` | `srn:door:<service>/<door>` | `srn:door:acme-billing/create-invoice` |
| `res` | `srn:res:<provider>/<type>[/<id>]` | `srn:res:cloudflare/queue/events` |
| `obj` | `srn:obj:<owner>/<name>[#<state>][@<ver>]` | `srn:obj:acme-auth/Session#verified@1` |
| `wire` | `srn:wire:<owner>/<name>[@<ver>]` | `srn:wire:acme-billing/ApiEnvelope@1` |
| `secret` | `srn:secret:<owner>/<name>` | `srn:secret:acme-auth/SESSION_HMAC_KEY` |
| `flag` | `srn:flag:<owner>/<name>` | `srn:flag:acme-gateway/BFF_ENABLED` |
| `config` | `srn:config:<owner>/<name>` | `srn:config:acme-billing/CIDR_DENYLIST` |

## Field Reference

- **SRN values** (TypeScript): a string literal, `Obj.srn("<state>")`, `Obj.<state>`, `Obj.id`, `Env.id`, `OPAQUE_HTTP_RAW_SRN`, or an SRN helper with literal arguments such as `cronResSrn("tick")`. `StateOf<typeof Obj, "<state>">` and `EnvelopeOf<typeof Env, T>` aliases need no `@pragma:` tag.
- **State owner**: the service slug; `srn:svc:<slug>` is read as the same service.
- **Door** (`defineDoor`, `doorRouter`, `queueDoor`): `door`, `exposure` (`public` | `webhook` | `binding` | `queue` | `cron`), `via` (`https` | `binding` | `queue:pull` | `ws` | `cron`), `from` / `queue` / `cron`, `accepts`, `returns`, `envelope`, `guards`, `open`, `impact_floor` (`U0`–`U3`), `mints`, `anchor`, `env`. A bare `door` name is prefixed with the file's service.
- **Client** (`defineClient`, `bffClient`, `rpcBoundary`, `queueClient`): `to` (or `queue`), `from` (defaults to the file's service), `via`, `calls`, `in`, `out`, `envelope`, `guards`, `open`, `pin`, `binding`.
- **Transition** (`verifier`, `defineTransition`): `name`, `from`, `to`, `anchor`, `env`. `anchor` is a leaf `{ srn, probe?, observed?, env? }` (`srn:secret:` or `srn:res:`) or `{ allOf: [...] }` / `{ anyOf: [...] }`.
- **`open`**: `{ because: "<non-empty static string>" }`; anything else is `posture-open-unjustified`.

## Services and Infra Config

Each source file belongs to a service:

- A directory whose `pragma.ts` calls `defineService("<name>", ...)` is that service. See [`pragma-ts.md`](pragma-ts.md).
- Otherwise a directory holding `cloudflare.config.ts` or `wrangler.{json,jsonc,toml}` is a service named after its `package.json` name, `pyproject.toml` `[project] name`, or directory.
- Otherwise `apps/<x>`, `services/<x>` and `packages/<x>` with a `package.json` or `pyproject.toml` are services.

YAML manifests are refused (`yaml-manifest-deprecated`). Test files are skipped unless `--include-tests` is passed; `--only <dir,dir>` narrows the scan. Infra config is read as text and never run; a `cloudflare.config.ts` value the facts need but cannot read statically fails with `wrangler-invalid`.
