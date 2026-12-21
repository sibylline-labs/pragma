# Declarative Boundary Policies, 1.0.0-alpha1 Gates & Graphs Reference

## Pragma 1.0.0-alpha1 CLI, Six Gates & Pin Verification

`pragma-v1` (or `pragma v1`) runs pure TypeScript and Python AST extraction and enforces all six gates (`G-Boundary`, `G-Mint`, `G-Trust`, `G-Contract`, `G-Posture`, `G-Coherence`) without `tsc`, `mypy`, or `ast-grep`.

```bash
# Run all single-snapshot gates (G-Boundary, G-Mint, G-Trust, G-Contract, G-Coherence)
pragma-v1 lint . --format text
pragma-v1 lint . --json                          # or --format json ({ ok, errors, warnings, findings })
pragma-v1 lint . --pin-cache pragma.pins.json --strict

# Render deterministic GraphV1 JSON, Mermaid flowchart, or self-contained zero-CDN HTML
pragma-v1 graph . --format json --out graph.json
pragma-v1 graph . --format mermaid --direction LR --include-reads
pragma-v1 graph . --format html --out architecture.html
pragma-v1 graph --graph graph.json --format mermaid

# G-Posture base..HEAD check and diff (accepts a git ref OR a saved GraphV1 JSON file)
pragma-v1 check --base origin/main --cwd . --json
pragma-v1 check base.json .
pragma-v1 diff --base origin/main --cwd . --format md   # md | text | json | mermaid | html
```

### Object-Scoped Cross-Repo Pin Degradation (`--strict`)

When a `defineClient` carries `pin: "<ref-or-sha>"` targeting an external service outside the local workspace:
- **Reachable cached contract (`reachable: true`):** verified directly against the pinned door contract (`status: "pinned"`).
- **Degraded remote, cached object digests match:** reported as `unchanged-at-pin` locally (exit `0`), and failed closed with `contract-pin-unmeasured` under `--strict` / CI (exit `1`).
- **Degraded remote, no matching object cache:** warns with `contract-pin-unmeasured` locally (`status: "unmeasured"`, exit `0`), and fails closed under `--strict` / CI (exit `1`).

### GitHub Action (`1.0.0-alpha1` Mode)

```yaml
- uses: sibylline-labs/pragma@v1
  with:
    schema-version: 1.0.0-alpha1
    base-ref: ${{ github.event.pull_request.base.sha }}
    strict: "true"
```

---

## Legacy 0.8.0 Boundary Policies (`pragma check`)

`pragma check` enforces bounded-context rules declared in `pragma.boundaries.yaml`, `pragma.boundaries.yml`, `pragma.boundaries.json`, or statically parsed `pragma.boundaries.ts` (discovered in that order at the repository root, or passed with `--policy <file>`).

## Policy Schema (`pragma.boundaries.yaml`)

```yaml
rootService: acme
ignoreResourcePrefixes:
  - cloudflare/
services:
  gateway:
    context: "public edge router"
    vendors: []
  billing:
    context: "payment processing worker"
    vendors: [stripe/service/stripe]
    isolatedFrom: [web]
    events:
      emits: [billing.charge_requested@1]
      consumes: [order.placed]
  web:
    context: "browser frontend"
    vendors: []
  analytics:
    context: "planned analytics worker"
    vendors: []
    planned: "roadmap-analytics"
edgeKeys:
  gateway:
    PUBLIC_ORIGIN: "CORS origin for browser requests"
forbiddenImports:
  - name: web-boundary
    sourceDir: apps/web/src
    forbiddenTargets:
      - "^services/"
    extensions: [".ts", ".tsx"]   # optional; defaults to .ts, .tsx, .mts, .cts, .js, .jsx
    message: "web frontend must call backend services through gateway HTTP APIs"
```

### Fields

- `rootService` (optional): root estate service name excluded from `unknown-service` checks. If omitted, `pragma check` defaults to the root `pragma.yaml` `service:` when present.
- `ignoreResourcePrefixes` (optional, default `["cloudflare/"]`): segment-boundary resource locator prefixes excluded from `vendor-edge` checks (strip `srn:resource:` when matching, e.g. `cloudflare/` matches `srn:resource:cloudflare/queue/jobs`).
- `services` (required; backwards-compatible alias `workers`, never both):
  - `context`: non-empty bounded-context description.
  - `vendors`: list of allowed external resource locators (after `srn:resource:`, e.g. `stripe/service/stripe`). Defaults to `[]`.
  - `isolatedFrom`: optional list of service names this service must never reach via `calls` or `consumes` (including config keys owned by those services).
  - `events`: optional `{ emits?: string[], consumes?: string[] }` allowlist of event kinds (or `srn:event:` SRNs) this service may emit or consume; rows omitting `events` are unchecked by `event-edge`.
  - `planned`: optional non-empty string marking a not-yet-implemented service so `stale-allow` allows its row until code lands.
- `edgeKeys` (optional): map of `service -> { KEY_NAME: "reason" }`. Every key held or consumed by a listed edge/shared service must appear in its allowlist and be owned by that service.
- `forbiddenImports` (optional): list of relative JS/TS import checks (`sourceDir`, `forbiddenTargets` regexes matched against POSIX repo-relative resolved paths, optional `extensions`, optional `name` and `message`).

## Static TypeScript Policies (`pragma.boundaries.ts`)

