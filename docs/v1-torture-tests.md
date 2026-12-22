# Graph Schema 1.0.0-alpha1 Edge-Case Resolutions

This document records the seven architectural edge-case patterns validated before freezing `graph-schema 1.0.0-alpha1` in `@sibylline-labs/pragma`, together with their committed fixtures under `tests/fixtures/torture-tests/` (exercised by `tests/torture-tests.test.ts`).

## Summary Table

| # | Edge-Case Pattern | Resolution | Schema Surface | Fixture |
|---|---|---|---|---|
| 1 | WebSockets & bidirectional streams | Split HTTP upgrade handshake (`via: "https"`) from bidirectional channel frames (`via: "ws"`) onto two doors | `V1ViaSchema` (`"https"`, `"ws"`), minted `WsLease#verified@1` | `01-websocket-split.json` |
| 2 | Multi-leg OAuth redirects & `__Host-` state cookies | Open start door mints sealed `__Host-` state cookie (`srn:obj:.../OAuthStateCookie#sealed@1`); callback verifies `allOf` over state HMAC key, client secret, and probed external IdP token endpoint | `TrustAnchorExprSchema` (`allOf`), probed `srn:res:` leaf | `02-oauth-multi-leg.json` |
| 3 | Dynamic SSRF-bounded outbound targets | Represent dynamic host classes with `srn:res:public-web/...`; mint `TargetUrl#ssrf-checked@1` anchored on a probed SSRF egress policy and guard the outbound `calls` edge | `isPublicWebResSrn`, `derived_from`, `guards`, `trust-unanchored-path` on unanchored `public-web` calls | `03-ssrf-public-web.json` |
| 4 | Cron triggers & Durable Object alarms | Model platform schedules uniformly with queue doors: forward `calls` edge from `srn:res:<provider>/cron/<id>` or `/alarm/<id>` into `defineDoor` with `exposure: "cron"` and `via: "cron"` | `V1DoorExposureSchema` (`"cron"`), `V1ViaSchema` (`"cron"`), `isCronResSrn` | `04-cron-do-alarms.json` |
| 5 | Opaque HTTP proxy passthroughs | Model body-opaque proxy forwarding with the reserved entry object `srn:obj:http/raw@1` paired with a required downstream anchored verifier door | `OPAQUE_HTTP_RAW_SRN`, `isAnchoredMintingBoundary` in `validateGraphV1` | `05-opaque-proxy.json` |
| 6 | Multi-error / refusal unions & retryable error codes | Keep `out[]` scoped to success domain objects and attach typed `{ code, retryable? }` refusal lists once on the `srn:wire:` node | `V1EnvelopeRefusalSchema`, `V1NodeSchema.refusals` (restricted to `kind === "wire"`) | `06-refusal-envelope.json` |
| 7 | Python FastAPI + Pydantic AST ergonomics | Anchor `NewType`/`BaseModel` with `# @pragma:obj`, generic `BaseModel` wrappers with `# @pragma:wire`, `BaseSettings` `Field(alias=...)` with `# @pragma:key`, routes with `@door` (unwrapping `Annotated[T, Depends(...)]`), and typed `Protocol` callers with `@client` | Identical `GraphV1Schema` representation (zero language-specific schema fields) | `07-python-fastapi.py`, `07-python-fastapi.json` |

## Detailed Notes

### 1. WebSockets & Bidirectional Streams (`01-websocket-split.json`)
A single `calls` edge carries one transport `via` value. Splitting upgrade (`srn:door:<svc>/connect`, `via: "https"`) from bidirectional frames (`srn:door:<svc>/stream`, `via: "ws"`) avoids multi-transport arrays while making trust verification explicit: the `https` handshake mints `WsLease#verified@1`, and the `ws` door requires `WsLease#verified@1` alongside untrusted client frames (`ClientFrame#raw@1`), returning server frames (`ServerEvent#pushed@1`) wrapped in `WsFrameEnvelope@1`.

### 2. Multi-Leg OAuth Redirects & `__Host-` State Cookies (`02-oauth-multi-leg.json`)
The authorization start door is intentionally `open` (`open: { because }`) because the user has not yet authenticated; it mints a host-only signed cookie state (`OAuthStateCookie#sealed@1`) anchored on `OAUTH_STATE_HMAC_KEY` and issues the open 302 redirect to `srn:res:oauth-idp/endpoint/authorize`. The callback door accepts both the untrusted callback payload and the sealed cookie, minting `OAuthGrant#verified@1` via an `allOf` formula combining the state HMAC key, OAuth client secret, and a probed external `srn:res:oauth-idp/endpoint/token` leaf.

### 3. Dynamic SSRF-Bounded Outbound Targets (`03-ssrf-public-web.json`)
When the destination hostname is determined per request (link previews, WebPush, dynamic metadata fetches), the target is modeled under the `public-web` provider (`srn:res:public-web/http/<class>`). Raw user URLs (`TargetUrl#raw@1`) must pass through an anchored SSRF verifier transition (`TargetUrl#ssrf-checked@1`) backed by a probed `srn:res:public-web/policy/ssrf-egress-guard` and a `derived_from` CIDR-denylist config key. Unanchored external paths reaching `srn:res:public-web/...` without `open: { because }` fail closed with `trust-unanchored-path`.

### 4. Cron Triggers & Durable Object Alarms (`04-cron-do-alarms.json`)
Scheduled triggers and Durable Object alarms follow the exact same left-to-right `calls` topology as queue consumers: `srn:res:cloudflare/cron/<name> -> srn:door:<svc>/<door>` (and `srn:res:cloudflare/alarm/<name> -> ...`) with `exposure: "cron"` and `via: "cron"`. Platform trigger resources carry probes so schedule-minted internal work carries verifiable provenance downstream.

### 5. Opaque HTTP Proxy Passthroughs (`05-opaque-proxy.json`)
Edge proxies that stream opaque bytes without parsing request or response schemas use the reserved entry SRN `srn:obj:http/raw@1`. Because `srn:obj:http/raw@1` is an untrusted entry object, forwarding it from a public door to an internal service passes only when the downstream door is an anchored verifier/minting boundary (or explicitly `open`), failing closed with `trust-unanchored-path` if verification is omitted.

### 6. Multi-Error / Refusal Unions on `envelope` (`06-refusal-envelope.json`)
Representing every refusal variant in `out[]` would multiply edge cardinality across every RPC seam. Instead, `out[]` lists only success domain objects, while the `srn:wire:` node declares its closed `refusals: [{ code, retryable? }]` union once. Every `calls` edge referencing that flat `srn:wire:<owner>/<name>@<ver>` inherits both standing refusals (`retryable: false`) and retryable errors (`retryable: true`) without nested generic URIs.

### 7. Python FastAPI + Pydantic AST Ergonomics (`07-python-fastapi.py`, `07-python-fastapi.json`)
Python services express the identical `GraphV1` contract using static comments (`# @pragma:obj`, `# @pragma:wire`, `# @pragma:key`) paired with standard FastAPI/Pydantic v2 idioms (`NewType`, `BaseModel`, `Generic[T]`, `BaseSettings` + `Field(alias=...)`, `Annotated[T, Depends(...)]`, and `Protocol` clients), requiring zero runtime imports and zero `mypy` execution.
