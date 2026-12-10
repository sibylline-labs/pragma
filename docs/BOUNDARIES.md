# Declarative Boundary Policies

`pragma check` enforces service boundaries declared in `pragma.boundaries.yaml`, `pragma.boundaries.yml`, `pragma.boundaries.json`, or statically parsed `pragma.boundaries.ts` (zero user code execution).

## Example (`pragma.boundaries.yaml`)

```yaml
rootService: acme
ignoreResourcePrefixes:
  - cloudflare/
services:
  gateway:
    context: "public edge router"
    vendors: []
  billing:
    context: "payment worker"
    vendors: [stripe/service/stripe]
    events:
      emits: [invoice.paid@1]
      consumes: [order.placed]
  data-plane:
    context: "sandbox execution plane"
    vendors: [github/service/github]
    isolatedFrom: [control-plane]
  control-plane:
    context: "sandbox lease control plane"
    vendors: []
  future-worker:
    context: "planned analytics worker"
    vendors: []
    planned: "roadmap-analytics"
edgeKeys:
  gateway:
    PUBLIC_ORIGIN: "CORS origin"
forbiddenImports:
  - name: web-boundary
    sourceDir: apps/web/src
    forbiddenTargets:
      - "^services/"
    message: "web app must call backend services only through gateway APIs"
```

## Rules Enforced

| Rule | Mode | Description |
|---|---|---|
| `edge-key` | code & target | Edge/shared service holds an unallowlisted key or consumes another service's key. |
| `vendor-edge` | code & target | Service reaches an external vendor resource (directly or via one of its config keys) not in `vendors`. |
| `isolated-call` | code & target | Service reaches a service in its `isolatedFrom` list (or any config key owned by that service) via `calls` or `consumes`. |
| `event-edge` | code & target | Service emits or consumes an event its row's `events.emits` / `events.consumes` does not list (rows without `events` are unchecked). |
| `unknown-service` | code | Service in the code graph has no policy row (excluding `rootService`). |
| `stale-allow` | code | Policy service, vendor, `edgeKeys` or `events` entry no longer exists in code (unless `planned`). |
| `planned-present` | code | Service marked `planned` has landed in code; remove `planned`. |
| `forbidden-import` | code | Relative JS/TS import in `sourceDir` resolves into a `forbiddenTargets` regex. |
| `delta-unapplied` | target | A changed `target.delta.json` failed to parse or apply against its baseline. |
| `delta-unchecked` | target | An explicit `--base` ref could not be resolved by git, or its graph could not be assembled. |
| `auth-weakened` | posture | Between base and head, an external door lost its auth or now admits `none`. |
| `principal-widened` | posture | Between base and head, an external door admits a principal it did not. |
| `delegated-dangling` | posture | Between base and head, a `delegated` door's verifier stopped providing a door with concrete auth. |
| `exposure-widened` | posture (reported) | A new public/webhook door, or a binding door made reachable. Shown by `pragma diff` and the PR comment; never fails `pragma check`. |

## Entrypoint Posture (G-Posture)

Posture rules need no policy row: they compare external doors (`srn:entrypoint:<service>/<door>`,
from `@pragma:entry` and `defineEntrypoint`) between two graphs. `pragma check` compares the
`--base` ref's graph (default `origin/main`, assembled from a detached worktree inside `.git/`)
with the code at head, and every changed `target.delta.json`'s baseline with its applied target.
The verdicts are monotonic: losing auth or adding `none` is `auth-weakened`, adding any principal
is `principal-widened`, and a delegation whose verifier stops terminating auth is
`delegated-dangling`. A newly reachable door is `exposure-widened`, which is reported for review
and never fails the check, because the proof it owes (a first real contact after deploy) is not
visible to a static check. The per-door rules (a door must state auth, `none` must say why,
delegation must end at a concrete check, a public Worker must declare a door) are `pragma lint`'s
G-Auth gates (`docs/PRAGMAS.md`).

## Static TypeScript Policies

`pragma.boundaries.ts` files exporting `export const BOUNDARY_POLICY = ...` or `export default ...` are read statically (supporting top-level `const` strings/objects/arrays, template literals, computed keys `[IDENT]`, object/array spreads, and `as const` / `satisfies`) without executing user code. Function calls, unresolved imports, or mutable `let`/`var` bindings fail closed with `policy-invalid`.