`pragma.boundaries.ts` is parsed **statically without executing user code** (`export const BOUNDARY_POLICY = ...`, `export const POLICY = ...`, or `export default ...`).

Supported syntax:
- Top-level `const` string/number/boolean/array/object bindings
- Template literals interpolating top-level primitive `const`s
- Computed keys `[IDENT]`, object/array spreads (`...`), `as const`, `satisfies`

Forbidden (fail closed with `policy-invalid`):
- Any function call
- Unresolved imports or identifiers
- Mutable `let` / `var` policy declarations

## Boundary Rules (`pragma check`)

| Rule | Checked on | Meaning & Resolution |
|---|---|---|
| `edge-key` | code & target | Edge/shared service listed in `edgeKeys` holds or consumes an unallowlisted key, or consumes another service's key. Remove the key from the edge service or allowlist an owned key in `edgeKeys`. |
| `vendor-edge` | code & target | Service reaches an external vendor resource (via `@pragma:calls`, `@pragma:uses`, or a config key's `srn:`) not in `services.<svc>.vendors`. Move the call/key to the owning service or add the vendor if intentional. |
| `isolated-call` | code & target | Service reaches a service in its `isolatedFrom` list (directly or by consuming its config key). Decouple via queue/event or remove the cross-boundary edge. |
| `unknown-service` | code | A service in the code graph has no row in `services` (and is not `rootService`). Add its row with `context` and `vendors`. |
| `stale-allow` | code | A `services` row (without `planned`), `vendors` entry, or `edgeKeys` entry no longer exists in the live code graph. Delete the stale allowlist entry. |
| `planned-present` | code | A service marked `planned` now exists in the code graph. Remove `planned` from its row. |
| `forbidden-import` | code | A relative import in `sourceDir` resolves to a path matching `forbiddenTargets`. Route through an API/package boundary instead of relative cross-service imports. |
| `delta-unapplied` | target | A changed `target.delta.json` file failed schema validation, SHA verification, or apply cleanly. Fix the delta JSON or regenerate `baseline.sha256`. |
| `event-edge` | code & target | A service emits or consumes an event its row's `events.emits` / `events.consumes` does not list (rows without `events` are unchecked). Add the kind (or its bare name for any version) to the row, or remove the flow. |
| `delta-unchecked` | target | An explicit `--base <ref>` or `BASE_SHA` could not be resolved by `git`, or its graph could not be assembled. Pass a valid git ref or fetch history (`fetch-depth: 0` in CI). |
| `auth-weakened` | posture | Base → head, an external door lost its auth or now admits `none`. Restore it, or take the opening through review. |
| `principal-widened` | posture | Base → head, a door admits a principal it did not. Restore the narrower list, or review the widening. |
| `delegated-dangling` | posture | Base → head, a `delegated` door's verifier stopped providing a concrete-auth door. Restore the verifier's door or repoint `verified_by`. |
| `exposure-widened` | posture (reported) | A new public/webhook door or a binding door made reachable. Shown by `pragma diff` and the PR comment; never fails `pragma check` (its proof is a first contact after deploy). |

Posture rules need no policy row: `pragma check` compares the `--base` ref's graph (default `origin/main`) with head, and each changed `target.delta.json`'s baseline with its target.

## CLI Workflows

### Lint & Check

```bash
pragma lint --format text
pragma lint --format json

pragma check --base origin/main
pragma check --policy path/to/pragma.boundaries.ts --format json
pragma check --base origin/main --format linear-extension [--sha <40-hex>]
pragma check --graph snapshot.json
pragma check --delta proposal/target.delta.json
```

### Graph Export & Pre-Code Target Deltas

Graphs carry `event` nodes (`srn:event:<owner>/<kind>`) and `entrypoint` nodes (`srn:entrypoint:<service>/<door>`, from `@pragma:entry` and `defineEntrypoint`); Mermaid and HTML label each door with its exposure and auth kinds, `pragma diff` draws `emits` (thick) and `consumes` (dotted) edges by type and counts events on text edge lines, and `pragma graph --graph <file>` renders an existing GraphIngest file.

```bash
# Assemble GraphIngest 0.8.0 JSON, Mermaid flowchart, or interactive HTML
pragma graph --format json --out architecture.json
pragma graph --format mermaid --direction LR --include-keys
pragma graph --format html --out architecture.html
pragma graph --graph architecture.json --format mermaid

# Diff two snapshots or a pre-code target.delta.json (text, json, mermaid, or linear-extension riskScore)
pragma diff left.json right.json --format mermaid
pragma diff target.delta.json --format text
pragma diff target.delta.json --rendered architecture.json --format json
pragma diff left.json right.json --format linear-extension [--sha <40-hex>]
```

Target deltas use `kind: "pragma.graph-target"` (or backwards-compatible `kind: "eris.graph-target"`), `version: 1`, and verify `baseline.sha256` against `baseline.file` (resolved relative to the delta file).

### GitHub Action

Run `pragma lint` + `pragma check` and post a sticky Mermaid architecture diff on PRs using `sibylline-labs/pragma@v1` with `fetch-depth: 0`.

### Optional Registry Push

`pragma push` refuses to read credentials or make network calls unless an explicit URL is supplied via `--url`, `PRAGMA_URL`, or root manifest `registry.url`. Ensure `BUN_CONFIG_VERBOSE_FETCH` is unset (`verbose-fetch-set`).
