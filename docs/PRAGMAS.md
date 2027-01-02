# Authoring Reference

Pragma reads four kinds of declarations from TypeScript (`.ts`, `.tsx`, `.mts`) and Python (`.py`) source by bounded pure-AST scanning. Nothing is imported, type-checked or executed: every argument a primitive reads must be a static literal (strings, arrays, object/dict literals) or one of the [descriptor references](#descriptor-references) below.

| Primitive | Declares | Graph output |
|---|---|---|
| `defineObject` / `@pragma:obj`, `defineEnvelope` / `@pragma:wire` | Typed payload states and wire envelopes | `obj` and `wire` nodes |
| `@pragma:key` | A config key or secret a service reads | `reads` edge to `secret` / `config` / `flag` |
| `defineDoor`, `doorRouter`, `queueDoor` | Every inbound boundary | `door` node and its incoming `calls` edges |
| `defineClient`, `bffClient`, `rpcBoundary`, `queueClient` | Every outbound call or queue send | `calls` edge |
| `verifier`, `defineTransition` | A transition that mints a state, with its trust anchor | `transitions[]` entry |

The primitives are read by name, so a framework may export its own functions with these names.

### Descriptor References

Where a field takes an SRN, TypeScript source may name it through a declared constant instead of repeating the string:

| Expression | Reads as |
|---|---|
| `Session.srn("verified")`, `Session.verified` | That state of a `defineObject` constant, with its version |
| `Session.id`, `ApiResultEnvelope.id` | The `id` of a `defineObject` or `defineEnvelope` constant |
| `cronResSrn("tick")`, and `svcSrn`, `doorSrn`, `resSrn`, `queueResSrn`, `objSrn`, `wireSrn`, `secretSrn`, `flagSrn`, `configSrn` | The SRN those string literals form |
| `OPAQUE_HTTP_RAW_SRN` | `srn:obj:http/raw@1` |
| `type Verified = StateOf<typeof Session, "verified">` | A type in that state, with no `@pragma:obj` tag |
| `type Result<T> = EnvelopeOf<typeof ApiResultEnvelope, T>` | A type in that envelope, with no `@pragma:wire` tag; a payload named in place of `T` is read too |

The constant may live in another scanned file. An argument that is not a string literal is not read.

## SRN Grammar

Every identifier is one of eight flat schemes. No nested generics, no environment segments.

| Scheme | Format | Role |
|---|---|---|
| `svc` | `srn:svc:<service>` | Deployable process or Worker |
| `door` | `srn:door:<service>/<door>` | Inbound boundary |
| `res` | `srn:res:<provider>/<type>[/<id>]` | Infra or external resource (queue, cron, alarm, IdP endpoint, `public-web`) |
| `obj` | `srn:obj:<owner>/<name>[#<state>][@<ver>]` | Typed payload in a lifecycle state |
| `wire` | `srn:wire:<owner>/<name>[@<ver>]` | Wire envelope |
| `secret` | `srn:secret:<owner>/<name>` | Credential or cryptographic root of trust |
| `flag` | `srn:flag:<owner>/<name>` | Runtime feature gate |
| `config` | `srn:config:<owner>/<name>` | Plain runtime configuration |

## Objects and Envelopes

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

- A state is `entry` (anyone may produce it, untrusted) or `minted` (only its `owner` service may produce it, through an anchored transition).
- `terminal: true` marks a sink state so `G-Coherence` does not report it as `obj-state-orphaned`.
- `independent: true` marks a state that only an external authority can vouch for; `G-Trust` then rejects anchor formulas that estate-held secrets alone satisfy (`trust-self-forgeable`).
- `derived_from: ["srn:config:<owner>/<KEY>"]` requires every participating service to read each parameter via `@pragma:key` (`derived-param-missing`).
- Other `defineObject` fields: `order` (state partial order used by `G-Posture`), `alias`, `version`.
- `@pragma:obj` / `@pragma:wire` sit in a `/** */` block directly above the type, interface or class they name. Boundary types must resolve to one of these within bounded depth (`boundary-type-missing`, `obj-type-unresolvable`).
- Envelopes carry `refusals: [{ code, retryable? }]` once; `out[]` lists only success objects.

## Custody Reads (`@pragma:key`)

```ts
export interface AccountsEnv {
  /** @pragma:key srn:secret:acme-accounts/SESSION_HMAC_KEY */
  SESSION_HMAC_KEY: string;
}
```

Place it on a property of a TypeScript `*Env` type or interface, or on a Python `BaseSettings` `Field(alias=...)` field. The target is a `srn:secret:`, `srn:config:` or `srn:flag:` SRN; the edge decides whether a trust anchor is estate-held or external.

## Inbound Doors

```ts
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

Fields: `door` (an `srn:door:` SRN, or a bare door name prefixed with the file's service), `exposure` (`public`, `webhook`, `binding`, `queue`, `cron`), `via` (`https`, `binding`, `queue:pull`, `ws`, `cron`), `from` / `queue` / `cron` (trigger source), `accepts`, `returns`, `envelope`, `guards`, `open`, `impact_floor` (`U0`–`U3`), `mints`, `anchor`, `env`.

- Omit `exposure` and `via` when `cloudflare.config.ts` or `wrangler.{json,jsonc,toml}` derives them; a contradiction is an error and a redundant restatement a warning (`via-config-mismatch`).
- A door that is intentionally reachable without a minted state declares `open: { because: "<reason>" }` with a non-empty static string (`posture-open-unjustified` otherwise).
- WebSockets split the upgrade handshake (`via: "https"`, minting a verified lease) from frame traffic (`via: "ws"`).
- Cron triggers and Durable Object alarms use `exposure: "cron"`, `via: "cron"`, and `from: "srn:res:cloudflare/cron/<name>"` (or `/alarm/<name>`).
- Body-opaque proxies accept the reserved entry object `srn:obj:http/raw@1` and must reach a downstream anchored verifier door.

## Outbound Clients

```ts
export const accountsClient = defineClient({
  to: "srn:door:acme-accounts/verify",
  calls: {
    verify: (raw: RawSession): Promise<ApiResult<VerifiedSession>> => callBackend(raw),
  },
});
```

Fields: `to` (or `queue` for `queueClient`), `from` (defaults to the file's service), `via`, `calls` (typed methods; their parameter and return types derive `in`, `out` and `envelope`), `in`, `out`, `envelope`, `guards`, `open`, `pin`, `binding`.

- Omit `via` when infra config derives `binding` or `queue:push`.
- Clients sharing `(from, to)` merge onto one edge with all declaration sites kept and guards unioned.
- A raw `.fetch` / `.send` / `.sendBatch` outside a client is `boundary-raw-transport`.
- Cross-repo calls carry `pin: "<ref-or-sha>"` and are checked against a pin cache (see [BOUNDARIES.md](BOUNDARIES.md)).

## Minting Transitions

```ts
export const verifySession = verifier({
  name: "verify-session",
  from: ["srn:obj:acme-accounts/Session#raw@1"],
  to: "srn:obj:acme-accounts/Session#verified@1",
  anchor: { allOf: [{ srn: "srn:secret:acme-accounts/SESSION_HMAC_KEY" }, { srn: "srn:res:idp/jwks", probe: "https://idp.example.com/.well-known/jwks.json" }] },
});
```

`anchor` is a leaf `{ srn, probe?, observed?, env?, observed_at?, ttl_seconds?, stale?, deploy_sha? }` or a boolean formula of `allOf` / `anyOf`. Leaves are `srn:secret:` or `srn:res:` SRNs, and every external `srn:res:` leaf needs a non-empty `probe` (`anchor-unprobed`) in one of four forms: `deploy:<substrate>/<resource>`, `infra:<check>`, `https://<url>` (loopback `http://` allowed for dev/test) or `eth_call:<chain>:<addr>:<calldata>[:<expectedPrefix>]` (`anchor-probe-invalid`). A leaf may also carry freshness metadata `observed_at` (ISO-8601), `ttl_seconds`, `stale` and `deploy_sha` (40-hex). A transition with `anchor: null` is `mint-unanchored`. A door may also mint directly with `mints` and `anchor`.

## Relation to `pragma.ts` (`define.ts`)

Two families of `define*` names exist, read by the same name-based scanner:

| Family | Names | Where they run | What they produce |
|---|---|---|---|
| Graph primitives (above) | `defineObject`, `defineEnvelope`, `defineDoor`, `defineClient`, `verifier`, `defineTransition` | Anywhere in service source | `obj`, `wire`, `door`, `calls` edges and `transitions[]` in the graph |
| Directory descriptors | `defineEstate`, `defineService`, `defineZone`, `defineArchetype`, `defineDoor`, `defineClient`, `defineKey`, `defineDurableObject` | A directory's `pragma.ts` | A typed service, zone or estate descriptor. A service's doors and clients also join the graph ([fields](PRAGMA-TS.md#doors-and-clients-in-the-graph)) |

`defineEnvelope`, `defineTransition` and `verifier` belong only to the graph family: `src/contracts/v2/define.ts` does not export them, so they never type a `pragma.ts` descriptor. `defineDoor` and `defineClient` appear in both: in a `pragma.ts` they type a service's `doors` and `clients`, and the returned value keeps its literal fields (`exposure`, `guards`, `money`, `mandateScope`, `queryObject`; `to`, `paymentRail`, `maxRetries`, `amountFrom`) so a consumer reading `defineService(...)` sees `"webhook"`, not `string`. At runtime each is an identity function that tags and freezes its argument; the scanner reads the call statically and never runs it.

## Python (FastAPI / Pydantic)

Python uses the same SRNs and gates. Annotations are `#` comments; primitives work as decorators or calls.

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

- Names: `define_object`, `define_envelope`, `verifier` / `define_transition`, `door` / `define_door` / `door_router` / `queue_door`, `client` / `define_client` / `bff_client` / `rpc_boundary` / `queue_client`.
- Use `from_=` and `in_=` (or a dict literal), since `from` and `in` are Python keywords.
- `Annotated[T, Depends(...)]` is unwrapped to `T`; doors need an explicit `->` return annotation.
- Raw `httpx`, `requests`, `aiohttp`, `urllib.request`, `urllib3`, `http.client` and queue/broker calls outside a client fail `boundary-raw-transport`.
- Constructing a foreign `minted` type (`Cls(...)`, `.model_validate*`, `.model_construct`, `TypeAdapter`, `cast`, `.model_copy`, `__new__`, subclassing) outside its owning service fails `mint-owner-violation`.

## Services and Infra Config

The workspace walker assigns each source file to a service:

- A directory whose `pragma.ts` calls `defineService("<name>", ...)` is that service. See [Directory Rules](PRAGMA-TS.md).
- Otherwise a directory holding `cloudflare.config.ts` or `wrangler.{json,jsonc,toml}` is a service named after its `package.json` name, `pyproject.toml` `[project] name`, or directory.
- Otherwise `apps/<x>`, `services/<x>` and `packages/<x>` with a `package.json` or `pyproject.toml` are services.

Test files (`test/`, `tests/`, `__tests__/`, `*.test.*`, `*.spec.*`, `test_*.py`, `*_test.py`) are skipped unless `--include-tests` is passed; `--only <dir,dir>` limits the scan.

A Worker's bindings, queues and exposure come from its `cloudflare.config.ts` when present, else its `wrangler.{json,jsonc,toml}`. When two Workers share one service name, each source file, door and client aligns against its enclosing Worker config (falling back to every config for that service when none encloses the file). `cloudflare.config.ts` is read as text and never run; a value the facts need that cannot be read statically fails with `wrangler-invalid` naming the field and mode. An import attribute (`import * as entrypoint from "./src/index.ts" with { type: "cf-worker" }`) is accepted. In an `if` or a ternary, a known operand decides `&&`, `||` and `!` even when another operand reads `process.env`; a condition that stays unknown still fails. For modes the config does not name as literals, pragma probes reachability and static bindings (skipping templated binding, trigger or export names that contain the placeholder mode so they do not invent resources); a table miss that is recovered with a fallback does not mask a non-static value elsewhere in that mode. Config functions are also evaluated with `ctx.isPreview: true` (skipping modes that `throw`); synthetic unnamed and preview modes are excluded from `envKeys` so suffixes like `-preview` are never stripped from resource names.
